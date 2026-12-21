use sha2::{Digest, Sha256};
use std::{env, fs, io, path::{Path, PathBuf}, sync::Mutex};

// Keep in sync with scripts/prepare-opencode.mjs. Never run an unverified cache entry.
const PIN: &str = "0288c42bedd7c7694e382157f9cbb1b1ea98881b90247ba6c993eed02539cb9b";
static PREPARE: Mutex<()> = Mutex::new(());

fn matches_pin(path: &Path, pin: &str) -> bool {
    let Ok(mut input) = fs::File::open(path) else { return false };
    let mut hash = Sha256::new();
    io::copy(&mut input, &mut hash).is_ok() && format!("{:x}", hash.finalize()) == pin
}

fn cached(source: &Path, base: &Path, pin: &str) -> io::Result<PathBuf> {
    let dir = base.join("NeoVan").join("engine").join(pin);
    let target = dir.join("opencode.exe");
    if matches_pin(&target, pin) { return Ok(target); }
    fs::create_dir_all(&dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
    io::copy(&mut fs::File::open(source)?, tmp.as_file_mut())?;
    if !matches_pin(tmp.path(), pin) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "OpenCode checksum"));
    }
    tmp.persist(&target)?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_reuses_verified_bytes_and_repairs_corruption() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source");
        let pin = format!("{:x}", Sha256::digest(b"verified"));
        fs::write(&src, b"verified").unwrap();
        let exe = cached(&src, dir.path(), &pin).unwrap();
        fs::write(&src, b"invalid").unwrap();
        assert_eq!(cached(&src, dir.path(), &pin).unwrap(), exe);
        fs::write(&exe, b"broken").unwrap();
        assert!(cached(&src, dir.path(), &pin).is_err());
        fs::write(&src, b"verified").unwrap();
        assert!(matches_pin(&cached(&src, dir.path(), &pin).unwrap(), &pin));
        assert!(include_str!("../../scripts/prepare-opencode.mjs").contains(PIN));
    }
}

pub fn executable() -> Result<PathBuf, String> {
    let app = env::current_exe().map_err(|_| "missing")?;
    let bundled = app.parent().ok_or("missing")?.join("engine/opencode.exe");
    if bundled.is_file() {
        let _guard = PREPARE.lock().map_err(|_| "engine")?;
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            if let Ok(path) = cached(&bundled, Path::new(&local), PIN) {
                return Ok(path);
            }
        }
        // A full or read-only cache should not prevent offline startup.
        return matches_pin(&bundled, PIN).then_some(bundled).ok_or_else(|| "engine".into());
    }
    // Standalone development builds may only have the Desktop CLI installed.
    let desktop = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("missing")?)
        .join("Programs/ai.opencode.desktop/opencode-cli.exe");
    if desktop.is_file() {
        Ok(desktop)
    } else {
        Err("missing".into())
    }
}
