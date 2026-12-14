# Gera release\EscopetaLoad.zip: instaladores .bat, guia, backend (só código), scripts e extensão compilada.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$zip = Join-Path $root 'release\EscopetaLoad.zip'
$stage = Join-Path ([IO.Path]::GetTempPath()) "escopetaload-release-$PID"

Push-Location "$root\extension"
try {
    if (-not (Test-Path node_modules)) { npm ci --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm ci falhou.' } }
    npm run build
    if ($LASTEXITCODE) { throw 'npm run build falhou.' }
} finally {
    Pop-Location
}

Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$stage\backend", "$stage\scripts" | Out-Null
try {
    Copy-Item "$root\installer\*" $stage
    Copy-Item "$root\backend\*.py", "$root\backend\requirements.txt" "$stage\backend"
    # setup.ps1 e build_release.ps1 são só para desenvolvimento
    foreach ($script in 'install', 'uninstall', 'start_backend', 'stop_backend', 'autostart', 'update_ytdlp') {
        Copy-Item "$root\scripts\$script.ps1" "$stage\scripts"
    }
    Copy-Item "$root\extension\dist" "$stage\extensao" -Recurse

    New-Item -ItemType Directory -Force (Split-Path $zip) | Out-Null
    Remove-Item $zip -ErrorAction SilentlyContinue
    # ZipFile (e não Compress-Archive do PowerShell 5.1) grava os caminhos com "/" como o padrão ZIP exige
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, 'Optimal', $false)
} finally {
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host "Pacote gerado: $zip ($([math]::Round((Get-Item $zip).Length / 1KB)) KB)" -ForegroundColor Green
