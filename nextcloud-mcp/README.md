# nextcloud-mcp

Config and start-up script for [nextcloud-mcp-server](https://pypi.org/project/nextcloud-mcp-server/) 0.163.0,
an MCP server that gives AI assistants access to a Nextcloud instance
(files, notes, calendar, contacts, deck, mail, and more).

Target instance: `https://nx75557.your-storageshare.de` (Nextcloud 34), user `Stev`.
The `/f/7119419` share link sometimes used to open this instance is a public
share URL, not part of the host — the server connects to the instance base URL
and authenticates as `Stev` via WebDAV.

## Files

| File | Purpose |
| --- | --- |
| `start-nextcloud-mcp.ps1` | Start-up script. Reads the app password at runtime from the credentials file, sets `NEXTCLOUD_HOST` / `NEXTCLOUD_USERNAME` / `NEXTCLOUD_PASSWORD`, and launches the server. |
| `mcp-client-config.json` | MCP client config (`mcpServers` format, e.g. Claude Desktop). Launches the server through the start-up script, so no secret is stored in this file or the repository. |

## Prerequisites

- Python venv `C:\venvs\all` with the package installed:

  ```powershell
  C:\venvs\all\Scripts\python.exe -m pip install nextcloud-mcp-server==0.163.0
  ```

- App password for user `Stev` in
  `C:\Users\stevr\OneDrive\Knowledge systems\Credentials\AlinaNextcloud MCP app-password.txt`
  (Nextcloud: Settings > Security > Devices & sessions). This is a shared file:
  it lives in stevr's profile and also grants read access to the `s.porz-dev`
  dev account, so the MCP server works when launched by either Windows user.
  Override the path with the script's `-CredentialsFile` parameter.

## Usage

Manual start (stdio transport, for MCP clients that spawn the process):

```powershell
powershell.exe -NoProfile -File C:\git\ai-tool-support\nextcloud-mcp\start-nextcloud-mcp.ps1
```

Manual start as an HTTP server (default `http://127.0.0.1:8000/mcp`):

```powershell
powershell.exe -NoProfile -File C:\git\ai-tool-support\nextcloud-mcp\start-nextcloud-mcp.ps1 -Transport streamable-http
```

MCP client: merge the `mcpServers` entry from `mcp-client-config.json` into
your client's config.

## Notes

- The app password never enters this repository; the start-up script reads it
  from the shared credentials file on each launch. Note that the `s.porz-dev`
  Windows account can read that file (and therefore the Nextcloud app password)
  directly, not only through this script.
- Semantic search is disabled by default (`ENABLE_SEMANTIC_SEARCH=false`) and
  needs extra infrastructure (Qdrant + embedding service); the core tools work
  without it.
