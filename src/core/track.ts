import type { Corner, TrackGeometry, TrackSample, TrackSpec } from './types';

/**
 * Track geometry builder.
 *
 * Control points come from the layout generator (scripts/gen-tracks.mjs) as a
 * closed polyline roughly every 4 m. From that we build a dense, arc-length
 * parameterised centreline — the single source of truth for positions, tangents,
 * curvature, sectors, elevation and the start line. Everything else in the game
 * (camera, AI racing line, flag zones, penalty triggers) reads from here.
 *
 * Conventions
 *   • metres, world XZ plane, +Y is up
 *   • s = 0 at the start line and increases in the racing direction
 *   • heading = atan2(dz, dx), so a car faces (cos h, sin h)
 *   • curvature > 0 means the centre of the corner is to the left of travel
 */

const TARGET_SPACING_M = 2;

/** Centripetal Catmull–Rom segment between p1 and p2 (alpha = 0.5). */
function catmullRom(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  steps: number,
): Array<[number, number]> {
  const alpha = 0.5;
  const tj = (ti: number, a: [number, number], b: [number, number]) =>
    ti + Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), alpha);
  const t0 = 0;
  const t1 = tj(t0, p0, p1) || 1e-6;
  const t2 = tj(t1, p1, p2) || t1 + 1e-6;
  const t3 = tj(t2, p2, p3) || t2 + 1e-6;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < steps; i++) {
    const t = t1 + ((t2 - t1) * i) / steps;
    const mix = (a: [number, number], b: [number, number], ta: number, tb: number) => {
      const w = (t - ta) / (tb - ta);
      return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w] as [number, number];
    };
    const a1 = mix(p0, p1, t0, t1);
    const a2 = mix(p1, p2, t1, t2);
    const a3 = mix(p2, p3, t2, t3);
    const b1 = mix(a1, a2, t0, t2);
    const b2 = mix(a2, a3, t1, t3);
    out.push(mix(b1, b2, t1, t2));
  }
  return out;
}

/** Closed, densely sampled polyline through the control points. */
function densify(controlPoints: Array<[number, number]>): Array<[number, number]> {
  const n = controlPoints.length;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const p0 = controlPoints[(i - 1 + n) % n]!;
    const p1 = controlPoints[i]!;
    const p2 = controlPoints[(i + 1) % n]!;
    const p3 = controlPoints[(i + 2) % n]!;
    const length = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(2, Math.round(length / 0.5));
    out.push(...catmullRom(p0, p1, p2, p3, steps));
  }
  return out;
}

/** Deterministic pseudo-random from a string, so elevation never changes. */
function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Procedural elevation: a few sine harmonics of the lap distance, with random
 * phase per track. Real circuits are close to periodic (they must return to
 * their starting height) and gentle — never a mountain pass.
 */
function elevationAt(s: number, length: number, amplitude: number, seed: number): number {
  const rnd = (k: number) => ((Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
  const phase = (k: number) => rnd(k) * Math.PI * 2;
  const w = (2 * Math.PI) / length;
  const h =
    0.62 * Math.sin(2 * w * s + phase(1)) +
    0.26 * Math.sin(3 * w * s + phase(2)) +
    0.12 * Math.sin(5 * w * s + phase(3));
  // Normalise so the total peak-to-trough equals the requested amplitude.
  return (h * amplitude) / 2;
}

function resampleClosed(poly: Array<[number, number]>, spacing: number) {
  const n = poly.length;
  const cumulative: number[] = [0];
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    cumulative.push(cumulative[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cumulative[n]!;
  const count = Math.max(32, Math.round(total / spacing));
  const step = total / count;
  const pts: Array<[number, number]> = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = k * step;
    while (seg < n - 1 && cumulative[seg + 1]! < target) seg++;
    const a = poly[seg]!;
    const b = poly[(seg + 1) % n]!;
    const segLen = cumulative[seg + 1]! - cumulative[seg]!;
    const t = segLen <= 0 ? 0 : (target - cumulative[seg]!) / segLen;
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return { pts, total, step };
}

function smoothWrap(values: number[], window: number): number[] {
  const n = values.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -window; k <= window; k++) sum += values[(i + k + n) % n]!;
    out[i] = sum / (window * 2 + 1);
  }
  return out;
}

function wrapIndex(i: number, n: number): number {
  return ((i % n) + n) % n;
}

/** Rotate the sample array so index 0 sits at the chosen start distance. */
function rotateSamples(samples: TrackSample[], startIndex: number, total: number, step: number): TrackSample[] {
  const n = samples.length;
  const out: TrackSample[] = [];
  for (let i = 0; i < n; i++) {
    const src = samples[(startIndex + i) % n]!;
    const s = i * step;
    out.push({ ...src, s });
  }
  void total;
  return out;
}

/** Find the start line: the first third of the longest straight. */
function findStartIndex(samples: TrackSample[], step: number): number {
  const n = samples.length;
  const straight = samples.map((s) => Math.abs(s.curvature) < 1 / 1200);
  let bestStart = 0;
  let bestRun = -1;
  for (let i = 0; i < n; i++) {
    if (!straight[i]) continue;
    if (straight[wrapIndex(i - 1, n)]) continue; // only run starts
    let run = 0;
    let j = i;
    while (straight[wrapIndex(j, n)] && run < n) {
      run++;
      j++;
    }
    if (run > bestRun) {
      bestRun = run;
      bestStart = i;
    }
  }
  if (bestRun < 0) return 0;
  // Put the line a little way into the straight so the grid has room.
  return wrapIndex(bestStart + Math.round((50 / step) | 0), n);
}

/**
 * Detect corners as runs of curvature above a threshold. The threshold is a
 * 450 m radius, which reliably separates "the driver has to turn" from the
 * gentle geometry of a long straight; runs shorter than 18 m are treated as
 * sampling artefacts rather than corners.
 */
function detectCorners(samples: TrackSample[], step: number, bankedOval = false): Corner[] {
  const n = samples.length;
  // Banked oval turn-in / transition geometry has several very short low-curvature
  // patches inside a single named turn. Join those into the four sporting turns.
  const threshold = 1 / (bankedOval ? 500 : 450);
  const isCorner = samples.map((s) => Math.abs(s.curvature) > threshold);
  const maxGap = Math.round((bankedOval ? 55 : 6) / step);
  const minRunSamples = Math.round(18 / step);

  // Collect corner runs, merging through short gaps (kerb-to-kerb kinks).
  const runs: Array<{ from: number; to: number }> = [];
  let i = 0;
  const begin = samples.findIndex((s) => Math.abs(s.curvature) <= threshold);
  const scanStart = begin < 0 ? 0 : begin;
  while (i < n) {
    const idx = wrapIndex(scanStart + i, n);
    if (!isCorner[idx]) {
      i++;
      continue;
    }
    let j = i;
    let length = 0;
    let gap = 0;
    let last = i;
    while (j < n && gap <= maxGap) {
      const k = wrapIndex(scanStart + j, n);
      if (isCorner[k]) {
        length++;
        gap = 0;
        last = j;
      } else {
        gap++;
      }
      j++;
    }
    if (length >= minRunSamples) {
      runs.push({ from: wrapIndex(scanStart + i, n), to: wrapIndex(scanStart + last, n) });
    }
    i = Math.max(j, i + 1);
  }

  return runs.map((run, index) => {
    let apex = run.from;
    let radius = Infinity;
    let headingChange = 0;
    let k = run.from;
    let guard = 0;
    while (guard++ <= n) {
      const sample = samples[k]!;
      const next = samples[wrapIndex(k + 1, n)]!;
      let d = next.heading - sample.heading;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      headingChange += d;

      const magnitude = Math.abs(sample.curvature);
      if (magnitude > 1e-6 && 1 / magnitude < radius) {
        radius = 1 / magnitude;
        apex = k;
      }
      if (k === run.to) break;
      k = wrapIndex(k + 1, n);
    }
    const sign = Math.sign(headingChange) || 1;
    return {
      index: index + 1,
      apexS: samples[apex]!.s,
      startS: samples[run.from]!.s,
      endS: samples[run.to]!.s,
      direction: sign > 0 ? 'left' : 'right',
      radiusM: Number.isFinite(radius) ? radius : 1000,
      angleDeg: Math.abs((headingChange * 180) / Math.PI),
      label: `T${index + 1}`,
    };
  });
}

/**
 * Longest straight, measured between detected corners: the gap from the exit of
 * one corner to the entry of the next. This is exact and threshold-free, unlike
 * integrating "near-zero curvature" through a smoothed profile.
 */
function longestStraightLen(corners: Corner[], lengthM: number): number {
  if (corners.length === 0) return lengthM;
  const sorted = [...corners].sort((a, b) => a.startS - b.startS);
  let best = 0;
  for (let i = 0; i < sorted.length; i++) {
    const current = sorted[i]!;
    const next = sorted[(i + 1) % sorted.length]!;
    let gap = next.startS - current.endS;
    if (gap <= 0) gap += lengthM;
    best = Math.max(best, gap - 20); // corners blend ~10 m in and out
  }
  return Math.max(best, 0);
}

/** Project a world position into the 0..100 map box used by the SVG maps. */
function projectMap(
  samples: TrackSample[],
  x: number,
  z: number,
): { x: number; y: number } {
  const xs = samples.map((s) => s.x);
  const zs = samples.map((s) => s.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const span = Math.max(maxX - minX, maxZ - minZ) || 1;
  const scale = 100 / span;
  const ox = (100 - (maxX - minX) * scale) / 2;
  const oy = (100 - (maxZ - minZ) * scale) / 2;
  return { x: ox + (x - minX) * scale, y: oy + (z - minZ) * scale };
}

/** SVG path in a 0..100 box (y flipped so the map reads like a real one). */
function toSvgPath(samples: TrackSample[], flipX = false): string {
  const xs = samples.map((s) => (flipX ? -s.x : s.x));
  const zs = samples.map((s) => s.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const span = Math.max(maxX - minX, maxZ - minZ) || 1;
  const scale = 100 / span;
  const ox = (100 - (maxX - minX) * scale) / 2;
  const oy = (100 - (maxZ - minZ) * scale) / 2;
  const parts: string[] = [];
  // Sample every ~12 m for a compact path.
  const stride = Math.max(1, Math.round(12 / (samples[1]!.s - samples[0]!.s)));
  for (let i = 0; i < samples.length; i += stride) {
    const s = samples[i]!;
    const x = ox + ((flipX ? -s.x : s.x) - minX) * scale;
    const y = oy + (s.z - minZ) * scale;
    parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return `${parts.join(' ')} Z`;
}

const geometryCache = new Map<string, TrackGeometry>();

export function buildTrackGeometry(spec: TrackSpec): TrackGeometry {
  const cached = geometryCache.get(spec.id);
  if (cached) return cached;

  const control = spec.controlPoints.map((p) => [p.x, p.z] as [number, number]);
  const dense = densify(control);
  const { pts, total, step } = resampleClosed(dense, TARGET_SPACING_M);
  const n = pts.length;

  // Heading from central differences, then curvature from heading change.
  const heading = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const a = pts[wrapIndex(i - 1, n)]!;
    const b = pts[wrapIndex(i + 1, n)]!;
    heading[i] = Math.atan2(b[1] - a[1], b[0] - a[0]);
  }
  // Unwrap so differences are meaningful.
  for (let i = 1; i < n; i++) {
    let d = heading[i]! - heading[i - 1]!;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    heading[i] = heading[i - 1]! + d;
  }
  /**
   * Curvature from a three-point circle over a ±8 m baseline. A 2 m baseline
   * is dominated by sampling noise, which makes straights look like corners —
   * the single most damaging bug a track model can have.
   */
  const baseline = Math.max(2, Math.round(8 / step));
  const rawCurvature = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const p0 = pts[wrapIndex(i - baseline, n)]!;
    const p1 = pts[i]!;
    const p2 = pts[wrapIndex(i + baseline, n)]!;
    const a: [number, number] = [p1[0] - p0[0], p1[1] - p0[1]];
    const b: [number, number] = [p2[0] - p1[0], p2[1] - p1[1]];
    const la = Math.hypot(a[0], a[1]);
    const lb = Math.hypot(b[0], b[1]);
    if (la < 1e-6 || lb < 1e-6) continue;
    const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    rawCurvature[i] = turn / ((la + lb) / 2);
  }
  const curvature = smoothWrap(rawCurvature, Math.max(1, Math.round(4 / step)));

  const seed = hashString(spec.id);
  const samples: TrackSample[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const s = i * step;
    samples.push({
      x: p[0],
      z: p[1],
      s,
      heading: heading[i]!,
      curvature: curvature[i]!,
      elevationM: elevationAt(s, total, spec.elevationM, seed),
    });
  }

  const startIndex = findStartIndex(samples, step);
  const rotated = rotateSamples(samples, startIndex, total, step);

  const corners = detectCorners(rotated, step, Boolean(spec.bankingDeg)).map((corner, index) => {
    const name = spec.cornerNames?.[index];
    return name ? { ...corner, label: name } : corner;
  });
  const longestStraightM = longestStraightLen(corners, total);

  // Sector splits: use the spec's fractions, nudged onto the nearest straight
  // so a lap is never split in the middle of a corner (that is where the
  // timing loops go on real tracks).
  const splitsM: number[] = [];
  for (const frac of spec.sectorSplits) {
    let targetS = frac * total;
    if (frac >= 1) {
      splitsM.push(total);
      continue;
    }
    const idx = Math.round(targetS / step);
    let best = idx;
    let bestScore = -Infinity;
    for (let k = -120; k <= 120; k++) {
      const s = rotated[wrapIndex(idx + k, n)]!;
      const score = -Math.abs(s.curvature) * 1000 - Math.abs(k) * 0.02;
      if (score > bestScore) {
        bestScore = score;
        best = wrapIndex(idx + k, n);
      }
    }
    targetS = rotated[best]!.s;
    splitsM.push(targetS);
  }
  splitsM.sort((a, b) => a - b);

  const bounds = rotated.reduce(
    (acc, s) => ({
      minX: Math.min(acc.minX, s.x),
      maxX: Math.max(acc.maxX, s.x),
      minZ: Math.min(acc.minZ, s.z),
      maxZ: Math.max(acc.maxZ, s.z),
    }),
    { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity },
  );

  const geometry: TrackGeometry = {
    spec,
    lengthM: total,
    samples: rotated,
    bounds,
    corners,
    longestStraightM,
    sectorSplitsM: [splitsM[0]!, splitsM[1]!, total],
    svgPath: toSvgPath(rotated),
    mapStart: projectMap(rotated, rotated[0]!.x, rotated[0]!.z),
    mapSectors: splitsM.slice(0, 2).map((split, index) => {
      const idx = Math.min(rotated.length - 1, Math.round(split / step));
      const sample = rotated[idx]!;
      const point = projectMap(rotated, sample.x, sample.z);
      return { ...point, label: `S${index + 2}` };
    }),
    start: rotated[0]!,
  };
  geometryCache.set(spec.id, geometry);
  return geometry;
}

/** Nearest sample index for a lap distance, wrapping around. */
export function indexAt(geometry: TrackGeometry, s: number): number {
  const n = geometry.samples.length;
  const step = geometry.samples[1]!.s - geometry.samples[0]!.s;
  const wrapped = ((s % geometry.lengthM) + geometry.lengthM) % geometry.lengthM;
  return wrapIndex(Math.round(wrapped / step), n);
}

/** Interpolated sample at a lap distance (position, heading, curvature, height). */
export function sampleAt(geometry: TrackGeometry, s: number): TrackSample {
  const n = geometry.samples.length;
  const step = geometry.samples[1]!.s - geometry.samples[0]!.s;
  const wrapped = ((s % geometry.lengthM) + geometry.lengthM) % geometry.lengthM;
  const raw = wrapped / step;
  const i0 = Math.floor(raw);
  const t = raw - i0;
  const a = geometry.samples[wrapIndex(i0, n)]!;
  const b = geometry.samples[wrapIndex(i0 + 1, n)]!;
  let dh = b.heading - a.heading;
  while (dh > Math.PI) dh -= Math.PI * 2;
  while (dh < -Math.PI) dh += Math.PI * 2;
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    s: wrapped,
    heading: a.heading + dh * t,
    curvature: a.curvature + (b.curvature - a.curvature) * t,
    elevationM: a.elevationM + (b.elevationM - a.elevationM) * t,
  };
}

/** Sector (1-based) containing a lap distance. */
export function sectorAt(geometry: TrackGeometry, s: number): 1 | 2 | 3 {
  const wrapped = ((s % geometry.lengthM) + geometry.lengthM) % geometry.lengthM;
  const [a, b] = geometry.sectorSplitsM;
  if (wrapped < a) return 1;
  if (wrapped < b) return 2;
  return 3;
}

/** The next corner ahead of a lap distance, useful for the HUD and the AI. */
export function nextCorner(geometry: TrackGeometry, s: number): Corner | null {
  if (geometry.corners.length === 0) return null;
  const wrapped = ((s % geometry.lengthM) + geometry.lengthM) % geometry.lengthM;
  let best: Corner | null = null;
  let bestGap = Infinity;
  for (const c of geometry.corners) {
    const gap = ((c.startS - wrapped) % geometry.lengthM + geometry.lengthM) % geometry.lengthM;
    if (gap < bestGap) {
      bestGap = gap;
      best = c;
    }
  }
  return best;
}
