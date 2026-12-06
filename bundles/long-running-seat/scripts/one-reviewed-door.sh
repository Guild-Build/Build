#!/usr/bin/env bash
# No project policy: no subprocess, input parsing or output.
set -u
export LC_ALL=C
root="${CLAUDE_PROJECT_DIR:-$PWD}"
config="$root/.reviewed-door"
[[ -e "$config" || -L "$config" ]] || exit 0

ask() {
  # Reasons contain only static text and the validated literal door.
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"%s"}}\n' "$1"
  exit 0
}
malformed() { ask 'The .reviewed-door file is malformed, so confirm this command before running it.'; }
[[ -f "$config" && -r "$config" && ! -L "$config" ]] || malformed

# Read a small text file once. A successful NUL-delimited read means binary or oversized input.
policy=''
if IFS= read -r -d '' -n 8193 policy < "$config"; then malformed; fi
door=''
literal_command='^[a-zA-Z0-9_./-]+( [a-zA-Z0-9_./:=+-]+)*$'
shapes=()
while IFS= read -r line; do
  line="${line%$'\r'}"
  case "$line" in
    ''|'#'*) ;;
    'door '*)
      [[ -z "$door" ]] || malformed
      door="${line#door }"
      [[ "$door" =~ $literal_command ]] || malformed ;;
    'match '*)
      shape="${line#match }"
      [[ "$shape" == *[![:space:]]* ]] || malformed
      shapes+=("$shape") ;;
    *) malformed ;;
  esac
done <<< "$policy"
[[ -n "$door" && ${#shapes[@]} -gt 0 ]] || malformed

# Decode the two JSON strings without interpreting shell text or losing trailing newlines.
fields() {
  if command -v jq >/dev/null; then
    jq -j '[.cwd, .tool_input.command] | select(all(.[]; type == "string")) | .[] + "\u0000"'
  elif command -v python3 >/dev/null; then
    python3 -I -c 'import json,sys; p=json.load(sys.stdin); sys.stdout.buffer.write((p["cwd"]+"\0"+p["tool_input"]["command"]+"\0").encode())'
  else
    node -e 'const p=JSON.parse(require("fs").readFileSync(0)); for (const s of [p.cwd,p.tool_input.command]) { if (typeof s !== "string") process.exit(1); process.stdout.write(s+"\0") }'
  fi
}
{
  IFS= read -r -d '' cwd &&
    IFS= read -r -d '' cmd &&
    ! IFS= read -r -d ''
} < <(fields 2>/dev/null) || ask "Could not read the shell request for the reviewed door $door."
[[ "$cmd" == "$door" && "$cwd" -ef "$root" ]] && exit 0
for shape in "${shapes[@]}"; do
  [[ "$cmd" != *"$shape"* ]] || ask "Run production commands through $door or confirm this command."
done
exit 0
