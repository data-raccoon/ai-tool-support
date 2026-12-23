[CmdletBinding(SupportsShouldProcess)]
param()

$ErrorActionPreference = 'Stop'
$installRoot = Join-Path $env:LOCALAPPDATA 'EdgeCookieBridge'
$registryPath = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.edge_cookie_bridge'

if ($PSCmdlet.ShouldProcess($registryPath, 'Remove native messaging registration')) {
    Remove-Item -LiteralPath $registryPath -Recurse -Force -ErrorAction SilentlyContinue
}
if ($PSCmdlet.ShouldProcess($installRoot, 'Remove installed bridge files')) {
    Remove-Item -LiteralPath $installRoot -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host 'Remove Edge Cookie Bridge from edge://extensions to finish uninstalling.'
