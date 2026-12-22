#!/usr/bin/env node
/**
 * Generate the reference chart set defined in charts.config.json.
 *
 * Usage:
 *   node tools/generate-charts.mjs [--out dir] [--year YYYY]
 *
 * Defaults: --out ./out, --year 2026. Requires dist/generate.js (npm run build).
 * DST labels are computed per window year (makeDstLabels), so --year stays
 * correct. The CLI itself (dist/generate.js) only generates custom locations
 * via --lat/--lon/--tz; this script is the way to build the reference set.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWindow, compute, build, makeDstLabels } from '../dist/generate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(readFileSync(join(root, 'charts.config.json'), 'utf8'));

let outDir = './out';
let year = 2026;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out') outDir = args[++i];
  else if (args[i] === '--year') year = Number(args[++i]);
  else {
    console.error(`unknown option: ${args[i]}`);
    process.exit(1);
  }
}

const absOut = resolve(outDir);
mkdirSync(absOut, { recursive: true });

const cache = new Map();
for (const c of config) {
  const hemisphere = c.lat < 0 ? 'south' : 'north';
  const W = makeWindow(year, hemisphere);
  const key = `${c.lat}|${c.lon}|${c.tz}|${hemisphere}`;
  if (!cache.has(key)) cache.set(key, compute(c.lat, c.lon, c.tz, W));
  const D = cache.get(key);
  const svg = build(c.lang, c.city, D, c.source, makeDstLabels(c.tz, D, W, c.lang), W);
  const path = join(absOut, c.file);
  writeFileSync(path, svg, 'utf8');
  console.log(`wrote ${path} (${svg.length} bytes)`);
}
