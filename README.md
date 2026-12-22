# ai-tool-support

A collection of small, self-contained support tools. Each tool lives in its
own directory with its own README, tests, license, and `AGENTS.md` holding
project-local rules for coding agents.

## Projects

| Tool | Directory | What it does |
| --- | --- | --- |
| daylight-charts | [`sunlight-graph/`](sunlight-graph/) | SVG charts of daylight, twilight and full night from winter to summer solstice — "the light returns" — for any location on Earth. Zero runtime dependencies, Node.js ≥ 22, IANA timezones, English and German labels, classic and polar rendering paths. |

## Conventions

- Each tool is self-contained in its own directory: own `package.json`,
  tests, README, and license.
- Plain Node.js/TypeScript with zero or minimal runtime dependencies.
- See each tool's README for usage and its `AGENTS.md` for agent rules.
