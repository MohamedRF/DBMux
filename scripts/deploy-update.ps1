<#
.SYNOPSIS
    Pulls the latest published DBMux image and recreates the service.

.DESCRIPTION
    Runs the update sequence: docker compose down -> pull -> up -d.
    The database volume (dbmux_data) and secrets are not touched.

.PARAMETER Code
    Also run `git pull --ff-only` first. Not needed for image-only updates.

.EXAMPLE
    .\scripts\deploy-update.ps1

.EXAMPLE
    .\scripts\deploy-update.ps1 -Code
#>
param([switch]$Code)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Invoke-Native {
    param([string]$File, [string[]]$Arguments)
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$File $Arguments failed with exit code $LASTEXITCODE"
    }
}

if ($Code) {
    Invoke-Native git @('pull', '--ff-only')
}
Invoke-Native docker @('compose', 'down')
Invoke-Native docker @('compose', 'pull')
Invoke-Native docker @('compose', 'up', '-d')
Invoke-Native docker @('compose', 'ps')
Write-Host "DBMux updated. Follow logs with: docker compose logs -f dbmux"
