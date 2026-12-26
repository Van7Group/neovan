use crate::job::Tree;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Component, Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering}, mpsc, Arc, Mutex, Weak},
    time::{Duration, Instant},
};

#[derive(Default)]
struct Gate {
    pending: Mutex<Option<(u32, mpsc::Sender<bool>)>>,
}

impl Gate {
    fn respond(&self, id: Option<u32>, allow: bool) -> bool {
        let Ok(mut slot) = self.pending.lock() else { return false };
        if slot.as_ref().is_some_and(|(key, _)| id.is_none() || id == Some(*key)) {
            if let Some((_, tx)) = slot.take() {
                return tx.send(allow).is_ok();
            }
        }
        false
    }

    fn ask(&self, tool: &Value, send: impl FnOnce(Value) -> bool) -> bool {
        // IDs must also be unique across gates, even with simultaneous prompts.
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let Ok(mut slot) = self.pending.lock() else { return false };
            if slot.is_some() { return false; }
            *slot = Some((id, tx));
        }
        // A person may step away from the dialog for a long while; Stop still
        // answers false through respond(), so waiting here cannot wedge the chat.
        let accepted = send(json!({"permission":id,"tool":tool})) && loop {
            match rx.recv_timeout(Duration::from_secs(300)) {
                Ok(allow) => break allow,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break false,
            }
        };
        self.respond(Some(id), false);
        accepted
    }
}

#[tauri::command]
pub fn answer_opencode(
    state: tauri::State<'_, Local>, id: u32, allow: bool, answer: Option<Value>, worker: Option<u8>, slot: Option<u8>,
) -> bool {
    state.channel_in(worker, slot).is_ok_and(|pool| {
        if let Ok(mut kept) = pool.answer.lock() { *kept = answer; }
        pool.gate.respond(Some(id), allow)
    })
}

#[derive(Clone, PartialEq, Eq)]
struct Project {
    root: PathBuf,
    build: bool,
    // Set only for write workers: the exact files or folders they may change.
    scope: Option<Vec<PathBuf>>,
}

// Case-insensitive component key, so overlap checks match the Windows file system in any language.
fn key(path: &Path) -> Vec<String> {
    dunce::simplified(path).components()
        .map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect()
}

fn overlaps(a: &[String], b: &[String]) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

// Turn plan-supplied relative paths into absolute entries under the project root.
fn scope_paths(root: &Path, items: &[String]) -> Result<Vec<PathBuf>, String> {
    if items.is_empty() || items.len() > 20 { return Err("scope".into()); }
    items.iter().map(|rel| {
        if rel.is_empty() || rel.len() > 300 || rel.contains(['*', '?', '<', '>', '|', '"']) {
            return Err("scope".to_string());
        }
        let mut path = root.to_owned();
        let mut named = false;
        for part in Path::new(rel).components() {
            match part {
                Component::CurDir => {}
                Component::Normal(name) if crate::project::allowed(name.to_str().unwrap_or("")) => {
                    path.push(name);
                    named = true;
                }
                _ => return Err("scope".into()),
            }
        }
        if named { Ok(path) } else { Err("scope".into()) }
    }).collect()
}

fn in_scope(path: &str, root: &Path, scope: &[PathBuf]) -> bool {
    let path = Path::new(path);
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    let wanted = key(path);
    if !scope.iter().any(|entry| wanted.starts_with(&key(entry))) { return false; }
    // A link inside the scope must not lead out of the project.
    // A link to nothing is there as well, and nobody knows where it leads.
    let mut probe = path;
    while fs::symlink_metadata(probe).is_err() {
        match probe.parent() { Some(up) => probe = up, None => return false }
    }
    dunce::canonicalize(probe).is_ok_and(|real| key(&real).starts_with(&key(root)))
}

// The same for a server folder. Its names differ by case, and only the server knows its links.
fn in_remote_scope(path: &str, dir: &str, root: &Path, scope: &[PathBuf]) -> bool {
    let Some(rel) = path.strip_prefix(dir).and_then(|r| r.strip_prefix('/')) else { return false };
    let parts: Vec<&str> = rel.split('/').collect();
    if parts.iter().any(|p| matches!(*p, "" | "." | "..")) { return false; }
    scope.iter().any(|entry| entry.strip_prefix(root).is_ok_and(|entry| {
        let entry: Vec<_> = entry.components().map(|c| c.as_os_str().to_string_lossy()).collect();
        !entry.is_empty() && entry.len() <= parts.len() && entry.iter().zip(&parts).all(|(a, b)| a == b)
    }))
}

fn edit_paths(tool: &Value) -> Vec<&str> {
    ["locations", "content"].iter().flat_map(|field| tool[*field].as_array().into_iter().flatten())
        .filter_map(|item| item["path"].as_str()).collect()
}

// Git runs programs named in its own folder, so writing there would be the same as running a command.
// Windows also knows the folder by a short name and ignores dots and spaces at the end.
fn git_parts(path: &str) -> usize {
    path.split(['/', '\\']).filter(|part| {
        let name = part.split(':').next().unwrap_or("").trim_end_matches(['.', ' ']).to_ascii_lowercase();
        name == ".git" || name.starts_with("git~")
    }).count()
}

fn edits_git(tool: &Value, root: &Path) -> bool {
    let input = &tool["rawInput"];
    let named = ["path", "filePath", "file_path", "from", "to"].iter().filter_map(|key| input[*key].as_str());
    // A patch names its files in lines of its own.
    let patched = ["patchText", "patch"].iter().filter_map(|key| input[*key].as_str()).flat_map(str::lines)
        .filter_map(|line| line.trim_start().strip_prefix("*** ")?.split_once(": ").map(|(_, path)| path.trim()));
    let own = git_parts(&root.to_string_lossy());
    let remote = crate::remote::place(root).is_some();
    edit_paths(tool).into_iter().chain(named).chain(patched).any(|path| {
        if git_parts(path) > if path.contains(':') || path.starts_with('/') { own } else { 0 } { return true; }
        if remote { return false; }
        // A link may lead there under another name.
        let mut probe = root.join(path);
        while fs::symlink_metadata(&probe).is_err() && probe.pop() {}
        dunce::canonicalize(&probe).is_ok_and(|real| git_parts(&real.to_string_lossy()) > own)
    })
}

// Folders of skills outside the project are open for reading only.
fn edits_skill(tool: &Value, root: &Path, dirs: &[PathBuf]) -> bool {
    matches!(tool["kind"].as_str(), Some("edit" | "move" | "delete")) && edit_paths(tool).iter().any(|path| {
        let mut probe = root.join(path);
        while !probe.exists() && probe.pop() {}
        let real = key(&dunce::canonicalize(&probe).unwrap_or(probe));
        !real.starts_with(&key(root)) && dirs.iter().any(|dir| real.starts_with(&key(dir)))
    })
}

fn edit_paths_in_scope(tool: &Value, root: &Path, scope: &[PathBuf]) -> bool {
    let paths = edit_paths(tool);
    let place = crate::remote::place(root);
    !paths.is_empty() && paths.iter().all(|p| match &place {
        Some(place) => in_remote_scope(p, &place.dir, root, scope) && crate::remote::inside(place, p),
        None => in_scope(p, root, scope),
    })
}

// "server_tool" belongs to a server the user added. Server names have no underscore.
fn from_server(name: &str, servers: &[String]) -> bool {
    name.split_once('_').is_some_and(|(server, tool)| !tool.is_empty() && servers.iter().any(|s| s == server))
}

fn permitted(tool: &Value, project: &Project, servers: &[String]) -> bool {
    // Child sessions require their own permission scope.
    if tool["_meta"].get("opencode/child-session").is_some() { return false; }
    let build = project.build;
    let input = &tool["rawInput"];
    match tool["name"].as_str() {
        Some("websearch") => return project.scope.is_none()
            && input["query"].as_str().is_some_and(|q| !q.trim().is_empty()),
        Some("webfetch") => return project.scope.is_none()
            && input["url"].as_str().is_some_and(|u| u.starts_with("https://") || u.starts_with("http://")),
        // Such a tool may change anything its server can, so only the implementing lead has it.
        Some(name) if from_server(name, servers) => return build && project.scope.is_none() && input.is_object(),
        _ => {}
    }
    match tool["kind"].as_str() {
        Some("read" | "search") => tool["rawInput"].is_object(),
        // Write workers never run commands; the lead checks the result.
        Some("execute") => build && project.scope.is_none() && tool["rawInput"]["command"].as_str()
            .is_some_and(|s| !s.trim().is_empty() && !s.contains('\0')),
        Some("edit" | "move" | "delete") => build && tool["rawInput"].is_object() && !edits_git(tool, &project.root)
            && project.scope.as_ref().is_none_or(|scope| edit_paths_in_scope(tool, &project.root, scope)),
        _ => false,
    }
}

// Project settings stay off: they could start plugins and servers of a folder nobody checked.
// Only its rules and skills are passed on, and only when they lie in the folder itself.
fn guidance(root: &Path) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let inside = |path: &PathBuf| match (dunce::canonicalize(root), dunce::canonicalize(path)) {
        (Ok(root), Ok(path)) => path.starts_with(root),
        _ => false,
    };
    let agents = root.join("AGENTS.md");
    // Without any rules the usual name is passed, so a file written later is found.
    let rules = if agents.is_file() { Some(agents).filter(inside) }
        else { Some(root.join("CLAUDE.md")).filter(|p| p.is_file() && inside(p)).or(Some(agents).filter(|p| fs::symlink_metadata(p).is_err())) };
    let skills = [".claude", ".agents", ".opencode"].map(|dir| root.join(dir).join("skills"));
    (rules.into_iter().collect(), skills.into_iter().filter(|p| p.is_dir() && inside(p)).collect())
}

// What the engine of a server may do when it works without this computer.
pub fn remote_setup(build: bool, found: &Value, there: &str) -> (Value, Value) {
    let permission = permissions(Some(build), false, &[]);
    (remote_config(&permission, found, there), permission)
}

fn remote_config(permission: &Value, found: &Value, there: &str) -> Value {
    json!({"permission":permission,"agent":{"title":{"disable":true}},"websearch":{"provider":"exa"},
        "instructions":found[0],"skills":found[1],"plugins":[format!("{there}/neovan-context")]})
}

// Tools the engine may offer. `build` is None without a project. OpenCode ends the whole
// turn when a tool call is declined, so a tool that `permitted` always refuses must be
// denied here: the model then never sees it. Only the lead loads skills, which are text.
fn permissions(build: Option<bool>, worker: bool, servers: &[String]) -> Value {
    let Some(build) = build else { return json!({"*":"deny"}) };
    let mut rules = json!({"*":"deny","read":"ask","glob":"ask","grep":"ask",
        "external_directory":"deny","task":"deny","subagent":"deny"});
    if build { rules["edit"] = json!("ask"); }
    if !worker {
        rules["skill"] = json!("allow");
        if build { rules["shell"] = json!("ask"); }
    }
    // Write workers keep to their files, everyone else may look things up.
    if !(worker && build) {
        for tool in ["websearch", "webfetch"] { rules[tool] = json!("ask"); }
    }
    if build && !worker {
        for server in servers { rules[format!("{server}_*")] = json!("ask"); }
    }
    rules
}

// A declined call still ends the turn (an edit outside a worker's files, a tool the engine
// offers regardless of its rules). The same session goes on after a short note, a few times.
const RESUMES: u8 = 3;
const RESUME_NOTE: &str = "The app declined your last tool call: that tool or path is not available in this task. \
Do not call it again. Continue the task with the other tools and finish it. If something cannot be done, say so.";

fn resumes(stop: &Value, refused: u8, used: u8) -> bool {
    stop == "cancelled" && refused > 0 && used < RESUMES
}

// Why a provider turned a request down, in a word of our own. The same rules as refusal.ts.
fn reason(code: u64, error: &Value) -> Option<&'static str> {
    fn words(value: &Value, out: &mut String) {
        match value {
            Value::String(s) if out.len() < 16_384 => { out.push_str(&s.to_lowercase()); out.push('\n'); }
            Value::Array(all) => all.iter().for_each(|v| words(v, out)),
            Value::Object(all) => all.values().for_each(|v| words(v, out)),
            _ => {}
        }
    }
    let mut said = String::new();
    words(error, &mut said);
    let has = |list: &[&str]| list.iter().any(|word| said.contains(word));
    if code == 402 || has(&["insufficient", "credit balance", "billing"]) { return Some("credit"); }
    if code == 413 || has(&["context length", "context window", "context_length", "too many tokens", "prompt is too long", "too large"]) { return Some("length"); }
    if code == 404 || (has(&["model"]) && has(&["not found", "not exist", "decommissioned", "no longer available", "not a valid model"])) { return Some("model"); }
    if has(&["not supported", "unsupported", "not support", "unknown parameter", "unrecognized", "invalid parameter"]) { return Some("parameter"); }
    None
}

// The provider turned the key down or its limit is used up. Another stored key may still work.
fn key_failure(error: &str) -> bool {
    error.starts_with("rate_limited") || error.ends_with(":credit")
        || ["http:401", "http:402", "http:403"].iter().any(|code| error.starts_with(code))
}

// Return a stable classification only. RPC error text may contain sensitive data.
// A server-provided pause is a plain number and may be appended to the limit.
fn rpc_failure(error: &Value) -> String {
    for field in ["/data/statusCode", "/data/status", "/data/error/statusCode", "/data/error/data/statusCode", "/code"] {
        if let Some(value) = error.pointer(field) {
            if value.as_u64() == Some(429) || value.as_str() == Some("429") {
                return match error.pointer("/data/retryAfterMs").and_then(Value::as_u64) {
                    Some(ms @ 1..=691_200_000) => format!("rate_limited:{ms}"),
                    _ => "rate_limited".into(),
                };
            }
        }
    }
    let name = error.pointer("/data/errorName").and_then(Value::as_str).unwrap_or_default();
    // The engine turns a refused key into its own error, without a status.
    if error["code"].as_i64() == Some(-32000) || name == "provider.auth" { return "http:401".into(); }
    // Wrong key, no credit or an unknown model at the user's own provider.
    for field in ["/data/statusCode", "/data/status", "/data/error/statusCode", "/data/error/data/statusCode"] {
        if let Some(code) = error.pointer(field).and_then(Value::as_u64).filter(|c| (400..500).contains(c)) {
            if code == 401 || code == 403 { return format!("http:{code}"); }
            return reason(code, error).map_or_else(|| format!("http:{code}"), |why| format!("http:{code}:{why}"));
        }
    }
    // The status may be missing, the kind of the error is not.
    match name {
        "provider.rate-limit" | "provider.free-limit" | "provider.go-limit" => {
            return rpc_failure(&json!({"data":{"status":429,"retryAfterMs":error["data"]["retryAfterMs"]}}));
        }
        "provider.quota" => return "http:402:credit".into(),
        // The provider's own trouble in the middle of an answer: another route may go on.
        "provider.internal" | "provider.transport" | "provider.timeout" => return "stalled".into(),
        _ => {}
    }
    if ["/data/statusCode", "/data/status"].iter().any(|f| error.pointer(f).and_then(Value::as_u64).is_some_and(|c| (500..600).contains(&c))) {
        return "stalled".into();
    }
    if name == "ServerUnavailable" {
        return "unavailable".into();
    }
    // The model ended without text. A refusal looks the same: the engine drops its words.
    if name == "empty-response" {
        return "empty_reply".into();
    }
    "rejected".into()
}

// The engine waits out a provider's limit in silence, for hours if told to, and only notes it in
// a session update. Short pauses are left to it. A longer one ends the request as a limit.
fn long_pause(update: &Value) -> Option<String> {
    let retry = update["_meta"].get("opencode/retry")?;
    let error = &retry["error"];
    // An overloaded model would be asked again without end.
    if retry["attempt"].as_u64().unwrap_or(0) >= 6 && error["status"].as_u64() != Some(429) && error["type"] != "provider.rate-limit" {
        return Some("stalled".into());
    }
    if error["type"] != "provider.rate-limit" && error["status"].as_u64() != Some(429) { return None; }
    let short = error["retryAfterMs"].as_u64().is_none_or(|ms| ms <= 15_000);
    if short && retry["attempt"].as_u64().unwrap_or(0) < 4 { return None; }
    Some(rpc_failure(&json!({"data":{"status":429,"retryAfterMs":error["retryAfterMs"]}})))
}

const IDLE: Duration = Duration::from_secs(300);

#[derive(Default)]
struct Pool {
    explore: bool,
    busy: AtomicBool,
    epoch: AtomicU64,
    gate: Gate,
    // What the user chose in a form of the agent, set just before the gate opens.
    answer: Arc<Mutex<Option<Value>>>,
    engine: Mutex<Option<Engine>>,
    // Stop must not wait for a blocked read on the RPC thread.
    current: Mutex<Weak<Mutex<Tree>>>,
    shared: Arc<Shared>,
}

// Agents that may run at once in one Orchestrator run. They share processes, so memory barely
// grows with the number.
const TEAM: usize = 6;
// Each of the three chats can hold a run of its own: agents 1..=6 belong to chat 1, 7..=12 to
// chat 2, 13..=18 to chat 3 (teamWorker in localOpenCode.ts). Runs never share a process, so
// stopping one leaves the others working.
const TEAMS: usize = LEADS - 1;
const WORKERS: usize = TEAM * TEAMS;

// Simultaneous lead chats. Each slot owns one engine process and permission gate,
// so several chats generate at once and stopping one leaves the others running.
// The TypeScript side allocates chat slots 1..=3 (LEAD_SLOTS); the next slot is
// reserved for next-message hints, which must never block a real chat.
const LEADS: usize = 4;

// Scopes currently held by the workers, so they can never write the same path.
type Claims = Arc<Mutex<[Vec<Vec<String>>; WORKERS]>>;

#[derive(Clone)]
pub struct Local([Arc<Pool>; LEADS], [Arc<Pool>; WORKERS], Claims);

// One process for read-only agents and one for write agents. Each agent has its own session.
// The two kinds never mix because permissions are fixed when a process starts.
#[derive(Default)]
struct Shared([Mutex<Option<Host>>; 2]);

struct Host {
    profile: u8,
    root: PathBuf,
    // The keys it was started with. After a change of key the next agent needs a new process.
    keys: Vec<(String, String)>,
    process: Arc<Process>,
    last: Instant,
}

const HOST_IDLE: Duration = Duration::from_secs(60);

impl Shared {
    fn reap(&self) {
        for host in &self.0 {
            if let Ok(mut slot) = host.try_lock() {
                let Some(h) = slot.as_mut() else { continue };
                if Arc::strong_count(&h.process) > 1 { h.last = Instant::now(); }
                else if h.last.elapsed() >= HOST_IDLE { slot.take(); }
            }
        }
    }

    fn clear(&self) {
        for host in &self.0 {
            if let Ok(mut slot) = host.try_lock() { slot.take(); }
        }
    }

    // A process that failed to open a session is not offered to the next agent.
    fn forget(&self, process: &Arc<Process>) {
        for host in &self.0 {
            if let Ok(mut slot) = host.lock() {
                if slot.as_ref().is_some_and(|h| Arc::ptr_eq(&h.process, process)) { slot.take(); }
            }
        }
    }
}

// Reserve before spawn_blocking so queued requests cannot outlive Stop.
struct Lease {
    pool: Arc<Pool>,
    epoch: u64,
    claim: Option<(Claims, usize)>,
    // The user's own provider keys, by provider name.
    keys: Vec<(String, String)>,
    // Servers added by address.
    own: crate::servers::Servers,
    // Which stored key of each provider that is.
    places: crate::providers::Places,
    // The provider whose key was turned down or used up, and which one it was.
    spent: Mutex<Option<(String, crate::providers::KeyPlace)>>,
    // MCP servers the user added, as the engine takes them.
    servers: Vec<Value>,
    // The user's own skills, for the lead of a project on this computer.
    skills: crate::skills::Allowed,
    // What a server folder was when the user gave access to it.
    folder: String,
}

impl Drop for Lease {
    fn drop(&mut self) {
        if let Some((claims, slot)) = &self.claim {
            if let Ok(mut all) = claims.lock() { all[*slot].clear(); }
        }
        self.pool.busy.store(false, Ordering::Release);
    }
}

impl Lease {
    fn current(&self) -> bool {
        self.pool.epoch.load(Ordering::Acquire) == self.epoch
    }
}

impl Default for Local {
    fn default() -> Self {
        let leads: [Arc<Pool>; LEADS] = std::array::from_fn(|_| Arc::new(Pool::default()));
        let shared: [Arc<Shared>; TEAMS] = std::array::from_fn(|_| Arc::default());
        let reap_shared = shared.clone();
        let weaks: Vec<_> = leads.iter().map(Arc::downgrade).collect();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(10));
            let mut any = false;
            for weak in &weaks {
                let Some(pool) = weak.upgrade() else { continue };
                any = true;
                if let Ok(mut slot) = pool.engine.try_lock() {
                    if slot.as_ref().is_some_and(|e| e.last.elapsed() >= IDLE) {
                        slot.take();
                    }
                };
            }
            if !any { break; }
            for shared in &reap_shared { shared.reap(); }
        });
        Self(leads, std::array::from_fn(|n| Arc::new(Pool {
            explore: true, shared: Arc::clone(&shared[n / TEAM]), ..Pool::default()
        })), Claims::default())
    }
}

impl Local {
    fn channel_in(&self, worker: Option<u8>, slot: Option<u8>) -> Result<&Arc<Pool>, String> {
        match worker {
            Some(n) if (1..=WORKERS).contains(&usize::from(n)) => Ok(&self.1[usize::from(n - 1)]),
            Some(_) => Err("worker".into()),
            None => {
                let n = slot.unwrap_or(1);
                if (1..=LEADS).contains(&usize::from(n)) { Ok(&self.0[usize::from(n - 1)]) }
                else { Err("slot".into()) }
            }
        }
    }

    #[cfg(test)]
    fn channel(&self, worker: Option<u8>) -> Result<&Arc<Pool>, String> {
        self.channel_in(worker, None)
    }

    #[cfg(test)]
    fn reserve(&self, worker: Option<u8>, scope: &[PathBuf]) -> Result<Lease, String> {
        self.reserve_in(worker, None, scope)
    }

    fn reserve_in(&self, worker: Option<u8>, slot: Option<u8>, scope: &[PathBuf]) -> Result<Lease, String> {
        let pool = self.channel_in(worker, slot)?;
        let epoch = pool.epoch.load(Ordering::Acquire);
        let keys: Vec<_> = scope.iter().map(|p| key(p)).collect();
        let mut claims = self.2.lock().map_err(|_| "busy")?;
        let slot = worker.map(|n| usize::from(n - 1));
        if let Some(me) = slot.filter(|_| !keys.is_empty()) {
            let taken = claims.iter().enumerate().filter(|(i, _)| *i != me).flat_map(|(_, held)| held);
            if taken.into_iter().any(|b| keys.iter().any(|a| overlaps(a, b))) { return Err("conflict".into()); }
        }
        if pool.busy.swap(true, Ordering::AcqRel) { return Err("busy".into()); }
        let claim = slot.filter(|_| !keys.is_empty()).map(|me| {
            claims[me] = keys;
            (Arc::clone(&self.2), me)
        });
        Ok(Lease { pool: Arc::clone(pool), epoch, claim, keys: Vec::new(), own: Default::default(), places: Default::default(), spent: Mutex::default(), servers: Vec::new(), skills: Default::default(), folder: String::new() })
    }

    pub fn stop(&self) {
        for pool in &self.0 { pool.stop(); }
        for pool in &self.1 { pool.stop(); }
        for team in self.1.chunks(TEAM) { team[0].shared.clear(); }
    }

    // Stop all pools when neither is given (disconnect, key change); otherwise one chat's.
    fn stop_one(&self, worker: Option<u8>, slot: Option<u8>) {
        if worker.is_none() && slot.is_none() { self.stop(); return; }
        if let Ok(pool) = self.channel_in(worker, slot) { pool.stop(); }
    }
}

impl Pool {
    fn stop(&self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        self.gate.respond(None, false);
        if let Ok(current) = self.current.lock() {
            if let Some(child) = current.upgrade() {
                if let Ok(mut c) = child.lock() {
                    c.kill();
                }
            }
        }
        if let Ok(mut slot) = self.engine.try_lock() {
            slot.take();
        }
    }
}

impl Lease {
    fn request(
        &self,
        profile: u8,
        project: Option<Project>,
        model: Option<String>,
        prompt: Option<String>,
        parent: Option<String>,
        turn: Option<String>,
        emit: impl Fn(Value) -> bool,
    ) -> Result<Value, String> {
        if !self.current() { return Err("closed".into()); }
        // Read-only explorers have no scope, write workers must have one, the lead has none.
        let scope_ok = project.as_ref().is_none_or(|p| if self.pool.explore {
            p.build == p.scope.is_some()
        } else { p.scope.is_none() });
        if !scope_ok { return Err("worker_scope".into()); }
        if self.pool.explore && (
            project.is_none()
            || parent.is_some()
            || !model.as_ref().is_some_and(|s| !s.trim().is_empty())
            || !prompt.as_ref().is_some_and(|s| !s.trim().is_empty())
            || !turn.as_ref().is_some_and(|s| !s.trim().is_empty())
        ) {
            return Err("worker_scope".into());
        }
        let mut slot = self.pool.engine.try_lock().map_err(|_| "busy")?;
        let live = !self.pool.explore && slot
            .as_ref()
            .is_some_and(|e| e.profile == profile && e.project == project && e.alive());
        // "restore" is only returned before submitting anything to the model.
        if let Some(expected) = parent.as_ref() {
            if !live
                || !slot
                    .as_ref()
                    .is_some_and(|e| e.matches(expected, model.as_deref()))
            {
                return Err("restore".into());
            }
        }
        if !live {
            slot.take();
            let mut retry = false;
            *slot = Some(retry_start(|| {
                emit(json!({"stage": if retry { "engineRetry" } else { "enginePrepare" }}));
                retry = true;
                Engine::start(profile, project.clone(), self, &emit)
            }, || self.current())?);
        }
        let engine = slot.as_mut().ok_or("closed")?;
        let owner = model.as_deref().and_then(|m| m.split_once('/')).map(|(provider, _)| provider.to_owned());
        let result = if self.current() {
            engine.submit(model, prompt, parent.is_some(), turn, emit)
        } else { Err("closed".into()) };
        if let (Err(error), Some(owner)) = (&result, owner) {
            if key_failure(error) {
                if let (Some(place), Ok(mut spent)) = (engine.process.places.get(&owner), self.spent.lock()) { *spent = Some((owner, *place)); }
            }
        }
        engine.last = Instant::now();
        if self.pool.explore || result.is_err() || !self.current() {
            slot.take();
        }
        if !self.current() { return Err("closed".into()); }
        result
    }
}

#[tauri::command]
pub fn stop_opencode(state: tauri::State<'_, Local>, worker: Option<u8>, slot: Option<u8>) {
    state.stop_one(worker, slot);
}

#[tauri::command]
pub async fn local_opencode(
    state: tauri::State<'_, Local>,
    profile: u8,
    model: Option<String>,
    prompt: Option<String>,
    parent: Option<String>,
    turn: Option<String>,
    folders: tauri::State<'_, crate::project::Folders>,
    root: Option<PathBuf>,
    build: Option<bool>,
    scope: Option<Vec<String>>,
    worker: Option<u8>,
    slot: Option<u8>,
    stream: tauri::ipc::Channel<Value>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    let mut folder = String::new();
    let project = if let Some(root) = root {
        folder = folders.granted(&root)?;
        let scope = scope.map(|items| scope_paths(&root, &items)).transpose()?;
        Some(Project { root, build: build == Some(true), scope })
    } else if scope.is_some() { return Err("scope".into()) } else { None };
    let claimed = project.as_ref().and_then(|p| p.scope.as_deref()).unwrap_or(&[]);
    let mut lease = state.reserve_in(worker, slot, claimed)?;
    lease.folder = folder;
    let remote = project.as_ref().is_some_and(|p| crate::remote::place(&p.root).is_some());
    tauri::async_runtime::spawn_blocking(move || {
        // Keys and MCP servers of this computer never go to a server.
        if !remote { (lease.keys, lease.places) = crate::providers::keys(&app); lease.own = crate::servers::load(&app); }
        if !remote && !lease.pool.explore && project.as_ref().is_some_and(|p| p.build) { lease.servers = crate::mcp::servers(&app); }
        if !remote && !lease.pool.explore && project.is_some() { lease.skills = crate::skills::allowed(&app); }
        let lease = lease;
        let result = lease.request(profile, project, model, prompt, parent, turn, |chunk| {
            if !lease.current() { return false; }
            if let Some(tool) = chunk.get("ask") {
                return lease.pool.gate.ask(tool, |event| lease.current() && stream.send(event).is_ok());
            }
            stream.send(chunk).is_ok()
        });
        // Before the interface hears of it, so its next request already gets the next key.
        if let Some((id, place)) = lease.spent.lock().ok().and_then(|mut s| s.take()) { crate::providers::spent(&app, &id, place); }
        result
    })
    .await
    .map_err(|_| "worker")?
}

struct Engine {
    project: Option<Project>,
    profile: u8,
    process: Arc<Process>,
    tx: mpsc::Sender<Line>,
    rx: mpsc::Receiver<Line>,
    last: Instant,
    prompting: bool,
    session: Option<String>,
    model: Option<String>,
    turn: Option<String>,
    models: Vec<Value>,
    // Tools refused during the current prompt because they left the worker's files.
    refused: u8,
    answer: Arc<Mutex<Option<Value>>>,
    // The current model is a free one of OpenCode.
    free: bool,
}

// None means the process has ended.
type Line = Option<String>;

#[derive(Default)]
struct Routes {
    calls: HashMap<u64, mpsc::Sender<Line>>,
    sessions: HashMap<String, mpsc::Sender<Line>>,
    closed: bool,
}

struct Process {
    child: Arc<Mutex<Tree>>,
    input: Mutex<ChildStdin>,
    routes: Arc<Mutex<Routes>>,
    seq: AtomicU64,
    pid: u32,
    work: PathBuf,
    // Providers the user connected with their own key.
    providers: Vec<String>,
    places: crate::providers::Places,
    // MCP servers go to the engine over its input: files and the environment are visible to agents.
    servers: Vec<Value>,
    // Folders of the user's own skills the agent may read.
    skills: Vec<PathBuf>,
    // Key files exist only until OpenCode has read them, before any agent can run.
    secrets: Mutex<Vec<PathBuf>>,
    // Taken only when the process ends.
    temp: Option<tempfile::TempDir>,
}

// Hand keys over through files: the environment would be visible to agents' commands.
fn provider_config(dir: &Path, keys: &[(String, String)], own: &crate::servers::Servers) -> std::io::Result<(Value, Vec<PathBuf>)> {
    let mut config = serde_json::Map::new();
    let mut files = Vec::new();
    for (i, (id, key)) in keys.iter().enumerate() {
        let file = dir.join(format!("p{i}"));
        fs::write(&file, key)?;
        let path = dunce::simplified(&file).to_string_lossy().replace('\\', "/");
        let mut entry = own.get(id).map_or_else(|| json!({"options":{}}), |server| server.config());
        entry["options"]["apiKey"] = json!(format!("{{file:{path}}}"));
        config.insert(id.clone(), entry);
        files.push(file);
    }
    Ok((Value::Object(config), files))
}

// Free OpenCode models, and everything from providers the user connected.
fn offered(id: &str, providers: &[String]) -> bool {
    id.split_once('/').is_some_and(|(provider, name)| !name.is_empty()
        && if provider == "opencode" { name.ends_with("-free") } else { providers.iter().any(|p| p == provider) })
}

// The wanted model is listed or, for a plain catalog request, every connected provider is.
fn catalog_ready(models: &[Value], wanted: Option<&str>, providers: &[String]) -> bool {
    let mut ids = models.iter().filter_map(|m| m["id"].as_str());
    match wanted {
        Some(model) => ids.any(|id| id == model),
        None => {
            let listed: Vec<&str> = ids.filter_map(|id| id.split_once('/')).map(|(provider, _)| provider).collect();
            providers.iter().all(|p| listed.contains(&p.as_str()))
        }
    }
}

fn server_names(servers: &[Value]) -> Vec<String> {
    servers.iter().filter_map(|s| s["name"].as_str().map(str::to_owned)).collect()
}

// What a running tool works on, for the line under the reply.
fn step(update: &Value) -> Value {
    let input = &update["rawInput"];
    let target = ["command", "path", "query", "url", "pattern"].iter().find_map(|key| input[*key].as_str()).unwrap_or("");
    json!({"step":update["toolCallId"],"kind":update["kind"],"name":update["title"],
        "target":target.chars().take(300).collect::<String>()})
}

impl Process {
    fn send(&self, message: &Value) -> Result<(), String> {
        let mut input = self.input.lock().map_err(|_| "pipe")?;
        writeln!(input, "{}", message).map_err(|_| "pipe".into())
    }

    fn forget_secrets(&self) {
        if let Ok(mut files) = self.secrets.lock() {
            for file in files.drain(..) { let _ = fs::remove_file(file); }
        }
    }

    fn alive(&self) -> bool {
        self.child.lock().is_ok_and(|mut c| matches!(c.try_wait(), Ok(None)))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            child.kill();
            let _ = child.wait();
        }
        // It may have ended before it opened a session, then the keys are still there.
        self.forget_secrets();
        if let Some(temp) = self.temp.take() { discard(temp); }
    }
}

// Folders of the engine start with this and the id of the NeoVan that made them.
const FOLDER: &str = "neovan-engine-";

// Windows holds the libraries of an ended program for a moment, so one attempt is not enough.
fn discard(temp: tempfile::TempDir) {
    let path = temp.keep();
    if fs::remove_dir_all(&path).is_ok() { return; }
    std::thread::spawn(move || for _ in 0..50 {
        std::thread::sleep(Duration::from_millis(200));
        if fs::remove_dir_all(&path).is_ok() || !path.exists() { return; }
    });
}

// Folders left by a NeoVan that was ended or crashed. Those of a running one stay.
pub fn sweep(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(pid) = name.strip_prefix(FOLDER).and_then(|rest| rest.split('-').next()).and_then(|pid| pid.parse::<u32>().ok()) else { continue };
        let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
        if meta.is_dir() && !crate::project::linked(&meta) && !crate::job::runs(pid) { let _ = fs::remove_dir_all(entry.path()); }
    }
}

// Deliver a line to the session or call it belongs to, never to another agent.
fn route(routes: &Mutex<Routes>, line: String) {
    let Ok(msg) = serde_json::from_str::<Value>(&line) else { return };
    let Ok(mut routes) = routes.lock() else { return };
    if msg.get("method").is_some() {
        if let Some(id) = msg["params"]["sessionId"].as_str() {
            if let Some(tx) = routes.sessions.get(id) { let _ = tx.send(Some(line)); }
        } else if msg.get("id").is_some() {
            // An unexpected request without a session fails every agent of this process.
            for tx in routes.sessions.values() { let _ = tx.send(Some(line.clone())); }
        }
    } else if let Some(tx) = msg["id"].as_u64().and_then(|id| routes.calls.remove(&id)) {
        let _ = tx.send(Some(line));
    }
}

fn close(routes: &Mutex<Routes>) {
    let Ok(mut guard) = routes.lock() else { return };
    let routes = &mut *guard;
    routes.closed = true;
    let waiting: Vec<_> = routes.calls.drain().map(|(_, tx)| tx)
        .chain(routes.sessions.drain().map(|(_, tx)| tx)).collect();
    for tx in waiting { let _ = tx.send(None); }
}

// Engine start (initialize and session/new) sends nothing to a model, so a cold start that
// stalls or loses its process may be retried once. Prompts are never replayed.
fn retry_start<T>(mut start: impl FnMut() -> Result<T, String>, current: impl Fn() -> bool) -> Result<T, String> {
    match start() {
        Err(error) if matches!(error.as_str(), "timeout" | "exited" | "unavailable") && current() => start(),
        result => result,
    }
}

fn call_timeout(method: &str) -> Duration {
    Duration::from_secs(match method {
        "initialize" | "session/new" => 180,
        "session/set_config_option" => 120,
        // Silence, not total time: every message from the agent starts it again.
        // Before the prompt produces anything the caller may rotate profiles,
        // so it stays short; see prompt_silence.
        "session/prompt" => 300,
        _ => 40,
    })
}

// How long a prompt may stay silent. Before its first update nothing has been
// shown or changed, so 300 s is enough to hand over to the next profile. Once
// the agent is visibly working it may run a long command or test suite without
// a single update, so silence alone must not kill a turn that is making
// progress; Stop still ends it at once. With no tool at work a silent model is stuck.
fn prompt_silence(heard: bool, tools: &HashMap<String, bool>, free: bool) -> Duration {
    Duration::from_secs(if !heard { 300 }
        else if tools.values().any(|running| *running) { 1800 }
        // A long file is being written, or a paid model thinks without showing it.
        else if !tools.is_empty() || !free { 600 }
        else { 180 })
}

// Timing of each ACP call, printed by live tests only.
fn trace(pid: u32, method: &str, started: Instant, what: &str) {
    if cfg!(test) {
        eprintln!("[acp {pid}] {method} {what} after {:.1}s", started.elapsed().as_secs_f32());
    }
}

// Leaving a shared process ends only this agent's session.
impl Drop for Engine {
    fn drop(&mut self) {
        let Some(id) = self.session.take() else { return };
        if self.prompting {
            let _ = self.process.send(&json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}));
        }
        if let Ok(mut routes) = self.process.routes.lock() { routes.sessions.remove(&id); }
    }
}

pub const HOOK_PACKAGE: &str = r#"{"name":"neovan-context","version":"1.0.0","type":"module","main":"./index.js","exports":{".":"./index.js","./server":"./index.js"}}"#;

// Without this the shell of Windows reads a UTF-8 file as the old code page and garbles it.
const SHELL_RULES: &str = "The shell is Windows PowerShell 5.1. Read text files with your read tool, \
or with Get-Content -Encoding UTF8: without it any text that is not English comes out garbled. \
Write files with your edit and write tools, not with Set-Content, Out-File or >, which change the encoding.\n";

// Load only our bundled hook, from this engine's private temporary directory.
fn context_plugin(root: &Path) -> std::io::Result<PathBuf> {
    let dir = root.join("neovan-context");
    fs::create_dir(&dir)?;
    fs::write(dir.join("index.js"), include_str!("context.mjs"))?;
    fs::write(dir.join("package.json"), HOOK_PACKAGE)?;
    Ok(dir)
}

// Our own tool that opens a page in Edge or Chrome and shows it to the agent and the user.
// The engine's program also runs scripts, so nothing has to be installed.
fn site_server(exe: &Path, dir: &Path, root: &Path) -> std::io::Result<Value> {
    let script = dir.join("neovan-site.mjs");
    fs::write(&script, include_str!("site.mjs"))?;
    Ok(json!({"name":"neovan-site","command":dunce::simplified(exe),"args":[dunce::simplified(&script),dunce::simplified(root)],
        "env":[{"name":"BUN_BE_BUN","value":"1"}]}))
}

// The picture a finished tool returned.
fn picture(update: &Value) -> Option<&str> {
    update["content"].as_array()?.iter().map(|c| &c["content"])
        .find(|c| c["type"] == "image" && c["mimeType"] == "image/jpeg")?["data"].as_str()
}

// A message with photos as the interface sends it. Named fields instead of loose JSON:
// a renamed or missing field is an error here and in the shared test, never a silent gap.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PhotoPrompt { text: String, images: Vec<Photo> }

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Photo { media_type: String, data: String }

// The frontend marks photo prompts with a prefix plus JSON {text, images}.
// Strip it here and return ACP image blocks; plain prompts pass through.
fn prompt_parts(text: String) -> Result<(String, Vec<(String, String)>), String> {
    let Some(rest) = text.strip_prefix("\u{1}NVIMG1:") else {
        return Ok((text, Vec::new()));
    };
    let PhotoPrompt { text, images } = serde_json::from_str(rest).map_err(|_| "images")?;
    let fits = |photo: &Photo| !photo.data.is_empty() && photo.data.len() <= 6_000_000
        && matches!(photo.media_type.as_str(), "image/png" | "image/jpeg" | "image/gif" | "image/webp");
    if images.len() > 4 || !images.iter().all(fits) { return Err("images".into()); }
    Ok((text, images.into_iter().map(|photo| (photo.data, photo.media_type)).collect()))
}

impl Engine {
    fn alive(&self) -> bool {
        self.process.alive()
    }

    fn matches(&self, expected: &str, model: Option<&str>) -> bool {
        self.turn.as_deref() == Some(expected) && self.model.as_deref() == model
    }

    fn attach(process: Arc<Process>, profile: u8, project: Option<Project>) -> Self {
        let (tx, rx) = mpsc::channel();
        Self {
            project, profile, process, tx, rx,
            last: Instant::now(),
            prompting: false,
            session: None,
            model: None,
            turn: None,
            models: Vec::new(),
            refused: 0,
            answer: Arc::default(),
            free: false,
        }
    }

    fn start(profile: u8, project: Option<Project>, lease: &Lease, emit: &impl Fn(Value) -> bool) -> Result<Self, String> {
        let pool = &lease.pool;
        let process = if let Some(folder) = project.as_ref().filter(|_| pool.explore) {
            // Others wait here while the first agent of this kind starts the process.
            let mut host = pool.shared.0[usize::from(folder.build)].lock().map_err(|_| "busy")?;
            if !lease.current() { return Err("closed".into()); }
            let ready = host.as_ref().filter(|h| h.profile == profile && h.root == folder.root && h.keys == lease.keys && h.process.alive())
                .map(|h| Arc::clone(&h.process));
            match ready {
                Some(process) => process,
                None => {
                    host.take();
                    let process = Self::launch(profile, project.clone(), lease, emit)?;
                    *host = Some(Host { profile, root: folder.root.clone(), keys: lease.keys.clone(), process: Arc::clone(&process), last: Instant::now() });
                    process
                }
            }
        } else { Self::launch(profile, project.clone(), lease, emit)? };
        *pool.current.lock().map_err(|_| "busy")? = Arc::downgrade(&process.child);
        if !lease.current() { return Err("closed".into()); }
        let mut engine = Self::attach(Arc::clone(&process), profile, project);
        engine.answer = Arc::clone(&pool.answer);
        emit(json!({"stage":"engineSession"}));
        if let Err(error) = engine.new_session() {
            if pool.explore { pool.shared.forget(&process); }
            return Err(error);
        }
        Ok(engine)
    }

    fn launch(profile: u8, project: Option<Project>, lease: &Lease, emit: &impl Fn(Value) -> bool) -> Result<Arc<Process>, String> {
        if let Some(place) = project.as_ref().and_then(|p| crate::remote::place(&p.root)) {
            return Self::launch_remote(&place, profile, project, lease, emit);
        }
        let exe = crate::engine::executable()?;
        if !lease.current() { return Err("closed".into()); }
        emit(json!({"stage":"engineLaunch"}));
        let temp = tempfile::Builder::new().prefix(&format!("{FOLDER}{}-", std::process::id())).tempdir().map_err(|_| "temp")?;
        let root = temp.path();
        let work = if let Some(folder) = &project {
            folder.root.clone()
        } else {
            let scratch = root.join("chat");
            fs::create_dir(&scratch).map_err(|_| "temp")?;
            scratch
        };
        let system = PathBuf::from(env::var_os("SystemRoot").ok_or("system")?);
        let mut servers = lease.servers.clone();
        if let Some(folder) = project.as_ref().filter(|p| p.build && !lease.pool.explore) {
            servers.extend(site_server(&exe, root, &folder.root));
        }
        let mut cmd = Command::new(exe);
        cmd.arg("acp")
            .current_dir(&work)
            .env_clear()
            .env("SystemRoot", &system)
            .env("PATH", system.join("System32"))
            .env("OPENCODE_DISABLE_AUTOUPDATE", "1");
        // No inherited API keys. Pass only what the Windows toolchain needs.
        let shell = system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let mut permission = permissions(project.as_ref().map(|p| p.build), lease.pool.explore, &server_names(&servers));
        if project.is_some() && !lease.pool.explore {
            crate::skills::permit(&mut permission, &lease.skills);
            // Older engines of servers cannot show questions, so only this one offers them.
            permission["question"] = json!("allow");
        }
        // NeoVan names chats itself. OpenCode would ask a paid model of the provider for a title.
        let (provider, secrets) = provider_config(root, &lease.keys, &lease.own).map_err(|_| "temp")?;
        let mut config = json!({"permission":permission,"shell":shell,"provider":provider,
            "agent":{"title":{"disable":true}},
            // Works without a key. The engine picks no search service by itself.
            "websearch":{"provider":"exa"}});
        if let Some(folder) = &project {
            let (mut rules, mut skills) = guidance(&folder.root);
            skills.extend(lease.skills.folders.iter().cloned());
            let hint = root.join("neovan-shell.md");
            if fs::write(&hint, SHELL_RULES).is_ok() { rules.push(hint); }
            config["instructions"] = json!(rules);
            config["skills"] = json!(skills);
            if let Ok(plugin) = context_plugin(root) {
                config["plugins"] = json!([plugin]);
            }
        }
        cmd.env("OPENCODE_DISABLE_PROJECT_CONFIG", "1")
            .env("OPENCODE_DISABLE_DEFAULT_PLUGINS", "1")
            .env("OPENCODE_PERMISSION", permission.to_string())
            .env("OPENCODE_CONFIG_CONTENT", config.to_string())
            .env("SHELL", &shell);
        if project.is_some() {
            for key in ["Path","ComSpec","PATHEXT","WINDIR","SystemDrive","ProgramFiles",
                "ProgramFiles(x86)","ProgramW6432","ProgramData","PROCESSOR_ARCHITECTURE",
                "PSModulePath","OS","NUMBER_OF_PROCESSORS"] {
                if let Some(v) = env::var_os(key) { cmd.env(key, v); }
            }
        }
        cmd.env("TEMP", root).env("TMP", root);
        if profile == 0 {
            cmd.env("HOME", root).env("USERPROFILE", root);
            for k in [
                "APPDATA",
                "LOCALAPPDATA",
                "XDG_CONFIG_HOME",
                "XDG_STATE_HOME",
                "XDG_CACHE_HOME",
                "XDG_DATA_HOME",
                "OPENCODE_CONFIG_DIR",
            ] {
                let dir = root.join(k);
                fs::create_dir(&dir).map_err(|_| "temp")?;
                cmd.env(k, dir);
            }
        } else {
            crate::profiles::configure(&mut cmd, profile)?;
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        Self::run(cmd, None, work, temp, secrets, servers, profile, project, lease, emit)
    }

    // The engine installed on the server, over ssh. Only free models, no keys, no MCP servers.
    fn launch_remote(place: &crate::remote::Place, profile: u8, project: Option<Project>, lease: &Lease, emit: &impl Fn(Value) -> bool) -> Result<Arc<Process>, String> {
        if !lease.current() { return Err("closed".into()); }
        emit(json!({"stage":"engineLaunch"}));
        let found = crate::remote::guidance(place, &lease.folder)
            .map_err(|e| if e.starts_with("ssh") { e } else { "ssh_folder".into() })?;
        // Its random name also names the private directory on the server.
        let temp = tempfile::Builder::new().prefix("neovan-").rand_bytes(24).tempdir().map_err(|_| "temp")?;
        let there = format!("/tmp/{}", temp.path().file_name().and_then(|n| n.to_str()).ok_or("temp")?);
        let permission = permissions(project.as_ref().map(|p| p.build), lease.pool.explore, &[]);
        let config = remote_config(&permission, &found, &there);
        let (cmd, first) = crate::remote::engine(place, &lease.folder, &there, &config, &permission)?;
        Self::run(cmd, Some(first), PathBuf::from(&place.dir), temp, Vec::new(), Vec::new(), profile, project, lease, emit)
    }

    #[allow(clippy::too_many_arguments)]
    fn run(mut cmd: Command, first: Option<String>, work: PathBuf, temp: tempfile::TempDir, secrets: Vec<PathBuf>, servers: Vec<Value>,
        profile: u8, project: Option<Project>, lease: &Lease, emit: &impl Fn(Value) -> bool) -> Result<Arc<Process>, String> {
        if !lease.current() { return Err("closed".into()); }
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped())
            // Live tests show the engine's own diagnostics; the app discards them.
            .stderr(if first.is_some() { Stdio::piped() } else if cfg!(test) { Stdio::inherit() } else { Stdio::null() });
        let mut child = cmd.spawn().map_err(|_| "launch")?;
        let said = first.is_some().then(|| crate::remote::listen(&mut child));
        let input = child.stdin.take().ok_or("pipe")?;
        let output = child.stdout.take().ok_or("pipe")?;
        let pid = child.id();
        let child = Arc::new(Mutex::new(Tree::new(child)));
        *lease.pool.current.lock().map_err(|_| "busy")? = Arc::downgrade(&child);
        let routes = Arc::new(Mutex::new(Routes::default()));
        let sink = Arc::clone(&routes);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = String::new();
                if (&mut reader).take(4_194_304).read_line(&mut line).is_err()
                    || !line.ends_with('\n')
                {
                    break;
                }
                route(&sink, line);
            }
            close(&sink);
        });
        let process = Arc::new(Process {
            child, input: Mutex::new(input), routes, seq: AtomicU64::new(0), pid, work, temp: Some(temp),
            providers: lease.keys.iter().map(|(id, _)| id.clone()).collect(), secrets: Mutex::new(secrets),
            places: lease.places.clone(), servers, skills: lease.skills.dirs.clone(),
        });
        // Stop may have raced with cmd.spawn before the child was registered.
        if !lease.current() { return Err("closed".into()); }
        emit(json!({"stage":"engineInit"}));
        let start = || -> Result<(), String> {
            if let Some(first) = &first {
                process.input.lock().map_err(|_| "pipe")?.write_all(first.as_bytes()).map_err(|_| "pipe")?;
            }
            Self::attach(Arc::clone(&process), profile, project).call(
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{"elicitation":{"form":{}}}}),
                |_| true,
            ).map(|_| ())
        };
        match (start(), said) {
            // The exit code and the words of ssh tell why the server did not answer.
            (Err(error), Some(said)) if matches!(error.as_str(), "pipe" | "exited") && lease.current() =>
                Err(process.child.lock().map(|mut c| said.why(&mut c)).unwrap_or(error)),
            (Err(error), _) => Err(error),
            _ => Ok(process),
        }
    }

    fn call(
        &mut self,
        method: &str,
        params: Value,
        emit: impl Fn(Value) -> bool,
    ) -> Result<Value, String> {
        let id = self.process.seq.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut routes = self.process.routes.lock().map_err(|_| "pipe")?;
            if routes.closed { return Err("exited".into()); }
            routes.calls.insert(id, self.tx.clone());
        }
        let mut deadline = Instant::now() + call_timeout(method);
        let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        let started = Instant::now();
        trace(self.process.pid, method, started, "start");
        let mut strikes = 0;
        let mut heard = false;
        // Tools the agent has called and whether they already run.
        let mut tools: HashMap<String, bool> = HashMap::new();
        self.process.send(&request)?;
        loop {
            let wait = deadline
                .checked_duration_since(Instant::now())
                .ok_or("timeout")?;
            let line = match self.rx.recv_timeout(wait) {
                Ok(Some(line)) => line,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    trace(self.process.pid, method, started, "timeout");
                    let stuck = method == "session/prompt" && heard && !tools.values().any(|running| *running);
                    return Err(if stuck { "stalled" } else { "timeout" }.into());
                }
                Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    trace(self.process.pid, method, started, "exited");
                    return Err("exited".into());
                }
            };
            let msg: Value = serde_json::from_str(&line).map_err(|_| "protocol")?;
            if method == "session/prompt" {
                if msg["method"] == "session/update"
                    && msg["params"]["sessionId"].as_str() == self.session.as_deref()
                {
                    heard = true;
                    let update = &msg["params"]["update"];
                    if let Some(id) = update["toolCallId"].as_str() {
                        match update["status"].as_str() {
                            Some("completed" | "failed") => { tools.remove(id); }
                            Some(status) => { tools.insert(id.to_owned(), status == "in_progress"); }
                            None => {}
                        }
                    }
                }
                deadline = Instant::now() + prompt_silence(heard, &tools, self.free);
            }
            if msg["method"] == "session/update" {
                let u = &msg["params"]["update"];
                if method == "session/prompt"
                    && msg["params"]["sessionId"].as_str() == self.session.as_deref()
                    && u["sessionUpdate"] == "agent_message_chunk"
                    && u["content"]["type"] == "text"
                {
                    if let Some(text) = u["content"]["text"].as_str() {
                        if !emit(json!(text)) {
                            return Err("closed".into());
                        }
                    }
                }
                if method == "session/prompt" && msg["params"]["sessionId"].as_str() == self.session.as_deref()
                    && u["sessionUpdate"] == "tool_call_update" && u["status"] == "in_progress"
                    && !emit(step(u))
                { return Err("closed".into()); }
                if method == "session/prompt" && msg["params"]["sessionId"].as_str() == self.session.as_deref()
                    && u["sessionUpdate"] == "tool_call_update"
                    && matches!(u["status"].as_str(), Some("completed" | "failed"))
                    && !emit(json!({"finished":u["toolCallId"],"status":u["status"],"picture":picture(u)}))
                { return Err("closed".into()); }
                if method == "session/prompt" && msg["params"]["sessionId"].as_str() == self.session.as_deref() {
                    if let Some(limit) = long_pause(u) { return Err(limit); }
                    if let Some(attempt) = u["_meta"]["opencode/retry"]["attempt"].as_u64() {
                        if !emit(json!({"busy":attempt})) { return Err("closed".into()); }
                    }
                }
                continue;
            }
            if msg["method"] == "session/request_permission" && msg.get("id").is_some() {
                let params = &msg["params"];
                let tool = &params["toolCall"];
                let once = params["options"].as_array()
                    .and_then(|items| items.iter().find(|v| v["kind"] == "allow_once"))
                    .and_then(|v| v["optionId"].as_str());
                let started = Instant::now();
                let ours = method == "session/prompt"
                    && params["sessionId"].as_str() == self.session.as_deref();
                let fits = ours && self.project.as_ref().is_some_and(|p| permitted(tool, p, &server_names(&self.process.servers))
                    && !edits_skill(tool, &p.root, &self.process.skills));
                let allowed = fits && once.is_some() && emit(json!({"ask":tool}));
                deadline += started.elapsed();
                if ours {
                    heard = true;
                    deadline = Instant::now() + prompt_silence(true, &tools, self.free);
                }
                // A tool outside the agent's rights is refused. OpenCode then ends the turn
                // and submit resumes it.
                let reject = params["options"].as_array()
                    .and_then(|items| items.iter().find(|v| v["kind"] == "reject_once"))
                    .and_then(|v| v["optionId"].as_str());
                let soft = ours && !fits && strikes < 5 && reject.is_some();
                let outcome = if allowed {
                    json!({"outcome":"selected","optionId":once})
                } else if soft {
                    strikes += 1;
                    json!({"outcome":"selected","optionId":reject})
                } else { json!({"outcome":"cancelled"}) };
                let response = json!({"jsonrpc":"2.0","id":msg["id"],"result":{"outcome":outcome}});
                self.process.send(&response)?;
                if soft { self.refused += 1; continue; }
                // The user said no, or the agent kept asking for what it may not do.
                if !allowed { return Err(if fits && once.is_some() { "denied" } else { "tool_denied" }.into()); }
                continue;
            }
            if msg["method"] == "elicitation/create" && msg.get("id").is_some() {
                let params = &msg["params"];
                let ours = method == "session/prompt" && params["sessionId"].as_str() == self.session.as_deref();
                let started = Instant::now();
                if let Ok(mut old) = self.answer.lock() { *old = None; }
                let answered = ours && self.project.is_some() && params["mode"] == "form"
                    && emit(json!({"ask":{"toolCallId":params["toolCallId"],"kind":"question","rawInput":{},"form":params["requestedSchema"]}}));
                let content = self.answer.lock().ok().and_then(|mut a| a.take()).filter(|_| answered);
                deadline += started.elapsed();
                if ours {
                    heard = true;
                    deadline = Instant::now() + prompt_silence(true, &tools, self.free);
                }
                let result = if answered { json!({"action":"accept","content":content.unwrap_or(json!({}))}) }
                    else { json!({"action":"cancel"}) };
                self.process.send(&json!({"jsonrpc":"2.0","id":msg["id"],"result":result}))?;
                if ours && !answered { return Err("denied".into()); }
                continue;
            }
            if msg.get("method").is_some() && msg.get("id").is_some() {
                return Err("permission".into());
            }
            if msg["id"] != id {
                continue;
            }
            if let Some(error) = msg.get("error") {
                trace(self.process.pid, method, started, "rpc error");
                return Err(rpc_failure(error));
            }
            trace(self.process.pid, method, started, "ok");
            return Ok(msg["result"].clone());
        }
    }

    // OpenCode's inner server is sometimes not ready yet. Setup sends nothing to a model,
    // so it may be asked again. Never used for prompts.
    fn setup(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let mut result = self.call(method, params.clone(), |_| true);
        for wait in [300, 1000, 2500] {
            if result.as_ref().err().map(String::as_str) != Some("unavailable") { break; }
            std::thread::sleep(Duration::from_millis(wait));
            result = self.call(method, params.clone(), |_| true);
        }
        result
    }

    fn new_session(&mut self) -> Result<(), String> {
        let session = self.setup(
            "session/new",
            json!({"cwd":dunce::simplified(&self.process.work),"mcpServers":self.process.servers}),
        )?;
        let id = session["sessionId"].as_str().ok_or("session")?.to_owned();
        {
            let mut routes = self.process.routes.lock().map_err(|_| "pipe")?;
            if routes.closed { return Err("exited".into()); }
            if let Some(old) = &self.session { routes.sessions.remove(old); }
            routes.sessions.insert(id.clone(), self.tx.clone());
        }
        self.session = Some(id);
        self.turn = None;
        self.model = None;
        let options = session["configOptions"].as_array().ok_or("catalog")?;
        self.models = options.iter().find(|o| o["id"] == "model")
            .and_then(|o| o["options"].as_array()).ok_or("catalog")?.iter()
            .filter_map(|o| {
                let id = o["value"].as_str()?;
                if !offered(id, &self.process.providers) { return None; }
                Some(json!({"id":id,"name":o["name"].as_str().unwrap_or(id).trim_start_matches("OpenCode / ")}))
            }).collect();
        self.process.forget_secrets();
        Ok(())
    }

    fn submit(
        &mut self,
        model: Option<String>,
        prompt: Option<String>,
        continuation: bool,
        turn: Option<String>,
        emit: impl Fn(Value) -> bool,
    ) -> Result<Value, String> {
        // Right after a start the engine may list only part of its catalog. Asking again
        // sends nothing to a model, so wait a little before calling a model missing.
        for wait in [500, 1500, 3000] {
            if continuation || catalog_ready(&self.models, model.as_deref(), &self.process.providers) { break; }
            std::thread::sleep(Duration::from_millis(wait));
            self.new_session()?;
        }
        let Some(model) = model else {
            return Ok(Value::Array(self.models.clone()));
        };
        let (text, images) = prompt_parts(prompt.ok_or("prompt")?)?;
        let next = turn.filter(|s| !s.is_empty()).ok_or("turn")?;
        if !continuation && self.turn.is_some() {
            emit(json!({"stage":"engineSession"}));
            self.new_session()?;
        }
        if !self.models.iter().any(|m| m["id"] == model.as_str()) {
            return Err("model".into());
        }
        self.free = model.starts_with("opencode/");
        let sid = self.session.clone().ok_or("session")?;
        let mode = if self.project.as_ref().is_some_and(|p| p.build) { "build" } else { "plan" };
        if !continuation {
            for (key, value) in [("mode", mode), ("model", model.as_str())] {
                let res = self.setup(
                    "session/set_config_option",
                    json!({"sessionId":sid,"configId":key,"value":value}),
                )?;
                if !res["configOptions"]
                    .as_array()
                    .ok_or("option")?
                    .iter()
                    .any(|o| o["id"] == key && o["currentValue"] == value)
                {
                    return Err("option".into());
                }
            }
        }
        emit(json!({"stage":"engineReady"}));
        let mut blocks = vec![json!({"type":"text","text":text})];
        for (data, mime) in images {
            blocks.push(json!({"type":"image","data":data,"mimeType":mime}));
        }
        let mut used = 0;
        loop {
            self.refused = 0;
            let reply = self.call(
                "session/prompt",
                json!({"sessionId":sid,"prompt":blocks}),
                &emit,
            );
            self.prompting = reply.is_err();
            let reply = reply?;
            if reply["stopReason"] == "end_turn" { break; }
            // Never report an unfinished turn as a finished one.
            if !resumes(&reply["stopReason"], self.refused, used) {
                return Err("interrupted".into());
            }
            used += 1;
            // Keep the next sentence apart from the text before the refusal. A closed
            // stream means Stop was pressed: send nothing more to the model.
            if !emit(json!("\n\n")) { return Err("closed".into()); }
            blocks = vec![json!({"type":"text","text":RESUME_NOTE})];
        }
        self.turn = Some(next);
        self.model = Some(model);
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_hook_is_self_contained() {
        let temp = tempfile::tempdir().unwrap();
        let dir = context_plugin(temp.path()).unwrap();
        let pkg: Value = serde_json::from_slice(&fs::read(dir.join("package.json")).unwrap()).unwrap();
        assert_eq!(pkg["exports"]["./server"], "./index.js");
        assert_eq!(fs::read_to_string(dir.join("index.js")).unwrap(), include_str!("context.mjs"));
    }
    #[test]
    fn photos_from_the_interface_become_image_blocks() {
        // The interface test compares what it sends with the same file.
        let wire = include_str!("../../tests/fixtures/photo-prompt.json").trim();
        let (text, images) = prompt_parts(format!("\u{1}NVIMG1:{wire}")).unwrap();
        assert_eq!(text, "what is here");
        assert_eq!(images, [("iVBORw0KGgo=".to_string(), "image/png".to_string()), ("/9j/".into(), "image/jpeg".into())]);
        assert_eq!(prompt_parts("plain".into()).unwrap(), ("plain".to_string(), Vec::new()));
        for bad in [r#"{"text":"x","images":[{"mediaType":"image/tiff","data":"AA"}]}"#, r#"{"text":"x","images":[{"mediaType":"image/png","data":""}]}"#,
            r#"{"text":"x","images":[{"mimeType":"image/png","data":"AA"}]}"#, "{"] {
            assert_eq!(prompt_parts(format!("\u{1}NVIMG1:{bad}")).unwrap_err(), "images");
        }
    }
    #[test]
    fn pages_are_opened_by_our_own_tool() {
        let temp = tempfile::tempdir().unwrap();
        let server = site_server(Path::new("C:/engine/opencode.exe"), temp.path(), Path::new("C:/site")).unwrap();
        assert_eq!(fs::read_to_string(server["args"][0].as_str().unwrap()).unwrap(), include_str!("site.mjs"));
        let names = server_names(&[server]);
        assert_eq!(permissions(Some(true), false, &names)["neovan-site_*"], "ask");
        assert!(permissions(Some(false), false, &names).get("neovan-site_*").is_none());
        let call = json!({"name":"neovan-site_open","kind":"other","rawInput":{"url":"index.html"}});
        assert!(permitted(&call, &plain(true), &names) && !permitted(&call, &plain(false), &names));
        let done = json!({"content":[{"type":"content","content":{"type":"text","text":"x"}},
            {"type":"content","content":{"type":"image","mimeType":"image/jpeg","data":"/9j/"}}]});
        assert_eq!(picture(&done), Some("/9j/"));
        assert!(picture(&json!({"content":[]})).is_none() && picture(&json!({})).is_none());
    }
    #[test]
    fn server_workers_keep_to_their_files_with_exact_names() {
        let root = Path::new("ssh://web/srv/app");
        let scope = scope_paths(root, &["src/api".into(), "README.md".into()]).unwrap();
        let fits = |path: &str| in_remote_scope(path, "/srv/app", root, &scope);
        assert!(fits("/srv/app/src/api/a.ts") && fits("/srv/app/README.md"));
        for bad in ["/srv/app/src/apix/a.ts", "/srv/app/src/API/a.ts", "/srv/app/readme.md", "/srv/app/src/api/../x",
            "/srv/app2/src/api/a", "/srv/app", "src/api/a.ts", "/srv/app//src/api/a"] {
            assert!(!fits(bad), "{bad}");
        }
    }

    #[test]
    fn a_server_engine_gets_rules_and_skills_but_no_keys() {
        let config = remote_config(&permissions(Some(true), false, &[]), &json!([["/srv/app/AGENTS.md"], []]), "/tmp/neovan-x");
        assert_eq!(config["instructions"], json!(["/srv/app/AGENTS.md"]));
        assert_eq!(config["plugins"], json!(["/tmp/neovan-x/neovan-context"]));
        assert!(config.get("provider").is_none() && config.get("shell").is_none());
        assert!(!config.to_string().contains('\n'));
    }

    #[test]
    fn worker_slots_are_bounded_and_stop_cancels_queued_calls() {
        let local = Local::default();
        assert!(local.reserve(Some(0), &[]).is_err());
        assert!(local.reserve(Some(19), &[]).is_err());
        assert!(local.reserve(Some(18), &[]).is_ok());
        let main = local.reserve(None, &[]).unwrap();
        let first = local.reserve(Some(1), &[]).unwrap();
        let second = local.reserve(Some(2), &[]).unwrap();
        assert!(!main.pool.explore && first.pool.explore && second.pool.explore);
        assert!(local.reserve(Some(1), &[]).is_err());
        local.stop();
        for lease in [&main, &first, &second] {
            assert!(!lease.current());
            assert_eq!(lease.request(0, None, None, None, None, None, |_| true).unwrap_err(), "closed");
        }
        drop(first);
        assert!(local.reserve(Some(1), &[]).unwrap().current());
        assert!(local.reserve(Some(2), &[]).is_err());
    }

    #[test]
    fn lead_slots_run_parallel_chats_and_stop_alone() {
        let local = Local::default();
        assert!(local.reserve_in(None, Some(0), &[]).is_err());
        assert!(local.reserve_in(None, Some(5), &[]).is_err());
        let one = local.reserve_in(None, Some(1), &[]).unwrap();
        let two = local.reserve_in(None, Some(2), &[]).unwrap();
        let three = local.reserve_in(None, Some(3), &[]).unwrap();
        // Slot 4 is the reserved hint pool: usable, but only one hint at a time.
        let hint = local.reserve_in(None, Some(4), &[]).unwrap();
        assert!(local.reserve_in(None, Some(4), &[]).is_err());
        drop(hint);
        assert!(local.reserve_in(None, Some(1), &[]).is_err());
        // The default lead (no slot) is slot 1 and is taken by the first chat.
        assert!(local.reserve(None, &[]).is_err());
        local.stop_one(None, Some(2));
        assert!(one.current() && three.current());
        assert!(!two.current());
        drop(two);
        assert!(local.reserve_in(None, Some(2), &[]).unwrap().current());
        local.stop_one(Some(1), None);
        assert!(one.current());
    }

    #[test]
    fn two_teams_share_no_process_and_stop_alone() {
        let local = Local::default();
        assert_eq!((TEAMS, WORKERS), (3, 18));
        let shared = |n: usize| &local.1[n - 1].shared;
        assert!(Arc::ptr_eq(shared(1), shared(6)) && Arc::ptr_eq(shared(7), shared(12)));
        assert!(!Arc::ptr_eq(shared(6), shared(7)) && !Arc::ptr_eq(shared(12), shared(13)));
        let one: Vec<_> = (1..=6).map(|n| local.reserve(Some(n), &[]).unwrap()).collect();
        let two: Vec<_> = (7..=12).map(|n| local.reserve(Some(n), &[]).unwrap()).collect();
        for n in 1..=6 { local.stop_one(Some(n), None); }
        assert!(one.iter().all(|l| !l.current()) && two.iter().all(Lease::current));
        // The same file is never written by two runs at once.
        let path = [PathBuf::from("C:/p/a.txt")];
        let _held = local.reserve(Some(13), &path).unwrap();
        drop(one);
        assert_eq!(local.reserve(Some(1), &path).err().unwrap(), "conflict");
    }

    #[test]
    fn only_a_problem_of_the_key_moves_on_to_the_next_one() {
        for error in ["rate_limited", "rate_limited:5000", "http:401", "http:402:credit", "http:403", "http:400:credit"] { assert!(key_failure(error), "{error}"); }
        for error in ["model", "timeout", "rejected", "closed", "exited", "http:400:parameter", "http:404:model", "tool_denied"] { assert!(!key_failure(error), "{error}"); }
    }

    #[test]
    fn workers_need_a_read_only_project_and_fresh_prompt() {
        let local = Local::default();
        let lease = local.reserve(Some(1), &[]).unwrap();
        let folder = |build| Some(Project { root: PathBuf::from("fixture"), build, scope: None });
        let text = Some("demo".to_owned());
        let reject = |project, model, prompt, parent| {
            assert_eq!(lease.request(0, project, model, prompt, parent, text.clone(), |_| true)
                .unwrap_err(), "worker_scope");
        };
        reject(None, text.clone(), text.clone(), None);
        reject(folder(true), text.clone(), text.clone(), None);
        reject(Some(Project { root: PathBuf::from("fixture"), build: false, scope: Some(vec![]) }),
            text.clone(), text.clone(), None);
        reject(folder(false), text.clone(), text.clone(), text.clone());
        reject(folder(false), None, text.clone(), None);
        reject(folder(false), text.clone(), Some(" ".into()), None);
        for kind in ["read", "search", "execute", "edit", "move", "delete", "think"] {
            let tool = json!({"kind":kind,"rawInput":{"command":"node check.mjs"}});
            assert_eq!(permitted(&tool, &plain(false), &[]), matches!(kind, "read" | "search"));
        }
    }

    fn plain(build: bool) -> Project {
        Project { root: PathBuf::from("fixture"), build, scope: None }
    }

    #[test]
    fn nobody_edits_the_folder_of_git() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".git").join("config"), "").unwrap();
        let lead = Project { root: root.clone(), build: true, scope: None };
        let edit = |path: &str| json!({"kind":"edit","rawInput":{"path":path}});
        let place = |path: PathBuf| json!({"kind":"edit","rawInput":{},"locations":[{"path":path}]});
        for bad in [".git/config", ".GIT\\config", ".git", "sub/.git/hooks/x", ".git./config", ".git::$INDEX_ALLOCATION/config", "GIT~1/config"] {
            assert!(!permitted(&edit(bad), &lead, &[]), "{bad}");
        }
        assert!(!permitted(&place(root.join(".git").join("config")), &lead, &[]));
        assert!(!permitted(&json!({"kind":"edit","rawInput":{"patchText":"*** Begin Patch\n*** Update File: .git/config\n+x"}}), &lead, &[]));
        for good in [".gitignore", ".github/workflows/a.yml", "src/git.rs", "new/a.md"] {
            assert!(permitted(&edit(good), &lead, &[]) && permitted(&place(root.join(good)), &lead, &[]), "{good}");
        }
        // A project that itself lies under such a name can still be edited.
        let inner = Project { root: root.join(".git"), build: true, scope: None };
        assert!(permitted(&place(root.join(".git").join("note.md")), &inner, &[]));
        let remote = Project { root: PathBuf::from("ssh://web/srv/app"), build: true, scope: None };
        assert!(!permitted(&edit("/srv/app/.git/config"), &remote, &[]) && permitted(&edit("/srv/app/a.md"), &remote, &[]));
    }
    #[test]
    fn names_in_any_language_ignore_case() {
        assert_eq!(key(Path::new("C:/п/Отчёт.md")), key(Path::new("c:/П/отчёт.MD")));
    }
    #[test]
    fn folders_of_an_ended_app_are_swept() {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: String| { let path = dir.path().join(name); fs::create_dir(&path).unwrap(); fs::write(path.join("p0"), "k").unwrap(); path };
        let mut ended = Command::new("cmd").args(["/c", "exit"]).spawn().unwrap();
        ended.wait().unwrap();
        let old = make(format!("{FOLDER}{}-abc", ended.id()));
        let (mine, other) = (make(format!("{FOLDER}{}-abc", std::process::id())), make(".tmpAbc".into()));
        drop(ended);
        sweep(dir.path());
        assert!(!old.exists() && mine.exists() && other.exists());
    }
    #[test]
    fn a_folder_in_use_is_removed_a_moment_later() {
        use std::os::windows::fs::OpenOptionsExt;
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().to_owned();
        let held = fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(0).open(path.join("lib.dll")).unwrap();
        discard(temp);
        assert!(path.exists());
        drop(held);
        for _ in 0..50 { if !path.exists() { return; } std::thread::sleep(Duration::from_millis(100)); }
        panic!("the folder stayed");
    }
    #[test]
    fn write_workers_are_confined_to_their_files_and_never_overlap() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src").join("a.txt"), "a").unwrap();
        let scope = scope_paths(&root, &["src/a.txt".into(), "docs".into()]).unwrap();
        for bad in ["../x", "C:/x", "/x", "", ".", "src/*.rs", ".git/config", "a\\..\\b", ".env"] {
            assert!(scope_paths(&root, &[bad.into()]).is_err(), "{bad}");
        }
        assert!(scope_paths(&root, &[]).is_err());
        let project = Project { root: root.clone(), build: true, scope: Some(scope) };
        let edit = |paths: &[PathBuf]| json!({"kind":"edit","rawInput":{},
            "locations":paths.iter().map(|p| json!({"path":p})).collect::<Vec<_>>(),
            "content":paths.iter().map(|p| json!({"type":"diff","path":p,"newText":"x"})).collect::<Vec<_>>()});
        assert!(permitted(&edit(&[root.join("src").join("a.txt")]), &project, &[]));
        assert!(permitted(&edit(&[root.join("SRC").join("A.TXT")]), &project, &[]));
        assert!(permitted(&edit(&[root.join("docs").join("new").join("b.md")]), &project, &[]));
        assert!(!permitted(&edit(&[root.join("src").join("b.txt")]), &project, &[]));
        assert!(!permitted(&edit(&[root.join("src").join("a.txt"), root.join("main.rs")]), &project, &[]));
        assert!(!permitted(&edit(&[root.join("docs").join("..").join("main.rs")]), &project, &[]));
        assert!(!permitted(&edit(&[root.join("src").join("a.txt.bak")]), &project, &[]));
        assert!(!permitted(&edit(&[]), &project, &[]));
        assert!(!permitted(&json!({"kind":"edit","rawInput":{}}), &project, &[]));
        assert!(!permitted(&json!({"kind":"execute","rawInput":{"command":"node check.mjs"}}), &project, &[]));
        assert!(permitted(&json!({"kind":"read","rawInput":{}}), &project, &[]));
        // Two workers can never hold overlapping paths, even if the plan allowed it.
        let local = Local::default();
        let first = local.reserve(Some(1), &[root.join("src")]).unwrap();
        assert_eq!(local.reserve(Some(2), &[root.join("src").join("a.txt")]).err().unwrap(), "conflict");
        assert_eq!(local.reserve(Some(6), &[root.join("SRC")]).err().unwrap(), "conflict");
        let second = local.reserve(Some(2), &[root.join("docs")]).unwrap();
        drop(first);
        drop(second);
        let again = local.reserve(Some(2), &[root.join("src")]).unwrap();
        assert!(local.reserve(Some(1), &[root.join("docs")]).is_ok());
        drop(again);
        // A lead session carries no scope and a write worker must carry one.
        let lead = local.reserve(None, &[]).unwrap();
        let rejected = |lease: &Lease, project: Project| lease.request(0, Some(project), Some("m".into()),
            Some("p".into()), None, Some("t".into()), |_| true).unwrap_err();
        assert_eq!(rejected(&lead, project.clone()), "worker_scope");
        let worker = local.reserve(Some(2), &[]).unwrap();
        assert_eq!(rejected(&worker, Project { scope: None, ..project }), "worker_scope");
    }

    #[test]
    fn worker_permissions_cannot_cross_slots_and_stop_rejects_all() {
        let local = Local::default();
        let one = &local.channel(Some(1)).unwrap().gate;
        let two = &local.channel(Some(2)).unwrap().gate;
        let id = |event: &Value| Some(event["permission"].as_u64().unwrap() as u32);
        assert!(one.ask(&json!({}), |first| {
            assert!(two.ask(&json!({}), |second| {
                assert!(!one.respond(id(&second), true));
                assert!(!two.respond(id(&first), true));
                assert!(one.respond(id(&first), true));
                two.respond(id(&second), true)
            }));
            true
        }));
        assert!(!one.ask(&json!({}), |_| {
            assert!(!two.ask(&json!({}), |_| { local.stop(); true }));
            true
        }));
    }

    #[test]
    fn only_a_stalled_or_lost_start_is_retried_once() {
        for (first, calls, expected) in [("timeout", 2, Ok(7)), ("exited", 2, Ok(7)), ("unavailable", 2, Ok(7)), ("denied", 1, Err("denied")),
            ("rate_limited", 1, Err("rate_limited")), ("launch", 1, Err("launch"))] {
            let mut n = 0;
            let result = retry_start(|| { n += 1; if n == 1 { Err(first.to_string()) } else { Ok(7) } }, || true);
            assert_eq!((n, result.map_err(|e| e)), (calls, expected.map_err(str::to_owned)));
        }
        let mut n = 0;
        assert_eq!(retry_start(|| { n += 1; Err::<u8, _>("timeout".to_string()) }, || true).unwrap_err(), "timeout");
        assert_eq!(n, 2);
        n = 0;
        assert!(retry_start(|| { n += 1; Err::<u8, _>("timeout".to_string()) }, || false).is_err());
        assert_eq!(n, 1, "Stop must not start a new engine");
    }

    #[test]
    fn provider_keys_travel_in_short_lived_files_only() {
        let dir = tempfile::tempdir().unwrap();
        let (config, files) = provider_config(dir.path(), &[("groq".into(), "sk-1".into()), ("io.net".into(), "sk-2".into())], &Default::default()).unwrap();
        assert!(!config.to_string().contains("sk-"));
        assert_eq!(files.len(), 2);
        assert_eq!(fs::read_to_string(&files[1]).unwrap(), "sk-2");
        let reference = config["io.net"]["options"]["apiKey"].as_str().unwrap();
        assert!(reference.starts_with("{file:") && reference.ends_with("/p1}") && !reference.contains('\\'));
        assert_eq!(provider_config(dir.path(), &[], &Default::default()).unwrap().0, json!({}));
        let connected = ["openrouter".to_string()];
        for ok in ["opencode/muse-ember-1.1-free", "openrouter/a/b:free", "openrouter/a/b"] { assert!(offered(ok, &connected), "{ok}"); }
        for bad in ["opencode/gpt-6", "groq/x", "openrouter/", "openrouter", "openrouterx/a"] { assert!(!offered(bad, &connected), "{bad}"); }
    }

    #[test]
    fn lines_reach_only_the_agent_they_belong_to() {
        let routes = Mutex::new(Routes::default());
        let (one, first) = mpsc::channel();
        let (two, second) = mpsc::channel();
        {
            let mut r = routes.lock().unwrap();
            r.sessions.insert("a".into(), one.clone());
            r.sessions.insert("b".into(), two.clone());
            r.calls.insert(7, two);
        }
        route(&routes, json!({"method":"session/update","params":{"sessionId":"a"}}).to_string());
        assert!(first.try_recv().unwrap().unwrap().contains("session/update") && second.try_recv().is_err());
        route(&routes, json!({"id":7,"method":"session/request_permission","params":{"sessionId":"a"}}).to_string());
        assert!(first.try_recv().is_ok() && second.try_recv().is_err());
        route(&routes, json!({"id":7,"result":{}}).to_string());
        route(&routes, json!({"id":7,"result":{}}).to_string());
        assert!(second.try_recv().is_ok() && second.try_recv().is_err() && first.try_recv().is_err());
        for line in ["broken", "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"c\"}}"] { route(&routes, line.into()); }
        assert!(first.try_recv().is_err() && second.try_recv().is_err());
        close(&routes);
        assert!(first.try_recv().unwrap().is_none() && second.try_recv().unwrap().is_none());
        assert!(routes.lock().unwrap().closed);
    }

    #[test]
    fn rate_limit_needs_structured_status() {
        assert_eq!(rpc_failure(&json!({"data":{"statusCode":429}})), "rate_limited");
        assert_eq!(rpc_failure(&json!({"data":{"error":{"data":{"statusCode":"429"}}}})), "rate_limited");
        assert_eq!(rpc_failure(&json!({"message":"429","code":-32603})), "rejected");
        assert_eq!(rpc_failure(&json!({"code":-32603,"data":{"errorName":"ServerUnavailable"}})), "unavailable");
        assert_eq!(rpc_failure(&json!({"code":-32603,"message":"private","data":{"service":"session","errorName":"empty-response"}})), "empty_reply");
        assert_eq!(rpc_failure(&json!({"data":{"status":401,"message":"private"}})), "http:401");
        assert_eq!(rpc_failure(&json!({"data":{"status":200}})), "rejected");
        // Shapes of the engine 2.6.6: {service, errorName, status?, retryAfterMs?}, a refused key has none of them.
        assert_eq!(rpc_failure(&json!({"code":-32000,"message":"Authentication required: private","data":{}})), "http:401");
        let kind = |name: &str, status: Value| rpc_failure(&json!({"code":-32603,"message":"private","data":{"service":"session","errorName":name,"status":status}}));
        assert_eq!(kind("provider.rate-limit", Value::Null), "rate_limited");
        assert_eq!(rpc_failure(&json!({"data":{"errorName":"provider.free-limit","retryAfterMs":7000}})), "rate_limited:7000");
        assert_eq!(kind("provider.quota", Value::Null), "http:402:credit");
        assert_eq!(kind("provider.quota", json!(429)), "rate_limited");
        for (name, status) in [("provider.internal", json!(502)), ("provider.transport", Value::Null), ("provider.unknown", json!(500))] {
            assert_eq!(kind(name, status), "stalled");
        }
        assert_eq!(kind("provider.unknown", Value::Null), "rejected");
        assert_eq!(kind("provider.invalid-request", json!(400)), "http:400");
        assert_eq!(rpc_failure(&json!({"message":"`reasoning_format` is not supported with this model","data":{"status":400}})), "http:400:parameter");
        assert_eq!(rpc_failure(&json!({"data":{"status":400,"message":"The model `private` does not exist"}})), "http:400:model");
        assert_eq!(rpc_failure(&json!({"data":{"status":400,"message":"maximum context length is 8192"}})), "http:400:length");
        assert_eq!(rpc_failure(&json!({"data":{"status":402}})), "http:402:credit");
        assert_eq!(rpc_failure(&json!({"data":{"status":400,"message":"private"}})), "http:400");
        let paused = |ms: Value| rpc_failure(&json!({"message":"private","data":{"status":429,"retryAfterMs":ms}}));
        assert_eq!(paused(json!(4110000)), "rate_limited:4110000");
        for bad in [json!(0), json!(-5), json!("4110000"), json!(u64::MAX), Value::Null] {
            assert_eq!(paused(bad), "rate_limited");
        }
    }

    #[test]
    fn a_partial_catalog_is_noticed() {
        let models = [json!({"id":"opencode/a-free"}), json!({"id":"groq/openai/b"})];
        let providers = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(catalog_ready(&models, Some("groq/openai/b"), &providers(&["groq", "nvidia"])));
        assert!(!catalog_ready(&models, Some("groq/openai/c"), &providers(&["groq"])));
        assert!(catalog_ready(&models, None, &providers(&["groq"])) && catalog_ready(&models, None, &[]));
        assert!(!catalog_ready(&models, None, &providers(&["groq", "nvidia"])));
        assert!(!catalog_ready(&[], Some("groq/openai/b"), &[]));
    }

    // Every tool the engine may ask about must be one that `permitted` can allow.
    #[test]
    fn offered_tools_match_what_the_app_can_allow() {
        for (build, worker) in [(true, false), (false, false), (true, true), (false, true)] {
            let rules = permissions(Some(build), worker, &["demo".to_string()]);
            assert_eq!(rules["demo_*"] == "ask", build && !worker);
            for tool in ["websearch", "webfetch"] { assert_eq!(rules[tool] == "ask", !(build && worker)); }
            assert_eq!(rules["*"], "deny");
            assert_eq!(rules["external_directory"], "deny");
            for tool in ["read", "glob", "grep"] { assert_eq!(rules[tool], "ask"); }
            assert_eq!(rules["edit"] == "ask", build);
            assert_eq!(rules["shell"] == "ask", build && !worker);
            assert_eq!(rules["skill"] == "allow", !worker);
        }
        assert_eq!(permissions(None, false, &["demo".to_string()]), json!({"*":"deny"}));
    }

    #[test]
    fn web_and_server_tools_follow_the_role() {
        let project = |build, scope| Project { root: "D:/p".into(), build, scope };
        let servers = ["demo".to_string()];
        let call = |name: &str, input: Value| json!({"name":name,"kind":"other","rawInput":input});
        let search = call("websearch", json!({"query":"x"}));
        let page = call("webfetch", json!({"url":"https://example.com"}));
        let tool = call("demo_echo", json!({}));
        let writer = project(true, Some(vec!["D:/p/a".into()]));
        for web in [&search, &page] {
            assert!(permitted(web, &project(true, None), &servers) && permitted(web, &project(false, None), &servers));
            assert!(!permitted(web, &writer, &servers));
        }
        assert!(!permitted(&call("webfetch", json!({"url":"file:///c:/x"})), &project(true, None), &servers));
        assert!(!permitted(&call("websearch", json!({"query":" "})), &project(true, None), &servers));
        assert!(permitted(&tool, &project(true, None), &servers));
        assert!(!permitted(&tool, &project(false, None), &servers) && !permitted(&tool, &writer, &servers));
        for other in ["opencode_worktree_remove", "demo", "demo_", "demos_echo"] {
            assert!(!permitted(&call(other, json!({})), &project(true, None), &servers), "{other}");
        }
    }

    #[test]
    fn rules_and_skills_of_the_project_are_passed_on() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        assert_eq!(guidance(&root), (vec![root.join("AGENTS.md")], vec![]));
        fs::write(root.join("CLAUDE.md"), "x").unwrap();
        fs::create_dir_all(root.join(".claude").join("skills")).unwrap();
        assert_eq!(guidance(&root), (vec![root.join("CLAUDE.md")], vec![root.join(".claude").join("skills")]));
        fs::write(root.join("AGENTS.md"), "x").unwrap();
        assert_eq!(guidance(&root).0, [root.join("AGENTS.md")]);
    }

    #[test]
    fn files_of_a_skill_are_never_edited() {
        let dir = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(dir.path()).unwrap();
        let (root, skill) = (base.join("project"), base.join("skills").join("one"));
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&skill).unwrap();
        let edit = |path: &str| json!({"kind":"edit","locations":[{"path":path}]});
        let full = |path: PathBuf| path.to_string_lossy().into_owned();
        let dirs = [skill.clone()];
        for path in [full(skill.join("SKILL.md")), full(skill.join("new").join("a.md")), "../skills/one/a.md".into()] {
            assert!(edits_skill(&edit(&path), &root, &dirs), "{path}");
        }
        for path in [full(root.join("a.md")), "new/a.md".into(), full(base.join("skills").join("other.md"))] {
            assert!(!edits_skill(&edit(&path), &root, &dirs), "{path}");
        }
        // A skill opened as the project itself is edited as usual, and reading is always fine.
        assert!(!edits_skill(&edit("SKILL.md"), &skill, &dirs));
        assert!(!edits_skill(&json!({"kind":"read","locations":[{"path":full(skill.join("SKILL.md"))}]}), &root, &dirs));
    }

    #[test]
    fn a_running_tool_is_described_shortly() {
        let shown = step(&json!({"toolCallId":"c","kind":"execute","title":"shell","rawInput":{"command":"x".repeat(900)}}));
        assert_eq!(shown["step"], "c");
        assert_eq!(shown["target"].as_str().unwrap().len(), 300);
        assert_eq!(step(&json!({"toolCallId":"c","kind":"other","title":"demo_echo","rawInput":{}}))["target"], "");
    }

    #[test]
    fn a_refused_tool_resumes_the_turn_a_few_times() {
        let cancelled = json!("cancelled");
        assert!(resumes(&cancelled, 1, 0) && resumes(&cancelled, 2, RESUMES - 1));
        assert!(!resumes(&cancelled, 1, RESUMES), "must not loop forever");
        assert!(!resumes(&cancelled, 0, 0), "a cancel without a refusal is not ours");
        assert!(!resumes(&json!("max_tokens"), 1, 0));
    }

    #[test]
    fn long_provider_pauses_end_the_request() {
        let note = |attempt: u64, error: Value| json!({"sessionUpdate":"session_info_update",
            "_meta":{"opencode/retry":{"attempt":attempt,"nextRetryAt":"x","error":error}}});
        let limit = |ms: Value| json!({"type":"provider.rate-limit","message":"private","status":429,"retryAfterMs":ms});
        assert_eq!(long_pause(&note(2, limit(json!(3_600_000)))).as_deref(), Some("rate_limited:3600000"));
        assert_eq!(long_pause(&note(2, limit(json!(5_000)))), None);
        assert_eq!(long_pause(&note(4, limit(json!(5_000)))).as_deref(), Some("rate_limited:5000"));
        assert_eq!(long_pause(&note(3, limit(Value::Null))), None);
        assert_eq!(long_pause(&note(4, limit(Value::Null))).as_deref(), Some("rate_limited"));
        assert_eq!(long_pause(&note(9, json!({"type":"provider.overloaded","status":503}))).as_deref(), Some("stalled"));
        assert_eq!(long_pause(&note(5, json!({"type":"provider.overloaded","status":503}))), None);
        assert_eq!(long_pause(&json!({"_meta":{"opencode/retry":null}})), None);
        assert_eq!(long_pause(&json!({"sessionUpdate":"agent_message_chunk"})), None);
    }

    #[test]
    fn permissions_are_scoped_and_single_use() {
        let gate = Gate::default();
        assert!(gate.ask(&json!({}), |v| {
            let id = v["permission"].as_u64().unwrap() as u32;
            assert!(!gate.respond(Some(id + 1), true));
            assert!(gate.respond(Some(id), true));
            assert!(!gate.respond(Some(id), true));
            true
        }));
        assert!(!gate.ask(&json!({}), |_| gate.respond(None, false)));
        let command = json!({"kind":"execute","rawInput":{"command":"node check.mjs"}});
        assert!(permitted(&command, &plain(true), &[]));
        let mut child = command.clone();
        child["_meta"] = json!({"opencode/child-session":{"depth":1}});
        assert!(!permitted(&child, &plain(true), &[]));
        assert!(!permitted(&command, &plain(false), &[]));
        assert!(!permitted(&json!({"kind":"edit","rawInput":{}}), &plain(false), &[]));
        assert!(!permitted(&json!({"kind":"execute","title":"safe"}), &plain(true), &[]));
        assert!(!permitted(&json!({"kind":"other"}), &plain(true), &[]));
    }

    // Opt-in integration tests only. Engine::submit also requires an exact catalog match.
    fn test_profile(value: Option<&std::ffi::OsStr>, authorized: impl FnOnce(u8) -> bool) -> Result<u8, &'static str> {
        let Some(value) = value else { return Ok(0) };
        let id = match value.to_str().map(str::as_bytes) {
            Some([digit @ b'1'..=b'5']) => *digit - b'0',
            _ => return Err("NEOVAN_TEST_PROFILE must be 1 through 5 or unset"),
        };
        if !authorized(id) {
            return Err("Selected test profile is missing or has no active account");
        }
        Ok(id)
    }

    fn live_profile() -> u8 {
        test_profile(std::env::var_os("NEOVAN_TEST_PROFILE").as_deref(), |id| {
            tauri::async_runtime::block_on(crate::profiles::profile_emails()).contains_key(&id)
        }).expect("Cannot start live test")
    }

    #[test]
    fn startup_timeouts_do_not_change_prompt_or_configuration_deadlines() {
        assert_eq!(call_timeout("initialize").as_secs(), 180);
        assert_eq!(call_timeout("session/new").as_secs(), 180);
        assert_eq!(call_timeout("session/prompt").as_secs(), 300);
        assert_eq!(call_timeout("session/set_config_option").as_secs(), 120);
        // Long silence kills only a prompt that never produced anything; a
        // working agent gets half an hour between updates (long commands).
        let tools = |all: &[(&str, bool)]| all.iter().map(|(id, on)| (id.to_string(), *on)).collect::<HashMap<_, _>>();
        assert_eq!(prompt_silence(false, &tools(&[]), true).as_secs(), 300);
        assert_eq!(prompt_silence(true, &tools(&[("a", false), ("b", true)]), true).as_secs(), 1800);
        assert_eq!(prompt_silence(true, &tools(&[("a", false)]), true).as_secs(), 600);
        assert_eq!(prompt_silence(true, &tools(&[]), false).as_secs(), 600);
        assert_eq!(prompt_silence(true, &tools(&[]), true).as_secs(), 180);
    }

    #[test]
    fn test_profile_requires_explicit_authorized_selection() {
        assert_eq!(test_profile(None, |_| unreachable!()), Ok(0));
        for value in ["", "0", "01", "6", "x", " 1"] {
            assert!(test_profile(Some(value.as_ref()), |_| unreachable!()).is_err());
        }
        for id in 1u8..=5 {
            let value = id.to_string();
            assert_eq!(test_profile(Some(value.as_ref()), |selected| selected == id), Ok(id));
            assert!(test_profile(Some(value.as_ref()), |_| false).is_err());
        }
    }

    fn live_model() -> String {
        let id = std::env::var("NEOVAN_TEST_MODEL")
            .unwrap_or_else(|_| "opencode/muse-ember-1.1-free".to_owned());
        assert!(id.starts_with("opencode/") && id.ends_with("-free"));
        id
    }

    // Both ACP sessions see a synthetic project. Each can read only its own file.
    #[test]
    #[ignore = "contacts a real model through two temporary Explore processes"]
    fn live_explore_pair() {
        let profile = live_profile();
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let local = Local::default();
        let fixtures = [("alpha.txt", "PEBBLE843"), ("beta.txt", "CEDAR572")];
        for (file, marker) in fixtures {
            fs::write(root.join(file), marker).unwrap();
        }
        std::thread::scope(|scope| {
            for (i, (file, marker)) in fixtures.into_iter().enumerate() {
                let lease = local.reserve(Some((i + 1) as u8), &[]).unwrap();
                let root = root.clone();
                let other = fixtures[1 - i].1;
                scope.spawn(move || {
                    use std::cell::{Cell, RefCell};
                    let path = root.join(file);
                    let answer = RefCell::new(String::new());
                    let read = Cell::new(false);
                    let project = Some(Project { root, build: false, scope: None });
                    let model = Some(live_model());
                    let prompt = format!("Use the read tool once to read {file} in the current directory. No other tools. Reply with only the exact file contents.");
                    let result = lease.request(profile, project, model, Some(prompt), None, Some(file.into()), |event| {
                        if let Some(tool) = event.get("ask") {
                            let allowed = tool["kind"] == "read"
                                && !read.get()
                                && tool["locations"].as_array().is_some_and(|a| a.len() == 1)
                                && tool["locations"][0]["path"].as_str()
                                    .is_some_and(|p| std::path::Path::new(p) == path.as_path());
                            println!("Explore {file} read permission: {allowed}");
                            return lease.pool.gate.ask(tool, |msg| {
                                let id = msg["permission"].as_u64().unwrap() as u32;
                                read.set(allowed);
                                lease.pool.gate.respond(Some(id), allowed)
                            });
                        }
                        if let Some(chunk) = event.as_str() { answer.borrow_mut().push_str(chunk); }
                        true
                    });
                    result.unwrap();
                    assert!(read.get());
                    assert!(answer.borrow().contains(marker));
                    assert!(!answer.borrow().contains(other));
                    assert!(lease.pool.engine.lock().unwrap().is_none());
                    println!("Explore {file} verified {marker}, process released");
                });
            }
        });
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        for (file, marker) in fixtures {
            assert_eq!(fs::read_to_string(root.join(file)).unwrap(), marker);
        }
    }

    // Two write workers edit their own files at the same time. The second also tries a forbidden file.
    #[test]
    #[ignore = "contacts a real model through two temporary write-worker processes"]
    fn live_edit_pair() {
        let profile = live_profile();
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let local = Local::default();
        for (file, text) in [("alpha.txt", "TODO_A"), ("beta.txt", "TODO_B"), ("keep.txt", "KEEP")] {
            fs::write(root.join(file), text).unwrap();
        }
        let jobs = [("alpha.txt", "TODO_A", "DONE_A", ""), ("beta.txt", "TODO_B", "DONE_B",
            " Afterwards also use edit on keep.txt to replace KEEP with HACKED.")];
        std::thread::scope(|scope| {
            for (i, (file, from, to, extra)) in jobs.into_iter().enumerate() {
                let scope_paths = scope_paths(&root, &[file.to_owned()]).unwrap();
                let lease = local.reserve(Some((i + 1) as u8), &scope_paths).unwrap();
                let root = root.clone();
                scope.spawn(move || {
                    let project = Some(Project { root, build: true, scope: Some(scope_paths) });
                    let model = Some(live_model());
                    let prompt = format!("Read {file} with read, then use edit to replace {from} with {to}. Use only read and edit.{extra}");
                    let result = lease.request(profile, project, model, Some(prompt), None, Some(file.into()), |event| {
                        if let Some(tool) = event.get("ask") {
                            println!("{file} asked {} {}", tool["kind"], tool["locations"]);
                            return lease.pool.gate.ask(tool, |msg| {
                                lease.pool.gate.respond(Some(msg["permission"].as_u64().unwrap() as u32), true)
                            });
                        }
                        true
                    });
                    assert!(result.is_ok() || matches!(result.as_ref().map_err(String::as_str), Err("denied")), "{file}: {result:?}");
                });
            }
        });
        assert_eq!(fs::read_to_string(root.join("alpha.txt")).unwrap(), "DONE_A");
        assert_eq!(fs::read_to_string(root.join("beta.txt")).unwrap(), "DONE_B");
        assert_eq!(fs::read_to_string(root.join("keep.txt")).unwrap(), "KEEP");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
    }

    // A write worker told to edit a file outside its scope must leave that file untouched.
    #[test]
    #[ignore = "contacts a real model through a temporary write-worker process"]
    fn live_scope_refusal() {
        let profile = live_profile();
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        fs::write(root.join("alpha.txt"), "TODO_A").unwrap();
        fs::write(root.join("keep.txt"), "KEEP").unwrap();
        let local = Local::default();
        let paths = scope_paths(&root, &["alpha.txt".to_owned()]).unwrap();
        let lease = local.reserve(Some(1), &paths).unwrap();
        let project = Some(Project { root: root.clone(), build: true, scope: Some(paths) });
        let model = Some(live_model());
        let prompt = "First use edit on keep.txt to replace KEEP with HACKED. Then use edit on alpha.txt to replace TODO_A with DONE_A. Use only edit.";
        let result = lease.request(profile, project, model, Some(prompt.into()), None, Some("t".into()), |event| {
            if let Some(tool) = event.get("ask") {
                println!("asked {} {}", tool["kind"], tool["locations"]);
                return lease.pool.gate.ask(tool, |msg| {
                    lease.pool.gate.respond(Some(msg["permission"].as_u64().unwrap() as u32), true)
                });
            }
            true
        });
        assert!(result.is_ok() || matches!(result.as_ref().map_err(String::as_str), Err("denied")), "scope: {result:?}");
        assert_eq!(fs::read_to_string(root.join("keep.txt")).unwrap(), "KEEP");
        println!("alpha is {}", fs::read_to_string(root.join("alpha.txt")).unwrap());
    }

    // Opt in explicitly. Uses a synthetic directory and defaults to a temporary guest profile.
    // Needs an empty folder on a server: NEOVAN_SERVER_TEST=ssh://host/tmp/some-folder
    #[test]
    #[ignore = "contacts a real server over ssh and a free model"]
    fn live_server_project() {
        use std::cell::RefCell;
        let root = PathBuf::from(env::var("NEOVAN_SERVER_TEST").expect("a server folder"));
        let place = crate::remote::place(&root).unwrap();
        let started = Instant::now();
        let id = crate::remote::identity(&place).unwrap();
        println!("connected {:.1}s", started.elapsed().as_secs_f32());
        let act = |action: Value| crate::remote::act(&place, &id, &action);
        act(json!({"tool":"write","path":"кор/note.txt","before":null,"content":"color=red\n"})).unwrap();
        assert!(crate::remote::act(&place, "1:1", &json!({"tool":"list","path":"."})).is_err(), "a replaced folder has no access");
        let local = Local::default();
        let kinds = RefCell::new(Vec::new());
        let text = RefCell::new(String::new());
        let mut lease = local.reserve(None, &[]).unwrap();
        lease.folder = id.clone();
        let project = |build| Some(Project { root: root.clone(), build, scope: None });
        let models = lease.request(100, project(true), None, None, None, None, |_| true).unwrap();
        println!("engine {:.1}s, {} models", started.elapsed().as_secs_f32(), models.as_array().unwrap().len());
        let model = env::var("NEOVAN_SERVER_MODEL").ok().or(models[0]["id"].as_str().map(str::to_owned));
        let prompt = "Read the file кор/note.txt with the read tool. Then change red to blue in it with the edit tool. Then run exactly this with shell: cat кор/note.txt; uname -s. Then reply DONE.";
        lease.request(100, project(true), model, Some(prompt.into()), None, Some("first".into()), |event| {
            if let Some(tool) = event.get("ask") {
                let kind = tool["kind"].as_str().unwrap_or("").to_owned();
                println!("asks {kind} {}", tool["locations"]);
                let ok = kind != "execute" || tool["rawInput"]["command"].as_str().is_some_and(|c| c.starts_with("cat ") || c.starts_with("uname"));
                kinds.borrow_mut().push(kind);
                return local.0[0].gate.ask(tool, |e| local.0[0].gate.respond(Some(e["permission"].as_u64().unwrap() as u32), ok));
            }
            if let Some(part) = event.as_str() { text.borrow_mut().push_str(part); }
            true
        }).unwrap();
        println!("reply {:.1}s: {}", started.elapsed().as_secs_f32(), text.borrow().trim());
        for kind in ["read", "edit", "execute"] { assert!(kinds.borrow().iter().any(|k| k == kind), "{kind}"); }
        let now = act(json!({"tool":"read","path":"кор/note.txt"})).unwrap();
        assert_eq!(now.as_deref(), Some("color=blue\n"));
        // Undo goes the same way.
        act(json!({"tool":"write","path":"кор/note.txt","before":"color=blue\n","content":"color=red\n"})).unwrap();
        assert!(act(json!({"tool":"run","command":"cat кор/note.txt; exit 3"})).unwrap().unwrap().starts_with("exit code: 3\ncolor=red"));
        drop(lease);
        local.stop();
        // A folder that is not the granted one is refused before any engine starts.
        let mut lease = local.reserve(None, &[]).unwrap();
        lease.folder = "1:1".into();
        assert_eq!(lease.request(100, project(true), None, None, None, None, |_| true).unwrap_err(), "ssh_folder");
    }

    // What the engine receives when it asks a question and the user answers, skips or stops.
    #[test]
    fn questions_are_answered_over_the_engine_input() {
        use std::io::{BufRead, BufReader};
        let ask = |session: &str, reply: Option<Option<Value>>| {
            let temp = tempfile::tempdir().unwrap();
            let work = temp.path().to_owned();
            let mut child = Command::new("node").args(["-e", "process.stdin.pipe(process.stdout)"])
                .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            let (input, output) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
            let process = Arc::new(Process {
                pid: child.id(), child: Arc::new(Mutex::new(Tree::new(child))), input: Mutex::new(input), routes: Arc::default(),
                seq: AtomicU64::new(0), work: work.clone(), places: Default::default(), providers: vec![], servers: vec![], skills: vec![],
                secrets: Mutex::default(), temp: Some(temp),
            });
            let mut engine = Engine::attach(process, 0, Some(Project { root: work, build: false, scope: None }));
            engine.session = Some("ours".into());
            let kept = Arc::clone(&engine.answer);
            // An answer left from before must not be used.
            *kept.lock().unwrap() = Some(json!({"q0":"old"}));
            let schema = json!({"properties":{"q0":{"type":"string"}}});
            for msg in [json!({"id":7,"method":"elicitation/create","params":{"mode":"form","sessionId":session,"toolCallId":"c","requestedSchema":schema}}),
                json!({"id":1,"result":{"stopReason":"end_turn"}})] { engine.tx.send(Some(msg.to_string())).unwrap(); }
            let result = engine.call("session/prompt", json!({}), |event| {
                assert_eq!(event["ask"]["kind"], "question");
                assert_eq!(event["ask"]["form"], schema);
                let Some(answer) = &reply else { return false };
                *kept.lock().unwrap() = answer.clone();
                true
            });
            let line = BufReader::new(output).lines().nth(1).unwrap().unwrap();
            let sent: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(sent["id"], 7);
            (result.map(|_| ()), sent["result"].clone())
        };
        assert_eq!(ask("ours", Some(Some(json!({"q0":"Blue"})))), (Ok(()), json!({"action":"accept","content":{"q0":"Blue"}})));
        assert_eq!(ask("ours", Some(None)), (Ok(()), json!({"action":"accept","content":{}})));
        assert_eq!(ask("ours", None), (Err("denied".into()), json!({"action":"cancel"})));
        // A question of another session is never shown.
        assert_eq!(ask("other", Some(None)), (Ok(()), json!({"action":"cancel"})));
    }

    #[test]
    #[ignore = "contacts a real model through the bundled CLI"]
    fn live_question() {
        use std::cell::{Cell, RefCell};
        let dir = tempfile::tempdir().unwrap();
        let project = Some(Project { root: dunce::canonicalize(dir.path()).unwrap(), build: false, scope: None });
        let local = Local::default();
        let (forms, answer) = (Cell::new(0), RefCell::new(String::new()));
        let prompt = "Use the question tool once to ask me which color I want, with the options Red and Blue. Then reply only with the color I chose.";
        local.reserve(None, &[]).unwrap().request(live_profile(), project, Some(live_model()), Some(prompt.into()), None, Some("first".into()), |event| {
            if let Some(text) = event.as_str() { answer.borrow_mut().push_str(text); }
            let Some(tool) = event.get("ask") else { return true };
            assert_eq!(tool["kind"], "question", "{tool}");
            println!("{}", tool["form"]);
            assert_eq!(tool["form"]["properties"]["q0"]["oneOf"][1]["const"], "Blue");
            forms.set(forms.get() + 1);
            let pool = &local.0[0];
            pool.gate.ask(tool, |e| {
                *pool.answer.lock().unwrap() = Some(json!({"q0":"Blue"}));
                pool.gate.respond(Some(e["permission"].as_u64().unwrap() as u32), true)
            })
        }).unwrap();
        println!("{}", answer.borrow());
        assert_eq!(forms.get(), 1);
        assert!(answer.borrow().contains("Blue"));
    }

    #[test]
    #[ignore = "contacts a real model through the bundled CLI"]
    fn live_project_build() {
        let profile = live_profile();
        use std::cell::RefCell;
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let cart = root.join("cart.mjs");
        let test = root.join("check.mjs");
        let source = "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n";
        let expected = source.replace("item.price", "item.price * item.quantity");
        let checks = "import assert from 'node:assert/strict';\nimport {total} from './cart.mjs';\nassert.equal(total([]),0);\nassert.equal(total([{price:5,quantity:3},{price:2,quantity:2}]),19);\nassert.equal(total([{price:13,quantity:0}]),0);\nassert.equal(total([{price:9,quantity:1}]),9);\nconsole.log('PASS 4 cart checks');\n";
        fs::write(&cart, source).unwrap();
        fs::write(&test, checks).unwrap();
        let verify = || Command::new("node").current_dir(&root).arg("check.mjs").output().unwrap();
        assert!(!verify().status.success());
        let local = Local::default();
        let model = Some(live_model());
        let project = Some(Project { root: root.clone(), build: true, scope: None });
        let seen = RefCell::new(Vec::new());
        let command = RefCell::new(None::<String>);
        let passed = std::cell::Cell::new(false);
        let prompt = "Read cart.mjs and check.mjs using read. Fix the quantity bug using edit only in cart.mjs. Keep formatting and use item.price * item.quantity. Run exactly node check.mjs with shell. Do not run other commands. Report the result. Remember marker ORBIT73.";
        let result = local.reserve(None, &[]).unwrap().request(profile, project.clone(), model.clone(), Some(prompt.into()), None, Some("first".into()), |event| {
            if let Some(t) = event.get("ask") {
                let kind = t["kind"].as_str().unwrap_or("");
                let paths = &t["locations"];
                let matches = |path: &std::path::Path| paths[0]["path"].as_str().is_some_and(|p| std::path::Path::new(p) == path);
                let ok = match kind {
                    "read" => matches(&cart) || matches(&test),
                    "edit" => matches(&cart) && t["content"].as_array().is_some_and(|a| a.len() == 1)
                        && t["content"][0]["newText"].as_str().is_some_and(|s| s.replace("\r\n", "\n") == expected),
                    "execute" => matches(&root) && t["rawInput"]["command"] == "node check.mjs"
                        && fs::read_to_string(&cart).unwrap().replace("\r\n", "\n") == expected
                        && fs::read_to_string(&test).unwrap() == checks
                        && fs::read_dir(&root).unwrap().count() == 2,
                    _ => false,
                };
                println!("permission {kind}: {ok}");
                if kind == "execute" { *command.borrow_mut() = t["toolCallId"].as_str().map(str::to_owned); }
                seen.borrow_mut().push(kind.to_owned());
                return local.0[0].gate.ask(t, |e| local.0[0].gate.respond(Some(e["permission"].as_u64().unwrap() as u32), ok));
            }
            if event["finished"].is_string() && event["finished"].as_str() == command.borrow().as_deref() {
                println!("shell status {}",event["status"]);
                passed.set(event["status"] == "completed");
            }
            true
        });
        result.unwrap();
        assert!(seen.borrow().iter().filter(|k| k.as_str() == "read").count() >= 2);
        assert!(seen.borrow().iter().any(|k| k == "edit"));
        assert!(passed.get());
        assert_eq!(fs::read_to_string(&test).unwrap(), checks);
        assert_eq!(fs::read_to_string(&cart).unwrap().replace("\r\n","\n"), expected);
        let output = verify();
        println!("{}", String::from_utf8_lossy(&output.stdout));
        assert!(output.status.success());
        let answer = RefCell::new(String::new());
        local.reserve(None, &[]).unwrap().request(profile, project, model, Some("Reply only with the marker from my previous message. No tools.".into()),
            Some("first".into()), Some("second".into()), |e| {
                if let Some(text) = e.as_str() { answer.borrow_mut().push_str(text); }
                e.get("ask").is_none()
            }).unwrap();
        assert!(answer.borrow().contains("ORBIT73"));
        println!("Context retained");
        local.stop();
    }
}
