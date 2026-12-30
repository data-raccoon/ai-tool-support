# mcp-setup

Generates the MCP client configs of several coding agents (Claude Code,
Copilot, Codex, Mistral Vibe, Kilo Code) from one `mcp.json` per project.
Python 3.11+, standard library only.

## Canonical MCP client config

A project's `mcp.json` is its canonical, **project-scoped** server list
(schema: [`mcp.schema.json`](mcp.schema.json)).
Start from [`mcp.example.json`](mcp.example.json): copy it to your project as
`mcp.json` and replace the servers. Each tool's **global**
(user-level) config stays separate and is never written by the script.
`mcp_adapters.py` writes staging copies under `adapters/` beside the config
and, by default, installs project-level configs (`--no-install` skips
installing). Run it from the project root:

```powershell
& "$env:USERPROFILE\.venvs\all\Scripts\python.exe" C:\git\ai-tool-support\mcp-setup\mcp_adapters.py
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--project DIR` | current directory | project that receives the configs |
| `--config PATH` | `mcp.json` | canonical server list, relative to the project |
| `--out DIR` | `adapters/` beside the config | staging copies and `.install-state.json` |
| `--target` | `all` | `vibe`, `claude`, `copilot`, `codex`, `kilo` |

Gitignore the generated files in the target project, since they can contain
machine-local paths or secrets: the staging directory, `/.vibe/`, `/.kilo/`,
`/.mcp.json`, `/.mcp.json.bak` and `/.codex/config.toml.bak`.

To get schema validation in an editor, set `"$schema"` in `mcp.json` to
`file:///C:/git/ai-tool-support/mcp-setup/mcp.schema.json`.

Per-tool behavior (global servers are merged into the project install only
when the tool does not load both files itself):

- **Vibe** — the project file `.vibe/config.toml` overrides the user-level
  `~/.vibe/config.toml` per key, so global `[[mcp_servers]]` would be
  shadowed. Global servers are read from the user config and merged into a
  marked region of `.vibe/config.toml` (project servers win on name
  collisions). Overrides: `MCP_ADAPTERS_VIBE_GLOBAL` (global file to read),
  `MCP_ADAPTERS_VIBE_CONFIG` (project file to write). Loaded only when the
  folder is trusted; active from the next session.
- **Claude Code + Copilot** — both load user and project scopes natively and
  read the SAME workspace-root `.mcp.json` (`mcpServers` JSON; `type` values
  use the intersection both parse: `stdio`/`http`/`sse`), so no global merge:
  only project servers are installed to the project-root `.mcp.json` (override:
  `MCP_ADAPTERS_CLAUDE_CONFIG`; `--target claude` and `--target copilot` are
  aliases of this one shared target). `${VAR}` references are kept (Claude
  expands them natively; VS Code/Copilot prefer `${env:VAR}` — known
  limitation of the shared file). OAuth servers still need
  `claude mcp login <name>`.
- **Codex** (CLI, desktop app, IDE extension share config) — project-scoped
  `.codex/config.toml` (trusted projects only) layers over
  `~/.codex/config.toml`, so no global merge. Servers are installed as
  `[mcp_servers.<name>]` tables in a marked region of the project's
  `.codex/config.toml` (override: `MCP_ADAPTERS_CODEX_CONFIG`). Hand-written
  `[mcp_servers.<name>]` tables outside the region win: collisions are
  skipped with a warning. Secrets use Codex's native indirection
  (`bearer_token_env_var` / `env_http_headers`), so they stay out of the
  file; `${VAR}` in `env`/`http_headers` is passed through verbatim.
- **Kilo Code** (replaces the old Cline target) — project `kilo.jsonc` /
  `.kilo/kilo.jsonc` takes precedence over global `~/.config/kilo/kilo.jsonc`
  and both load, so no global merge. Servers go under the top-level `mcp`
  key of `.kilo/kilo.jsonc` (override: `MCP_ADAPTERS_KILO_CONFIG`):
  `type: "local"` with `command` as an array + `environment`, `type:
  "remote"` with `url` + `headers`. `${VAR}` references are resolved at
  generation time. The file is JSONC; the installer uses a string-aware
  comment stripper to re-read its own commented output.

Install safety: existing files are backed up to `<name>.bak`; TOML targets
keep a marked DO-NOT-EDIT region (other settings survive) and are validated
with `tomllib` before writing; JSON targets are merged so unmanaged servers
are preserved, with removals propagated via `.install-state.json`. Global
servers copied into the Vibe project file may contain secrets, which is why
`/.vibe/` is gitignored; `/.kilo/` is gitignored because Kilo output
resolves `${VAR}`. JSON files are strict JSON and cannot carry comments
(Kilo's JSONC can, and does, in staging and installed output);
DO-NOT-EDIT provenance lives in the TOML/JSONC markers and this README.

Secrets are never stored in `mcp.json`: reference them as `${VAR_NAME}`.
Servers marked `"disabled": true` are skipped by the generator. Vibe has no
`sse` transport; such servers are skipped with a warning.

## SEP-2633: the proposed `mcp.json` standard

The canonical format in `mcp.json` follows the common denominator of the
[SEP-2633 proposal](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2633)
("Standard Client-Side Configuration Format - mcp.json", opened 2026-04-22,
still a draft PR as of December 2026). The proposal would give MCP clients one
shared client-side configuration file; today every client invents its own
file name, format, root key, transport names, and secret interpolation, which
is exactly what `mcp_adapters.py` works around.

Related discussion:

- [Issue #2219 — RFC: Standardize MCP Configuration File Schema Across Tools](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/2219)
- [Issue #292 — Define a Standard MCP Configuration Schema](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/292)
- [Discussion #2218 — Proposal: Universal MCP Configuration File Standard](https://github.com/modelcontextprotocol/modelcontextprotocol/discussions/2218)

How SEPs move (status flow: Draft → In-Review → Accepted → Final, plus
Rejected / Withdrawn / Superseded / Dormant):

- [SEP index](https://modelcontextprotocol.io/seps) — each SEP is reachable at `/seps/<number>`
- [SEP guidelines](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/community/sep-guidelines.mdx)
- [PR-based SEP workflow (SEP-1850)](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/1850-pr-based-sep-workflow.md)
- A Standards Track SEP reaches Final only once its reference implementation
  and conformance tests land; maintainers have suggested SEP-2633 may go
  through the [Extensions track](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1724)
  (reverse-DNS ID, `ext-*` repo) instead of the core spec.

Release cadence: since SEP-3398 (accepted 2026-10-14) the specification ships
every six months, generally the last Tuesday of March and September. Current
revision: 2026-07-28; next targeted 2027-03-30.

- [Roadmap](https://modelcontextprotocol.io/development/roadmap)
- [2027-03-30 release page](https://voting.modelcontextprotocol.io/p/releases/2027-03-30) — milestones and targeted SEPs
- [Release cycle announcement](https://blog.modelcontextprotocol.io/posts/mcp-release-cycle/)

### Follow-ups

- [ ] Watch [PR #2633](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2633)
      (subscribe) for status changes; it may land as an Extension rather than
      in the core spec.
- [ ] After each specification release (next: 2027-03-30, then ~2027-09),
      check the release page and the [SEP index](https://modelcontextprotocol.io/seps)
      for a client-configuration standard.
- [ ] When a standard lands in any form, align `mcp.schema.json` and
      `mcp_adapters.py` with its final root key, field names, transport
      values, and secret-interpolation mechanism; keep `mcp.json` as the
      canonical inner format and map to the standard on output.
- [ ] Re-check the client support matrix (Claude Code, Copilot, Vibe, Codex, Kilo)
      after each release; if clients read a standard `mcp.json` natively, the
      generator becomes unnecessary for those clients.
- [ ] Optionally contribute our multi-client use case (Vibe TOML vs Claude/
      Copilot JSON, Kilo `mcp` key, `${VAR}` vs
      `api_key_env`) as feedback on PR #2633 or issue #2219.

## Tests

```powershell
& "$env:USERPROFILE\.venvs\all\Scripts\python.exe" test_mcp_adapters.py
```
