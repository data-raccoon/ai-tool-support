# AGENTS.md — sunlight-graph (daylight-charts)

Project-local rules for agents working in this directory. Repo-level
conventions (see the repo root `README.md`) apply additionally.

## Project shape

- TypeScript generator in `src/generate.ts` (strict mode), compiled to
  `dist/` via `tsc`. CLI + library in one file; `main()` runs only on direct
  invocation (realpath guard), so tests can import the module. The CLI
  requires `--lat --lon --tz` (no demo mode); the reference chart set comes
  from `charts.config.json` via `tools/generate-charts.mjs`.
- **Zero runtime dependencies.** Dev dependencies: `typescript`,
  `@types/node`, `eslint` + `typescript-eslint`, `prettier` +
  `eslint-config-prettier`, `@resvg/resvg-js` (PNG dev tool). Do not add
  runtime dependencies without good reason.
- Commands:
  - `npm run build` — compile to `dist/generate.js`
  - `npm run charts` — build + write the 5 reference charts from
    `charts.config.json` to `./out` (via `tools/generate-charts.mjs`)
  - `npm test` — build + node:test suites in `test/`
  - `npm run lint` / `npm run format` / `npm run format:check`
  - `npm run png` — convert `./out/*.svg` to PNG (dev tool)
  - CLI: `node dist/generate.js --lat <deg> --lon <deg> --tz <IANA> [--lang en|de] [--year YYYY] [--city name] [--out dir]`
- Two rendering paths, dispatched on latitude in `compute()`:
  - **Classic** (|lat| ≤ 54): day-based + night-based band edges
    (`LocationData`), rendered by `buildClassic`.
  - **General** (|lat| > 54): 5-minute altitude sampling in absolute time
    between true local midnights → per-day band intervals in wall-clock
    minutes (`GeneralData.bands`), rendered by `buildGeneral` with chained
    polygons + staircase rects at topology changes. Handles midnight sun,
    polar night, midnight-crossing twilight, and DST transition days (the
    frame starts at true local midnight, so the spring-forward hour is
    absorbed by the spanning band).
- `test/fixtures/` holds the clean reference SVGs for the snapshot tests
  (`general/` holds the polar-path set). This is the only directory of
  committed SVG outputs; `out/` is gitignored local build output.
- The v0.1 technical deep-dive is archived in
  `docs/archive/README-2026-12-22.md`; the root README is the current doc.

## Non-negotiables when changing `src/generate.ts`

1. **Reference output must stay byte-identical.** After any edit:
   `npm test` (includes the snapshot test against `test/fixtures/`), or
   manually `node tools/generate-charts.mjs --out <tmpdir>` and `diff`
   against a reference run. Formatting (Prettier) must never alter template
   literals.
2. **Two time bases are deliberate** (archive §3.1): day-based sampling for
   daylight/civil/nautical bands, night-based sampling (one declination per
   night, symmetric dusk/dawn around solar midnight) for astronomical
   twilight and full night in the classic path. Do not "simplify" one into
   the other — the full-night wedge closes correctly only because of the
   night-based model.
3. **Rendering details are hard-won** (archive §4): every band polygon
   carries a 1 px stroke in its own fill color; bands that reach zero
   thickness are trimmed at the interpolated convergence point (pinch),
   never collapsed to a constant. In the general path, topology changes
   between columns are rendered as staircase rects over half-column spans —
   do not replace them with naive interpolation (opens triangular gaps).
4. The solar model is the NOAA low-precision approximation (±1–2 min).
   Spot values against timeanddate.com are tested in `test/solar.test.mjs`
   — keep them passing.
5. The pinch tip in the general path is only drawn when the interpolated
   tip lies within the last night piece's y-range; at high latitudes solar
   midnight can sit near the bottom border where the band honestly ends at
   the border jump.

## Conventions

- TypeScript strict mode; shared label logic lives in `chartLabels()` and is
  used by both rendering paths.
- English and German label sets are both built in; the reference chart set
  lives in `charts.config.json`; custom locations come from the CLI.
- Windows run winter → summer solstice: north Dec 21 Y → Jun 21 Y+1, south
  Jun 21 Y → Dec 21 Y (`makeWindow`).
- Timezones are IANA names resolved via `Intl` (`tzOffsetMinutes`), cached
  per instant; DST transitions are detected per day anchor (`dstIndices`).
