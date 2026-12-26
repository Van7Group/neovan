//! Local Codex app-server integration. Each turn owns its process and uses the
//! selected profile in place. Credentials are never read or copied by NeoVan.
use crate::job::Tree;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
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
    profiles.sort_by_key(|p| order(&p.id));
    profiles
}

// Profile 10 comes after profile 2.
fn order(id: &str) -> (String, u32) {
    let name = id.trim_end_matches(|c: char| c.is_ascii_digit());
    (name.into(), id[name.len()..].parse().unwrap_or(0))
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
    // The whole conversation, for a thread that is no longer on the disk.
    #[serde(default)]
    fresh_prompt: String,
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

// A window that has just loaded shows no turn of Codex. One left from before the reload would work unseen.
#[tauri::command]
pub fn codex_reset(state: tauri::State<'_, Runs>) {
    for runs in [&state.active, &state.logins] {
        if let Ok(runs) = runs.lock() { for tx in runs.values() { let _ = tx.send(Message::Stop); } }
    }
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

// Errors are short codes. The window has the words for them in every language.
#[tauri::command]
pub async fn codex_answer(
    state: tauri::State<'_, Runs>, request: Request, on_event: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    let result = answer(&state, request, &on_event).await;
    if let Err(ref code) = result {
        if code != LIMIT { let _ = on_event.send(json!({"type":"error", "code":code})); }
    }
    // Events can arrive after the command itself has returned. The window waits for this last one.
    let _ = on_event.send(json!({"type":"end"}));
    result
}

const LIMIT: &str = "limit";

async fn answer(state: &Runs, request: Request, on_event: &tauri::ipc::Channel<Value>) -> Result<(), String> {
    if !valid_run_id(&request.run_id) { return Err("start".into()); }
    let home = profile_path(&request.profile).ok_or("profile")?;
    let root = dunce::canonicalize(Path::new(&request.root)).map_err(|_| "folder")?;
    if !root.is_dir() { return Err("folder".into()); }
    if !matches!(request.mode.as_str(), "prompt" | "edits" | "autoaccept" | "inspect") {
        return Err("start".into());
    }
    if !valid_images(&request.images) { return Err("images".into()); }
    let (tx, rx) = mpsc::channel();
    let active = state.active.clone();
    {
        let mut runs = active.lock().map_err(|_| "start")?;
        if runs.contains_key(&request.run_id) { return Err("start".into()); }
        runs.insert(request.run_id.clone(), tx.clone());
    }
    let registration = Registration { active, id: request.run_id.clone() };
    let events = on_event.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _registration = registration;
        run(request, home, root, tx, rx, &events)
    }).await.map_err(|_| "closed".to_string())?
}

// Keep the child and its descendants contained even if a protocol error occurs.
struct Process(Tree);
impl Drop for Process {
    fn drop(&mut self) { self.0.kill(); let _ = self.0.wait(); }
}

// npm puts a script on the PATH. The program itself lies inside the package.
#[cfg(windows)]
fn npm(dir: &Path) -> Option<PathBuf> {
    let (platform, triple) = if cfg!(target_arch = "aarch64") { ("codex-win32-arm64", "aarch64-pc-windows-msvc") }
        else { ("codex-win32-x64", "x86_64-pc-windows-msvc") };
    let scope = dir.join("node_modules/@openai");
    [scope.join("codex/node_modules/@openai").join(platform), scope.join(platform), scope.join("codex")].iter()
        .flat_map(|package| ["bin", "codex"].map(|folder| package.join("vendor").join(triple).join(folder).join("codex.exe")))
        .find(|exe| exe.is_file())
}

fn executable(explicit: Option<&str>) -> Option<PathBuf> {
    let name = if cfg!(windows) { "codex.exe" } else { "codex" };
    if let Some(path) = explicit.filter(|s| !s.trim().is_empty()) {
        let path = Path::new(path);
        #[cfg(windows)]
        if path.is_absolute() && path.is_file() && path.file_name().is_some_and(|n| n.eq_ignore_ascii_case("codex.cmd")) {
            return npm(path.parent()?);
        }
        return (path.is_absolute() && path.is_file() &&
            path.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(name)))
            .then(|| path.to_owned());
    }
    if let Some(path) = env::var_os("PATH") {
        if let Some(exe) = env::split_paths(&path).filter(|p| p.is_absolute())
            .map(|p| p.join(name)).find(|p| p.is_file()) {
            return Some(exe);
        }
        #[cfg(windows)]
        if let Some(exe) = env::split_paths(&path).filter(|p| p.is_absolute() && p.join("codex.cmd").is_file())
            .find_map(|p| npm(&p)) { return Some(exe); }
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
    // A provider with keys of its own needs no account of OpenAI.
    json!({"signedIn":!account["account"].is_null() || account["requiresOpenaiAuth"] == false,"ordinaryUsageAllowed":limits["ordinaryUsageAllowed"],
        // Shown to the owner on this computer only.
        "email":account["account"]["email"],"plan":account["account"]["planType"],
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

// The name of an error, and the HTTP status where Codex knows one.
fn error_info(error: &Value) -> (&str, Option<u64>) {
    let info = &error["codexErrorInfo"];
    match info.as_object().and_then(|o| o.iter().next()) {
        Some((name, detail)) => (name, detail["httpStatusCode"].as_u64()),
        None => (info.as_str().unwrap_or(""), None),
    }
}

fn limit_reason(error: &Value) -> Option<&str> {
    let (reason, status) = error_info(error);
    if status == Some(429) { return Some("rateLimitExceeded"); }
    matches!(reason, "rateLimitExceeded" | "usageLimitExceeded" | "sessionBudgetExceeded" |
        "apiKeySpendLimitExceeded" | "projectSpendLimitExceeded" | "organizationSpendLimitExceeded" |
        "gatewaySpendLimitExceeded").then_some(reason)
}

fn error_code(error: &Value) -> &'static str {
    match error_info(error) {
        ("unauthorized", _) | (_, Some(401 | 403)) => "signIn",
        ("contextWindowExceeded", _) => "context",
        ("serverOverloaded" | "internalServerError" | "policyCapacityUnavailable" | "flexUnavailable", _) | (_, Some(500..=599)) => "busy",
        ("httpConnectionFailed" | "responseStreamConnectionFailed" | "responseStreamDisconnected" | "responseTooManyFailedAttempts", _) => "network",
        ("modelNotFound", _) => "model",
        ("cyberPolicy" | "bioPolicy" | "misalignmentPolicyViolation" | "tooManyDenials", _) => "policy",
        ("sandboxError", _) => "sandbox",
        _ => "turn",
    }
}

// What the agent does right now, in the kinds the window knows.
fn step(item: &Value) -> Option<(&'static str, String)> {
    let text = |value: &Value| value.as_str().unwrap_or("").to_string();
    match item["type"].as_str()? {
        "commandExecution" => {
            let actions: Vec<_> = item["commandActions"].as_array().into_iter().flatten().collect();
            let all = |kinds: &[&str]| !actions.is_empty() && actions.iter().all(|a| a["type"].as_str().is_some_and(|t| kinds.contains(&t)));
            let shown: Vec<_> = actions.iter().filter_map(|a| a["command"].as_str()).collect();
            Some((if all(&["read"]) { "read" } else if all(&["read", "search", "listFiles"]) { "search" } else { "run" },
                if shown.is_empty() { text(&item["command"]) } else { shown.join("; ") }))
        }
        "fileChange" => Some(("edit", paths(item).join(", "))),
        "mcpToolCall" => Some(("use", format!("{} {}", text(&item["server"]), text(&item["tool"])))),
        "webSearch" => Some(("web", text(&item["query"]))),
        _ => None,
    }
}

fn paths(item: &Value) -> Vec<&str> {
    item["changes"].as_array().into_iter().flatten().filter_map(|change| change["path"].as_str()).collect()
}

// What stands where Codex is about to put a file. Its own report does not say that the file was there.
// Null is no file. Nothing at all is returned for a file that undo could not bring back.
fn replaced(change: &Value) -> Option<Value> {
    let kind = &change["kind"];
    let path = if kind["type"] == "add" { &change["path"] } else { &kind["move_path"] };
    let path = Path::new(path.as_str()?);
    match fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Value::Null),
        Ok(meta) if meta.is_file() && meta.len() <= 2 * 1024 * 1024 => fs::read_to_string(path).ok().map(Value::String),
        _ => None,
    }
}

// Settings of one thread. Servers of tools run outside the sandbox, so a turn that may only look has
// none. Windows without a sandbox of Codex gives "read only" in place of the project, which would ask
// about every edit: the sandbox that needs no administrator is used then.
fn overrides(inspect: bool, servers: &Value, readiness: &Value) -> Value {
    let mut config = serde_json::Map::new();
    if inspect {
        let off: serde_json::Map<_, _> = servers.as_object().into_iter().flatten()
            .map(|(name, _)| (name.clone(), json!({"enabled":false}))).collect();
        if !off.is_empty() { config.insert("mcp_servers".into(), Value::Object(off)); }
    }
    if readiness["status"] == "notConfigured" { config.insert("windows.sandbox".into(), json!("unelevated")); }
    Value::Object(config)
}

fn server(home: PathBuf, cli: Option<&str>, root: Option<&Path>, inspect: bool, managed: bool, tx: mpsc::Sender<Message>)
    -> Result<(Process, std::process::ChildStdin), String> {
    let exe = executable(cli).ok_or("cli")?;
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
    let mut process = Process(Tree::new(command.spawn().map_err(|_| "cli")?));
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
    let inspect = request.mode == "inspect";
    let emit = |event: Value| events.send(event).map_err(|_| "closed".to_string());
    let (_process, mut input) = server(home, request.cli_path.as_deref(), Some(&root),
        inspect, request.profile.starts_with("nv"), tx)?;
    let (approval, sandbox_policy) = policy(&request.mode);
    let sandbox = match request.mode.as_str() {
        "prompt" | "inspect" => "read-only", "edits" => "workspace-write", _ => "danger-full-access",
    };
    // An old CLI does not know the flags of a turn that may only look, and ends at once.
    initialized(&mut input, &rx).map_err(|_| if inspect { "inspect" } else { "closed" })?;
    let mut readiness = Value::Null;
    if cfg!(windows) && matches!(request.mode.as_str(), "edits" | "inspect") {
        send(&mut input, json!({"id":2,"method":"windowsSandbox/readiness"}))?;
        readiness = response(&mut input, &rx, 2, Duration::from_secs(20)).unwrap_or(Value::Null);
    }
    let mut servers = Value::Null;
    if inspect {
        // Without this list the servers could not be turned off, so the turn does not start.
        send(&mut input, json!({"id":3,"method":"config/read","params":{"includeLayers":false,"cwd":root}}))?;
        servers = response(&mut input, &rx, 3, Duration::from_secs(20)).map_err(|_| "inspect")?["config"]["mcp_servers"].take();
    }
    let params = json!({"cwd":root,"approvalPolicy":approval,"sandbox":sandbox,"approvalsReviewer":"user",
        "config":overrides(inspect, &servers, &readiness)});
    let mut thread = None;
    let mut prompt = &request.prompt;
    if let Some(id) = &request.thread_id {
        let mut params = params.clone();
        params["threadId"] = json!(id);
        send(&mut input, json!({"id":4,"method":"thread/resume","params":params}))?;
        thread = response(&mut input, &rx, 4, Duration::from_secs(90)).ok();
        // The thread is gone. A new one gets the whole conversation.
        if thread.is_none() && !request.fresh_prompt.is_empty() { prompt = &request.fresh_prompt; }
    }
    let thread = match thread {
        Some(thread) => thread,
        None => {
            send(&mut input, json!({"id":5,"method":"thread/start","params":params}))?;
            response(&mut input, &rx, 5, Duration::from_secs(90)).map_err(|_| "thread")?
        }
    };
    let thread_id = thread["thread"]["id"].as_str().ok_or("thread")?.to_string();
    emit(json!({"type":"thread","threadId":thread_id}))?;
    if request.mode == "edits" && thread["sandbox"]["type"] == "readOnly" { emit(json!({"type":"access"}))?; }
    let mut content = vec![json!({"type":"text","text":prompt,"text_elements":[]})];
    content.extend(request.images.iter().map(|image| json!({"type":"image","url":image})));
    send(&mut input, json!({"id":6,"method":"turn/start","params":{"threadId":thread_id,"input":content,
        "cwd":root,"approvalPolicy":approval,"approvalsReviewer":"user","sandboxPolicy":sandbox_policy}}))?;

    let mut deadline = Some(Instant::now() + Duration::from_secs(90));
    let mut pending: HashMap<String, Value> = HashMap::new();
    let mut edits: HashMap<String, Value> = HashMap::new();
    // How much of a message has been sent. Its end is compared with the whole text.
    let mut streamed: HashMap<String, usize> = HashMap::new();
    let mut sequence = 0u64;
    // Something was written or done that a second try would repeat. Thinking is not.
    let mut partial = false;
    let mut windows = [Value::Null, Value::Null];
    let mut problem = Value::Null;
    loop {
        let message = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if deadline.is_some_and(|end| Instant::now() >= end) { return Err("timeout".into()); }
                continue;
            }
            Err(_) => return Err("closed".into()),
        };
        let wire = match message {
            Message::Stop => return emit(json!({"type":"done","status":"interrupted"})),
            Message::Closed => return Err("closed".into()),
            Message::Decision(id, allow) => {
                if let Some(wire_id) = pending.remove(&id) {
                    send(&mut input, json!({"id":wire_id,"result":{"decision":if allow {"accept"} else {"decline"}}}))?;
                }
                continue;
            }
            Message::Wire(wire) => wire,
        };
        let params = &wire["params"];
        if let Some(id) = wire.get("id") {
            let Some(method) = wire.get("method").and_then(Value::as_str) else {
                if id.as_u64() == Some(6) {
                    if wire.get("error").is_some() { return Err("turn".into()); }
                    deadline = None;
                }
                continue;
            };
            let edit = params["itemId"].as_str().and_then(|id| edits.get(id)).cloned().unwrap_or(Value::Null);
            let question = match method {
                _ if inspect => None,
                "item/commandExecution/requestApproval" => Some(json!({"kind":"run","description":params["command"].as_str()
                    .or_else(|| params["reason"].as_str()).unwrap_or("Run command")})),
                "item/fileChange/requestApproval" => Some(json!({"kind":"write","changes":edit["changes"],
                    "description":if edit.is_null() { "Change project files".into() } else { paths(&edit).join("\n") }})),
                _ => None,
            };
            let Some(mut question) = question else {
                send(&mut input, json!({"id":id,"error":{"code":-32601,"message":"Unsupported request"}}))?;
                continue;
            };
            partial = true;
            sequence += 1;
            let approval_id = format!("{}:{sequence}", request.run_id);
            pending.insert(approval_id.clone(), id.clone());
            question["type"] = json!("approval");
            question["id"] = json!(approval_id);
            emit(question)?;
            continue;
        }
        if params["threadId"].as_str().is_some_and(|id| id != thread_id) { continue; }
        let item = &params["item"];
        let id = item["id"].as_str().unwrap_or("");
        let started = wire["method"] == "item/started";
        match wire["method"].as_str().unwrap_or("") {
            "account/rateLimits/updated" => for (window, key) in windows.iter_mut().zip(["primary", "secondary"]) {
                // An update names only what has changed.
                if !params["rateLimits"][key].is_null() { *window = params["rateLimits"][key].clone(); }
            },
            "error" if params["willRetry"] != true => problem = params["error"].clone(),
            "item/agentMessage/delta" => if let (Some(id), Some(delta)) = (params["itemId"].as_str(), params["delta"].as_str()) {
                partial = true;
                *streamed.entry(id.into()).or_default() += delta.len();
                emit(json!({"type":"delta","id":id,"text":delta}))?;
            },
            "item/started" | "item/completed" => {
                if !matches!(item["type"].as_str(), Some("userMessage" | "hookPrompt" | "reasoning")) && (item["type"] != "agentMessage" || !started) {
                    partial = true;
                }
                if started && item["type"] == "fileChange" {
                    let mut item = item.clone();
                    for change in item["changes"].as_array_mut().into_iter().flatten() {
                        if let Some(old) = replaced(change) { change["old"] = old; }
                    }
                    edits.insert(id.into(), item);
                }
                if let Some((kind, text)) = step(item) {
                    emit(if started { json!({"type":"step","id":id,"kind":kind,"text":text}) } else { json!({"type":"step","id":id}) })?;
                }
                if started { continue; }
                if item["type"] == "agentMessage" {
                    let text = item["text"].as_str().unwrap_or("");
                    if let Some(rest) = text.get(streamed.get(id).copied().unwrap_or(0)..).filter(|rest| !rest.is_empty()) {
                        emit(json!({"type":"delta","id":id,"text":rest}))?;
                    }
                }
                if item["type"] == "fileChange" && item["status"] == "completed" {
                    let known = edits.get(id).map(|edit| &edit["changes"]);
                    for (at, change) in item["changes"].as_array().into_iter().flatten().enumerate() {
                        let mut change = change.clone();
                        let seen = known.and_then(|all| all.get(at)).filter(|seen| seen["path"] == change["path"]);
                        if let Some(old) = seen.and_then(|seen| seen.get("old")) { change["old"] = old.clone(); }
                        emit(json!({"type":"change","change":change}))?;
                    }
                }
            }
            "turn/completed" => {
                let turn = &params["turn"];
                if turn["status"].as_str().unwrap_or("failed") != "failed" {
                    return emit(json!({"type":"done","status":turn["status"]}));
                }
                let error = if turn["error"].is_null() { &problem } else { &turn["error"] };
                let Some(reason) = limit_reason(error) else { return Err(error_code(error).into()) };
                // Only the windows that are used up count, and all of them have to come back.
                let resets_at = windows.iter().filter(|w| w["usedPercent"].as_f64().is_some_and(|used| used >= 100.0))
                    .filter_map(|w| w["resetsAt"].as_i64()).max();
                emit(json!({"type":"limit","reason":reason,"partial":partial && !inspect,"resetsAt":resets_at}))?;
                return Err(LIMIT.into());
            }
            _ => {}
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
        let mut ids = ["nv10", "default", "acc10", "acc2", "nv2"];
        ids.sort_by_key(|id| order(id));
        assert_eq!(ids, ["acc2", "acc10", "default", "nv2", "nv10"]);
    }
    #[test]
    fn a_turn_that_only_looks_starts_no_servers() {
        let servers = json!({"git.hub":{"command":"x"},"b":{}});
        let config = overrides(true, &servers, &json!({"status":"ready"}));
        assert_eq!(config, json!({"mcp_servers":{"git.hub":{"enabled":false},"b":{"enabled":false}}}));
        assert_eq!(overrides(false, &servers, &json!({"status":"notConfigured"})), json!({"windows.sandbox":"unelevated"}));
        assert_eq!(overrides(true, &Value::Null, &Value::Null), json!({}));
    }
    #[test]
    fn errors_keep_their_reason() {
        assert_eq!(error_code(&json!({"codexErrorInfo":"unauthorized"})), "signIn");
        assert_eq!(error_code(&json!({"codexErrorInfo":{"responseTooManyFailedAttempts":{"httpStatusCode":401}}})), "signIn");
        assert_eq!(error_code(&json!({"codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":null}}})), "network");
        assert_eq!(error_code(&json!({"codexErrorInfo":"contextWindowExceeded"})), "context");
        assert_eq!(error_code(&Value::Null), "turn");
        assert_eq!(limit_reason(&json!({"codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":429}}})), Some("rateLimitExceeded"));
    }
    #[test]
    fn steps_say_what_runs() {
        let run = |actions: Value| step(&json!({"type":"commandExecution","command":"powershell -Command 'x'","commandActions":actions})).unwrap();
        assert_eq!(run(json!([{"type":"unknown","command":"npm test"}])), ("run", "npm test".into()));
        assert_eq!(run(json!([{"type":"read","command":"Get-Content a"}])), ("read", "Get-Content a".into()));
        assert_eq!(run(json!([])), ("run", "powershell -Command 'x'".into()));
        assert!(step(&json!({"type":"reasoning"})).is_none());
    }
    #[test]
    fn a_file_that_will_be_replaced_is_remembered() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        let add = json!({"path":path,"kind":{"type":"add"},"diff":"new"});
        assert_eq!(replaced(&add), Some(Value::Null));
        fs::write(&path, "old").unwrap();
        assert_eq!(replaced(&add), Some(json!("old")));
        fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(replaced(&add), None);
        assert_eq!(replaced(&json!({"path":path,"kind":{"type":"update","move_path":null}})), None);
    }
    #[cfg(windows)]
    #[test]
    fn a_codex_from_npm_is_found() {
        let dir = tempfile::tempdir().unwrap();
        let triple = if cfg!(target_arch = "aarch64") { ("arm64", "aarch64") } else { ("x64", "x86_64") };
        let bin = dir.path().join(format!("node_modules/@openai/codex/node_modules/@openai/codex-win32-{}/vendor/{}-pc-windows-msvc/bin", triple.0, triple.1));
        let shim = dir.path().join("codex.cmd");
        fs::write(&shim, "").unwrap();
        assert!(executable(shim.to_str()).is_none());
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("codex.exe"), "").unwrap();
        assert_eq!(executable(shim.to_str()).unwrap(), bin.join("codex.exe"));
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
    fn the_window_gets_the_address_and_the_plan_but_no_other_account_details() {
        assert_eq!(limit_reason(&json!({"codexErrorInfo":"usageLimitExceeded"})), Some("usageLimitExceeded"));
        assert_eq!(limit_reason(&json!({"codexErrorInfo":"unauthorized"})), None);
        let summary = account_summary(&json!({"account":{"type":"chatgpt","email":"a@b.c","planType":"plus","workspaceName":"private"},"userId":"private"}),
            &json!({"ordinaryUsageAllowed":true,"rateLimits":{"primary":{"usedPercent":35,"resetsAt":123}}}));
        assert_eq!(summary["signedIn"], true);
        assert_eq!(summary["primary"]["usedPercent"], 35);
        assert!(summary.get("account").is_none());
        assert_eq!((&summary["email"], &summary["plan"]), (&json!("a@b.c"), &json!("plus")));
        assert!(!summary.to_string().contains("private"));
    }
}
