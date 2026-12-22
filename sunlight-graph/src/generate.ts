#!/usr/bin/env node
/**
 * daylight-charts — "The light returns" SVG generator
 * ---------------------------------------------------
 * Renders daylight / twilight / full-night charts for one location over the
 * span winter solstice -> summer solstice. Northern hemisphere windows run
 * Dec 21 <year> -> Jun 21 <year+1>, southern hemisphere windows Jun 21 <year>
 * -> Dec 21 <year>.
 *
 * Zero runtime dependencies, Node (>= 22). Usage:
 *
 *   npm run charts                 # build + write the 5 reference charts into ./out
 *   node dist/generate.js --help    # CLI reference
 *   node dist/generate.js --lat 50.73 --lon 7.10 --tz Europe/Berlin --lang de
 *
 * Output: one standalone .svg per chart (920 x 660, dark theme).
 *
 * The full model and rendering spec are documented in README.md and
 * docs/archive/ (historical deep-dive).
 */

import { writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One band edge per chart day, in local minutes (0 = 0:00, 1440 = 24:00). */
type BandEdge = number[];

interface SolarPosition {
  /** Solar declination, radians. */
  decl: number;
  /** Equation of time, minutes. */
  eotMin: number;
}

interface Pinch {
  /** Fractional chart day where the full-night wedge closes. */
  xDay: number;
  /** Local minutes of the pinch point (that night's solar midnight). */
  yMin: number;
}

interface EveningWrap {
  /** Last chart day whose evening carries a full-night band. */
  E: number;
  /** Fractional chart day where astro dusk crosses 24:00. */
  xE: number;
}

interface LocationData {
  kind: 'classic';
  /** Astro dawn of night j, morning frame of day j (clamped to [0, nDawn]). */
  dawnNight: BandEdge;
  /** Top edge of the morning full-night band (min of spill and dawnNight). */
  nightTop: BandEdge;
  /** Nautical dawn / dusk (day-based). */
  nDawn: BandEdge;
  nDusk: BandEdge;
  /** Civil dawn / dusk (day-based). */
  cDawn: BandEdge;
  cDusk: BandEdge;
  /** Sunrise / sunset (day-based, incl. refraction at -0.833 deg). */
  sr: BandEdge;
  ss: BandEdge;
  /** Astro dusk of night j+1, evening frame of day j, clamped to 1440. */
  aDuskDisp: BandEdge;
  /** Full-night duration of day i, minutes. */
  nightLen: (i: number) => number;
  /** Daylight duration of day i, minutes. */
  dayLen: (i: number) => number;
  /** Chart day with the longest daylight. */
  maxIdx: number;
  /** Last chart day with a full night (> 1 min), or -1. */
  lastNight: number;
  /** Chart days whose UTC offset differs from the previous day (DST). */
  dstIndices: number[];
  /** Sub-day position where the full-night wedge closes, if it does. */
  pinch: Pinch | null;
  /** Where the evening full-night band tapers out at 24:00, if it does. */
  evEnd: EveningWrap | null;
}

/**
 * General-path data (|lat| > 54): bands as exact interval lists per day,
 * extracted by sampling the sun's altitude in absolute time. Handles
 * midnight sun, polar night and twilight events that cross local midnight,
 * which the classic day-based model cannot represent.
 */
interface GeneralData {
  kind: 'general';
  /**
   * bands[band][day] = list of [start, end] intervals in local minutes.
   * Band order: 0 = full night, 1 = astronomical, 2 = nautical,
   * 3 = civil twilight, 4 = daylight.
   */
  bands: [number, number][][][];
  /** Solar noon of day i in local minutes (for annotation chips). */
  noonLocal: (i: number) => number;
  nightLen: (i: number) => number;
  dayLen: (i: number) => number;
  maxIdx: number;
  lastNight: number;
  dstIndices: number[];
  pinch: Pinch | null;
}

type ChartData = LocationData | GeneralData;

/** One band interval on one chart day, in local minutes. */
interface Piece {
  day: number;
  top: number;
  bot: number;
}

interface ChartWindow {
  /** Chart day anchors, 12:00 UTC, N entries. */
  days: Date[];
  /** Number of chart days (columns). */
  N: number;
  /** Extended anchors: days[0]-1 .. days[N-1]+2, N+2 entries. */
  extDates: Date[];
  hemisphere: 'north' | 'south';
  year: number;
}

interface CliOptions {
  lat?: number;
  lon?: number;
  tz?: string;
  lang: 'en' | 'de';
  year: number;
  out: string;
  file?: string;
  city?: string;
  help: boolean;
}

// ---------------------------------------------------------------------------
// Month names
// ---------------------------------------------------------------------------

const enMonShort = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const deMon = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];

// ---------------------------------------------------------------------------
// Solar model (NOAA low-precision approximation)
// ---------------------------------------------------------------------------

const RAD = Math.PI / 180;

/** Solar declination (rad) and equation of time (minutes) for a Date (UTC). */
function sol(date: Date): SolarPosition {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360; // mean longitude
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD; // mean anomaly
  const lambda = ((L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) % 360) * RAD; // ecliptic longitude
  const eps = (23.439 - 0.0000004 * n) * RAD; // obliquity
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const alpha = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)); // right ascension
  let eot = ((L * RAD - alpha) * 180) / Math.PI; // equation of time
  eot = ((eot + 180) % 360) - 180;
  return { decl, eotMin: eot * 4 };
}

// ---------------------------------------------------------------------------
// IANA timezone offsets via Intl (zero-dependency)
// ---------------------------------------------------------------------------

const tzFormatters = new Map<string, Intl.DateTimeFormat>();
const offsetCache = new Map<string, number>();

/** UTC offset of an IANA timezone at a given instant, in minutes east of UTC. */
function tzOffsetMinutes(tz: string, date: Date): number {
  const key = `${tz}|${date.getTime()}`;
  const hit = offsetCache.get(key);
  if (hit !== undefined) return hit;
  let dtf = tzFormatters.get(tz);
  if (!dtf) {
    // Throws RangeError for invalid IANA names — used for CLI validation.
    dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' });
    tzFormatters.set(tz, dtf);
  }
  const part = dtf.formatToParts(date).find((p) => p.type === 'timeZoneName');
  const name = part ? part.value : 'GMT';
  let minutes = 0;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (m) minutes = (m[1] === '-' ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
  offsetCache.set(key, minutes);
  return minutes;
}

// ---------------------------------------------------------------------------
// Chart window: winter solstice -> summer solstice
// ---------------------------------------------------------------------------

function makeWindow(year: number, hemisphere: 'north' | 'south'): ChartWindow {
  const startMs =
    hemisphere === 'north'
      ? Date.UTC(year, 11, 21, 12) // Dec 21
      : Date.UTC(year, 5, 21, 12); // Jun 21
  const endMs =
    hemisphere === 'north'
      ? Date.UTC(year + 1, 5, 21, 12) // Jun 21 next year
      : Date.UTC(year, 11, 21, 12); // Dec 21 same year
  const N = Math.round((endMs - startMs) / 86400000) + 1;
  const days: Date[] = [];
  for (let i = 0; i < N; i++) days.push(new Date(startMs + i * 86400000));
  const extDates: Date[] = [];
  for (let j = 0; j <= N + 1; j++) extDates.push(new Date(startMs - 86400000 + j * 86400000));
  return { days, N, extDates, hemisphere, year };
}

// ---------------------------------------------------------------------------
// Night tables: per-night solar noon (UTC minutes), tz offset, midnight declination
// ---------------------------------------------------------------------------

interface NightTables {
  noonUTC: number[];
  tzE: number[];
  dmArr: number[];
}

function nightTables(lonDeg: number, tzOf: (d: Date) => number, W: ChartWindow): NightTables {
  const noonUTC: number[] = [],
    tzE: number[] = [];
  for (let j = 0; j < W.extDates.length; j++) {
    const { eotMin } = sol(W.extDates[j]);
    noonUTC.push(720 - eotMin - lonDeg * 4); // solar noon in UTC minutes of day j-1
    tzE.push(tzOf(W.extDates[j]));
  }
  const dmArr: number[] = []; // declination at each night's solar midnight (deg)
  for (let j = 0; j <= W.N; j++) {
    dmArr.push(sol(new Date(W.extDates[j].getTime() + 43200000)).decl / RAD);
  }
  return { noonUTC, tzE, dmArr };
}

// ---------------------------------------------------------------------------
// Pinch: the night where full darkness shrinks to zero
// ---------------------------------------------------------------------------
//
// The sun fails to reach -18 deg at solar midnight once |lat + declination|
// exceeds 72 deg (from sin h = -cos(phi + delta) at midnight). The full-night
// band therefore converges to a POINT at that night's solar midnight;
// interpolating the declination between the two nights gives sub-day precision
// for where the wedge closes. Rendering anything else (collapsing the band to
// 0:00) creates a one-pixel spike artifact at the top border.
//
// North: declination rises past 72 - lat. South: declination falls below
// -72 - lat. Mid-latitudes (|lat| < ~48.6) never pinch.

function findPinch(latDeg: number, T: NightTables, W: ChartWindow): Pinch | null {
  const north = W.hemisphere === 'north';
  const threshDeg = north ? 72 - latDeg : -72 - latDeg;
  const possible = north ? threshDeg < 23.44 : threshDeg > -23.44;
  if (!possible) return null;
  for (let j = 1; j <= W.N; j++) {
    const crossed = north
      ? T.dmArr[j] > threshDeg && T.dmArr[j - 1] <= threshDeg
      : T.dmArr[j] < threshDeg && T.dmArr[j - 1] >= threshDeg;
    if (crossed) {
      const f = north
        ? (threshDeg - T.dmArr[j - 1]) / (T.dmArr[j] - T.dmArr[j - 1])
        : (T.dmArr[j - 1] - threshDeg) / (T.dmArr[j - 1] - T.dmArr[j]);
      let yMin = T.noonUTC[j] + T.tzE[j] - 720; // solar midnight in local minutes
      if (yMin < 0) yMin += 1440;
      if (yMin >= 1440) yMin -= 1440;
      return { xDay: j - 1 + f, yMin };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Location computation (classic path: |lat| <= 54)
// ---------------------------------------------------------------------------

/**
 * Compute all band edges for one location.
 *
 * Two time bases are used deliberately:
 *
 *  - DAY-BASED  (declination at the day's noon) for sunrise/sunset, civil and
 *    nautical twilight. These events never cross local midnight at the
 *    supported latitudes (< ~54 deg), so per-day sampling is exact enough.
 *
 *  - NIGHT-BASED (declination at the night's solar midnight, dusk and dawn
 *    symmetric around it) for astronomical twilight and full night. Astro
 *    dusk crosses local midnight in the second half of May; computing dusk and
 *    dawn of the SAME night from the SAME declination is what makes the
 *    full-night band close correctly at the "pinch". All events are computed in
 *    absolute time and converted to each chart day's local clock frame, so
 *    DST transitions are handled per frame without special cases.
 *
 * Returns edges in LOCAL MINUTES of each chart day (0 = 0:00, 1440 = 24:00),
 * plus the pinch and evening-wrap geometry used to terminate the night band.
 */
function computeClassic(
  latDeg: number,
  lonDeg: number,
  tzName: string,
  W: ChartWindow,
): LocationData {
  const lat = latDeg * RAD;
  const N = W.N;
  const tzOf = (d: Date): number => tzOffsetMinutes(tzName, d);

  // --- day-based bands ------------------------------------------------------
  const nDawn: BandEdge = [],
    cDawn: BandEdge = [],
    sr: BandEdge = [],
    ss: BandEdge = [],
    cDusk: BandEdge = [],
    nDusk: BandEdge = [];
  for (const d of W.days) {
    const tz = tzOf(d);
    const { decl, eotMin } = sol(d);
    const noon = 720 - eotMin - lonDeg * 4 + tz; // solar noon, local minutes
    const rs = (alt: number): { rise: number; set: number } => {
      const cosH =
        (Math.sin(alt * RAD) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
      if (cosH <= -1) return { rise: 0, set: 1440 }; // sun never crosses: all day
      if (cosH >= 1) return { rise: 720, set: 720 }; // sun never crosses: no day
      const H = Math.acos(cosH) / RAD;
      return { rise: noon - 4 * H, set: noon + 4 * H };
    };
    const Nt = rs(-12),
      C = rs(-6),
      S = rs(-0.833);
    nDawn.push(Nt.rise);
    nDusk.push(Nt.set);
    cDawn.push(Math.max(Nt.rise, C.rise));
    cDusk.push(Math.min(S.set, C.set));
    sr.push(Math.max(C.rise, S.rise));
    ss.push(Math.min(C.set, S.set));
  }

  // --- night-based bands -----------------------------------------------------
  // Night j starts on the evening of chart day j-1 and ends on the morning of
  // chart day j. Extended one day each side so the window edges are complete.
  const { noonUTC, tzE, dmArr } = nightTables(lonDeg, tzOf, W);
  const mDawn: number[] = new Array(N).fill(0); // astro dawn of night j, morning of day j
  const spill: number[] = new Array(N).fill(0); // astro dusk past midnight, morning of day j
  const duskRaw: number[] = new Array(N).fill(1440); // astro dusk of night j+1, evening of day j
  const ev: (number | null)[] = new Array(N).fill(null); // unclamped evening value (for wrap interpolation)
  for (let j = 0; j <= N; j++) {
    const dm = dmArr[j];
    const cosH =
      (Math.sin(-18 * RAD) - Math.sin(lat) * Math.sin(dm * RAD)) /
      (Math.cos(lat) * Math.cos(dm * RAD));
    if (cosH <= -1) continue; // sun never reaches -18 deg that night
    const H = Math.acos(Math.max(-1, Math.min(1, cosH))) / RAD;
    const delta = 4 * (180 - H); // half-length of the dark night, minutes
    const tMid = j * 1440 + noonUTC[j] + 720; // solar midnight, absolute minutes
    const tDusk = tMid - delta,
      tDawn = tMid + delta;
    if (j < N) {
      mDawn[j] = tDawn - (j + 1) * 1440 + tzE[j + 1];
      spill[j] = Math.max(0, tDusk - (j + 1) * 1440 + tzE[j + 1]);
    }
    if (j >= 1 && j - 1 < N) {
      duskRaw[j - 1] = tDusk - j * 1440 + tzE[j];
      ev[j - 1] = tDusk - j * 1440 + tzE[j];
    }
  }

  // --- pinch: the night where full darkness shrinks to zero -----------------
  const pinch = findPinch(latDeg, { noonUTC, tzE, dmArr }, W);

  // --- evening wrap: where astro dusk crosses 24:00 -------------------------
  // The evening full-night band tapers to zero exactly ON the bottom border
  // (dusk = 24:00); the polygon is trimmed there instead of continuing as a
  // degenerate zero-width strip along the border.
  let evEnd: EveningWrap | null = null;
  for (let i = 0; i < N - 1; i++) {
    const a = ev[i],
      b = ev[i + 1];
    if (a !== null && a < 1440 && (b === null || b >= 1440)) {
      const xE = i + (1440 - a) / ((b ?? 1440) - a);
      evEnd = { E: i, xE };
      break;
    }
  }

  // --- derived edges ---------------------------------------------------------
  const dawnNight = mDawn.map((m, i) => Math.max(0, Math.min(m, nDawn[i])));
  const nightTop = dawnNight.map((dn, i) => Math.min(spill[i], dn));
  const aDuskDisp = duskRaw.map((r) => Math.min(1440, r));
  const nightLen = (i: number): number =>
    Math.max(0, dawnNight[i] - nightTop[i]) + Math.max(0, 1440 - duskRaw[i]);
  const dayLen = (i: number): number => ss[i] - sr[i];
  const maxIdx = W.days.reduce((b, d, i) => (dayLen(i) > dayLen(b) ? i : b), 0);
  let lastNight = -1;
  for (let i = 0; i < N; i++) if (nightLen(i) > 1) lastNight = i;
  const dstIndices: number[] = [];
  for (let i = 1; i < N; i++) {
    if (tzOf(W.days[i]) !== tzOf(W.days[i - 1])) dstIndices.push(i);
  }

  return {
    kind: 'classic',
    dawnNight,
    nightTop,
    nDawn,
    cDawn,
    sr,
    ss,
    cDusk,
    nDusk,
    aDuskDisp,
    nightLen,
    dayLen,
    maxIdx,
    lastNight,
    dstIndices,
    pinch,
    evEnd,
  };
}

// ---------------------------------------------------------------------------
// General path (|lat| > 54): altitude sampling in absolute time
// ---------------------------------------------------------------------------
//
// Above ~54 deg latitude, twilight events start crossing local midnight and
// the day-based model clamps them to the chart borders (vertical-cut
// artifacts). The general path samples the sun's altitude every few minutes
// in absolute time, classifies each sample into a band, and extracts exact
// band intervals per chart day — including intervals that wrap through
// midnight, midnight sun (full-column daylight) and polar night.

const GENERAL_LAT_THRESHOLD = 54;
const SAMPLE_STEP_MIN = 5;
const ALT_THRESHOLDS = [-18, -12, -6, -0.833];

/** Sun altitude in degrees at an absolute instant. */
function sunAltitudeDeg(latRad: number, lonDeg: number, t: Date): number {
  const { decl, eotMin } = sol(t);
  const utcMinOfDay = (t.getTime() / 60000) % 1440;
  const noonUTC = 720 - eotMin - lonDeg * 4;
  let H = utcMinOfDay - noonUTC; // minutes from solar noon
  H = ((H % 1440) + 1440) % 1440;
  if (H > 720) H -= 1440;
  const sinH =
    Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos((H / 4) * RAD);
  return Math.asin(Math.max(-1, Math.min(1, sinH))) / RAD;
}

/** Band index for an altitude: 0 night, 1 astro, 2 nautical, 3 civil, 4 day. */
function classifyAltitude(h: number): number {
  if (h < -18) return 0;
  if (h < -12) return 1;
  if (h < -6) return 2;
  if (h < -0.833) return 3;
  return 4;
}

function computeGeneral(
  latDeg: number,
  lonDeg: number,
  tzName: string,
  W: ChartWindow,
): GeneralData {
  const lat = latDeg * RAD;
  const N = W.N;
  const tzOf = (d: Date): number => tzOffsetMinutes(tzName, d);
  const bands: [number, number][][][] = [0, 1, 2, 3, 4].map(() =>
    Array.from({ length: N }, (): [number, number][] => []),
  );

  // True local midnight of the chart day anchored at `anchor` (12:00 UTC):
  // the instant the wall clock strikes 0:00, found by fixed-point iteration
  // on the UTC offset (offsets are piecewise constant, so this converges in
  // one or two steps). Using the offset at local midnight rather than at the
  // anchor keeps DST transition days aligned — on a spring-forward day the
  // anchor already carries the new offset while midnight still had the old.
  const localMidnight = (anchor: Date): number => {
    let ms = anchor.getTime() - (720 + tzOf(anchor)) * 60000;
    for (let it = 0; it < 4; it++) {
      const next = anchor.getTime() - (720 + tzOf(new Date(ms))) * 60000;
      if (next === ms) break;
      ms = next;
    }
    return ms;
  };

  for (let i = 0; i < N; i++) {
    // Frame: true local midnight of day i to true local midnight of day i+1
    // (23 h absolute on a spring-forward day). Band intervals are stored in
    // WALL-clock minutes of day i: an instant ms maps to
    // (ms - start)/60000 + tz(ms) - tz(start), which is 0 at local midnight
    // and 1440 at the next, with the DST jump absorbed by whichever band
    // spans it (the same convention the classic path renders).
    const start = localMidnight(W.extDates[i + 1]);
    const end = localMidnight(W.extDates[i + 2]);
    const tzStart = tzOf(new Date(start));
    const spanMin = (end - start) / 60000;
    const K = Math.round(spanMin / SAMPLE_STEP_MIN);
    let lastWall = 0;
    const toWall = (ms: number): number => {
      // Monotone clamp: a fall-back repeat (not reachable inside the
      // solstice windows, but possible for zones with mid-year transitions)
      // collapses into the spanning band instead of inverting intervals.
      const w = (ms - start) / 60000 + tzOf(new Date(ms)) - tzStart;
      lastWall = Math.max(lastWall, Math.min(1440, w));
      return lastWall;
    };

    const hs: number[] = [];
    for (let k = 0; k <= K; k++) {
      hs.push(sunAltitudeDeg(lat, lonDeg, new Date(start + k * SAMPLE_STEP_MIN * 60000)));
    }
    // Threshold crossings between adjacent samples, linearly interpolated
    // (absolute minutes from `start`).
    const events: number[] = [0, spanMin];
    for (let k = 0; k < K; k++) {
      for (const a of ALT_THRESHOLDS) {
        const d0 = hs[k] - a,
          d1 = hs[k + 1] - a;
        if ((d0 < 0 && d1 >= 0) || (d0 >= 0 && d1 < 0)) {
          const f = Math.abs(d1 - d0) < 1e-12 ? 0.5 : d0 / (d0 - d1);
          events.push((k + f) * SAMPLE_STEP_MIN);
        }
      }
    }
    events.sort((x, y) => x - y);
    // Classify each segment between consecutive events by its midpoint
    // altitude; store the interval in wall-clock minutes.
    for (let e = 0; e < events.length - 1; e++) {
      const t0 = events[e],
        t1 = events[e + 1];
      if (t1 - t0 < 1e-9) continue;
      const mid = (t0 + t1) / 2;
      const h = sunAltitudeDeg(lat, lonDeg, new Date(start + mid * 60000));
      const w0 = toWall(start + t0 * 60000);
      const w1 = toWall(start + t1 * 60000);
      if (w1 - w0 < 1e-9) continue;
      bands[classifyAltitude(h)][i].push([w0, w1]);
    }
  }

  const bandLen = (b: number, i: number): number =>
    bands[b][i].reduce((s, iv) => s + (iv[1] - iv[0]), 0);
  const dayLen = (i: number): number => bandLen(4, i);
  const nightLen = (i: number): number => bandLen(0, i);
  const noonLocal = (i: number): number => {
    const { eotMin } = sol(W.days[i]);
    return 720 - eotMin - lonDeg * 4 + tzOf(W.days[i]);
  };
  const maxIdx = W.days.reduce((best, _d, i) => (dayLen(i) > dayLen(best) ? i : best), 0);
  let lastNight = -1;
  for (let i = 0; i < N; i++) if (nightLen(i) > 1) lastNight = i;
  const dstIndices: number[] = [];
  for (let i = 1; i < N; i++) {
    if (tzOf(W.days[i]) !== tzOf(W.days[i - 1])) dstIndices.push(i);
  }
  const pinch = findPinch(latDeg, nightTables(lonDeg, tzOf, W), W);

  return {
    kind: 'general',
    bands,
    noonLocal,
    nightLen,
    dayLen,
    maxIdx,
    lastNight,
    dstIndices,
    pinch,
  };
}

/** Band computation dispatch: classic model below ~54 deg, sampling above. */
function compute(latDeg: number, lonDeg: number, tzName: string, W: ChartWindow): ChartData {
  if (Math.abs(latDeg) > GENERAL_LAT_THRESHOLD) {
    return computeGeneral(latDeg, lonDeg, tzName, W);
  }
  return computeClassic(latDeg, lonDeg, tzName, W);
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const fmt = (m: number): string => {
  const t = Math.round(m);
  return `${Math.floor(t / 60)} h ${String(t % 60).padStart(2, '0')} min`;
};
const deDate = (d: Date): string => `${d.getUTCDate()}. ${deMon[d.getUTCMonth()]}`;
const deDateShort = (d: Date): string =>
  `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.`;

// ---------------------------------------------------------------------------
// Shared chart labels (used by both rendering paths)
// ---------------------------------------------------------------------------

interface ChartInfo {
  nightLen: (i: number) => number;
  dayLen: (i: number) => number;
  maxIdx: number;
  lastNight: number;
}

interface ChartLabels {
  T: {
    title: string;
    legend: string[];
    winter: string;
    summer: string;
    nightDec: string;
    shortest: string;
    longest: string;
    source: string;
  };
  nightNote1: string;
  nightNote2: string;
  tickIdx: { i: number; l: string }[];
}

function chartLabels(
  lang: string,
  city: string,
  source: string,
  W: ChartWindow,
  info: ChartInfo,
): ChartLabels {
  const de = lang === 'de';
  const N = W.N;
  const nightEnds = info.lastNight < N - 1;
  const d0 = W.days[0],
    dE = W.days[N - 1];
  const m0 = d0.getUTCMonth(),
    day0 = d0.getUTCDate();
  const mE = dE.getUTCMonth(),
    dayE = dE.getUTCDate();
  const lastD = info.lastNight >= 0 ? W.days[info.lastNight] : d0;
  const returnMonth = W.hemisphere === 'north' ? (de ? 'Juli' : 'July') : de ? 'Januar' : 'January';

  const nightNote1 = de
    ? nightEnds
      ? `Letzte finstere Nacht: ${deDate(lastD)}`
      : 'Die finstere Nacht bleibt das ganze Jahr'
    : nightEnds
      ? `Last full night: ${enMonShort[lastD.getUTCMonth()]} ${lastD.getUTCDate()}`
      : 'Full night lasts all year';
  const nightNote2 = de
    ? nightEnds
      ? `danach ist die Nacht bis weit in den ${returnMonth} nie mehr ganz dunkel`
      : `auch am ${dayE}. ${deMon[mE]} sind es noch etwa ${fmt(info.nightLen(N - 1))}`
    : nightEnds
      ? `after this, nights are never fully dark until well into ${returnMonth}`
      : `even on ${enMonShort[mE]} ${dayE}, about ${fmt(info.nightLen(N - 1))} remain`;

  const T = de
    ? {
        title: `Das Licht kommt zurück: ${city}`,
        legend: [
          'Tageslicht',
          'Bürgerliche Dämmerung',
          'Nautische Dämmerung',
          'Astronomische Dämmerung',
          'Finstere Nacht',
        ],
        winter: `Wintersonnenwende: ${day0}. ${deMon[m0]}`,
        summer: `Sommersonnenwende: ${dayE}. ${deMon[mE]}`,
        nightDec: `Finstere Nacht am ${day0}. ${deMon[m0]}: ${fmt(info.nightLen(0))}`,
        shortest: 'Kürzester Tag: ' + fmt(info.dayLen(0)),
        longest: 'Längster Tag: ' + fmt(info.dayLen(info.maxIdx)),
        source: 'Quelle: ' + source,
      }
    : {
        title: `The light returns: ${city}`,
        legend: [
          'Daylight',
          'Civil twilight',
          'Nautical twilight',
          'Astronomical twilight',
          'Full night',
        ],
        winter: `Winter solstice: ${enMonShort[m0]} ${day0}`,
        summer: `Summer solstice: ${enMonShort[mE]} ${dayE}`,
        nightDec: `Full night on ${enMonShort[m0]} ${day0}: ${fmt(info.nightLen(0))}`,
        shortest: 'Shortest day: ' + fmt(info.dayLen(0)),
        longest: 'Longest day: ' + fmt(info.dayLen(info.maxIdx)),
        source: 'Source: ' + source,
      };

  const tickIdx = [{ i: 0, l: de ? deDateShort(d0) : `${enMonShort[m0]} ${day0}` }];
  for (let i = 1; i < N - 1; i++) {
    const d = W.days[i];
    if (d.getUTCDate() === 1) {
      tickIdx.push({ i, l: de ? deDateShort(d) : `${enMonShort[d.getUTCMonth()]} 1` });
    }
  }
  tickIdx.push({ i: N - 1, l: de ? deDateShort(dE) : `${enMonShort[mE]} ${dayE}` });

  return { T, nightNote1, nightNote2, tickIdx };
}

// ---------------------------------------------------------------------------
// SVG rendering (classic path)
// ---------------------------------------------------------------------------

const C_NIGHT = '#0a1122',
  C_ASTRO = '#2c3f7a',
  C_NAUT = '#7d6cc0',
  C_CIVIL = '#ef9a5d',
  C_DAY = '#ffd166';

function buildClassic(
  lang: string,
  city: string,
  D: LocationData,
  source: string,
  dstLabels: string[],
  W: ChartWindow,
): string {
  const N = W.N;
  const nightEnds = D.lastNight < N - 1;
  const { T, nightNote1, nightNote2, tickIdx } = chartLabels(lang, city, source, W, D);

  // Geometry: 920 x 660 canvas, plot rect x 70..860, y 96..596.
  const X0 = 70,
    X1 = 860,
    TOPY = 96,
    H = 500,
    BOTY = TOPY + H;
  const px = (i: number): string => (X0 + (i * (X1 - X0)) / (N - 1)).toFixed(1);
  const py = (t: number): string => (TOPY + (Math.max(0, Math.min(1440, t)) / 1440) * H).toFixed(1);
  const zero: number[] = new Array(N).fill(0),
    full: number[] = new Array(N).fill(1440);

  // Every band polygon carries a 1 px stroke in its own fill color: this seals
  // the wedge tip and all band-to-band seams against anti-aliasing gaps.
  const poly = (pts: string[], fill: string): string =>
    `<polygon points="${pts.join(' ')}" fill="${fill}" stroke="${fill}" stroke-width="1" stroke-linejoin="round"/>`;
  const band = (top: number[], bot: number[], fill: string): string => {
    const pts: string[] = [];
    for (let i = 0; i < N; i++) pts.push(`${px(i)},${py(top[i])}`);
    for (let i = N - 1; i >= 0; i--) pts.push(`${px(i)},${py(bot[i])}`);
    return poly(pts, fill);
  };
  const line = (arr: number[], stroke: string, w: number = 1.2): string =>
    `<polyline points="${arr.map((t, i) => `${px(i)},${py(t)}`).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${w}"/>`;

  // Full-night morning wedge: taper to the exact pinch point where dusk meets
  // dawn, and END the polygon there (no collapse to 0:00, no zero-width tail).
  let nightM: string;
  if (D.pinch && nightEnds) {
    const L = D.lastNight;
    const pts: string[] = [];
    for (let i = 0; i <= L; i++) pts.push(`${px(i)},${py(D.nightTop[i])}`);
    pts.push(`${px(D.pinch.xDay)},${py(D.pinch.yMin)}`);
    for (let i = L; i >= 0; i--) pts.push(`${px(i)},${py(D.dawnNight[i])}`);
    nightM = poly(pts, C_NIGHT);
  } else {
    nightM = band(D.nightTop, D.dawnNight, C_NIGHT);
  }

  // Full-night evening band: ends where astro dusk crosses 24:00 (bottom border).
  let nightE: string;
  if (D.evEnd) {
    const { E, xE } = D.evEnd;
    const pts: string[] = [];
    for (let i = 0; i <= E; i++) pts.push(`${px(i)},${py(D.aDuskDisp[i])}`);
    pts.push(`${px(xE)},${py(1440)}`);
    for (let i = E; i >= 0; i--) pts.push(`${px(i)},${py(1440)}`);
    nightE = poly(pts, C_NIGHT);
  } else {
    nightE = band(D.aDuskDisp, full, C_NIGHT);
  }

  // Stack order matters: broad twilight first, night band on top of the astro
  // band (the wedge is INSIDE the astro fill, so no seam between them).
  const bands =
    band(zero, D.nDawn, C_ASTRO) +
    band(D.nDusk, D.aDuskDisp, C_ASTRO) +
    nightM +
    nightE +
    band(D.nDawn, D.cDawn, C_NAUT) +
    band(D.cDusk, D.nDusk, C_NAUT) +
    band(D.cDawn, D.sr, C_CIVIL) +
    band(D.ss, D.cDusk, C_CIVIL) +
    band(D.sr, D.ss, C_DAY) +
    line(D.sr, 'rgba(255,255,255,0.45)') +
    line(D.ss, 'rgba(255,255,255,0.45)');

  const legendItems: [string, string][] = [
    [C_DAY, T.legend[0]],
    [C_CIVIL, T.legend[1]],
    [C_NAUT, T.legend[2]],
    [C_ASTRO, T.legend[3]],
    [C_NIGHT, T.legend[4]],
  ];
  const lw = legendItems.reduce((s, it) => s + 14 + 7 + it[1].length * 6.2 + 26, 0);
  let lx = (920 - lw) / 2;
  const legend = legendItems
    .map((it) => {
      const s = `<rect x="${lx.toFixed(0)}" y="66" width="14" height="14" rx="3" fill="${it[0]}" stroke="rgba(255,255,255,0.25)"/><text x="${(lx + 21).toFixed(0)}" y="77.5" font-size="11" fill="#c9d4ee">${it[1]}</text>`;
      lx += 14 + 7 + it[1].length * 6.2 + 26;
      return s;
    })
    .join('');

  const xLabels = tickIdx
    .map(
      (t) =>
        `<text x="${px(t.i)}" y="614" text-anchor="middle" font-size="11" fill="#8fa0bd">${t.l}</text>`,
    )
    .join('');

  const yLabels = [0, 4, 8, 12, 16, 20, 24]
    .map(
      (h) =>
        `<text x="62" y="${(TOPY + ((h * 60) / 1440) * H + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#8fa0bd">${h}:00</text>`,
    )
    .join('');

  const chip = (
    cx: number | string,
    cy: number | string,
    text: string,
    align: string = 'center',
  ): string => {
    cx = Number(cx);
    cy = Number(cy);
    const w = text.length * 6.3 + 20;
    const x = align === 'center' ? cx - w / 2 : cx - w;
    return `<rect x="${x.toFixed(1)}" y="${(cy - 15).toFixed(1)}" width="${w.toFixed(1)}" height="28" rx="9" fill="rgba(255,255,255,0.55)" stroke="rgba(107,68,35,0.45)" stroke-width="1"/><text x="${(x + w / 2).toFixed(1)}" y="${(cy + 4.5).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6b4423">${text}</text>`;
  };
  const noon30 = (D.sr[30] + D.ss[30]) / 2;
  const noonMax = (D.sr[D.maxIdx] + D.ss[D.maxIdx]) / 2;
  const nx = px(Math.min(D.lastNight < 0 ? N - 35 : D.lastNight, N - 35));

  const dstLineSvg = D.dstIndices
    .map(
      (i) =>
        `<line x1="${px(i)}" y1="${TOPY}" x2="${px(i)}" y2="${BOTY}" stroke="rgba(255,255,255,0.35)" stroke-width="1" stroke-dasharray="4 5"/>`,
    )
    .join('\n');
  const dstTextSvg = dstLabels
    .map(
      (l, k) =>
        `<text x="${px(D.dstIndices[k])}" y="${py(50)}" text-anchor="middle" font-size="10.5" fill="#e8eefc">${l}</text>`,
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="920" height="660" viewBox="0 0 920 660" font-family="'Segoe UI', 'Helvetica Neue', Arial, sans-serif">
<defs><clipPath id="p1"><rect x="70" y="96" width="790" height="500" rx="10"/></clipPath></defs>
<rect x="0" y="0" width="920" height="660" fill="#0b1220"/>

<text x="465" y="38" text-anchor="middle" font-size="23" font-weight="700" fill="#f2f6ff">${T.title}</text>
${legend}

<g clip-path="url(#p1)">
${bands}
${dstLineSvg}
</g>
<rect x="70" y="96" width="790" height="500" rx="10" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>

<text x="74" y="${py(50)}" font-size="11" font-weight="600" fill="#e8eefc">${T.winter}</text>
${dstTextSvg}
<text x="856" y="${py(50)}" text-anchor="end" font-size="11" font-weight="600" fill="#e8eefc">${T.summer}</text>
<text x="${px(22)}" y="${py(112)}" font-size="11.5" fill="#cfd8ee">${T.nightDec}</text>
<text x="${nx}" y="${py(120)}" text-anchor="middle" font-size="11" font-weight="600" fill="#e8eefc">${nightNote1}</text>
<text x="${nx}" y="${py(158)}" text-anchor="middle" font-size="10" fill="#b9c6e6">${nightNote2}</text>

${chip(px(30), py(noon30), T.shortest)}
${chip(X1 - 8, py(noonMax), T.longest, 'right')}

${yLabels}
${xLabels}

<text x="465" y="644" text-anchor="middle" font-size="10" fill="#7f8ca6">${T.source}</text>
</svg>`;
}

// ---------------------------------------------------------------------------
// SVG rendering (general path)
// ---------------------------------------------------------------------------

function buildGeneral(
  lang: string,
  city: string,
  D: GeneralData,
  source: string,
  dstLabels: string[],
  W: ChartWindow,
): string {
  const N = W.N;
  const nightEnds = D.lastNight < N - 1;
  const { T, nightNote1, nightNote2, tickIdx } = chartLabels(lang, city, source, W, D);

  // Geometry: same canvas as the classic path.
  const X0 = 70,
    X1 = 860,
    TOPY = 96,
    H = 500,
    BOTY = TOPY + H;
  const px = (i: number): string => (X0 + (i * (X1 - X0)) / (N - 1)).toFixed(1);
  const py = (t: number): string => (TOPY + (Math.max(0, Math.min(1440, t)) / 1440) * H).toFixed(1);

  // Band rendering: smooth quads between adjacent columns when every band
  // pairs cleanly across the column pair; staircase rects over half-column
  // spans at topology changes (band onsets/ends, splits). Rect zones use
  // exact column values and meet quad zones seamlessly at column x
  // positions, so no gaps open where a band's piece structure changes.
  const bandColors = [C_NIGHT, C_ASTRO, C_NAUT, C_CIVIL, C_DAY];
  const colW = (X1 - X0) / (N - 1);
  const xAt = (i: number): number => X0 + i * colW;
  const yAt = (t: number): number => TOPY + (Math.max(0, Math.min(1440, t)) / 1440) * H;
  const f1 = (v: number): string => v.toFixed(1);
  const quad = (
    xa: number,
    xb: number,
    ta: number,
    ba: number,
    tb: number,
    bb: number,
    fill: string,
  ): string =>
    `<polygon points="${f1(xa)},${f1(yAt(ta))} ${f1(xb)},${f1(yAt(tb))} ${f1(xb)},${f1(yAt(bb))} ${f1(xa)},${f1(yAt(ba))}" fill="${fill}" stroke="${fill}" stroke-width="1" stroke-linejoin="round"/>`;

  // Pieces per band per day, precomputed once so pairing and chaining can
  // compare by reference.
  const piecesByDay: Piece[][][] = [0, 1, 2, 3, 4].map((b) =>
    D.bands[b].map((ivs, i) => ivs.map((iv) => ({ day: i, top: iv[0], bot: iv[1] }))),
  );

  // Pair pieces across a column pair by interval overlap; null when the
  // pairing is not a clean bijection (topology change).
  const pairPieces = (A: Piece[], B: Piece[]): [Piece, Piece][] | null => {
    if (A.length !== B.length) return null;
    for (const a of A) {
      let overlaps = 0;
      for (const b of B) if (a.top <= b.bot && b.top <= a.bot) overlaps++;
      if (overlaps !== 1) return null;
    }
    const used = new Set<number>();
    const pairs: [Piece, Piece][] = [];
    for (const a of A) {
      for (let k = 0; k < B.length; k++) {
        if (used.has(k)) continue;
        const b = B[k];
        if (a.top <= b.bot && b.top <= a.bot) {
          used.add(k);
          pairs.push([a, b]);
          break;
        }
      }
    }
    return pairs.length === A.length ? pairs : null;
  };

  const cleanPair: boolean[] = [];
  const pairings: ([Piece, Piece][] | null)[][] = [];
  for (let i = 0; i < N - 1; i++) {
    const row: ([Piece, Piece][] | null)[] = [];
    let clean = true;
    for (let b = 0; b < 5; b++) {
      const p = pairPieces(piecesByDay[b][i], piecesByDay[b][i + 1]);
      row.push(p);
      if (p === null) clean = false;
    }
    cleanPair.push(clean);
    pairings.push(row);
  }

  let bands = '';
  for (const b of [1, 0, 2, 3, 4]) {
    // Chain pieces across clean column pairs into long polygons (classic
    // band() style: top edge left-to-right, bottom edge back).
    const chains: Piece[][] = [];
    for (let i = 0; i < N; i++) {
      for (const p of piecesByDay[b][i]) {
        let extended = false;
        if (i > 0 && cleanPair[i - 1]) {
          const row = pairings[i - 1][b];
          if (row) {
            for (const [a, c] of row) {
              if (c !== p) continue;
              for (const chain of chains) {
                if (chain[chain.length - 1] === a) {
                  chain.push(p);
                  extended = true;
                  break;
                }
              }
              break;
            }
          }
        }
        if (!extended) chains.push([p]);
      }
    }
    for (const chain of chains) {
      if (chain.length < 2) continue; // zero-width; transition rects cover it
      const pts: string[] = [];
      for (const p of chain) pts.push(`${f1(xAt(p.day))},${f1(yAt(p.top))}`);
      for (let k = chain.length - 1; k >= 0; k--) {
        pts.push(`${f1(xAt(chain[k].day))},${f1(yAt(chain[k].bot))}`);
      }
      bands += `<polygon points="${pts.join(' ')}" fill="${bandColors[b]}" stroke="${bandColors[b]}" stroke-width="1" stroke-linejoin="round"/>`;
    }
    // Transition pairs: staircase rects over half-column spans, meeting the
    // chain polygons seamlessly at column x positions.
    for (let i = 0; i < N - 1; i++) {
      if (cleanPair[i]) continue;
      const xa = xAt(i),
        xb = xAt(i + 1),
        mid = (xa + xb) / 2;
      for (const p of piecesByDay[b][i])
        bands += quad(xa, mid, p.top, p.bot, p.top, p.bot, bandColors[b]);
      for (const p of piecesByDay[b][i + 1])
        bands += quad(mid, xb, p.top, p.bot, p.top, p.bot, bandColors[b]);
    }
  }

  // Pinch tip: cap the full-night wedge at the exact interpolated point
  // when the tip lies within the last night piece's y-range (at high
  // latitudes solar midnight can sit near the bottom border, where the
  // band simply ends at the border jump instead).
  if (D.pinch && nightEnds) {
    const L = D.lastNight;
    let best: [number, number] | null = null;
    for (const iv of D.bands[0][L]) {
      if (
        !best ||
        Math.abs((iv[0] + iv[1]) / 2 - D.pinch.yMin) <
          Math.abs((best[0] + best[1]) / 2 - D.pinch.yMin)
      )
        best = iv;
    }
    if (
      best &&
      best[1] - best[0] < 180 &&
      D.pinch.yMin >= best[0] - 60 &&
      D.pinch.yMin <= best[1] + 60 &&
      D.pinch.xDay >= L &&
      D.pinch.xDay <= L + 1
    ) {
      bands += `<polygon points="${f1(xAt(L))},${f1(yAt(best[0]))} ${f1(xAt(D.pinch.xDay))},${f1(yAt(D.pinch.yMin))} ${f1(xAt(L))},${f1(yAt(best[1]))}" fill="${C_NIGHT}" stroke="${C_NIGHT}" stroke-width="1" stroke-linejoin="round"/>`;
    }
  }

  // Sunrise/sunset highlight lines along the daylight band edges. The main
  // daylight period is the longest interval of the day (around local noon);
  // near midnight-sun onset a second, short wrap piece can appear.
  const edgeLines = (edge: 0 | 1): string => {
    let out = '';
    let run: string[] = [];
    const flush = (): void => {
      if (run.length > 1) {
        out += `<polyline points="${run.join(' ')}" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="1.2"/>`;
      }
      run = [];
    };
    for (let i = 0; i < N; i++) {
      const ivs = D.bands[4][i];
      if (ivs.length === 0) {
        flush();
        continue;
      }
      let main = ivs[0];
      for (const iv of ivs) if (iv[1] - iv[0] > main[1] - main[0]) main = iv;
      run.push(`${px(i)},${py(edge === 0 ? main[0] : main[1])}`);
    }
    flush();
    return out;
  };
  bands += edgeLines(0) + edgeLines(1);

  const legendItems: [string, string][] = [
    [C_DAY, T.legend[0]],
    [C_CIVIL, T.legend[1]],
    [C_NAUT, T.legend[2]],
    [C_ASTRO, T.legend[3]],
    [C_NIGHT, T.legend[4]],
  ];
  const lw = legendItems.reduce((s, it) => s + 14 + 7 + it[1].length * 6.2 + 26, 0);
  let lx = (920 - lw) / 2;
  const legend = legendItems
    .map((it) => {
      const s = `<rect x="${lx.toFixed(0)}" y="66" width="14" height="14" rx="3" fill="${it[0]}" stroke="rgba(255,255,255,0.25)"/><text x="${(lx + 21).toFixed(0)}" y="77.5" font-size="11" fill="#c9d4ee">${it[1]}</text>`;
      lx += 14 + 7 + it[1].length * 6.2 + 26;
      return s;
    })
    .join('');

  const xLabels = tickIdx
    .map(
      (t) =>
        `<text x="${px(t.i)}" y="614" text-anchor="middle" font-size="11" fill="#8fa0bd">${t.l}</text>`,
    )
    .join('');

  const yLabels = [0, 4, 8, 12, 16, 20, 24]
    .map(
      (h) =>
        `<text x="62" y="${(TOPY + ((h * 60) / 1440) * H + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#8fa0bd">${h}:00</text>`,
    )
    .join('');

  const chip = (
    cx: number | string,
    cy: number | string,
    text: string,
    align: string = 'center',
  ): string => {
    cx = Number(cx);
    cy = Number(cy);
    const w = text.length * 6.3 + 20;
    const x = align === 'center' ? cx - w / 2 : cx - w;
    return `<rect x="${x.toFixed(1)}" y="${(cy - 15).toFixed(1)}" width="${w.toFixed(1)}" height="28" rx="9" fill="rgba(255,255,255,0.55)" stroke="rgba(107,68,35,0.45)" stroke-width="1"/><text x="${(x + w / 2).toFixed(1)}" y="${(cy + 4.5).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#6b4423">${text}</text>`;
  };
  const noon30 = D.noonLocal(30);
  const noonMax = D.noonLocal(D.maxIdx);
  const nx = px(Math.min(D.lastNight < 0 ? N - 35 : D.lastNight, N - 35));

  const dstLineSvg = D.dstIndices
    .map(
      (i) =>
        `<line x1="${px(i)}" y1="${TOPY}" x2="${px(i)}" y2="${BOTY}" stroke="rgba(255,255,255,0.35)" stroke-width="1" stroke-dasharray="4 5"/>`,
    )
    .join('\n');
  const dstTextSvg = dstLabels
    .map(
      (l, k) =>
        `<text x="${px(D.dstIndices[k])}" y="${py(50)}" text-anchor="middle" font-size="10.5" fill="#e8eefc">${l}</text>`,
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="920" height="660" viewBox="0 0 920 660" font-family="'Segoe UI', 'Helvetica Neue', Arial, sans-serif">
<defs><clipPath id="p1"><rect x="70" y="96" width="790" height="500" rx="10"/></clipPath></defs>
<rect x="0" y="0" width="920" height="660" fill="#0b1220"/>

<text x="465" y="38" text-anchor="middle" font-size="23" font-weight="700" fill="#f2f6ff">${T.title}</text>
${legend}

<g clip-path="url(#p1)">
${bands}
${dstLineSvg}
</g>
<rect x="70" y="96" width="790" height="500" rx="10" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>

<text x="74" y="${py(50)}" font-size="11" font-weight="600" fill="#e8eefc">${T.winter}</text>
${dstTextSvg}
<text x="856" y="${py(50)}" text-anchor="end" font-size="11" font-weight="600" fill="#e8eefc">${T.summer}</text>
<text x="${px(22)}" y="${py(112)}" font-size="11.5" fill="#cfd8ee">${T.nightDec}</text>
<text x="${nx}" y="${py(120)}" text-anchor="middle" font-size="11" font-weight="600" fill="#e8eefc">${nightNote1}</text>
<text x="${nx}" y="${py(158)}" text-anchor="middle" font-size="10" fill="#b9c6e6">${nightNote2}</text>

${chip(px(30), py(noon30), T.shortest)}
${chip(X1 - 8, py(noonMax), T.longest, 'right')}

${yLabels}
${xLabels}

<text x="465" y="644" text-anchor="middle" font-size="10" fill="#7f8ca6">${T.source}</text>
</svg>`;
}

/** Rendering dispatch on the data path. */
function build(
  lang: string,
  city: string,
  D: ChartData,
  source: string,
  dstLabels: string[],
  W: ChartWindow,
): string {
  if (D.kind === 'general') return buildGeneral(lang, city, D, source, dstLabels, W);
  return buildClassic(lang, city, D, source, dstLabels, W);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `daylight-charts — SVG charts of daylight, twilight and full night
("the light returns", winter solstice -> summer solstice)

Usage:
  daylight-charts --lat <deg> --lon <deg> --tz <IANA> [options]
                                         generate one chart

Options:
  --lat <deg>       latitude in degrees (negative = southern hemisphere)
  --lon <deg>       longitude in degrees (negative = west)
  --tz <name>       IANA timezone, e.g. Europe/Berlin, America/New_York
  --lang <en|de>    label language (default: en)
  --year <YYYY>     window start year (default: 2026)
  --city <name>     location name for the title (default: coordinates)
  --file <name>     output file name (default: derived from city)
  --out <dir>       output directory (default: ./out)
  -h, --help        show this help

Chart windows run winter solstice -> summer solstice:
  northern hemisphere  Dec 21 <year> -> Jun 21 <year+1>
  southern hemisphere  Jun 21 <year> -> Dec 21 <year>

The five reference charts live in charts.config.json and are generated with
"npm run charts" (tools/generate-charts.mjs).
`;

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { lang: 'en', year: 2026, out: './out', help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '--lat':
        opts.lat = Number(next());
        break;
      case '--lon':
        opts.lon = Number(next());
        break;
      case '--tz':
        opts.tz = next();
        break;
      case '--lang': {
        const v = next();
        if (v !== 'en' && v !== 'de') throw new Error('--lang must be "en" or "de"');
        opts.lang = v;
        break;
      }
      case '--year':
        opts.year = Number(next());
        break;
      case '--out':
        opts.out = next();
        break;
      case '--file':
        opts.file = next();
        break;
      case '--city':
        opts.city = next();
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new Error(`unknown option: ${a}`);
    }
  }
  if (opts.lat !== undefined) {
    if (!Number.isFinite(opts.lat) || Math.abs(opts.lat) > 90) {
      throw new Error('--lat must be a number in [-90, 90]');
    }
    if (opts.lon === undefined || !Number.isFinite(opts.lon) || Math.abs(opts.lon) > 180) {
      throw new Error('--lon is required with --lat and must be a number in [-180, 180]');
    }
    if (!opts.tz) {
      throw new Error('--tz is required with --lat (IANA name, e.g. Europe/Berlin)');
    }
    // Throws RangeError for invalid IANA names.
    new Intl.DateTimeFormat('en-US', { timeZone: opts.tz });
  }
  if (!Number.isInteger(opts.year) || opts.year < 1900 || opts.year > 2100) {
    throw new Error('--year must be an integer in [1900, 2100]');
  }
  if (!opts.help && opts.lat === undefined) {
    throw new Error('--lat is required (with --lon and --tz); run with --help for usage');
  }
  return opts;
}

function coordsLabel(lat: number, lon: number): string {
  return (
    `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ` +
    `${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`
  );
}

function slugify(s: string): string {
  const slug = s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'chart';
}

function makeDstLabels(tzName: string, D: ChartData, W: ChartWindow, lang: string): string[] {
  const off = (min: number): string => {
    const sign = min < 0 ? '-' : '+';
    const a = Math.abs(min);
    const h = Math.floor(a / 60),
      m = a % 60;
    return `UTC${sign}${h}${m ? ':' + String(m).padStart(2, '0') : ''}`;
  };
  return D.dstIndices.map((idx) => {
    const d = W.days[idx];
    const before = tzOffsetMinutes(tzName, W.days[idx - 1]);
    const after = tzOffsetMinutes(tzName, d);
    const m = d.getUTCMonth(),
      day = d.getUTCDate();
    return lang === 'de'
      ? `${day}. ${deMon[m]}: Umstellung ${off(before)} → ${off(after)}`
      : `${enMonShort[m]} ${day}: clocks change ${off(before)} → ${off(after)}`;
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(argv: string[]): void {
  let opts: CliOptions;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${(e as Error).message}`);
    console.error('run with --help for usage');
    process.exitCode = 1;
    return;
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const outDir = resolve(opts.out);
  mkdirSync(outDir, { recursive: true });

  // parseArgs guarantees a location here (it throws otherwise).
  const lat = opts.lat as number,
    lon = opts.lon as number,
    tz = opts.tz as string;
  const hemisphere = lat < 0 ? 'south' : 'north';
  const W = makeWindow(opts.year, hemisphere);
  const D = compute(lat, lon, tz, W);
  const city = opts.city ?? coordsLabel(lat, lon);
  const file = opts.file ?? `${slugify(city)}-daylight.svg`;
  const dstLabels = makeDstLabels(tz, D, W, opts.lang);
  const source = 'daylight-charts · NOAA solar approximation';
  const svg = build(opts.lang, city, D, source, dstLabels, W);
  const path = resolve(outDir, file);
  writeFileSync(path, svg, 'utf8');
  console.log(`wrote ${path} (${svg.length} bytes)`);
}

// ---------------------------------------------------------------------------
// Exports (for tests) + direct-invocation guard
// ---------------------------------------------------------------------------

export {
  sol,
  tzOffsetMinutes,
  makeWindow,
  makeDstLabels,
  nightTables,
  findPinch,
  compute,
  computeClassic,
  computeGeneral,
  sunAltitudeDeg,
  classifyAltitude,
  chartLabels,
  build,
  buildClassic,
  buildGeneral,
  parseArgs,
  main,
  USAGE,
};
export type {
  BandEdge,
  SolarPosition,
  Pinch,
  EveningWrap,
  LocationData,
  GeneralData,
  ChartData,
  ChartWindow,
  CliOptions,
  NightTables,
  ChartInfo,
  ChartLabels,
  Piece,
};

const invokedAsScript = ((): boolean => {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedAsScript) main(process.argv.slice(2));
