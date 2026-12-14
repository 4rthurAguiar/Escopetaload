# Liga/desliga o início automático do backend no login do Windows (atalho na pasta Inicializar, sem admin).
param([switch]$Install, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'EscopetaLoad Backend.lnk'

if ($Install) {
    $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    $lnk.TargetPath = Join-Path $PSHOME 'powershell.exe'
    $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSScriptRoot\start_backend.ps1`""
    $lnk.WorkingDirectory = Split-Path -Parent $PSScriptRoot
    $lnk.WindowStyle = 7  # minimizado: evita piscar uma janela no login
    $lnk.Save()
    Write-Host "Início automático ativado: $shortcut" -ForegroundColor Green
} elseif ($Uninstall) {
    Remove-Item $shortcut -ErrorAction SilentlyContinue
    Write-Host 'Início automático desativado.' -ForegroundColor Green
} else {
    Write-Host 'Uso: .\scripts\autostart.ps1 -Install | -Uninstall'
}
