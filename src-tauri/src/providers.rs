use keyring::{Entry, Error};
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, sync::Mutex};

// Keys live in Windows Credential Manager. Only provider names and key counts
// are kept in a file, and a key never goes back to the interface.
static STORAGE: Mutex<()> = Mutex::new(());
// Which stored key the next engine launch uses, per provider. Advanced when
// an attempt on that provider is limited; running engines keep their key.
static PTR: Mutex<BTreeMap<String, usize>> = Mutex::new(BTreeMap::new());

fn valid_id(id: &str) -> bool {
    id.len() <= 60 && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "-_.".contains(c))
        && !id.starts_with("opencode")
}

fn valid_key(key: &str) -> bool {
    (1..=1000).contains(&key.len()) && key.chars().all(|c: char| c.is_ascii_graphic())
}

// Slot 0 keeps the legacy entry name, so keys stored by earlier versions stay.
fn slot_entry(id: &str, slot: usize) -> Result<Entry, String> {
    let name = if slot == 0 { format!("provider:{id}") } else { format!("provider:{id}#{}", slot + 1) };
    Entry::new("group.van7.neovan", &name).map_err(|_| "storage".to_string())
}

fn secrets(id: &str, count: usize) -> Vec<String> {
    (0..count).filter_map(|slot| slot_entry(id, slot).ok()?.get_password().ok())
        .filter(|key| valid_key(key)).collect()
}

fn index(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_local_data_dir().map_err(|_| "storage".to_string())?.join("providers.json"))
}

// Provider -> number of stored keys. Earlier versions wrote a plain array of
// provider names (one key each); that shape still loads as count 1.
fn load_index(file: &Path) -> Result<BTreeMap<String, usize>, String> {
    let data = match fs::read(file) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(_) => return Err("storage".to_string()),
    };
    let value: serde_json::Value = serde_json::from_slice(&data).map_err(|_| "storage".to_string())?;
    let mut ids = BTreeMap::new();
    match &value {
        serde_json::Value::Array(names) => {
            for name in names.iter().filter_map(|n| n.as_str()) {
                if valid_id(name) { ids.insert(name.to_string(), 1); }
            }
        }
        serde_json::Value::Object(map) => {
            for (id, count) in map {
                if let Some(count) = count.as_u64().filter(|n| *n > 0 && *n <= 1000) {
                    if valid_id(id) { ids.insert(id.clone(), count as usize); }
                }
            }
        }
        _ => return Err("storage".to_string()),
    }
    Ok(ids)
}

fn save_index(file: &Path, ids: &BTreeMap<String, usize>) -> Result<(), String> {
    let dir = file.parent().ok_or("storage".to_string())?;
    fs::create_dir_all(dir).map_err(|_| "storage".to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "storage".to_string())?;
    serde_json::to_writer(&mut temp, ids).map_err(|_| "storage".to_string())?;
    temp.persist(file).map_err(|_| "storage".to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn provider_ids(app: tauri::AppHandle) -> Result<BTreeSet<String>, String> {
    Ok(load_index(&index(&app)?)?.into_keys().collect())
}

#[tauri::command]
pub fn provider_counts(app: tauri::AppHandle) -> Result<BTreeMap<String, usize>, String> {
    load_index(&index(&app)?)
}

// Move to the next stored key for this provider. Engines already running keep
// the key they launched with; the next launch picks the advanced one.
#[tauri::command]
pub fn provider_advance_key(id: String) -> Result<(), String> {
    if !valid_id(&id) { return Err("provider".to_string()); }
    if let Ok(mut ptr) = PTR.lock() {
        let next = ptr.entry(id).or_insert(0);
        *next = next.wrapping_add(1);
    }
    Ok(())
}

// Running engines keep the keys they started with, so any change stops them.
// Adding a key appends it to the provider's stored keys (duplicates ignored);
// removing deletes every stored key for the provider.
#[tauri::command]
pub async fn provider_key(
    app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>, id: String, key: Option<String>,
) -> Result<BTreeSet<String>, String> {
    if !valid_id(&id) { return Err("provider".to_string()); }
    let key = key.map(|k| k.trim().to_owned());
    if key.as_ref().is_some_and(|k| !valid_key(k)) { return Err("key".to_string()); }
    let file = index(&app)?;
    let ids = {
        let _lock = STORAGE.lock().map_err(|_| "storage".to_string())?;
        let mut ids = load_index(&file)?;
        match &key {
            Some(key) => {
                let count = ids.get(&id).copied().unwrap_or(0);
                if !secrets(&id, count).contains(key) {
                    slot_entry(&id, count)?.set_password(key).map_err(|_| "storage".to_string())?;
                    ids.insert(id.clone(), count + 1);
                }
            }
            None => {
                let count = ids.get(&id).copied().unwrap_or(0);
                for slot in 0..count {
                    match slot_entry(&id, slot)?.delete_credential() {
                        Ok(()) | Err(Error::NoEntry) => {}
                        Err(_) => return Err("storage".to_string()),
                    }
                }
                ids.remove(&id);
                if let Ok(mut ptr) = PTR.lock() { ptr.remove(&id); }
            }
        }
        save_index(&file, &ids)?;
        ids
    };
    engines.stop();
    Ok(ids.into_keys().collect())
}

// A key removed outside the app simply leaves its provider out.
pub fn keys(app: &tauri::AppHandle) -> Vec<(String, String)> {
    let Ok(ids) = index(app).and_then(|file| load_index(&file)) else { return Vec::new() };
    let ptr = PTR.lock().map(|p| p.clone()).unwrap_or_default();
    ids.iter().filter_map(|(id, count)| {
        let stored = secrets(id, *count);
        if stored.is_empty() { return None; }
        let at = ptr.get(id).copied().unwrap_or(0) % stored.len();
        Some((id.clone(), stored[at].clone()))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_index_roundtrips_counts_and_migrates_the_old_array() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sub").join("providers.json");
        assert_eq!(load_index(&file).unwrap(), BTreeMap::new());
        let ids = BTreeMap::from([("groq".to_string(), 2), ("openrouter".to_string(), 1)]);
        save_index(&file, &ids).unwrap();
        assert_eq!(load_index(&file).unwrap(), ids);
        // Earlier versions wrote a plain array of names; it loads as one key each.
        fs::write(&file, "[\"groq\", \"../x\", \"opencode\"]").unwrap();
        assert_eq!(load_index(&file).unwrap(), BTreeMap::from([("groq".to_string(), 1)]));
        fs::write(&file, "{\"groq\": 2, \"zero\": 0, \"../x\": 1}").unwrap();
        assert_eq!(load_index(&file).unwrap(), BTreeMap::from([("groq".to_string(), 2)]));
        fs::write(&file, "broken").unwrap();
        assert!(load_index(&file).is_err());
    }

    #[test]
    fn provider_names_and_keys_cannot_carry_paths_or_markup() {
        for ok in ["openrouter", "302ai", "alibaba-cn", "io.net", "z_ai"] { assert!(valid_id(ok), "{ok}"); }
        for bad in ["", "../x", "a/b", "A", "-a", "opencode", "opencode-go", "a\"b", "a:b"] { assert!(!valid_id(bad), "{bad}"); }
        assert!(valid_id(&"a".repeat(60)));
        assert!(!valid_id(&"a".repeat(61)));
        assert!(valid_key("sk-or-v1_AB.c/=+"));
        for bad in ["", "a b@example.com", "ключ", "\0"] { assert!(!valid_key(bad), "{bad:?}"); }
        assert!(valid_key(&"a".repeat(1000)));
        assert!(!valid_key(&"a".repeat(1001)));
    }
}
