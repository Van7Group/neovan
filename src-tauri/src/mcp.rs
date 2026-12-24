use keyring::{Entry, Error};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap, env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};

// MCP servers the user added. The file keeps names and addresses only. Variables and headers
// usually hold keys, so they live in Windows Credential Manager and never return to the interface.
static STORAGE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Server {
    name: String,
    // A command line, or the address of a remote server.
    target: String,
    enabled: bool,
    // Names of the stored variables or headers.
    #[serde(default)]
    secrets: Vec<String>,
}

type Secrets = BTreeMap<String, String>;

// Tools are called "name_tool", so a name has no underscore and one name is never part of another's.
fn valid_name(name: &str) -> bool {
    name.len() <= 30 && name.starts_with(|c: char| c.is_ascii_lowercase()) && !name.starts_with("opencode") && !name.starts_with("neovan")
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn remote(target: &str) -> bool {
    target.starts_with("https://") || target.starts_with("http://")
}

// Keys must not travel unprotected, so plain http is for this computer only.
fn valid_target(target: &str) -> bool {
    if target.is_empty() || target.len() > 1000 || target.chars().any(char::is_control) { return false; }
    if !remote(target) { return !split(target).is_empty(); }
    reqwest::Url::parse(target).is_ok_and(|url| url.scheme() == "https"
        || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
}

fn valid_secrets(secrets: &Secrets) -> bool {
    secrets.iter().all(|(key, value)| !key.is_empty() && !value.is_empty()
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        && !value.chars().any(char::is_control))
}

// Words of a command line. Double quotes keep spaces, backslashes are plain path characters.
fn split(line: &str) -> Vec<String> {
    let (mut words, mut word, mut quoted, mut open) = (Vec::new(), String::new(), false, false);
    for c in line.chars() {
        match c {
            '"' => { quoted = !quoted; open = true; }
            c if c.is_whitespace() && !quoted => {
                if open { words.push(std::mem::take(&mut word)); open = false; }
            }
            c => { word.push(c); open = true; }
        }
    }
    if open { words.push(word); }
    words
}

// "npx" is npx.cmd on Windows. The engine and the check must start the same file.
fn program(name: &str) -> Option<PathBuf> {
    let path = Path::new(name);
    if path.components().count() > 1 { return path.is_file().then(|| path.to_owned()); }
    let mut endings: Vec<String> = Vec::new();
    if path.extension().is_some() || !cfg!(windows) { endings.push(String::new()); }
    if cfg!(windows) { endings.extend([".exe", ".cmd", ".bat"].map(String::from)); }
    env::split_paths(&env::var_os("PATH")?)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| endings.iter().map(move |end| dir.join(format!("{name}{end}"))).collect::<Vec<_>>())
        .find(|file| file.is_file())
}

fn index(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_local_data_dir().map_err(|_| "storage".to_string())?.join("mcp.json"))
}

fn load(file: &Path) -> Result<Vec<Server>, String> {
    let data = match fs::read(file) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("storage".into()),
    };
    let servers: Vec<Server> = serde_json::from_slice(&data).map_err(|_| "storage".to_string())?;
    Ok(servers.into_iter().filter(|s| valid_name(&s.name) && valid_target(&s.target)).collect())
}

fn store(file: &Path, servers: &[Server]) -> Result<(), String> {
    let dir = file.parent().ok_or("storage")?;
    fs::create_dir_all(dir).map_err(|_| "storage")?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "storage")?;
    serde_json::to_writer(&mut temp, servers).map_err(|_| "storage")?;
    temp.persist(file).map_err(|_| "storage")?;
    Ok(())
}

fn entry(name: &str) -> Result<Entry, String> {
    Entry::new("group.van7.neovan", &format!("mcp:{name}")).map_err(|_| "storage".to_string())
}

fn forget(name: &str) -> Result<(), String> {
    match entry(name)?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(_) => Err("storage".into()),
    }
}

fn secrets(server: &Server) -> Result<Secrets, String> {
    if server.secrets.is_empty() { return Ok(Secrets::new()); }
    let text = entry(&server.name)?.get_password().map_err(|_| "storage")?;
    serde_json::from_str(&text).map_err(|_| "storage".into())
}

// The form in which the engine takes a server when a session opens.
fn describe(server: &Server, secrets: &Secrets) -> Option<Value> {
    let pairs: Vec<Value> = secrets.iter().map(|(name, value)| json!({"name":name,"value":value})).collect();
    if remote(&server.target) {
        return Some(json!({"type":"http","name":server.name,"url":server.target,"headers":pairs}));
    }
    let words = split(&server.target);
    let (first, args) = words.split_first()?;
    Some(json!({"name":server.name,"command":program(first)?,"args":args,"env":pairs}))
}

// Servers for the next engine start. One that cannot be started is left out.
pub fn servers(app: &tauri::AppHandle) -> Vec<Value> {
    let Ok(all) = index(app).and_then(|file| load(&file)) else { return Vec::new() };
    all.iter().filter(|s| s.enabled).filter_map(|s| describe(s, &secrets(s).ok()?)).collect()
}

#[tauri::command]
pub fn mcp_list(app: tauri::AppHandle) -> Result<Vec<Server>, String> {
    load(&index(&app)?)
}

// Running engines keep the servers they started with, so every change stops them.
#[tauri::command]
pub async fn mcp_save(
    app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>,
    name: String, target: String, secrets: Secrets,
) -> Result<Vec<Server>, String> {
    let target = target.trim().to_owned();
    if !valid_name(&name) { return Err("name".into()); }
    if !valid_target(&target) { return Err("target".into()); }
    if !valid_secrets(&secrets) { return Err("secrets".into()); }
    let text = serde_json::to_string(&secrets).map_err(|_| "secrets")?;
    // Windows keeps at most 2560 bytes, and the text is stored as UTF-16.
    if text.encode_utf16().count() > 1280 { return Err("long".into()); }
    let file = index(&app)?;
    let servers = {
        let _lock = STORAGE.lock().map_err(|_| "storage")?;
        let mut servers = load(&file)?;
        if servers.iter().any(|s| s.name == name) { return Err("exists".into()); }
        if secrets.is_empty() { forget(&name)?; }
        else { entry(&name)?.set_password(&text).map_err(|_| "storage")?; }
        servers.push(Server { name, target, enabled: true, secrets: secrets.into_keys().collect() });
        store(&file, &servers)?;
        servers
    };
    engines.stop();
    Ok(servers)
}

// "enabled" switches a server, its absence removes the server with its stored values.
#[tauri::command]
pub async fn mcp_change(
    app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>, name: String, enabled: Option<bool>,
) -> Result<Vec<Server>, String> {
    let file = index(&app)?;
    let servers = {
        let _lock = STORAGE.lock().map_err(|_| "storage")?;
        let mut servers = load(&file)?;
        match enabled {
            Some(on) => for server in servers.iter_mut().filter(|s| s.name == name) { server.enabled = on; },
            None => {
                if servers.iter().any(|s| s.name == name) { forget(&name)?; }
                servers.retain(|s| s.name != name);
            }
        }
        store(&file, &servers)?;
        servers
    };
    engines.stop();
    Ok(servers)
}

const CHECK: Duration = Duration::from_secs(60);

fn hello() -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},
        "clientInfo":{"name":"NeoVan","version":env!("CARGO_PKG_VERSION")}}})
}

fn tool_names(reply: &Value) -> Option<Vec<String>> {
    Some(reply["result"]["tools"].as_array()?.iter().filter_map(|t| Some(t["name"].as_str()?.chars().take(80).collect())).collect())
}

fn check_local(server: &Value) -> Result<Vec<String>, String> {
    let mut cmd = Command::new(server["command"].as_str().ok_or("start")?);
    cmd.args(server["args"].as_array().into_iter().flatten().filter_map(Value::as_str))
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    for pair in server["env"].as_array().into_iter().flatten() {
        if let (Some(name), Some(value)) = (pair["name"].as_str(), pair["value"].as_str()) { cmd.env(name, value); }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().map_err(|_| "start")?;
    // Closing its input tells the server to leave, also one started through a .cmd file.
    let talk = |child: &mut std::process::Child| -> Result<Vec<String>, String> {
        let mut input = child.stdin.take().ok_or("start")?;
        let output = child.stdout.take().ok_or("start")?;
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = String::new();
                match (&mut reader).take(4_194_304).read_line(&mut line) {
                    Ok(n) if n > 0 => if tx.send(line).is_err() { break },
                    _ => break,
                }
            }
        });
        let end = Instant::now() + CHECK;
        let mut ask = |messages: &[Value], id: u64| -> Result<Value, String> {
            for message in messages { writeln!(input, "{message}").map_err(|_| "reply")?; }
            loop {
                let left = end.checked_duration_since(Instant::now()).ok_or("reply")?;
                let line = rx.recv_timeout(left).map_err(|_| "reply")?;
                let Ok(reply) = serde_json::from_str::<Value>(&line) else { continue };
                if reply["id"] == id { return Ok(reply); }
            }
        };
        if ask(&[hello()], 1)?["result"].is_null() { return Err("reply".into()); }
        let reply = ask(&[json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})], 2)?;
        tool_names(&reply).ok_or("reply".into())
    };
    let result = talk(&mut child);
    for _ in 0..20 {
        if matches!(child.try_wait(), Ok(Some(_))) { return result; }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    result
}

// A remote server answers with JSON or with an event stream that carries the same JSON.
fn reply_in(body: &str, id: u64) -> Option<Value> {
    std::iter::once(body).chain(body.lines().filter_map(|line| line.strip_prefix("data:")))
        .filter_map(|text| serde_json::from_str::<Value>(text.trim()).ok()).find(|reply| reply["id"] == id)
}

async fn check_remote(server: &Value) -> Result<Vec<String>, String> {
    let url = server["url"].as_str().ok_or("start")?;
    // Stored headers must not follow a redirect to another host.
    let client = reqwest::Client::builder().timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "start")?;
    let mut session: Option<String> = None;
    let steps = [(hello(), 1), (json!({"jsonrpc":"2.0","method":"notifications/initialized"}), 0),
        (json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}), 2)];
    for (message, id) in steps {
        let mut request = client.post(url).header("Accept", "application/json, text/event-stream").json(&message);
        for pair in server["headers"].as_array().into_iter().flatten() {
            if let (Some(name), Some(value)) = (pair["name"].as_str(), pair["value"].as_str()) { request = request.header(name, value); }
        }
        if let Some(id) = &session { request = request.header("Mcp-Session-Id", id); }
        let response = request.send().await.map_err(|_| "start")?;
        if matches!(response.status().as_u16(), 401 | 403) { return Err("denied".into()); }
        if !response.status().is_success() { return Err("reply".into()); }
        if let Some(id) = response.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()) { session = Some(id.to_owned()); }
        if id == 0 { continue; }
        let reply = reply_in(&response.text().await.map_err(|_| "reply")?, id).ok_or("reply")?;
        if reply["result"].is_null() { return Err("reply".into()); }
        if id == 2 { return tool_names(&reply).ok_or("reply".into()); }
    }
    Err("reply".into())
}

// Starts the server once, outside the engine, and returns the names of its tools.
#[tauri::command]
pub async fn mcp_check(app: tauri::AppHandle, name: String) -> Result<Vec<String>, String> {
    let server = load(&index(&app)?)?.into_iter().find(|s| s.name == name).ok_or("start")?;
    let described = describe(&server, &secrets(&server)?).ok_or("start")?;
    if remote(&server.target) { return check_remote(&described).await; }
    tauri::async_runtime::spawn_blocking(move || check_local(&described)).await.map_err(|_| "start")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_addresses_and_values_are_checked() {
        for good in ["github", "my-server", "a1"] { assert!(valid_name(good), "{good}"); }
        for bad in ["", "1a", "My", "a_b", "opencode", "opencode-x", "neovan-site", "a b", "a*"] { assert!(!valid_name(bad), "{bad}"); }
        for good in ["npx -y pkg", "https://example.com/mcp", "http://127.0.0.1:3000/mcp", "http://localhost/mcp"] {
            assert!(valid_target(good), "{good}");
        }
        for bad in ["", "   ", "http://example.com/mcp", "https://", "a\nb"] { assert!(!valid_target(bad), "{bad}"); }
        let pair = |k: &str, v: &str| Secrets::from([(k.to_string(), v.to_string())]);
        assert!(valid_secrets(&Secrets::new()) && valid_secrets(&pair("Authorization", "Bearer x")));
        assert!(!valid_secrets(&pair("A B", "x")) && !valid_secrets(&pair("A", "x\ny")) && !valid_secrets(&pair("A", "")));
    }

    #[test]
    fn a_command_line_keeps_quoted_paths() {
        assert_eq!(split(r#"npx  -y "C:\My Files\a" "" b"#), ["npx", "-y", r"C:\My Files\a", "", "b"]);
        assert!(split("  ").is_empty());
    }

    #[test]
    fn servers_are_described_for_the_engine_and_stored_without_values() {
        let secret = Secrets::from([("Authorization".to_string(), "Bearer top".to_string())]);
        let web = Server { name: "web".into(), target: "https://example.com/mcp".into(), enabled: true, secrets: vec!["Authorization".into()] };
        assert_eq!(describe(&web, &secret).unwrap(), json!({"type":"http","name":"web","url":"https://example.com/mcp",
            "headers":[{"name":"Authorization","value":"Bearer top"}]}));
        let missing = Server { name: "x".into(), target: "no-such-program-neovan".into(), enabled: true, secrets: vec![] };
        assert!(describe(&missing, &Secrets::new()).is_none());
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sub").join("mcp.json");
        assert!(load(&file).unwrap().is_empty());
        store(&file, &[web.clone()]).unwrap();
        assert_eq!(load(&file).unwrap(), [web]);
        assert!(!fs::read_to_string(&file).unwrap().contains("top"));
    }

    #[test]
    fn replies_are_found_in_json_and_event_streams() {
        let tools = r#"{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo"}]}}"#;
        assert_eq!(tool_names(&reply_in(tools, 2).unwrap()).unwrap(), ["echo"]);
        assert!(reply_in(&format!("event: message\ndata: {tools}\n\n"), 2).is_some());
        assert!(reply_in(tools, 1).is_none() && reply_in("oops", 1).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_local_server_is_checked_through_a_cmd_file() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("server.ps1");
        fs::write(&script, "while ($null -ne ($l = [Console]::In.ReadLine())) { $m = $l | ConvertFrom-Json\n\
            if ($m.id -eq 1) { [Console]::Out.WriteLine('{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"capabilities\":{}}}') }\n\
            if ($m.id -eq 2) { [Console]::Out.WriteLine('{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"' + $env:TOOL + '\"}]}}') } }").unwrap();
        let start = dir.path().join("my server.cmd");
        fs::write(&start, "@powershell -NoProfile -ExecutionPolicy Bypass -File \"%~dp0server.ps1\"\r\n").unwrap();
        let server = Server { name: "demo".into(), target: format!("\"{}\"", start.display()), enabled: true, secrets: vec!["TOOL".into()] };
        let secret = Secrets::from([("TOOL".to_string(), "echo".to_string())]);
        assert_eq!(check_local(&describe(&server, &secret).unwrap()).unwrap(), ["echo"]);
    }
}
