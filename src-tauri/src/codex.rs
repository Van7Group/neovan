//! Local Codex app-server integration. A turn has a process of its own, which stays for the next
//! message: starting the program again takes far longer than an answer. The selected profile is
//! used in place. Credentials are never read or copied by NeoVan.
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
    warm: Arc<Mutex<Warm>>,
}

// What a process was started for. Its rights and servers of tools are settled at the start.
#[derive(Clone, PartialEq)]
struct Key { profile: String, cli: Option<String>, root: Option<PathBuf> }

impl Key {
    // Only a turn that may just look depends on the folder: the servers to turn off can be named in it.
    // All others share one process, because a start may take a minute on a busy computer.
    fn new(profile: String, cli: Option<String>, mode: &str, root: &Path) -> Self {
        Self { root: (mode == "inspect").then(|| root.to_owned()), profile, cli }
    }
}

struct Host {
    key: Key,
    process: Process,
    input: std::process::ChildStdin,
    tx: mpsc::Sender<Message>,
    rx: mpsc::Receiver<Message>,
    // The number of the last request.
    last: u64,
    // What the settings of a thread are made of.
    servers: Value,
    readiness: Value,
    // Conversations this process holds: their settings, and whether the project is read only in them.
    threads: HashMap<String, (Value, bool)>,
    idle: Instant,
}

impl Host {
    fn next(&mut self) -> u64 { self.last += 1; self.last }

    fn ask(&mut self, method: &str, params: Value, seconds: u64) -> Result<Value, String> {
        let id = self.next();
        send(&mut self.input, json!({"id":id,"method":method,"params":params}))?;
        response(&mut self.input, &self.rx, id, Duration::from_secs(seconds))
    }

    fn config(&self, mode: &str) -> Value {
        let sandboxed = matches!(mode, "edits" | "inspect");
        overrides(self.key.root.is_some(), &self.servers, if sandboxed { &self.readiness } else { &Value::Null })
    }

    // The settings of a thread stay as they were when it was opened.
    fn fits(&self, thread: Option<&str>, mode: &str) -> bool {
        thread.and_then(|id| self.threads.get(id)).is_none_or(|(config, _)| *config == self.config(mode))
    }

    // Nothing left from the last turn may reach the next one.
    fn alive(&mut self) -> bool {
        while let Ok(message) = self.rx.try_recv() {
            if matches!(message, Message::Closed) { return false; }
        }
        matches!(self.process.0.try_wait(), Ok(None))
    }
}

// Processes that wait for the next message, and those that are being started or asked right now.
#[derive(Default)]
struct Warm { hosts: Vec<Host>, starting: Vec<Key> }

const WARM: usize = 2;
const IDLE: Duration = Duration::from_secs(600);

fn take(warm: &Mutex<Warm>, key: &Key, mode: &str, thread: Option<&str>, stop: &mpsc::Receiver<Message>) -> Result<Option<Host>, String> {
    loop {
        {
            let mut warm = warm.lock().map_err(|_| "start")?;
            let mut found = None;
            let holds = |host: &Host| thread.is_some_and(|id| host.threads.contains_key(id));
            while let Some(at) = warm.hosts.iter().position(|h| h.key == *key && holds(h) && h.fits(thread, mode))
                .or_else(|| warm.hosts.iter().position(|h| h.key == *key && h.fits(thread, mode))) {
                let mut host = warm.hosts.swap_remove(at);
                if host.alive() { found = Some(host); break; }
            }
            if found.is_some() || !warm.starting.contains(key) {
                // The conversation goes on here, so a copy in another process would be out of date.
                warm.hosts.retain(|host| !holds(host));
                return Ok(found);
            }
        }
        if let Ok(Message::Stop) = stop.recv_timeout(Duration::from_millis(100)) { return Err("closed".into()); }
    }
}

fn keep(warm: &Arc<Mutex<Warm>>, mut host: Host) {
    host.idle = Instant::now();
    let Ok(mut all) = warm.lock() else { return };
    all.hosts.push(host);
    while all.hosts.len() > WARM {
        let Some(oldest) = (0..all.hosts.len()).min_by_key(|&at| all.hosts[at].idle) else { break };
        all.hosts.swap_remove(oldest);
    }
    let warm = Arc::clone(warm);
    std::thread::spawn(move || {
        std::thread::sleep(IDLE + Duration::from_secs(1));
        if let Ok(mut all) = warm.lock() { all.hosts.retain(|host| host.idle.elapsed() < IDLE); }
    });
}

// Marks a key as busy with its start. Another request for it waits instead of starting a second process.
struct Starting { warm: Arc<Mutex<Warm>>, key: Key }
impl Drop for Starting {
    fn drop(&mut self) {
        if let Ok(mut warm) = self.warm.lock() {
            if let Some(at) = warm.starting.iter().position(|key| *key == self.key) { warm.starting.swap_remove(at); }
        }
    }
}

// A sign-in changes the account, which a running process would not notice.
fn forget(warm: &Mutex<Warm>, profile: &str) {
    if let Ok(mut warm) = warm.lock() { warm.hosts.retain(|host| host.key.profile != profile); }
}

// The folder of a turn. A chat without a project gets an empty one and may only look.
fn place(folders: &crate::project::Folders, root: &str, mode: &str) -> Result<PathBuf, String> {
    if root.is_empty() {
        if mode != "inspect" { return Err("folder".into()); }
        let path = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("folder")?).join("group.van7.neovan/codex-chat");
        fs::create_dir_all(&path).map_err(|_| "folder")?;
        return dunce::canonicalize(path).map_err(|_| "folder".into());
    }
    folders.granted(Path::new(root)).map_err(|_| "folder")?;
    let root = dunce::canonicalize(root).map_err(|_| "folder")?;
    if root.is_dir() { Ok(root) } else { Err("folder".into()) }
}

fn known_mode(mode: &str) -> bool { matches!(mode, "prompt" | "edits" | "autoaccept" | "inspect") }

// The name of a model or of an effort, as Codex lists them.
fn valid_name(name: &Option<String>) -> bool {
    name.as_ref().is_none_or(|n| !n.is_empty() && n.len() <= 100 && n.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_./:".contains(&b)))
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
    // Without them Codex takes what its own settings say.
    model: Option<String>,
    effort: Option<String>,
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
    state: tauri::State<'_, Runs>, folders: tauri::State<'_, crate::project::Folders>, request: Request, on_event: tauri::ipc::Channel<Value>,
) -> Result<(), String> {
    let result = answer(&state, &folders, request, &on_event).await;
    if let Err(ref code) = result {
        if code != LIMIT { let _ = on_event.send(json!({"type":"error", "code":code})); }
    }
    // Events can arrive after the command itself has returned. The window waits for this last one.
    let _ = on_event.send(json!({"type":"end"}));
    result
}

const LIMIT: &str = "limit";

async fn answer(state: &Runs, folders: &crate::project::Folders, request: Request, on_event: &tauri::ipc::Channel<Value>) -> Result<(), String> {
    if !valid_run_id(&request.run_id) { return Err("start".into()); }
    let home = profile_path(&request.profile).ok_or("profile")?;
    if !known_mode(&request.mode) || !valid_name(&request.model) || !valid_name(&request.effort) { return Err("start".into()); }
    let root = place(folders, &request.root, &request.mode)?;
    if !valid_images(&request.images) { return Err("images".into()); }
    let (tx, rx) = mpsc::channel();
    let active = state.active.clone();
    {
        let mut runs = active.lock().map_err(|_| "start")?;
        if runs.contains_key(&request.run_id) { return Err("start".into()); }
        runs.insert(request.run_id.clone(), tx.clone());
    }
    let registration = Registration { active: active.clone(), id: request.run_id.clone() };
    let events = on_event.clone();
    let warm = state.warm.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _registration = registration;
        run(request, home, root, tx, rx, &active, &warm, &events)
    }).await.map_err(|_| "closed".to_string())?
}

// Starts the program before the first message, so the answer does not wait for it.
#[tauri::command]
pub async fn codex_warm(state: tauri::State<'_, Runs>, folders: tauri::State<'_, crate::project::Folders>,
                        profile: String, root: String, mode: String, cli_path: Option<String>) -> Result<(), String> {
    if !known_mode(&mode) { return Err("start".into()); }
    let home = profile_path(&profile).ok_or("profile")?;
    let key = Key::new(profile, cli_path, &mode, &place(&folders, &root, &mode)?);
    let warm = state.warm.clone();
    {
        let mut all = warm.lock().map_err(|_| "start")?;
        if all.starting.contains(&key) || all.hosts.iter().any(|host| host.key == key) { return Ok(()); }
        all.starting.push(key.clone());
    }
    let starting = Starting { warm: warm.clone(), key: key.clone() };
    tauri::async_runtime::spawn_blocking(move || {
        let _starting = starting;
        let (tx, rx) = mpsc::channel();
        launch(key, home, tx, rx).map(|host| keep(&warm, host))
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

// Every update of the desktop app leaves its copy in a folder with a new name.
#[cfg(windows)]
fn newest(dir: &Path) -> Option<PathBuf> {
    fs::read_dir(dir).ok()?.flatten().map(|entry| entry.path().join("codex.exe"))
        .filter_map(|exe| { let meta = fs::metadata(&exe).ok()?; meta.is_file().then_some((meta.modified().ok()?, exe)) })
        .max().map(|(_, exe)| exe)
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
    // The desktop app runs a copy of its own, because Windows does not let other programs start
    // the one inside the Store package.
    #[cfg(windows)]
    if let Some(exe) = env::var_os("LOCALAPPDATA").and_then(|local| newest(&PathBuf::from(local).join("OpenAI/Codex/bin"))) {
        return Some(exe);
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
    // Seconds as a rule, but a computer short of memory was seen to take most of a minute.
    response(input, rx, 1, Duration::from_secs(150))?;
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
    let warm = state.warm.clone();
    forget(&warm, &profile);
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
            let (_process, mut input) = server(home, cli_path.as_deref(), false, true, tx)?;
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
                        forget(&warm, &profile);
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
    tauri::async_runtime::spawn_blocking(move || ready_rx.recv_timeout(Duration::from_secs(220))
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

// The models of an account in the order of Codex, without the hidden ones.
fn model_list(list: &Value) -> Value {
    list["data"].as_array().into_iter().flatten().filter(|m| m["hidden"] != true && m["model"].is_string()).map(|m| json!({
        "id":m["model"],"name":m["displayName"],"about":m["description"],"standard":m["isDefault"] == true,
        "effort":m["defaultReasoningEffort"],
        "efforts":m["supportedReasoningEfforts"].as_array().into_iter().flatten().map(|e| e["reasoningEffort"].clone()).collect::<Vec<_>>(),
    })).collect()
}

fn account(mut ask: impl FnMut(&str, Value, u64) -> Result<Value, String>) -> Result<Value, String> {
    let account = ask("account/read", json!({"refreshToken":false}), 30)?;
    let mut limits = Value::Null;
    if !account["account"].is_null() { limits = ask("account/rateLimits/read", Value::Null, 20).unwrap_or(Value::Null); }
    let mut summary = account_summary(&account, &limits);
    // No list is not an empty list: the window keeps the one it has.
    if summary["signedIn"] == true { summary["models"] = ask("model/list", json!({}), 30).map(|list| model_list(&list)).unwrap_or(Value::Null); }
    Ok(summary)
}

#[tauri::command]
pub async fn codex_account(state: tauri::State<'_, Runs>, profile: String, cli_path: Option<String>,
                           stay: Option<bool>) -> Result<Value, String> {
    let home = profile_path(&profile).ok_or("Codex profile not found")?;
    let warm = state.warm.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // A process that waits for the next message answers at once.
        let ours = |key: &Key| key.profile == profile && key.cli == cli_path;
        let waiting = loop {
            let Ok(mut all) = warm.lock() else { break None };
            if let Some(at) = all.hosts.iter().position(|host| ours(&host.key)) {
                let host = all.hosts.swap_remove(at);
                all.starting.push(host.key.clone());
                break Some(host);
            }
            if !all.starting.iter().any(ours) {
                if stay == Some(true) { all.starting.push(Key { profile: profile.clone(), cli: cli_path.clone(), root: None }); }
                break None;
            }
            drop(all);
            std::thread::sleep(Duration::from_millis(100));
        };
        if let Some(mut host) = waiting {
            let _starting = Starting { warm: warm.clone(), key: host.key.clone() };
            if host.alive() {
                if let Ok(summary) = account(|method, params, seconds| host.ask(method, params, seconds)) {
                    if summary["signedIn"] == true { keep(&warm, host); return Ok(summary); }
                }
            }
        }
        let (tx, rx) = mpsc::channel();
        if stay == Some(true) {
            // The account that answers next: its first message goes to this process.
            let key = Key { profile, cli: cli_path, root: None };
            let _starting = Starting { warm: warm.clone(), key: key.clone() };
            let mut host = launch(key, home, tx, rx)?;
            let summary = account(|method, params, seconds| host.ask(method, params, seconds))?;
            if summary["signedIn"] == true { keep(&warm, host); }
            return Ok(summary);
        }
        let (_process, mut input) = server(home, cli_path.as_deref(), false, profile.starts_with("nv"), tx)?;
        initialized(&mut input, &rx)?;
        let mut id = 1;
        account(|method, params, seconds| {
            id += 1;
            send(&mut input, json!({"id":id,"method":method,"params":params}))?;
            response(&mut input, &rx, id, Duration::from_secs(seconds))
        })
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

fn server(home: PathBuf, cli: Option<&str>, inspect: bool, managed: bool, tx: mpsc::Sender<Message>)
    -> Result<(Process, std::process::ChildStdin), String> {
    let exe = executable(cli).ok_or("cli")?;
    let mut command = Command::new(exe);
    command.args(["app-server", "--stdio"])
        // Not the project: a process that waits would keep its folder from being moved. Each thread names its own.
        .current_dir(&home).env("CODEX_HOME", &home).env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY")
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

// Remembers a conversation this process now holds.
fn opened(host: &mut Host, config: &Value, thread: &Value) -> Result<String, String> {
    let id = thread["thread"]["id"].as_str().ok_or("thread")?.to_string();
    host.threads.insert(id.clone(), (config.clone(), thread["sandbox"]["type"] == "readOnly"));
    Ok(id)
}

fn launch(key: Key, home: PathBuf, tx: mpsc::Sender<Message>, rx: mpsc::Receiver<Message>) -> Result<Host, String> {
    let inspect = key.root.is_some();
    let (process, mut input) = server(home, key.cli.as_deref(), inspect, key.profile.starts_with("nv"), tx.clone())?;
    // An old CLI does not know the flags of a turn that may only look, and ends at once.
    initialized(&mut input, &rx).map_err(|_| if inspect { "inspect" } else { "closed" })?;
    let mut host = Host { key, process, input, tx, rx, last: 1, servers: Value::Null, readiness: Value::Null, threads: HashMap::new(), idle: Instant::now() };
    if cfg!(windows) {
        host.readiness = host.ask("windowsSandbox/readiness", Value::Null, 20).unwrap_or(Value::Null);
    }
    if let Some(root) = host.key.root.clone() {
        // Without this list the servers could not be turned off, so the turn does not start.
        host.servers = host.ask("config/read", json!({"includeLayers":false,"cwd":root}), 20).map_err(|_| "inspect")?["config"]["mcp_servers"].take();
    }
    Ok(host)
}

type Active = Arc<Mutex<HashMap<String, mpsc::Sender<Message>>>>;

#[allow(clippy::too_many_arguments)]
fn run(request: Request, home: PathBuf, root: PathBuf, tx: mpsc::Sender<Message>, rx: mpsc::Receiver<Message>,
       active: &Active, warm: &Arc<Mutex<Warm>>, events: &tauri::ipc::Channel<Value>) -> Result<(), String> {
    let key = Key::new(request.profile.clone(), request.cli_path.clone(), &request.mode, &root);
    let mut host = match take(warm, &key, &request.mode, request.thread_id.as_deref(), &rx)? {
        Some(host) => {
            // From here on Stop and the answers of the user go to the process that does the work.
            active.lock().map_err(|_| "start")?.insert(request.run_id.clone(), host.tx.clone());
            if let Ok(Message::Stop) = rx.try_recv() { keep(warm, host); return Ok(()); }
            host
        }
        None => launch(key, home, tx, rx)?,
    };
    // After a failure the next message gets a new process.
    if turn(&request, &root, &mut host, |event| events.send(event).map_err(|_| "closed".to_string()))? { keep(warm, host); }
    Ok(())
}

// Resolves to whether the process can take another turn.
fn turn(request: &Request, root: &Path, host: &mut Host, emit: impl Fn(Value) -> Result<(), String>) -> Result<bool, String> {
    let inspect = request.mode == "inspect";
    let (approval, sandbox_policy) = policy(&request.mode);
    let sandbox = match request.mode.as_str() {
        "prompt" | "inspect" => "read-only", "edits" => "workspace-write", _ => "danger-full-access",
    };
    let config = host.config(&request.mode);
    let params = json!({"cwd":root,"approvalPolicy":approval,"sandbox":sandbox,"approvalsReviewer":"user",
        "model":request.model,"config":config});
    let mut thread = None;
    let mut prompt = &request.prompt;
    if let Some(id) = &request.thread_id {
        if host.threads.contains_key(id) { thread = Some(id.clone()); }
        else {
            let mut params = params.clone();
            params["threadId"] = json!(id);
            if let Ok(found) = host.ask("thread/resume", params, 90) { thread = Some(opened(host, &config, &found)?); }
        }
        // The thread is gone. A new one gets the whole conversation.
        if thread.is_none() && !request.fresh_prompt.is_empty() { prompt = &request.fresh_prompt; }
    }
    let thread_id = match thread {
        Some(thread) => thread,
        None => {
            let made = host.ask("thread/start", params, 90).map_err(|_| "thread")?;
            opened(host, &config, &made)?
        }
    };
    emit(json!({"type":"thread","threadId":thread_id}))?;
    if request.mode == "edits" && host.threads.get(&thread_id).is_some_and(|(_, read_only)| *read_only) { emit(json!({"type":"access"}))?; }
    let mut content = vec![json!({"type":"text","text":prompt,"text_elements":[]})];
    content.extend(request.images.iter().map(|image| json!({"type":"image","url":image})));
    let asked = host.next();
    // Kept for the request that stops the turn.
    host.next();
    let Host { input, rx, .. } = host;
    send(input, json!({"id":asked,"method":"turn/start","params":{"threadId":thread_id,"input":content,"model":request.model,"effort":request.effort,
        "cwd":root,"approvalPolicy":approval,"approvalsReviewer":"user","sandboxPolicy":sandbox_policy}}))?;

    let mut turn_id = None;
    let mut stopping = false;
    // Commands at work. They end with the process, not with the turn.
    let mut commands = std::collections::HashSet::new();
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
                if deadline.is_some_and(|end| Instant::now() >= end) {
                    if stopping { emit(json!({"type":"done","status":"interrupted"}))?; return Ok(false); }
                    return Err("timeout".into());
                }
                continue;
            }
            Err(_) => return Err("closed".into()),
        };
        let wire = match message {
            Message::Stop => {
                // A command must not go on after Stop, so its process ends at once.
                let Some(turn) = turn_id.as_ref().filter(|_| !stopping && commands.is_empty()) else {
                    emit(json!({"type":"done","status":"interrupted"}))?;
                    return Ok(false);
                };
                let id = asked + 1;
                send(input, json!({"id":id,"method":"turn/interrupt","params":{"threadId":thread_id,"turnId":turn}}))?;
                stopping = true;
                deadline = Some(Instant::now() + Duration::from_secs(5));
                continue;
            }
            Message::Closed => return Err("closed".into()),
            Message::Decision(id, allow) => {
                if let Some(wire_id) = pending.remove(&id) {
                    send(input, json!({"id":wire_id,"result":{"decision":if allow {"accept"} else {"decline"}}}))?;
                }
                continue;
            }
            Message::Wire(wire) => wire,
        };
        let params = &wire["params"];
        if let Some(id) = wire.get("id") {
            let Some(method) = wire.get("method").and_then(Value::as_str) else {
                if id.as_u64() == Some(asked) {
                    if wire.get("error").is_some() { return Err("turn".into()); }
                    turn_id = wire["result"]["turn"]["id"].as_str().map(str::to_string);
                    if !stopping { deadline = None; }
                }
                continue;
            };
            let edit = params["itemId"].as_str().and_then(|id| edits.get(id)).cloned().unwrap_or(Value::Null);
            let question = match method {
                _ if inspect || stopping => None,
                "item/commandExecution/requestApproval" => Some(json!({"kind":"run","description":params["command"].as_str()
                    .or_else(|| params["reason"].as_str()).unwrap_or("Run command")})),
                "item/fileChange/requestApproval" => Some(json!({"kind":"write","changes":edit["changes"],
                    "description":if edit.is_null() { "Change project files".into() } else { paths(&edit).join("\n") }})),
                _ => None,
            };
            let Some(mut question) = question else {
                send(input, json!({"id":id,"error":{"code":-32601,"message":"Unsupported request"}}))?;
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
                if item["type"] == "commandExecution" {
                    if started { commands.insert(id.to_string()); } else { commands.remove(id); }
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
                if stopping || turn["status"].as_str().unwrap_or("failed") != "failed" {
                    emit(json!({"type":"done","status":if stopping { json!("interrupted") } else { turn["status"].clone() }}))?;
                    return Ok(true);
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
    fn a_turn_names_a_model_and_an_effort_only_in_plain_letters() {
        for name in [None, Some("gpt-5.6-luna".to_string()), Some("openai/gpt:free".into())] { assert!(valid_name(&name)); }
        for name in ["", "a b", "a\"b", &"a".repeat(101)] { assert!(!valid_name(&Some(name.to_string()))); }
    }

    #[test]
    fn the_window_gets_the_models_an_account_may_choose() {
        let list = json!({"data":[
            {"id":"x","model":"luna","displayName":"Luna","description":"Fast","hidden":false,"isDefault":true,"defaultReasoningEffort":"medium",
                "supportedReasoningEfforts":[{"reasoningEffort":"low","description":""},{"reasoningEffort":"high","description":""}]},
            {"id":"y","model":"old","hidden":true}]});
        assert_eq!(model_list(&list), json!([{"id":"luna","name":"Luna","about":"Fast","standard":true,"effort":"medium","efforts":["low","high"]}]));
        assert_eq!(model_list(&Value::Null), json!([]));
    }

    #[test]
    fn a_process_is_shared_between_projects_unless_a_turn_may_only_look() {
        let key = |mode: &str, root: &str| Key::new("nv1".into(), None, mode, Path::new(root));
        assert!(key("edits", "a") == key("edits", "b"));
        assert!(key("edits", "a") == key("prompt", "a"));
        assert!(key("edits", "a") != key("inspect", "a"));
        assert!(key("inspect", "a") != key("inspect", "b"));
    }

    #[cfg(windows)]
    #[test]
    fn the_newest_copy_of_the_desktop_app_is_used() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(newest(dir.path()), None);
        for (at, name) in ["old", "new", "tools"].iter().enumerate() {
            fs::create_dir(dir.path().join(name)).unwrap();
            let file = dir.path().join(name).join(if *name == "tools" { "rg.exe" } else { "codex.exe" });
            fs::File::create(file).unwrap().set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000 + at as u64)).unwrap();
        }
        assert_eq!(newest(dir.path()), Some(dir.path().join("new/codex.exe")));
    }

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
