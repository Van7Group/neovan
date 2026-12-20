use std::{
    collections::BTreeMap,
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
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
