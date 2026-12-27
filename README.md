# Inquisitor Plugin

Installs the **Inquisitor** MCP bridge and `/inquisitor` skill for **Antigravity**, **Claude Code**, **Codex**, **GitHub Copilot** (VS Code + Copilot CLI), and **OpenClaw**.

## Quick Install (No Node Required)

Downloads the standalone `inquisitor-mcp` binary from GitHub Releases and configures your IDEs automatically:

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Inquisitor-io/inquisitor-plugin/main/install.ps1 | iex
```

**macOS / Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/Inquisitor-io/inquisitor-plugin/main/install.sh | bash
```

To target specific agents instead of all:
```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/Inquisitor-io/inquisitor-plugin/main/install.sh | bash -s -- --claude --copilot

# Windows (PowerShell)
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Inquisitor-io/inquisitor-plugin/main/install.ps1))) --claude --copilot
```

## Alternative: Install via `npx` (Requires Node.js 18+)

```bash
npx github:Inquisitor-io/inquisitor-plugin
```

Or pass flags to skip the prompt:

```bash
# Install for all supported coding agents
npx github:Inquisitor-io/inquisitor-plugin --all

# Or target specific agents
npx github:Inquisitor-io/inquisitor-plugin --antigravity
npx github:Inquisitor-io/inquisitor-plugin --claude
npx github:Inquisitor-io/inquisitor-plugin --codex
npx github:Inquisitor-io/inquisitor-plugin --copilot
npx github:Inquisitor-io/inquisitor-plugin --openclaw
```

If you cloned the repo locally:
- **Windows (PowerShell)**: `.\install.ps1` (uses `dist/inquisitor-mcp*.exe` if built locally, otherwise downloads the latest release)
- **macOS / Linux**: `bash install.sh` (uses `dist/inquisitor-mcp*` if built locally, otherwise downloads the latest release)

## After Installing

1. **Restart / reload your IDE** so it picks up the new MCP server:
   - **Antigravity**: Enable **inquisitor** in the Plugins UI.
   - **Claude Code / Codex**: Fully quit and reopen the app/CLI session.
   - **VS Code (GitHub Copilot)**: Run **Developer: Reload Window** and switch Copilot Chat to **Agent** mode.
2. Open a practice repo and summon your coach with `/inquisitor` (or say *"Hey Inquisitor"* / *"Hi Inquisitor"*).
3. On first use, your browser opens `/connect-ide` to sign in and save your MCP key to `~/.inquisitor/credentials.json`.

## Building & Releasing Standalone Binaries

Standalone executables are compiled from `inquisitor/bin/inquisitor-mcp.mjs` using [Bun](https://bun.sh/) (`bun build --compile`):

```bash
# Build for all platforms into dist/
bun run build:all
```

Pushing a version tag (e.g. `git tag v0.1.0 && git push origin v0.1.0`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) to build and publish:
- `inquisitor-mcp-windows-x64.exe`
- `inquisitor-mcp-darwin-arm64`
- `inquisitor-mcp-darwin-x64`
- `inquisitor-mcp-linux-x64`
- `inquisitor-mcp-linux-arm64`

## Updating

Re-run the same install command to update the MCP bridge and `/inquisitor` skill to the latest version.
