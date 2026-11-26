# Read-only hardware snapshot. All capacity values use GiB.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$cpu = @(Get-CimInstance Win32_Processor)
$os = Get-CimInstance Win32_OperatingSystem
$logicalDisks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Where-Object { $_.Size -gt 0 } | Sort-Object DeviceID)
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
if ($logicalDisks.Count -gt 0) {
    $disks = @()
    $sumTotal = 0.0
    $sumUsed = 0.0
    foreach ($d in $logicalDisks) {
        $totalGb = [math]::Round($d.Size / 1GB, 1)
        if ($totalGb -le 0) { continue }
        $usedGb = [math]::Min($totalGb, [math]::Max(0.0, [math]::Round(($d.Size - $d.FreeSpace) / 1GB, 1)))
        $driveId = ($d.DeviceID -replace ':$', '').ToLowerInvariant()
        $volName = if ($d.VolumeName) { $d.VolumeName.Trim() } else { '' }
        if (-not $volName -and $d.DeviceID -eq $env:SystemDrive) { $volName = '系统' }
        $label = if ($volName) { "$($d.DeviceID) $volName" } else { "$($d.DeviceID)" }
        if ($label.Length -gt 60) { $label = $label.Substring(0, 60) }
        $disks += [ordered]@{ id = $driveId; name = $label; usedGb = $usedGb; totalGb = $totalGb }
        $sumTotal += $totalGb
        $sumUsed += $usedGb
    }
    if ($disks.Count -gt 0) {
        $result.diskTotalGb = [math]::Round($sumTotal, 1)
        $result.diskUsedGb = [math]::Min($result.diskTotalGb, [math]::Round($sumUsed, 1))
        $result.disks = @($disks)
    }
}
$virtualGpuRe = '(?i)\b(Virtual|GameViewer|Parsec|Sunlogin|Oray|ToDesk|AnyDesk|TeamViewer|RustDesk|Spacedesk|IddSample|Indirect Display|Remote Display|Basic Display|Basic Render|Mirage|Citrix|VMware|VirtualBox|Hyper-V|QXL|VirtIO|Bochs|LuminonCore|Meta Virtual|Oculus Virtual)\b'
$discreteGpuRe = '(?i)\b(NVIDIA|GeForce|RTX|GTX|Quadro|Tesla|Radeon\s+(RX|Pro|VII|R[579])|Intel.*\bArc\b)\b'
$rawGpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name -Unique | Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_.Trim() })
$realGpus = @($rawGpus | Where-Object { $_ -notmatch $virtualGpuRe })
$discreteGpus = @($realGpus | Where-Object { $_ -match $discreteGpuRe })
$pickedGpus = if ($discreteGpus.Count -gt 0) { $discreteGpus } elseif ($realGpus.Count -gt 0) { $realGpus } else { $rawGpus }
if ($pickedGpus.Count -gt 0) {
    $gpuText = ($pickedGpus -join ' / ')
    if ($gpuText.Length -gt 160) { $gpuText = $gpuText.Substring(0, 160) }
    $result.gpuModel = $gpuText
}
$result | ConvertTo-Json -Compress -Depth 4
