import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixturesDir = fileURLToPath(new URL('./fixtures', import.meta.url));

test('snapshot: reference charts are byte-identical to the fixtures', () => {
  const out = mkdtempSync(join(tmpdir(), 'daylight-snapshot-'));
  execFileSync('node', ['tools/generate-charts.mjs', '--out', out], { cwd: root });
  const fixtures = readdirSync(fixturesDir)
    .filter((f) => f.endsWith('.svg'))
    .sort();
  assert.ok(fixtures.length >= 5, 'expected at least 5 fixture files');
  for (const f of fixtures) {
    const expected = readFileSync(join(fixturesDir, f));
    const actual = readFileSync(join(out, f));
    assert.ok(actual.equals(expected), `${f} differs from the reference fixture`);
  }
});

test('snapshot: DST labels are computed for the window year', () => {
  const out = mkdtempSync(join(tmpdir(), 'daylight-dstlabel-'));
  execFileSync('node', ['tools/generate-charts.mjs', '--year', '2025', '--out', out], {
    cwd: root,
  });
  const cologne = readFileSync(join(out, 'cologne-daylight.svg'), 'utf8');
  const ny = readFileSync(join(out, 'new-york-daylight.svg'), 'utf8');
  // Window Dec 2025 -> Jun 2026: Berlin changes on Mar 29 2026 and New York
  // on Mar 8 2026. The hardcoded config labels ("Mar 28" / "Mar 14") were
  // only correct for the default year 2026.
  assert.match(cologne, /Mar 29: clocks change UTC\+1 → UTC\+2/);
  assert.match(ny, /Mar 8: clocks change UTC-5 → UTC-4/);
  assert.doesNotMatch(cologne, /Mar 28/);
});
