#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'Node.js 18+ is required. Install it from https://nodejs.org/ and try again.'
  exit 1
}

node (Join-Path $PSScriptRoot 'install.mjs') @args
exit $LASTEXITCODE
