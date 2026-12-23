
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

while ($null -ne ($request = [Console]::ReadLine())) {
    if ($request -ne 'sample') { continue }

    $memoryBytes = $null
    $totalMemoryBytes = $null
    try {
        $os = Get-CimInstance -ClassName Win32_OperatingSystem -Property TotalVisibleMemorySize, FreePhysicalMemory
        if ($null -ne $os.TotalVisibleMemorySize -and $null -ne $os.FreePhysicalMemory) {
            $totalMemoryBytes = [long]$os.TotalVisibleMemorySize * 1KB
            $memoryBytes = $totalMemoryBytes - [long]$os.FreePhysicalMemory * 1KB
        }
    } catch {}

    $cpuPercent = $null
    try {
        $processor = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -Property PercentProcessorTime
        $cpuPercent = $processor.PercentProcessorTime
    } catch {}

    $processes = $null
    try {
        $processes = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, CreationDate, WorkingSetSize, KernelModeTime, UserModeTime |
            ForEach-Object {
                if ($null -ne $_.CreationDate) {
                    $workingSetBytes = if ($null -ne $_.WorkingSetSize) { [long]$_.WorkingSetSize }
                    $cpuMs = if ($null -ne $_.KernelModeTime -and $null -ne $_.UserModeTime) {
                        ([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000
                    }
                    @{
                        pid = [int]$_.ProcessId
                        parentPid = [int]$_.ParentProcessId
                        createdAt = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()
                        workingSetBytes = $workingSetBytes
                        cpuMs = $cpuMs
                    }
                }
            })
    } catch {}

    $tickMs = [Diagnostics.Stopwatch]::GetTimestamp() * 1000.0 / [Diagnostics.Stopwatch]::Frequency
    $sample = @{
        at = [DateTime]::UtcNow.ToString('o')
        tickMs = $tickMs
        logicalProcessors = [Environment]::ProcessorCount
        memoryBytes = $memoryBytes
        totalMemoryBytes = $totalMemoryBytes
        cpuPercent = $cpuPercent
        processes = $processes
    }
    [Console]::WriteLine(($sample | ConvertTo-Json -Depth 4 -Compress))
}
