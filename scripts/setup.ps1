# Prepara o EscopetaLoad: .venv do backend, checagem do ffmpeg e build da extensão.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'

if (-not (Test-Path $python)) {
    Write-Host 'Criando ambiente virtual em .venv...'
    if (Get-Command py -ErrorAction SilentlyContinue) { py -3 -m venv "$root\.venv" } else { python -m venv "$root\.venv" }
    if ($LASTEXITCODE) { throw 'Falha ao criar a .venv. Instale o Python 3.10+ (winget install Python.Python.3.12).' }
}

Write-Host 'Instalando dependências do backend...'
& $python -m pip install --disable-pip-version-check -q -r "$root\backend\requirements.txt"
if ($LASTEXITCODE) { throw 'Falha ao instalar backend\requirements.txt.' }

$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ffmpeg -and (Test-Path "$env:LOCALAPPDATA\Microsoft\WinGet\Links\ffmpeg.exe")) {
    Write-Host 'ffmpeg instalado pelo WinGet, mas fora do PATH deste terminal: abra um novo terminal.' -ForegroundColor Yellow
} elseif (-not $ffmpeg) {
    Write-Host 'ffmpeg não encontrado: MP3 e vídeos em alta qualidade não funcionarão.' -ForegroundColor Yellow
    Write-Host '  Instale com: winget install Gyan.FFmpeg   (depois abra um novo terminal)' -ForegroundColor Yellow
} else {
    Write-Host "ffmpeg: $($ffmpeg.Source)"
}

if (Get-Command npm -ErrorAction SilentlyContinue) {
    Write-Host 'Gerando a extensão em extension\dist...'
    Push-Location "$root\extension"
    try {
        npm install --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'npm install falhou.' }
        npm run build
        if ($LASTEXITCODE) { throw 'npm run build falhou.' }
    } finally {
        Pop-Location
    }
} else {
    Write-Host 'npm não encontrado: instale o Node.js (winget install OpenJS.NodeJS.LTS) e rode este script de novo para gerar extension\dist.' -ForegroundColor Yellow
}

Write-Host 'Pronto! Inicie o backend com .\scripts\start_backend.ps1' -ForegroundColor Green
