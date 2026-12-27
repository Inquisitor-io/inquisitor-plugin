#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'

$Repo = 'Inquisitor-io/inquisitor-plugin'
$AssetName = 'inquisitor-mcp-windows-x64.exe'
$DownloadUrl = if ($env:INQUISITOR_BINARY_URL) {
  $env:INQUISITOR_BINARY_URL
} else {
  "https://github.com/$Repo/releases/latest/download/$AssetName"
}

$EmbeddedSkill = @"
---
name: inquisitor
description: Summons your Inquisitor systems learning coach into the session. Only activate when the user explicitly invokes /inquisitor or directly greets/summons Inquisitor by name (e.g., "Hey Inquisitor", "Hi Inquisitor"). Do not activate for general coding or learning requests where Inquisitor is not explicitly named.
---

# Inquisitor Learning Coach

1. Call ``get_skill_instructions`` on the ``inquisitor`` MCP server.
2. Follow the returned instructions, workflow rules, and tool calls for the session.
"@

$EmbeddedPluginJson = @'
{
  "name": "inquisitor",
  "version": "0.1.0",
  "description": "Adaptive systems learning coach backed by Inquisitor MCP"
}
'@

function Write-Utf8NoBom {
  param([string]$Path, [string]$Content)
  $dir = Split-Path -Parent $Path
  if ($dir -and -not (Test-Path $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Show-Help {
  Write-Host @"
Inquisitor Plugin Installer (Standalone Binary - No Node Required)

Usage:
  .\install.ps1 [options]

Options:
  --all           Install for all supported agents
  --antigravity   Install for Antigravity
  --claude        Install for Claude Code
  --codex         Install for Codex
  --copilot       Install for GitHub Copilot (VS Code + Copilot CLI)
  --openclaw      Install for OpenClaw
  -h, --help      Show this help message
"@
}

$Selected = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($arg in $args) {
  switch ($arg) {
    '-h' { Show-Help; exit 0 }
    '--help' { Show-Help; exit 0 }
    '--all' {
      [void]$Selected.Add('antigravity')
      [void]$Selected.Add('claude')
      [void]$Selected.Add('codex')
      [void]$Selected.Add('copilot')
      [void]$Selected.Add('openclaw')
    }
    '--antigravity' { [void]$Selected.Add('antigravity') }
    '--claude' { [void]$Selected.Add('claude') }
    '--codex' { [void]$Selected.Add('codex') }
    '--copilot' { [void]$Selected.Add('copilot') }
    '--openclaw' { [void]$Selected.Add('openclaw') }
    default {
      Write-Error "Unknown option: $arg"
      Show-Help
      exit 1
    }
  }
}

if ($Selected.Count -eq 0) {
  $isInteractive = $true
  try {
    $isInteractive = [Environment]::UserInteractive -and (-not [Console]::IsInputRedirected)
  } catch {
    $isInteractive = $false
  }

  if (-not $isInteractive) {
    foreach ($k in @('antigravity', 'claude', 'codex', 'copilot', 'openclaw')) { [void]$Selected.Add($k) }
  } else {
    Write-Host ""
    Write-Host "Select coding agents to configure for Inquisitor:"
    Write-Host "  0) All supported agents (default)"
    Write-Host "  1) Antigravity"
    Write-Host "  2) Claude Code"
    Write-Host "  3) Codex"
    Write-Host "  4) GitHub Copilot (VS Code + Copilot CLI)"
    Write-Host "  5) OpenClaw"
    $answer = (Read-Host "`nEnter numbers separated by commas [0]").Trim()

    if (-not $answer -or $answer -eq '0' -or $answer.ToLower() -eq 'all') {
      foreach ($k in @('antigravity', 'claude', 'codex', 'copilot', 'openclaw')) { [void]$Selected.Add($k) }
    } else {
      $map = @{ '1' = 'antigravity'; '2' = 'claude'; '3' = 'codex'; '4' = 'copilot'; '5' = 'openclaw' }
      foreach ($token in ($answer -split '[\s,]+')) {
        if (-not $token) { continue }
        if ($map.ContainsKey($token)) {
          [void]$Selected.Add($map[$token])
        } elseif ($token.ToLower() -in @('antigravity', 'claude', 'codex', 'copilot', 'openclaw')) {
          [void]$Selected.Add($token.ToLower())
        }
      }
      if ($Selected.Count -eq 0) {
        Write-Host "No valid selection recognized; defaulting to all agents."
        foreach ($k in @('antigravity', 'claude', 'codex', 'copilot', 'openclaw')) { [void]$Selected.Add($k) }
      }
    }
  }
}

$HomeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
$BinDir = Join-Path $HomeDir '.inquisitor\bin'
$BinDest = Join-Path $BinDir 'inquisitor-mcp.exe'
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$LocalDistWin = if ($PSScriptRoot) { Join-Path $PSScriptRoot "dist\$AssetName" } else { '' }
$LocalDistGeneric = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'dist\inquisitor-mcp.exe' } else { '' }

if ($LocalDistWin -and (Test-Path $LocalDistWin)) {
  Copy-Item -Force $LocalDistWin $BinDest
  Write-Host "Copied local binary from $LocalDistWin -> $BinDest"
} elseif ($LocalDistGeneric -and (Test-Path $LocalDistGeneric)) {
  Copy-Item -Force $LocalDistGeneric $BinDest
  Write-Host "Copied local binary from $LocalDistGeneric -> $BinDest"
} else {
  Write-Host "Downloading $DownloadUrl ..."
  Invoke-WebRequest -Uri $DownloadUrl -OutFile $BinDest -UseBasicParsing
  Write-Host "Installed MCP binary to $BinDest"
}

$SkillContent = if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'inquisitor\skills\inquisitor\SKILL.md'))) {
  Get-Content -Raw -Path (Join-Path $PSScriptRoot 'inquisitor\skills\inquisitor\SKILL.md')
} else {
  "$EmbeddedSkill`n"
}

$PluginJsonContent = if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'inquisitor\plugin.json'))) {
  Get-Content -Raw -Path (Join-Path $PSScriptRoot 'inquisitor\plugin.json')
} else {
  "$EmbeddedPluginJson`n"
}

function Upsert-JsonMcpServer {
  param(
    [string]$FilePath,
    [string]$RootKey,
    [hashtable]$ServerConfig
  )
  $obj = $null
  if (Test-Path $FilePath) {
    $raw = (Get-Content -Raw -Path $FilePath).Trim()
    if ($raw) {
      $obj = $raw | ConvertFrom-Json
    }
  }
  if (-not $obj) {
    $obj = New-Object PSObject
  }
  $rootProp = $obj.PSObject.Properties[$RootKey]
  if (-not $rootProp -or -not $rootProp.Value) {
    $obj | Add-Member -NotePropertyName $RootKey -NotePropertyValue (New-Object PSObject) -Force
  }
  $serverObj = New-Object PSObject
  foreach ($k in $ServerConfig.Keys) {
    $serverObj | Add-Member -NotePropertyName $k -NotePropertyValue $ServerConfig[$k] -Force
  }
  $obj.$RootKey | Add-Member -NotePropertyName 'inquisitor' -NotePropertyValue $serverObj -Force
  $json = ($obj | ConvertTo-Json -Depth 10) + "`n"
  Write-Utf8NoBom -Path $FilePath -Content $json
}

function Upsert-CodexToml {
  param([string]$FilePath, [string]$BinPath)
  $escaped = $BinPath.Replace('\', '\\').Replace('"', '\"')
  $section = "[mcp_servers.inquisitor]`ncommand = `"$escaped`"`nargs = []"

  $existing = if (Test-Path $FilePath) { Get-Content -Raw -Path $FilePath } else { '' }
  $lines = if ($existing) { $existing -split "`r?`n" } else { @() }

  $startIdx = -1
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i].Trim() -eq '[mcp_servers.inquisitor]') {
      $startIdx = $i
      break
    }
  }

  if ($startIdx -ge 0) {
    $endIdx = $lines.Count
    for ($i = $startIdx + 1; $i -lt $lines.Count; $i++) {
      if ($lines[$i] -match '^\s*\[.*\]\s*$') {
        $endIdx = $i
        break
      }
    }
    $before = if ($startIdx -gt 0) { $lines[0..($startIdx - 1)] } else { @() }
    $after = if ($endIdx -lt $lines.Count) { $lines[$endIdx..($lines.Count - 1)] } else { @() }
    $combined = @($before) + @($section) + @($after)
    $nextContent = (($combined -join "`n").TrimEnd()) + "`n"
  } else {
    $trimmed = $existing.TrimEnd()
    $nextContent = if ($trimmed) { "$trimmed`n`n$section`n" } else { "$section`n" }
  }

  Write-Utf8NoBom -Path $FilePath -Content $nextContent
}

if ($Selected.Contains('antigravity')) {
  $pluginDir = Join-Path $HomeDir '.gemini\config\plugins\inquisitor'
  $legacySkill = Join-Path $pluginDir 'skills\inquisitor-learn'
  if (Test-Path $legacySkill) { Remove-Item -Recurse -Force $legacySkill }

  Write-Utf8NoBom -Path (Join-Path $pluginDir 'plugin.json') -Content $PluginJsonContent
  Write-Utf8NoBom -Path (Join-Path $pluginDir 'skills\inquisitor\SKILL.md') -Content $SkillContent

  $mcpConfig = @{
    mcpServers = @{
      inquisitor = @{
        command = $BinDest
        args = @()
      }
    }
  } | ConvertTo-Json -Depth 10
  Write-Utf8NoBom -Path (Join-Path $pluginDir 'mcp_config.json') -Content ($mcpConfig + "`n")
  Write-Host "Antigravity: installed plugin to $pluginDir"
}

if ($Selected.Contains('claude')) {
  $legacySkill = Join-Path $HomeDir '.claude\skills\inquisitor-learn'
  if (Test-Path $legacySkill) { Remove-Item -Recurse -Force $legacySkill }

  Write-Utf8NoBom -Path (Join-Path $HomeDir '.claude\skills\inquisitor\SKILL.md') -Content $SkillContent
  $claudeJson = Join-Path $HomeDir '.claude.json'
  Upsert-JsonMcpServer -FilePath $claudeJson -RootKey 'mcpServers' -ServerConfig @{
    command = $BinDest
    args = @()
  }
  Write-Host "Claude Code: installed skill & registered MCP in $claudeJson"
}

if ($Selected.Contains('codex')) {
  $legacySkill = Join-Path $HomeDir '.codex\skills\inquisitor-learn'
  if (Test-Path $legacySkill) { Remove-Item -Recurse -Force $legacySkill }

  Write-Utf8NoBom -Path (Join-Path $HomeDir '.codex\skills\inquisitor\SKILL.md') -Content $SkillContent
  $codexToml = Join-Path $HomeDir '.codex\config.toml'
  Upsert-CodexToml -FilePath $codexToml -BinPath $BinDest
  Write-Host "Codex: installed skill & registered MCP in $codexToml"
}

if ($Selected.Contains('copilot')) {
  $legacySkill = Join-Path $HomeDir '.copilot\skills\inquisitor-learn'
  if (Test-Path $legacySkill) { Remove-Item -Recurse -Force $legacySkill }

  Write-Utf8NoBom -Path (Join-Path $HomeDir '.copilot\skills\inquisitor\SKILL.md') -Content $SkillContent
  $copilotMcp = Join-Path $HomeDir '.copilot\mcp-config.json'
  Upsert-JsonMcpServer -FilePath $copilotMcp -RootKey 'mcpServers' -ServerConfig @{
    command = $BinDest
    args = @()
  }

  $appData = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $HomeDir 'AppData\Roaming' }
  $vscodeMcp = Join-Path $appData 'Code\User\mcp.json'
  Upsert-JsonMcpServer -FilePath $vscodeMcp -RootKey 'servers' -ServerConfig @{
    type = 'stdio'
    command = $BinDest
    args = @()
  }
  Write-Host "GitHub Copilot: installed skill, CLI MCP ($copilotMcp), and VS Code MCP ($vscodeMcp)"
}

if ($Selected.Contains('openclaw')) {
  $stateDir = if ($env:OPENCLAW_STATE_DIR) { $env:OPENCLAW_STATE_DIR } else { Join-Path $HomeDir '.openclaw' }
  $skillPath = Join-Path $stateDir 'skills\inquisitor\SKILL.md'
  Write-Utf8NoBom -Path $skillPath -Content $SkillContent

  $openclawConfig = if ($env:OPENCLAW_CONFIG_PATH) { $env:OPENCLAW_CONFIG_PATH } else { Join-Path $stateDir 'openclaw.json' }
  $registeredViaCli = $false
  if (Get-Command openclaw -ErrorAction SilentlyContinue) {
    $serverJson = (@{ command = $BinDest; args = @() } | ConvertTo-Json -Compress)
    & openclaw mcp set inquisitor $serverJson | Out-Null
    if ($LASTEXITCODE -eq 0) {
      $registeredViaCli = $true
      Write-Host "OpenClaw: installed skill to $skillPath & registered MCP via openclaw CLI"
    }
  }

  if (-not $registeredViaCli) {
    $obj = $null
    if (Test-Path $openclawConfig) {
      $raw = (Get-Content -Raw -Path $openclawConfig).Trim()
      if ($raw) { $obj = $raw | ConvertFrom-Json }
    }
    if (-not $obj) { $obj = New-Object PSObject }
    if (-not $obj.PSObject.Properties['mcp'] -or -not $obj.mcp) {
      $obj | Add-Member -NotePropertyName 'mcp' -NotePropertyValue (New-Object PSObject) -Force
    }
    if (-not $obj.mcp.PSObject.Properties['servers'] -or -not $obj.mcp.servers) {
      $obj.mcp | Add-Member -NotePropertyName 'servers' -NotePropertyValue (New-Object PSObject) -Force
    }
    $serverObj = New-Object PSObject
    $serverObj | Add-Member -NotePropertyName 'command' -NotePropertyValue $BinDest -Force
    $serverObj | Add-Member -NotePropertyName 'args' -NotePropertyValue @() -Force
    $obj.mcp.servers | Add-Member -NotePropertyName 'inquisitor' -NotePropertyValue $serverObj -Force
    $json = ($obj | ConvertTo-Json -Depth 10) + "`n"
    Write-Utf8NoBom -Path $openclawConfig -Content $json
    Write-Host "OpenClaw: installed skill & registered MCP in $openclawConfig"
  }
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "1. Restart or reload your IDE so it picks up the Inquisitor MCP server."
if ($Selected.Contains('antigravity')) {
  Write-Host '   - Antigravity: Enable "inquisitor" in the Plugins UI.'
}
if ($Selected.Contains('copilot')) {
  Write-Host '   - VS Code (GitHub Copilot): Run "Developer: Reload Window" and switch Copilot Chat to Agent mode.'
}
Write-Host '2. Open a practice repo and summon your coach with /inquisitor (or say "Hey Inquisitor").'
