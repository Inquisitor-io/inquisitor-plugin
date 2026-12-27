#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_SRC_DIR = path.join(__dirname, 'inquisitor');
const MCP_SRC_FILE = path.join(PLUGIN_SRC_DIR, 'bin', 'inquisitor-mcp.mjs');
const SKILL_SRC_FILE = path.join(
  PLUGIN_SRC_DIR,
  'skills',
  'inquisitor',
  'SKILL.md',
);

const AGENTS = [
  { key: 'antigravity', label: 'Antigravity' },
  { key: 'claude', label: 'Claude Code' },
  { key: 'codex', label: 'Codex' },
  { key: 'copilot', label: 'GitHub Copilot (VS Code + Copilot CLI)' },
  { key: 'openclaw', label: 'OpenClaw' },
];

function printHelp() {
  console.log(`Inquisitor Plugin Installer

Usage:
  inquisitor-setup [options]

Options:
  --all           Install for all supported agents
  --antigravity   Install for Antigravity
  --claude        Install for Claude Code
  --codex         Install for Codex
  --copilot       Install for GitHub Copilot (VS Code + Copilot CLI)
  --openclaw      Install for OpenClaw
  -h, --help      Show this help message
`);
}

function parseFlags(argv) {
  const selected = new Set();
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    } else if (arg === '--all') {
      for (const a of AGENTS) selected.add(a.key);
    } else if (arg === '--antigravity') {
      selected.add('antigravity');
    } else if (arg === '--claude') {
      selected.add('claude');
    } else if (arg === '--codex') {
      selected.add('codex');
    } else if (arg === '--copilot') {
      selected.add('copilot');
    } else if (arg === '--openclaw') {
      selected.add('openclaw');
    } else {
      console.error(`Unknown option: ${arg}`);
      printHelp();
      process.exit(1);
    }
  }
  return selected;
}

async function promptForAgents() {
  if (!process.stdin.isTTY) {
    return new Set(AGENTS.map((a) => a.key));
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    console.log('\nSelect coding agents to configure for Inquisitor:');
    console.log('  0) All supported agents (default)');
    AGENTS.forEach((agent, idx) => {
      console.log(`  ${idx + 1}) ${agent.label}`);
    });

    const answer = (
      await rl.question('\nEnter numbers separated by commas [0]: ')
    ).trim();

    if (!answer || answer === '0' || answer.toLowerCase() === 'all') {
      return new Set(AGENTS.map((a) => a.key));
    }

    const selected = new Set();
    for (const token of answer.split(/[\s,]+/)) {
      if (!token) continue;
      const num = Number.parseInt(token, 10);
      if (num >= 1 && num <= AGENTS.length) {
        selected.add(AGENTS[num - 1].key);
      } else {
        const match = AGENTS.find((a) => a.key === token.toLowerCase());
        if (match) selected.add(match.key);
      }
    }

    if (selected.size === 0) {
      console.log('No valid selection recognized; defaulting to all agents.');
      return new Set(AGENTS.map((a) => a.key));
    }
    return selected;
  } finally {
    rl.close();
  }
}

function copyFileEnsuringDir(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function readJsonOrEmpty(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function upsertJsonMcpServer(filePath, rootKey, serverConfig) {
  const config = readJsonOrEmpty(filePath);
  if (!config[rootKey] || typeof config[rootKey] !== 'object') {
    config[rootKey] = {};
  }
  config[rootKey].inquisitor = serverConfig;
  writeJson(filePath, config);
}

function upsertCodexToml(filePath, mcpLaunch) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf8')
    : '';

  const argsToml = mcpLaunch.args.map((a) => JSON.stringify(a)).join(', ');
  const sectionBlock = [
    '[mcp_servers.inquisitor]',
    `command = ${JSON.stringify(mcpLaunch.command)}`,
    `args = [${argsToml}]`,
  ].join('\n');

  const lines = existing ? existing.split(/\r?\n/) : [];
  const startIdx = lines.findIndex(
    (line) => line.trim() === '[mcp_servers.inquisitor]',
  );

  let nextContent;
  if (startIdx !== -1) {
    let endIdx = lines.length;
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^\s*\[.*\]\s*$/.test(lines[i])) {
        endIdx = i;
        break;
      }
    }
    const updated = [
      ...lines.slice(0, startIdx),
      sectionBlock,
      ...lines.slice(endIdx),
    ];
    nextContent = `${updated.join('\n').replace(/\n+$/, '')}\n`;
  } else {
    const trimmed = existing.replace(/\s+$/, '');
    nextContent = trimmed ? `${trimmed}\n\n${sectionBlock}\n` : `${sectionBlock}\n`;
  }

  fs.writeFileSync(filePath, nextContent, 'utf8');
}

function getVsCodeMcpPath(homeDir) {
  if (process.platform === 'win32') {
    const appData =
      process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Code', 'User', 'mcp.json');
  }
  if (process.platform === 'darwin') {
    return path.join(
      homeDir,
      'Library',
      'Application Support',
      'Code',
      'User',
      'mcp.json',
    );
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'Code', 'User', 'mcp.json');
}

function findLocalBinary() {
  const distDir = path.join(__dirname, 'dist');
  const candidates =
    process.platform === 'win32'
      ? ['inquisitor-mcp-windows-x64.exe', 'inquisitor-mcp.exe']
      : process.platform === 'darwin'
        ? process.arch === 'arm64'
          ? ['inquisitor-mcp-darwin-arm64', 'inquisitor-mcp']
          : ['inquisitor-mcp-darwin-x64', 'inquisitor-mcp']
        : process.arch === 'arm64'
          ? ['inquisitor-mcp-linux-arm64', 'inquisitor-mcp']
          : ['inquisitor-mcp-linux-x64', 'inquisitor-mcp'];

  for (const name of candidates) {
    const full = path.join(distDir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function installMcpBridge(homeDir) {
  const localBinary = findLocalBinary();
  if (localBinary) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const dest = path.join(homeDir, '.inquisitor', 'bin', `inquisitor-mcp${ext}`);
    copyFileEnsuringDir(localBinary, dest);
    if (process.platform !== 'win32') {
      fs.chmodSync(dest, 0o755);
    }
    return { command: dest, args: [], binPath: dest };
  }
  const dest = path.join(homeDir, '.inquisitor', 'bin', 'inquisitor-mcp.mjs');
  copyFileEnsuringDir(MCP_SRC_FILE, dest);
  return { command: 'node', args: [dest], binPath: dest };
}

function installAntigravity(homeDir, mcpLaunch) {
  const dest = path.join(homeDir, '.gemini', 'config', 'plugins', 'inquisitor');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(path.join(dest, 'skills', 'inquisitor-learn'), {
    recursive: true,
    force: true,
  });
  fs.cpSync(PLUGIN_SRC_DIR, dest, { recursive: true, force: true });
  if (mcpLaunch.command !== 'node') {
    writeJson(path.join(dest, 'mcp_config.json'), {
      mcpServers: {
        inquisitor: {
          command: mcpLaunch.command,
          args: mcpLaunch.args,
        },
      },
    });
  }
  console.log(`✓ Antigravity: installed plugin to ${dest}`);
}

function installClaude(homeDir, mcpLaunch) {
  fs.rmSync(path.join(homeDir, '.claude', 'skills', 'inquisitor-learn'), {
    recursive: true,
    force: true,
  });
  const skillDest = path.join(
    homeDir,
    '.claude',
    'skills',
    'inquisitor',
    'SKILL.md',
  );
  copyFileEnsuringDir(SKILL_SRC_FILE, skillDest);

  const claudeJson = path.join(homeDir, '.claude.json');
  upsertJsonMcpServer(claudeJson, 'mcpServers', {
    command: mcpLaunch.command,
    args: mcpLaunch.args,
  });
  console.log(`✓ Claude Code: installed skill & registered MCP in ${claudeJson}`);
}

function installCodex(homeDir, mcpLaunch) {
  fs.rmSync(path.join(homeDir, '.codex', 'skills', 'inquisitor-learn'), {
    recursive: true,
    force: true,
  });
  const skillDest = path.join(
    homeDir,
    '.codex',
    'skills',
    'inquisitor',
    'SKILL.md',
  );
  copyFileEnsuringDir(SKILL_SRC_FILE, skillDest);

  const codexToml = path.join(homeDir, '.codex', 'config.toml');
  upsertCodexToml(codexToml, mcpLaunch);
  console.log(`✓ Codex: installed skill & registered MCP in ${codexToml}`);
}

function installCopilot(homeDir, mcpLaunch) {
  fs.rmSync(path.join(homeDir, '.copilot', 'skills', 'inquisitor-learn'), {
    recursive: true,
    force: true,
  });
  const skillDest = path.join(
    homeDir,
    '.copilot',
    'skills',
    'inquisitor',
    'SKILL.md',
  );
  copyFileEnsuringDir(SKILL_SRC_FILE, skillDest);

  const copilotMcp = path.join(homeDir, '.copilot', 'mcp-config.json');
  upsertJsonMcpServer(copilotMcp, 'mcpServers', {
    command: mcpLaunch.command,
    args: mcpLaunch.args,
  });

  const vscodeMcp = getVsCodeMcpPath(homeDir);
  upsertJsonMcpServer(vscodeMcp, 'servers', {
    type: 'stdio',
    command: mcpLaunch.command,
    args: mcpLaunch.args,
  });

  console.log(
    `✓ GitHub Copilot: installed skill, registered CLI MCP in ${copilotMcp}, and registered VS Code MCP in ${vscodeMcp}`,
  );
}

function upsertNestedJsonMcpServer(filePath, keyPath, serverConfig) {
  const config = readJsonOrEmpty(filePath);
  let target = config;
  for (const key of keyPath) {
    if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
      target[key] = {};
    }
    target = target[key];
  }
  target.inquisitor = serverConfig;
  writeJson(filePath, config);
}

function installOpenClaw(homeDir, mcpLaunch) {
  const stateDir = process.env.OPENCLAW_STATE_DIR || path.join(homeDir, '.openclaw');
  const skillDest = path.join(stateDir, 'skills', 'inquisitor', 'SKILL.md');
  copyFileEnsuringDir(SKILL_SRC_FILE, skillDest);

  const serverConfig = {
    command: mcpLaunch.command,
    args: mcpLaunch.args,
  };

  const openclawConfig =
    process.env.OPENCLAW_CONFIG_PATH || path.join(stateDir, 'openclaw.json');

  try {
    execFileSync(
      'openclaw',
      ['mcp', 'set', 'inquisitor', JSON.stringify(serverConfig)],
      { stdio: 'pipe' },
    );
    console.log(`✓ OpenClaw: installed skill to ${skillDest} & registered MCP via openclaw CLI`);
    return;
  } catch {
    // Fall back to updating openclaw.json directly
  }

  upsertNestedJsonMcpServer(openclawConfig, ['mcp', 'servers'], serverConfig);
  console.log(`✓ OpenClaw: installed skill & registered MCP in ${openclawConfig}`);
}

async function main() {
  const major = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (major < 18) {
    console.error(`Node.js >= 18 is required (found ${process.versions.node}).`);
    process.exit(1);
  }

  let selected = parseFlags(process.argv.slice(2));
  if (selected.size === 0) {
    selected = await promptForAgents();
  }

  const homeDir = os.homedir();
  const mcpLaunch = installMcpBridge(homeDir);
  console.log(`✓ Installed MCP bridge to ${mcpLaunch.binPath}`);

  if (selected.has('antigravity')) installAntigravity(homeDir, mcpLaunch);
  if (selected.has('claude')) installClaude(homeDir, mcpLaunch);
  if (selected.has('codex')) installCodex(homeDir, mcpLaunch);
  if (selected.has('copilot')) installCopilot(homeDir, mcpLaunch);
  if (selected.has('openclaw')) installOpenClaw(homeDir, mcpLaunch);

  console.log('\nNext steps:');
  console.log('1. Restart or reload your IDE so it picks up the Inquisitor MCP server.');
  if (selected.has('antigravity')) {
    console.log('   - Antigravity: Enable "inquisitor" in the Plugins UI.');
  }
  if (selected.has('copilot')) {
    console.log(
      '   - VS Code (GitHub Copilot): Run "Developer: Reload Window" and switch Copilot Chat to Agent mode.',
    );
  }
  console.log('2. Open a practice repo and summon your coach with /inquisitor (or say "Hey Inquisitor").');
}

main().catch((err) => {
  console.error('Installation failed:', err);
  process.exit(1);
});
