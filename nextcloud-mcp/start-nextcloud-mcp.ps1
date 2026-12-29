# Starts the Nextcloud MCP server (nextcloud-mcp-server 0.163.0, installed in
# C:\venvs\all) against https://nx75557.your-storageshare.de as user Stev.
# The app password is read at runtime from the shared credentials file below,
# so no secret is stored in this repository. The file lives in stevr's profile
# and grants read access to the s.porz-dev dev account as well; override with
# -CredentialsFile if a different file is needed.

param(
    [ValidateSet('stdio', 'streamable-http')]
    [string]$Transport = 'stdio',

    [string]$CredentialsFile = 'C:\Users\stevr\OneDrive\Knowledge systems\Credentials\AlinaNextcloud MCP app-password.txt'
)

$ErrorActionPreference = 'Stop'

$appPassword = (Get-Content -Raw -LiteralPath $CredentialsFile).Trim()
if (-not $appPassword) {
    throw "Credentials file is empty: $CredentialsFile"
}

$env:NEXTCLOUD_HOST = 'https://nx75557.your-storageshare.de'
$env:NEXTCLOUD_USERNAME = 'Stev'
$env:NEXTCLOUD_PASSWORD = $appPassword

& 'C:\venvs\all\Scripts\nextcloud-mcp-server.exe' run --transport $Transport
exit $LASTEXITCODE
