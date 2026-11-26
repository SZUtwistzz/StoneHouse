param([switch]$Once)
$ErrorActionPreference = 'Stop'
$settings = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'receiver.json') | ConvertFrom-Json

function Send-Snapshot {
    $sample = (& (Join-Path $PSScriptRoot 'windows-metrics.ps1')) | ConvertFrom-Json
    $sample.PSObject.Properties.Remove('at')
    if ($null -ne $sample.PSObject.Properties['disks'] -and $null -ne $sample.disks) {
        $sample.disks = @($sample.disks)
    }
    $body = [Text.Encoding]::UTF8.GetBytes(($sample | ConvertTo-Json -Compress -Depth 4))
    $request = [Net.HttpWebRequest]::Create($settings.endpoint)
    $request.Method = 'POST'
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 12000
    $request.ReadWriteTimeout = 12000
    $request.ContentType = 'application/json'
    $request.ContentLength = $body.Length
    $stream = $request.GetRequestStream()
    try { $stream.Write($body, 0, $body.Length) } finally { $stream.Dispose() }
    $response = $request.GetResponse()
    try {
        if ([int]$response.StatusCode -ne 204) { throw 'Stone House did not acknowledge this sample.' }
    } finally { $response.Dispose() }
}

if ($Once) { Send-Snapshot; return }
$created = $false
$lock = New-Object Threading.Mutex($true, 'Local\StoneHouseWindowsMetrics', [ref]$created)
if (!$created) { $lock.Dispose(); return }
try {
    while ($true) {
        try { Send-Snapshot } catch { Write-Verbose 'No receipt. Will retry with fresh measurements.' }
        Start-Sleep -Seconds 60
    }
} finally { $lock.ReleaseMutex(); $lock.Dispose() }
