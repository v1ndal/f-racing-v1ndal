import * as THREE from 'three';
import type { TrackGeometry, TrackSample } from '../core/types';

/* ------------------------------------------------------------ geometry -- */

/**
 * The simulation works in a plane where a positive yaw turns towards +z, which
 * is the car's left. Three.js is right-handed with y up, so a positive yaw
 * there turns towards the *right* of the screen. Mirroring z fixes it once,
 * here and in DriveScene, instead of flipping signs all over the physics.
 */
export const toRenderZ = (z: number): number => -z;

/** Unit normal of the centreline, pointing to the car's left. */
export function sampleNormal(sample: TrackSample): { nx: number; nz: number } {
  return { nx: -Math.sin(sample.heading), nz: Math.cos(sample.heading) };
}

/** Height across a banked circuit surface at signed lateral distance. */
function bankingHeight(sample: TrackSample, lateralM: number, bankingDeg = 0): number {
  if (bankingDeg <= 0 || Math.abs(sample.curvature) < 1e-6) return 0;
  const settled = Math.min(1, Math.abs(sample.curvature) * 420);
  const angle = (bankingDeg * Math.PI / 180) * settled;
  // The outside of a turn is raised; positive curvature turns left.
  return -Math.sign(sample.curvature) * lateralM * Math.tan(angle);
}

export interface RibbonOptions {
  widthM: number;
  /** Vertical offset so the ribbon does not z-fight with the ground. */
  liftM?: number;
  /** Lateral offset of the ribbon centre from the centreline, metres (+left). */
  offsetM?: number;
  /** Only build the ribbon between these lap distances (metres). */
  fromS?: number;
  toS?: number;
}

function sampleRange(samples: TrackSample[], fromS: number | undefined, toS: number | undefined): TrackSample[] {
  if (fromS === undefined && toS === undefined) return samples;
  const from = fromS ?? -Infinity;
  const to = toS ?? Infinity;
  return samples.filter((sample) => sample.s >= from && sample.s <= to);
}

/**
 * Build a track ribbon from the centreline samples. Elevation is carried through
 * so the circuit reads as a real ribbon of asphalt rather than a flat decal, and
 * the UVs run along the lap so a repeating surface texture can be dropped on.
 *
 * The same builder draws the asphalt, the run-off, the white edge lines and the
 * start/finish line: they are all a strip of constant width at some lateral
 * offset, and having one implementation means they can never disagree about
 * where the edge of the road is.
 */
export function buildTrackRibbon(geometry: TrackGeometry, options: RibbonOptions): THREE.BufferGeometry {
  const samples = sampleRange(geometry.samples, options.fromS, options.toS);
  const half = options.widthM / 2;
  const offset = options.offsetM ?? 0;
  const lift = options.liftM ?? 0.02;
  const count = samples.length;
  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < count; i++) {
    const sample = samples[i]!;
    const { nx, nz } = sampleNormal(sample);
    const y = sample.elevationM + lift;
    const centreX = sample.x + nx * offset;
    const centreZ = sample.z + nz * offset;
    const lateralLeft = offset + half;
    const lateralRight = offset - half;
    positions[i * 6 + 0] = centreX + nx * half;
    positions[i * 6 + 1] = y + bankingHeight(sample, lateralLeft, geometry.spec.bankingDeg);
    positions[i * 6 + 2] = toRenderZ(centreZ + nz * half);
    positions[i * 6 + 3] = centreX - nx * half;
    positions[i * 6 + 4] = y + bankingHeight(sample, lateralRight, geometry.spec.bankingDeg);
    positions[i * 6 + 5] = toRenderZ(centreZ - nz * half);
    uvs[i * 4 + 0] = 0;
    uvs[i * 4 + 1] = sample.s / 8;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = sample.s / 8;
  }
  for (let i = 0; i + 1 < count; i++) {
    // a = this sample's left edge, b = its right edge, c/d = the next sample's.
    // The winding must put the face normal *up*: with the opposite order the
    // whole ribbon is a back face, and the road, the run-off and the white
    // lines are all culled away — you drive on grass that is not there.
    const a = i * 2;
    const b = i * 2 + 1;
    const c = (i + 1) * 2;
    const d = (i + 1) * 2 + 1;
    indices.push(a, b, c, b, d, c);
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  buffer.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/* ----------------------------------------------------------------- kerbs -- */

export interface KerbRun {
  fromS: number;
  toS: number;
}

/**
 * Lap-distance ranges where kerbs belong: the entry, apex and exit of every
 * detected corner, extended a little because a kerb starts before the corner
 * proper (where the car is already turning in) and runs past the exit.
 */
export function kerbRuns(geometry: TrackGeometry, leadInM = 14, runOutM = 22): KerbRun[] {
  return geometry.corners.map((corner) => {
    const start = corner.startS - leadInM;
    const rawEnd = corner.endS + runOutM;
    // A corner that straddles the start line needs two runs, but the ribbon
    // builder works on a single range, so clamp rather than wrap.
    if (rawEnd > geometry.lengthM) {
      return start < 0 ? { fromS: 0, toS: geometry.lengthM } : { fromS: start, toS: geometry.lengthM };
    }
    return { fromS: Math.max(0, start), toS: rawEnd };
  });
}

/**
 * Kerbs as one vertex-coloured mesh: red and white blocks two metres long.
 *
 * Alternating *geometry* rather than a texture means the kerb still reads at
 * 200 km/h, where a striped texture turns into a grey smear — and the stripes
 * are what tell the driver how fast the kerb is arriving.
 */
export function buildKerbGeometry(
  geometry: TrackGeometry,
  trackWidthM: number,
  options: { widthM?: number; liftM?: number; blockM?: number } = {},
): THREE.BufferGeometry {
  const kerbWidth = options.widthM ?? 1.15;
  const lift = options.liftM ?? 0.045;
  const block = options.blockM ?? 2.2;
  const runs = kerbRuns(geometry);

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const red = new THREE.Color(0xd8402f);
  const white = new THREE.Color(0xf1f4f7);
  let vertex = 0;

  const emitQuad = (samples: TrackSample[], side: 1 | -1, colour: THREE.Color): void => {
    if (samples.length < 2) return;
    const base = vertex;
    for (const sample of samples) {
      const { nx, nz } = sampleNormal(sample);
      const inner = (trackWidthM / 2 - 0.05) * side;
      const outer = (trackWidthM / 2 + kerbWidth) * side;
      const innerY = sample.elevationM + lift + bankingHeight(sample, inner, geometry.spec.bankingDeg);
      const outerY = sample.elevationM + lift + bankingHeight(sample, outer, geometry.spec.bankingDeg);
      positions.push(
        sample.x + nx * inner, innerY, toRenderZ(sample.z + nz * inner),
        sample.x + nx * outer, outerY, toRenderZ(sample.z + nz * outer),
      );
      colors.push(colour.r, colour.g, colour.b, colour.r, colour.g, colour.b);
    }
    for (let i = 0; i + 1 < samples.length; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      if (side > 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
    vertex += samples.length * 2;
  };

  for (const run of runs) {
    const inRun = geometry.samples.filter((sample) => sample.s >= run.fromS && sample.s <= run.toS);
    if (inRun.length < 2) continue;
    const first = inRun[0]!.s;
    for (let blockIndex = 0; ; blockIndex++) {
      const from = first + blockIndex * block;
      const to = from + block;
      if (from >= run.toS) break;
      const slice = inRun.filter((sample) => sample.s >= from && sample.s <= Math.min(to, run.toS));
      if (slice.length < 2) continue;
      const colour = blockIndex % 2 === 0 ? red : white;
      emitQuad(slice, 1, colour);
      emitQuad(slice, -1, colour);
    }
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  buffer.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/* -------------------------------------------------------------- textures -- */

/**
 * Start/finish line as geometry: real alternating squares laid across the
 * track. A texture would need its own UV projection and would still blur into
 * grey at speed; squares built from the centreline normal always sit square to
 * the road.
 */
export function buildChequerGeometry(
  geometry: TrackGeometry,
  options: { widthM: number; depthM?: number; columns?: number; rows?: number; liftM?: number },
): THREE.BufferGeometry {
  const depth = options.depthM ?? 1.4;
  const columns = options.columns ?? 12;
  const rows = options.rows ?? 3;
  const lift = options.liftM ?? 0.066;
  const width = options.widthM;
  const start = geometry.start;
  const { nx, nz } = sampleNormal(start);
  const fx = Math.cos(start.heading);
  const fz = Math.sin(start.heading);

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const light = new THREE.Color(0xf4f7fa);
  const dark = new THREE.Color(0x14161a);

  const point = (along: number, across: number): [number, number, number] => [
    start.x + fx * along + nx * across,
    start.elevationM + lift + bankingHeight(start, across, geometry.spec.bankingDeg),
    toRenderZ(start.z + fz * along + nz * across),
  ];

  for (let column = 0; column < columns; column++) {
    const acrossFrom = (column / columns) * width - width / 2;
    const acrossTo = ((column + 1) / columns) * width - width / 2;
    for (let row = 0; row < rows; row++) {
      const alongFrom = (row / rows) * depth - depth / 2;
      const alongTo = ((row + 1) / rows) * depth - depth / 2;
      const colour = (column + row) % 2 === 0 ? light : dark;
      const base = positions.length / 3;
      for (const [along, across] of [
        [alongFrom, acrossFrom],
        [alongFrom, acrossTo],
        [alongTo, acrossFrom],
        [alongTo, acrossTo],
      ] as Array<[number, number]>) {
        positions.push(...point(along, across));
        colors.push(colour.r, colour.g, colour.b);
      }
      // Counter-clockwise seen from above, so the strip faces the sky (and the
      // chase camera) instead of being culled as a back face.
      indices.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
    }
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  buffer.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  return buffer;
}

/**
 * Mown grass. Alternating bands are not decoration: they are the only thing at
 * eye level that gives a sense of speed on a straight, and they make the edges
 * of the circuit obvious from the cockpit.
 */
export function makeGrassTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#4e6b3a';
  context.fillRect(0, 0, size, size);
  for (let band = 0; band < 8; band++) {
    context.fillStyle = band % 2 === 0 ? '#54723d' : '#496335';
    context.fillRect(0, band * (size / 8), size, size / 8);
  }
  // A little noise so the bands do not look like a printed pattern.
  context.globalAlpha = 0.12;
  for (let i = 0; i < 2600; i++) {
    context.fillStyle = i % 2 === 0 ? '#7d9a5c' : '#33471f';
    const x = Math.random() * size;
    const y = Math.random() * size;
    context.fillRect(x, y, 2, 2);
  }
  context.globalAlpha = 1;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  // One tile per 22 m of ground: the terrain UVs are in world metres / 22, so
  // the texture must not multiply that again or it aliases into noise.
  texture.repeat.set(1, 1);
  texture.anisotropy = 8;
  return texture;
}

/** A braking distance board: white face, black numerals. */
export function makeBoardTexture(text: string, accent = '#e23b2e'): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const width = 256;
  const height = 160;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#f5f7fa';
  context.fillRect(0, 0, width, height);
  context.fillStyle = accent;
  context.fillRect(0, 0, width, 18);
  context.fillStyle = '#10141a';
  context.font = 'bold 104px system-ui, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, width / 2, height / 2 + 8);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/* -------------------------------------------------------------- terrain -- */

/**
 * Terrain around the circuit.
 *
 * A flat ground plane cannot work here: the track's elevation profile runs
 * from −6 m to +6 m, so a plane at y = 0 buries every downhill section — the
 * road, the kerbs, the car and the camera all disappear under the grass. The
 * fix is not to flatten the circuit but to give the ground the same shape:
 * a heightfield that follows the track near it and settles to the mean height
 * far away.
 *
 * The height at a grid point is an inverse-distance-weighted average of the
 * centreline elevations: smooth everywhere (no ridges where two parts of the
 * lap are close), and exactly the road height right next to the road.
 */
const settleFromM = 190;
const settleOverM = 110;

/** Pre-computed state for the terrain height field; shared by the mesh builder
 *  and by anything that has to sit on the ground (barriers, grandstands, trees).
 *  One definition means scenery can never float above or sink into the grass. */
export interface TerrainField {
  geometry: TrackGeometry;
  control: TrackSample[];
  controlIndex: number[];
  stride: number;
  halfWidth: number;
  edgeElevation: number;
}

export function prepareTerrain(geometry: TrackGeometry): TerrainField {
  const control: TrackSample[] = [];
  const controlIndex: number[] = [];
  const stride = Math.max(1, Math.round(16 / Math.max(1e-6, geometry.samples[1]!.s - geometry.samples[0]!.s)));
  for (let i = 0; i < geometry.samples.length; i += stride) {
    control.push(geometry.samples[i]!);
    controlIndex.push(i);
  }
  let elevationSum = 0;
  for (const sample of control) elevationSum += sample.elevationM;
  return {
    geometry,
    control,
    controlIndex,
    stride,
    halfWidth: geometry.spec.widthM / 2,
    edgeElevation: elevationSum / Math.max(1, control.length) - 0.6,
  };
}

/** Ground height at a world point — the same function the mesh is built from. */
export function terrainHeightAt(field: TerrainField, x: number, z: number): number {
  const { control, controlIndex, stride, halfWidth, edgeElevation, geometry } = field;
  let nearest = Infinity;
  let nearestControl = 0;
  let nearestSample = control[0]!;
  for (let i = 0; i < control.length; i++) {
    const sample = control[i]!;
    const dx = sample.x - x;
    const dz = sample.z - z;
    const distanceSquared = dx * dx + dz * dz;
    if (distanceSquared < nearest) {
      nearest = distanceSquared;
      nearestControl = i;
      nearestSample = sample;
    }
  }
  const coarseDistance = Math.sqrt(nearest);

  // Far from the circuit the ground is just the average height: no need to run
  // the weighting over every sample out there.
  let height = edgeElevation;
  let distance = coarseDistance;
  if (coarseDistance < 600) {
    // Refine to the 2 m samples around the coarse winner. The coarse stride is
    // 16 m, and on a steep climb that is several metres of height: enough for
    // the ground to poke through the road.
    let nearestElevation = control[nearestControl]!.elevationM;
    const from = Math.max(0, controlIndex[nearestControl]! - stride);
    const to = Math.min(geometry.samples.length - 1, controlIndex[nearestControl]! + stride);
    for (let i = from; i <= to; i++) {
      const sample = geometry.samples[i]!;
      const dx = sample.x - x;
      const dz = sample.z - z;
      const distanceSquared = dx * dx + dz * dz;
      if (distanceSquared < nearest) {
        nearest = distanceSquared;
        nearestElevation = sample.elevationM;
        nearestSample = sample;
      }
    }
    distance = Math.sqrt(nearest);

    let weightSum = 0;
    let weighted = 0;
    for (const sample of control) {
      const dx = sample.x - x;
      const dz = sample.z - z;
      const weight = 1 / (dx * dx + dz * dz + 400);
      weightSum += weight;
      weighted += weight * sample.elevationM;
    }
    const smooth = weighted / Math.max(1e-9, weightSum);

    // Right beside the track the ground takes the road's height; further away it
    // relaxes to the smooth field. Next to the road it is also sunk half a metre:
    // a 14 m grid interpolates straight lines between its vertices and would
    // otherwise poke through the asphalt on a crest.
    const near = halfWidth + 10;
    const blend = Math.min(1, Math.max(0, (distance - near) / 150));
    const eased = blend * blend * (3 - 2 * blend);
    const sink = 0.09 + 0.5 * (1 - eased);
    height = nearestElevation * (1 - eased) + smooth * eased - sink;
  }

  if (geometry.spec.bankingDeg && distance < halfWidth + 35) {
    const { nx, nz } = sampleNormal(nearestSample);
    const lateral = (x - nearestSample.x) * nx + (z - nearestSample.z) * nz;
    const bankFade = Math.max(0, 1 - Math.max(0, distance - (halfWidth + 7)) / 28);
    height += bankingHeight(nearestSample, lateral, geometry.spec.bankingDeg) * bankFade;
  }

  // Settle to the flat far field. This is a slope of the same continuous mesh,
  // not a second surface: a separate flat plane at one height is what used to
  // cover half the lap wherever the circuit dipped below it.
  const settle = Math.min(1, Math.max(0, (distance - settleFromM) / settleOverM));
  const settleEased = settle * settle * (3 - 2 * settle);
  return height * (1 - settleEased) + edgeElevation * settleEased;
}

export function buildTerrainGeometry(
  geometry: TrackGeometry,
  options: { spacingM?: number; reachM?: number } = {},
): THREE.BufferGeometry {
  const spacing = options.spacingM ?? 14;
  const reach = options.reachM ?? 2600;

  const field = prepareTerrain(geometry);
  const { edgeElevation, halfWidth } = field;

  const bounds = geometry.bounds;
  const centreX = (bounds.minX + bounds.maxX) / 2;
  const centreZ = (bounds.minZ + bounds.maxZ) / 2;
  const halfX = (bounds.maxX - bounds.minX) / 2 + spacing * 12;
  const halfZ = (bounds.maxZ - bounds.minZ) / 2 + spacing * 12;

  const xs = gridAxis(halfX, spacing, reach);
  const zs = gridAxis(halfZ, spacing, reach);
  const columns = xs.length;
  const rows = zs.length;

  const positions = new Float32Array(columns * rows * 3);
  const uvs = new Float32Array(columns * rows * 2);

  for (let row = 0; row < rows; row++) {
    const z = centreZ + zs[row]!;
    for (let column = 0; column < columns; column++) {
      const x = centreX + xs[column]!;
      const height = terrainHeightAt(field, x, z);
      const index = row * columns + column;
      positions[index * 3 + 0] = x;
      positions[index * 3 + 1] = height;
      positions[index * 3 + 2] = toRenderZ(z);
      uvs[index * 2 + 0] = x / 22;
      uvs[index * 2 + 1] = z / 22;
    }
  }

  const indices: number[] = [];
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const a = row * columns + column;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      // Same winding as the track ribbons: (corner, across, along) faces up in
      // render space. Getting this backwards culls the entire ground.
      indices.push(a, b, c, b, d, c);
    }
  }

  const buffer = new THREE.BufferGeometry();
  buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  buffer.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  buffer.setIndex(indices);
  buffer.computeVertexNormals();
  buffer.userData.edgeElevationM = edgeElevation;
  buffer.userData.halfWidthM = halfWidth;
  return buffer;
}

/**
 * One axis of the terrain grid: dense over the circuit, stretching geometrically
 * outwards. A uniform grid fine enough to hold the road at 6 km width would be
 * millions of vertices; a coarse one would cut corners through the scenery. This
 * is the same trick shadow cascades use — detail where it is seen.
 */
function gridAxis(halfCore: number, spacing: number, reach: number, growth = 1.28): number[] {
  const inner: number[] = [];
  for (let v = -halfCore; v <= halfCore + 1e-6; v += spacing) inner.push(v);
  const outer: number[] = [];
  let step = spacing;
  let v = halfCore;
  while (v < reach) {
    step *= growth;
    v += step;
    outer.push(v);
  }
  return [...outer.map((value) => -value).reverse(), ...inner, ...outer];
}
