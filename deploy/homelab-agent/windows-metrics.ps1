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

# Optional local service probes configured in apps.json alongside this script.
# Emits only descriptive labels and status/latency — never raw URLs, IPs, or credentials.
$appsConfigPath = Join-Path $PSScriptRoot 'apps.json'
if (Test-Path -LiteralPath $appsConfigPath) {
    $specs = @(Get-Content -LiteralPath $appsConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json)
    $appResults = @()
    foreach ($spec in $specs) {
        if (-not $spec.key -or -not $spec.check -or -not $spec.check.type) { continue }
        $timeoutMs = if ($spec.check.timeoutMs) { [int]$spec.check.timeoutMs } else { 2000 }
        $degradedMs = if ($spec.check.degradedMs) { [int]$spec.check.degradedMs } else { 800 }
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $status = 'down'
        $latencyMs = $null
        try {
            if ($spec.check.type -eq 'http' -and $spec.check.url) {
                $expected = if ($spec.check.expectedStatus) { [int]$spec.check.expectedStatus } else { 200 }
                $resp = Invoke-WebRequest -Uri $spec.check.url -Method Get -TimeoutSec ([math]::Max(1, [math]::Ceiling($timeoutMs / 1000.0))) -UseBasicParsing
                $sw.Stop()
                $latencyMs = [math]::Round($sw.Elapsed.TotalMilliseconds)
                if ([int]$resp.StatusCode -eq $expected) {
                    $status = if ($latencyMs -ge $degradedMs) { 'degraded' } else { 'up' }
                }
            } elseif ($spec.check.type -eq 'tcp' -and $spec.check.host -and $spec.check.port) {
                $client = [System.Net.Sockets.TcpClient]::new()
                try {
                    $task = $client.ConnectAsync($spec.check.host, [int]$spec.check.port)
                    if ($task.Wait($timeoutMs) -and $client.Connected) {
                        $sw.Stop()
                        $latencyMs = [math]::Round($sw.Elapsed.TotalMilliseconds)
                        $status = if ($latencyMs -ge $degradedMs) { 'degraded' } else { 'up' }
                    }
                } finally {
                    $client.Dispose()
                }
            }
        } catch {
            $sw.Stop()
            $status = 'down'
        }
        $entry = [ordered]@{ key = [string]$spec.key; status = $status }
        if ($spec.name) { $entry.name = [string]$spec.name }
        if ($spec.portLabel) { $entry.portLabel = [string]$spec.portLabel }
        if ($spec.description) { $entry.description = [string]$spec.description }
        if ($null -ne $latencyMs) { $entry.latencyMs = $latencyMs }
        $appResults += $entry
    }
    if ($appResults.Count -gt 0) { $result.apps = $appResults }
}

$result | ConvertTo-Json -Compress -Depth 4
