# File access inside one granted folder of a server. The app sends this text over ssh and
# nothing is installed. One JSON request per line, one JSON answer per line.
# The rules are the same as in project.rs.
import json, os, signal, stat, subprocess, sys, tempfile, time

LIMIT = 128 * 1024
SKIPPED = {"node_modules", "target", "dist", ".venv", "venv", "__pycache__"}
SECRET = {".git", ".ssh", ".aws", ".npmrc", ".netrc", "id_rsa", "id_ed25519"}


class Refused(Exception):
    pass


def allowed(name):
    low = name.lower()
    return bool(name) and name not in (".", "..") and "/" not in name and all(ord(c) > 31 and ord(c) != 127 for c in name) \
        and low not in SECRET and not low.startswith(".env") and not low.endswith((".pem", ".key"))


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


def run(root, command):
    if not command.strip() or len(command) > 8192 or "\0" in command:
        raise Refused("Invalid command")
    shell = "/bin/bash" if os.path.exists("/bin/bash") else "/bin/sh"
    with tempfile.TemporaryFile() as log:
        child = subprocess.Popen([shell, "-c", command], cwd=root, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
        until = time.monotonic() + 90
        while child.poll() is None:
            if time.monotonic() > until or os.fstat(log.fileno()).st_size > 4194304:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
                raise Refused("Command exceeded time or output limit")
            time.sleep(0.05)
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


def act(root, action):
    tool = action["tool"]
    if tool == "list":
        return listing(root, action["path"])
    if tool == "read":
        try:
            return read_text(resolve(root, action["path"]))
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
    raise Refused("Unknown action")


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
