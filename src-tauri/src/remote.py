# File access inside one granted folder of a server. The app sends this text over ssh and
# nothing is installed. One JSON request per line, one JSON answer per line.
# The rules are the same as in project.rs.
import codecs, fcntl, json, os, re, select, shutil, signal, stat, subprocess, sys, tempfile, time

LIMIT = 128 * 1024
SKIPPED = {"node_modules", "target", "dist", ".venv", "venv", "__pycache__"}
SECRET = {".git", ".ssh", ".aws", ".npmrc", ".netrc", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", ".git-credentials", ".pgpass"}


class Refused(Exception):
    pass


def allowed(name):
    low = name.lower()
    return bool(name) and name not in (".", "..") and "/" not in name and all(ord(c) > 31 and ord(c) != 127 for c in name) \
        and low not in SECRET and not low.startswith(".env") and not low.endswith((".pem", ".key", ".ppk", ".pfx", ".p12", ".kdbx"))


def identity(root):
    if not root.startswith("/") or root == "/" or os.path.realpath(root) != root or not os.path.isdir(root):
        raise Refused("Project directory changed")
    info = os.stat(root)
    return "%d:%d" % (info.st_dev, info.st_ino)


def within(root, path):
    return path == root or path.startswith(root + "/")


def resolve(root, rel, create=False):
    if rel.startswith("/"):
        raise Refused("Invalid relative path")
    parts = [p for p in rel.split("/") if p not in ("", ".")]
    if not all(allowed(name) for name in parts):
        raise Refused("Restricted name")
    path = root
    for at, name in enumerate(parts):
        path += "/" + name
        try:
            info = os.lstat(path)
        except FileNotFoundError:
            if at + 1 < len(parts):
                if not create:
                    raise
                os.mkdir(path)
            continue
        if stat.S_ISLNK(info.st_mode):
            raise Refused("Links are not supported")
    return path


def read_text(path):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise Refused("Expected a file")
    with open(path, "rb") as file:
        data = file.read(LIMIT + 1)
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        text = "\0"
    if len(data) > LIMIT or "\0" in text:
        raise Refused("Expected UTF-8 text up to 128 KiB")
    return text


def peek(path, end):
    # The start or the end of notes that may be too long. Whole letters only.
    if not stat.S_ISREG(os.stat(path).st_mode):
        raise Refused("Expected a file")
    with open(path, "rb") as file:
        size = os.fstat(file.fileno()).st_size
        file.seek(max(0, size - LIMIT) if end else 0)
        data = file.read(LIMIT)
    while end and size > LIMIT and data and data[0] & 0xC0 == 0x80:
        data = data[1:]
    text = codecs.getincrementaldecoder("utf-8")("replace").decode(data)
    if "\0" in text or "\ufffd" in text and b"\xef\xbf\xbd" not in data:
        raise Refused("Expected UTF-8 text")
    return text


def walk(start, visit):
    # Files in name order until visit returns False. True means it stopped early.
    until = time.monotonic() + 10
    pending = [start]
    while pending:
        if time.monotonic() > until:
            return True
        path = pending.pop()
        try:
            info = os.lstat(path)
            if stat.S_ISDIR(info.st_mode):
                names = [n for n in os.listdir(path) if allowed(n) and n not in SKIPPED]
                pending.extend(path + "/" + n for n in sorted(names, reverse=True))
                continue
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode) and not visit(path, info):
            return True
    return False


def search(root, start, query):
    query = query.strip().lower()
    if not query or len(query) > 500:
        raise Refused("Invalid search text")
    found = []

    def visit(path, info):
        if info.st_size > 1048576:
            return True
        try:
            with open(path, "rb") as file:
                text = file.read().decode("utf-8")
        except (OSError, UnicodeDecodeError):
            return True
        if "\0" in text:
            return True
        for number, line in enumerate(text.split("\n"), 1):
            if query in line.lower():
                if len(found) == 200:
                    return False
                found.append("%s\t%d\t%s" % (path[len(root) + 1:], number, line.strip()[:300]))
        return True

    cut = walk(start, visit)
    return "\n".join((found or ["No matches"]) + (["[truncated]"] if cut else []))


def write(root, path, before, content):
    if len(content.encode()) > LIMIT or "\0" in content:
        raise Refused("Invalid file content")
    file = resolve(root, path, before is None)
    if file == root:
        raise Refused("Expected a file")
    handle, temp = tempfile.mkstemp(dir=os.path.dirname(file))
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(content.encode())
            out.flush()
            os.fsync(out.fileno())
        if read_text(file) != before:
            raise Refused("File changed since preview")
        if before is None:
            mask = os.umask(0)
            os.umask(mask)
            os.chmod(temp, 0o666 & ~mask)
            os.link(temp, file)  # fails when the file has appeared meanwhile
        else:
            info = os.stat(file)
            if not info.st_mode & 0o222:
                raise Refused("Read only")
            # The owner stays too, or a service could lose access to its own file.
            if (info.st_uid, info.st_gid) != (os.geteuid(), os.getegid()):
                os.chown(temp, info.st_uid, info.st_gid)
            os.chmod(temp, stat.S_IMODE(info.st_mode))
            os.replace(temp, file)
    finally:
        try:
            os.unlink(temp)
        except FileNotFoundError:
            pass
    return "Saved"


def remove(root, path, before):
    file = resolve(root, path)
    if read_text(file) != before:
        raise Refused("File changed since preview")
    if not os.stat(file).st_mode & 0o222:
        raise Refused("Read only")
    os.unlink(file)
    return "Removed"


# `check` is the long run of the project's tests: the end of its output counts, and it
# ends when the app hangs up.
def run(root, command, check=False):
    if not command.strip() or len(command) > 8192 or "\0" in command:
        raise Refused("Invalid command")
    shell = "/bin/bash" if os.path.exists("/bin/bash") else "/bin/sh"
    with tempfile.TemporaryFile() as log:
        child = subprocess.Popen([shell, "-c", command], cwd=root, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
        until = time.monotonic() + (600 if check else 90)
        size = 67108864 if check else 4194304
        while child.poll() is None:
            gone = check and select.select([sys.stdin], [], [], 0)[0]
            if gone or time.monotonic() > until or os.fstat(log.fileno()).st_size > size:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
                raise Refused("Command exceeded time or output limit")
            time.sleep(0.05)
        if check:
            log.seek(max(0, os.fstat(log.fileno()).st_size - 12000))
            return "exit code: %d\n%s" % (child.returncode, log.read(12000).decode("utf-8", "replace"))
        log.seek(0)
        data = log.read(32769)
    return "exit code: %d\n%s%s" % (child.returncode, data[:32768].decode("utf-8", "replace"), "\n[truncated]" if len(data) > 32768 else "")


def listing(root, path):
    names = []
    with os.scandir(resolve(root, path)) as items:
        for item in items:
            if not allowed(item.name) or item.name in ("node_modules", "target") or item.is_symlink():
                continue
            names.append(item.name + "/" if item.is_dir() else item.name)
            if len(names) >= 500:
                break
    return "\n".join(sorted(names))


def git(root, args, data=b"", limit=8 << 20, look=True):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(LC_ALL="C", GIT_TERMINAL_PROMPT="0", GIT_LITERAL_PATHSPECS="1", GIT_OPTIONAL_LOCKS="0")
    if look:
        # A repository without all of its objects would fetch them with a program it names itself.
        env.update(GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="")
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err, tempfile.TemporaryFile() as given:
        given.write(data)
        given.seek(0)
        try:
            child = subprocess.Popen(["git"] + args, cwd=root, env=env, stdin=given, stdout=out, stderr=err, start_new_session=True)
        except FileNotFoundError:
            raise Refused("git_missing")
        until = time.monotonic() + 90
        while child.poll() is None:
            if time.monotonic() > until or os.fstat(out.fileno()).st_size > limit:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
                raise Refused("Command exceeded time or output limit")
            time.sleep(0.01)
        out.seek(0)
        err.seek(0)
        return child.returncode == 0, out.read(), err.read(4000).decode("utf-8", "replace").strip()


def quiet(root):
    # Looking at changes must not start programs named by the repository itself.
    args = ["-c", "core.fsmonitor=false"]
    names = git(root, ["config", "--includes", "--name-only", "-z", "--get-regexp", r"^filter\..*\.(clean|smudge|process|required)$"])[1]
    for name in names.decode("utf-8", "replace").split("\0"):
        if "=" in name:
            raise Refused("git_filter")
        if name:
            args += ["-c", name + ("=false" if name.endswith(".required") else "=")]
    return args


def changes(root):
    good, out, err = git(root, ["rev-parse", "--show-prefix"])
    if not good:
        if "not a git repository" in err:
            return None
        raise Refused(err)
    prefix = out.decode().rstrip("\n")
    good, out, _ = git(root, ["symbolic-ref", "--short", "-q", "HEAD"])
    branch = (out if good else git(root, ["rev-parse", "--short", "HEAD"])[1]).decode().strip()
    good, out, err = git(root, quiet(root) + ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "--no-renames", "--", "."])
    if not good:
        raise Refused(err)
    files, more = [], 0
    for entry in out.split(b"\0"):
        if len(entry) <= 3:
            continue
        try:
            code, path = entry[:2].decode(), entry[3:].decode()
        except UnicodeDecodeError:
            more += 1
            continue
        if not path.startswith(prefix) or path == prefix or path.endswith("/"):
            continue
        if len(files) == 500:
            more += 1
            continue
        path = path[len(prefix):]
        if code == "??":
            state = "new"
        elif code in ("DD", "AU", "UD", "UA", "DU", "AA", "UU"):
            state = "conflict"
        elif not os.path.lexists(root + "/" + path):
            state = "deleted"
        else:
            state = "new" if code[0] == "A" else "changed"
        files.append({"path": path, "state": state, "secret": not all(allowed(p) for p in path.split("/"))})
    return json.dumps({"branch": branch, "files": files, "more": more})


def plain(path):
    return bool(path) and "\0" not in path and not path.startswith("/") and all(p not in ("", ".", "..") for p in path.split("/"))


def original(root, path):
    if not plain(path) or not all(allowed(p) for p in path.split("/")):
        raise Refused("Restricted name")
    good, out, _ = git(root, ["cat-file", "blob", "HEAD:./" + path])
    if not good:
        return None
    try:
        text = out.decode("utf-8")
    except UnicodeDecodeError:
        text = "\0"
    if len(out) > LIMIT or "\0" in text:
        raise Refused("Expected UTF-8 text up to 128 KiB")
    return text


def commit(root, message, paths):
    if not message.strip() or len(message.encode()) > 10000 or "\0" in message:
        raise Refused("Invalid message")
    if not paths or len(paths) > 500 or not all(plain(p) for p in paths):
        raise Refused("Invalid files")
    names = "\0".join(paths).encode()
    listed = ["--pathspec-from-file=-", "--pathspec-file-nul"]
    for args in (["add", "-A"] + listed, ["commit", "--quiet", "--only", "--message=" + message.strip()] + listed):
        good, out, err = git(root, args, names, look=False)
        if not good:
            raise Refused(err or out.decode("utf-8", "replace").strip()[:4000])
    return git(root, ["rev-parse", "--short", "HEAD"])[1].decode().strip()


def act(root, action):
    tool = action["tool"]
    if tool == "list":
        return listing(root, action["path"])
    if tool == "read":
        try:
            return read_text(resolve(root, action["path"]))
        except FileNotFoundError:
            return None
    if tool == "peek":
        try:
            return peek(resolve(root, action["path"]), action["end"])
        except FileNotFoundError:
            return None
    if tool == "search":
        return search(root, resolve(root, action["path"]), action["query"])
    if tool == "files":
        found = []
        walk(root, lambda path, _: found.append(path[len(root) + 1:]) or len(found) < 20000)
        return "\n".join(found)
    if tool == "write":
        return write(root, action["path"], action["before"], action["content"])
    if tool == "remove":
        return remove(root, action["path"], action["before"])
    if tool == "run":
        return run(root, action["command"])
    if tool == "check":
        return run(root, action["command"], True)
    if tool == "changes":
        return changes(root)
    if tool == "original":
        return original(root, action["path"])
    if tool == "commit":
        return commit(root, action["message"], action["paths"])
    raise Refused("Unknown action")


def alive(path):
    # A run holds the lock of its folder for as long as it lives.
    try:
        with open(path + "/lock") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return False
    except FileNotFoundError:
        return False
    except BlockingIOError:
        return True


def away(root, ask):
    # Tasks that go on without the user's computer, see away.py. Their records stay for two weeks.
    top = os.path.expanduser("~/.neovan/runs")
    if not re.fullmatch("[0-9a-f-]{36}", ask["run"]):
        raise Refused("Unknown run")
    path, op = top + "/" + ask["run"], ask["op"]
    if op == "away_start":
        os.makedirs(top, mode=0o700, exist_ok=True)
        os.chmod(top, 0o700)
        running = 0
        for name in os.listdir(top):
            old = top + "/" + name
            if alive(old):
                running += 1
            elif time.time() - os.lstat(old).st_mtime > 14 * 86400:
                shutil.rmtree(old, ignore_errors=True)
        # The answer to the first request may have been lost on the way.
        if os.path.isdir(path):
            return True
        if running >= 3:
            raise Refused("away_busy")
        os.mkdir(path, 0o700)
        for name, text in (("job.json", json.dumps({**ask["job"], "root": root})), ("run.py", ask["runner"]), ("events.jsonl", "")):
            with open(os.open(path + "/" + name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:
                file.write(text)
        with open(path + "/lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            subprocess.Popen([sys.executable, "-I", path + "/run.py", path], cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, start_new_session=True, pass_fds=[lock.fileno()])
        return True
    try:
        with open(path + "/job.json", encoding="utf-8") as file:
            mine = json.load(file)["root"] == root
    except FileNotFoundError:
        mine = False
    if not mine:
        raise Refused("away_gone")
    if op == "away_stop":
        open(path + "/stop", "w").close()
        return True
    # Whole lines only. Asked before reading, so the last words of a run are never missed.
    living = alive(path)
    with open(path + "/events.jsonl", "rb") as file:
        file.seek(ask["from"])
        data = file.read(1 << 19)
        if b"\n" not in data:
            data += file.readline(1 << 22)
    data = data[:data.rfind(b"\n") + 1]
    return {"lines": data.decode("utf-8", "replace"), "next": ask["from"] + len(data), "alive": living}


def said(*args):
    # A short look with a tool of the server. None when it is missing, fails or takes long.
    try:
        done = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=8, env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LC_ALL": "C"})
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout.decode("utf-8", "replace").splitlines() if done.returncode == 0 else None


def disks(mounts):
    # Real disks only: the rest is memory, or images that are always full.
    found, seen = [], set()
    for line in mounts:
        device, path, kind = (line.split() + ["", "", ""])[:3]
        if not device.startswith("/dev/") or device in seen or kind in ("squashfs", "iso9660", "erofs"):
            continue
        path = re.sub(r"\\([0-7]{3})", lambda code: chr(int(code.group(1), 8)), path)
        try:
            info = os.statvfs(path)
        except OSError:
            continue
        seen.add(device)
        used, free = info.f_blocks - info.f_bfree, info.f_bavail
        if used + free:
            found.append({"path": path, "total": info.f_blocks * info.f_frsize, "free": free * info.f_frsize,
                "percent": -(-used * 100 // (used + free)),
                "files": (info.f_files - info.f_ffree) * 100 // info.f_files if info.f_files else 0})
    return found[:20]


def health():
    # Only looks. Names of services and containers, never their settings or logs.
    with open("/proc/mounts", encoding="utf-8", errors="replace") as file:
        mounts = file.readlines()
    with open("/proc/meminfo") as file:
        memory = {line.split(":")[0]: int(line.split()[1]) * 1024 for line in file if len(line.split()) > 1}
    with open("/proc/uptime") as file:
        uptime = int(float(file.read().split()[0]))
    units = said("systemctl", "list-units", "--state=failed", "--plain", "--no-legend", "--no-pager")
    boxes = said("docker", "ps", "-a", "--format", "{{.Names}}\t{{.State}}\t{{.Status}}")
    ill = None
    if boxes is not None:
        ill = []
        for line in boxes:
            name, state, status = (line.split("\t") + ["", ""])[:3]
            if state in ("restarting", "dead") or "(unhealthy)" in status:
                ill.append({"name": name[:100], "state": "unhealthy" if "(unhealthy)" in status else state})
    return {"disks": disks(mounts), "memory": {"total": memory.get("MemTotal", 0), "free": memory.get("MemAvailable", 0)},
        "load": os.getloadavg()[1], "cores": os.cpu_count() or 1, "uptime": uptime,
        "failed": None if units is None else [line.split()[0][:100] for line in units if line.strip()][:50],
        "containers": ill and ill[:50], "restart": os.path.exists("/var/run/reboot-required")}


def guidance(root):
    # The project's own rules and skills, only when they really lie in the folder.
    inside = lambda path: within(root, os.path.realpath(path))
    agents, claude = root + "/AGENTS.md", root + "/CLAUDE.md"
    if os.path.isfile(agents) and inside(agents):
        rules = [agents]
    elif os.path.isfile(claude) and inside(claude):
        rules = [claude]
    else:
        # Without any rules the usual name is passed, so a file written later is found.
        rules = [] if os.path.lexists(agents) else [agents]
    skills = [root + "/" + name + "/skills" for name in (".claude", ".agents", ".opencode")]
    return [rules, [path for path in skills if os.path.isdir(path) and inside(path)]]


def answer(ask):
    op = ask["op"]
    if op == "health":
        return health()
    if op == "identity":
        return identity(ask["root"])
    if op == "folders":
        path = os.path.realpath(ask["path"])
        with os.scandir(path) as items:
            return sorted(i.name for i in items if i.is_dir(follow_symlinks=False) and allowed(i.name))[:2000]
    root = ask["root"]
    if op == "inside":
        path = ask["path"]
        return within(root, path) and ".." not in path.split("/") and within(root, os.path.realpath(path))
    if identity(root) != ask["id"]:
        raise Refused("Project directory changed")
    if op == "act":
        return act(root, ask["action"])
    if op in ("away_start", "away_read", "away_stop"):
        return away(root, ask)
    if op == "guidance":
        return guidance(root)
    raise Refused("Unknown request")


for line in sys.stdin.buffer:
    try:
        reply = {"ok": answer(json.loads(line))}
    except Refused as error:
        reply = {"error": str(error)}
    except OSError as error:
        reply = {"error": error.strerror or "File error"}
    except Exception as error:
        reply = {"error": type(error).__name__}
    sys.stdout.write(json.dumps(reply) + "\n")
    sys.stdout.flush()
