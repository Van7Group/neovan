use std::{env, path::PathBuf};

pub fn executable() -> Result<PathBuf, String> {
    let app = env::current_exe().map_err(|_| "missing")?;
    let bundled = app.parent().ok_or("missing")?.join("engine/opencode.exe");
    if bundled.is_file() {
        return Ok(bundled);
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
