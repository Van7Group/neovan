use keyring::{Entry, Error};
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, sync::Mutex};

// Keys live in Windows Credential Manager. Only provider names and key counts
// are kept in a file, and a key never goes back to the interface.
static STORAGE: Mutex<()> = Mutex::new(());
// Which stored key the next engine launch uses, per provider. It moves on when that key is
// limited or turned down, and is kept in a file so a restart does not try the spent key first.
// Running engines keep their key.
static PTR: Mutex<Option<BTreeMap<String, usize>>> = Mutex::new(None);

// The place of a key among the stored ones, and how many there are.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct KeyPlace { at: usize, of: usize }
pub type Places = BTreeMap<String, KeyPlace>;

fn read_pointers(file: &Path) -> BTreeMap<String, usize> {
    fs::read(file).ok().and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or_default()
}

fn pointers(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(index(app)?.with_file_name("provider-pointers.json"))
}

fn with_pointers<T>(app: &tauri::AppHandle, job: impl FnOnce(&mut BTreeMap<String, usize>) -> (T, bool)) -> Option<T> {
    let file = pointers(app).ok()?;
    let mut held = PTR.lock().ok()?;
    let all = held.get_or_insert_with(|| read_pointers(&file));
    let (result, changed) = job(all);
    if changed { let _ = save_index(&file, all); }
    Some(result)
}

// Several agents may fail on the same key at once. Only the first of them moves on.
fn move_on(all: &mut BTreeMap<String, usize>, id: &str, place: KeyPlace) -> bool {
    if place.of < 2 || all.get(id).copied().unwrap_or(0) % place.of != place.at { return false; }
    all.insert(id.to_owned(), (place.at + 1) % place.of);
    true
}

pub fn spent(app: &tauri::AppHandle, id: &str, place: KeyPlace) {
    with_pointers(app, |all| ((), move_on(all, id, place)));
}

fn valid_id(id: &str) -> bool {
    id.len() <= 60 && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "-_.".contains(c))
        && !id.starts_with("opencode")
}

pub fn valid_key(key: &str) -> bool {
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

pub fn connected(app: &tauri::AppHandle) -> BTreeSet<String> {
    index(app).and_then(|file| load_index(&file)).unwrap_or_default().into_keys().collect()
}

pub fn first_key(app: &tauri::AppHandle, id: &str) -> Option<String> {
    let count = index(app).and_then(|file| load_index(&file)).ok()?.get(id).copied()?;
    secrets(id, count).into_iter().next()
}

// Appends the key to those of the provider. A known one is not stored twice.
fn append(ids: &mut BTreeMap<String, usize>, id: &str, key: &str) -> Result<(), String> {
    let count = ids.get(id).copied().unwrap_or(0);
    if !secrets(id, count).iter().any(|k| k == key) {
        slot_entry(id, count)?.set_password(key).map_err(|_| "storage".to_string())?;
        ids.insert(id.to_owned(), count + 1);
    }
    Ok(())
}

pub fn store(app: &tauri::AppHandle, id: &str, key: &str) -> Result<(), String> {
    if !valid_id(id) { return Err("provider".to_string()); }
    let file = index(app)?;
    let _lock = STORAGE.lock().map_err(|_| "storage".to_string())?;
    let mut ids = load_index(&file)?;
    append(&mut ids, id, key)?;
    save_index(&file, &ids)
}

#[tauri::command]
pub async fn provider_ids(app: tauri::AppHandle) -> Result<BTreeSet<String>, String> {
    Ok(load_index(&index(&app)?)?.into_keys().collect())
}

#[tauri::command]
pub fn provider_counts(app: tauri::AppHandle) -> Result<BTreeMap<String, usize>, String> {
    load_index(&index(&app)?)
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
            Some(key) => append(&mut ids, &id, key)?,
            None => {
                let count = ids.get(&id).copied().unwrap_or(0);
                for slot in 0..count {
                    match slot_entry(&id, slot)?.delete_credential() {
                        Ok(()) | Err(Error::NoEntry) => {}
                        Err(_) => return Err("storage".to_string()),
                    }
                }
                ids.remove(&id);
                with_pointers(&app, |all| ((), all.remove(&id).is_some()));
            }
        }
        save_index(&file, &ids)?;
        ids
    };
    if key.is_none() { crate::servers::forget(&app, &id)?; }
    engines.stop();
    Ok(ids.into_keys().collect())
}

// A key removed outside the app simply leaves its provider out.
pub fn keys(app: &tauri::AppHandle) -> (Vec<(String, String)>, Places) {
    let Ok(ids) = index(app).and_then(|file| load_index(&file)) else { return Default::default() };
    let ptr = with_pointers(app, |all| (all.clone(), false)).unwrap_or_default();
    ids.iter().filter_map(|(id, count)| {
        let stored = secrets(id, *count);
        if stored.is_empty() { return None; }
        let at = ptr.get(id).copied().unwrap_or(0) % stored.len();
        Some(((id.clone(), stored[at].clone()), (id.clone(), KeyPlace { at, of: stored.len() })))
    }).unzip()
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
    fn a_spent_key_is_passed_once_and_remembered() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("provider-pointers.json");
        let mut all = read_pointers(&file);
        let first = KeyPlace { at: 0, of: 2 };
        // Two agents of one run fail on the same key: the second must not skip the good one.
        assert!(move_on(&mut all, "groq", first) && !move_on(&mut all, "groq", first));
        assert_eq!(all["groq"], 1);
        save_index(&file, &all).unwrap();
        assert_eq!(read_pointers(&file), all);
        assert!(move_on(&mut all, "groq", KeyPlace { at: 1, of: 2 }));
        assert_eq!(all["groq"], 0);
        assert!(!move_on(&mut all, "one", KeyPlace { at: 0, of: 1 }));
        fs::write(&file, "broken").unwrap();
        assert!(read_pointers(&file).is_empty());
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
