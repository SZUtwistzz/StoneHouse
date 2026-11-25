$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'StoneHouse\DeviceMonitor'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
foreach ($file in @('windows-metrics.ps1', 'report-windows.ps1', 'receiver.json')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $dir -Force
}
$report = Join-Path $dir 'report-windows.ps1'
& $report -Once
$exe = Join-Path $PSHOME 'powershell.exe'
$argsLine = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $report + '"'
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut((Join-Path $startup 'Stone House Device Monitor.lnk'))
$link.TargetPath = $exe
$link.Arguments = $argsLine
$link.WorkingDirectory = $dir
$link.WindowStyle = 7
$link.Save()
Start-Process -FilePath $exe -ArgumentList $argsLine -WindowStyle Hidden
Write-Host 'Stone House received the first hardware sample. Automatic monitoring is enabled.'
