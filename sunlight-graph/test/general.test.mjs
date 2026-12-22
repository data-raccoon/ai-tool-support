import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWindow, compute, tzOffsetMinutes, sunAltitudeDeg } from '../dist/generate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixturesDir = fileURLToPath(new URL('./fixtures/general', import.meta.url));

// Snapshot fixtures for the general rendering path (|lat| > 54). All five
// reference charts are classic-path, so buildGeneral has its own fixtures.
// Regenerate with:
//   node dist/generate.js --lat 69.65 --lon 18.96 --tz Europe/Oslo --city Tromso --out test/fixtures/general
//   node dist/generate.js --lat -54.8 --lon -68.3 --tz America/Argentina/Ushuaia --city Ushuaia --out test/fixtures/general
const CASES = [
  {
    file: 'tromso-daylight.svg',
    args: ['--lat', '69.65', '--lon', '18.96', '--tz', 'Europe/Oslo', '--city', 'Tromso'],
  },
  {
    file: 'ushuaia-daylight.svg',
    args: [
      '--lat',
      '-54.8',
      '--lon',
      '-68.3',
      '--tz',
      'America/Argentina/Ushuaia',
      '--city',
      'Ushuaia',
    ],
  },
];

test('general path: custom charts are byte-identical to the reference fixtures', () => {
  for (const c of CASES) {
    const out = mkdtempSync(join(tmpdir(), 'daylight-general-'));
    execFileSync('node', ['dist/generate.js', ...c.args, '--out', out], { cwd: root });
    const expected = readFileSync(join(fixturesDir, c.file));
    const actual = readFileSync(join(out, c.file));
    assert.ok(actual.equals(expected), `${c.file} differs from the reference fixture`);
    assert.doesNotMatch(actual.toString('utf8'), /NaN|undefined/);
  }
});

// Independent spot-check: sample the sun's altitude directly (exported
// sunAltitudeDeg) across a day in absolute time, find a threshold crossing,
// and compare its wall-clock reading with the band edges compute() reports.
// This deliberately does NOT reuse computeGeneral's frame construction, so
// it catches frame/offset bugs such as DST transition days.
const RAD = Math.PI / 180;

function trueLocalMidnight(tz, anchor) {
  let ms = anchor.getTime() - (720 + tzOffsetMinutes(tz, anchor)) * 60000;
  for (let it = 0; it < 4; it++) {
    const next = anchor.getTime() - (720 + tzOffsetMinutes(tz, new Date(ms))) * 60000;
    if (next === ms) break;
    ms = next;
  }
  return ms;
}

function wallReading(tz, ms) {
  const m = ms / 60000 + tzOffsetMinutes(tz, new Date(ms));
  return ((m % 1440) + 1440) % 1440;
}

// Wall-clock minute of the first `thresholdDeg` crossing after local midnight
// of chart day `dayIdx` (morning = rising crossing, evening = falling).
function expectedCrossingWallMin(lat, lon, tz, W, dayIdx, thresholdDeg, morning) {
  const start = trueLocalMidnight(tz, W.days[dayIdx]);
  let prevMs = start;
  let prev = sunAltitudeDeg(lat * RAD, lon, new Date(start));
  for (let ms = start + 60000; ms <= start + 30 * 3600000; ms += 60000) {
    const h = sunAltitudeDeg(lat * RAD, lon, new Date(ms));
    const crossed =
      (prev < thresholdDeg && h >= thresholdDeg) || (prev >= thresholdDeg && h < thresholdDeg);
    if (crossed && h > prev === morning) {
      const f = (thresholdDeg - prev) / (h - prev);
      return wallReading(tz, prevMs + f * 60000);
    }
    prevMs = ms;
    prev = h;
  }
  return null;
}

test('general path: band edges match independent altitude sampling', () => {
  // Tromso, a normal mid-February day: sunrise and sunset (-0.833 deg).
  {
    const W = makeWindow(2026, 'north');
    const D = compute(69.65, 18.96, 'Europe/Oslo', W);
    assert.equal(D.kind, 'general');
    const day = 60;
    const dayIvs = D.bands[4][day];
    assert.equal(dayIvs.length, 1, 'single daylight interval');
    const sr = expectedCrossingWallMin(69.65, 18.96, 'Europe/Oslo', W, day, -0.833, true);
    const ss = expectedCrossingWallMin(69.65, 18.96, 'Europe/Oslo', W, day, -0.833, false);
    assert.ok(sr !== null && ss !== null, 'sunrise/sunset exist');
    assert.ok(
      Math.abs(dayIvs[0][0] - sr) <= 2,
      `sunrise: band edge ${dayIvs[0][0].toFixed(1)} vs wall ${sr.toFixed(1)}`,
    );
    assert.ok(
      Math.abs(dayIvs[0][1] - ss) <= 2,
      `sunset: band edge ${dayIvs[0][1].toFixed(1)} vs wall ${ss.toFixed(1)}`,
    );
  }

  // Ushuaia (southern window), a September day: sunrise and sunset.
  {
    const W = makeWindow(2026, 'south');
    const D = compute(-54.8, -68.3, 'America/Argentina/Ushuaia', W);
    assert.equal(D.kind, 'general');
    const day = 90;
    const dayIvs = D.bands[4][day];
    assert.equal(dayIvs.length, 1, 'single daylight interval');
    const sr = expectedCrossingWallMin(
      -54.8,
      -68.3,
      'America/Argentina/Ushuaia',
      W,
      day,
      -0.833,
      true,
    );
    const ss = expectedCrossingWallMin(
      -54.8,
      -68.3,
      'America/Argentina/Ushuaia',
      W,
      day,
      -0.833,
      false,
    );
    assert.ok(sr !== null && ss !== null, 'sunrise/sunset exist');
    assert.ok(
      Math.abs(dayIvs[0][0] - sr) <= 2,
      `sunrise: band edge ${dayIvs[0][0].toFixed(1)} vs wall ${sr.toFixed(1)}`,
    );
    assert.ok(
      Math.abs(dayIvs[0][1] - ss) <= 2,
      `sunset: band edge ${dayIvs[0][1].toFixed(1)} vs wall ${ss.toFixed(1)}`,
    );
  }

  // North Cape on its spring-forward DST day (2027-03-28): the nautical dawn
  // (-12 deg) must sit at its true wall-clock reading (~01:53; the sun only
  // dips to ~-16 deg at midnight that day, so -12 is the deepest morning
  // crossing). This is the regression test for the DST frame defect: before
  // the fix, the day frame was built from the post-transition anchor offset
  // and this edge was plotted ~60 min too low (frame 173.5 instead of wall
  // 113.5).
  {
    const W = makeWindow(2026, 'north');
    const D = compute(71.17, 25.78, 'Europe/Oslo', W);
    assert.equal(D.kind, 'general');
    const di = D.dstIndices[0];
    assert.ok(di !== undefined, 'North Cape has a DST transition in the window');
    const expected = expectedCrossingWallMin(71.17, 25.78, 'Europe/Oslo', W, di, -12, true);
    assert.ok(expected !== null, 'nautical dawn exists on the DST day');
    const morningEdges = [];
    for (let b = 0; b < 5; b++) {
      for (const [t0, t1] of D.bands[b][di]) {
        for (const f of [t0, t1]) {
          if (f > 1e-6 && f < 720) morningEdges.push(f);
        }
      }
    }
    assert.ok(morningEdges.length > 0, 'morning twilight edges exist on the DST day');
    const closest = Math.min(...morningEdges.map((f) => Math.abs(f - expected)));
    assert.ok(
      closest <= 2,
      `DST-day nautical dawn: nearest band edge is ${closest.toFixed(1)} min from wall ${expected.toFixed(1)}`,
    );
  }
});
