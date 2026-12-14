# Instalador do EscopetaLoad (chamado por Instalar_EscopetaLoad.bat).
# Copia o pacote para uma pasta permanente, instala Python/FFmpeg se faltarem, cria a .venv,
# ativa o início automático, sobe o backend e abre o guia da extensão.
# -Test: instala só os arquivos e a .venv (sem parar/iniciar backend, autostart ou abrir janelas).
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'EscopetaLoad\app'),
    [switch]$Test
)
# Continue: no PowerShell 5.1, avisos no stderr de pip/winget virariam erros fatais; checamos $LASTEXITCODE
$ErrorActionPreference = 'Continue'
$src = Split-Path -Parent $PSScriptRoot

function Write-Step($text) { Write-Host "`n>> $text" -ForegroundColor Cyan }
function Stop-Install($text) {
    Write-Host "`n$text" -ForegroundColor Red
    exit 1
}

function Update-Path {
    # O winget altera o PATH no Registro; recarrega para achar o que acabou de ser instalado sem reiniciar
    $env:PATH = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Find-Python {
    $candidates = @()
    if (Get-Command py -ErrorAction SilentlyContinue) { $candidates += (& py -3 -c 'import sys; print(sys.executable)' 2>$null) }
    # O python.exe de WindowsApps é só um atalho para a Microsoft Store
    $candidates += (Get-Command python -All -ErrorAction SilentlyContinue | Where-Object Source -NotLike '*WindowsApps*').Source
    $candidates += (Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending).FullName
    foreach ($exe in $candidates | Where-Object { $_ }) {
        if ((& $exe -c 'import sys; print(sys.version_info >= (3, 10))' 2>$null) -eq 'True') { return $exe }
    }
    return $null
}

function Find-FFmpeg {
    $cmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return (Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\ffmpeg.exe" -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}

function Install-WithWinget($id, [string[]]$extra = @()) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { return $false }
    Write-Host "Instalando $id pelo winget (pode levar alguns minutos)..."
    winget install --id $id -e --accept-package-agreements --accept-source-agreements --silent @extra
    Update-Path
    return $true
}

try {
    Write-Host '=== Instalador do EscopetaLoad ===' -ForegroundColor Green
    Write-Host "Destino: $InstallDir"

    Write-Step 'Passo 1/5: copiando arquivos'
    if (-not $Test -and (Test-Path "$InstallDir\scripts\stop_backend.ps1")) { & "$InstallDir\scripts\stop_backend.ps1" }
    New-Item -ItemType Directory -Force $InstallDir -ErrorAction Stop | Out-Null
    if ((Resolve-Path $src).Path -ne (Resolve-Path $InstallDir).Path) {
        foreach ($item in 'backend', 'scripts', 'extensao', 'Atualizar_EscopetaLoad.bat', 'Desinstalar_EscopetaLoad.bat', 'guia_extensao.html') {
            if (-not (Test-Path "$src\$item")) { Stop-Install "Arquivo do pacote não encontrado: $item. Extraia o EscopetaLoad.zip inteiro e tente de novo." }
            Remove-Item "$InstallDir\$item" -Recurse -Force -ErrorAction SilentlyContinue  # a .venv é preservada
            Copy-Item "$src\$item" "$InstallDir\$item" -Recurse -Force -ErrorAction Stop
        }
    }

    Write-Step 'Passo 2/5: verificando Python 3.10+ e FFmpeg'
    Update-Path
    $python = Find-Python
    if (-not $python -and (Install-WithWinget 'Python.Python.3.12' @('--scope', 'user'))) { $python = Find-Python }
    if (-not $python) {
        Stop-Install ("Não foi possível encontrar nem instalar o Python 3.10 ou mais novo.`n" +
            "Instale manualmente em https://www.python.org/downloads/ (marque 'Add python.exe to PATH')`n" +
            'e depois dê duplo clique em Instalar_EscopetaLoad.bat de novo.')
    }
    Write-Host "Python: $python"

    $ffmpeg = Find-FFmpeg
    if (-not $ffmpeg -and (Install-WithWinget 'Gyan.FFmpeg')) { $ffmpeg = Find-FFmpeg }
    if ($ffmpeg) {
        Write-Host "FFmpeg: $ffmpeg"
    } else {
        Write-Host ("Aviso: FFmpeg não encontrado. Vídeos em alta qualidade e MP3 podem não funcionar.`n" +
            "Instale depois em https://www.gyan.dev/ffmpeg/builds/ ou com: winget install Gyan.FFmpeg") -ForegroundColor Yellow
    }

    Write-Step 'Passo 3/5: preparando o ambiente do backend (pode levar alguns minutos)'
    $venvPython = "$InstallDir\.venv\Scripts\python.exe"
    if (-not (Test-Path $venvPython)) {
        & $python -m venv "$InstallDir\.venv"
        if ($LASTEXITCODE) { Stop-Install 'Falha ao criar o ambiente Python (.venv).' }
    }
    & $venvPython -m pip install --disable-pip-version-check -q -r "$InstallDir\backend\requirements.txt"
    if ($LASTEXITCODE) { Stop-Install 'Falha ao instalar as dependências. Verifique sua internet e tente de novo.' }

    Write-Step 'Passo 4/5: ativando o início automático e iniciando o backend'
    if (-not $Test) {
        & "$InstallDir\scripts\autostart.ps1" -Install
        & "$InstallDir\scripts\start_backend.ps1"
        if ($LASTEXITCODE) { Stop-Install "O backend não iniciou. Veja o log em $env:LOCALAPPDATA\EscopetaLoad\backend.log" }
    }

    Write-Step 'Passo 5/5: abrindo o guia para carregar a extensão no navegador'
    $extDir = "$InstallDir\extensao"
    $guide = "$InstallDir\guia_extensao.html"
    $html = [IO.File]::ReadAllText($guide).Replace('{{PASTA_EXTENSAO}}', [Net.WebUtility]::HtmlEncode($extDir))
    [IO.File]::WriteAllText($guide, $html)
    if (-not $Test) {
        Start-Process $guide
        Start-Process explorer.exe "`"$extDir`""
    }

    Write-Host "`nTudo pronto! Siga o guia que abriu no navegador para ativar a extensão." -ForegroundColor Green
    Write-Host "O EscopetaLoad ficou instalado em $InstallDir (a pasta do .zip já pode ser apagada)."
} catch {
    Stop-Install "Erro inesperado: $($_.Exception.Message)"
}
