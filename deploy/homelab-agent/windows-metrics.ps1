# Read-only hardware snapshot. All capacity values use GiB.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$cpu = @(Get-CimInstance Win32_Processor)
$os = Get-CimInstance Win32_OperatingSystem
$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$env:SystemDrive'"
$result = [ordered]@{ at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
if ($cpu) {
    $result.cpuModel = ($cpu.Name | Select-Object -Unique) -join ' / '
    $load = $cpu | Where-Object { $null -ne $_.LoadPercentage } | Measure-Object -Property LoadPercentage -Average
    if ($load.Count) { $result.cpuPercent = [math]::Round($load.Average, 1) }
}
if ($os.TotalVisibleMemorySize -gt 0) {
    $result.memTotalGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
    $result.memUsedGb = [math]::Round(($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB, 1)
}
if ($disk.Size -gt 0) {
    $result.diskTotalGb = [math]::Round($disk.Size / 1GB, 1)
    $result.diskUsedGb = [math]::Round(($disk.Size - $disk.FreeSpace) / 1GB, 1)
}
$gpu = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name -Unique)
if ($gpu) { $result.gpuModel = $gpu -join ' / ' }
$result | ConvertTo-Json -Compress
