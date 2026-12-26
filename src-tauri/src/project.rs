use crate::{job::Job, remote};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Seek, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

type Records = HashMap<PathBuf, String>;

#[derive(Default)]
pub struct Folders {
    active: Mutex<Records>,
    storage: Mutex<()>,
}

fn identity(root: &Path) -> Result<String, String> {
    if let Some(place) = remote::place(root) { return remote::identity(&place); }
    if !root.is_absolute() || root.parent().is_none() || !root.is_dir()
        || dunce::canonicalize(root).ok().as_deref() != Some(root)
        || linked(&fs::symlink_metadata(root).map_err(|e| e.to_string())?)
    {
        return Err("Project directory changed".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
        };
        let file = fs::OpenOptions::new().read(true).access_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(root).map_err(|e| e.to_string())?;
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        // The file handle is live and Windows fills the complete structure on success.
        let info = unsafe {
            if GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) == 0 {
                return Err(io::Error::last_os_error().to_string());
            }
            info.assume_init()
        };
        Ok(format!("{}:{}:{}:{}:{}", info.dwVolumeSerialNumber, info.nFileIndexHigh,
            info.nFileIndexLow, info.ftCreationTime.dwHighDateTime, info.ftCreationTime.dwLowDateTime))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::metadata(root).map_err(|e| e.to_string())?;
        Ok(format!("{}:{}", meta.dev(), meta.ino()))
    }
}

fn database(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("folders.json"))
}

fn load(file: &Path) -> Result<Records, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Records::new()),
        Err(e) => Err(e.to_string()),
    }
}

impl Folders {
    // Only the native picker can add a directory. A WebView path alone grants nothing.
    fn update(&self, file: &Path, root: &Path, id: Option<String>) -> Result<(), String> {
        let _lock = self.storage.lock().map_err(|_| "busy")?;
        let mut entries = load(file)?;
        if let Some(value) = &id {
            entries.insert(root.to_owned(), value.clone());
        } else {
            self.active.lock().map_err(|_| "busy")?.remove(root);
            if entries.remove(root).is_none() { return Ok(()); }
        }
        let dir = file.parent().ok_or("Invalid storage path")?;
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut temp, &entries).map_err(|e| e.to_string())?;
        temp.persist(file).map_err(|e| e.to_string())?;
        if let Some(value) = id {
            self.active.lock().map_err(|_| "busy")?.insert(root.to_owned(), value);
        }
        Ok(())
    }

    fn restore(&self, file: &Path, root: &Path) -> Result<bool, String> {
        let read = || -> Result<Option<String>, String> { Ok(load(file)?.remove(root)) };
        let saved = {
            let _lock = self.storage.lock().map_err(|_| "busy")?;
            let Some(saved) = read()? else { return Ok(false) };
            saved
        };
        // Asking a server takes time and must not hold up other folders.
        match identity(root) {
            Ok(now) if now == saved => {}
            // An unreachable server is not a lost folder.
            Err(error) if remote::place(root).is_some() && error != remote::CHANGED => return Err(error),
            _ => return Ok(false),
        }
        let _lock = self.storage.lock().map_err(|_| "busy")?;
        if read()?.as_ref() != Some(&saved) { return Ok(false); }
        self.active.lock().map_err(|_| "busy")?.insert(root.to_owned(), saved);
        Ok(true)
    }

    // Returns what the folder was when access was given. For a server folder the server itself
    // compares it with every request, so this does not wait for the network.
    pub fn granted(&self, path: &Path) -> Result<String, String> {
        let saved = self.active.lock().map_err(|_| "busy")?.get(path).cloned()
            .ok_or("Reopen this folder to grant access")?;
        if remote::place(path).is_none() && identity(path)? != saved { return Err(remote::CHANGED.into()); }
        Ok(saved)
    }

    pub fn grant(&self, app: &tauri::AppHandle, root: &Path, id: String) -> Result<(), String> {
        self.update(&database(app)?, root, Some(id))
    }
}

#[tauri::command]
pub async fn restore_project(app: tauri::AppHandle, root: String) -> Result<bool, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Folders>().restore(&database(&app)?, Path::new(&root))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn forget_project(app: tauri::AppHandle, root: String) -> Result<(), String> {
    use tauri::Manager;
    app.state::<Folders>().update(&database(&app)?, Path::new(&root), None)
}

#[tauri::command]
pub async fn pick_project(app: tauri::AppHandle, folders: tauri::State<'_, Folders>) -> Result<Option<String>, String> {
    let picked = tauri::async_runtime::spawn_blocking(|| rfd::FileDialog::new().pick_folder())
        .await.map_err(|e| e.to_string())?;
    let Some(path) = picked else { return Ok(None) };
    let root = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    if !root.is_dir() || root.parent().is_none() {
        return Err("Select a project directory, not an entire drive".into());
    }
    let name = root.to_str().ok_or("Unsupported folder name")?.to_owned();
    folders.update(&database(&app)?, &root, Some(identity(&root)?))?;
    Ok(Some(name))
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "tool", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    List { path: String },
    Read { path: String },
    // The start or the end of notes and rules that may be too long to be read whole.
    Peek { path: String, end: bool },
    Search { path: String, query: String },
    // Paths for the file picker of the message box.
    Files {},
    Write { path: String, before: Option<String>, content: String },
    // Undo of a file the agent created. Only the exact expected content is removed.
    Remove { path: String, before: String },
    Run { command: String },
    // The check of the project the user chose. `id` lets `stop_check` end it.
    Check { command: String, id: String },
    // Git, for the panel of changes only. The agent uses its own commands.
    Changes {},
    Original { path: String },
    Commit { message: String, paths: Vec<String> },
}

#[tauri::command]
pub async fn project_action(
    folders: tauri::State<'_, Folders>, root: String, action: Action,
) -> Result<Option<String>, String> {
    let root = PathBuf::from(root);
    let id = folders.granted(&root)?;
    tauri::async_runtime::spawn_blocking(move || match remote::place(&root) {
        Some(place) => match &action {
            Action::Check { id: check, .. } => remote::check(&place, &id, &action, || halted(check)),
            _ => remote::act(&place, &id, &action),
        },
        None => perform(&root, action).map_err(|e| e.to_string()),
    }).await.map_err(|e| e.to_string())?
}

// Checks to end. A check looks here while it runs.
static HALTED: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn halted(id: &str) -> bool {
    HALTED.lock().is_ok_and(|all| all.iter().any(|one| one == id))
}

#[tauri::command]
pub fn stop_check(id: String) {
    if let Ok(mut all) = HALTED.lock() {
        // Each id is used once, so old ones may go.
        if all.len() >= 50 { all.remove(0); }
        all.push(id);
    }
}

const LIMIT: usize = 128 * 1024;

pub(crate) fn allowed(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let stem = n.split('.').next().unwrap_or("").trim_end();
    !n.is_empty() && !n.ends_with(['.', ' ']) && !n.contains([':', '\\', '/'])
        && !n.chars().any(char::is_control)
        && !matches!(stem, "aux" | "con" | "nul" | "prn" | "conin$" | "conout$")
        && !(stem.len() == 4 && (stem.starts_with("lpt") || stem.starts_with("com")))
        && !matches!(n.as_str(), ".git" | ".ssh" | ".aws" | ".npmrc" | ".netrc" | "id_rsa" | "id_dsa" | "id_ecdsa" | "id_ed25519"
            | ".git-credentials" | ".pgpass")
        && !n.starts_with(".env") && ![".pem", ".key", ".ppk", ".pfx", ".p12", ".kdbx"].iter().any(|end| n.ends_with(end))
}

pub(crate) fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return meta.file_attributes() & 0x400 != 0;
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn resolve(root: &Path, rel: &str, create: bool) -> io::Result<PathBuf> {
    let mut path = root.to_owned();
    let mut parts = Path::new(rel).components().peekable();
    while let Some(part) = parts.next() {
        if part == Component::CurDir { continue; }
        let Component::Normal(name) = part else { return Err(io::Error::other("Invalid relative path")) };
        if !allowed(name.to_str().unwrap_or("")) { return Err(io::Error::other("Restricted name")); }
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(meta) if linked(&meta) => return Err(io::Error::other("Links are not supported")),
            Ok(_) => {
                let real = dunce::canonicalize(&path)?;
                if !real.starts_with(root) || real.file_name().is_none_or(|n| !allowed(&n.to_string_lossy())) {
                    return Err(io::Error::other("Path outside project or restricted"));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if parts.peek().is_some() {
                    if !create { return Err(e); }
                    fs::create_dir(&path)?;
                }
            }
            Err(e) => return Err(e),
        }
    }
    Ok(path)
}

fn read_text(path: &Path) -> io::Result<Option<String>> {
    if !path.try_exists()? { return Ok(None); }
    if !path.is_file() { return Err(io::Error::other("Expected a file")); }
    let mut text = String::new();
    fs::File::open(path)?.take(LIMIT as u64 + 1).read_to_string(&mut text)?;
    if text.len() > LIMIT || text.contains('\0') { return Err(io::Error::other("Expected UTF-8 text up to 128 KiB")); }
    Ok(Some(text))
}

// Whole letters only: a cut one at the edge is dropped.
fn peek(path: &Path, end: bool) -> io::Result<Option<String>> {
    if !path.try_exists()? { return Ok(None); }
    if !path.is_file() { return Err(io::Error::other("Expected a file")); }
    let mut file = fs::File::open(path)?;
    let from = if end { file.metadata()?.len().saturating_sub(LIMIT as u64) } else { 0 };
    file.seek(io::SeekFrom::Start(from))?;
    let mut data = Vec::new();
    file.take(LIMIT as u64).read_to_end(&mut data)?;
    let skip = if from > 0 { data.iter().take_while(|b| **b & 0xc0 == 0x80).count().min(3) } else { 0 };
    let text = match std::str::from_utf8(&data[skip..]) {
        Ok(text) => text,
        Err(e) if e.error_len().is_none() => std::str::from_utf8(&data[skip..skip + e.valid_up_to()]).unwrap_or(""),
        Err(_) => "\0",
    };
    if text.contains('\0') { return Err(io::Error::other("Expected UTF-8 text")); }
    Ok(Some(text.to_owned()))
}

// Visits files in name order until the visitor returns false. Links, restricted names,
// dependencies and build output are skipped. Returns true if it stopped early.
fn walk(start: PathBuf, mut visit: impl FnMut(&Path, &fs::Metadata) -> bool) -> bool {
    let started = Instant::now();
    let mut pending = vec![start];
    while let Some(path) = pending.pop() {
        if started.elapsed() > Duration::from_secs(10) { return true; }
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if linked(&meta) { continue; }
        if meta.is_dir() {
            let Ok(entries) = fs::read_dir(&path) else { continue };
            let mut inner: Vec<_> = entries.flatten().filter(|e| {
                let name = e.file_name();
                let name = name.to_string_lossy();
                allowed(&name) && !matches!(name.as_ref(), "node_modules" | "target" | "dist" | ".venv" | "venv" | "__pycache__")
            }).map(|e| e.path()).collect();
            // The stack takes the last one first, so results come in name order.
            inner.sort_by(|a, b| b.cmp(a));
            pending.extend(inner);
        } else if !visit(&path, &meta) { return true; }
    }
    false
}

fn shown(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

fn files(root: &Path) -> String {
    let mut found = Vec::new();
    walk(root.to_owned(), |path, _| { found.push(shown(root, path)); found.len() < 20_000 });
    found.join("\n")
}

// Plain text search that ignores case. Output lines are "path<TAB>line<TAB>text".
fn search(root: &Path, start: PathBuf, query: &str) -> io::Result<String> {
    const MATCHES: usize = 200;
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.len() > 500 { return Err(io::Error::other("Invalid search text")); }
    let mut found = Vec::new();
    let cut = walk(start, |path, meta| {
        if meta.len() > 1_048_576 { return true; }
        let Some(text) = fs::read(path).ok().and_then(|b| String::from_utf8(b).ok()) else { return true };
        if text.contains('\0') { return true; }
        let name = shown(root, path);
        for (i, line) in text.lines().enumerate() {
            if !line.to_lowercase().contains(&query) { continue; }
            if found.len() == MATCHES { return false; }
            found.push(format!("{name}\t{}\t{}", i + 1, line.trim().chars().take(300).collect::<String>()));
        }
        true
    });
    if found.is_empty() { found.push("No matches".into()); }
    if cut { found.push("[truncated]".into()); }
    Ok(found.join("\n"))
}

fn perform(root: &Path, action: Action) -> io::Result<Option<String>> {
    if dunce::canonicalize(root)? != root || linked(&fs::symlink_metadata(root)?) {
        return Err(io::Error::other("Project directory changed"));
    }
    let result = match action {
        Action::List { path } => {
            let mut names = Vec::new();
            for entry in fs::read_dir(resolve(root, &path, false)?)? {
                let item = entry?;
                let name = item.file_name().to_string_lossy().into_owned();
                if !allowed(&name) || matches!(name.as_str(), "node_modules" | "target") { continue; }
                let meta = fs::symlink_metadata(item.path())?;
                if linked(&meta) { continue; }
                names.push(if meta.is_dir() { format!("{name}/") } else { name });
                if names.len() >= 500 { break; }
            }
            names.sort();
            names.join("\n")
        }
        Action::Read { path } => {
            let file = match resolve(root, &path, false) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
                result => result?,
            };
            return read_text(&file);
        }
        Action::Peek { path, end } => {
            return match resolve(root, &path, false) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
                result => peek(&result?, end),
            };
        }
        Action::Write { path, before, content } => {
            if content.len() > LIMIT || content.contains('\0') { return Err(io::Error::other("Invalid file content")); }
            let file = resolve(root, &path, before.is_none())?;
            let mut tmp = tempfile::NamedTempFile::new_in(file.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
            tmp.write_all(content.as_bytes())?;
            tmp.as_file().sync_all()?;
            if read_text(&file)? != before { return Err(io::Error::other("File changed since preview")); }
            if before.is_some() {
                let permissions = file.metadata()?.permissions();
                if permissions.readonly() { return Err(io::Error::other("Read only")); }
                tmp.as_file().set_permissions(permissions)?;
                tmp.persist(&file)?;
            } else {
                tmp.persist_noclobber(&file)?;
            }
            "Saved".to_owned()
        }
        Action::Remove { path, before } => {
            let file = resolve(root, &path, false)?;
            if read_text(&file)?.as_ref() != Some(&before) { return Err(io::Error::other("File changed since preview")); }
            if file.metadata()?.permissions().readonly() { return Err(io::Error::other("Read only")); }
            fs::remove_file(&file)?;
            "Removed".to_owned()
        }
        Action::Search { path, query } => search(root, resolve(root, &path, false)?, &query)?,
        Action::Files {} => files(root),
        Action::Run { command } => run(root, &command)?,
        Action::Check { command, id } => check(root, &command, || halted(&id))?,
        Action::Changes {} => return crate::git::changes(root),
        Action::Original { path } => return crate::git::original(root, &path),
        Action::Commit { message, paths } => crate::git::commit(root, &message, &paths)?,
    };
    Ok(Some(result))
}

// Waits for a program that writes into `log`, and ends it with its children when it takes too much.
pub(crate) fn finish(child: std::process::Child, log: &fs::File, time: Duration, size: u64) -> io::Result<std::process::ExitStatus> {
    finish_unless(child, log, time, size, || false)
}

fn finish_unless(mut child: std::process::Child, log: &fs::File, time: Duration, size: u64, stopped: impl Fn() -> bool) -> io::Result<std::process::ExitStatus> {
    let started = Instant::now();
    // Leaving NeoVan ends the program too. One that ended by itself may leave others running.
    let job = Job::of(&child);
    loop {
        if let Some(status) = child.try_wait()? {
            if let Some(job) = job { job.release(); }
            return Ok(status);
        }
        let stop = stopped();
        if stop || started.elapsed() > time || log.metadata()?.len() > size {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                if let Some(system) = std::env::var_os("SystemRoot") {
                    let _ = Command::new(PathBuf::from(system).join(r"System32\taskkill.exe"))
                        .creation_flags(0x08000000).args(["/PID", &child.id().to_string(), "/T", "/F"]).output();
                }
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::other(if stop { "Stopped" } else { "Command exceeded time or output limit" }));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

// A user-approved shell has the user's OS privileges. cwd is not a sandbox.
fn start(root: &Path, command: &str) -> io::Result<(std::process::Child, fs::File)> {
    if command.len() > 8192 || command.trim().is_empty() || command.contains('\0') {
        return Err(io::Error::other("Invalid command"));
    }
    let log = tempfile::tempfile()?;
    #[cfg(windows)]
    let mut shell = {
        use std::os::windows::process::CommandExt;
        let system = PathBuf::from(std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?);
        let mut cmd = Command::new(system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
        cmd.creation_flags(0x08000000).args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $PSDefaultParameterValues['Get-Content:Encoding']='UTF8'; $ErrorActionPreference='Stop';\n{command}\nif (!$?) {{ exit 1 }}"));
        cmd
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg(command);
        cmd
    };
    let child = shell.current_dir(root).stdin(Stdio::null())
        .stdout(log.try_clone()?).stderr(log.try_clone()?).spawn()?;
    Ok((child, log))
}

// The end of the output counts here: that is where tests say what failed.
fn check(root: &Path, command: &str, stopped: impl Fn() -> bool) -> io::Result<String> {
    let (child, mut log) = start(root, command)?;
    let status = finish_unless(child, &log, Duration::from_secs(600), 67_108_864, stopped)?;
    let size = log.metadata()?.len();
    log.seek(io::SeekFrom::Start(size.saturating_sub(12_000)))?;
    let mut data = Vec::new();
    log.take(12_000).read_to_end(&mut data)?;
    Ok(format!("{status}\n{}", String::from_utf8_lossy(&data)))
}

fn run(root: &Path, command: &str) -> io::Result<String> {
    let (child, mut log) = start(root, command)?;
    let status = finish(child, &log, Duration::from_secs(90), 4_194_304)?;
    log.rewind()?;
    let mut data = Vec::new();
    log.take(32769).read_to_end(&mut data)?;
    let suffix = if data.len() > 32768 { "\n[truncated]" } else { "" };
    Ok(format!("{status}\n{}{suffix}", String::from_utf8_lossy(&data)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_notes_are_read_from_either_end() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("STATE.md");
        assert_eq!(peek(&file, false).unwrap(), None);
        // Letters of two bytes, moved by one, so the cut falls into the middle of one at both edges.
        fs::write(&file, format!("a{}b", "ж".repeat(LIMIT))).unwrap();
        let (start, end) = (peek(&file, false).unwrap().unwrap(), peek(&file, true).unwrap().unwrap());
        assert!(start.starts_with("aжж") && end.ends_with("жжb"));
        assert!(start.len() + 1 == LIMIT && end.len() + 1 == LIMIT);
        assert!(read_text(&file).is_err());
        fs::write(&file, [b'a', 0xff, b'b']).unwrap();
        assert!(peek(&file, false).is_err());
    }
    #[test]
    fn folder_access_survives_restart_and_can_be_revoked() {
        let temp = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(temp.path()).unwrap();
        let file = base.join("settings/folders.json");
        let root = base.join("project");
        let other = base.join("other");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&other).unwrap();
        let first = Folders::default();
        assert!(!first.restore(&file, &root).unwrap());
        first.update(&file, &root, Some(identity(&root).unwrap())).unwrap();
        first.update(&file, &other, Some(identity(&other).unwrap())).unwrap();
        let next = Folders::default();
        assert!(next.granted(&root).is_err());
        assert!(next.restore(&file, &root).unwrap());
        next.granted(&root).unwrap();
        next.update(&file, &root, None).unwrap();
        assert!(next.granted(&root).is_err());
        assert!(!Folders::default().restore(&file, &root).unwrap());
        assert!(next.restore(&file, &other).unwrap());
    }

    #[test]
    fn replacement_and_invalid_store_do_not_inherit_access() {
        let temp = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(temp.path()).unwrap();
        let root = base.join("project");
        let file = base.join("folders.json");
        fs::create_dir(&root).unwrap();
        let folders = Folders::default();
        folders.update(&file, &root, Some(identity(&root).unwrap())).unwrap();
        fs::rename(&root, base.join("old")).unwrap();
        assert!(!Folders::default().restore(&file, &root).unwrap());
        fs::create_dir(&root).unwrap();
        assert!(folders.granted(&root).is_err());
        assert!(!Folders::default().restore(&file, &root).unwrap());
        fs::write(&file, "invalid").unwrap();
        assert!(Folders::default().restore(&file, &root).is_err());
    }

    #[test]
    fn a_server_folder_needs_a_grant_and_is_never_taken_for_a_local_one() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("folders.json");
        let root = Path::new("ssh://no-such-server-in-settings/srv/a");
        let folders = Folders::default();
        assert!(folders.granted(root).is_err());
        folders.update(&file, root, Some("1:2".into())).unwrap();
        assert_eq!(folders.granted(root).unwrap(), "1:2");
        assert_eq!(Folders::default().restore(&file, root).unwrap_err(), "ssh_host", "unreachable is not lost");
        assert!(perform(root, Action::List { path: ".".into() }).is_err());
        let sent = serde_json::to_value(Action::Write { path: "a".into(), before: None, content: "b".into() }).unwrap();
        assert_eq!(sent, serde_json::json!({"tool":"write","path":"a","before":null,"content":"b"}));
        assert_eq!(serde_json::to_value(Action::Files {}).unwrap(), serde_json::json!({"tool":"files"}));
    }

    #[test]
    fn a_check_keeps_the_end_of_its_output_and_can_be_stopped() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(windows)]
        let (long, slow) = ("1..9000; exit 2", "Start-Sleep 60");
        #[cfg(not(windows))]
        let (long, slow) = ("seq 9000; exit 2", "sleep 60");
        let said = check(dir.path(), long, || false).unwrap();
        assert!(said.lines().next().unwrap().ends_with(": 2") && said.trim_end().ends_with("9000") && said.len() < 12_100, "{said}");
        let started = Instant::now();
        stop_check("one".into());
        assert_eq!(check(dir.path(), slow, || halted("one")).unwrap_err().to_string(), "Stopped");
        assert!(started.elapsed() < Duration::from_secs(20) && !halted("two"));
    }

    #[test]
    fn project_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let path = "src/test.txt".to_string();
        let write = |before, content: &str| perform(&root, Action::Write {
            path: path.clone(), before, content: content.into(),
        });
        write(None, "hello").unwrap();
        assert!(write(None, "overwrite").is_err());
        assert!(write(Some("old".into()), "overwrite").is_err());
        write(Some("hello".into()), "Привет").unwrap();
        assert_eq!(perform(&root, Action::Read { path }).unwrap().unwrap(), "Привет");
        assert_eq!(perform(&root, Action::List { path: ".".into() }).unwrap().unwrap(), "src/");
        for bad in ["../escape", "/outside", "C:/windows", ".git/config", ".env", "nul.txt", "a:b"] {
            assert!(resolve(&root, bad, false).is_err(), "{bad}");
        }
        let remove = |before: &str| perform(&root, Action::Remove { path: "src/test.txt".into(), before: before.into() });
        assert!(remove("hello").is_err(), "a changed file must not be removed");
        assert!(root.join("src/test.txt").exists());
        let find = |query: &str| perform(&root, Action::Search { path: ".".into(), query: query.into() }).unwrap().unwrap();
        fs::write(root.join(".env"), "привет=secret").unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/a.js"), "привет").unwrap();
        assert_eq!(find("ПРИВ"), "src/test.txt\t1\tПривет");
        assert_eq!(find("absent"), "No matches");
        assert_eq!(perform(&root, Action::Files {}).unwrap().unwrap(), "src/test.txt");
        assert!(perform(&root, Action::Search { path: "..".into(), query: "a".into() }).is_err());
        assert!(perform(&root, Action::Search { path: ".".into(), query: " ".into() }).is_err());
        let output = run(&root, if cfg!(windows) { "Get-Content src/test.txt" } else { "cat src/test.txt" }).unwrap();
        assert!(output.contains("Привет"), "{output}");
        remove("Привет").unwrap();
        assert!(!root.join("src/test.txt").exists());
    }
}
