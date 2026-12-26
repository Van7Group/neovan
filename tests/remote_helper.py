# Checks src-tauri/src/remote.py the way the app talks to it. Needs Linux: python3 tests/remote_helper.py
import json, os, subprocess, sys, tempfile, time

source = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../src-tauri/src/remote.py"), encoding="utf-8").read()
BOOT = "import sys,json;exec(json.loads(sys.stdin.buffer.readline()))"
helper = subprocess.Popen([sys.executable, "-I", "-c", BOOT], stdin=subprocess.PIPE, stdout=subprocess.PIPE)


def ask(**request):
    helper.stdin.write((json.dumps(request, ensure_ascii=False) + "\n").encode())
    helper.stdin.flush()
    return json.loads(helper.stdout.readline())


helper.stdin.write((json.dumps(source) + "\n").encode())
with tempfile.TemporaryDirectory() as temp:
    temp = os.path.realpath(temp)
    root = temp + "/проект one"
    os.mkdir(root)
    os.mkdir(temp + "/outside")
    ident = ask(op="identity", root=root)["ok"]
    info = os.stat(root)
    assert ident == f"{info.st_dev}:{info.st_ino}"
    for bad in ["/", "relative", root + "/..", root + "/", root + "/none", ""]:
        assert "error" in ask(op="identity", root=bad), bad
    os.symlink(root, temp + "/link")
    assert "error" in ask(op="identity", root=temp + "/link")

    def act(tool, **action):
        return ask(op="act", root=root, id=ident, action={"tool": tool, **action})

    def ok(tool, **action):
        reply = act(tool, **action)
        assert "ok" in reply, reply
        return reply["ok"]

    path = "src/test.txt"
    os.umask(0o022)
    assert ok("read", path=path) is None
    ok("write", path=path, before=None, content="hello")
    assert "error" in act("write", path=path, before=None, content="overwrite")
    assert "error" in act("write", path=path, before="old", content="overwrite")
    os.chmod(root + "/" + path, 0o754)
    ok("write", path=path, before="hello", content="Привет\r\n")
    assert os.stat(root + "/" + path).st_mode & 0o777 == 0o754
    assert ok("read", path=path) == "Привет\r\n"
    assert ok("list", path=".") == "src/"
    assert os.listdir(root + "/src") == ["test.txt"], "no temporary file is left"
    ok("write", path="new.sh", before=None, content="x")
    assert os.stat(root + "/new.sh").st_mode & 0o777 == 0o644, "a server must be able to read a new file"
    ok("remove", path="new.sh", before="x")
    for bad in ["../outside/a", "/etc/passwd", ".git/config", ".env", "a/../../outside", "id_rsa", "x.pem", "a\nb"]:
        assert "error" in act("read", path=bad), bad
        assert "error" in act("write", path=bad, before=None, content="x"), bad
    os.symlink(temp + "/outside", root + "/away")
    assert "error" in act("write", path="away/a", before=None, content="x")
    assert "error" in act("remove", path=path, before="hello")
    # Long notes are read from either end, without half a letter at the edge.
    with open(root + "/STATE.md", "w", encoding="utf-8") as file:
        file.write("a" + "ж" * 131072 + "b")
    assert "error" in act("read", path="STATE.md")
    start, end = ok("peek", path="STATE.md", end=False), ok("peek", path="STATE.md", end=True)
    assert start.startswith("aжж") and end.endswith("жжb") and "\ufffd" not in start + end
    assert ok("peek", path="none.md", end=True) is None and "error" in act("peek", path=".env", end=False)
    os.remove(root + "/STATE.md")
    # Names that differ only in case are different files here.
    ok("write", path="src/Test.txt", before=None, content="other")
    ok("remove", path="src/Test.txt", before="other")
    open(root + "/.env", "w").write("привет=secret")
    os.mkdir(root + "/node_modules")
    open(root + "/node_modules/a.js", "w").write("привет")
    open(root + "/binary", "wb").write(b"\xff\x00")
    assert "error" in act("read", path="binary")
    assert ok("search", path=".", query="ПРИВ") == "src/test.txt\t1\tПривет"
    assert ok("search", path=".", query="absent") == "No matches"
    assert "error" in act("search", path=".", query=" ")
    assert ok("files") == "binary\nsrc/test.txt"
    out = ok("run", command="cat src/test.txt; pwd; exit 3")
    assert out.startswith("exit code: 3\n") and "Привет" in out and root in out, out
    assert "error" in act("run", command=" ")
    out = ok("check", command="seq 9000; exit 2")
    assert out.startswith("exit code: 2\n") and out.endswith("8999\n9000\n") and len(out) < 12100, len(out)

    # Git: the project is a part of a repository whose own programs must not start.
    assert ok("changes") is None
    sh = lambda *a: subprocess.run(["git", *a], cwd=temp, check=True, stdout=subprocess.DEVNULL)
    sh("init", "-q", "-b", "main")
    for key, value in [("user.name", "Test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false")]:
        sh("config", key, value)
    open(root + "/.gitignore", "w").write("node_modules\nbinary\n.env\naway\n")
    open(root + "/[x].txt", "w").write("one\n")
    listed = lambda: [(f["path"], f["state"]) for f in json.loads(ok("changes"))["files"]]
    assert listed() == [(".gitignore", "new"), ("[x].txt", "new"), ("src/test.txt", "new")], listed()
    assert ok("commit", message="First\n\nMore", paths=[".gitignore", "[x].txt", "src/test.txt"])
    open(root + "/id_rsa", "w").write("x")
    assert [f["path"] for f in json.loads(ok("changes"))["files"] if f["secret"]] == ["id_rsa"]
    os.unlink(root + "/id_rsa")
    for key in ["filter.bad.clean", "filter.bad.process", "core.fsmonitor"]:
        sh("config", key, "touch '%s/started'; cat" % temp)
    sh("config", "filter.bad.required", "true")
    open(temp + "/.git/info/attributes", "w").write("* filter=bad\n")
    open(root + "/[x].txt", "w").write("two\n")
    os.unlink(root + "/src/test.txt")
    assert listed() == [("[x].txt", "changed"), ("src/test.txt", "deleted")], listed()
    assert ok("original", path="[x].txt") == "one\n" and ok("original", path="none") is None
    assert not os.path.exists(temp + "/started")
    for key in ["filter.bad.clean", "filter.bad.process", "core.fsmonitor", "filter.bad.required"]:
        sh("config", "--unset", key)
    assert ok("commit", message="Second", paths=["src/test.txt"])
    assert listed() == [("[x].txt", "changed")] and json.loads(ok("changes"))["branch"] == "main"
    for bad in ["../outside/a", "/etc/passwd", ""]:
        assert "error" in act("original", path=bad) and "error" in act("commit", message="x", paths=[bad]), bad
    assert "error" in act("original", path=".env") and "error" in act("commit", message=" ", paths=["[x].txt"])

    inside = lambda p: ask(op="inside", root=root, id=ident, path=p).get("ok")
    assert inside(root + "/src/new/file") is True and inside(root + "/src/test.txt") is True
    for bad in [root + "/away/a", temp + "/outside/a", root + "/../outside/a", "src/a", root + "2/a"]:
        assert inside(bad) is False, bad

    guide = lambda: ask(op="guidance", root=root, id=ident)["ok"]
    assert guide() == [[root + "/AGENTS.md"], []], "a file written later is still found"
    open(root + "/CLAUDE.md", "w").write("x")
    os.makedirs(root + "/.claude/skills")
    os.makedirs(temp + "/outside/skills")
    os.symlink(temp + "/outside", root + "/.agents")
    assert guide() == [[root + "/CLAUDE.md"], [root + "/.claude/skills"]]
    os.symlink(temp + "/outside/a", root + "/AGENTS.md")
    assert guide() == [[root + "/CLAUDE.md"], [root + "/.claude/skills"]]

    assert ask(op="folders", path=temp)["ok"] == ["outside", "проект one"]
    assert "error" in ask(op="folders", path=temp + "/none")
    assert "error" in ask(op="nonsense")
    # The state of the server is looked at without a granted folder.
    state = ask(op="health")["ok"]
    assert 0 < state["memory"]["free"] <= state["memory"]["total"] and state["cores"] > 0 and state["uptime"] > 0
    assert any(d["path"] == "/" for d in state["disks"]) or not any(line.startswith("/dev/") and line.split()[1] == "/" for line in open("/proc/mounts"))
    assert all(0 <= d["percent"] <= 100 and 0 <= d["files"] <= 100 and d["free"] <= d["total"] for d in state["disks"])
    assert state["failed"] is None or isinstance(state["failed"], list)
    assert state["containers"] is None or isinstance(state["containers"], list)
    # A replaced folder does not inherit access.
    os.rename(root, temp + "/old")
    os.mkdir(root)
    assert "error" in act("list", path=".")
    assert "error" in ask(op="guidance", root=root, id=ident)
# A check stops, with everything it started, when the app hangs up.
with tempfile.TemporaryDirectory() as temp:
    root = os.path.realpath(temp)
    ident = ask(op="identity", root=root)["ok"]
    helper.stdin.write(json.dumps({"op": "act", "root": root, "id": ident, "action": {"tool": "check", "command": "sleep 2; touch late", "id": "x"}}).encode() + b"\n")
    helper.stdin.flush()
    time.sleep(0.5)
    helper.stdin.close()
    assert helper.wait(5) == 0
    time.sleep(2.2)
    assert not os.path.exists(root + "/late")
assert helper.wait(5) == 0
print("ok")
