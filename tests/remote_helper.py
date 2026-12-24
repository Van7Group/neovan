# Checks src-tauri/src/remote.py the way the app talks to it. Needs Linux: python3 tests/remote_helper.py
import json, os, subprocess, sys, tempfile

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
    # A replaced folder does not inherit access.
    os.rename(root, temp + "/old")
    os.mkdir(root)
    assert "error" in act("list", path=".")
    assert "error" in ask(op="guidance", root=root, id=ident)
helper.stdin.close()
assert helper.wait(5) == 0
print("ok")
