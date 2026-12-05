<#
.SYNOPSIS
  One command to run the whole QueryFlow prototype on Windows: builds the web
  app if apps/web/dist is missing, then starts the API on port 8000, which also
  serves the built web app at http://127.0.0.1:8000/.

.DESCRIPTION
  Embedded-PostgreSQL mode (no Docker, no system PostgreSQL). The first start
  creates the platform and University demo databases under QF_DATA_DIR
  (default <repo>\.qf-data), runs migrations and seeds the demo accounts:

      demo@queryflow.test   / demo-password-123    (owner of "Demo Workspace")
      viewer@queryflow.test / viewer-password-123  (viewer)

  AI features need MODEL_API_KEY in <repo>\.env (see .env.example).
  The repo path may contain spaces; every path below is quoted.

  Cross-platform equivalent (from services/api, after `npm ci && npm run build`
  in apps/web):

      python -m app --port 8000
      # or: QF_EMBEDDED_PG=1 uvicorn app.main:app --host 127.0.0.1 --port 8000

.EXAMPLE
  .\infra\scripts\start.ps1
  .\infra\scripts\start.ps1 -Rebuild
  .\infra\scripts\start.ps1 -Port 8010 -DataDir "D:\qf-data"
  .\infra\scripts\start.ps1 -Python "C:\path\to\venv\Scripts\python.exe" -NodeDir "C:\path\to\node"
#>
[CmdletBinding()]
param(
    [string]$Python = "",
    [string]$NodeDir = "",
    [int]$Port = 8000,
    [string]$BindHost = "127.0.0.1",
    [string]$DataDir = "",
    [switch]$Rebuild,
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$WebDir = Join-Path $RepoRoot "apps\web"
$DistIndex = Join-Path $WebDir "dist\index.html"

# ---- Python ---------------------------------------------------------------------------------
if (-not $Python) {
    $candidates = @(
        (Join-Path $RepoRoot ".venv\Scripts\python.exe"),
        (Join-Path $RepoRoot "services\api\.venv\Scripts\python.exe")
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) { $Python = $candidate; break }
    }
    if (-not $Python) { $Python = "python" }
}

# ---- Web build (only when dist is missing, or -Rebuild) ---------------------------------------
$needBuild = $Rebuild -or -not (Test-Path -LiteralPath $DistIndex)
if ($needBuild -and -not $SkipBuild) {
    if ($NodeDir) { $env:Path = "$NodeDir;" + $env:Path }
    $npm = Get-Command "npm.cmd" -ErrorAction SilentlyContinue
    if (-not $npm) { $npm = Get-Command "npm" -ErrorAction SilentlyContinue }
    if (-not $npm) {
        throw "npm was not found. Install Node.js 20+ or pass -NodeDir <folder containing node.exe and npm.cmd>."
    }
    Push-Location -LiteralPath $WebDir
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $WebDir "node_modules"))) {
            Write-Host "Installing web dependencies (npm ci)..."
            & $npm.Source ci
            if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE." }
        }
        Write-Host "Building the web app (npm run build)..."
        & $npm.Source run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE." }
    }
    finally {
        Pop-Location
    }
}
elseif (-not (Test-Path -LiteralPath $DistIndex)) {
    Write-Warning "apps\web\dist is missing and -SkipBuild was given: the API will run without the web app."
}

# ---- API ------------------------------------------------------------------------------------
$env:QF_EMBEDDED_PG = "1"
if ($DataDir) { $env:QF_DATA_DIR = $DataDir }

$runner = Join-Path $RepoRoot "infra\scripts\run_local.py"
Write-Host "Starting QueryFlow on http://${BindHost}:$Port  (Ctrl+C to stop)"
& $Python $runner --host $BindHost --port "$Port"
exit $LASTEXITCODE
