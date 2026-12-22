use keyring::{Entry, Error};
use std::{collections::BTreeSet, fs, io, path::{Path, PathBuf}, sync::Mutex};

// Keys live in Windows Credential Manager. Only provider names are kept in a file,
// and a key never goes back to the interface.
static STORAGE: Mutex<()> = Mutex::new(());

fn valid_id(id: &str) -> bool {
    id.len() <= 60 && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "-_.".contains(c))
        && !id.starts_with("opencode")
}

fn valid_key(key: &str) -> bool {
    (1..=1000).contains(&key.len()) && key.chars().all(|c| c.is_ascii_graphic())
}

fn entry(id: &str) -> Result<Entry, String> {
    Entry::new("group.van7.neovan", &format!("provider:{id}")).map_err(|_| "storage".into())
}

fn index(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_local_data_dir().map_err(|_| "storage")?.join("providers.json"))
}

fn load(file: &Path) -> Result<BTreeSet<String>, String> {
    match fs::read(file) {
        Ok(bytes) => Ok(serde_json::from_slice::<BTreeSet<String>>(&bytes).map_err(|_| "storage")?
            .into_iter().filter(|id| valid_id(id)).collect()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(_) => Err("storage".into()),
    }
}

fn save(file: &Path, ids: &BTreeSet<String>) -> Result<(), String> {
    let dir = file.parent().ok_or("storage")?;
    fs::create_dir_all(dir).map_err(|_| "storage")?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "storage")?;
    serde_json::to_writer(&mut temp, ids).map_err(|_| "storage")?;
    temp.persist(file).map_err(|_| "storage")?;
    Ok(())
}

#[tauri::command]
pub async fn provider_ids(app: tauri::AppHandle) -> Result<BTreeSet<String>, String> {
    load(&index(&app)?)
}

// Running engines keep the keys they started with, so any change stops them.
#[tauri::command]
pub async fn provider_key(
    app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>, id: String, key: Option<String>,
) -> Result<BTreeSet<String>, String> {
    if !valid_id(&id) { return Err("provider".into()); }
    let key = key.map(|k| k.trim().to_owned());
    if key.as_ref().is_some_and(|k| !valid_key(k)) { return Err("key".into()); }
    let file = index(&app)?;
    let ids = {
        let _lock = STORAGE.lock().map_err(|_| "storage")?;
        let mut ids = load(&file)?;
        if let Some(key) = &key {
            entry(&id)?.set_password(key).map_err(|_| "storage")?;
            ids.insert(id);
        } else {
            match entry(&id)?.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => {}
                Err(_) => return Err("storage".into()),
            }
            ids.remove(&id);
        }
        save(&file, &ids)?;
        ids
    };
    engines.stop();
    Ok(ids)
}

// A key removed outside the app simply leaves its provider out.
pub fn keys(app: &tauri::AppHandle) -> Vec<(String, String)> {
    let Ok(ids) = index(app).and_then(|file| load(&file)) else { return Vec::new() };
    ids.into_iter().filter_map(|id| {
        let key = entry(&id).ok()?.get_password().ok()?;
        valid_key(&key).then_some((id, key))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_names_and_keys_cannot_carry_paths_or_markup() {
        for ok in ["openrouter", "302ai", "alibaba-cn", "io.net", "z_ai"] { assert!(valid_id(ok), "{ok}"); }
        for bad in ["", "../x", "a/b", "A", "a b", "-a", "opencode", "opencode-go", "a\"b", "a:b"] { assert!(!valid_id(bad), "{bad}"); }
        assert!(!valid_id(&"a".repeat(61)));
        assert!(valid_key("sk-or-v1_AB.c/=+"));
        for bad in ["", "a b", "a\nb", "ключ", "\0"] { assert!(!valid_key(bad)); }
        assert!(!valid_key(&"a".repeat(1001)));
    }

    #[test]
    fn the_index_keeps_names_only_and_survives_unknown_entries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sub").join("providers.json");
        assert!(load(&file).unwrap().is_empty());
        save(&file, &BTreeSet::from(["groq".into(), "openrouter".into()])).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"["groq","openrouter"]"#);
        fs::write(&file, r#"["groq","../x","opencode"]"#).unwrap();
        assert_eq!(load(&file).unwrap(), BTreeSet::from(["groq".to_string()]));
        fs::write(&file, "broken").unwrap();
        assert!(load(&file).is_err());
    }
}
