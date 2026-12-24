use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet, env, fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

// Skills are folders with a SKILL.md. The user's own ones work in every project on this computer:
// those installed here and those other tools keep in the home folder. They never go to a server.
static STORAGE: Mutex<()> = Mutex::new(());
const FILE: &str = "SKILL.md";
const TEXT: u64 = 256 * 1024;
const FILES: usize = 1000;
const SIZE: u64 = 20 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Skill {
    name: String,
    source: &'static str,
    enabled: bool,
    dir: PathBuf,
    text: String,
}

// What the engine may load from outside the project.
#[derive(Clone, Default)]
pub struct Allowed {
    pub folders: Vec<PathBuf>,
    pub dirs: Vec<PathBuf>,
    pub off: Vec<String>,
}

// The name becomes a command and part of a permission rule, so it has no spaces or wildcards.
fn valid_name(name: &str) -> bool {
    (1..=64).contains(&name.chars().count()) && crate::project::allowed(name)
        && name.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-')
}

fn storage(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path().app_local_data_dir().map_err(|_| "storage".into())
}

fn sources(base: &Path, home: Option<&Path>) -> Vec<(&'static str, PathBuf)> {
    let mut all = vec![("neovan", base.join("skills"))];
    if let Some(home) = home {
        all.extend([("claude", home.join(".claude").join("skills")), ("agents", home.join(".agents").join("skills")),
            ("opencode", home.join(".config").join("opencode").join("skills"))]);
    }
    all
}

fn home() -> Option<PathBuf> {
    env::var_os("USERPROFILE").map(PathBuf::from).filter(|p| p.is_absolute())
}

fn switched_off(base: &Path) -> Result<BTreeSet<String>, String> {
    match fs::read(base.join("skills.json")) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| "storage".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(_) => Err("storage".into()),
    }
}

fn list(base: &Path, home: Option<&Path>) -> Result<Vec<Skill>, String> {
    let off = switched_off(base)?;
    let mut all: Vec<Skill> = Vec::new();
    for (source, folder) in sources(base, home) {
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        for entry in entries.flatten().take(500) {
            let Ok(name) = entry.file_name().into_string() else { continue };
            let dir = entry.path();
            if !valid_name(&name) || all.iter().any(|s| s.name.eq_ignore_ascii_case(&name)) { continue; }
            let file = dir.join(FILE);
            if !fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= TEXT) { continue; }
            let Ok(text) = fs::read_to_string(&file) else { continue };
            all.push(Skill { enabled: !off.contains(&name), name, source, dir, text });
        }
    }
    all.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(all)
}

pub fn allowed(app: &tauri::AppHandle) -> Allowed {
    let Ok(base) = storage(app) else { return Allowed::default() };
    collect(&base, home().as_deref())
}

fn collect(base: &Path, home: Option<&Path>) -> Allowed {
    let Ok(all) = list(base, home) else { return Allowed::default() };
    let mut dirs = Vec::new();
    for skill in all.iter().filter(|s| s.enabled) {
        dirs.push(skill.dir.clone());
        // Other tools like to link a skill from one shared place.
        if let Ok(real) = dunce::canonicalize(&skill.dir) { if real != skill.dir { dirs.push(real); } }
    }
    Allowed { dirs, off: all.into_iter().filter(|s| !s.enabled).map(|s| s.name).collect(),
        folders: sources(base, home).into_iter().map(|(_, p)| p).filter(|p| p.is_dir()).collect() }
}

// The lead may read the files of a skill that is on. Editing them is refused by `permitted`.
pub fn permit(rules: &mut Value, skills: &Allowed) {
    let mut names = json!({"*":"allow"});
    for name in &skills.off { names[name] = json!("deny"); }
    let mut outside = json!({"*":"deny"});
    for dir in &skills.dirs { outside[dir.join("*").to_string_lossy().into_owned()] = json!("allow"); }
    rules["skill"] = names;
    rules["external_directory"] = outside;
}

// A skill folder, or a folder with several: a plugin keeps them in "skills", a project in ".claude/skills".
fn found(picked: &Path) -> Vec<PathBuf> {
    if picked.join(FILE).is_file() { return vec![picked.to_owned()]; }
    let mut all = Vec::new();
    for folder in [picked.join("skills"), picked.join(".claude").join("skills"), picked.join(".agents").join("skills"), picked.to_owned()] {
        let Ok(entries) = fs::read_dir(folder) else { continue };
        all.extend(entries.flatten().map(|e| e.path()).filter(|p| p.join(FILE).is_file()));
        if !all.is_empty() { break; }
    }
    all.sort();
    all
}

// Plain files only. A link could bring in something from elsewhere on the disk.
fn copy(from: &Path, to: &Path, files: &mut usize, size: &mut u64) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|_| "storage")?;
    for entry in fs::read_dir(from).map_err(|_| "read")? {
        let entry = entry.map_err(|_| "read")?;
        let name = entry.file_name();
        if !name.to_str().is_some_and(crate::project::allowed) || name == "node_modules" { continue; }
        let meta = fs::symlink_metadata(entry.path()).map_err(|_| "read")?;
        if crate::project::linked(&meta) { continue; }
        if meta.is_dir() { copy(&entry.path(), &to.join(&name), files, size)?; continue; }
        *files += 1;
        *size += meta.len();
        if *files > FILES || *size > SIZE { return Err("large".into()); }
        fs::copy(entry.path(), to.join(&name)).map_err(|_| "storage")?;
    }
    Ok(())
}

fn add(base: &Path, picked: &Path) -> Result<(), String> {
    let all = found(picked);
    if all.is_empty() { return Err("none".into()); }
    let own = base.join("skills");
    fs::create_dir_all(&own).map_err(|_| "storage")?;
    // Copied aside first, so a failure leaves nothing half installed.
    let temp = tempfile::Builder::new().prefix("skills-").tempdir_in(base).map_err(|_| "storage")?;
    let (mut files, mut size, mut ready) = (0, 0, Vec::new());
    for dir in &all {
        let name = dir.file_name().and_then(|n| n.to_str()).filter(|n| valid_name(n)).ok_or("name")?;
        if own.join(name).exists() { continue; }
        copy(dir, &temp.path().join(name), &mut files, &mut size)?;
        ready.push(name.to_owned());
    }
    if ready.is_empty() { return Err("exists".into()); }
    for name in ready { fs::rename(temp.path().join(&name), own.join(&name)).map_err(|_| "storage")?; }
    Ok(())
}

// "enabled" switches a skill, its absence removes one that was installed here.
fn change(base: &Path, name: &str, enabled: Option<bool>) -> Result<(), String> {
    if !valid_name(name) { return Err("name".into()); }
    let mut off = switched_off(base)?;
    if enabled == Some(false) { off.insert(name.to_owned()); } else { off.remove(name); }
    if enabled.is_none() {
        let dir = base.join("skills").join(name);
        if dir.is_dir() { fs::remove_dir_all(dir).map_err(|_| "storage")?; }
    }
    fs::create_dir_all(base).map_err(|_| "storage")?;
    let mut temp = tempfile::NamedTempFile::new_in(base).map_err(|_| "storage")?;
    serde_json::to_writer(&mut temp, &off).map_err(|_| "storage")?;
    temp.persist(base.join("skills.json")).map_err(|_| "storage")?;
    Ok(())
}

#[tauri::command]
pub async fn skills_list(app: tauri::AppHandle) -> Result<Vec<Skill>, String> {
    list(&storage(&app)?, home().as_deref())
}

// Running engines keep the skills they started with, so every change stops them.
#[tauri::command]
pub async fn skills_add(app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>) -> Result<Vec<Skill>, String> {
    let base = storage(&app)?;
    let picked = tauri::async_runtime::spawn_blocking(|| rfd::FileDialog::new().pick_folder()).await.map_err(|_| "read")?;
    if let Some(picked) = picked {
        {
            let _lock = STORAGE.lock().map_err(|_| "storage")?;
            fs::create_dir_all(&base).map_err(|_| "storage")?;
            add(&base, &picked)?;
        }
        engines.stop();
    }
    list(&base, home().as_deref())
}

#[tauri::command]
pub async fn skills_change(
    app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>, name: String, enabled: Option<bool>,
) -> Result<Vec<Skill>, String> {
    let base = storage(&app)?;
    {
        let _lock = STORAGE.lock().map_err(|_| "storage")?;
        change(&base, &name, enabled)?;
    }
    engines.stop();
    list(&base, home().as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(dir: PathBuf, text: &str) {
        fs::create_dir_all(dir.join("refs")).unwrap();
        fs::write(dir.join(FILE), text).unwrap();
        fs::write(dir.join("refs").join("more.md"), "more").unwrap();
    }

    #[test]
    fn skills_are_installed_switched_and_removed() {
        let dir = tempfile::tempdir().unwrap();
        let (base, home, plugin) = (dir.path().join("app"), dir.path().join("home"), dir.path().join("plugin"));
        fs::create_dir_all(&base).unwrap();
        assert_eq!(add(&base, dir.path()), Err("none".into()));
        skill(plugin.join("skills").join("one"), "one");
        skill(plugin.join("skills").join("two"), "two");
        skill(home.join(".claude").join("skills").join("one"), "other one");
        skill(home.join(".agents").join("skills").join("three"), "three");
        skill(home.join(".agents").join("skills").join("bad name"), "x");
        add(&base, &plugin).unwrap();
        assert_eq!(add(&base, &plugin), Err("exists".into()));
        let names = || list(&base, Some(&home)).unwrap().into_iter()
            .map(|s| (s.name, s.source, s.enabled, s.text)).collect::<Vec<_>>();
        let row = |name: &str, source, on, text: &str| (name.to_string(), source, on, text.to_string());
        assert_eq!(names(), [row("one", "neovan", true, "one"), row("three", "agents", true, "three"), row("two", "neovan", true, "two")]);
        assert!(base.join("skills").join("one").join("refs").join("more.md").is_file());

        change(&base, "three", Some(false)).unwrap();
        change(&base, "one", None).unwrap();
        assert_eq!(names(), [row("one", "claude", true, "other one"), row("three", "agents", false, "three"), row("two", "neovan", true, "two")]);
        // Skills of other tools can only be switched off.
        change(&base, "three", None).unwrap();
        assert!(home.join(".agents").join("skills").join("three").is_dir());
        assert_eq!(change(&base, "../home", None), Err("name".into()));
        // Nothing is left of the copy that was made aside.
        assert!(!fs::read_dir(&base).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("skills-")));
    }

    #[test]
    fn only_folders_of_skills_that_are_on_are_opened() {
        let dir = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(dir.path()).unwrap();
        skill(base.join("skills").join("one"), "one");
        skill(base.join("skills").join("two"), "two");
        change(&base, "two", Some(false)).unwrap();
        let skills = collect(&base, None);
        let mut rules = json!({"read":"ask"});
        permit(&mut rules, &skills);
        assert_eq!(skills.folders, [base.join("skills")]);
        assert_eq!(rules["read"], "ask");
        assert_eq!(rules["skill"], json!({"*":"allow","two":"deny"}));
        let one = base.join("skills").join("one").join("*").to_string_lossy().into_owned();
        assert_eq!(rules["external_directory"], json!({"*":"deny",one:"allow"}));
    }
}
