# AGENTS.md — mcp-setup

Project-local rules for agents working in this directory. Repo-level
conventions (see the repo root `README.md`) apply additionally.

- Single-file Python tool: `mcp_adapters.py`, standard library only (3.11+).
- Tests: `& "$env:USERPROFILE\.venvs\all\Scripts\python.exe" test_mcp_adapters.py`
- The tool writes into other projects. Keep it limited to project-level files;
  never write a user-level (global) config.
- Preserve content it does not manage, back up existing files to `<name>.bak`,
  and validate TOML before writing.
- Generated regions are found by `BEGIN_PREFIX` and `END_MARKER`. Do not change
  them, or existing installs get duplicate server tables.
- Never write secrets into `mcp.json`; reference them as `${VAR_NAME}`.
