# AGENTS.md — edge-cookie-bridge

Project-local rules for agents working in this directory. Repo-level
conventions (see the repo root `README.md`) apply additionally.

## Project shape

- `extension/` — MV3 Edge extension (`background.js`, `manifest.json`,
  `allowed-hosts.js`). The folder is directly loadable via "Load unpacked"
  with the default allowlist.
- `native-host/` — .NET 8 console app (`EdgeCookieBridge.Host.csproj`,
  `Program.cs`). Native-messaging host plus current-user named pipe server.
- `edge_cookie_client.py` — dependency-free Python client (standard library
  only). Importable without side effects.
- `test_edge_cookie_client.py` — unittest suite. Run with:
  ```powershell
  & "$env:USERPROFILE\.venvs\all\Scripts\python.exe" test_edge_cookie_client.py
  ```
- `install.ps1` / `uninstall.ps1` — install to `%LOCALAPPDATA%\EdgeCookieBridge`
  and register `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.edge_cookie_bridge`.

## Non-negotiables when changing this tool

1. **Allowlist enforced on both sides.** The extension and the native host
   each reject URLs outside the allowlist. Never remove host-side enforcement
   or widen it to "any HTTPS URL" — that would turn the bridge into an open
   cookie exfiltration tool.
2. **Fail closed.** A missing or invalid `allowed-hosts.json` means all
   requests are rejected, never permitted.
3. **HTTPS only.** No scheme exceptions.
4. **Current-user pipe only.** Keep `PipeOptions.CurrentUserOnly`.
5. **Never log cookie values.** Error messages may name hosts and request
   IDs, never cookie names or values.
6. **`-AllowedHosts` is the single source of truth.** `install.ps1` generates
   the extension allowlist, manifest `host_permissions`, and host
   `allowed-hosts.json` from it. Keep all three in sync when changing the
   generation logic.
7. **Protocol changes are all-or-nothing.** The pipe framing
   (length-prefixed JSON) is shared by `Program.cs`, `background.js`, and
   `edge_cookie_client.py`. Change all three together and run the tests.
8. **All tests must pass.** After any edit to `edge_cookie_client.py`, run
   `test_edge_cookie_client.py`.

## Conventions

- Python 3.10+ (`from __future__ import annotations`), standard library only.
- The client validates HTTPS and response shape; allowlist enforcement is the
  host's job. `host_matches_allowed_list` exists for early client-side checks
  and must mirror the C# `IsAllowedHost` logic (exact host or subdomain,
  case-insensitive).
- The extension `key` in `manifest.json` fixes the extension ID; do not
  change it without updating `allowed_origins` in `install.ps1`.
