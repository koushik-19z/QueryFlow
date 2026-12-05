<#
.SYNOPSIS
  Start the QueryFlow API for local development in embedded-PostgreSQL mode.

.DESCRIPTION
  No Docker and no system PostgreSQL are needed: the API starts a private
  PostgreSQL (pip package "pgserver") under QF_DATA_DIR, creates the platform and
  University demo databases, the reader/writer/owner roles, runs migrations and
  seeds the demo accounts:

      demo@queryflow.test   / demo-password-123    (owner of "Demo Workspace")
      viewer@queryflow.test / viewer-password-123  (viewer)

  The repo path may contain spaces; every path below is quoted.

.EXAMPLE
  .\infra\scripts\dev.ps1
  .\infra\scripts\dev.ps1 -Port 8010 -DataDir "D:\qf-data" -Reload
  .\infra\scripts\dev.ps1 -Python "C:\path\to\venv\Scripts\python.exe"
#>
[CmdletBinding()]
param(
    [string]$Python = "",
    [int]$Port = 0,
    [string]$BindHost = "",
    [string]$DataDir = "",
    [switch]$Reload
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path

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

$env:QF_EMBEDDED_PG = "1"
if ($DataDir) { $env:QF_DATA_DIR = $DataDir }

$runner = Join-Path $RepoRoot "infra\scripts\run_local.py"
$runArgs = @($runner)
if ($BindHost) { $runArgs += @("--host", $BindHost) }
if ($Port -gt 0) { $runArgs += @("--port", "$Port") }
if ($Reload) { $runArgs += "--reload" }

Write-Host "Starting QueryFlow API with $Python"
& $Python @runArgs
exit $LASTEXITCODE
