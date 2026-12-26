use std::{
    collections::BTreeMap,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter};

// Profile IDs, never paths or shell arguments, cross the IPC boundary.
fn managed() -> Option<PathBuf> {
    Some(PathBuf::from(env::var_os("LOCALAPPDATA")?).join("group.van7.neovan/profiles"))
}

fn profile_root(profile: u8) -> Option<PathBuf> {
    let (root, marker) = match profile {
        0 => return None,
        1 => (PathBuf::from(env::var_os("USERPROFILE")?), ".local/share/opencode/opencode.db"),
        2..=5 => (PathBuf::from(env::var_os("LOCALAPPDATA")?)
            .join("OpenCode-profiles").join(format!("acc{profile}")), "data/opencode/opencode.db"),
        _ => (managed()?.join(profile.to_string()), "profile.name"),
    };
    root.join(marker).is_file().then_some(root)
}

// Only consider canonical IDs: "06" must not shadow "6" during discovery.
fn managed_index(base: &Path) -> BTreeMap<u8, PathBuf> {
    let Ok(entries) = fs::read_dir(base) else { return BTreeMap::new() };
    entries.flatten().filter_map(|entry| {
        let name = entry.file_name();
        let name = name.to_str()?;
        let id = name.parse::<u8>().ok()?;
        if id < 6 || name != id.to_string() { return None; }
        let marker = entry.path().join("profile.name");
        marker.is_file().then_some((id, marker))
    }).collect()
}

#[tauri::command]
pub fn opencode_profiles() -> Vec<u8> {
    let mut profiles: Vec<_> = (1..=5).filter(|&id| profile_root(id).is_some()).collect();
    if let Some(base) = managed() {
        profiles.extend(managed_index(&base).into_keys());
    }
    profiles
}

#[tauri::command]
pub fn profile_names() -> BTreeMap<u8, String> {
    let Some(base) = managed() else { return BTreeMap::new() };
    managed_index(&base).into_iter().filter_map(|(id, marker)| {
        Some((id, fs::read_to_string(marker).ok()?))
    }).collect()
}

fn valid_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err("invalid name".into());
    }
    Ok(name)
}

fn create_at(base: &Path, name: &str) -> Result<u8, String> {
    let name = valid_name(name)?;
    fs::create_dir_all(base).map_err(|_| "storage")?;
    for id in 6..=u8::MAX {
        let dir = base.join(id.to_string());
        if dir.exists() { continue; }
        let staged = tempfile::tempdir_in(base).map_err(|_| "storage")?;
        fs::write(staged.path().join("profile.name"), name).map_err(|_| "storage")?;
        fs::rename(staged.path(), dir).map_err(|_| "storage")?;
        return Ok(id);
    }
    Err("profile limit".into())
}

#[tauri::command]
pub fn create_profile(name: String) -> Result<u8, String> {
    create_at(&managed().ok_or("storage")?, &name)
}

fn owned(profile: u8) -> Result<PathBuf, String> {
    if profile < 6 { return Err("not managed".into()); }
    profile_root(profile).ok_or_else(|| "missing profile".into())
}

#[tauri::command]
pub fn rename_profile(profile: u8, name: String) -> Result<(), String> {
    let dir = owned(profile)?;
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|_| "storage")?;
    file.write_all(valid_name(&name)?.as_bytes()).map_err(|_| "storage")?;
    file.persist(dir.join("profile.name")).map_err(|_| "storage")?;
    Ok(())
}

fn apply_env(cmd: &mut Command, profile: u8, base: &Path) -> Result<(), String> {
    let home = env::var_os("USERPROFILE").ok_or("home")?;
    cmd.env("HOME", &home).env("USERPROFILE", &home);
    for k in ["APPDATA", "LOCALAPPDATA"] {
        cmd.env(k, env::var_os(k).ok_or("appdata")?);
    }
    if profile > 1 {
        cmd.env("RUNE_DIRS_ROOT", base)
            .env("XDG_CONFIG_HOME", base.join("config"))
            .env("XDG_DATA_HOME", base.join("data"))
            .env("XDG_STATE_HOME", base.join("state"))
            .env("XDG_CACHE_HOME", base.join("cache"))
            .env("OPENCODE_CONFIG_DIR", base.join("config/opencode"));
    }
    Ok(())
}

pub fn configure(cmd: &mut Command, profile: u8) -> Result<(), String> {
    let base = profile_root(profile).ok_or("missing profile")?;
    apply_env(cmd, profile, &base)
}

// Sign-in roots differ from discovery roots: an empty slot has no database yet,
// so login must work from the directory alone. Discovery (profile_root) still
// requires the marker the engine creates on first sign-in.
fn login_base_at(profile: u8, home: &Path, local: &Path) -> Result<PathBuf, String> {
    match profile {
        0 => Err("missing profile".into()),
        1 => Ok(home.to_path_buf()),
        2..=5 => Ok(local.join("OpenCode-profiles").join(format!("acc{profile}"))),
        _ => Ok(local.join("group.van7.neovan/profiles").join(profile.to_string())),
    }
}

fn login_base(profile: u8) -> Result<PathBuf, String> {
    let home = PathBuf::from(env::var_os("USERPROFILE").ok_or("home")?);
    let local = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("appdata")?);
    let base = login_base_at(profile, &home, &local)?;
    if profile >= 2 {
        fs::create_dir_all(&base).map_err(|_| "storage")?;
    }
    if profile >= 6 && !base.join("profile.name").is_file() {
        return Err("missing profile".into());
    }
    Ok(base)
}

fn valid_email(word: &str) -> bool {
    let Some((user, host)) = word.split_once('@') else { return false };
    word.len() <= 100 && !user.is_empty()
        && user.chars().all(|c| c.is_ascii_alphanumeric() || "._%+-".contains(c))
        && host.contains('.') && !host.starts_with('.') && !host.ends_with('.')
        && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))
}

fn database(profile: u8) -> Option<PathBuf> {
    let path = match profile {
        1 => PathBuf::from(env::var_os("USERPROFILE")?).join(".local/share/opencode/opencode.db"),
        _ => profile_root(profile)?.join("data/opencode/opencode.db"),
    };
    path.is_file().then_some(path)
}

// OpenCode labels its own sign-in credential with the account email. Read-only, no CLI:
// `opencode auth list` starts a background service that outlives the call.
fn read_email(db: &Path) -> Option<String> {
    use rusqlite::{Connection, OpenFlags};
    let conn = Connection::open_with_flags(db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    conn.busy_timeout(Duration::from_secs(2)).ok()?;
    let label: String = conn.query_row(
        "SELECT label FROM credential WHERE integration_id = 'opencode' AND active = 1 \
         ORDER BY time_updated DESC LIMIT 1", [], |row| row.get(0)).ok()?;
    let label = label.trim();
    valid_email(label).then(|| label.to_owned())
}

// Account emails stay on this device. They label profiles instead of folder names.
#[tauri::command]
pub async fn profile_emails() -> BTreeMap<u8, String> {
    tauri::async_runtime::spawn_blocking(|| opencode_profiles().into_iter()
        .filter_map(|id| Some((id, read_email(&database(id)?)?))).collect())
        .await.unwrap_or_default()
}

static LOGIN: AtomicBool = AtomicBool::new(false);
static LOGIN_CHILD: Mutex<Option<crate::job::Tree>> = Mutex::new(None);

#[derive(Clone, serde::Serialize)]
struct LoginEvent {
    profile: u8,
    stage: &'static str,
    code: String,
    url: String,
}

fn emit_login(app: &AppHandle, profile: u8, stage: &'static str, code: &str, url: &str) {
    let _ = app.emit("profile-login", LoginEvent {
        profile, stage, code: code.to_owned(), url: url.to_owned(),
    });
}

fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            // CSI sequences (ESC [ ...) end at a final byte 0x40-0x7e; the
            // introducer '[' itself is in that range and must be consumed first.
            if chars.next() == Some('[') {
                for next in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&next) { break; }
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn device_code(line: &str) -> Option<String> {
    let rest = line.split("Enter code:").nth(1)?;
    let word = rest.split_whitespace().next()?;
    let word = word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-');
    (word.len() >= 4 && word.len() <= 20
        && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .then(|| word.to_owned())
}

fn device_url(line: &str) -> Option<String> {
    let start = line.find("https://opencode.ai/console/device?")?;
    let url = line[start..].split_whitespace().next()?;
    Some(url.trim_matches(|c: char| c == '"' || c == '\'' || c == ')').to_owned())
}

fn code_from_url(url: &str) -> Option<String> {
    let query = url.split('?').nth(1)?;
    for pair in query.split('&') {
        if let Some(code) = pair.strip_prefix("user_code=") {
            return device_code(&format!("Enter code: {code}"));
        }
    }
    None
}

fn spawn_reader<R: Read + Send + 'static>(reader: R, app: AppHandle, profile: u8) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut lines = BufReader::new(reader).lines();
        while let Some(Ok(line)) = lines.next() {
            let line = strip_ansi(&line);
            if let Some(url) = device_url(&line) {
                let code = code_from_url(&url).unwrap_or_default();
                emit_login(&app, profile, "code", &code, &url);
            } else if let Some(code) = device_code(&line) {
                emit_login(&app, profile, "code", &code, "");
            }
        }
    })
}

// No terminal window: with stdin closed and --method device the CLI prints the
// code and URL to a pipe, then waits for the browser. Verified on CLI 2.6.6
// against a throwaway profile dir (nothing was authorised).
fn login(app: AppHandle, profile: u8) -> Result<(), String> {
    let dir = login_base(profile)?;
    emit_login(&app, profile, "waiting", "", "");
    let mut cmd = Command::new(crate::engine::executable()?);
    cmd.env_clear().current_dir(&dir)
        .args(["auth", "login", "opencode", "--standalone", "--method", "device"])
        .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for key in ["SystemRoot", "PATH", "TEMP", "TMP", "COMSPEC", "PATHEXT"] {
        if let Some(value) = env::var_os(key) { cmd.env(key, value); }
    }
    apply_env(&mut cmd, profile, &dir)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = crate::job::Tree::new(cmd.spawn().map_err(|_| "launch")?);
    let stdout = child.stdout.take().ok_or("launch")?;
    let stderr = child.stderr.take().ok_or("launch")?;
    let out_thread = spawn_reader(stdout, app.clone(), profile);
    let err_thread = spawn_reader(stderr, app.clone(), profile);
    {
        let mut guard = LOGIN_CHILD.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(child);
    }
    let mut result: Option<std::process::ExitStatus> = None;
    loop {
        {
            let mut guard = LOGIN_CHILD.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                None => break,
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => { result = Some(status); break; }
                    Ok(None) => {}
                    Err(_) => break,
                },
            }
        }
        thread::sleep(Duration::from_millis(150));
    }
    {
        let mut guard = LOGIN_CHILD.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
    let _ = out_thread.join();
    let _ = err_thread.join();
    match result {
        Some(status) if status.success() => {
            emit_login(&app, profile, "done", "", "");
            Ok(())
        }
        _ => {
            emit_login(&app, profile, "error", "", "");
            Err("login".into())
        }
    }
}

#[tauri::command]
pub async fn login_profile(app: AppHandle, profile: u8) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if LOGIN.swap(true, Ordering::AcqRel) { return Err("login busy".into()); }
        let result = login(app, profile);
        LOGIN.store(false, Ordering::Release);
        result
    }).await.map_err(|_| "worker")?
}

#[tauri::command]
pub fn cancel_login_profile() {
    let mut guard = LOGIN_CHILD.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(child) = guard.as_mut() { child.kill(); }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_only_lists_complete_canonical_managed_profiles_in_id_order() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        assert!(managed_index(&base.join("missing")).is_empty());
        for name in ["255", "5", "0", "256", "06", "+7", "temp", "10", "8"] {
            let folder = base.join(name);
            fs::create_dir(&folder).unwrap();
            fs::write(folder.join("profile.name"), name).unwrap();
        }
        fs::create_dir(base.join("9")).unwrap();
        fs::create_dir_all(base.join("11/profile.name")).unwrap();
        let index = managed_index(base);
        assert_eq!(index.keys().copied().collect::<Vec<_>>(), vec![8, 10, 255]);
        assert_eq!(index[&8], base.join("8/profile.name"));
        assert_eq!(create_at(base, "New").unwrap(), 6);
        assert!(managed_index(base).contains_key(&6));
    }

    #[test]
    fn account_email_comes_only_from_the_active_opencode_credential() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("opencode.db");
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch("CREATE TABLE credential (id TEXT, integration_id TEXT, label TEXT, value TEXT, \
            connector_id TEXT, method_id TEXT, active INTEGER, time_created INTEGER, time_updated INTEGER);").unwrap();
        assert_eq!(read_email(&db), None);
        let add = |integration: &str, label: &str, active: i32, at: i32| conn.execute(
            "INSERT INTO credential (integration_id, label, value, active, time_updated) VALUES (?1, ?2, 'secret', ?3, ?4)",
            rusqlite::params![integration, label, active, at]).unwrap();
        add("openrouter", "other@example.com", 1, 9);
        add("opencode", "old@example.com", 0, 8);
        assert_eq!(read_email(&db), None);
        add("opencode", "user.name+x@example.com", 1, 5);
        assert_eq!(read_email(&db).as_deref(), Some("user.name+x@example.com"));
        add("opencode", "not an email", 1, 7);
        assert_eq!(read_email(&db), None);
        assert_eq!(read_email(&dir.path().join("missing.db")), None);
        for bad in ["a@b", "@example.com", "a@.example.com", "a b@example.com"] { assert!(!valid_email(bad)); }
    }

    // Reads the owner's real profiles read-only. Prints counts only.
    #[test]
    #[ignore = "reads this machine's OpenCode profiles"]
    fn live_profile_emails() {
        let ids = opencode_profiles();
        let found = tauri::async_runtime::block_on(profile_emails());
        println!("profiles {} with email {}", ids.len(), found.len());
        assert!(found.keys().all(|id| ids.contains(id)));
        assert!(found.values().all(|e| valid_email(e)));
        assert!(!found.is_empty());
    }

    #[test]
    fn login_bases_cover_main_external_and_managed_profiles() {
        let home = Path::new("C:/Users/owner");
        let local = Path::new("C:/Users/owner/AppData/Local");
        assert_eq!(login_base_at(1, home, local).unwrap(), home);
        assert_eq!(login_base_at(3, home, local).unwrap(),
            local.join("OpenCode-profiles/acc3"));
        assert_eq!(login_base_at(6, home, local).unwrap(),
            local.join("group.van7.neovan/profiles/6"));
        assert!(login_base_at(0, home, local).is_err());
    }

    #[test]
    fn device_flow_lines_yield_only_code_and_console_url() {
        assert_eq!(device_code("Enter code: DZFS-KKLT").as_deref(), Some("DZFS-KKLT"));
        assert_eq!(device_code("Enter code: not a code!"), None);
        let url = "https://opencode.ai/console/device?user_code=DZFS-KKLT&client_id=opencode-cli extra";
        assert_eq!(device_url(url).as_deref(),
            Some("https://opencode.ai/console/device?user_code=DZFS-KKLT&client_id=opencode-cli"));
        assert_eq!(code_from_url(device_url(url).unwrap().as_str()).as_deref(), Some("DZFS-KKLT"));
        assert_eq!(device_url("see https://example.com/device?user_code=ABCD-1234"), None);
        assert_eq!(strip_ansi("\u{1b}[999D\u{1b}[JEnter code: ABCD-1234"), "Enter code: ABCD-1234");
    }

    #[test]
    fn profiles_are_numbered_and_names_are_only_metadata() {
        let dir = tempfile::tempdir().unwrap();
        assert!(create_at(dir.path(), "   ").is_err());
        assert!(create_at(dir.path(), "two\nlines").is_err());
        assert_eq!(create_at(dir.path(), "../test").unwrap(), 6);
        assert_eq!(create_at(dir.path(), " Second ").unwrap(), 7);
        assert_eq!(fs::read_to_string(dir.path().join("7/profile.name")).unwrap(), "Second");
        assert!((0..=5).all(|id| owned(id).is_err()));
    }
}
