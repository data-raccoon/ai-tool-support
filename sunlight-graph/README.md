# daylight-charts

SVG charts visualizing daylight, twilight and full night for any location on
Earth, from winter solstice to summer solstice — **"the light returns"**, day
by day.

![Cologne chart](test/fixtures/cologne-daylight.svg)

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

- Zero runtime dependencies (Node.js ≥ 22, TypeScript source)
- Any location worldwide via `--lat --lon --tz` with IANA timezones
- Both hemispheres (southern windows run Jun → Dec) and polar latitudes
  (midnight sun / polar night)
- English and German labels, standalone 920×660 dark-theme SVG output
- Optional PNG export

## Quick start

```bash
npm install
npm run charts          # build + write the five reference charts to ./out
```

Open `out/cologne-daylight.svg` in a browser. Custom locations:

```bash
node dist/generate.js --lat 50.73 --lon 7.10 --tz Europe/Berlin --lang de --city Bonn
node dist/generate.js --lat -33.87 --lon 151.21 --tz Australia/Sydney --city Sydney
node dist/generate.js --lat 69.65 --lon 18.96 --tz Europe/Oslo --city Tromso
```

Or install the CLI globally with `npm link`, then `daylight-charts --help`.

## CLI reference

| Option            | Description                               | Default               |
| ----------------- | ----------------------------------------- | --------------------- |
| `--lat <deg>`     | Latitude (negative = southern hemisphere) | required              |
| `--lon <deg>`     | Longitude (negative = west)               | required with `--lat` |
| `--tz <name>`     | IANA timezone, e.g. `Europe/Berlin`       | required with `--lat` |
| `--lang <en\|de>` | Label language                            | `en`                  |
| `--year <YYYY>`   | Window start year                         | `2026`                |
| `--city <name>`   | Location name in the title                | coordinates           |
| `--file <name>`   | Output file name                          | derived from city     |
| `--out <dir>`     | Output directory                          | `./out`               |
| `-h, --help`      | Show usage                                |                       |

Chart windows run winter solstice → summer solstice: northern hemisphere
Dec 21 `<year>` → Jun 21 `<year+1>`, southern hemisphere Jun 21 `<year>` →
Dec 21 `<year>`. The five reference charts (Cologne EN/DE, Weibern, Bonn,
New York) are defined in `charts.config.json` and generated with
`npm run charts` (`tools/generate-charts.mjs`).

## What the charts show

- **X axis:** one column per day, winter → summer solstice.
- **Y axis:** local clock time 0:00–24:00 in each day's own civil time, so
  DST transitions appear as a one-hour jump of the bands.
- **Five stacked bands:** full night, astronomical (−12°…−18°), nautical
  (−6°…−12°), civil (−0.833°…−6°) twilight, and daylight (sun above −0.833°,
  incl. refraction and solar disk).
- **Annotations:** solstice labels, shortest/longest-day chips, DST line,
  full-night duration at the winter solstice, and the "last fully dark
  night" note for latitudes that lose astronomical darkness in late spring.

Above ~48.5° latitude the full-night band shrinks to a point (the "pinch")
where the sun no longer reaches −18° at night. Above ~54°, a sampling-based
rendering path handles midnight sun, polar night and twilight events that
cross local midnight.

## How it works

Low-precision NOAA solar model (accurate to ~±1–2 min vs published tables).
Two rendering paths:

- **Classic path** (|lat| ≤ 54°): day-based sampling for daylight/civil/
  nautical bands; night-based sampling (one declination per night, dusk and
  dawn symmetric around solar midnight) for astronomical twilight and full
  night — this is what makes the full-night wedge close exactly at the pinch.
- **General path** (|lat| > 54°): the sun's altitude is sampled every
  5 minutes in absolute time between true local midnights and classified
  into bands, yielding exact per-day intervals in wall-clock minutes that
  handle midnight sun, polar night, midnight-crossing twilight and DST
  transition days without border artifacts.

The full technical deep-dive (model equations, rendering spec, bug history)
is preserved in
[docs/archive/README-2026-12-22.md](docs/archive/README-2026-12-22.md).

## Project structure

```
src/generate.ts           generator: solar model, bands, SVG rendering, CLI
charts.config.json        the five reference charts (locations, labels, sources)
tools/generate-charts.mjs builds the reference set from charts.config.json
tools/svg-to-png.mjs      optional PNG export (dev tool, @resvg/resvg-js)
test/                     node:test suites (solar model, snapshots, CLI)
test/fixtures/            reference SVGs (reference set + general/ polar set)
docs/archive/             archived technical README (v0.1 deep-dive)
dist/                     compiled generator (gitignored)
```

## Development

```bash
npm run build         # compile TypeScript to dist/
npm test              # build + unit / snapshot / CLI tests
npm run lint          # ESLint
npm run format        # Prettier (format:check runs in CI)
npm run png           # convert ./out/*.svg to PNG
```

The five demo charts must stay **byte-identical** to `test/fixtures/` — the
snapshot test enforces this. See [AGENTS.md](AGENTS.md) for the rendering
invariants that are easy to break accidentally.

## Roadmap

- [x] TypeScript port, `package.json`, strict mode
- [x] CLI with arbitrary location, IANA timezones, arbitrary year
- [x] Southern hemisphere and polar latitudes
- [x] Snapshot + unit tests, ESLint/Prettier, CI, MIT license
- [x] PNG export (dev tool)
- [ ] Arbitrary start/end dates (full-year windows)
- [ ] Web playground / GitHub Pages gallery
- [ ] Animated previews

## License

MIT © 2026 Stephan Porz — see [LICENSE](LICENSE).
