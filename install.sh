#!/usr/bin/env bash
set -euo pipefail

REPO="Inquisitor-io/inquisitor-plugin"

OS="$(uname -s)"
ARCH="$(uname -m)"
case "$OS" in
  Darwin)
    case "$ARCH" in
      arm64|aarch64) ASSET_NAME="inquisitor-mcp-darwin-arm64" ;;
      x86_64|amd64) ASSET_NAME="inquisitor-mcp-darwin-x64" ;;
      *)
        echo "Unsupported macOS architecture: $ARCH" >&2
        exit 1
        ;;
    esac
    ;;
  Linux)
    case "$ARCH" in
      x86_64|amd64) ASSET_NAME="inquisitor-mcp-linux-x64" ;;
      arm64|aarch64) ASSET_NAME="inquisitor-mcp-linux-arm64" ;;
      *)
        echo "Unsupported Linux architecture: $ARCH" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo "Unsupported OS: $OS. On Windows, run install.ps1." >&2
    exit 1
    ;;
esac

DOWNLOAD_URL="${INQUISITOR_BINARY_URL:-https://github.com/${REPO}/releases/latest/download/${ASSET_NAME}}"

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

show_help() {
  cat <<'EOF'
Inquisitor Plugin Installer (Standalone Binary - No Node Required)

Usage:
  bash install.sh [options]

Options:
  --all           Install for all supported agents
  --antigravity   Install for Antigravity
  --claude        Install for Claude Code
  --codex         Install for Codex
  --copilot       Install for GitHub Copilot (VS Code + Copilot CLI)
  --openclaw      Install for OpenClaw
  -h, --help      Show this help message
EOF
}

SEL_ANTIGRAVITY=0
SEL_CLAUDE=0
SEL_CODEX=0
SEL_COPILOT=0
SEL_OPENCLAW=0
ANY_FLAG=0

for arg in "$@"; do
  case "$arg" in
    -h|--help) show_help; exit 0 ;;
    --all)
      SEL_ANTIGRAVITY=1; SEL_CLAUDE=1; SEL_CODEX=1; SEL_COPILOT=1; SEL_OPENCLAW=1; ANY_FLAG=1 ;;
    --antigravity) SEL_ANTIGRAVITY=1; ANY_FLAG=1 ;;
    --claude) SEL_CLAUDE=1; ANY_FLAG=1 ;;
    --codex) SEL_CODEX=1; ANY_FLAG=1 ;;
    --copilot) SEL_COPILOT=1; ANY_FLAG=1 ;;
    --openclaw) SEL_OPENCLAW=1; ANY_FLAG=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      show_help
      exit 1
      ;;
  esac
done

if [ "$ANY_FLAG" -eq 0 ]; then
  if [ ! -t 0 ]; then
    SEL_ANTIGRAVITY=1; SEL_CLAUDE=1; SEL_CODEX=1; SEL_COPILOT=1; SEL_OPENCLAW=1
  else
    echo ""
    echo "Select coding agents to configure for Inquisitor:"
    echo "  0) All supported agents (default)"
    echo "  1) Antigravity"
    echo "  2) Claude Code"
    echo "  3) Codex"
    echo "  4) GitHub Copilot (VS Code + Copilot CLI)"
    echo "  5) OpenClaw"
    printf "\nEnter numbers separated by commas [0]: "
    read -r answer || answer=""
    answer="$(echo "$answer" | tr '[:upper:]' '[:lower:]' | xargs)"
    if [ -z "$answer" ] || [ "$answer" = "0" ] || [ "$answer" = "all" ]; then
      SEL_ANTIGRAVITY=1; SEL_CLAUDE=1; SEL_CODEX=1; SEL_COPILOT=1; SEL_OPENCLAW=1
    else
      for token in $(echo "$answer" | tr ',' ' '); do
        case "$token" in
          1|antigravity) SEL_ANTIGRAVITY=1 ;;
          2|claude) SEL_CLAUDE=1 ;;
          3|codex) SEL_CODEX=1 ;;
          4|copilot) SEL_COPILOT=1 ;;
          5|openclaw) SEL_OPENCLAW=1 ;;
        esac
      done
      if [ "$SEL_ANTIGRAVITY$SEL_CLAUDE$SEL_CODEX$SEL_COPILOT$SEL_OPENCLAW" = "00000" ]; then
        echo "No valid selection recognized; defaulting to all agents."
        SEL_ANTIGRAVITY=1; SEL_CLAUDE=1; SEL_CODEX=1; SEL_COPILOT=1; SEL_OPENCLAW=1
      fi
    fi
  fi
fi

has_json_merger() {
  command -v python3 >/dev/null 2>&1 || command -v jq >/dev/null 2>&1 || command -v node >/dev/null 2>&1
}

if [ "$OS" = "Darwin" ]; then
  VSCODE_MCP="${HOME}/Library/Application Support/Code/User/mcp.json"
else
  VSCODE_MCP="${XDG_CONFIG_HOME:-${HOME}/.config}/Code/User/mcp.json"
fi

OPENCLAW_STATE_DIR="${OPENCLAW_STATE_DIR:-${HOME}/.openclaw}"
OPENCLAW_CONFIG="${OPENCLAW_CONFIG_PATH:-${OPENCLAW_STATE_DIR}/openclaw.json}"

check_json_merge_prereqs() {
  if has_json_merger; then
    return 0
  fi
  local needs_merge=()
  if [ "$SEL_ANTIGRAVITY" -eq 1 ] && [ -s "${HOME}/.gemini/config/plugins/inquisitor/mcp_config.json" ]; then
    needs_merge+=("${HOME}/.gemini/config/plugins/inquisitor/mcp_config.json")
  fi
  if [ "$SEL_CLAUDE" -eq 1 ] && [ -s "${HOME}/.claude.json" ]; then
    needs_merge+=("${HOME}/.claude.json")
  fi
  if [ "$SEL_COPILOT" -eq 1 ]; then
    [ -s "${HOME}/.copilot/mcp-config.json" ] && needs_merge+=("${HOME}/.copilot/mcp-config.json")
    [ -s "$VSCODE_MCP" ] && needs_merge+=("$VSCODE_MCP")
  fi
  if [ "$SEL_OPENCLAW" -eq 1 ] && [ -s "$OPENCLAW_CONFIG" ] && ! command -v openclaw >/dev/null 2>&1; then
    needs_merge+=("$OPENCLAW_CONFIG")
  fi
  if [ "${#needs_merge[@]}" -gt 0 ]; then
    echo "Error: python3, jq, or node is required to safely merge existing JSON config file(s):" >&2
    for f in "${needs_merge[@]}"; do
      echo "  - $f" >&2
    done
    echo "Please install python3, jq, or node and re-run the installer." >&2
    exit 1
  fi
}

check_json_merge_prereqs

BIN_DIR="${HOME}/.inquisitor/bin"
BIN_DEST="${BIN_DIR}/inquisitor-mcp"
mkdir -p "$BIN_DIR"

if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/dist/${ASSET_NAME}" ]; then
  cp "${SCRIPT_DIR}/dist/${ASSET_NAME}" "$BIN_DEST"
  echo "Copied local binary to ${BIN_DEST}"
elif [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/dist/inquisitor-mcp" ]; then
  cp "${SCRIPT_DIR}/dist/inquisitor-mcp" "$BIN_DEST"
  echo "Copied local binary to ${BIN_DEST}"
else
  echo "Downloading ${DOWNLOAD_URL} ..."
  curl -fsSL "$DOWNLOAD_URL" -o "$BIN_DEST"
  echo "Installed MCP binary to ${BIN_DEST}"
fi
chmod +x "$BIN_DEST"

write_skill() {
  local dest="$1"
  mkdir -p "$(dirname "$dest")"
  if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/inquisitor/skills/inquisitor/SKILL.md" ]; then
    cp "${SCRIPT_DIR}/inquisitor/skills/inquisitor/SKILL.md" "$dest"
  else
    cat <<'EOF' > "$dest"
---
name: inquisitor
description: Summons your Inquisitor systems learning coach into the session. Only activate when the user explicitly invokes /inquisitor or directly greets/summons Inquisitor by name (e.g., "Hey Inquisitor", "Hi Inquisitor"). Do not activate for general coding or learning requests where Inquisitor is not explicitly named.
---

# Inquisitor Learning Coach

1. Call `get_skill_instructions` on the `inquisitor` MCP server.
2. Follow the returned instructions, workflow rules, and tool calls for the session.
EOF
  fi
}

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

upsert_json_mcp() {
  local file_path="$1"
  local root_key="$2"
  local server_type="${3:-}"
  mkdir -p "$(dirname "$file_path")"

  if [ ! -s "$file_path" ]; then
    local escaped_bin
    escaped_bin="$(json_escape "$BIN_DEST")"
    if [ -n "$server_type" ]; then
      cat <<EOF > "$file_path"
{
  "${root_key}": {
    "inquisitor": {
      "type": "${server_type}",
      "command": "${escaped_bin}",
      "args": []
    }
  }
}
EOF
    else
      cat <<EOF > "$file_path"
{
  "${root_key}": {
    "inquisitor": {
      "command": "${escaped_bin}",
      "args": []
    }
  }
}
EOF
    fi
    return 0
  fi

  if command -v python3 >/dev/null 2>&1; then
    python3 - "$file_path" "$root_key" "$BIN_DEST" "$server_type" <<'PY'
import json, os, sys
file_path, root_key, bin_dest, server_type = sys.argv[1:5]
data = {}
if os.path.exists(file_path):
    with open(file_path, "r", encoding="utf-8") as f:
        raw = f.read().strip()
        if raw:
            data = json.loads(raw)
if not isinstance(data.get(root_key), dict):
    data[root_key] = {}
entry = {"command": bin_dest, "args": []}
if server_type:
    entry["type"] = server_type
data[root_key]["inquisitor"] = entry
with open(file_path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
  elif command -v jq >/dev/null 2>&1; then
    local tmp_file
    tmp_file="$(mktemp)"
    if [ -n "$server_type" ]; then
      jq --arg root "$root_key" --arg cmd "$BIN_DEST" --arg type "$server_type" \
        '.[$root] = ((.[$root] // {}) + {inquisitor: {type: $type, command: $cmd, args: []}})' \
        "$file_path" > "$tmp_file"
    else
      jq --arg root "$root_key" --arg cmd "$BIN_DEST" \
        '.[$root] = ((.[$root] // {}) + {inquisitor: {command: $cmd, args: []}})' \
        "$file_path" > "$tmp_file"
    fi
    mv "$tmp_file" "$file_path"
  elif command -v node >/dev/null 2>&1; then
    node -e '
const fs = require("fs");
const [filePath, rootKey, binDest, serverType] = process.argv.slice(1);
let data = {};
if (fs.existsSync(filePath)) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (raw) data = JSON.parse(raw);
}
if (!data[rootKey] || typeof data[rootKey] !== "object") data[rootKey] = {};
const entry = { command: binDest, args: [] };
if (serverType) entry.type = serverType;
data[rootKey].inquisitor = entry;
fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
' "$file_path" "$root_key" "$BIN_DEST" "$server_type"
  else
    echo "Error: python3, jq, or node is required to merge existing JSON config at $file_path" >&2
    exit 1
  fi
}

upsert_codex_toml() {
  local file_path="$1"
  mkdir -p "$(dirname "$file_path")"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$file_path" "$BIN_DEST" <<'PY'
import json, os, re, sys
file_path, bin_dest = sys.argv[1:3]
section = f'[mcp_servers.inquisitor]\ncommand = {json.dumps(bin_dest)}\nargs = []'
existing = open(file_path, "r", encoding="utf-8").read() if os.path.exists(file_path) else ""
lines = existing.splitlines() if existing else []
start = next((i for i, l in enumerate(lines) if l.strip() == "[mcp_servers.inquisitor]"), -1)
if start != -1:
    end = len(lines)
    for i in range(start + 1, len(lines)):
        if re.match(r'^\s*\[.*\]\s*$', lines[i]):
            end = i
            break
    out = "\n".join(lines[:start] + [section] + lines[end:]).rstrip() + "\n"
else:
    trimmed = existing.rstrip()
    out = f"{trimmed}\n\n{section}\n" if trimmed else f"{section}\n"
with open(file_path, "w", encoding="utf-8") as f:
    f.write(out)
PY
  else
    printf '\n[mcp_servers.inquisitor]\ncommand = "%s"\nargs = []\n' "$BIN_DEST" >> "$file_path"
  fi
}

if [ "$SEL_ANTIGRAVITY" -eq 1 ]; then
  PLUGIN_DIR="${HOME}/.gemini/config/plugins/inquisitor"
  rm -rf "${PLUGIN_DIR}/skills/inquisitor-learn"
  mkdir -p "${PLUGIN_DIR}"
  cat <<'EOF' > "${PLUGIN_DIR}/plugin.json"
{
  "name": "inquisitor",
  "version": "0.1.0",
  "description": "Adaptive systems learning coach backed by Inquisitor MCP"
}
EOF
  write_skill "${PLUGIN_DIR}/skills/inquisitor/SKILL.md"
  upsert_json_mcp "${PLUGIN_DIR}/mcp_config.json" "mcpServers" ""
  echo "Antigravity: installed plugin to ${PLUGIN_DIR}"
fi

if [ "$SEL_CLAUDE" -eq 1 ]; then
  rm -rf "${HOME}/.claude/skills/inquisitor-learn"
  write_skill "${HOME}/.claude/skills/inquisitor/SKILL.md"
  upsert_json_mcp "${HOME}/.claude.json" "mcpServers" ""
  echo "Claude Code: installed skill & registered MCP in ${HOME}/.claude.json"
fi

if [ "$SEL_CODEX" -eq 1 ]; then
  rm -rf "${HOME}/.codex/skills/inquisitor-learn"
  write_skill "${HOME}/.codex/skills/inquisitor/SKILL.md"
  upsert_codex_toml "${HOME}/.codex/config.toml"
  echo "Codex: installed skill & registered MCP in ${HOME}/.codex/config.toml"
fi

if [ "$SEL_COPILOT" -eq 1 ]; then
  rm -rf "${HOME}/.copilot/skills/inquisitor-learn"
  write_skill "${HOME}/.copilot/skills/inquisitor/SKILL.md"
  upsert_json_mcp "${HOME}/.copilot/mcp-config.json" "mcpServers" ""
  upsert_json_mcp "$VSCODE_MCP" "servers" "stdio"
  echo "GitHub Copilot: installed skill, CLI MCP (${HOME}/.copilot/mcp-config.json), and VS Code MCP (${VSCODE_MCP})"
fi

if [ "$SEL_OPENCLAW" -eq 1 ]; then
  write_skill "${OPENCLAW_STATE_DIR}/skills/inquisitor/SKILL.md"
  OPENCLAW_MCP_JSON="$(printf '{"command":"%s","args":[]}' "$(json_escape "$BIN_DEST")")"
  if command -v openclaw >/dev/null 2>&1 && openclaw mcp set inquisitor "$OPENCLAW_MCP_JSON" >/dev/null 2>&1; then
    echo "OpenClaw: installed skill to ${OPENCLAW_STATE_DIR}/skills/inquisitor/SKILL.md & registered MCP via openclaw CLI"
  else
    mkdir -p "$(dirname "$OPENCLAW_CONFIG")"
    if [ ! -s "$OPENCLAW_CONFIG" ]; then
      escaped_bin="$(json_escape "$BIN_DEST")"
      cat <<EOF > "$OPENCLAW_CONFIG"
{
  "mcp": {
    "servers": {
      "inquisitor": {
        "command": "${escaped_bin}",
        "args": []
      }
    }
  }
}
EOF
    elif command -v python3 >/dev/null 2>&1; then
      python3 - "$OPENCLAW_CONFIG" "$BIN_DEST" <<'PY'
import json, os, sys
file_path, bin_dest = sys.argv[1:3]
data = {}
if os.path.exists(file_path):
    with open(file_path, "r", encoding="utf-8") as f:
        raw = f.read().strip()
        if raw:
            data = json.loads(raw)
if not isinstance(data.get("mcp"), dict):
    data["mcp"] = {}
if not isinstance(data["mcp"].get("servers"), dict):
    data["mcp"]["servers"] = {}
data["mcp"]["servers"]["inquisitor"] = {"command": bin_dest, "args": []}
with open(file_path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
    elif command -v jq >/dev/null 2>&1; then
      tmp_file="$(mktemp)"
      jq --arg cmd "$BIN_DEST" \
        '.mcp = ((.mcp // {}) | .servers = ((.servers // {}) + {inquisitor: {command: $cmd, args: []}}))' \
        "$OPENCLAW_CONFIG" > "$tmp_file"
      mv "$tmp_file" "$OPENCLAW_CONFIG"
    elif command -v node >/dev/null 2>&1; then
      node -e '
const fs = require("fs");
const [filePath, binDest] = process.argv.slice(1);
let data = {};
if (fs.existsSync(filePath)) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (raw) data = JSON.parse(raw);
}
if (!data.mcp || typeof data.mcp !== "object") data.mcp = {};
if (!data.mcp.servers || typeof data.mcp.servers !== "object") data.mcp.servers = {};
data.mcp.servers.inquisitor = { command: binDest, args: [] };
fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
' "$OPENCLAW_CONFIG" "$BIN_DEST"
    else
      echo "Error: openclaw, python3, jq, or node is required to merge existing JSON config at $OPENCLAW_CONFIG" >&2
      exit 1
    fi
    echo "OpenClaw: installed skill & registered MCP in ${OPENCLAW_CONFIG}"
  fi
fi

echo ""
echo "Next steps:"
echo "1. Restart or reload your IDE so it picks up the Inquisitor MCP server."
if [ "$SEL_ANTIGRAVITY" -eq 1 ]; then
  echo '   - Antigravity: Enable "inquisitor" in the Plugins UI.'
fi
if [ "$SEL_COPILOT" -eq 1 ]; then
  echo '   - VS Code (GitHub Copilot): Run "Developer: Reload Window" and switch Copilot Chat to Agent mode.'
fi
echo '2. Open a practice repo and summon your coach with /inquisitor (or say "Hey Inquisitor").'
