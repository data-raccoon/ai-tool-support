# ai-tool-support

A collection of small, self-contained support tools. Each tool lives in its
own directory with its own README, tests, license, and `AGENTS.md` holding
project-local rules for coding agents.

## Projects

| Tool | Directory | What it does |
| --- | --- | --- |
| daylight-charts | [`sunlight-graph/`](sunlight-graph/) | SVG charts of daylight, twilight and full night from winter to summer solstice — "the light returns" — for any location on Earth. Zero runtime dependencies, Node.js ≥ 22, IANA timezones, English and German labels, classic and polar rendering paths. |
| pdf-crop | [`pdf-crop/`](pdf-crop/) | Dependency-free Python tool for visually cropping regions from PDF pages via incremental updates. Source PDF is never modified. Python 3.10+, standard library only. |
| edge-cookie-bridge | [`edge-cookie-bridge/`](edge-cookie-bridge/) | Bounded credential transport from Edge to local tools: MV3 extension + .NET native-messaging host + Python client handing out cookies for an install-time allowlist of HTTPS hosts. Allowlist enforced on both sides, current-user pipe, no cookie logging. |
| mcp-setup | [`mcp-setup/`](mcp-setup/) | Generates project-level MCP client configs for Claude Code, Copilot, Codex, Mistral Vibe and Kilo Code from one `mcp.json`. Python 3.11+, standard library only. |
| nextcloud-mcp | [`nextcloud-mcp/`](nextcloud-mcp/) | Config and start-up script for nextcloud-mcp-server 0.163.0 (Python venv `C:\venvs\all`), connecting MCP clients to a hosted Nextcloud instance as user Stev. App password read at runtime from a credentials file outside the repository. |

## Conventions

- Each tool is self-contained in its own directory: own tests, README,
  license, and `AGENTS.md`.
- **Good fit for the job** is the architecture principle — no language or
  dependency constraints. Choose the right tool for each problem.
- See each tool's README for usage and its `AGENTS.md` for agent rules.
