// Projects on a server. NeoVan uses the ssh client of the system with the user's own
// ~/.ssh/config: it keeps no keys, asks for no passwords and installs nothing on the server.
use crate::project::Folders;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};

pub const CHANGED: &str = "Project directory changed";

// A folder on a server is written as ssh://host/absolute/path, with a host name of ~/.ssh/config.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub host: String,
    pub dir: String,
}

fn valid_host(name: &str) -> bool {
    !name.is_empty() && name.len() <= 100 && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn valid_dir(dir: &str) -> bool {
    dir.len() <= 1000 && !dir.chars().any(char::is_control)
        && dir.strip_prefix('/').is_some_and(|rest| rest.split('/').all(|part| !matches!(part, "" | "." | "..")))
}

pub fn place(root: &Path) -> Option<Place> {
    let (host, dir) = root.to_str()?.strip_prefix("ssh://")?.split_once('/')?;
    let dir = format!("/{dir}");
    (valid_host(host) && valid_dir(&dir)).then(|| Place { host: host.into(), dir })
}

// Names of single hosts. Patterns are settings for other entries, not servers.
fn read_hosts(config: &str) -> Vec<String> {
    let mut hosts: Vec<String> = Vec::new();
    for line in config.lines() {
        let mut words = line.split(|c: char| c.is_whitespace() || c == '=').filter(|w| !w.is_empty());
        if !words.next().is_some_and(|word| word.eq_ignore_ascii_case("host")) { continue; }
        for name in words.take_while(|w| !w.starts_with('#')).map(|w| w.trim_matches('"')) {
            if valid_host(name) && !hosts.iter().any(|h| h == name) { hosts.push(name.into()); }
        }
    }
    hosts
}

fn hosts() -> Vec<String> {
    let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    home.and_then(|home| fs::read_to_string(PathBuf::from(home).join(".ssh").join("config")).ok())
        .map(|text| read_hosts(&text)).unwrap_or_default()
}

// The remote login shell takes the text as one word, so nothing in it is expanded.
fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\r', "").replace('\'', r"'\''"))
}

fn ssh(host: &str, remote: &str) -> Result<Command, String> {
    if !hosts().iter().any(|h| h == host) { return Err("ssh_host".into()); }
    #[cfg(windows)]
    let program = PathBuf::from(env::var_os("SystemRoot").ok_or("system")?).join(r"System32\OpenSSH\ssh.exe");
    #[cfg(not(windows))]
    let program = PathBuf::from("/usr/bin/ssh");
    if !program.is_file() { return Err("ssh_client".into()); }
    let mut cmd = Command::new(program);
    cmd.arg("-T");
    // Never prompt, never accept an unknown server, and lend the server no keys or ports.
    for option in ["BatchMode=yes", "StrictHostKeyChecking=yes", "ConnectTimeout=15", "ServerAliveInterval=15",
        "ServerAliveCountMax=4", "ForwardAgent=no", "ForwardX11=no", "ClearAllForwardings=yes"] {
        cmd.arg("-o").arg(option);
    }
    cmd.arg(host).arg(remote);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}

// What ssh said, as a stable code. Its text may hold addresses and is not passed on.
fn failure(code: Option<i32>, said: &str) -> String {
    let said = said.to_ascii_lowercase();
    match code {
        Some(44) => "ssh_engine",
        Some(45) => "ssh_folder",
        Some(46) => "ssh_temp",
        Some(127) => "ssh_python",
        _ if said.contains("host key") || said.contains("identification has changed") => "ssh_key",
        _ if said.contains("permission denied") || said.contains("too many authentication") => "ssh_login",
        _ => "ssh",
    }.into()
}

pub struct Said(Arc<Mutex<String>>);

impl Said {
    fn listen(child: &mut Child) -> Self {
        let text = Arc::new(Mutex::new(String::new()));
        if let Some(from) = child.stderr.take() {
            let sink = Arc::clone(&text);
            std::thread::spawn(move || {
                // Keep the pipe empty for as long as the process lives, but remember only the start.
                for line in BufReader::new(from).split(b'\n').map_while(Result::ok) {
                    if let Ok(mut all) = sink.lock() {
                        if all.len() < 4096 { all.push_str(&String::from_utf8_lossy(&line)); all.push('\n'); }
                    }
                }
            });
        }
        Self(text)
    }

    // Called once the connection is gone, so the process ends by itself in a moment.
    pub fn why(&self, child: &mut Child) -> String {
        let until = Instant::now() + Duration::from_secs(2);
        let code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.code(),
                Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
                _ => break None,
            }
        };
        // The last words may still be on their way.
        std::thread::sleep(Duration::from_millis(50));
        failure(code, &self.0.lock().map(|s| s.clone()).unwrap_or_default())
    }
}

// The file helper of one server. It lives in the memory of a python3 process there.
struct Link {
    child: Child,
    input: ChildStdin,
    output: mpsc::Receiver<String>,
    said: Said,
}

impl Drop for Link {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

const BOOT: &str = "exec python3 -I -c \"import sys,json;exec(json.loads(sys.stdin.buffer.readline()))\"";

impl Link {
    fn open(host: &str) -> Result<Self, String> {
        let mut child = ssh(host, &format!("sh -c {}", quoted(BOOT)))?
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|_| "ssh_client")?;
        let said = Said::listen(&mut child);
        let input = child.stdin.take().ok_or("pipe")?;
        let from = child.stdout.take().ok_or("pipe")?;
        let (tx, output) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(from);
            loop {
                let mut line = String::new();
                if (&mut reader).take(16_777_216).read_line(&mut line).is_err() || !line.ends_with('\n') || tx.send(line).is_err() { break; }
            }
        });
        let mut link = Self { child, input, output, said };
        if !link.put(&json!(include_str!("remote.py").replace('\r', ""))) { return Err(link.said.why(&mut link.child)); }
        Ok(link)
    }

    fn put(&mut self, value: &Value) -> bool {
        writeln!(self.input, "{value}").and_then(|()| self.input.flush()).is_ok()
    }

    // Err means the connection is of no more use.
    fn ask(&mut self, request: &Value, wait: Duration) -> Result<Result<Value, String>, String> {
        if !self.put(request) { return Err(self.said.why(&mut self.child)); }
        let line = match self.output.recv_timeout(wait) {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => return Err("ssh".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(self.said.why(&mut self.child)),
        };
        read(&line)
    }
}

type Slot = Arc<Mutex<Option<Link>>>;
static LINKS: Mutex<BTreeMap<String, Slot>> = Mutex::new(BTreeMap::new());

// Long work of the user's own command, on its own connection. Dropping the connection ends it there.
pub fn check(place: &Place, id: &str, action: &impl serde::Serialize, stopped: impl Fn() -> bool) -> Result<Option<String>, String> {
    let mut link = Link::open(&place.host)?;
    if !link.put(&json!({"op":"act","root":place.dir,"id":id,"action":action})) { return Err(link.said.why(&mut link.child)); }
    let until = Instant::now() + Duration::from_secs(630);
    loop {
        if stopped() { return Err("Stopped".into()); }
        match link.output.recv_timeout(Duration::from_millis(200)) {
            Ok(line) => return Ok(read(&line)??.as_str().map(str::to_owned)),
            Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < until => {}
            Err(mpsc::RecvTimeoutError::Timeout) => return Err("ssh".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(link.said.why(&mut link.child)),
        }
    }
}

fn read(line: &str) -> Result<Result<Value, String>, String> {
    let mut reply: Value = serde_json::from_str(line).map_err(|_| "ssh")?;
    if let Some(value) = reply.get_mut("ok") { return Ok(Ok(value.take())); }
    Ok(Err(reply["error"].as_str().unwrap_or("File error").chars().take(300).collect()))
}

// Only a request that changes nothing may be sent twice.
fn repeatable(request: &Value) -> bool {
    request["op"] != "act" || matches!(request["action"]["tool"].as_str(), Some("read" | "peek" | "list" | "search" | "files"))
}

// Git gets 90 seconds for each of its three steps there, hooks included.
fn own_link(request: &Value) -> Option<Duration> {
    match request["action"]["tool"].as_str() {
        Some("run") => Some(Duration::from_secs(120)),
        Some("commit") => Some(Duration::from_secs(290)),
        _ => None,
    }
}

fn ask(host: &str, request: &Value) -> Result<Value, String> {
    // A command may take long. It gets its own connection, so files stay available.
    if let Some(wait) = own_link(request) { return Link::open(host)?.ask(request, wait)?; }
    let slot = Arc::clone(LINKS.lock().map_err(|_| "busy")?.entry(host.into()).or_default());
    let mut link = slot.lock().unwrap_or_else(|broken| broken.into_inner());
    if link.as_mut().is_some_and(|l| !matches!(l.child.try_wait(), Ok(None))) { link.take(); }
    let reused = link.is_some();
    if !reused { *link = Some(Link::open(host)?); }
    let mut result = link.as_mut().ok_or("ssh")?.ask(request, Duration::from_secs(45));
    // A connection that was left open may have died unnoticed, after sleep for example.
    if result.is_err() && reused && repeatable(request) {
        link.take();
        *link = Some(Link::open(host)?);
        result = link.as_mut().ok_or("ssh")?.ask(request, Duration::from_secs(45));
    }
    if result.is_err() { link.take(); }
    result?
}

pub fn identity(place: &Place) -> Result<String, String> {
    ask(&place.host, &json!({"op":"identity","root":place.dir}))?.as_str().map(str::to_owned).ok_or("ssh".into())
}

// `id` is what the folder was when the user gave access. The server compares it every time.
pub fn act(place: &Place, id: &str, action: &impl serde::Serialize) -> Result<Option<String>, String> {
    let request = json!({"op":"act","root":place.dir,"id":id,"action":action});
    Ok(ask(&place.host, &request)?.as_str().map(str::to_owned))
}

pub fn guidance(place: &Place, id: &str) -> Result<Value, String> {
    ask(&place.host, &json!({"op":"guidance","root":place.dir,"id":id}))
}

pub fn inside(place: &Place, path: &str) -> bool {
    ask(&place.host, &json!({"op":"inside","root":place.dir,"path":path})).is_ok_and(|v| v == true)
}

// The engine of the server, and the lines it must be given first.
pub fn engine(place: &Place, id: &str, temp: &str, config: &Value, permission: &Value) -> Result<(Command, String), String> {
    let cmd = ssh(&place.host, &format!("sh -c {}", quoted(include_str!("remote.sh"))))?;
    Ok((cmd, first(place, id, temp, config, permission)))
}

fn first(place: &Place, id: &str, temp: &str, config: &Value, permission: &Value) -> String {
    let hook = include_str!("context.mjs").replace('\r', "");
    [temp, &place.dir, id, &config.to_string(), &permission.to_string(), crate::opencode::HOOK_PACKAGE,
        hook.trim_end_matches('\n'), temp].join("\n") + "\n"
}

// A task that goes on without this computer, see away.py. The user allowed edits and commands for it.
#[derive(serde::Deserialize)]
pub struct Away { models: Vec<String>, held: BTreeMap<String, f64>, prompt: String, images: Vec<Picture>, build: bool, hours: u8 }

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Picture { media_type: String, data: String }

impl Away {
    // The server has no accounts of this computer, only the free models.
    fn valid(&self) -> bool {
        (1..=12).contains(&self.hours) && !self.prompt.trim().is_empty() && self.prompt.len() <= 2_000_000
            && (1..=20).contains(&self.models.len()) && self.models.iter().all(|m| m.starts_with("opencode/"))
            && self.images.len() <= 4 && self.images.iter().all(|i| i.media_type.starts_with("image/"))
    }
}

fn away_request(place: &Place, id: &str, run: &str, there: &str, found: &Value, task: &Away) -> Value {
    let (config, permission) = crate::opencode::remote_setup(task.build, found, there);
    let images: Vec<_> = task.images.iter().map(|i| json!({"mimeType":i.media_type,"data":i.data})).collect();
    json!({"op":"away_start","root":place.dir,"id":id,"run":run,"runner":include_str!("away.py").replace('\r', ""),"job":{
        "models":task.models,"held":task.held,"prompt":task.prompt,"images":images,"build":task.build,"hours":task.hours,
        "script":include_str!("remote.sh").replace('\r', ""),"first":first(place, id, there, &config, &permission)}})
}

#[tauri::command]
pub async fn away_start(folders: tauri::State<'_, Folders>, root: String, run: String, task: Away) -> Result<(), String> {
    let place = place(Path::new(&root)).ok_or("ssh_path")?;
    let id = folders.granted(Path::new(&root))?;
    if !task.valid() { return Err("Invalid task".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let found = guidance(&place, &id)?;
        let name: String = run.chars().filter(char::is_ascii_alphanumeric).collect();
        ask(&place.host, &away_request(&place, &id, &run, &format!("/tmp/neovan-{name}"), &found, &task)).map(|_| ())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn away_read(folders: tauri::State<'_, Folders>, root: String, run: String, from: u64) -> Result<Value, String> {
    let place = place(Path::new(&root)).ok_or("ssh_path")?;
    let request = json!({"op":"away_read","root":place.dir,"id":folders.granted(Path::new(&root))?,"run":run,"from":from});
    tauri::async_runtime::spawn_blocking(move || ask(&place.host, &request)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn away_stop(folders: tauri::State<'_, Folders>, root: String, run: String) -> Result<(), String> {
    let place = place(Path::new(&root)).ok_or("ssh_path")?;
    let request = json!({"op":"away_stop","root":place.dir,"id":folders.granted(Path::new(&root))?,"run":run});
    tauri::async_runtime::spawn_blocking(move || ask(&place.host, &request).map(|_| ())).await.map_err(|e| e.to_string())?
}

pub fn listen(child: &mut Child) -> Said { Said::listen(child) }

#[tauri::command]
pub fn remote_hosts() -> Vec<String> { hosts() }

// Names of folders only, for choosing one. This gives no access to anything in them.
#[tauri::command]
pub async fn remote_folders(host: String, path: String) -> Result<Vec<String>, String> {
    if path != "/" && !valid_dir(&path) { return Err("ssh_path".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let names = ask(&host, &json!({"op":"folders","path":path}))?;
        serde_json::from_value(names).map_err(|_| "ssh".into())
    }).await.map_err(|e| e.to_string())?
}

// Disk, memory and failed services. Only a look: it opens no files and changes nothing.
#[tauri::command]
pub async fn remote_health(host: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || ask(&host, &json!({"op":"health"}))).await.map_err(|e| e.to_string())?
}

fn question(lang: &str, place: &Place) -> (String, String) {
    let Place { host, dir } = place;
    match lang {
        "ru" => ("Доступ к папке на сервере".into(), format!("Разрешить NeoVan читать и изменять папку на сервере {host}?\n\n{dir}")),
        "uk" => ("Доступ до папки на сервері".into(), format!("Дозволити NeoVan читати й змінювати папку на сервері {host}?\n\n{dir}")),
        "ro" => ("Acces la un dosar de pe server".into(), format!("Permiți ca NeoVan să citească și să modifice dosarul de pe serverul {host}?\n\n{dir}")),
        _ => ("Access to a server folder".into(), format!("Allow NeoVan to read and change this folder on the server {host}?\n\n{dir}")),
    }
}

// As with local folders, a path from the WebView grants nothing: a system window asks the user.
#[tauri::command]
pub async fn pick_remote(app: tauri::AppHandle, host: String, path: String, lang: String) -> Result<Option<String>, String> {
    use tauri::Manager;
    let root = format!("ssh://{host}{path}");
    let place = place(Path::new(&root)).ok_or("ssh_path")?;
    tauri::async_runtime::spawn_blocking(move || {
        let id = identity(&place)?;
        let (title, text) = question(&lang, &place);
        let answer = rfd::MessageDialog::new().set_level(rfd::MessageLevel::Info).set_title(title).set_description(text)
            .set_buttons(rfd::MessageButtons::YesNo).show();
        if answer != rfd::MessageDialogResult::Yes { return Ok(None); }
        app.state::<Folders>().grant(&app, Path::new(&root), id)?;
        Ok(Some(root))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    // NEOVAN_SERVER_TEST=ssh://host/empty-folder, see live_server_project.
    #[test]
    #[ignore]
    fn live_server_check() {
        let place = place(std::path::Path::new(&std::env::var("NEOVAN_SERVER_TEST").unwrap())).unwrap();
        let id = identity(&place).unwrap();
        let ask = |command: &str| json!({"tool":"check","command":command,"id":"x"});
        let said = check(&place, &id, &ask("seq 9000; exit 2"), || false).unwrap().unwrap();
        assert!(said.starts_with("exit code: 2\n") && said.ends_with("9000\n"), "{said}");
        assert_eq!(check(&place, "1:1", &ask("true"), || false).unwrap_err(), "Project directory changed");
        let started = Instant::now();
        let stopped = check(&place, &id, &ask("sleep 8; touch late"), || started.elapsed() > Duration::from_secs(4));
        assert_eq!(stopped.unwrap_err(), "Stopped");
        std::thread::sleep(Duration::from_secs(9));
        let late = act(&place, &id, &json!({"tool":"read","path":"late"})).unwrap();
        assert!(late.is_none(), "the command must end with the connection");
    }

    #[test]
    fn a_server_folder_is_a_host_and_a_plain_absolute_path() {
        let ok = place(Path::new("ssh://web-1/srv/projects/мой сайт")).unwrap();
        assert_eq!((ok.host.as_str(), ok.dir.as_str()), ("web-1", "/srv/projects/мой сайт"));
        for bad in ["C:/projects/a", "ssh://web", "ssh://web/", "ssh:///srv", "ssh://-oProxyCommand=x/srv", "ssh://a b/srv",
            "ssh://root@web/srv", "ssh://web/srv/../etc", "ssh://web//srv", "ssh://web/srv/", "ssh://web/srv\nx"] {
            assert_eq!(place(Path::new(bad)), None, "{bad}");
        }
    }

    #[test]
    fn servers_come_from_the_ssh_settings_without_patterns() {
        let text = "Host web db # note\n  HostName 192.0.2.1\nhost=mail\nHost * !old web-?\nHOST \"quoted\" web\nHostKeyAlias no\nMatch host x\n";
        assert_eq!(read_hosts(text), ["web", "db", "mail", "quoted"]);
    }

    #[test]
    fn scripts_reach_the_server_as_one_word() {
        assert_eq!(quoted("echo 'a b'\r\n"), "'echo '\\''a b'\\''\n'");
    }

    #[test]
    fn ssh_failures_become_codes_without_addresses() {
        assert_eq!(failure(Some(255), "root@192.0.2.1: Permission denied (publickey)."), "ssh_login");
        assert_eq!(failure(Some(255), "Host key verification failed."), "ssh_key");
        assert_eq!(failure(Some(255), "ssh: connect to host 192.0.2.1 port 22: Connection timed out"), "ssh");
        assert_eq!(failure(Some(44), ""), "ssh_engine");
        assert_eq!(failure(Some(45), ""), "ssh_folder");
        assert_eq!(failure(Some(127), "sh: python3: not found"), "ssh_python");
    }

    // NEOVAN_SERVER_TEST=ssh://host/empty-folder. NEOVAN_AWAY_MODEL may name another free model.
    #[test]
    #[ignore]
    fn live_task_without_this_computer() {
        let place = place(Path::new(&std::env::var("NEOVAN_SERVER_TEST").unwrap())).unwrap();
        let id = identity(&place).unwrap();
        let run = "00000000-0000-4000-8000-".to_owned() + &format!("{:012x}", std::process::id());
        let model = std::env::var("NEOVAN_AWAY_MODEL").unwrap_or("opencode/muse-ember-1.1-free".into());
        let task: Away = serde_json::from_value(json!({"models":[model],"held":{},"images":[],"build":true,"hours":1,
            "prompt":"Create the file away.txt with the word ready, then run the command: cat away.txt"})).unwrap();
        let found = guidance(&place, &id).unwrap();
        let there = format!("/tmp/neovan-{}", run.replace('-', ""));
        ask(&place.host, &away_request(&place, &id, &run, &there, &found, &task)).unwrap();
        // The connection ends, the task does not.
        LINKS.lock().unwrap().clear();
        let until = Instant::now() + Duration::from_secs(240);
        loop {
            std::thread::sleep(Duration::from_secs(3));
            let read = ask(&place.host, &json!({"op":"away_read","root":place.dir,"id":id,"run":run,"from":0})).unwrap();
            if read["alive"] == false { println!("{}", read["lines"].as_str().unwrap()); break; }
            assert!(Instant::now() < until, "{read}");
        }
        assert_eq!(act(&place, &id, &json!({"tool":"read","path":"away.txt"})).unwrap().unwrap().trim(), "ready");
    }

    #[test]
    fn a_task_without_this_computer_takes_free_models_and_a_time_limit() {
        let task = |model: &str, hours: u8| serde_json::from_value::<Away>(json!({"models":[model],"held":{model:1.5},"prompt":"x",
            "images":[{"mediaType":"image/png","data":"AA"}],"build":true,"hours":hours})).unwrap();
        assert!(task("opencode/a-free", 3).valid());
        assert!(!task("openai/gpt", 3).valid() && !task("opencode/a-free", 0).valid() && !task("opencode/a-free", 13).valid());
        let place = place(Path::new("ssh://web/srv/app")).unwrap();
        let request = away_request(&place, "1:2", "run", "/tmp/neovan-a", &json!([[], []]), &task("opencode/a-free", 3));
        assert_eq!(request["job"]["images"][0], json!({"mimeType":"image/png","data":"AA"}));
        let first = request["job"]["first"].as_str().unwrap();
        assert!(first.starts_with("/tmp/neovan-a\n/srv/app\n1:2\n{") && first.ends_with("\n/tmp/neovan-a\n"));
        assert!(repeatable(&request), "the server starts a task once");
    }

    #[test]
    fn a_commit_may_take_longer_than_git_on_the_server() {
        // remote.py gives each step of git 90 seconds.
        assert!(include_str!("remote.py").contains("time.monotonic() + 90"));
        assert!(own_link(&json!({"op":"act","action":{"tool":"commit"}})).is_some_and(|wait| wait > Duration::from_secs(3 * 90)));
        assert!(own_link(&json!({"op":"act","action":{"tool":"read"}})).is_none());
    }
    #[test]
    fn only_requests_that_change_nothing_are_repeated() {
        let act = |tool: &str| json!({"op":"act","action":{"tool":tool}});
        assert!(repeatable(&json!({"op":"identity"})) && repeatable(&act("read")));
        for tool in ["write", "remove", "run", "check"] { assert!(!repeatable(&act(tool)), "{tool}"); }
    }
}
