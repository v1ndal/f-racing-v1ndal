import type { CarSpec, TrackGeometry } from '../core/types';
import { sampleAt } from '../core/track';
import type { WakeSource } from '../sim/aero';

export interface OpponentState {
  id: number;
  number: number;
  s: number;
  lateralM: number;
  speedMs: number;
  x: number;
  z: number;
  yaw: number;
  elevationM: number;
}

export interface OpponentWake extends WakeSource {
  opponentId: number;
}

/** Deterministic, track-following AI field. Positions are kinematic; the player
 *  car remains the only fully simulated vehicle in this lightweight build. */
export class OpponentField {
  readonly cars: OpponentState[];
  private laneTargets: number[];
  private readonly lapLength: number;

  constructor(
    private readonly geometry: TrackGeometry,
    private readonly car: CarSpec,
    count: number,
    private readonly difficulty: number,
    readonly nascarMode: boolean,
  ) {
    this.lapLength = geometry.lengthM;
    const laneWidth = nascarMode ? 2.7 : 3.6;
    this.cars = Array.from({ length: Math.max(0, Math.min(30, Math.floor(count))) }, (_, index) => {
      const row = Math.floor(index / 2) + 1;
      const aheadBehind = (index % 2 === 0 ? 1 : -1) * row * (nascarMode ? 8 : 15);
      const lateralM = index % 2 === 0 ? laneWidth : -laneWidth;
      return {
        id: index,
        number: 2 + index,
        s: ((aheadBehind % this.lapLength) + this.lapLength) % this.lapLength,
        lateralM,
        speedMs: 0,
        x: 0,
        z: 0,
        yaw: 0,
        elevationM: 0,
      };
    });
    this.laneTargets = this.cars.map((state) => state.lateralM);
    this.updatePositions();
  }

  reset(): void {
    for (let index = 0; index < this.cars.length; index += 1) {
      const state = this.cars[index]!;
      const row = Math.floor(index / 2) + 1;
      const offset = (index % 2 === 0 ? 1 : -1) * row * (this.nascarMode ? 8 : 15);
      state.s = ((offset % this.lapLength) + this.lapLength) % this.lapLength;
      state.speedMs = 0;
      state.lateralM = index % 2 === 0 ? (this.nascarMode ? 2.7 : 3.6) : (this.nascarMode ? -2.7 : -3.6);
      this.laneTargets[index] = state.lateralM;
    }
    this.updatePositions();
  }

  update(dt: number, caution = false): readonly OpponentState[] {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const difficultyFactor = 0.84 + Math.max(0, Math.min(100, this.difficulty)) * 0.0018;

    for (let i = 0; i < this.cars.length; i += 1) {
      const state = this.cars[i]!;
      const sample = sampleAt(this.geometry, state.s);
      const curvature = Math.abs(sample.curvature);
      const mu = this.car.tyre.peakMu;
      const bankAngle = this.geometry.spec.bankingDeg && curvature > 0.0003
        ? Math.min(this.geometry.spec.bankingDeg, this.geometry.spec.bankingDeg * curvature * 420) * Math.PI / 180
        : 0;
      const availableLateralG = Math.max(0.8, mu * Math.cos(bankAngle) + Math.sin(bankAngle));
      const curveSpeed = curvature > 0.00015
        ? Math.sqrt((availableLateralG * 9.81) / curvature)
        : Infinity;
      let targetSpeed = Math.min(this.car.topSpeedKph / 3.6 * 0.97, curveSpeed) * difficultyFactor;

      if (this.nascarMode) {
        // Pack cars lift together under caution, and the line accelerates
        // smoothly back to race pace when the green returns.
        if (caution) targetSpeed = Math.min(targetSpeed, 24.5);
        else {
          const ahead = this.nearestAhead(state.s, state.id, 90);
          if (ahead && ahead.gapM < 55) targetSpeed = Math.min(this.car.topSpeedKph / 3.6 * 0.99, targetSpeed + 1.1);
        }
      }

      const rate = targetSpeed < state.speedMs ? 8.5 : (this.nascarMode ? 3.8 : 3.2);
      state.speedMs += Math.max(-rate * safeDt, Math.min(rate * safeDt, targetSpeed - state.speedMs));
      state.s = (state.s + state.speedMs * safeDt) % this.lapLength;

      const targetLane = this.laneTargets[i]!;
      state.lateralM += (targetLane - state.lateralM) * Math.min(1, safeDt * 2.2);

      // On the oval, move outward to set up a pass when a slower car occupies
      // the same groove. The transition is intentionally gradual rather than
      // an instant lane teleport.
      if (this.nascarMode) {
        const blocker = this.nearestAhead(state.s, state.id, 22);
        if (blocker && blocker.gapM < 17 && Math.abs(blocker.lateralM - state.lateralM) < 1.5) {
          const limit = Math.max(4.1, this.geometry.spec.widthM * 0.34);
          this.laneTargets[i] = state.lateralM >= 0 ? -limit : limit;
        } else if (!blocker || blocker.gapM > 34) {
          const homeLane = state.id % 2 === 0 ? 2.7 : -2.7;
          this.laneTargets[i] = homeLane;
        }
      }
    }

    this.updatePositions();
    return this.cars;
  }

  /** Closest car ahead in the player's wake, for the existing aero model. */
  wakeFor(playerS: number, playerLateralM = 0, maxGapM = 220): OpponentWake | null {
    let best: OpponentWake | null = null;
    for (const car of this.cars) {
      const distance = ((car.s - playerS) % this.lapLength + this.lapLength) % this.lapLength;
      if (distance < 3 || distance > maxGapM) continue;
      const gapM = Math.max(0, distance - (this.car.wheelbaseMm / 1000));
      if (!best || gapM < best.gapM) {
        best = {
          opponentId: car.id,
          gapM,
          offsetM: car.lateralM - playerLateralM,
          areaM2: this.car.aero.frontalAreaM2,
        };
      }
    }
    return best;
  }

  private nearestAhead(s: number, excludeId: number, maxDistance: number): { gapM: number; lateralM: number } | null {
    let result: { gapM: number; lateralM: number } | null = null;
    for (const car of this.cars) {
      if (car.id === excludeId) continue;
      const distance = ((car.s - s) % this.lapLength + this.lapLength) % this.lapLength;
      if (distance < 2 || distance > maxDistance) continue;
      if (!result || distance < result.gapM) result = { gapM: distance, lateralM: car.lateralM };
    }
    return result;
  }

  private updatePositions(): void {
    for (const car of this.cars) {
      const sample = sampleAt(this.geometry, car.s);
      const nx = -Math.sin(sample.heading);
      const nz = Math.cos(sample.heading);
      car.x = sample.x + nx * car.lateralM;
      car.z = sample.z + nz * car.lateralM;
      car.yaw = sample.heading;
      const bankFactor = this.geometry.spec.bankingDeg && Math.abs(sample.curvature) > 1e-6
        ? Math.min(1, Math.abs(sample.curvature) * 420)
        : 0;
      const bankAngle = (this.geometry.spec.bankingDeg ?? 0) * Math.PI / 180 * bankFactor;
      car.elevationM = sample.elevationM - Math.sign(sample.curvature) * car.lateralM * Math.tan(bankAngle);
    }
  }
}
