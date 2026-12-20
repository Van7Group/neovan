use serde::Deserialize;
use std::{
    collections::HashSet,
    fs,
    io::{self, Read, Seek, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Folders(Mutex<HashSet<PathBuf>>);

impl Folders {
    pub fn granted(&self, path: &Path) -> Result<(), String> {
        if !self.0.lock().map_err(|_| "busy")?.contains(path)
            || dunce::canonicalize(path).ok().as_deref() != Some(path)
            || !path.is_dir()
        {
            return Err("Reopen this folder to grant access".into());
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn pick_project(folders: tauri::State<'_, Folders>) -> Result<Option<String>, String> {
    let picked = tauri::async_runtime::spawn_blocking(|| rfd::FileDialog::new().pick_folder())
        .await.map_err(|e| e.to_string())?;
    let Some(path) = picked else { return Ok(None) };
    let root = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    if !root.is_dir() || root.parent().is_none() {
        return Err("Select a project directory, not an entire drive".into());
    }
    let name = root.to_str().ok_or("Unsupported folder name")?.to_owned();
    folders.0.lock().map_err(|_| "Folder lock failed")?.insert(root);
    Ok(Some(name))
}

#[derive(Deserialize)]
#[serde(tag = "tool", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    List { path: String },
    Read { path: String },
    Write { path: String, before: Option<String>, content: String },
    Run { command: String },
}

#[tauri::command]
pub async fn project_action(
    folders: tauri::State<'_, Folders>, root: String, action: Action,
) -> Result<Option<String>, String> {
    let root = PathBuf::from(root);
    if !folders.0.lock().map_err(|_| "Folder lock failed")?.contains(&root) {
        return Err("Reopen this folder to grant access".into());
    }
    tauri::async_runtime::spawn_blocking(move || perform(&root, action).map_err(|e| e.to_string()))
        .await.map_err(|e| e.to_string())?
}

const LIMIT: usize = 128 * 1024;

pub(crate) fn allowed(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let stem = n.split('.').next().unwrap_or("").trim_end();
    !n.is_empty() && !n.ends_with(['.', ' ']) && !n.contains([':', '\\', '/'])
        && !n.chars().any(char::is_control)
        && !matches!(stem, "aux" | "con" | "nul" | "prn" | "conin$" | "conout$")
        && !(stem.len() == 4 && (stem.starts_with("lpt") || stem.starts_with("com")))
        && !matches!(n.as_str(), ".git" | ".ssh" | ".aws" | ".npmrc" | ".netrc" | "id_rsa" | "id_ed25519")
        && !n.starts_with(".env") && !n.ends_with(".pem") && !n.ends_with(".key")
}

fn linked(meta: &fs::Metadata) -> bool {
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
        Action::Run { command } => run(root, &command)?,
    };
    Ok(Some(result))
}

// A user-approved shell has the user's OS privileges. cwd is not a sandbox.
fn run(root: &Path, command: &str) -> io::Result<String> {
    if command.len() > 8192 || command.trim().is_empty() || command.contains('\0') {
        return Err(io::Error::other("Invalid command"));
    }
    let mut log = tempfile::tempfile()?;
    #[cfg(windows)]
    let mut shell = {
        use std::os::windows::process::CommandExt;
        let system = PathBuf::from(std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?);
        let mut cmd = Command::new(system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
        cmd.creation_flags(0x08000000).args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop';\n{command}\nif (!$?) {{ exit 1 }}"));
        cmd
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c").arg(command);
        cmd
    };
    let mut child = shell.current_dir(root).stdin(Stdio::null())
        .stdout(log.try_clone()?).stderr(log.try_clone()?).spawn()?;
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? { break status; }
        if started.elapsed() > Duration::from_secs(90) || log.metadata()?.len() > 4_194_304 {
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
            return Err(io::Error::other("Command exceeded time or output limit"));
        }
        std::thread::sleep(Duration::from_millis(80));
    };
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
        let output = run(&root, if cfg!(windows) { "Get-Content -Encoding UTF8 src/test.txt" } else { "cat src/test.txt" }).unwrap();
        assert!(output.contains("Привет"), "{output}");
    }
}
