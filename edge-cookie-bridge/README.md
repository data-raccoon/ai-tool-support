# Edge Cookie Bridge

A bounded credential transport from Edge to local tools:

```text
Local tool <--> current-user named pipe <--> .NET native-messaging host <--> Edge extension <--> Edge cookie store
```

The bridge hands a local process the cookies Edge holds for an
**install-time allowlist of HTTPS hosts** — for example `youtube.com` for a
YouTube downloader. It is deliberately not an open cookie export: both the
extension and the native host reject any URL whose host is not on the
allowlist, only HTTPS URLs are accepted, the named pipe is restricted to the
current Windows user, and cookie values are never logged.

## Pieces

- `extension/` — MV3 Edge extension. Reads cookies via `chrome.cookies.getAll`
  for allowlisted HTTPS URLs only. `allowed-hosts.js` in this folder is the
  default allowlist for direct "Load unpacked" use; `install.ps1` overwrites
  it in the installed copy.
- `native-host/` — .NET 8 console app. Serves the current-user named pipe
  `edge_cookie_bridge_v1`, validates every request against
  `allowed-hosts.json` (fail closed when the file is missing or invalid), and
  forwards valid requests to the extension over native messaging.
- `edge_cookie_client.py` — dependency-free Python client for the pipe:
  request/response framing, Netscape cookie-file creation, and secure erase
  (overwrite with zeros before delete).
- `test_edge_cookie_client.py` — unittest suite for the client.
- `install.ps1` / `uninstall.ps1` — one-time install and removal.

## One-time installation

```powershell
Set-Location "C:\git\ai-tool-support\edge-cookie-bridge"
.\install.ps1                                    # default allowlist: youtube.com
.\install.ps1 -AllowedHosts @('youtube.com', 'example.com')
```

The installer builds and registers the native host under the current Windows
account, copies the extension to `%LOCALAPPDATA%\EdgeCookieBridge\extension`,
and generates three files from `-AllowedHosts` (single source of truth):

1. `extension\allowed-hosts.js` — extension-side allowlist,
2. `extension\manifest.json` — `host_permissions` restricted to those hosts,
3. `host\allowed-hosts.json` — host-side allowlist, read at startup.

In Edge, enable **Developer mode**, choose **Load unpacked**, and select the
extension folder shown by the installer. The fixed extension ID is
`jnijhkknjlfjnkbcfbdakhmfafjcfgcl`; the native host allows only that
extension origin. Host entries are bare domains; subdomains match
automatically (`youtube.com` covers `www.youtube.com`, but not
`youtube.com.example.test`).

## Python client usage

```python
from edge_cookie_client import create_cookie_file, erase_cookie_file

path = create_cookie_file("https://www.youtube.com/watch?v=VIDEO_ID")
try:
    # pass path to yt-dlp via --cookies, or read the Netscape file directly
    ...
finally:
    erase_cookie_file(path)  # overwrites with zeros, then deletes
```

Lower-level: `request_cookies(url)` returns the cookie dicts;
`netscape_cookie_lines(cookies)` renders them. `host_matches_allowed_list`
mirrors the host-side allowlist check for early client-side validation.

### Pipe protocol

Length-prefixed JSON (little-endian uint32 length, max 1 MiB) over
`\\.\pipe\edge_cookie_bridge_v1`:

- Request: `{"type": "get_cookies", "requestId": "<uuid>", "url": "https://..."}`
- Response: `{"type": "cookies_result", "requestId": "<uuid>", "cookies": [...]}`
  or `{"type": "error", "requestId": "<uuid>", "error": "..."}`

## Verification

Build the native host:

```powershell
dotnet build .\native-host\EdgeCookieBridge.Host.csproj --configuration Release
```

Run the client tests:

```powershell
& "$env:USERPROFILE\.venvs\all\Scripts\python.exe" .\test_edge_cookie_client.py
```

End-to-end (after installation): request cookies for an allowlisted URL from
Python while Edge is running, and confirm a non-allowlisted host is rejected.

## Uninstall

Remove the extension in `edge://extensions`, then run:

```powershell
.\uninstall.ps1
```
