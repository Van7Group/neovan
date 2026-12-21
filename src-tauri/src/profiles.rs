use std::{
    collections::BTreeMap,
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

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

pub fn configure(cmd: &mut Command, profile: u8) -> Result<(), String> {
    let base = profile_root(profile).ok_or("missing profile")?;
    let home = env::var_os("USERPROFILE").ok_or("home")?;
    cmd.env("HOME", &home).env("USERPROFILE", &home);
    for k in ["APPDATA", "LOCALAPPDATA"] {
        cmd.env(k, env::var_os(k).ok_or("appdata")?);
    }
    if profile > 1 {
        cmd.env("RUNE_DIRS_ROOT", &base)
            .env("XDG_CONFIG_HOME", base.join("config"))
            .env("XDG_DATA_HOME", base.join("data"))
            .env("XDG_STATE_HOME", base.join("state"))
            .env("XDG_CACHE_HOME", base.join("cache"))
            .env("OPENCODE_CONFIG_DIR", base.join("config/opencode"));
    }
    Ok(())
}

// Extract the OpenCode account email from `opencode auth list`. Other providers are ignored.
fn account_email(output: &str) -> Option<String> {
    let mut plain = String::with_capacity(output.len());
    let mut chars = output.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // Skip an ANSI escape sequence such as ESC [ 1 ; 32 m.
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(&n) = chars.peek() {
                    chars.next();
                    if n.is_ascii_alphabetic() { break; }
                }
            }
            continue;
        }
        plain.push(c);
    }
    plain.lines().find_map(|line| {
        let words: Vec<&str> = line.split_whitespace()
            .map(|w| w.trim_matches(|c: char| !c.is_ascii_alphanumeric() && !"@._%+-".contains(c)))
            .filter(|w| !w.is_empty()).collect();
        if words.first().map(|w| w.eq_ignore_ascii_case("opencode")) != Some(true) { return None; }
        if words.get(1).is_some_and(|w| w.eq_ignore_ascii_case("go")) { return None; }
        words.iter().copied().find(|w| valid_email(w)).map(str::to_owned)
    })
}

fn valid_email(word: &str) -> bool {
    let Some((user, host)) = word.split_once('@') else { return false };
    word.len() <= 100 && !user.is_empty()
        && user.chars().all(|c| c.is_ascii_alphanumeric() || "._%+-".contains(c))
        && host.contains('.') && !host.starts_with('.') && !host.ends_with('.')
        && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))
}

fn lookup_email(profile: u8) -> Option<String> {
    let exe = crate::engine::executable().ok()?;
    let work = tempfile::tempdir().ok()?;
    let mut cmd = Command::new(exe);
    cmd.env_clear().current_dir(work.path()).args(["auth", "list"])
        .env("OPENCODE_DISABLE_AUTOUPDATE", "1").env("NO_COLOR", "1")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    for key in ["SystemRoot", "PATH", "TEMP", "TMP", "COMSPEC", "PATHEXT"] {
        if let Some(value) = env::var_os(key) { cmd.env(key, value); }
    }
    configure(&mut cmd, profile).ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = std::io::Read::read_to_string(&mut std::io::Read::take(&mut stdout, 65_536), &mut text);
        text
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    while child.try_wait().ok()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    account_email(&reader.join().ok()?)
}

// Account emails stay on this device. They label profiles instead of folder names.
#[tauri::command]
pub async fn profile_emails() -> BTreeMap<u8, String> {
    let ids = opencode_profiles();
    tauri::async_runtime::spawn_blocking(move || {
        let handles: Vec<_> = ids.into_iter()
            .map(|id| (id, std::thread::spawn(move || lookup_email(id)))).collect();
        handles.into_iter()
            .filter_map(|(id, handle)| Some((id, handle.join().ok()??))).collect()
    }).await.unwrap_or_default()
}

static LOGIN: AtomicBool = AtomicBool::new(false);

fn login(profile: u8) -> Result<(), String> {
    let dir = owned(profile)?;
    let mut cmd = Command::new(crate::engine::executable()?);
    cmd.env_clear().current_dir(dir).args(["auth", "login", "opencode", "--standalone"])
        .env("OPENCODE_DISABLE_AUTOUPDATE", "1");
    for key in ["SystemRoot", "PATH", "TEMP", "TMP", "COMSPEC", "PATHEXT"] {
        if let Some(value) = env::var_os(key) { cmd.env(key, value); }
    }
    configure(&mut cmd, profile)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x00000010); // CREATE_NEW_CONSOLE. CLI owns the full interactive flow.
    }
    if cmd.status().map_err(|_| "launch")?.success() { Ok(()) } else { Err("login".into()) }
}

#[tauri::command]
pub async fn login_profile(profile: u8) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if LOGIN.swap(true, Ordering::AcqRel) { return Err("login busy".into()); }
        let result = login(profile);
        LOGIN.store(false, Ordering::Release);
        result
    }).await.map_err(|_| "worker")?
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
    fn account_email_comes_only_from_the_opencode_row() {
        let table = "\u{1b}[1mCredentials\u{1b}[0m\n  OpenCode    user.name+x@example.com   stored\n  OpenRouter  OpenRouter   stored\n";
        assert_eq!(account_email(table).as_deref(), Some("user.name+x@example.com"));
        assert_eq!(account_email("\u{25cf}  OpenCode \u{1b}[90mdev@example.org\u{1b}[0m"), Some("dev@example.org".into()));
        assert_eq!(account_email("OpenRouter other@example.com stored"), None);
        assert_eq!(account_email("OpenCode Go go@example.com"), None);
        assert_eq!(account_email("OpenCode api stored"), None);
        assert_eq!(account_email("OpenCode a@b stored"), None);
        assert_eq!(account_email("OpenCode @example.com"), None);
        assert_eq!(account_email(""), None);
    }

    // Reads the owner's real profiles through the bundled CLI. Prints counts only.
    #[test]
    #[ignore = "runs the bundled CLI against this machine's OpenCode profiles"]
    fn live_profile_emails() {
        let ids = opencode_profiles();
        let found = tauri::async_runtime::block_on(profile_emails());
        println!("profiles {} with email {}", ids.len(), found.len());
        assert!(found.keys().all(|id| ids.contains(id)));
        assert!(found.values().all(|e| valid_email(e)));
        assert!(!found.is_empty());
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
