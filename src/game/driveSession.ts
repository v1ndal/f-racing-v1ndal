import type { CarSpec, TrackGeometry } from '../core/types';
import { sampleAt } from '../core/track';
import { barrierAt, CAR_HALF_WIDTH_M, signPosts, type SignPost } from '../core/trackside';
import { Vehicle, type DamageEffects, type VehicleContext, type VehicleTelemetry } from '../sim/vehicle';
import { DamageModel, type DamageSnapshot, type DetachableId, type ImpactPoint } from '../sim/damage';

/**
 * One car on one circuit.
 *
 * This is the glue between the physics (which knows nothing about tracks) and
 * the presentation: it advances the simulation on a fixed 1 ms step, projects
 * the car onto the centreline for lap timing and surface detection, and keeps
 * the timing towers that the HUD reads.
 *
 * The physics never sees a variable timestep. Rendering runs at whatever rate
 * the browser gives us; the accumulator below always feeds the car whole
 * millisecond steps, and refuses to fast-forward more than a quarter second so a
 * background tab cannot teleport the car through a wall.
 */

export interface LapTiming {
  /** Current lap number, 1-based. */
  lap: number;
  /** Elapsed time on the current lap, seconds. */
  currentS: number;
  /** Last completed lap, seconds; null until the first crossing. */
  lastS: number | null;
  /** Best lap of the session, seconds. */
  bestS: number | null;
  /** Sector times of the current lap, 1…3; null until passed. */
  sectors: [number | null, number | null, number | null];
  /** Best sector times so far. */
  bestSectors: [number | null, number | null, number | null];
  /** Where the car is on the lap, metres. */
  s: number;
  /** Lateral offset from the centreline, metres (positive = left). */
  lateralM: number;
  offTrack: boolean;
  /** Fraction of the lap completed, 0…1. */
  progress: number;
}

/** Something worth hearing, seeing, or telling the driver about. */
export interface DriveEvent {
  type: 'impact' | 'scuff' | 'detached' | 'write-off' | 'sign';
  /** 0…1 for impacts, 0 for a detach notice. */
  intensity: number;
  part?: DetachableId;
  /** Which sign post was knocked over, if any. */
  sign?: number;
}

export interface DriveFrame {
  telemetry: VehicleTelemetry;
  timing: LapTiming;
  /** Current damage, part by part. */
  damage: DamageSnapshot;
  /** Events produced by this frame (impacts, parts falling off). */
  events: DriveEvent[];
  /** Smoothed force feedback demand from the steering rack, −1…+1. */
  feedback: number;
  /** Track elevation under the car, metres (visual only). */
  elevationM: number;
  /** Heading the car *should* have to follow the track, radians. */
  trackHeading: number;
}

export interface DriveSessionOptions {
  car: CarSpec;
  geometry: TrackGeometry;
  context: Omit<VehicleContext, 'surfaceGrip'> & { surfaceGrip?: number };
  /** Start position along the lap, metres. */
  startS?: number;
  /** Start on the left/right side of the track, metres from centre. */
  startLateralM?: number;
  /** Total laps for the session; 0 = unlimited practice. */
  totalLaps?: number;
}

const FIXED_DT = 0.001;
const MAX_CATCH_UP = 0.25;

/** Translate a damage model into the multipliers the physics understands. */
function damageEffectsOf(damage: DamageModel): DamageEffects {
  return {
    power: damage.powerMultiplier,
    shiftTime: damage.shiftTimeMultiplier,
    grip: [damage.gripMultiplier(0), damage.gripMultiplier(1), damage.gripMultiplier(2), damage.gripMultiplier(3)],
    steerBias: damage.steerBias,
    rideDropM: damage.rideHeightDrop,
    aero: damage.aeroDamage,
  };
}

export class DriveSession {
  readonly vehicle: Vehicle;
  readonly geometry: TrackGeometry;
  readonly car: CarSpec;
  readonly totalLaps: number;
  readonly damage: DamageModel;
  /** Small trackside objects that can be clipped, in a stable order. */
  readonly signs: SignPost[];

  private accumulator = 0;
  private sampleIndex = 0;
  private prevS = 0;
  private lapStartTime = 0;
  private clock = 0;
  private timing: LapTiming;
  private elevation = 0;

  constructor(options: DriveSessionOptions) {
    this.car = options.car;
    this.geometry = options.geometry;
    this.totalLaps = options.totalLaps ?? 0;

    this.damage = new DamageModel(options.car);
    this.signs = signPosts(this.geometry);
    const startS = options.startS ?? 0;
    const startSample = sampleAt(this.geometry, startS);
    const startLateral = options.startLateralM ?? 0;

    this.vehicle = new Vehicle(options.car, {
      ...options.context,
      surfaceGrip: options.context.surfaceGrip ?? 1,
    });
    // Track heading is atan2(dz, dx); the car's yaw uses the same convention.
    const offsetX = Math.cos(startSample.heading + Math.PI / 2) * startLateral;
    const offsetZ = Math.sin(startSample.heading + Math.PI / 2) * startLateral;
    this.vehicle.resetTo(startSample.x + offsetX, startSample.z + offsetZ, startSample.heading);

    this.sampleIndex = this.nearestSampleIndex(startSample.x, startSample.z, 0);
    this.prevS = startS;
    this.timing = {
      lap: 1,
      currentS: 0,
      lastS: null,
      bestS: null,
      sectors: [null, null, null],
      bestSectors: [null, null, null],
      s: startS,
      lateralM: startLateral,
      offTrack: false,
      progress: startS / this.geometry.lengthM,
    };
  }

  /** Total laps completed (0 until the first crossing). */
  get lapsCompleted(): number {
    return this.timing.lap - 1;
  }

  get finished(): boolean {
    return this.totalLaps > 0 && this.lapsCompleted >= this.totalLaps;
  }

  /** Back to the start line with a straight car: a reset is a new car. */
  reset(): void {
    const start = this.geometry.start;
    this.vehicle.resetTo(start.x, start.z, start.heading);
    this.damage.reset();
    this.hitSigns.clear();
    this.posedPrev = false;
    this.writeOffAnnounced = false;
    this.vehicle.setDamageEffects(damageEffectsOf(this.damage));
    this.accumulator = 0;
    this.sampleIndex = 0;
    this.prevS = 0;
    this.lapStartTime = 0;
    this.clock = 0;
    this.timing = {
      lap: 1,
      currentS: 0,
      lastS: this.timing.lastS,
      bestS: this.timing.bestS,
      sectors: [null, null, null],
      bestSectors: this.timing.bestSectors,
      s: 0,
      lateralM: 0,
      offTrack: false,
      progress: 0,
    };
  }

  /**
   * Advance the simulation by a wall-clock delta and return the state to draw.
   * `input` is sampled once per frame — a fraction of a millisecond of input
   * latency at 60 Hz, which is under the threshold where drivers notice.
   */
  update(
    realDt: number,
    input: { steer: number; throttle: number; brake: number; clutch?: number; handbrake?: boolean; shiftUp?: boolean; shiftDown?: boolean },
  ): DriveFrame {
    const dt = Math.min(realDt, MAX_CATCH_UP);
    this.accumulator += dt;
    const events: DriveEvent[] = [];

    // Damage is applied for the whole frame: the physics steps at 1 kHz but the
    // car's condition cannot change inside a frame anyway.
    this.vehicle.setDamageEffects(damageEffectsOf(this.damage));

    let telemetry = this.vehicle.telemetry({
      steer: input.steer,
      throttle: input.throttle,
      brake: input.brake,
    });

    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_CATCH_UP / FIXED_DT) {
      telemetry = this.vehicle.step(FIXED_DT, {
        steer: input.steer,
        throttle: input.throttle,
        brake: input.brake,
        clutch: input.clutch,
        handbrake: input.handbrake,
        shiftUp: input.shiftUp,
        shiftDown: input.shiftDown,
      });
      this.accumulator -= FIXED_DT;
      this.clock += FIXED_DT;
      steps += 1;
    }

    let projection = this.project(telemetry);
    const halfWidth = this.geometry.spec.widthM / 2;
    // Grass, gravel and kerbs all cut grip; the sim asks for a multiplier rather
    // than knowing anything about surfaces. Gravel is worse than grass: it is
    // loose, deep and it takes the car with it.
    const lateral = Math.abs(projection.lateralM);
    const gravelHere =
      lateral > halfWidth + 3.9 &&
      this.gravelAt(projection.s, projection.lateralM > 0 ? 1 : -1);
    const offTrack = lateral > halfWidth;
    const roadSample = sampleAt(this.geometry, projection.s);
    const bankFactor = this.geometry.spec.bankingDeg && Math.abs(roadSample.curvature) > 1e-6
      ? Math.min(1, Math.abs(roadSample.curvature) * 420)
      : 0;
    // The planar tyre model cannot receive a vertical banking force directly.
    // Give the tyres the equivalent extra cornering grip on the banked oval;
    // leave straights and all other circuits unchanged.
    const bankGrip = 1 + 0.25 * bankFactor;
    this.vehicle.setSurfaceGrip(offTrack ? (gravelHere ? 0.42 : 0.55) : bankGrip);

    // Walls. The car is pushed out of the barrier first, then told how hard it
    // hit; without the push the projection would keep landing outside the track
    // and every frame would be another impact.
    projection = this.resolveWalls(projection, telemetry, dt, events);
    this.checkSigns(telemetry, events);
    this.prevX = telemetry.x;
    this.prevZ = telemetry.z;
    this.posedPrev = true;

    this.damage.update(dt, telemetry.speedMs);
    const notice = this.damage.takeDetachedNotice();
    if (notice) events.push({ type: 'detached', intensity: 1, part: notice });
    if (this.damage.isWriteOff && !this.writeOffAnnounced) {
      this.writeOffAnnounced = true;
      events.push({ type: 'write-off', intensity: 1 });
    }

    this.updateTiming(projection, offTrack);

    return {
      telemetry,
      timing: this.timing,
      damage: this.damage.snapshot(),
      events,
      feedback: this.vehicle.steeringTorque(),
      elevationM: this.elevation,
      trackHeading: projection.trackHeading,
    };
  }

  private writeOffAnnounced = false;
  private readonly hitSigns = new Set<number>();
  private prevX = 0;
  private prevZ = 0;
  private posedPrev = false;

  /**
   * Clip a braking board or a marker post. These are the small contacts a driver
   * shrugs off — but the paint comes off, which is the point.
   */
  private checkSigns(telemetry: VehicleTelemetry, events: DriveEvent[]): void {
    const fromX = this.posedPrev ? this.prevX : telemetry.x;
    const fromZ = this.posedPrev ? this.prevZ : telemetry.z;
    const speed = Math.hypot(this.vehicle.vx, this.vehicle.vy);
    for (const post of this.signs) {
      if (this.hitSigns.has(post.index)) continue;
      // Point-to-segment distance: at 250 km/h the car moves further than the
      // width of a marker post between frames, so a point test would miss it.
      const segX = telemetry.x - fromX;
      const segZ = telemetry.z - fromZ;
      const lengthSquared = segX * segX + segZ * segZ;
      const t = lengthSquared > 1e-9 ? Math.max(0, Math.min(1, ((post.x - fromX) * segX + (post.z - fromZ) * segZ) / lengthSquared)) : 0;
      const dx = post.x - (fromX + segX * t);
      const dz = post.z - (fromZ + segZ * t);
      if (dx * dx + dz * dz > post.radiusM * post.radiusM) continue;

      this.hitSigns.add(post.index);
      // A board or a marker is knocked away, so the car gives up only part of
      // what momentum conservation would suggest.
      const energy = 0.5 * post.massKg * speed * speed * 0.35;
      const fx = Math.cos(telemetry.yaw);
      const fz = Math.sin(telemetry.yaw);
      const lx = -Math.sin(telemetry.yaw);
      const lz = Math.cos(telemetry.yaw);
      const toPostX = post.x - telemetry.x;
      const toPostZ = post.z - telemetry.z;
      const along = toPostX * fx + toPostZ * fz;
      const left = toPostX * lx + toPostZ * lz;
      const point: ImpactPoint =
        along > 1 ? (left > 0 ? 'front-left' : 'front-right') : along < -1 ? (left > 0 ? 'rear-left' : 'rear-right') : left > 0 ? 'left' : 'right';
      const result = this.damage.impact({ energyJ: energy, closingSpeedMs: Math.min(speed, 12), point, alongSpeedMs: speed, severity: 0.6 });
      events.push({ type: 'sign', intensity: Math.min(1, 0.25 + energy / 12000), sign: post.index });
      if (!result.scuffOnly) events.push({ type: 'impact', intensity: Math.min(0.5, result.severity) });
    }
  }

  private gravelAt(s: number, side: -1 | 1): boolean {
    const barrier = barrierAt(this.geometry, s, side);
    return barrier?.kind === 'tyre-wall';
  }

  /**
   * Contact with whatever stands beside the track at this point. The offset is
   * the same number the renderer drew the barrier at — they come from
   * `core/trackside.ts`, so the wall you can see is the wall you hit.
   */
  private resolveWalls(
    projection: { s: number; lateralM: number; trackHeading: number },
    telemetry: VehicleTelemetry,
    dt: number,
    events: DriveEvent[],
  ): { s: number; lateralM: number; trackHeading: number } {
    const side: -1 | 1 = projection.lateralM >= 0 ? 1 : -1;
    const barrier = barrierAt(this.geometry, projection.s, side);
    if (!barrier) return projection;

    const limit = barrier.offsetM - CAR_HALF_WIDTH_M;
    const penetration = Math.abs(projection.lateralM) - limit;
    if (penetration <= 0) return projection;

    const sample = sampleAt(this.geometry, projection.s);
    const heading = sample.heading;
    // Inward normal: the car's left is +n, so the wall on the left pushes right.
    const nx = -Math.sin(heading) * -side;
    const nz = Math.cos(heading) * -side;

    // Put the car back inside the wall, then let the physics absorb the hit.
    // Lateral +left is the direction of the track normal, so the clamped point
    // is centre + normal · (side · limit).
    const clampLateral = side * limit;
    this.vehicle.x = sample.x + -Math.sin(heading) * clampLateral;
    this.vehicle.z = sample.z + Math.cos(heading) * clampLateral;

    const hit = this.vehicle.applyWallImpact(nx, nz, barrier.kind === 'armco' ? 0.14 : 0.22, 0.32);

    // Which part of the car took it: a nose-first arrival is a front impact, a
    // sideways scrape is a side impact.
    const forwardX = Math.cos(telemetry.yaw);
    const forwardZ = Math.sin(telemetry.yaw);
    // Outward = from the middle of the track towards the wall.
    const outX = -nx;
    const outZ = -nz;
    const alignment = forwardX * outX + forwardZ * outZ;
    const leftX = -Math.sin(telemetry.yaw);
    const leftZ = Math.cos(telemetry.yaw);
    const wallOnLeft = leftX * outX + leftZ * outZ > 0;
    const point: ImpactPoint =
      alignment > 0.45
        ? wallOnLeft ? 'front-left' : 'front-right'
        : alignment < -0.45
          ? wallOnLeft ? 'rear-left' : 'rear-right'
          : wallOnLeft ? 'left' : 'right';

    if (hit.closingSpeedMs > 0.2) {
      const energy = 0.5 * this.vehicle.massKg * hit.closingSpeedMs * hit.closingSpeedMs;
      const result = this.damage.impact({
        energyJ: energy,
        closingSpeedMs: hit.closingSpeedMs,
        point,
        alongSpeedMs: hit.alongSpeedMs,
        severity: barrier.severity,
      });
      const intensity = Math.min(1, result.severity);
      if (result.scuffOnly) {
        events.push({ type: 'scuff', intensity });
      } else {
        events.push({ type: 'impact', intensity });
      }
      for (const part of result.detached) events.push({ type: 'detached', intensity: 1, part });
    } else if (hit.alongSpeedMs > 1.5) {
      // Grinding along the barrier at walking pace: paint, not metal.
      this.damage.addScuff(Math.min(1, hit.alongSpeedMs / 30) * dt);
      events.push({ type: 'scuff', intensity: Math.min(1, hit.alongSpeedMs / 30) * 0.5 });
    }

    return this.project(this.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }));
  }

  /** Project the car onto the centreline, searching near the last known index. */
  private project(telemetry: VehicleTelemetry): { s: number; lateralM: number; trackHeading: number } {
    this.sampleIndex = this.nearestSampleIndex(telemetry.x, telemetry.z, this.sampleIndex);
    const sample = this.geometry.samples[this.sampleIndex]!;
    const dx = telemetry.x - sample.x;
    const dz = telemetry.z - sample.z;
    const heading = sample.heading;
    // Forward and left unit vectors of the track at this sample.
    const forward = dx * Math.cos(heading) + dz * Math.sin(heading);
    const left = -dx * Math.sin(heading) + dz * Math.cos(heading);
    const s = wrap(sample.s + forward, this.geometry.lengthM);
    const lateralM = left;
    const detailed = sampleAt(this.geometry, s);
    this.elevation = detailed.elevationM;
    return { s, lateralM, trackHeading: sample.heading };
  }

  private nearestSampleIndex(x: number, z: number, hint: number): number {
    const samples = this.geometry.samples;
    const n = samples.length;
    // Local search first: the car cannot have moved more than a few samples
    // since the last frame, and this keeps the per-frame cost constant.
    let best = hint;
    let bestDistance = Infinity;
    for (let offset = -25; offset <= 25; offset++) {
      const index = ((hint + offset) % n + n) % n;
      const sample = samples[index]!;
      const distance = (sample.x - x) ** 2 + (sample.z - z) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    // If the local window lost the car (teleport, reset), fall back to a scan.
    if (bestDistance > 400) {
      for (let index = 0; index < n; index += 2) {
        const sample = samples[index]!;
        const distance = (sample.x - x) ** 2 + (sample.z - z) ** 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      }
    }
    return best;
  }

  private updateTiming(projection: { s: number; lateralM: number }, offTrack: boolean): void {
    const length = this.geometry.lengthM;
    const t = this.timing;

    // Lap crossing: the progress wrapped from the end of the lap to the start.
    if (this.prevS > length * 0.75 && projection.s < length * 0.25) {
      const lapTime = this.clock - this.lapStartTime;
      if (lapTime > 5) {
        t.lastS = lapTime;
        t.bestS = t.bestS === null ? lapTime : Math.min(t.bestS, lapTime);
        t.lap += 1;
      }
      this.lapStartTime = this.clock;
      t.sectors = [null, null, null];
    }
    this.prevS = projection.s;

    const [splitA, splitB] = this.geometry.sectorSplitsM;
    const elapsed = this.clock - this.lapStartTime;
    const sectorTimes: Array<[number, number]> = [
      [0, splitA],
      [splitA, splitB],
      [splitB, length],
    ];
    sectorTimes.forEach(([from, to], index) => {
      if (projection.s >= to && t.sectors[index] === null && index < 2) {
        // Sector time is measured from the lap start; store the split.
        const split = this.clock - this.lapStartTime;
        t.sectors[index] = split - (index === 0 ? 0 : (t.sectors[index - 1] ?? 0));
        const best = t.bestSectors[index];
        t.bestSectors[index] = best === null ? t.sectors[index] : Math.min(best, t.sectors[index]!);
      }
      if (index === 2 && projection.s <= 0.0001 && t.sectors[2] === null) {
        void from;
      }
    });

    t.currentS = elapsed;
    t.s = projection.s;
    t.lateralM = projection.lateralM;
    t.offTrack = offTrack;
    t.progress = projection.s / length;
  }
}

function wrap(value: number, length: number): number {
  return ((value % length) + length) % length;
}
