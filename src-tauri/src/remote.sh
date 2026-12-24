# Starts the OpenCode of the server for one project folder. Everything it needs comes as input
# lines, so nothing shows in the process list. The rest of the input belongs to the engine.
# Exit codes: 44 no engine, 45 the folder changed, 46 no temporary directory.
set -u
IFS= read -r t; IFS= read -r dir; IFS= read -r id; IFS= read -r config; IFS= read -r permission
cd -P -- "$dir" 2>/dev/null && [ "$(pwd -P)" = "$dir" ] && [ "$(stat -c %d:%i .)" = "$id" ] || exit 45
engine=
for file in "$(command -v opencode)" "$HOME/.opencode/bin/opencode" "$HOME/.local/bin/opencode" /usr/local/bin/opencode; do
  if [ -x "$file" ]; then engine=$file; break; fi
done
[ -n "$engine" ] || exit 44
case $t in /tmp/neovan-*[!a-zA-Z0-9-]*) exit 46 ;; /tmp/neovan-*) ;; *) exit 46 ;; esac
mkdir -m 700 "$t" 2>/dev/null || exit 46
trap 'rm -rf "$t"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$t/home" "$t/tmp" "$t/neovan-context"
IFS= read -r package; printf '%s\n' "$package" > "$t/neovan-context/package.json"
while IFS= read -r line && [ "$line" != "$t" ]; do printf '%s\n' "$line"; done > "$t/neovan-context/index.js"
shell=/bin/bash; [ -x "$shell" ] || shell=/bin/sh
# No variables of the server are passed on: they may hold keys. Git trusts this folder only.
env -i PATH="$PATH" HOME="$t/home" USER="$(id -un)" LANG="${LANG:-C.UTF-8}" SHELL="$shell" TMPDIR="$t/tmp" \
  XDG_CONFIG_HOME="$t/home/config" XDG_DATA_HOME="$t/home/data" XDG_STATE_HOME="$t/home/state" XDG_CACHE_HOME="$t/home/cache" \
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$dir" \
  OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_PROJECT_CONFIG=1 OPENCODE_DISABLE_DEFAULT_PLUGINS=1 \
  OPENCODE_CONFIG_CONTENT="$config" OPENCODE_PERMISSION="$permission" "$engine" acp
