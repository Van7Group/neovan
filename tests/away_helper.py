# Checks src-tauri/src/away.py with an engine that only pretends. The first part runs
# anywhere, the rest needs Linux: python3 tests/away_helper.py
import json, os, stat, subprocess, sys, tempfile, time, uuid

source = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../src-tauri/src/")
text = {name: open(source + name, encoding="utf-8").read().replace("\r", "") for name in ("remote.py", "away.py", "remote.sh")}


class Clock:
    # Time that passes only when the runner sleeps.
    def __init__(self): self.now = 1e9
    def time(self): return self.now
    monotonic = time
    def sleep(self, seconds): self.now += seconds


def led(script, hours=1, models=("a", "b"), held={}):
    """Runs the runner without an engine. script(module, model, clock) stands for one attempt. Returns the end, the calls and the events."""
    with tempfile.TemporaryDirectory() as folder:
        with open(folder + "/job.json", "w") as file:
            json.dump({"root": folder, "models": models, "hours": hours, "held": held}, file)
        body, module, args = text["away.py"].split("\nsignal.signal(")[0], {}, sys.argv
        sys.argv = ["run.py", folder]
        try: exec(body, module)
        finally: sys.argv = args
        clock, calls = Clock(), []
        module["time"], module["began"] = clock, clock.now
        def attempt(model):
            calls.append((model, clock.now - module["began"]))
            return script(module, model, clock)
        module["attempt"] = attempt
        try: end = module["lead"]() or "ok"
        except module["End"] as error: end = str(error)
        module["events"].close()
        with open(folder + "/events.jsonl", encoding="utf-8") as file: return end, calls, [json.loads(line) for line in file]


def fail(data, code=-32603):
    def script(module, model, clock): raise module["failure"]({"code": code, "message": "x", "data": data})
    return script

# Half of an emoji never ends the task: halves that meet become whole, a lone one is replaced.
def halves(module, model, clock):
    module["say"]("a\ud83d"); clock.sleep(5); module["say"]("\ude00b"); clock.sleep(5); module["say"]("c\ud83d")
    module["tell"]({"done": "x\ud83d"})
end, calls, events = led(halves)
assert end == "ok" and "".join(e.get("text", "") for e in events) == "a\U0001f600bc\ufffd", events
assert events[-1]["done"] == "x\ufffd", events

# A limit is seen wherever the engine puts it, with the pause it names.
for data in ({"status": 429}, {"statusCode": "429"}, {"status": 500, "error": {"statusCode": 429}}, {"error": {"data": {"statusCode": 429}}}):
    end, calls, events = led(fail({**data, "retryAfterMs": 600000}), models=["a"])
    assert next(e for e in events if "cut" in e)["cut"] == "limit", data
    assert abs(calls[1][1] - 600) < 3, (data, calls)
assert next(e for e in led(fail({"service": "session", "errorName": "provider.rate-limit"}))[2] if "cut" in e)["cut"] == "limit"
# The engine 2.6.6 tells of a refused key by a code of its own, without a status.
assert led(fail({}, -32000), models=["a"])[0] == "refused"
assert led(fail({"error": {"statusCode": 429, "retryAfterMs": 600000}}), models=["a"])[1][1][1] > 590
assert next(e for e in led(fail(None, 429))[2] if "cut" in e)["cut"] == "limit"
assert next(e for e in led(fail("text"))[2] if "cut" in e)["cut"] == "rejected"

# A request the provider will never take ends the task soon and under its own name.
for data in ({"status": 401}, {"error": {"statusCode": 403}}, {"statusCode": "404"}, {"status": 400}):
    end, calls, events = led(fail(data))
    assert end == "refused" and [m for m, _ in calls] == ["a", "b", "a", "b"] and calls[-1][1] < 60, (data, end, calls)
def absent(module, model, clock): raise module["Cut"]("model", lasting=True)
assert led(absent)[0] == "refused"
# The others go on without such a model.
def one(module, model, clock):
    if model == "a": raise module["failure"]({"data": {"status": 401}})
    if clock.now - module["began"] < 200:
        clock.sleep(100)
        raise module["Cut"]("stalled")
end, calls, _ = led(one)
assert end == "ok" and [m for m, _ in calls].count("a") == 2, calls
# A failure that may pass keeps the long pause.
for data in ({"status": 503}, {"status": 408}, {}):
    end, calls, events = led(fail(data))
    assert end == "failed" and len(calls) == 6 and calls[2][1] >= 600, (data, end, calls)
    # And it is not shown as a limit.
    assert not any("limit" in e for e in events), events

# Near the end of the time a failure is still a failure.
def late(module, model, clock):
    clock.sleep(3300 if clock.now == module["began"] else 0)
    raise module["Cut"]("stalled")
for models in (["a", "b"], ["a"]):
    end, calls, events = led(late, models=models)
    assert end == "failed" and not any("limit" in e for e in events), (end, calls, events)
def last(module, model, clock):
    clock.sleep(3590)
    raise module["Cut"]("stalled")
assert led(last, models=["a"])[0] == "time"
# Only a real limit is called one.
end, _, events = led(fail({"status": 429, "retryAfterMs": 7200000}))
assert end == "limit" and any("limit" in e for e in events)

if not hasattr(os, "killpg"):
    print("ok, without the part that needs Linux")
    sys.exit()

ENGINE = r'''#!/usr/bin/env python3
import json, os, sys, time
if "acp" not in sys.argv: sys.exit(0)
model = ""
def send(m): print(json.dumps({"jsonrpc": "2.0", **m}), flush=True)
def update(**u): send({"method": "session/update", "params": {"sessionId": "s", "update": u}})
def use(key, kind, given, **more):
    tool = {"toolCallId": key, "kind": kind, "title": kind, "rawInput": given, **more}
    update(sessionUpdate="tool_call_update", status="in_progress", **tool)
    send({"id": 900, "method": "session/request_permission", "params": {"sessionId": "s", "toolCall": tool,
        "options": [{"kind": "allow_once", "optionId": "yes"}, {"kind": "reject_once", "optionId": "no"}]}})
    yes = json.loads(sys.stdin.readline())["result"]["outcome"]["optionId"] == "yes"
    if yes and kind == "edit": open(os.path.join(os.getcwd(), given["path"]), "w", newline="").write("привет\r\n")
    update(sessionUpdate="tool_call_update", status="completed" if yes else "failed", toolCallId=key)
    return yes
for line in sys.stdin:
    m = json.loads(line); method = m.get("method"); result = {}
    if method == "session/new":
        result = {"sessionId": "s", "configOptions": [{"id": "model", "options": [{"value": "opencode/a-free"}, {"value": "opencode/b-free"}]}]}
    if method == "session/set_config_option" and m["params"]["configId"] == "model": model = m["params"]["value"]
    if method == "session/prompt":
        prompt, cwd = m["params"]["prompt"][0]["text"], os.getcwd()
        say = lambda t: update(sessionUpdate="agent_message_chunk", content={"type": "text", "text": t})
        if "SLOW" in prompt:
            say("Going."); time.sleep(60)
        if model == "opencode/a-free":
            say("Started.")
            send({"id": m["id"], "error": {"code": -32603, "message": "x", "data": {"status": 429, "retryAfterMs": 60000}}}); continue
        assert "cut off" in prompt and "Started." in prompt or "declined" in prompt
        if "declined" not in prompt:
            for path in ("/etc/neovan-test", cwd + "/../outside.txt"):
                assert not use("bad", "edit", {"path": path}, content=[{"type": "diff", "path": path, "newText": "x"}])
            send({"id": m["id"], "result": {"stopReason": "cancelled"}}); continue
        new = cwd + "/new.txt"
        open(cwd + "/old.txt", "w").write("a\r\n")
        assert use("e", "edit", {"path": "new.txt"}, content=[{"type": "diff", "path": new, "oldText": None, "newText": "x"}])
        assert use("e2", "edit", {"path": "old.txt"}, locations=[{"path": "old.txt"}])
        assert use("r", "execute", {"command": "ls"})
        say("Done."); result = {"stopReason": "end_turn"}
    send({"id": m["id"], "result": result})
'''
with tempfile.TemporaryDirectory() as temp:
    temp = os.path.realpath(temp)
    root, tools = temp + "/project", temp + "/bin"
    os.mkdir(root), os.mkdir(tools)
    with open(tools + "/opencode", "w") as file: file.write(ENGINE)
    os.chmod(tools + "/opencode", 0o755)
    env = {**os.environ, "HOME": temp, "PATH": tools + ":" + os.environ["PATH"]}

    def link():
        boot = "import sys,json;exec(json.loads(sys.stdin.buffer.readline()))"
        helper = subprocess.Popen([sys.executable, "-I", "-c", boot], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
        helper.stdin.write((json.dumps(text["remote.py"]) + "\n").encode())
        def ask(**request):
            helper.stdin.write((json.dumps(request) + "\n").encode()); helper.stdin.flush()
            return json.loads(helper.stdout.readline())
        return helper, ask

    helper, ask = link()
    ident = ask(op="identity", root=root)["ok"]

    def start(prompt, **more):
        run, there = str(uuid.uuid4()), "/tmp/neovan-" + uuid.uuid4().hex
        first = "\n".join([there, root, ident, "{}", "{}", "{}", "hook", there]) + "\n"
        job = {"models": ["opencode/a-free", "opencode/b-free"], "prompt": prompt, "images": [], "build": True, "hours": 1, "script": text["remote.sh"], "first": first, **more}
        request = dict(op="away_start", root=root, id=ident, run=run, runner=text["away.py"], job=job)
        assert ask(**request) == {"ok": True}
        # Asking twice does not start it twice.
        assert ask(**request) == {"ok": True}
        return run, there

    def follow(run, seconds):
        at, found, until = 0, [], time.monotonic() + seconds
        while True:
            part = ask(op="away_read", root=root, id=ident, run=run, **{"from": at})["ok"]
            at = part["next"]
            found += [json.loads(line) for line in part["lines"].splitlines()]
            if not part["alive"]: return found
            assert time.monotonic() < until, found
            time.sleep(0.2)

    # It goes on after the connection is gone.
    run, there = start("Do it")
    helper.stdin.close(); helper.wait(5)
    helper, ask = link()
    found = follow(run, 40)
    assert found[-1]["end"] == "ok", found
    assert [e["model"] for e in found if "model" in e] == ["opencode/a-free", "opencode/b-free"]
    assert next(e for e in found if "cut" in e)["cut"] == "limit"
    assert "".join(e.get("text", "") for e in found).split() == ["Started.", "Done."]
    done = [e for e in found if "finished" in e]
    assert [e["ok"] for e in done] == [False, False, True, True, True] and all("name" not in e for e in done[:2])
    assert done[2]["files"] == [{"path": "new.txt", "before": None, "after": "привет\r\n"}]
    assert done[3]["files"][0]["after"] == "привет\r\n" and done[3]["files"][0]["before"] and done[4]["name"] == "ls"
    folder = temp + "/.neovan/runs/" + run
    assert stat.S_IMODE(os.stat(folder).st_mode) == 0o700 and stat.S_IMODE(os.stat(folder + "/job.json").st_mode) == 0o600
    assert not os.path.exists(there)

    # Stop ends the engine too.
    run, there = start("SLOW")
    time.sleep(3)
    assert ask(op="away_read", root=root, id=ident, run=run, **{"from": 0})["ok"]["alive"]
    ask(op="away_stop", root=root, id=ident, run=run)
    found = follow(run, 20)
    assert found[-1]["end"] == "stopped" and any(e.get("text") == "Going." for e in found), found
    assert not os.path.exists(there)
    assert subprocess.run(["pgrep", "-f", tools + "/opencode"], stdout=subprocess.DEVNULL).returncode == 1

    # Time is limited, runs of other folders and made up names are refused.
    run, _ = start("SLOW", hours=0.0003)
    assert follow(run, 20)[-1]["end"] == "time"
    os.mkdir(temp + "/other")
    other = ask(op="identity", root=temp + "/other")["ok"]
    assert ask(op="away_read", root=temp + "/other", id=other, run=run, **{"from": 0})["error"] == "away_gone"
    for bad in ("../x", "", str(uuid.uuid4())):
        assert "error" in ask(op="away_stop", root=root, id=ident, run=bad)
    helper.stdin.close(); helper.wait(5)
print("ok")
