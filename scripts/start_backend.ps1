# Inicia o backend em segundo plano, sem janela, em http://127.0.0.1:8765.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pythonw = Join-Path $root '.venv\Scripts\pythonw.exe'
$dataDir = Join-Path $env:LOCALAPPDATA 'EscopetaLoad'
$log = Join-Path $dataDir 'backend.log'

function Test-Backend {
    try { (Invoke-RestMethod 'http://127.0.0.1:8765/api/health' -TimeoutSec 2).status -eq 'ok' } catch { $false }
}

if (Test-Backend) {
    Write-Host 'Backend já está rodando em http://127.0.0.1:8765'
    exit 0
}
if (-not (Test-Path $pythonw)) { throw 'Ambiente não encontrado. Rode Instalar_EscopetaLoad.bat ou .\scripts\setup.ps1 primeiro.' }

New-Item -ItemType Directory -Force $dataDir | Out-Null
# Rotação simples: mantém só o log anterior quando passa de 5 MB
if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.1" -Force }

# FFmpeg instalado pelo WinGet mas fora do PATH: aponta o backend direto para ele
if (-not $env:FFMPEG_PATH -and -not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    $found = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { $env:FFMPEG_PATH = $found.FullName }
}

# Sem -Redirect*: com redirecionamento o processo herdaria os handles deste terminal e o prenderia
$env:ESCOPETALOAD_LOG = $log
$proc = Start-Process $pythonw -ArgumentList 'app.py' -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -PassThru
Set-Content -Path (Join-Path $dataDir 'backend.pid') -Value $proc.Id

for ($i = 0; $i -lt 30; $i++) {
    if (Test-Backend) {
        Write-Host "Backend iniciado em http://127.0.0.1:8765 (log: $log)" -ForegroundColor Green
        exit 0
    }
    if ($proc.HasExited) { break }
    Start-Sleep -Milliseconds 500
}

Write-Host "O backend não respondeu. Últimas linhas de ${log}:" -ForegroundColor Red
if (Test-Path $log) { Get-Content $log -Tail 20 }
exit 1
