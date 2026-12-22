#!/usr/bin/env node
/**
 * Convert generated SVG charts to PNG (dev tool, uses @resvg/resvg-js).
 *
 * Usage:
 *   node tools/svg-to-png.mjs [--dir ./out] [--scale 2]
 *
 * Reads every .svg in --dir and writes a same-named .png next to it.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';

let Resvg;
try {
  ({ Resvg } = await import('@resvg/resvg-js'));
} catch {
  console.error('error: @resvg/resvg-js is not installed — run npm install');
  process.exit(1);
}

const args = process.argv.slice(2);
let dir = './out';
let scale = 2;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dir') dir = args[++i];
  else if (args[i] === '--scale') scale = Number(args[++i]);
  else {
    console.error(`unknown option: ${args[i]}`);
    process.exit(1);
  }
}

const abs = resolve(dir);
const files = readdirSync(abs).filter((f) => f.endsWith('.svg'));
if (files.length === 0) {
  console.error(`no .svg files found in ${abs}`);
  process.exit(1);
}
for (const f of files) {
  const svg = readFileSync(join(abs, f), 'utf8');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: scale },
    background: '#0b1220',
  });
  const png = resvg.render().asPng();
  const out = join(abs, basename(f, '.svg') + '.png');
  writeFileSync(out, png);
  console.log(`wrote ${out} (${png.length} bytes)`);
}
