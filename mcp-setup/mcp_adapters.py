r"""Generate and install project-scoped MCP configs from a project's canonical mcp.json.

Usage (the project is the current directory unless --project is given):

    & "$env:USERPROFILE\.venvs\all\Scripts\python.exe" C:\git\ai-tool-support\mcp-setup\mcp_adapters.py
        [--project DIR] [--config PATH] [--out DIR]
        [--target all|vibe|claude|copilot|codex|kilo] [--no-install]

--config defaults to <project>/mcp.json and --out to the adapters/ directory
beside the config; relative paths are resolved against the project.

The canonical format follows the SEP-2633 proposal (still a draft PR as of
December 2026): https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2633
See README.md ("SEP-2633: the proposed mcp.json standard") for
status links and follow-ups.

Scope model: the canonical mcp.json is the PROJECT-scoped server list of the
target project. Each tool's GLOBAL (user-level) config stays separate and is never
written by this script. Global servers are merged into the project install
only when the tool does not load both files itself:

- Vibe:   project file .vibe/config.toml OVERRIDES the user-level
          ~/.vibe/config.toml per key, so global [[mcp_servers]] would be
          shadowed. Global servers are read from the user config
          (MCP_ADAPTERS_VIBE_GLOBAL, default ~/.vibe/config.toml) and merged
          into the project file (MCP_ADAPTERS_VIBE_CONFIG, default
          <project>/.vibe/config.toml). Project servers win on name collisions.
- Claude Code + Copilot: both load user and project scopes natively and read
          the SAME workspace-root .mcp.json (mcpServers JSON; type values use
          the intersection both parse: stdio/http/sse). NO global merge:
          only project servers are installed to <project>/.mcp.json
          (MCP_ADAPTERS_CLAUDE_CONFIG). --target claude and --target copilot
          are aliases of this one shared target. Known limitation: env-var
          reference syntax differs (Claude ${VAR} vs VS Code ${env:VAR}); the
          shared file keeps ${VAR}.
- Codex:  CLI, desktop app and IDE extension share config; project-scoped
          .codex/config.toml (trusted projects only) layers over
          ~/.codex/config.toml, so NO global merge. Servers are installed as
          [mcp_servers.<name>] tables in a marked region of
          <project>/.codex/config.toml (MCP_ADAPTERS_CODEX_CONFIG). Hand-written
          [mcp_servers.<name>] tables outside the region win: collisions are
          skipped with a warning. Secrets use Codex's native indirection
          (bearer_token_env_var / env_http_headers), so they stay out of the
          file; ${VAR} in env/http_headers is passed through verbatim.
- Kilo:   project kilo.jsonc at the root or .kilo/kilo.jsonc takes precedence
          over global ~/.config/kilo/kilo.jsonc and both load, so NO global
          merge. Servers go under the top-level "mcp" key of
          <project>/.kilo/kilo.jsonc (MCP_ADAPTERS_KILO_CONFIG): type "local"
          with command as an array + environment, type "remote" with url +
          headers. ${VAR} references are resolved at generation time, so
          /.kilo/ is gitignored. The file is JSONC; a string-aware comment
          stripper lets the installer re-read its own commented output.

Canonical format (schema in mcp.schema.json):

    {
      "mcpServers": {
        "<name>": {
          "transport": "stdio" | "streamable-http" | "http" | "sse",
          "command": "...", "args": [...], "env": {...},   (stdio)
          "url": "...", "headers": {...},                  (remote)
          "auth": {"type": "oauth", "scopes": [...]}
                | {"type": "static", "headers": {...},
                   "api_key_env": "...", "api_key_header": "...",
                   "api_key_format": "Bearer {token}"},
          "disabled": false
        }
      }
    }

String values may reference environment variables as "${VAR_NAME}".
Per target: Vibe and Kilo resolve them from the process environment at
generation time (warning when unset); Claude/Copilot and Codex pass them
through (Claude expands ${VAR} natively; Codex offers bearer_token_env_var /
env_http_headers / env_vars for secrets). Vibe static auth uses the native
api_key_env field, so the secret stays out of the generated file.

By default the script writes staging copies under --out
(gitignore it) AND installs project-level configs (use
--no-install to skip installing). Install safety: existing files are backed
up to <name>.bak; TOML targets keep a marked DO-NOT-EDIT region so other
settings survive and are validated with tomllib before writing; JSON targets
are merged so unmanaged servers are preserved, with removals propagated via
.install-state.json in --out. Global servers copied into the Vibe project
file may contain secrets, which is why /.vibe/ is gitignored; /.kilo/ is
gitignored because Kilo output resolves ${VAR}. New sessions pick up
installed servers; a running session does not reload MCP configuration.
Vibe and Codex load project configs only when the folder is trusted.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path

TOOL_PATH = Path(__file__).resolve()

TRANSPORTS = ("stdio", "streamable-http", "http", "sse")
NAME_RE = re.compile(r"^[A-Za-z0-9_\-\[\]]+$")
ENV_REF_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
BARE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]+$")

# Intersection of type values Claude Code and Copilot/VS Code both parse.
MCPJSON_TYPE = {
    "stdio": "stdio",
    "streamable-http": "http",
    "http": "http",
    "sse": "sse",
}
VIBE_TRANSPORT = {
    "stdio": "stdio",
    "streamable-http": "streamable-http",
    "http": "http",
}

# Regions are located by these prefixes; the rest of the marker line names the
# source file and may differ between tool versions and projects.
BEGIN_PREFIX = "# >>> BEGIN generated MCP servers"
END_MARKER = "# <<< END generated MCP servers"
HEADER_RE = re.compile(
    r"^# Generated by [^\n]*mcp_adapters\.py[^\n]*\n"
    r"# DO NOT EDIT THIS FILE[^\n]*\n"
    r"(?:#   [^\n]*\n)?\n?",
    re.MULTILINE,
)

TARGET_ALIASES = {"claude": "mcpjson", "copilot": "mcpjson"}
ALL_TARGETS = ["vibe", "mcpjson", "codex", "kilo"]


class ConfigError(Exception):
    pass


@dataclass(frozen=True)
class Project:
    """Target project and the canonical config generated output points back to."""

    root: Path
    config: Path

    @property
    def source(self) -> str:
        try:
            return self.config.relative_to(self.root).as_posix()
        except ValueError:
            return self.config.as_posix()

    @property
    def begin_marker(self) -> str:
        return f"{BEGIN_PREFIX} - DO NOT EDIT; edit {self.source} and re-run {TOOL_PATH.name}"

    @property
    def toml_header(self) -> str:
        return (
            f"# Generated by {TOOL_PATH.name} from {self.source} (canonical, project scope).\n"
            f"# DO NOT EDIT THIS FILE - edit {self.source} and re-run:\n"
            f'#   & "$env:USERPROFILE\\.venvs\\all\\Scripts\\python.exe" "{TOOL_PATH}"'
            f' --project "{self.root}" --config "{self.source}"\n'
        )

    @property
    def jsonc_header(self) -> str:
        return "".join("//" + line[1:] + "\n" for line in self.toml_header.splitlines())


def load_servers(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ConfigError(f"config not found: {path}")
    except json.JSONDecodeError as e:
        raise ConfigError(f"invalid JSON in {path}: {e}")
    servers = data.get("mcpServers")
    if not isinstance(servers, dict) or not servers:
        raise ConfigError(f"{path}: expected a non-empty 'mcpServers' object")
    for name, srv in servers.items():
        validate_server(name, srv, path)
    return servers


def validate_server(name: str, srv, path: Path) -> None:
    where = f"{path}: server {name!r}"
    if not NAME_RE.match(name):
        raise ConfigError(f"{where}: invalid name (alphanumeric, hyphen, underscore, brackets)")
    if not isinstance(srv, dict):
        raise ConfigError(f"{where}: must be an object")
    transport = srv.get("transport")
    if transport not in TRANSPORTS:
        raise ConfigError(f"{where}: transport must be one of {list(TRANSPORTS)}")
    if transport == "stdio":
        if not isinstance(srv.get("command"), str) or not srv["command"]:
            raise ConfigError(f"{where}: stdio transport requires 'command'")
    else:
        if not isinstance(srv.get("url"), str) or not srv["url"]:
            raise ConfigError(f"{where}: remote transport requires 'url'")
    for key in ("args",):
        if key in srv and not (isinstance(srv[key], list) and all(isinstance(a, str) for a in srv[key])):
            raise ConfigError(f"{where}: {key!r} must be an array of strings")
    for key in ("env", "headers"):
        if key in srv and not _is_str_map(srv[key]):
            raise ConfigError(f"{where}: {key!r} must be an object of strings")
    auth = srv.get("auth")
    if auth is not None:
        if not isinstance(auth, dict) or auth.get("type") not in ("oauth", "static"):
            raise ConfigError(f"{where}: auth.type must be 'oauth' or 'static'")
        if not _is_str_map(auth.get("headers", {})):
            raise ConfigError(f"{where}: auth.headers must be an object of strings")


def _is_str_map(value) -> bool:
    return isinstance(value, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in value.items())


def resolve_value(value: str, warnings: list, origin: str) -> str:
    """Expand ${VAR} references from the process environment."""

    def repl(match: re.Match) -> str:
        var = match.group(1)
        if var in os.environ:
            return os.environ[var]
        warnings.append(f"{origin}: environment variable {var} is not set; kept placeholder")
        return match.group(0)

    return ENV_REF_RE.sub(repl, value)


def resolve_map(mapping: dict, warnings: list, origin: str) -> dict:
    return {k: resolve_value(v, warnings, f"{origin}.{k}") for k, v in (mapping or {}).items()}


def static_auth_headers(srv: dict, warnings: list, origin: str, resolve: bool) -> dict:
    """Merge plain headers with static-auth headers into one header map."""
    headers = dict(srv.get("headers") or {})
    auth = srv.get("auth") or {}
    if auth.get("type") == "static":
        headers.update(auth.get("headers") or {})
        if auth.get("api_key_env"):
            var = auth["api_key_env"]
            header = auth.get("api_key_header", "Authorization")
            fmt = auth.get("api_key_format", "Bearer {token}")
            if resolve:
                token = os.environ.get(var)
                if token is None:
                    warnings.append(f"{origin}: environment variable {var} is not set; kept placeholder")
                    token = "${" + var + "}"
            else:
                token = "${" + var + "}"
            headers[header] = fmt.replace("{token}", token)
    if resolve:
        headers = resolve_map(headers, warnings, origin + ".headers")
    return headers


def mcpjson_entry(name: str, srv: dict) -> dict:
    """Shared Claude Code + Copilot workspace-root .mcp.json entry."""
    transport = srv["transport"]
    entry = {"type": MCPJSON_TYPE[transport]}
    if transport == "stdio":
        entry["command"] = srv["command"]
        if srv.get("args"):
            entry["args"] = list(srv["args"])
        if srv.get("env"):
            # ${VAR} references are kept; Claude Code expands them natively.
            entry["env"] = dict(srv["env"])
    else:
        entry["url"] = srv["url"]
        headers = static_auth_headers(srv, [], name, resolve=False)
        if headers:
            entry["headers"] = headers
    return entry


def kilo_entry(name: str, srv: dict, warnings: list) -> dict:
    """Kilo kilo.jsonc entry under the top-level "mcp" key."""
    transport = srv["transport"]
    if transport == "stdio":
        entry = {
            "type": "local",
            "command": [srv["command"]] + list(srv.get("args") or []),
            "enabled": True,
        }
        env = resolve_map(srv.get("env"), warnings, f"{name}.environment")
        if env:
            entry["environment"] = env
        return entry
    # remote: Kilo tries StreamableHTTP first and falls back to SSE, so
    # http, streamable-http and sse all map to type "remote".
    entry = {"type": "remote", "url": srv["url"], "enabled": True}
    headers = static_auth_headers(srv, warnings, name, resolve=True)
    if headers:
        entry["headers"] = headers
    auth = srv.get("auth") or {}
    if auth.get("type") == "static":
        entry["oauth"] = False  # headers are provided instead of OAuth
    # oauth servers: Kilo starts the OAuth flow automatically; nothing to emit.
    return entry


def toml_str(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def toml_str_array(items: list) -> str:
    return "[" + ", ".join(toml_str(i) for i in items) + "]"


def toml_inline_table(mapping: dict) -> str:
    return "{ " + ", ".join(f"{toml_str(k)} = {toml_str(v)}" for k, v in mapping.items()) + " }"


def toml_key(name: str) -> str:
    return name if BARE_KEY_RE.match(name) else toml_str(name)


def vibe_body(servers: dict, warnings: list) -> str:
    """[[mcp_servers]] tables for Vibe, without header or region markers."""
    lines = []
    for name, srv in servers.items():
        transport = srv["transport"]
        if transport not in VIBE_TRANSPORT:
            warnings.append(f"{name}: Vibe has no {transport!r} transport; skipped (use http or streamable-http)")
            continue
        lines.append("[[mcp_servers]]")
        lines.append(f"name = {toml_str(name)}")
        lines.append(f"transport = {toml_str(VIBE_TRANSPORT[transport])}")
        if transport == "stdio":
            lines.append(f"command = {toml_str(srv['command'])}")
            if srv.get("args"):
                lines.append(f"args = {toml_str_array(srv['args'])}")
            env = resolve_map(srv.get("env"), warnings, f"{name}.env")
            if env:
                lines.append(f"env = {toml_inline_table(env)}")
        else:
            lines.append(f"url = {toml_str(srv['url'])}")
            auth = srv.get("auth") or {}
            headers = dict(srv.get("headers") or {})
            if auth.get("type") == "static":
                headers.update(auth.get("headers") or {})
            if auth or headers:
                lines.append("")
                lines.append("[mcp_servers.auth]")
                if auth.get("type") == "oauth":
                    lines.append('type = "oauth"')
                    lines.append(f"scopes = {toml_str_array(auth.get('scopes') or [])}")
                else:
                    lines.append('type = "static"')
                    if headers:
                        resolved = resolve_map(headers, warnings, f"{name}.headers")
                        lines.append(f"headers = {toml_inline_table(resolved)}")
                    if auth.get("api_key_env"):
                        lines.append(f"api_key_env = {toml_str(auth['api_key_env'])}")
                        if auth.get("api_key_header"):
                            lines.append(f"api_key_header = {toml_str(auth['api_key_header'])}")
                        if auth.get("api_key_format"):
                            lines.append(f"api_key_format = {toml_str(auth['api_key_format'])}")
        lines.append("")
    return "\n".join(lines)


def codex_body(servers: dict, warnings: list) -> str:
    """[mcp_servers.<name>] tables for Codex, without region markers."""
    lines = []
    for name, srv in servers.items():
        transport = srv["transport"]
        if transport == "sse":
            warnings.append(f"{name}: Codex documents Streamable HTTP only; 'sse' skipped (use http or streamable-http)")
            continue
        lines.append(f"[mcp_servers.{toml_key(name)}]")
        if transport == "stdio":
            lines.append(f"command = {toml_str(srv['command'])}")
            if srv.get("args"):
                lines.append(f"args = {toml_str_array(srv['args'])}")
            env = dict(srv.get("env") or {})
            if env:
                if any("${" in v for v in env.values()):
                    warnings.append(
                        f"{name}: codex env values containing ${{VAR}} are passed through verbatim; "
                        "Codex expansion is unverified - prefer env_vars or literal values"
                    )
                lines.append(f"env = {toml_inline_table(env)}")
        else:
            lines.append(f"url = {toml_str(srv['url'])}")
            auth = srv.get("auth") or {}
            headers = dict(srv.get("headers") or {})
            if auth.get("type") == "oauth":
                lines.append('auth = "oauth"')
            elif auth.get("type") == "static":
                headers.update(auth.get("headers") or {})
                api_env = auth.get("api_key_env")
                header = auth.get("api_key_header", "Authorization")
                fmt = auth.get("api_key_format", "Bearer {token}")
                if api_env and header == "Authorization" and fmt == "Bearer {token}":
                    lines.append(f"bearer_token_env_var = {toml_str(api_env)}")
                elif api_env:
                    lines.append(f"env_http_headers = {{ {toml_str(header)} = {toml_str(api_env)} }}")
            if headers:
                if any("${" in v for v in headers.values()):
                    warnings.append(
                        f"{name}: codex http_headers containing ${{VAR}} are passed through verbatim; "
                        "use env_http_headers for secrets"
                    )
                lines.append(f"http_headers = {toml_inline_table(headers)}")
        lines.append("")
    return "\n".join(lines)


def write_json(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")


def strip_jsonc(text: str) -> str:
    """Remove // and /* */ comments outside string literals (string-aware)."""
    out = []
    i = 0
    in_str = False
    n = len(text)
    while i < n:
        c = text[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if c == '"':
                in_str = False
            i += 1
            continue
        if c == '"':
            in_str = True
            out.append(c)
            i += 1
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            while i < n and text[i] != "\n":
                i += 1
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i += 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


# --------------------------------------------------------------------------
# Global (user-level) config reading - never written by this script
# --------------------------------------------------------------------------

def vibe_global_path() -> Path:
    override = os.environ.get("MCP_ADAPTERS_VIBE_GLOBAL")
    if override:
        return Path(override)
    return Path.home() / ".vibe" / "config.toml"


def read_vibe_global_servers(warnings: list) -> dict:
    """Read [[mcp_servers]] from Vibe's user-level config, in canonical shape."""
    path = vibe_global_path()
    if not path.exists():
        warnings.append(f"vibe: global config {path} not found; no global servers merged")
        return {}
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except tomllib.TOMLDecodeError as e:
        warnings.append(f"vibe: global config {path} does not parse ({e}); no global servers merged")
        return {}
    raw = data.get("mcp_servers") or []
    if not isinstance(raw, list):
        warnings.append(f"vibe: global config {path} has a non-list mcp_servers; ignored")
        return {}
    known = {"name", "transport", "url", "command", "args", "env", "auth"}
    servers = {}
    for entry in raw:
        if not isinstance(entry, dict) or not entry.get("name"):
            continue
        name = entry["name"]
        unknown = set(entry) - known
        if unknown:
            warnings.append(f"vibe: global server {name!r}: keys {sorted(unknown)} not carried into the project file")
        srv = {"transport": entry.get("transport", "streamable-http")}
        for k in ("url", "command", "args", "env", "auth"):
            if k in entry:
                srv[k] = entry[k]
        servers[name] = srv
    if servers:
        warnings.append(
            f"vibe: merged {len(servers)} global server(s) from {path} into the project file; "
            "copied verbatim (including any secrets) - the project file is gitignored"
        )
    return servers


# --------------------------------------------------------------------------
# Install stage (project-level targets only)
# --------------------------------------------------------------------------

def vibe_project_path(root: Path) -> Path:
    override = os.environ.get("MCP_ADAPTERS_VIBE_CONFIG")
    if override:
        return Path(override)
    return root / ".vibe" / "config.toml"


def mcpjson_project_path(root: Path) -> Path:
    override = os.environ.get("MCP_ADAPTERS_CLAUDE_CONFIG")
    if override:
        return Path(override)
    return root / ".mcp.json"


def codex_project_path(root: Path) -> Path:
    override = os.environ.get("MCP_ADAPTERS_CODEX_CONFIG")
    if override:
        return Path(override)
    return root / ".codex" / "config.toml"


def kilo_project_path(root: Path) -> Path:
    override = os.environ.get("MCP_ADAPTERS_KILO_CONFIG")
    if override:
        return Path(override)
    return root / ".kilo" / "kilo.jsonc"


def backup_file(path: Path) -> Path:
    bak = path.with_name(path.name + ".bak")
    shutil.copy2(path, bak)
    return bak


def load_state(path: Path) -> dict:
    if path.exists():
        try:
            state = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(state, dict):
                return state
        except json.JSONDecodeError:
            pass
    return {}


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")


def _strip_region(text: str) -> str:
    """Remove the generated region and file header, whatever source they name."""
    region_re = re.compile(
        "^" + re.escape(BEGIN_PREFIX) + r".*?^" + re.escape(END_MARKER) + r"[^\n]*\n?",
        re.DOTALL | re.MULTILINE,
    )
    return HEADER_RE.sub("", region_re.sub("", text))


def _remove_empty_placeholder(text: str, warnings: list, target: Path) -> str | None:
    """Remove a top-level `mcp_servers = []` placeholder; refuse non-empty inline form."""
    lines = text.splitlines(keepends=True)
    kept = []
    in_tables = False
    for line in lines:
        if line.lstrip().startswith("["):
            in_tables = True
        if not in_tables and re.match(r"^mcp_servers\s*=\s*\[\s*\]\s*$", line.strip()):
            continue
        kept.append(line)
    text = "".join(kept)
    head = text.split("\n[", 1)[0]
    if re.search(r"^mcp_servers\s*=", head, re.MULTILINE):
        warnings.append(
            f"{target}: declares a non-empty inline 'mcp_servers = [...]' at top level; "
            "refusing to install (would be a duplicate TOML key). Move those servers to "
            "the canonical config first."
        )
        return None
    return text


def _append_region(text: str, body: str, project: Project) -> str:
    region = project.begin_marker + "\n" + body.rstrip("\n") + "\n" + END_MARKER + "\n"
    if text.strip():
        return text.rstrip("\n") + "\n\n" + region
    return project.toml_header + "\n" + region


def install_toml_region(body: str, target: Path, label: str, project: Project, warnings: list) -> str | None:
    """Write a marked region into a TOML config, preserving everything else."""
    if not body.strip():
        warnings.append(f"{label}: no active servers; nothing to install")
        return None
    text = target.read_text(encoding="utf-8") if target.exists() else ""
    cleaned = _remove_empty_placeholder(_strip_region(text), warnings, target)
    if cleaned is None:
        return None
    new_text = _append_region(cleaned, body, project)
    try:
        tomllib.loads(new_text)
    except tomllib.TOMLDecodeError as e:
        warnings.append(f"{label}: install aborted, merged config would not parse ({e}); {target} left untouched")
        return None
    if target.exists():
        bak = backup_file(target)
        target.write_text(new_text, encoding="utf-8")
        return f"installed {target} (backup: {bak.name})"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(new_text, encoding="utf-8")
    return f"installed {target}"


def install_vibe(body: str, project: Project, warnings: list) -> str | None:
    return install_toml_region(body, vibe_project_path(project.root), "vibe", project, warnings)


def install_codex(servers: dict, project: Project, warnings: list) -> str | None:
    target = codex_project_path(project.root)
    text = target.read_text(encoding="utf-8") if target.exists() else ""
    text = _strip_region(text)
    # Hand-written [mcp_servers.<name>] tables outside our region win.
    existing = set()
    for m in re.finditer(r"^\s*\[mcp_servers\.([^\]]+)\]", text, re.MULTILINE):
        existing.add(m.group(1).strip().strip('"'))
    body_servers = dict(servers)
    for name in sorted(existing & set(body_servers)):
        warnings.append(
            f"codex: [mcp_servers.{name}] already exists outside the generated region in {target}; "
            "keeping the hand-written entry and skipping it in the generated region "
            "(remove it there to let the generator manage it)"
        )
        del body_servers[name]
    if not body_servers:
        warnings.append("codex: all servers collide with hand-written entries; nothing generated")
        return None
    body = codex_body(body_servers, warnings)
    return install_toml_region(body, target, "codex", project, warnings)


def install_mcpjson(staging: Path, state: dict, project: Project, warnings: list) -> str | None:
    """Merge generated servers into the shared Claude/Copilot .mcp.json."""
    target = mcpjson_project_path(project.root)
    gen = json.loads(staging.read_text(encoding="utf-8"))
    gen_servers = gen.get("mcpServers", {})
    if not gen_servers:
        warnings.append(f"mcpjson: no active servers; nothing to install at {target}")
        return None
    merged: dict = {}
    if target.exists():
        bak = backup_file(target)
        try:
            existing = json.loads(target.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            warnings.append(f"{target}: existing file is not valid JSON; backed up to {bak.name} and replaced")
        else:
            if isinstance(existing, dict):
                merged = existing
            warnings.append(f"{target}: backed up to {bak.name}")
    servers = merged.get("mcpServers")
    if not isinstance(servers, dict):
        servers = {}
        merged["mcpServers"] = servers
    previous = state.get("mcpjson", [])
    for name in previous:
        if name not in gen_servers and name in servers:
            del servers[name]
            warnings.append(f"{target}: removed {name!r} (no longer in canonical mcp.json)")
    foreign = sorted(n for n in servers if n not in gen_servers and n not in previous)
    if foreign:
        warnings.append(f"{target}: preserved servers not managed by this tool: {', '.join(foreign)}")
    servers.update(gen_servers)
    write_json(target, merged)
    json.loads(target.read_text(encoding="utf-8"))
    state["mcpjson"] = sorted(gen_servers)
    return f"installed {target} ({len(gen_servers)} managed servers; shared by Claude Code and Copilot)"


def install_kilo(staging: Path, state: dict, project: Project, warnings: list) -> str | None:
    """Merge generated servers into .kilo/kilo.jsonc under the top-level 'mcp' key."""
    target = kilo_project_path(project.root)
    gen = json.loads(strip_jsonc(staging.read_text(encoding="utf-8")))
    gen_servers = gen.get("mcp", {})
    if not gen_servers:
        warnings.append(f"kilo: no active servers; nothing to install at {target}")
        return None
    merged: dict = {}
    if target.exists():
        bak = backup_file(target)
        raw = target.read_text(encoding="utf-8")
        stripped = strip_jsonc(raw)
        try:
            existing = json.loads(stripped)
        except json.JSONDecodeError:
            warnings.append(f"{target}: existing file is not parseable JSON(C); backed up to {bak.name} and replaced")
        else:
            if isinstance(existing, dict):
                merged = existing
            note = f"{target}: backed up to {bak.name}"
            if stripped != raw:
                note += "; pre-existing comments were not preserved"
            warnings.append(note)
    mcp = merged.get("mcp")
    if not isinstance(mcp, dict):
        mcp = {}
        merged["mcp"] = mcp
    previous = state.get("kilo", [])
    for name in previous:
        if name not in gen_servers and name in mcp:
            del mcp[name]
            warnings.append(f"{target}: removed {name!r} (no longer in canonical mcp.json)")
    foreign = sorted(n for n in mcp if n not in gen_servers and n not in previous)
    if foreign:
        warnings.append(f"{target}: preserved servers not managed by this tool: {', '.join(foreign)}")
    mcp.update(gen_servers)
    new_text = project.jsonc_header + json.dumps(merged, indent=2) + "\n"
    json.loads(strip_jsonc(new_text))  # validate our own commented output re-parses
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(new_text, encoding="utf-8")
    state["kilo"] = sorted(gen_servers)
    return f"installed {target} ({len(gen_servers)} managed servers)"


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate and install project-scoped MCP configs from canonical mcp.json."
    )
    parser.add_argument("--project", type=Path, default=Path.cwd(), help="target project root (default: cwd)")
    parser.add_argument("--config", type=Path, default=Path("mcp.json"),
                        help="canonical config, relative to the project (default: mcp.json)")
    parser.add_argument("--out", type=Path, help="staging directory (default: adapters/ beside the config)")
    parser.add_argument("--target", choices=["all", "vibe", "claude", "copilot", "codex", "kilo"], default="all")
    parser.add_argument("--install", dest="install", action="store_true", default=True,
                        help="install project-level configs (default)")
    parser.add_argument("--no-install", dest="install", action="store_false",
                        help="only write staging files under --out")
    args = parser.parse_args(argv)

    root = args.project.resolve()
    if not root.is_dir():
        print(f"error: project directory not found: {root}", file=sys.stderr)
        return 1
    # An absolute --config or --out replaces the root in these joins.
    project = Project(root, (root / args.config).resolve())
    args.out = root / args.out if args.out else project.config.parent / "adapters"

    try:
        servers = load_servers(project.config)
    except ConfigError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1

    warnings: list = []
    active = {}
    for name, srv in servers.items():
        if srv.get("disabled"):
            warnings.append(f"{name}: marked disabled in canonical config; skipped")
            continue
        active[name] = srv

    if args.target == "all":
        targets = list(ALL_TARGETS)
    else:
        targets = sorted({TARGET_ALIASES.get(args.target, args.target)})

    written = []
    staging = {}

    if "mcpjson" in targets:
        # Shared by Claude Code and Copilot: both read workspace-root .mcp.json.
        doc = {"mcpServers": {name: mcpjson_entry(name, srv) for name, srv in active.items()}}
        path = args.out / "mcpjson" / ".mcp.json"
        write_json(path, doc)
        written.append(path)
        staging["mcpjson"] = path
    if "kilo" in targets:
        doc = {"mcp": {name: kilo_entry(name, srv, warnings) for name, srv in active.items()}}
        path = args.out / "kilo" / "kilo.jsonc"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(project.jsonc_header + json.dumps(doc, indent=2) + "\n", encoding="utf-8")
        written.append(path)
        staging["kilo"] = path
    vibe_text = None
    if "vibe" in targets:
        # Vibe's project file overrides the user-level config per key, so
        # global servers must be merged into the project file.
        merged = read_vibe_global_servers(warnings)
        for name, srv in active.items():
            if name in merged:
                warnings.append(f"vibe: server {name!r} exists in both global and project config; project definition wins")
            merged[name] = srv
        body = vibe_body(merged, warnings)
        vibe_text = project.toml_header + "\n" + body
        path = args.out / "vibe" / "config.toml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(vibe_text, encoding="utf-8")
        written.append(path)
    if "codex" in targets:
        body = codex_body(active, warnings)
        path = args.out / "codex" / "config.toml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(project.toml_header + "\n" + body, encoding="utf-8")
        written.append(path)

    installed = []
    if args.install:
        state_path = args.out / ".install-state.json"
        state = load_state(state_path)
        if "vibe" in targets and vibe_text is not None:
            body = vibe_text[len(project.toml_header):].lstrip("\n")
            msg = install_vibe(body, project, warnings)
            if msg:
                installed.append(msg)
        if "mcpjson" in targets and "mcpjson" in staging:
            msg = install_mcpjson(staging["mcpjson"], state, project, warnings)
            if msg:
                installed.append(msg)
        if "codex" in targets:
            msg = install_codex(active, project, warnings)
            if msg:
                installed.append(msg)
        if "kilo" in targets and "kilo" in staging:
            msg = install_kilo(staging["kilo"], state, project, warnings)
            if msg:
                installed.append(msg)
        save_state(state_path, state)

    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)
    for path in written:
        print(f"wrote {path}")
    for msg in installed:
        print(msg)
    if args.install and not installed:
        print("note: nothing was installed (see warnings above); staging files were still written", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
