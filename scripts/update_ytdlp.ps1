# Atualiza o yt-dlp da .venv (o YouTube muda com frequência) e reinicia o backend se estiver rodando.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { throw 'Ambiente não encontrado. Rode .\scripts\setup.ps1 primeiro.' }

& $python -m pip install --disable-pip-version-check -q -U yt-dlp
if ($LASTEXITCODE) { throw 'Falha ao atualizar o yt-dlp.' }
Write-Host "yt-dlp atualizado: $(& $python -m yt_dlp --version)" -ForegroundColor Green

$running = try { (Invoke-RestMethod 'http://127.0.0.1:8765/api/health' -TimeoutSec 2).status -eq 'ok' } catch { $false }
if ($running) {
    & "$PSScriptRoot\stop_backend.ps1"
    & "$PSScriptRoot\start_backend.ps1"
}
