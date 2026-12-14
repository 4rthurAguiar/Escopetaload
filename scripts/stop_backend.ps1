# Encerra o backend: o processo que escuta a porta 8765 e o lançador salvo em backend.pid.
$ErrorActionPreference = 'Stop'
$pidFile = Join-Path $env:LOCALAPPDATA 'EscopetaLoad\backend.pid'

# O pythonw.exe da .venv é só um lançador: o servidor real é o processo filho dono da porta
$ids = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess)
if (Test-Path $pidFile) { $ids += [int](Get-Content $pidFile) }

$stopped = $false
foreach ($id in $ids | Select-Object -Unique) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -like 'python*') {
        Stop-Process -Id $id -Force -Confirm:$false
        $stopped = $true
    }
}
Remove-Item $pidFile -ErrorAction SilentlyContinue

if ($stopped) { Write-Host 'Backend encerrado.' -ForegroundColor Green } else { Write-Host 'O backend não estava rodando.' }
