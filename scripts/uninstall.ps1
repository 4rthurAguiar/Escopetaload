# Desinstalador do EscopetaLoad (chamado por Desinstalar_EscopetaLoad.bat).
# -Test: não para o backend nem mexe no autostart (para testar com -DataDir isolado).
param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'EscopetaLoad'),
    [switch]$Test
)
$ErrorActionPreference = 'Continue'
# Sai da pasta que será apagada: o Windows não remove uma pasta em uso como diretório atual
Set-Location $env:TEMP

Write-Host '=== Desinstalar o EscopetaLoad ===' -ForegroundColor Yellow
if (-not $Test) {
    & "$PSScriptRoot\stop_backend.ps1"
    & "$PSScriptRoot\autostart.ps1" -Uninstall
}

$answer = Read-Host "`nApagar a pasta $DataDir (programa, ambiente Python e logs)? (S/N)"
if ($answer -match '^\s*[sS]') {
    Start-Sleep -Seconds 1  # dá tempo de o Windows liberar os arquivos do backend encerrado
    Remove-Item $DataDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $DataDir) {
        Write-Host "Não foi possível apagar tudo. Feche janelas abertas nessa pasta e apague manualmente: $DataDir" -ForegroundColor Red
    } else {
        Write-Host 'Arquivos do EscopetaLoad removidos.' -ForegroundColor Green
    }
} else {
    Write-Host 'Pasta mantida.'
}

Write-Host "`nÚltimo passo: remova a extensão do navegador."
Write-Host 'Abra chrome://extensions (ou edge://extensions / brave://extensions), encontre o EscopetaLoad e clique em Remover.'
