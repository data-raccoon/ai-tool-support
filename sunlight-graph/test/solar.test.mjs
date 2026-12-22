import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sol,
  tzOffsetMinutes,
  makeWindow,
  compute,
  findPinch,
  nightTables,
} from '../dist/generate.js';

const RAD = Math.PI / 180;
const near = (actual, expected, tol, msg) =>
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg}: expected ${expected} ±${tol}, got ${actual}`,
  );

test('sol: declination at the solstices', () => {
  const jun = sol(new Date(Date.UTC(2027, 5, 21, 12))).decl / RAD;
  const dec = sol(new Date(Date.UTC(2026, 11, 21, 12))).decl / RAD;
  near(jun, 23.44, 0.1, 'June solstice declination');
  near(dec, -23.44, 0.1, 'December solstice declination');
});

test('tzOffsetMinutes: IANA offsets and DST transitions', () => {
  assert.equal(tzOffsetMinutes('Europe/Berlin', new Date(Date.UTC(2027, 0, 15, 12))), 60);
  assert.equal(tzOffsetMinutes('Europe/Berlin', new Date(Date.UTC(2027, 6, 15, 12))), 120);
  assert.equal(tzOffsetMinutes('America/New_York', new Date(Date.UTC(2027, 0, 15, 12))), -300);
  assert.equal(tzOffsetMinutes('America/New_York', new Date(Date.UTC(2027, 6, 15, 12))), -240);
  assert.equal(tzOffsetMinutes('UTC', new Date(Date.UTC(2027, 0, 15, 12))), 0);
  // Germany 2027: clocks change Mar 28 at 01:00 UTC.
  assert.equal(tzOffsetMinutes('Europe/Berlin', new Date(Date.UTC(2027, 2, 28, 0))), 60);
  assert.equal(tzOffsetMinutes('Europe/Berlin', new Date(Date.UTC(2027, 2, 28, 12))), 120);
  // US 2027: clocks change Mar 14 at 07:00 UTC.
  assert.equal(tzOffsetMinutes('America/New_York', new Date(Date.UTC(2027, 2, 14, 6))), -300);
  assert.equal(tzOffsetMinutes('America/New_York', new Date(Date.UTC(2027, 2, 14, 12))), -240);
});

test('makeWindow: northern and southern solstice windows', () => {
  const north = makeWindow(2026, 'north');
  assert.equal(north.N, 183);
  assert.equal(north.days[0].toISOString(), '2026-12-21T12:00:00.000Z');
  assert.equal(north.days[north.N - 1].toISOString(), '2027-06-21T12:00:00.000Z');
  assert.equal(north.extDates.length, north.N + 2);

  const south = makeWindow(2026, 'south');
  assert.equal(south.days[0].toISOString(), '2026-06-21T12:00:00.000Z');
  assert.equal(south.days[south.N - 1].toISOString(), '2026-12-21T12:00:00.000Z');
});

test('classic path: Cologne spot values against timeanddate.com', () => {
  const W = makeWindow(2026, 'north');
  const D = compute(50.9375, 6.9603, 'Europe/Berlin', W);
  assert.equal(D.kind, 'classic');
  // Dec 21: daylight 7 h 55 m (8:33–16:28), full night ~12 h.
  near(D.dayLen(0), 7 * 60 + 55, 2, 'Cologne Dec 21 daylight');
  near(D.sr[0], 8 * 60 + 33, 2, 'Cologne Dec 21 sunrise');
  near(D.ss[0], 16 * 60 + 28, 2, 'Cologne Dec 21 sunset');
  near(D.nightLen(0), 12 * 60, 3, 'Cologne Dec 21 full night');
  // Longest day: 16 h 32 m.
  near(D.dayLen(D.maxIdx), 16 * 60 + 32, 2, 'Cologne longest day');
  // Last full night late May (model-derived, ±2 days tolerance).
  const lastDate = W.days[D.lastNight];
  assert.equal(lastDate.getUTCMonth(), 4, 'last full night in May');
  assert.ok(
    lastDate.getUTCDate() >= 24 && lastDate.getUTCDate() <= 28,
    `last full night May 24-28, got May ${lastDate.getUTCDate()}`,
  );
});

test('classic path: New York spot values against timeanddate.com', () => {
  const W = makeWindow(2026, 'north');
  const D = compute(40.7128, -74.006, 'America/New_York', W);
  assert.equal(D.kind, 'classic');
  near(D.nightLen(0), 11 * 60 + 27, 2, 'New York Dec 21 full night');
  near(D.nightLen(W.N - 1), 4 * 60 + 41, 3, 'New York Jun 21 full night');
  // New York never loses full night in this window.
  assert.equal(D.lastNight, W.N - 1);
  assert.equal(D.pinch, null);
});

test('general path: Tromsø polar night and midnight sun', () => {
  const W = makeWindow(2026, 'north');
  const D = compute(69.65, 18.96, 'Europe/Oslo', W);
  assert.equal(D.kind, 'general');
  // Polar night around the winter solstice: no daylight at all.
  assert.equal(D.dayLen(0), 0);
  // Midnight sun at the summer solstice: full-column daylight.
  assert.equal(D.dayLen(W.N - 1), 1440);
  assert.ok(D.nightLen(0) > 0, 'full night exists in December');
  assert.equal(D.nightLen(W.N - 1), 0, 'no full night at midnight sun');
});

test('general path: band intervals partition each day', () => {
  const W = makeWindow(2026, 'north');
  for (const [lat, lon, tz] of [
    [69.65, 18.96, 'Europe/Oslo'],
    [64.15, -21.94, 'Atlantic/Reykjavik'],
    [-54.8, -68.3, 'America/Argentina/Ushuaia'],
  ]) {
    const D = compute(lat, lon, tz, W);
    assert.equal(D.kind, 'general');
    for (const i of [0, 30, 90, 150, W.N - 1]) {
      let total = 0;
      for (let b = 0; b < 5; b++) {
        for (const [t0, t1] of D.bands[b][i]) {
          assert.ok(
            t0 >= -1e-6 && t1 <= 1440 + 1e-6 && t1 > t0,
            `interval [${t0}, ${t1}] out of range (day ${i}, band ${b})`,
          );
          total += t1 - t0;
        }
      }
      near(total, 1440, 0.01, `day ${i} partition for lat ${lat}`);
    }
  }
});

test('southern window: Sydney keeps full night all year', () => {
  const W = makeWindow(2026, 'south');
  const D = compute(-33.87, 151.21, 'Australia/Sydney', W);
  assert.equal(D.kind, 'classic');
  assert.equal(D.lastNight, W.N - 1, 'full night lasts all year');
  assert.equal(D.pinch, null);
  // Shortest day at the June solstice, longest at December.
  assert.ok(D.dayLen(0) < D.dayLen(W.N - 1));
  near(D.dayLen(0), 9 * 60 + 54, 3, 'Sydney Jun 21 daylight');
  near(D.dayLen(D.maxIdx), 14 * 60 + 24, 3, 'Sydney Dec 21 daylight');
});

test('findPinch: null below the onset latitude, present above, both hemispheres', () => {
  const cases = [
    [
      'north',
      10,
      'Europe/Berlin',
      [
        [40, false],
        [48.5, false],
        [48.75, true],
        [49, true],
      ],
    ],
    [
      'south',
      -68.3,
      'America/Argentina/Ushuaia',
      [
        [-40, false],
        [-48.5, false],
        [-48.75, true],
        [-49, true],
      ],
    ],
  ];
  for (const [hemi, lon, tz, lats] of cases) {
    const W = makeWindow(2026, hemi);
    const T = nightTables(lon, (d) => tzOffsetMinutes(tz, d), W);
    for (const [lat, expected] of lats) {
      const p = findPinch(lat, T, W);
      assert.equal(!!p, expected, `${hemi} lat ${lat}`);
      if (p) {
        assert.ok(p.xDay > 0 && p.xDay < W.N, 'pinch xDay within the window');
        assert.ok(p.yMin >= 0 && p.yMin < 1440, 'pinch yMin within the day');
      }
    }
  }
});

test('findPinch: Cologne pinch falls in late May', () => {
  const W = makeWindow(2026, 'north');
  const T = nightTables(6.9603, (d) => tzOffsetMinutes('Europe/Berlin', d), W);
  const p = findPinch(50.9375, T, W);
  assert.ok(p, 'Cologne pinches');
  const d = W.days[Math.floor(p.xDay)];
  assert.equal(d.getUTCMonth(), 4, `pinch in May, got ${d.toISOString().slice(0, 10)}`);
});

test('solstice dates: window anchors on the 21st; chip value unaffected in off years', () => {
  // Known limitation: makeWindow and the solstice labels hardcode Dec 21 /
  // Jun 21, but the astronomical solstice falls on Dec 21-22 / Jun 20-22.
  // In 2019 and 2027 the December solstice is on the 22nd, so day 1 is
  // marginally shorter than day 0 and the "shortest day" chip reads
  // dayLen(0). The difference is < 0.1 min and rounds to the same displayed
  // value, so only the label date is off.
  for (const year of [2019, 2027]) {
    const W = makeWindow(year, 'north');
    const D = compute(50.9375, 6.9603, 'Europe/Berlin', W);
    let argmin = 0;
    for (let i = 1; i < W.N; i++) if (D.dayLen(i) < D.dayLen(argmin)) argmin = i;
    assert.ok(argmin <= 1, `${year}: shortest day at index ${argmin}`);
    assert.ok(Math.abs(D.dayLen(0) - D.dayLen(argmin)) < 0.1, `${year}: sub-0.1 min difference`);
    assert.equal(
      Math.round(D.dayLen(0)),
      Math.round(D.dayLen(argmin)),
      `${year}: chip value unchanged`,
    );
  }
  // Southern window starts Jun 21; in 2024 the solstice was Jun 20 (before
  // the window), so day 0 is correctly the shortest day inside the window.
  const W = makeWindow(2024, 'south');
  const D = compute(-33.87, 151.21, 'Australia/Sydney', W);
  assert.ok(D.dayLen(0) <= D.dayLen(1), 'south 2024: day 0 shortest in window');
});
