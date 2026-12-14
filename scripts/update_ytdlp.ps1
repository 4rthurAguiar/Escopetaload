# Atualiza o yt-dlp da .venv (o YouTube muda com frequência) e (re)inicia o backend.
$ErrorActionPreference = 'Continue'  # avisos do pip no stderr não devem abortar; checamos $LASTEXITCODE
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
    Write-Host 'EscopetaLoad não instalado: dê duplo clique em Instalar_EscopetaLoad.bat (ou rode .\scripts\setup.ps1).' -ForegroundColor Red
    exit 1
}

& $python -m pip install --disable-pip-version-check -q -U yt-dlp
if ($LASTEXITCODE) {
    Write-Host 'Falha ao atualizar o yt-dlp. Verifique sua internet e tente de novo.' -ForegroundColor Red
    exit 1
}
Write-Host "yt-dlp atualizado: $(& $python -m yt_dlp --version)" -ForegroundColor Green

& "$PSScriptRoot\stop_backend.ps1"
& "$PSScriptRoot\start_backend.ps1"
