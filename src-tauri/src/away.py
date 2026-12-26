# Leads one task on a server while the user's computer is off. The app starts it over ssh and
# later reads what it wrote. It talks to the engine the way the app does (opencode.rs) and answers
# permission questions itself: the user allowed edits in the project folder and commands beforehand.
# Usage: python3 -I run.py <folder of the run>. The lock of the folder is held for as long as it lives.
import json, os, queue, shutil, signal, subprocess, sys, threading, time

here = sys.argv[1]
with open(here + "/job.json", encoding="utf-8") as file:
    job = json.load(file)
root, began = job["root"], time.time()
events = open(here + "/events.jsonl", "a", encoding="utf-8")
LARGE, KEPT = 100000, 12000
DECLINED = ("The app declined your last tool call: that tool or path is not available in this task. "
    "Do not call it again. Continue the task with the other tools and finish it. If something cannot be done, say so.")
ALONE = ("\n\n[The user is away and cannot answer. Work on your own: do not ask questions, choose the careful option and write down what you decided. "
    "Stay inside the project folder, other projects live on this server. Do not restart services, publish or delete anything the task does not ask for.]")
CUT = ("\n\n[An earlier attempt at this request was cut off. What it already wrote and did:\n%s\n\n"
    "Files may already be changed and a command may have run. Check the current state first, do not repeat finished work, "
    "and continue from there. Do not repeat the text above.]")


class End(Exception):
    pass


# The attempt is over and another model or a new engine goes on. `until` is set for a limit,
# `lasting` when asking the same model again will hardly help.
class Cut(Exception):
    def __init__(self, why, until=0, lasting=False):
        super().__init__(why)
        self.why, self.until, self.lasting = why, until, lasting


said, waiting, flushed = "", "", time.monotonic()


def write(event):
    line = json.dumps({"at": int(time.time() * 1000), **event}, ensure_ascii=False)
    # Half of an emoji cannot be written. Halves that arrived one after another become whole here.
    events.write(line.encode("utf-16", "surrogatepass").decode("utf-16", "replace") + "\n")
    events.flush()


def flush():
    global waiting, flushed
    if waiting:
        write({"text": waiting})
        waiting = ""
    flushed = time.monotonic()


def tell(event):
    flush()
    write(event)


def say(text):
    global said, waiting
    said += text
    waiting += text
    if time.monotonic() - flushed > 1 and not "\ud800" <= waiting[-1:] <= "\udbff":
        flush()


def mark(ok, name):
    # The same line the app writes under a finished action. The event carries it, so the text does not.
    global said
    said += ("" if not said or said.endswith("\n") else "\n") + ("✓ " if ok else "✗ ") + name + "\n"


def ending():
    return began + job["hours"] * 3600


def check():
    if os.path.exists(here + "/stop"):
        raise End("stopped")
    if time.time() > ending():
        raise End("time")


def within(path):
    if ".." in path.split("/"):
        return False
    real = os.path.realpath(path if path.startswith("/") else root + "/" + path)
    return real != root and real.startswith(root + "/")


def targets(tool):
    return [item["path"] for field in ("locations", "content") for item in tool.get(field) or [] if item.get("path")]


def look(path):
    # The exact text for undo. None: no such file. False: not text, or too large to keep.
    try:
        with open(path, "rb") as file:
            data = file.read(LARGE + 1)
        return data.decode() if len(data) <= LARGE else False
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError):
        return False


def permitted(tool):
    if "opencode/child-session" in (tool.get("_meta") or {}):
        return False
    given, name, kind = tool.get("rawInput"), tool.get("name"), tool.get("kind")
    if not isinstance(given, dict):
        return False
    if name == "websearch":
        return bool(str(given.get("query") or "").strip())
    if name == "webfetch":
        return str(given.get("url") or "").startswith(("https://", "http://"))
    if kind in ("read", "search"):
        return True
    if not job["build"]:
        return False
    if kind == "execute":
        command = given.get("command")
        return isinstance(command, str) and bool(command.strip()) and "\0" not in command
    if kind in ("edit", "move", "delete"):
        paths = targets(tool)
        return bool(paths) and all(within(path) for path in paths)
    return False


def label(tool):
    given = tool.get("rawInput") or {}
    text = given.get("command") if tool.get("kind") == "execute" else "web: " + str(given.get("query")) if tool.get("name") == "websearch" \
        else given.get("path") or given.get("url") or tool.get("title")
    return " ".join(str(text or tool.get("kind")).split())[:200]


class Engine:
    def __init__(self):
        self.count, self.lines = 0, queue.Queue()
        self.child = subprocess.Popen(["sh", "-c", job["script"]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, start_new_session=True)
        threading.Thread(target=self.read, args=(self.child.stdout, self.lines), daemon=True).start()
        self.put(job["first"])

    @staticmethod
    def read(output, lines):
        for line in output:
            lines.put(line)
        lines.put(None)

    def put(self, text):
        try:
            self.child.stdin.write(text.encode())
            self.child.stdin.flush()
        except OSError:
            self.gone()

    def send(self, message):
        self.put(json.dumps({"jsonrpc": "2.0", **message}) + "\n")

    def gone(self):
        try:
            code = self.child.wait(3)
        except subprocess.TimeoutExpired:
            code = None
        # What remote.sh says about this server will not change by trying again.
        if code in (44, 45, 46):
            raise End({44: "ssh_engine", 45: "ssh_folder", 46: "ssh_temp"}[code])
        raise Cut("engine")

    def close(self):
        for sign in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(self.child.pid, sign)
                self.child.wait(5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                pass
        # The script removes it, unless it was killed.
        temp = job["first"].split("\n")[0]
        if temp.startswith("/tmp/neovan-") and "/" not in temp[5:]:
            shutil.rmtree(temp, ignore_errors=True)

    def call(self, method, params, silence=180):
        self.count += 1
        mine, tools, self.refused = self.count, {}, 0
        self.send({"id": mine, "method": method, "params": params})
        heard = time.monotonic()
        while True:
            check()
            if waiting and time.monotonic() - flushed > 1:
                flush()
            try:
                line = self.lines.get(timeout=0.5)
            except queue.Empty:
                quiet = 1800 if any(t.get("runs") for t in tools.values()) else 600 if tools else silence
                if time.monotonic() - heard > quiet:
                    raise Cut("stalled")
                continue
            if line is None:
                self.gone()
            heard = time.monotonic()
            try:
                message = json.loads(line)
            except ValueError:
                raise Cut("engine")
            if message.get("method") == "session/update":
                self.update(message["params"]["update"], tools)
            elif message.get("method") == "session/request_permission":
                self.answer(message, tools)
            elif message.get("method") and "id" in message:
                self.send({"id": message["id"], "error": {"code": -32601, "message": "Not available"}})
            elif message.get("id") == mine and not message.get("method"):
                if "error" in message:
                    raise failure(message["error"])
                return message.get("result") or {}

    def update(self, update, tools):
        kind = update.get("sessionUpdate")
        if kind == "agent_message_chunk" and update["content"].get("type") == "text":
            say(update["content"]["text"])
        elif kind == "tool_call_update":
            key, status = update.get("toolCallId"), update.get("status")
            if status == "in_progress":
                given = update.get("rawInput") or {}
                target = next((given[k] for k in ("command", "path", "query", "url", "pattern") if isinstance(given.get(k), str)), "")
                tools.setdefault(key, {})["runs"] = True
                tell({"step": key, "kind": update.get("kind") or "", "name": update.get("title") or "", "target": target[:300]})
            elif status in ("completed", "failed"):
                known, ok = tools.pop(key, {}), status == "completed"
                tool = known.get("tool")
                event = {"finished": key, "ok": ok}
                if tool:
                    event["name"] = label(tool)
                    files = [{"path": os.path.relpath(path, root), "before": before, "after": look(path)} for path, before in known.get("before", {}).items()]
                    if files:
                        event["files"] = files
                    mark(ok, event["name"])
                tell(event)
        retry = (update.get("_meta") or {}).get("opencode/retry")
        if retry:
            error, attempt = retry.get("error") or {}, retry.get("attempt") or 0
            limit = error.get("type") == "provider.rate-limit" or error.get("status") == 429
            pause = error.get("retryAfterMs")
            if limit and ((pause or 0) > 15000 or attempt >= 4):
                raise Cut("limit", time.time() + (pause or 300000) / 1000)
            if attempt >= 6:
                raise Cut("stalled")

    def answer(self, message, tools):
        params = message["params"]
        tool, fits = params["toolCall"], permitted(params["toolCall"])
        choice = next((o["optionId"] for o in params["options"] if o["kind"] == ("allow_once" if fits else "reject_once")), None)
        if fits and choice:
            known = tools.setdefault(tool["toolCallId"], {})
            known["tool"] = tool
            if tool.get("kind") in ("edit", "move", "delete"):
                paths = {os.path.realpath(path if path.startswith("/") else root + "/" + path) for path in targets(tool)}
                known["before"] = {path: look(path) for path in sorted(paths)}
        else:
            self.refused += 1
        self.send({"id": message["id"], "result": {"outcome": {"outcome": "selected", "optionId": choice} if choice else {"outcome": "cancelled"}}})


def failure(error):
    # The engine passes the provider's answer on at different depths, the same places as in opencode.rs.
    levels = [error.get("data")]
    for name in ("error", "data"):
        levels.append(levels[-1].get(name) if isinstance(levels[-1], dict) else None)
    levels = [level for level in levels if isinstance(level, dict)]
    codes = [str(level[name]) for level in levels for name in ("statusCode", "status") if level.get(name)]
    kind = next((level["errorName"] for level in levels if isinstance(level.get("errorName"), str)), "")
    # The status may be missing, the kind of the error is not.
    if "429" in codes or str(error.get("code")) == "429" or not codes and kind in ("provider.rate-limit", "provider.free-limit", "provider.go-limit"):
        pause = next((level["retryAfterMs"] for level in levels if level.get("retryAfterMs")), 300000)
        return Cut("limit", time.time() + pause / 1000)
    # Wrong key, unknown model, a request it does not take. A timeout or a conflict may pass.
    # The engine turns a refused key into its own error -32000, without a status.
    return Cut("rejected", lasting=error.get("code") == -32000 or kind in ("provider.auth", "provider.quota") or any(len(code) == 3 and code[0] == "4" and code not in ("408", "409", "425") for code in codes))


def pick(models, held, limited):
    # The first model without a pause. When all have one, wait here for the first one back.
    while True:
        now = time.time()
        for model in models:
            if held.get(model, 0) <= now:
                return model
        until = min(held[model] for model in models)
        # Only a pause the provider asked for is a limit, the others are our own.
        limit = all(model in limited for model in models if held[model] == until)
        if limit and (until > ending() or until - now > 20):
            tell({"limit": int(until * 1000)})
        if until > ending():
            raise End("limit" if limit else "time")
        while time.time() < until:
            check()
            time.sleep(1)


def attempt(model):
    engine = Engine()
    try:
        engine.call("initialize", {"protocolVersion": 1, "clientCapabilities": {}})
        for pause in (1, 3, 6, 0):
            session = engine.call("session/new", {"cwd": root, "mcpServers": []})
            offered = [o["value"] for option in session.get("configOptions") or [] if option["id"] == "model" for o in option["options"]]
            if model in offered:
                break
            time.sleep(pause)
        else:
            raise Cut("model", lasting=True)
        key = session["sessionId"]
        for name, value in (("mode", "build" if job["build"] else "plan"), ("model", model)):
            engine.call("session/set_config_option", {"sessionId": key, "configId": name, "value": value})
        tell({"model": model})
        text = job["prompt"] + ALONE + (CUT % said[-KEPT:] if said else "")
        parts = [{"type": "text", "text": text}] + [{"type": "image", **image} for image in job.get("images") or []]
        for left in (3, 2, 1, 0):
            reply = engine.call("session/prompt", {"sessionId": key, "prompt": parts})
            if reply.get("stopReason") == "end_turn":
                return
            if reply.get("stopReason") != "cancelled" or not engine.refused or not left:
                raise Cut("stalled")
            say("\n\n")
            parts = [{"type": "text", "text": DECLINED}]
    finally:
        engine.close()


def lead():
    models, held, failures = list(job["models"]), dict(job.get("held") or {}), 0
    limited, refused = set(held), set()
    while True:
        model = pick(models, held, limited)
        length = len(said)
        try:
            return attempt(model)
        except Cut as cut:
            progress = len(said) > length + 200
            if progress:
                refused.discard(model)
            limited.discard(model)
            if cut.why == "limit":
                held[model] = max(cut.until, time.time() + 5)
                limited.add(model)
            elif cut.lasting:
                # Asked once more in case it was a passing fault. The task goes on without it after that.
                if model in refused:
                    models.remove(model)
                refused.add(model)
                held[model] = time.time() + 30
            else:
                # Work done since counts as progress, so only failures in a row end the task.
                failures = 1 if progress else failures + 1
                if failures >= 6:
                    raise End("failed")
                pause = 30 if len(models) == 1 else 5 if cut.why == "engine" else 600
                # A long pause must not use up the rest of the time.
                held[model] = time.time() + (pause if time.time() + pause < ending() else 30)
            tell({"cut": cut.why, "until": int(cut.until * 1000)})
            if not models:
                raise End("refused")
            if said and not said.endswith("\n"):
                say("\n\n")


signal.signal(signal.SIGHUP, signal.SIG_IGN)
try:
    lead()
    how = "ok"
except End as end:
    how = str(end)
except Exception as error:
    # Only the kind of the error: its text may hold something private.
    write({"error": type(error).__name__})
    how = "failed"
tell({"end": how})
