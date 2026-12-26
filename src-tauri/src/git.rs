use serde_json::json;
use std::{
    env, fs,
    io::{self, Read, Seek, Write},
    path::{Component, Path},
    process::{Command, Stdio},
    time::Duration,
};

// Changes of a project under git. Looking at them must not start programs named by the
// repository itself, so its monitors and filters are switched off. A commit is made by the
// user's own click and runs the hooks of the repository, as in any other git client.
// The same rules for a server folder are in remote.py.
const SHOWN: usize = 500;
const TEXT: usize = 128 * 1024;

fn failed(text: impl Into<String>) -> io::Error { io::Error::other(text.into()) }

struct Said { ok: bool, out: Vec<u8>, err: String }

fn git(root: &Path, args: &[&str], input: &[u8], limit: u64) -> io::Result<Said> { ask(root, args, input, limit, true) }

// `look` is off only for a commit: its hooks may use the network as in any other client.
fn ask(root: &Path, args: &[&str], input: &[u8], limit: u64, look: bool) -> io::Result<Said> {
    let (mut out, mut err, mut stdin) = (tempfile::tempfile()?, tempfile::tempfile()?, tempfile::tempfile()?);
    stdin.write_all(input)?;
    stdin.rewind()?;
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    for (key, _) in env::vars_os().filter(|(k, _)| k.to_string_lossy().to_ascii_uppercase().starts_with("GIT_")) { cmd.env_remove(key); }
    // A repository without all of its objects would fetch them with a program it names itself.
    if look { cmd.env("GIT_NO_LAZY_FETCH", "1").env("GIT_ALLOW_PROTOCOL", ""); }
    let child = cmd.current_dir(root).args(args)
        .env("LC_ALL", "C").env("GIT_TERMINAL_PROMPT", "0").env("GIT_LITERAL_PATHSPECS", "1").env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(stdin).stdout(Stdio::from(out.try_clone()?)).stderr(Stdio::from(err.try_clone()?)).spawn()
        .map_err(|e| if e.kind() == io::ErrorKind::NotFound { failed("git_missing") } else { e })?;
    let status = crate::project::finish(child, &out, Duration::from_secs(90), limit)?;
    let (mut data, mut words) = (Vec::new(), Vec::new());
    out.rewind()?;
    out.read_to_end(&mut data)?;
    err.rewind()?;
    err.take(4000).read_to_end(&mut words)?;
    Ok(Said { ok: status.success(), out: data, err: String::from_utf8_lossy(&words).trim().to_owned() })
}

fn line(said: &Said) -> String { String::from_utf8_lossy(&said.out).trim_end_matches(['\r', '\n']).to_owned() }

// Settings that keep the repository from starting its own programs while it is only looked at.
fn quiet(root: &Path) -> io::Result<Vec<String>> {
    let mut args = vec!["-c".to_owned(), "core.fsmonitor=false".to_owned()];
    let found = git(root, &["config", "--includes", "--name-only", "-z", "--get-regexp", r"^filter\..*\.(clean|smudge|process|required)$"], &[], 1 << 20)?;
    for name in String::from_utf8_lossy(&found.out).split('\0').filter(|n| !n.is_empty()) {
        // "=" would end the name early, and such a filter could not be switched off.
        if name.contains('=') { return Err(failed("git_filter")); }
        args.extend(["-c".to_owned(), format!("{name}={}", if name.ends_with(".required") { "false" } else { "" })]);
    }
    Ok(args)
}

fn state(code: &str, there: bool) -> &'static str {
    match code {
        "??" => "new",
        "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU" => "conflict",
        _ if !there => "deleted",
        _ if code.starts_with('A') => "new",
        _ => "changed",
    }
}

// None when the folder is not under git.
pub fn changes(root: &Path) -> io::Result<Option<String>> {
    let top = git(root, &["rev-parse", "--show-prefix"], &[], 1 << 20)?;
    if !top.ok {
        return if top.err.contains("not a git repository") { Ok(None) } else { Err(failed(top.err)) };
    }
    let prefix = line(&top);
    let head = git(root, &["symbolic-ref", "--short", "-q", "HEAD"], &[], 1 << 20)?;
    let branch = if head.ok { line(&head) } else { line(&git(root, &["rev-parse", "--short", "HEAD"], &[], 1 << 20)?) };
    let quiet = quiet(root)?;
    let mut args: Vec<&str> = quiet.iter().map(String::as_str).collect();
    args.extend(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "--no-renames", "--", "."]);
    let said = git(root, &args, &[], 8 << 20)?;
    if !said.ok { return Err(failed(said.err)); }
    let (mut files, mut more) = (Vec::new(), 0);
    for entry in said.out.split(|b| *b == 0).filter(|e| e.len() > 3) {
        let (Ok(code), Ok(path)) = (std::str::from_utf8(&entry[..2]), std::str::from_utf8(&entry[3..])) else { more += 1; continue };
        let Some(path) = path.strip_prefix(prefix.as_str()).filter(|p| !p.is_empty() && !p.ends_with('/')) else { continue };
        if files.len() == SHOWN { more += 1; continue; }
        files.push(json!({"path":path,"state":state(code, fs::symlink_metadata(root.join(path)).is_ok()),
            "secret":!path.split('/').all(crate::project::allowed)}));
    }
    Ok(Some(json!({"branch":branch,"files":files,"more":more}).to_string()))
}

fn plain(path: &str) -> bool {
    !path.is_empty() && !path.contains('\0') && Path::new(path).components().all(|c| matches!(c, Component::Normal(_)))
}

// The committed text of a file, None when the last commit does not have it.
pub fn original(root: &Path, path: &str) -> io::Result<Option<String>> {
    if !plain(path) || !path.split(['/', '\\']).all(crate::project::allowed) { return Err(failed("Restricted name")); }
    let said = git(root, &["cat-file", "blob", &format!("HEAD:./{path}")], &[], 8 << 20)?;
    if !said.ok { return Ok(None); }
    if said.out.len() > TEXT || said.out.contains(&0) { return Err(failed("Expected UTF-8 text up to 128 KiB")); }
    String::from_utf8(said.out).map(Some).map_err(|_| failed("Expected UTF-8 text up to 128 KiB"))
}

// Commits exactly the chosen files, whatever else is staged.
pub fn commit(root: &Path, message: &str, paths: &[String]) -> io::Result<String> {
    if message.trim().is_empty() || message.len() > 10_000 || message.contains('\0') { return Err(failed("Invalid message")); }
    if paths.is_empty() || paths.len() > SHOWN || !paths.iter().all(|p| plain(p)) { return Err(failed("Invalid files")); }
    let list = paths.join("\0");
    let message = format!("--message={}", message.trim());
    for args in [&["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"][..],
        &["commit", "--quiet", "--only", &message, "--pathspec-from-file=-", "--pathspec-file-nul"]] {
        let said = ask(root, args, list.as_bytes(), 8 << 20, false)?;
        if !said.ok {
            // Some hooks and git itself explain a refusal on the ordinary output.
            let text = if said.err.is_empty() { String::from_utf8_lossy(&said.out).trim().chars().take(4000).collect() } else { said.err };
            return Err(failed(text));
        }
    }
    Ok(line(&git(root, &["rev-parse", "--short", "HEAD"], &[], 1 << 20)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn sh(root: &Path, args: &[&str]) { let said = git(root, args, &[], 1 << 20).unwrap(); assert!(said.ok, "{}", said.err); }

    fn list(root: &Path) -> Vec<(String, String)> {
        let all: Value = serde_json::from_str(&changes(root).unwrap().unwrap()).unwrap();
        assert_eq!(all["branch"], "main");
        all["files"].as_array().unwrap().iter()
            .map(|f| (f["path"].as_str().unwrap().to_owned(), f["state"].as_str().unwrap().to_owned())).collect()
    }

    #[test]
    fn changes_are_listed_and_only_chosen_files_are_committed() {
        let dir = tempfile::tempdir().unwrap();
        let top = dunce::canonicalize(dir.path()).unwrap();
        assert_eq!(changes(&top).unwrap(), None);
        sh(&top, &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "Test"), ("user.email", "test@example.com"), ("core.autocrlf", "false"), ("commit.gpgsign", "false")] {
            sh(&top, &["config", key, value]);
        }
        // The project may be a part of a larger repository.
        let root = top.join("мой app");
        fs::create_dir(&root).unwrap();
        for name in ["a.txt", "gone.txt", "[x].txt"] { fs::write(root.join(name), "one\n").unwrap(); }
        fs::write(top.join("outside.txt"), "x").unwrap();
        let one = |name: &str, state: &str| (name.to_owned(), state.to_owned());
        assert_eq!(list(&root), [one("[x].txt", "new"), one("a.txt", "new"), one("gone.txt", "new")]);
        assert_eq!(original(&root, "a.txt").unwrap(), None);
        let names = |all: &[&str]| all.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(!commit(&root, "First\n\nMore", &names(&["a.txt", "gone.txt", "[x].txt"])).unwrap().is_empty());

        fs::write(root.join("a.txt"), "two\n").unwrap();
        fs::remove_file(root.join("gone.txt")).unwrap();
        fs::write(root.join("new.txt"), "new").unwrap();
        assert_eq!(list(&root), [one("a.txt", "changed"), one("gone.txt", "deleted"), one("new.txt", "new")]);
        assert_eq!(original(&root, "a.txt").unwrap().as_deref(), Some("one\n"));
        sh(&root, &["add", "a.txt"]);
        commit(&root, "Second", &names(&["gone.txt", "new.txt"])).unwrap();
        assert_eq!(list(&root), [one("a.txt", "changed")]);

        for bad in ["../outside.txt", "/etc/passwd", ""] {
            assert!(original(&root, bad).is_err() && commit(&root, "x", &names(&[bad])).is_err(), "{bad}");
        }
        assert!(original(&root, ".env").is_err());
        assert!(commit(&root, " ", &names(&["a.txt"])).is_err() && commit(&root, "x", &[]).is_err());
    }

    #[test]
    fn looking_starts_no_programs_of_the_repository() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        sh(&root, &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "Test"), ("user.email", "test@example.invalid")] { sh(&root, &["config", key, value]); }
        fs::write(root.join("a.txt"), "one\n").unwrap();
        sh(&root, &["add", "a.txt"]);
        fs::write(root.join(".gitattributes"), "* filter=bad\n").unwrap();
        for key in ["filter.bad.clean", "filter.bad.process", "core.fsmonitor"] { sh(&root, &["config", key, "echo x > started; cat"]); }
        sh(&root, &["config", "filter.bad.required", "true"]);
        fs::write(root.join("a.txt"), "two\n").unwrap();
        assert_eq!(list(&root).len(), 2);
        assert!(!root.join("started").exists());
        // Without its objects a partial clone would ask a program named in its settings for them.
        sh(&root, &["config", "filter.bad.required", "false"]);
        fs::remove_file(root.join(".gitattributes")).unwrap();
        for key in ["filter.bad.clean", "filter.bad.process", "core.fsmonitor"] { sh(&root, &["config", "--unset", key]); }
        commit(&root, "First", &["a.txt".into()]).unwrap();
        for (key, value) in [("core.repositoryformatversion", "1"), ("extensions.partialClone", "origin"), ("remote.origin.url", "."),
            ("remote.origin.promisor", "true"), ("remote.origin.uploadpack", "echo x > started; false")] { sh(&root, &["config", key, value]); }
        let id = line(&git(&root, &["rev-parse", "HEAD:a.txt"], &[], 1 << 20).unwrap());
        let object = root.join(".git").join("objects").join(&id[..2]).join(&id[2..]);
        fs::set_permissions(&object, { let mut p = fs::metadata(&object).unwrap().permissions(); #[allow(clippy::permissions_set_readonly_false)] p.set_readonly(false); p }).unwrap();
        fs::remove_file(&object).unwrap();
        let _ = original(&root, "a.txt");
        assert!(!root.join("started").exists());
        // The trap itself works: the same question without the guard starts the program.
        let _ = ask(&root, &["cat-file", "blob", "HEAD:./a.txt"], &[], 1 << 20, false);
        assert!(root.join("started").exists());
    }
}
