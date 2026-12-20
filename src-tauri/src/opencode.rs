use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex, Weak},
    time::{Duration, Instant},
};

#[derive(Default)]
struct Gate {
    sequence: std::sync::atomic::AtomicU32,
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
        let id = self.sequence.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        {
            let Ok(mut slot) = self.pending.lock() else { return false };
            if slot.is_some() { return false; }
            *slot = Some((id, tx));
        }
        let accepted = send(json!({"permission":id,"tool":tool}))
            && rx.recv_timeout(Duration::from_secs(300)).unwrap_or(false);
        self.respond(Some(id), false);
        accepted
    }
}

#[tauri::command]
pub fn answer_opencode(state: tauri::State<'_, Local>, id: u32, allow: bool) -> bool {
    state.0.gate.respond(Some(id), allow)
}

#[derive(Clone, PartialEq, Eq)]
struct Project {
    root: PathBuf,
    build: bool,
}

fn permitted(tool: &Value, build: bool) -> bool {
    // Child sessions require their own permission scope.
    if tool["_meta"].get("opencode/child-session").is_some() { return false; }
    match tool["kind"].as_str() {
        Some("read" | "search") => tool["rawInput"].is_object(),
        Some("execute") => build && tool["rawInput"]["command"].as_str()
            .is_some_and(|s| !s.trim().is_empty() && !s.contains('\0')),
        Some("edit" | "move" | "delete") => build && tool["rawInput"].is_object(),
        _ => false,
    }
}

// Return a stable classification only. RPC error text may contain sensitive data.
fn rpc_failure(error: &Value) -> &'static str {
    for field in ["/data/statusCode", "/data/status", "/data/error/statusCode", "/data/error/data/statusCode", "/code"] {
        if let Some(value) = error.pointer(field) {
            if value.as_u64() == Some(429) || value.as_str() == Some("429") {
                return "rate_limited";
            }
        }
    }
    "rejected"
}

const IDLE: Duration = Duration::from_secs(300);

#[derive(Default)]
struct Pool {
    gate: Gate,
    engine: Mutex<Option<Engine>>,
    // Stop must not wait for a blocked read on the RPC thread.
    current: Mutex<Weak<Mutex<Child>>>,
}

#[derive(Clone)]
pub struct Local(Arc<Pool>);

impl Default for Local {
    fn default() -> Self {
        let pool = Arc::new(Pool::default());
        let weak = Arc::downgrade(&pool);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(10));
            let Some(pool) = weak.upgrade() else { break };
            if let Ok(mut slot) = pool.engine.try_lock() {
                if slot.as_ref().is_some_and(|e| e.last.elapsed() >= IDLE) {
                    slot.take();
                }
            };
        });
        Self(pool)
    }
}

impl Local {
    pub fn stop(&self) {
        self.0.gate.respond(None, false);
        if let Ok(current) = self.0.current.lock() {
            if let Some(child) = current.upgrade() {
                if let Ok(mut c) = child.lock() {
                    let _ = c.kill();
                }
            }
        }
        if let Ok(mut slot) = self.0.engine.try_lock() {
            slot.take();
        }
    }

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
        let mut slot = self.0.engine.try_lock().map_err(|_| "busy")?;
        let live = slot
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
            *slot = Some(Engine::start(profile, project, &self.0)?);
        }
        let engine = slot.as_mut().ok_or("closed")?;
        let result = engine.submit(model, prompt, parent.is_some(), turn, emit);
        engine.last = Instant::now();
        if result.is_err() {
            slot.take();
        }
        result
    }
}

#[tauri::command]
pub fn stop_opencode(state: tauri::State<'_, Local>) {
    state.stop();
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
    stream: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let project = if let Some(root) = root {
        folders.granted(&root)?;
        Some(Project { root, build: build == Some(true) })
    } else { None };
    let local = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        local.request(profile, project, model, prompt, parent, turn, |chunk| {
            if let Some(tool) = chunk.get("ask") {
                return local.0.gate.ask(tool, |event| stream.send(event).is_ok());
            }
            stream.send(chunk).is_ok()
        })
    })
    .await
    .map_err(|_| "worker")?
}

struct Engine {
    project: Option<Project>,
    profile: u8,
    child: Arc<Mutex<Child>>,
    input: ChildStdin,
    rx: mpsc::Receiver<String>,
    _temp: tempfile::TempDir,
    work: PathBuf,
    last: Instant,
    seq: u64,
    session: Option<String>,
    model: Option<String>,
    turn: Option<String>,
    models: Vec<Value>,
}

impl Drop for Engine {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Engine {
    fn alive(&self) -> bool {
        self.child
            .lock()
            .is_ok_and(|mut c| matches!(c.try_wait(), Ok(None)))
    }

    fn matches(&self, expected: &str, model: Option<&str>) -> bool {
        self.turn.as_deref() == Some(expected) && self.model.as_deref() == model
    }

    fn start(profile: u8, project: Option<Project>, pool: &Pool) -> Result<Self, String> {
        let exe = crate::engine::executable()?;
        let temp = tempfile::tempdir().map_err(|_| "temp")?;
        let root = temp.path();
        let work = if let Some(folder) = &project {
            folder.root.clone()
        } else {
            let scratch = root.join("chat");
            fs::create_dir(&scratch).map_err(|_| "temp")?;
            scratch
        };
        let system = PathBuf::from(env::var_os("SystemRoot").ok_or("system")?);
        let mut cmd = Command::new(exe);
        cmd.arg("acp")
            .current_dir(&work)
            .env_clear()
            .env("SystemRoot", &system)
            .env("PATH", system.join("System32"))
            .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // No inherited API keys. Pass only what the Windows toolchain needs.
        let shell = system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let permission = if project.is_some() {
            json!({"*":"ask","external_directory":"deny","task":"deny","subagent":"deny",
                "webfetch":"deny","websearch":"deny"})
        } else {
            json!({"*":"deny"})
        };
        cmd.env("OPENCODE_DISABLE_PROJECT_CONFIG", "1")
            .env("OPENCODE_DISABLE_DEFAULT_PLUGINS", "1")
            .env("OPENCODE_PERMISSION", permission.to_string())
            .env("OPENCODE_CONFIG_CONTENT", json!({"permission":permission,"shell":shell}).to_string())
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
        let mut child = cmd.spawn().map_err(|_| "launch")?;
        let input = child.stdin.take().ok_or("pipe")?;
        let output = child.stdout.take().ok_or("pipe")?;
        let child = Arc::new(Mutex::new(child));
        *pool.current.lock().map_err(|_| "busy")? = Arc::downgrade(&child);
        let (tx, rx) = mpsc::sync_channel(16);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = String::new();
                if (&mut reader).take(4_194_304).read_line(&mut line).is_err()
                    || !line.ends_with('\n')
                {
                    break;
                }
                if tx.send(line).is_err() {
                    break;
                }
            }
        });

        let mut engine = Self {
            project,
            profile,
            child,
            input,
            rx,
            _temp: temp,
            work,
            last: Instant::now(),
            seq: 0,
            session: None,
            model: None,
            turn: None,
            models: Vec::new(),
        };
        engine.call(
            "initialize",
            json!({"protocolVersion":1,"clientCapabilities":{}}),
            |_| true,
        )?;
        engine.new_session()?;
        Ok(engine)
    }

    fn call(
        &mut self,
        method: &str,
        params: Value,
        emit: impl Fn(Value) -> bool,
    ) -> Result<Value, String> {
        self.seq += 1;
        let id = self.seq;
        let mut deadline =
            Instant::now() + Duration::from_secs(if method == "session/prompt" { 180 } else { 40 });
        let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        writeln!(self.input, "{}", request).map_err(|_| "pipe")?;
        loop {
            let wait = deadline
                .checked_duration_since(Instant::now())
                .ok_or("timeout")?;
            let line = self.rx.recv_timeout(wait).map_err(|_| "closed")?;
            let msg: Value = serde_json::from_str(&line).map_err(|_| "protocol")?;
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
                    && u["sessionUpdate"] == "tool_call_update"
                    && matches!(u["status"].as_str(), Some("completed" | "failed"))
                    && !emit(json!({"finished":u["toolCallId"],"status":u["status"]}))
                { return Err("closed".into()); }
                continue;
            }
            if msg["method"] == "session/request_permission" && msg.get("id").is_some() {
                let params = &msg["params"];
                let tool = &params["toolCall"];
                let once = params["options"].as_array()
                    .and_then(|items| items.iter().find(|v| v["kind"] == "allow_once"))
                    .and_then(|v| v["optionId"].as_str());
                let started = Instant::now();
                let allowed = method == "session/prompt"
                    && params["sessionId"].as_str() == self.session.as_deref()
                    && self.project.as_ref().is_some_and(|p| permitted(tool, p.build))
                    && once.is_some() && emit(json!({"ask":tool}));
                deadline += started.elapsed();
                let outcome = if allowed {
                    json!({"outcome":"selected","optionId":once})
                } else { json!({"outcome":"cancelled"}) };
                let response = json!({"jsonrpc":"2.0","id":msg["id"],"result":{"outcome":outcome}});
                writeln!(self.input, "{}", response).map_err(|_| "pipe")?;
                if !allowed { return Err("denied".into()); }
                continue;
            }
            if msg.get("method").is_some() && msg.get("id").is_some() {
                return Err("permission".into());
            }
            if msg["id"] != id {
                continue;
            }
            if let Some(error) = msg.get("error") {
                return Err(rpc_failure(error).into());
            }
            return Ok(msg["result"].clone());
        }
    }

    fn new_session(&mut self) -> Result<(), String> {
        let session = self.call(
            "session/new",
            json!({"cwd":dunce::simplified(&self.work),"mcpServers":[]}),
            |_| true,
        )?;
        self.session = Some(session["sessionId"].as_str().ok_or("session")?.to_owned());
        self.turn = None;
        self.model = None;
        let options = session["configOptions"].as_array().ok_or("catalog")?;
        self.models = options.iter().find(|o| o["id"] == "model")
            .and_then(|o| o["options"].as_array()).ok_or("catalog")?.iter()
            .filter_map(|o| {
                let id = o["value"].as_str()?;
                if !id.starts_with("opencode/") || !id.ends_with("-free") { return None; }
                Some(json!({"id":id,"name":o["name"].as_str().unwrap_or(id).trim_start_matches("OpenCode / ")}))
            }).collect();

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
        let Some(model) = model else {
            return Ok(Value::Array(self.models.clone()));
        };
        let text = prompt.ok_or("prompt")?;
        let next = turn.filter(|s| !s.is_empty()).ok_or("turn")?;
        if !continuation && self.turn.is_some() {
            self.new_session()?;
        }
        if !self.models.iter().any(|m| m["id"] == model.as_str()) {
            return Err("model".into());
        }
        let sid = self.session.clone().ok_or("session")?;
        let mode = if self.project.as_ref().is_some_and(|p| p.build) { "build" } else { "plan" };
        if !continuation {
            for (key, value) in [("mode", mode), ("model", model.as_str())] {
                let res = self.call(
                    "session/set_config_option",
                    json!({"sessionId":sid,"configId":key,"value":value}),
                    |_| true,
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
        let reply = self.call(
            "session/prompt",
            json!({"sessionId":sid,"prompt":[{"type":"text","text":text}]}),
            emit,
        )?;
        if reply["stopReason"] != "end_turn" {
            return Err("interrupted".into());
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
    fn rate_limit_needs_structured_status() {
        assert_eq!(rpc_failure(&json!({"data":{"statusCode":429}})), "rate_limited");
        assert_eq!(rpc_failure(&json!({"data":{"error":{"data":{"statusCode":"429"}}}})), "rate_limited");
        assert_eq!(rpc_failure(&json!({"message":"429","code":-32603})), "rejected");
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
        assert!(permitted(&command, true));
        let mut child = command.clone();
        child["_meta"] = json!({"opencode/child-session":{"depth":1}});
        assert!(!permitted(&child, true));
        assert!(!permitted(&command, false));
        assert!(!permitted(&json!({"kind":"edit","rawInput":{}}), false));
        assert!(!permitted(&json!({"kind":"execute","title":"safe"}), true));
        assert!(!permitted(&json!({"kind":"other"}), true));
    }

    // Opt in explicitly. Uses a temporary profile and a synthetic directory.
    #[test]
    #[ignore = "contacts a real model through the bundled CLI"]
    fn live_project_build() {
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
        let model = Some("opencode/muse-ember-1.1-free".to_owned());
        let project = Some(Project { root: root.clone(), build: true });
        let seen = RefCell::new(Vec::new());
        let command = RefCell::new(None::<String>);
        let passed = std::cell::Cell::new(false);
        let prompt = "Read cart.mjs and check.mjs using read. Fix the quantity bug using edit only in cart.mjs. Keep formatting and use item.price * item.quantity. Run exactly node check.mjs with shell. Do not run other commands. Report the result. Remember marker ORBIT73.";
        let result = local.request(0, project.clone(), model.clone(), Some(prompt.into()), None, Some("first".into()), |event| {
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
                return local.0.gate.ask(t, |e| local.0.gate.respond(Some(e["permission"].as_u64().unwrap() as u32), ok));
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
        local.request(0, project, model, Some("Reply only with the marker from my previous message. No tools.".into()),
            Some("first".into()), Some("second".into()), |e| {
                if let Some(text) = e.as_str() { answer.borrow_mut().push_str(text); }
                e.get("ask").is_none()
            }).unwrap();
        assert!(answer.borrow().contains("ORBIT73"));
        println!("Context retained");
        local.stop();
    }
}
