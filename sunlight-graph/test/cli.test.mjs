import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../dist/generate.js';

const root = fileURLToPath(new URL('..', import.meta.url));

const run = (args) =>
  spawnSync('node', ['dist/generate.js', ...args], {
    cwd: root,
    encoding: 'utf8',
  });

const runToDir = (args) => {
  const out = mkdtempSync(join(tmpdir(), 'daylight-cli-'));
  const res = run([...args, '--out', out]);
  assert.equal(res.status, 0, `CLI failed: ${res.stderr}`);
  return { out, res };
};

test('CLI: --help prints usage and exits 0', () => {
  const res = run(['--help']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage:/);
  assert.match(res.stdout, /--lat/);
});

test('CLI: no location given exits 1 (demo mode removed; reference set via npm run charts)', () => {
  const res = run([]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /--lat is required/);
});

test('CLI: custom southern chart (Sydney) has correct labels', () => {
  const { out } = runToDir([
    '--lat',
    '-33.87',
    '--lon',
    '151.21',
    '--tz',
    'Australia/Sydney',
    '--city',
    'Sydney',
  ]);
  const svg = readFileSync(join(out, 'sydney-daylight.svg'), 'utf8');
  assert.match(svg, /Winter solstice: Jun 21/);
  assert.match(svg, /Summer solstice: Dec 21/);
  assert.match(svg, /Full night lasts all year/);
  assert.match(svg, /The light returns: Sydney/);
  assert.doesNotMatch(svg, /NaN|undefined/);
});

test('CLI: custom polar chart (Tromsø) renders midnight sun', () => {
  const { out } = runToDir([
    '--lat',
    '69.65',
    '--lon',
    '18.96',
    '--tz',
    'Europe/Oslo',
    '--city',
    'Tromso',
  ]);
  const svg = readFileSync(join(out, 'tromso-daylight.svg'), 'utf8');
  assert.match(svg, /Longest day: 24 h 00 min/);
  assert.match(svg, /Shortest day: 0 h 00 min/);
  assert.doesNotMatch(svg, /NaN|undefined/);
});

test('CLI: German labels for custom charts', () => {
  const { out } = runToDir([
    '--lat',
    '50.73',
    '--lon',
    '7.10',
    '--tz',
    'Europe/Berlin',
    '--lang',
    'de',
    '--city',
    'Bonn',
  ]);
  const svg = readFileSync(join(out, 'bonn-daylight.svg'), 'utf8');
  assert.match(svg, /Das Licht kommt zurück: Bonn/);
  assert.match(svg, /Wintersonnenwende/);
  assert.doesNotMatch(svg, /NaN|undefined/);
});

test('CLI: validation errors exit 1', () => {
  assert.equal(run(['--lat', '50', '--lon', '7']).status, 1, 'missing --tz');
  assert.equal(run(['--lat', '50', '--lon', '7', '--tz', 'Not/AZone']).status, 1, 'invalid tz');
  assert.equal(run(['--lat', '91', '--lon', '7', '--tz', 'UTC']).status, 1, 'lat out of range');
  assert.equal(run(['--lat', '50', '--tz', 'UTC']).status, 1, 'missing --lon');
  assert.equal(run(['--bogus']).status, 1, 'unknown option');
  assert.equal(
    run(['--lat', '50', '--lon', '7', '--tz', 'UTC', '--lang', 'fr']).status,
    1,
    'bad lang',
  );
});

test('parseArgs: location required, defaults, full option parse, help flags', () => {
  assert.throws(() => parseArgs([]), /--lat is required/);

  const d = parseArgs(['--lat', '50.7', '--lon', '7.1', '--tz', 'Europe/Berlin']);
  assert.equal(d.lang, 'en');
  assert.equal(d.year, 2026);
  assert.equal(d.out, './out');
  assert.equal(d.help, false);
  assert.equal(d.city, undefined);
  assert.equal(d.file, undefined);

  const o = parseArgs([
    '--lat',
    '50.7',
    '--lon',
    '7.1',
    '--tz',
    'Europe/Berlin',
    '--lang',
    'de',
    '--year',
    '2027',
    '--city',
    'Bonn',
    '--file',
    'x.svg',
    '--out',
    '/tmp/x',
  ]);
  assert.equal(o.lat, 50.7);
  assert.equal(o.lon, 7.1);
  assert.equal(o.tz, 'Europe/Berlin');
  assert.equal(o.lang, 'de');
  assert.equal(o.year, 2027);
  assert.equal(o.city, 'Bonn');
  assert.equal(o.file, 'x.svg');
  assert.equal(o.out, '/tmp/x');

  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
});

test('parseArgs: rejects invalid input', () => {
  const bad = [
    ['--lat', '50'], // missing --lon/--tz
    ['--lat', 'abc', '--lon', '7', '--tz', 'UTC'], // NaN latitude
    ['--lat', '50', '--lon', '200', '--tz', 'UTC'], // longitude out of range
    ['--lat', '50', '--lon', '7', '--tz', 'UTC', '--year', '2026.5'], // non-integer year
    ['--year', 'abc'], // NaN year
    ['--year', '1899'], // year below range
    ['--year', '2101'], // year above range
    ['--lat'], // missing option value
    ['--lang', 'fr'], // unsupported language
    ['--bogus'], // unknown option
  ];
  for (const args of bad) {
    assert.throws(() => parseArgs(args), `${JSON.stringify(args)} should throw`);
  }
});
