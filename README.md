# Inquisitor Plugin

Installs the **Inquisitor** MCP bridge (`inquisitor-mcp.mjs`) and `/inquisitor` skill for **Antigravity**, **Claude Code**, **Codex**, and **GitHub Copilot** (VS Code + Copilot CLI).

Requires **Node.js 18+**.

## Quick Install

Run directly from GitHub with `npx`:

```bash
npx github:Inquisitor-io/inquisitor-plugin
```

Or pass a flag to skip the prompt:

```bash
# Install for all supported coding agents
npx github:Inquisitor-io/inquisitor-plugin --all

# Or target specific agents
npx github:Inquisitor-io/inquisitor-plugin --antigravity
npx github:Inquisitor-io/inquisitor-plugin --claude
npx github:Inquisitor-io/inquisitor-plugin --codex
npx github:Inquisitor-io/inquisitor-plugin --copilot
```

If you cloned or downloaded the repo locally:

- **Windows (PowerShell)**: `.\install.ps1`
- **macOS / Linux**: `bash install.sh`

## After Installing

1. **Restart / reload your IDE** so it picks up the new MCP server:
   - **Antigravity**: Enable **inquisitor** in the Plugins UI.
   - **Claude Code / Codex**: Fully quit and reopen the app/CLI session.
   - **VS Code (GitHub Copilot)**: Run **Developer: Reload Window** and switch Copilot Chat to **Agent** mode.
2. Open a practice repo and summon your coach with `/inquisitor` (or say *"Hey Inquisitor"* / *"Hi Inquisitor"*).
3. On first use, your browser opens `/connect-ide` to sign in and save your MCP key to `~/.inquisitor/credentials.json`.

## Updating

Re-run the same `npx` command to update `inquisitor-mcp.mjs` and `/inquisitor` to the latest version:

```bash
npx github:Inquisitor-io/inquisitor-plugin --all
```
