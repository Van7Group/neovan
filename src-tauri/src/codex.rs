//! Local Codex app-server integration. Each turn owns its process and uses the
//! selected profile in place. Credentials are never read or copied by NeoVan.
use crate::job::Tree;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Emitter;

#[derive(Default)]
pub struct Runs {
    active: Arc<Mutex<HashMap<String, mpsc::Sender<Message>>>>,
    logins: Arc<Mutex<HashMap<String, mpsc::Sender<Message>>>>,
}

enum Message {
    Wire(Value),
    Closed,
    Stop,
    Decision(String, bool),
}

#[derive(Serialize)]
pub struct Profile {
    id: String,
    name: String,
}

fn profile_path(id: &str) -> Option<PathBuf> {
    if let Some(n) = id.strip_prefix("nv") {
        let number: u16 = n.parse().ok()?;
        if number == 0 || number.to_string() != n { return None; }
        let base = PathBuf::from(env::var_os("LOCALAPPDATA")?)
            .join("group.van7.neovan/codex-profiles").join(id);
        let home = base.join("home");
        return (base.join("profile.name").is_file() && home.is_dir()).then_some(home);
    }
    if id == "default" {
        let path = PathBuf::from(env::var_os("USERPROFILE")?).join(".codex");
        return path.is_dir().then_some(path);
    }
    let n = id.strip_prefix("acc")?;
    let number: u16 = n.parse().ok()?;
    if number < 2 || number.to_string() != n { return None; }
    let path = PathBuf::from(env::var_os("LOCALAPPDATA")?)
        .join("Codex-profiles").join(id).join("codex-home");
    path.is_dir().then_some(path)
}

#[tauri::command]
pub fn codex_profiles() -> Vec<Profile> {
    let mut profiles = Vec::new();
    if profile_path("default").is_some() {
        profiles.push(Profile { id: "default".into(), name: "Codex".into() });
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        if let Ok(entries) = fs::read_dir(local.join("Codex-profiles")) {
            for entry in entries.flatten() {
                let id = entry.file_name().to_string_lossy().into_owned();
                if id.starts_with("acc") && profile_path(&id).is_some() {
                    let number = id.trim_start_matches("acc");
                    profiles.push(Profile { name: format!("Codex {number}"), id });
                }
            }
        }
        if let Ok(entries) = fs::read_dir(local.join("group.van7.neovan/codex-profiles")) {
            for entry in entries.flatten() {
                let id = entry.file_name().to_string_lossy().into_owned();
                if id.starts_with("nv") && profile_path(&id).is_some() {
                    if let Ok(name) = fs::read_to_string(entry.path().join("profile.name")) {
                        profiles.push(Profile { id, name });
                    }
                }
            }
        }
    }
    profiles.sort_by(|a, b| a.id.cmp(&b.id));
    profiles
}

#[tauri::command]
pub fn codex_profile_create(name: String) -> Result<Profile, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err("Invalid profile name".into());
    }
    let base = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("Local storage unavailable")?)
        .join("group.van7.neovan/codex-profiles");
    fs::create_dir_all(&base).map_err(|_| "Cannot create profile directory")?;
    for n in 1..=u16::MAX {
        let id = format!("nv{n}");
        let dir = base.join(&id);
        match fs::create_dir(&dir) {
            Ok(()) => {
                fs::create_dir(dir.join("home")).map_err(|_| "Cannot create profile home")?;
                fs::write(dir.join("profile.name"), name).map_err(|_| "Cannot save profile name")?;
                return Ok(Profile { id, name: name.into() });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("Cannot create profile directory".into()),
        }
    }
    Err("Profile limit reached".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    run_id: String,
    profile: String,
    root: String,
    thread_id: Option<String>,
    prompt: String,
    mode: String,
    cli_path: Option<String>,
    #[serde(default)]
    images: Vec<String>,
}

fn valid_run_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_images(images: &[String]) -> bool {
    images.len() <= 8 && images.iter().map(String::len).sum::<usize>() <= 20 * 1024 * 1024 &&
        images.iter().all(|image| {
            let Some(data) = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"]
                .iter().find_map(|prefix| image.strip_prefix(prefix)) else { return false };
            !data.is_empty() && data.len() % 4 == 0 &&
                data.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        })
}

#[tauri::command]
pub fn codex_stop(state: tauri::State<'_, Runs>, id: String) -> bool {
    state.active.lock().ok().and_then(|runs| runs.get(&id).cloned())
        .is_some_and(|tx| tx.send(Message::Stop).is_ok())
}

#[tauri::command]
pub fn codex_respond(state: tauri::State<'_, Runs>, id: String, allow: bool) -> bool {
    let Some((run, _)) = id.rsplit_once(':') else { return false };
    state.active.lock().ok().and_then(|runs| runs.get(run).cloned())
        .is_some_and(|tx| tx.send(Message::Decision(id, allow)).is_ok())
}

struct Registration {
    active: Arc<Mutex<HashMap<String, mpsc::Sender<Message>>>>,
    id: String,
}
impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut runs) = self.active.lock() { runs.remove(&self.id); }
    }
}

#[tauri::command]
pub async fn codex_answer(
    state: tauri::State<'_, Runs>, request: Request, on_event: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    if !valid_run_id(&request.run_id) { return Err("Invalid run identifier".into()); }
    let home = profile_path(&request.profile).ok_or("Codex profile not found")?;
    let root = dunce::canonicalize(Path::new(&request.root)).map_err(|_| "Project folder not found")?;
    if !root.is_dir() { return Err("Project folder not found".into()); }
    if !matches!(request.mode.as_str(), "prompt" | "edits" | "autoaccept" | "inspect") {
        return Err("Invalid permission mode".into());
    }
    if !valid_images(&request.images) { return Err("Invalid or oversized images".into()); }
    let (tx, rx) = mpsc::channel();
    let active = state.active.clone();
    {
        let mut runs = active.lock().map_err(|_| "Codex state unavailable")?;
        if runs.contains_key(&request.run_id) { return Err("Codex run already active".into()); }
        runs.insert(request.run_id.clone(), tx.clone());
    }
    let registration = Registration { active, id: request.run_id.clone() };
    tauri::async_runtime::spawn_blocking(move || {
        let _registration = registration;
        let result = run(request, home, root, tx, rx, &on_event);
        if let Err(ref message) = result {
            if message == "Codex usage limit reached" { return result; }
            let _ = on_event.send(json!({"type":"error", "message":message}));
        }
        result
    }).await.map_err(|_| "Codex task failed".to_string())?
}

// Keep the child and its descendants contained even if a protocol error occurs.
struct Process(Tree);
impl Drop for Process {
    fn drop(&mut self) { self.0.kill(); let _ = self.0.wait(); }
}

fn executable(explicit: Option<&str>) -> Option<PathBuf> {
    let name = if cfg!(windows) { "codex.exe" } else { "codex" };
    if let Some(path) = explicit.filter(|s| !s.trim().is_empty()) {
        let path = Path::new(path);
        return (path.is_absolute() && path.is_file() &&
            path.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(name)))
            .then(|| path.to_owned());
    }
    if let Some(path) = env::var_os("PATH") {
        if let Some(exe) = env::split_paths(&path).filter(|p| p.is_absolute())
            .map(|p| p.join(name)).find(|p| p.is_file()) {
            return Some(exe);
        }
    }
    // The Store desktop app does not necessarily put its CLI on the user's
    // PATH. Ask Windows for the installed package location. No shell input
    // comes from a project or a profile.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let ps = PathBuf::from(env::var_os("SystemRoot")?)
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let output = Command::new(ps).creation_flags(0x08000000)
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation"])
            .stderr(Stdio::null()).output().ok()?;
        if output.status.success() {
            let location = String::from_utf8(output.stdout).ok()?;
            let exe = PathBuf::from(location.trim()).join("app/resources/codex.exe");
            if exe.is_file() { return Some(exe); }
        }
    }
    None
}

fn send(input: &mut impl Write, message: Value) -> Result<(), String> {
    serde_json::to_writer(&mut *input, &message).map_err(|_| "Cannot write to Codex")?;
    input.write_all(b"\n").and_then(|_| input.flush()).map_err(|_| "Cannot write to Codex".into())
}

// Only protocol results are returned. Account payloads and CLI output never
// reach the UI in their original form.
fn response(input: &mut impl Write, rx: &mpsc::Receiver<Message>, id: u64, timeout: Duration)
    -> Result<Value, String> {
    let end = Instant::now() + timeout;
    loop {
        let remaining = end.saturating_duration_since(Instant::now());
        if remaining.is_zero() { return Err("Codex request timed out".into()); }
        match rx.recv_timeout(remaining.min(Duration::from_millis(200))) {
            Ok(Message::Wire(wire)) if wire["id"].as_u64() == Some(id) && wire.get("method").is_none() => {
                return wire.get("result").cloned().ok_or_else(|| "Codex request failed".into());
            }
            Ok(Message::Wire(wire)) if wire.get("id").is_some() && wire.get("method").is_some() => {
                send(input, json!({"id":wire["id"],"error":{"code":-32601,"message":"Unsupported request"}}))?;
            }
            Ok(Message::Stop) => return Err("Codex request cancelled".into()),
            Ok(Message::Closed) | Err(mpsc::RecvTimeoutError::Disconnected) => return Err("Codex connection closed".into()),
            _ => {}
        }
    }
}

fn initialized(input: &mut impl Write, rx: &mpsc::Receiver<Message>) -> Result<(), String> {
    response(input, rx, 1, Duration::from_secs(60))?;
    send(input, json!({"method":"initialized"}))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginInfo {
    verification_url: String,
    user_code: String,
}

#[tauri::command]
pub async fn codex_login_start(app: tauri::AppHandle, state: tauri::State<'_, Runs>, profile: String,
                               cli_path: Option<String>) -> Result<LoginInfo, String> {
    // Never write to a profile managed by another application.
    if !profile.starts_with("nv") { return Err("Create a NeoVan profile to sign in".into()); }
    let home = profile_path(&profile).ok_or("Codex profile not found")?;
    let (tx, rx) = mpsc::channel();
    let logins = state.logins.clone();
    {
        let mut active = logins.lock().map_err(|_| "Codex state unavailable")?;
        if active.contains_key(&profile) { return Err("Sign-in already active".into()); }
        active.insert(profile.clone(), tx.clone());
    }
    let registration = Registration { active: logins, id: profile.clone() };
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    tauri::async_runtime::spawn_blocking(move || {
        let _registration = registration;
        let mut ready = Some(ready_tx);
        let result = (|| -> Result<(), String> {
            let (_process, mut input) = server(home, cli_path.as_deref(), None, false, true, tx)?;
            initialized(&mut input, &rx)?;
            send(&mut input, json!({"id":2,"method":"account/login/start","params":{"type":"chatgptDeviceCode"}}))?;
            let login = response(&mut input, &rx, 2, Duration::from_secs(60))
                .map_err(|_| "Device login failed. Check the CLI version and sign-in availability.")?;
            if login["type"] != "chatgptDeviceCode" { return Err("Device login is unavailable".into()); }
            let login_id = login["loginId"].as_str().ok_or("Invalid Codex login response")?.to_string();
            let url = login["verificationUrl"].as_str().ok_or("Invalid Codex login response")?;
            let code = login["userCode"].as_str().ok_or("Invalid Codex login response")?;
            // The UI may open only official HTTPS verification pages.
            let parsed: tauri::Url = url.parse().map_err(|_| "Invalid verification URL")?;
            if parsed.scheme() != "https" || !matches!(parsed.host_str(), Some("auth.openai.com" | "openai.com")) {
                return Err("Invalid verification URL".into());
            }
            if let Some(sender) = ready.take() {
                let _ = sender.send(Ok(LoginInfo { verification_url: url.into(), user_code: code.into() }));
            }
            loop {
                match rx.recv() {
                    Ok(Message::Stop) => {
                        let _ = send(&mut input, json!({"id":3,"method":"account/login/cancel","params":{"loginId":login_id}}));
                        let _ = response(&mut input, &rx, 3, Duration::from_secs(3));
                        let _ = app.emit("codex-login", json!({"profile":profile,"status":"cancelled"}));
                        return Ok(());
                    }
                    Ok(Message::Wire(wire)) if wire["method"] == "account/login/completed" => {
                        let params = &wire["params"];
                        if params["loginId"].as_str().is_some_and(|id| id != login_id) { continue; }
                        let status = if params["success"] == true { "completed" } else { "failed" };
                        let _ = app.emit("codex-login", json!({"profile":profile,"status":status}));
                        return Ok(());
                    }
                    Ok(Message::Closed) | Err(_) => return Err("Codex connection closed".into()),
                    _ => {}
                }
            }
        })();
        if let Err(message) = result {
            if let Some(sender) = ready.take() { let _ = sender.send(Err(message)); }
            else { let _ = app.emit("codex-login", json!({"profile":profile,"status":"failed"})); }
        }
    });
    tauri::async_runtime::spawn_blocking(move || ready_rx.recv_timeout(Duration::from_secs(130))
        .map_err(|_| "Codex sign-in timed out".to_string())?).await.map_err(|_| "Codex sign-in failed".to_string())?
}

#[tauri::command]
pub fn codex_login_cancel(state: tauri::State<'_, Runs>, profile: String) -> bool {
    state.logins.lock().ok().and_then(|runs| runs.get(&profile).cloned())
        .is_some_and(|tx| tx.send(Message::Stop).is_ok())
}

fn account_summary(account: &Value, limits: &Value) -> Value {
    let window = |key: &str| -> Value {
        let value = &limits["rateLimits"][key];
        if value.is_null() { return Value::Null; }
        json!({"usedPercent":value["usedPercent"],"windowDurationMins":value["windowDurationMins"],"resetsAt":value["resetsAt"]})
    };
    json!({"signedIn":!account["account"].is_null(),"ordinaryUsageAllowed":limits["ordinaryUsageAllowed"],
        "primary":window("primary"),"secondary":window("secondary")})
}

#[tauri::command]
pub async fn codex_account(profile: String, cli_path: Option<String>) -> Result<Value, String> {
    let home = profile_path(&profile).ok_or("Codex profile not found")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = mpsc::channel();
        let (_process, mut input) = server(home, cli_path.as_deref(), None, false, profile.starts_with("nv"), tx)?;
        initialized(&mut input, &rx)?;
        send(&mut input, json!({"id":2,"method":"account/read","params":{"refreshToken":false}}))?;
        let account = response(&mut input, &rx, 2, Duration::from_secs(30))?;
        let mut limits = Value::Null;
        if !account["account"].is_null() {
            send(&mut input, json!({"id":3,"method":"account/rateLimits/read","params":null}))?;
            limits = response(&mut input, &rx, 3, Duration::from_secs(20)).unwrap_or(Value::Null);
        }
        Ok(account_summary(&account, &limits))
    }).await.map_err(|_| "Codex account check failed".to_string())?
}

fn policy(mode: &str) -> (Value, Value) {
    match mode {
        "inspect" => (json!("never"), json!({"type":"readOnly","networkAccess":false})),
        "prompt" => (json!("on-request"), json!({"type":"readOnly","networkAccess":false})),
        "edits" => (json!("on-request"), json!({"type":"workspaceWrite","writableRoots":[],"networkAccess":false,
            "excludeTmpdirEnvVar":true,"excludeSlashTmp":true})),
        _ => (json!("never"), json!({"type":"dangerFullAccess"})),
    }
}

fn limit_reason(error: &Value) -> Option<&str> {
    let reason = error["codexErrorInfo"].as_str()?;
    matches!(reason, "rateLimitExceeded" | "usageLimitExceeded" | "sessionBudgetExceeded" |
        "apiKeySpendLimitExceeded" | "projectSpendLimitExceeded" | "organizationSpendLimitExceeded" |
        "gatewaySpendLimitExceeded").then_some(reason)
}

fn server(home: PathBuf, cli: Option<&str>, root: Option<&Path>, inspect: bool, managed: bool, tx: mpsc::Sender<Message>)
    -> Result<(Process, std::process::ChildStdin), String> {
    let exe = executable(cli).ok_or("Codex CLI not found. Select codex.exe in settings.")?;
    let mut command = Command::new(exe);
    command.args(["app-server", "--stdio"])
        .env("CODEX_HOME", home).env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    if inspect {
        command.args(["--disable", "hooks", "--disable", "plugins", "--disable", "remote_plugin",
            "--disable", "multi_agent", "--disable", "multi_agent_v2"]);
    }
    if managed {
        // Keep each managed login in its own CODEX_HOME even when a global
        // configuration prefers an OS credential store.
        command.args(["-c", "cli_auth_credentials_store=\"file\""]);
    }
    if let Some(root) = root { command.current_dir(root); }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut process = Process(Tree::new(command.spawn().map_err(|_| "Cannot start Codex CLI")?));
    let mut input = process.0.stdin.take().ok_or("Codex stdin unavailable")?;
    let output = process.0.stdout.take().ok_or("Codex stdout unavailable")?;
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines() {
            let Ok(line) = line else { break };
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                if tx.send(Message::Wire(value)).is_err() { return; }
            }
        }
        let _ = tx.send(Message::Closed);
    });
    send(&mut input, json!({"id":1,"method":"initialize","params":{"clientInfo":{
        "name":"neovan","title":"NeoVan","version":env!("CARGO_PKG_VERSION")},"capabilities":null}}))?;
    Ok((process, input))
}

fn run(request: Request, home: PathBuf, root: PathBuf, tx: mpsc::Sender<Message>,
       rx: mpsc::Receiver<Message>, events: &tauri::ipc::Channel<Value>) -> Result<(), String> {
    let (_process, mut input) = server(home, request.cli_path.as_deref(), Some(&root),
        request.mode == "inspect", request.profile.starts_with("nv"), tx)?;
    let (approval, sandbox_policy) = policy(&request.mode);
    let sandbox = match request.mode.as_str() {
        "prompt" | "inspect" => "read-only", "edits" => "workspace-write", _ => "danger-full-access",
    };
    let mut stage = 1;
    let mut deadline = Instant::now() + Duration::from_secs(90);
    let mut pending: HashMap<String, Value> = HashMap::new();
    let mut descriptions: HashMap<String, String> = HashMap::new();
    let mut streamed: HashSet<String> = HashSet::new();
    let mut sequence = 0u64;
    let mut thread_id = String::new();
    let mut partial = false;
    let mut resets_at = Value::Null;
    loop {
        let message = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if stage < 4 && Instant::now() >= deadline { return Err("Codex startup timed out".into()); }
                continue;
            }
            Err(_) => return Err("Codex connection closed".into()),
        };
        match message {
            Message::Stop => {
                let _ = events.send(json!({"type":"done","status":"interrupted"}));
                return Ok(());
            }
            Message::Closed => return Err(if request.mode == "inspect" {
                "Codex inspection could not start. Check that the CLI supports inspection flags."
            } else { "Codex exited before the turn completed. Check the profile and CLI." }.into()),
            Message::Decision(id, allow) => {
                if let Some(wire_id) = pending.remove(&id) {
                    send(&mut input, json!({"id":wire_id,"result":{"decision":if allow {"accept"} else {"decline"}}}))?;
                }
            }
            Message::Wire(wire) => {
                if let Some(id) = wire.get("id") {
                    if let Some(method) = wire.get("method").and_then(Value::as_str) {
                        if request.mode == "inspect" {
                            send(&mut input, json!({"id":id,"error":{"code":-32601,"message":"Requests disabled in inspection mode"}}))?;
                            continue;
                        }
                        partial = true;
                        let (kind, description) = match method {
                            "item/commandExecution/requestApproval" => ("run", wire["params"]["command"].as_str()
                                .or_else(|| wire["params"]["reason"].as_str()).unwrap_or("Run command").to_string()),
                            "item/fileChange/requestApproval" => ("write", wire["params"]["itemId"].as_str()
                                .and_then(|id| descriptions.get(id)).cloned().unwrap_or_else(|| "Change project files".into())),
                            _ => {
                                send(&mut input, json!({"id":id,"error":{"code":-32601,"message":"Unsupported request"}}))?;
                                continue;
                            }
                        };
                        sequence += 1;
                        let approval_id = format!("{}:{sequence}", request.run_id);
                        pending.insert(approval_id.clone(), id.clone());
                        if events.send(json!({"type":"approval","id":approval_id,"kind":kind,"description":description})).is_err() {
                            return Err("NeoVan connection closed".into());
                        }
                    } else if let Some(response_id) = id.as_u64() {
                        if response_id != stage { continue; }
                        if wire.get("error").is_some() {
                            return Err(match stage {
                                1 => "Codex initialization failed",
                                2 => "Codex could not open the thread. Check the selected profile.",
                                _ => "Codex could not start the turn. Check the selected profile.",
                            }.into());
                        }
                        match stage {
                            1 => {
                                send(&mut input, json!({"method":"initialized"}))?;
                                let mut params = json!({"cwd":root,"approvalPolicy":approval,"sandbox":sandbox,
                                    "approvalsReviewer":"user"});
                                let method = if let Some(id) = &request.thread_id {
                                    params["threadId"] = json!(id);
                                    "thread/resume"
                                } else { "thread/start" };
                                send(&mut input, json!({"id":2,"method":method,"params":params}))?;
                                stage = 2;
                            }
                            2 => {
                                thread_id = wire["result"]["thread"]["id"].as_str().ok_or("Codex did not return a thread")?.to_string();
                                events.send(json!({"type":"thread","threadId":thread_id})).map_err(|_| "NeoVan connection closed")?;
                                let mut content = vec![json!({"type":"text","text":request.prompt,"text_elements":[]})];
                                content.extend(request.images.iter().map(|image| json!({"type":"image","url":image})));
                                send(&mut input, json!({"id":3,"method":"turn/start","params":{
                                    "threadId":thread_id,"input":content,
                                    "cwd":root,"approvalPolicy":approval,"approvalsReviewer":"user","sandboxPolicy":sandbox_policy
                                }}))?;
                                stage = 3;
                            }
                            3 => { stage = 4; }
                            _ => {}
                        }
                        deadline = Instant::now() + Duration::from_secs(90);
                    }
                    continue;
                }
                let method = wire["method"].as_str().unwrap_or("");
                let params = &wire["params"];
                if params["threadId"].as_str().is_some_and(|id| id != thread_id) { continue; }
                match method {
                    "account/rateLimits/updated" => {
                        // A secondary window can be the one that exhausted usage.
                        // Use only reported exhausted windows, and wait for all of them.
                        resets_at = ["primary", "secondary"].iter()
                            .filter_map(|key| {
                                let window = &params["rateLimits"][*key];
                                (window["usedPercent"].as_f64()? >= 100.0)
                                    .then(|| window["resetsAt"].as_i64()).flatten()
                            }).max().map_or(Value::Null, Value::from);
                    }
                    "item/agentMessage/delta" => {
                        partial = true;
                        if let Some(id) = params["itemId"].as_str() { streamed.insert(id.to_string()); }
                        if let Some(delta) = params["delta"].as_str() {
                            events.send(json!({"type":"delta","text":delta})).map_err(|_| "NeoVan connection closed")?;
                        }
                    }
                    "item/started" => {
                        if let Some(item) = params.get("item") {
                            if item["type"] != "userMessage" { partial = true; }
                            if let Some(id) = item["id"].as_str() {
                                if item["type"] == "fileChange" {
                                    let paths: Vec<_> = item["changes"].as_array().into_iter().flatten()
                                        .filter_map(|change| change["path"].as_str()).collect();
                                    if !paths.is_empty() { descriptions.insert(id.into(), paths.join("\n")); }
                                }
                            }
                        }
                    }
                    "item/completed" => {
                        let item = &params["item"];
                        if item["type"] != "userMessage" { partial = true; }
                        if item["type"] == "agentMessage" && !item["id"].as_str().is_some_and(|id| streamed.contains(id)) {
                            if let Some(text) = item["text"].as_str() {
                                events.send(json!({"type":"delta","text":text})).map_err(|_| "NeoVan connection closed")?;
                            }
                        }
                        if item["type"] == "fileChange" && item["status"] == "completed" {
                            if let Some(changes) = item["changes"].as_array() {
                                for change in changes {
                                    if let (Some(path), Some(diff)) = (change["path"].as_str(), change["diff"].as_str()) {
                                        events.send(json!({"type":"change","path":path,"diff":diff}))
                                            .map_err(|_| "NeoVan connection closed")?;
                                    }
                                }
                            }
                        }
                    }
                    "turn/completed" => {
                        let status = params["turn"]["status"].as_str().unwrap_or("failed");
                        if status == "failed" {
                            if let Some(reason) = limit_reason(&params["turn"]["error"]) {
                                events.send(json!({"type":"limit","reason":reason,"partial":partial,"resetsAt":resets_at}))
                                    .map_err(|_| "NeoVan connection closed")?;
                                return Err("Codex usage limit reached".into());
                            }
                            return Err("Codex turn failed. Check the selected profile and its limits.".into());
                        }
                        events.send(json!({"type":"done","status":status})).map_err(|_| "NeoVan connection closed")?;
                        return Ok(());
                    }
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifiers_are_canonical() {
        assert!(valid_run_id("chat-2_a"));
        assert!(!valid_run_id("../chat:1"));
        assert!(profile_path("acc../bad").is_none());
        assert!(profile_path("acc02").is_none());
    }
    #[test]
    fn permission_modes_are_explicit() {
        assert_eq!(policy("inspect").0, "never");
        assert_eq!(policy("inspect").1["type"], "readOnly");
        assert_eq!(policy("prompt").1["type"], "readOnly");
        assert_eq!(policy("edits").1["type"], "workspaceWrite");
        assert_eq!(policy("autoaccept").1["type"], "dangerFullAccess");
    }
    #[test]
    fn images_are_limited_to_inline_supported_formats() {
        assert!(valid_images(&["data:image/png;base64,YWJj".into()]));
        assert!(!valid_images(&["https://example.com/image.png".into()]));
        assert!(!valid_images(&["data:image/svg+xml;base64,YWJj".into()]));
        assert!(!valid_images(&vec!["data:image/png;base64,YWJj".into(); 9]));
    }
    #[test]
    fn quota_and_account_results_do_not_expose_account_details() {
        assert_eq!(limit_reason(&json!({"codexErrorInfo":"usageLimitExceeded"})), Some("usageLimitExceeded"));
        assert_eq!(limit_reason(&json!({"codexErrorInfo":"unauthorized"})), None);
        let summary = account_summary(&json!({"account":{"type":"chatgpt","email":"private"}}),
            &json!({"ordinaryUsageAllowed":true,"rateLimits":{"primary":{"usedPercent":35,"resetsAt":123}}}));
        assert_eq!(summary["signedIn"], true);
        assert_eq!(summary["primary"]["usedPercent"], 35);
        assert!(summary.get("account").is_none());
        assert!(summary.get("email").is_none());
    }
}
