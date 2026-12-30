# Starts the notifier in the background (no window). Progress goes to notifier.log.
$root = Split-Path $PSScriptRoot -Parent
if (Get-ScheduledTask -TaskName DoomsdayNotifier -ErrorAction SilentlyContinue) {
    Enable-ScheduledTask -TaskName DoomsdayNotifier | Out-Null
    Start-ScheduledTask -TaskName DoomsdayNotifier
} else {
    Start-Process -FilePath (Get-Command node).Source -ArgumentList "`"$root\src\notifier.js`"" -WorkingDirectory $root -WindowStyle Hidden
}
