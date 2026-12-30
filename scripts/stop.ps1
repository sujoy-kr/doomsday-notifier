# Stops the background notifier and keeps it stopped until start.ps1 is run.
$root = Split-Path $PSScriptRoot -Parent
if (Get-ScheduledTask -TaskName DoomsdayNotifier -ErrorAction SilentlyContinue) {
    Disable-ScheduledTask -TaskName DoomsdayNotifier | Out-Null
    Stop-ScheduledTask -TaskName DoomsdayNotifier
    "Automatic start turned off"
}
$script = "$root\src\notifier.js"
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; "Stopped notifier (process $($_.ProcessId))" }
