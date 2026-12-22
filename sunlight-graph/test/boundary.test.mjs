import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWindow, compute, computeGeneral } from '../dist/generate.js';

// Tolerances reflect the chart's purpose (days over months): a few minutes of
// model divergence is accepted, and documented in comments where it occurs.

test('dispatch: |lat| <= 54 uses the classic path, above 54 the general path', () => {
  const Wn = makeWindow(2026, 'north');
  assert.equal(compute(54, 10, 'Europe/Berlin', Wn).kind, 'classic');
  assert.equal(compute(54.0001, 10, 'Europe/Berlin', Wn).kind, 'general');
  const Ws = makeWindow(2026, 'south');
  assert.equal(compute(-54, -68.3, 'America/Argentina/Ushuaia', Ws).kind, 'classic');
  assert.equal(compute(-54.0001, -68.3, 'America/Argentina/Ushuaia', Ws).kind, 'general');
});

for (const [hemi, lon, tz] of [
  ['north', 10, 'Europe/Berlin'],
  ['south', -68.3, 'America/Argentina/Ushuaia'],
]) {
  test(`boundary continuity at 54 deg (${hemi}): classic(54) vs general(54.0001)`, () => {
    const W = makeWindow(2026, hemi);
    const s = hemi === 'north' ? 1 : -1;
    const Dc = compute(s * 54, lon, tz, W);
    const Dg = compute(s * 54.0001, lon, tz, W);
    let maxDay = 0;
    let maxNightFar = 0;
    let maxNightNear = 0;
    for (let i = 0; i < W.N; i++) {
      maxDay = Math.max(maxDay, Math.abs(Dc.dayLen(i) - Dg.dayLen(i)));
      const nl = Math.abs(Dc.nightLen(i) - Dg.nightLen(i));
      if (Dc.pinch && Math.abs(i - Dc.pinch.xDay) <= 2) {
        maxNightNear = Math.max(maxNightNear, nl);
      } else {
        maxNightFar = Math.max(maxNightFar, nl);
      }
    }
    assert.ok(maxDay <= 1, `dayLen step of ${maxDay.toFixed(2)} min at the boundary`);
    // Away from the wedge closure the two models agree within a few minutes
    // (measured: ~0.4 min north, ~3.6 min south).
    assert.ok(maxNightFar <= 5, `nightLen step of ${maxNightFar.toFixed(2)} min at the boundary`);
    // On the final full-night days before the pinch the night-based model
    // (one declination per night, symmetric dusk/dawn) diverges from exact
    // sampling: ~0.7 min in the north (pinch near the solstice) but ~10 min
    // in the south (pinch in November, fast declination change). Accepted
    // within the chart's few-minutes tolerance.
    assert.ok(maxNightNear <= 15, `nightLen step near pinch of ${maxNightNear.toFixed(2)} min`);
    // The pinch itself comes from shared code and must agree across paths.
    assert.ok(Dc.pinch && Dg.pinch, 'both paths find a pinch at 54 deg');
    assert.ok(Math.abs(Dc.pinch.xDay - Dg.pinch.xDay) <= 0.01, 'pinch xDay agrees');
    assert.equal(Dc.lastNight, Dg.lastNight, 'last full night agrees');
  });
}

test('classic vs general cross-validation at mid latitudes', () => {
  const W = makeWindow(2026, 'north');
  for (const lat of [40, 50, 53]) {
    const Dc = compute(lat, 10, 'Europe/Berlin', W);
    const Dg = computeGeneral(lat, 10, 'Europe/Berlin', W);
    let maxDay = 0;
    let maxNight = 0;
    let maxNightFull = 0;
    for (let i = 0; i < W.N; i++) {
      maxDay = Math.max(maxDay, Math.abs(Dc.dayLen(i) - Dg.dayLen(i)));
      const nl = Math.abs(Dc.nightLen(i) - Dg.nightLen(i));
      maxNight = Math.max(maxNight, nl);
      if (Dc.nightLen(i) >= 60 && Dg.nightLen(i) >= 60) {
        maxNightFull = Math.max(maxNightFull, nl);
      }
    }
    assert.ok(maxDay <= 1, `lat ${lat}: dayLen diff ${maxDay.toFixed(2)} min`);
    // Full nights (>= 60 min on both paths) agree within a minute.
    assert.ok(maxNightFull <= 1, `lat ${lat}: nightLen diff ${maxNightFull.toFixed(2)} min`);
    // Short nights near the pinch diverge more (measured up to ~4 min at
    // 53 N); accepted within the few-minutes tolerance.
    assert.ok(maxNight <= 5, `lat ${lat}: nightLen diff near pinch ${maxNight.toFixed(2)} min`);
  }
});
