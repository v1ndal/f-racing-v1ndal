import type {
  AppState,
  CarSpec,
  Ruleset,
  SessionLaunchRequest,
  SessionPlan,
  TrackGeometry,
  WeatherPreset,
} from './types';
import { getCar } from '../data/cars';
import { getTrackGeometry } from '../data/tracks';
import { getWeather, isWet } from '../data/weather';
import { simulateLap } from './lapEstimate';

/**
 * Session assembly. The menu never talks to the simulation directly: it builds
 * a SessionLaunchRequest, an immutable description of a race weekend. That is
 * also exactly the payload that will travel to a server once multiplayer lands,
 * which is why everything here is plain data plus a seed.
 */

export interface ValidationIssue {
  severity: 'info' | 'warning' | 'error';
  /** i18n key; parameters are interpolated by the UI. */
  key: string;
  params?: Record<string, string | number>;
}

/** Deterministic 32-bit seed from a string. */
export function seedFromString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Fuel burnt over one lap, litres. Derived from the mechanical work the lap
 * simulation says the engine actually delivers, divided by the useful energy
 * of petrol: 33 MJ per litre × thermal efficiency (turbo engines recover a
 * little more).
 */
export function fuelPerLapL(car: CarSpec, track: TrackGeometry, gripMultiplier = 1): number {
  const { energyJ } = simulateLap(car, track, gripMultiplier);
  const efficiency = car.engine.aspiration === 'na' ? 0.3 : car.engine.aspiration === 'supercharged' ? 0.32 : 0.34;
  const litres = energyJ / (efficiency * 33e6);
  return Number(litres.toFixed(2));
}

/** Race-pace lap time from the quasi-steady-state lap simulation, seconds. */
export function estimateLapTime(car: CarSpec, track: TrackGeometry, gripMultiplier = 1): number {
  return Number(simulateLap(car, track, gripMultiplier).lapTimeS.toFixed(3));
}

export function buildSessionsForMode(state: AppState, mode: 'quick-race' | 'weekend'): SessionPlan[] {
  if (mode === 'weekend') {
    const sessions = state.weekend.sessions;
    const hasRace = sessions.some((s) => s.kind === 'race');
    if (hasRace) return sessions;
    return [
      ...sessions,
      { id: 'race', kind: 'race', ordinal: 1, durationMin: 0, laps: state.quickRace.laps, limit: 'laps', feeds: 'none' },
    ];
  }
  return [
    {
      id: 'quick-race',
      kind: 'race',
      ordinal: 1,
      durationMin: 0,
      laps: state.quickRace.laps,
      limit: 'laps',
      feeds: 'none',
    },
  ];
}

export function buildSessionRequest(
  state: AppState,
  mode: 'quick-race' | 'weekend' = 'quick-race',
): SessionLaunchRequest {
  const car = getCar(state.selection.carId);
  const track = getTrackGeometry(state.selection.trackId);
  const weather: WeatherPreset =
    mode === 'weekend' ? getWeather(state.weekend.weatherId) : getWeather(state.quickRace.weatherId);
  const timeOfDay = mode === 'weekend' ? state.weekend.timeOfDay : state.quickRace.timeOfDay;
  const sessions = buildSessionsForMode(state, mode);
  const nascarMode = mode === 'quick-race' && Boolean(state.quickRace.nascarMode);
  const seedInput = `${mode}|${car.id}|${track.spec.id}|${weather.id}|${timeOfDay}|${
    mode === 'weekend' ? state.weekend.seed : state.quickRace.difficulty
  }|${nascarMode ? 'nascar' : 'open'}|${state.quickRace.opponents}|${sessions.map((s) => `${s.id}:${s.laps}:${s.durationMin}`).join(',')}`;

  return {
    id: `session-${Date.now().toString(36)}`,
    createdAt: Date.now(),
    mode,
    nascarMode,
    car,
    track: track.spec,
    ruleset: structuredClone(state.ruleset),
    weather,
    timeOfDay,
    sessions,
    opponents: state.quickRace.opponents,
    difficulty: state.quickRace.difficulty,
    discipline: state.quickRace.discipline,
    seed: seedFromString(seedInput),
    driver: {
      name: state.profile.driverName,
      number: state.profile.number,
      team: state.profile.team,
      countryCode: state.profile.countryCode,
    },
  };
}

/**
 * Pre-flight checks, in the spirit of a real clerk of the course: catch
 * combinations that are legal but will not produce a sane session.
 */
export function validateConfig(state: AppState, mode: 'quick-race' | 'weekend'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const car = getCar(state.selection.carId);
  const track = getTrackGeometry(state.selection.trackId);
  const rules: Ruleset = state.ruleset;
  const weather = getWeather(mode === 'weekend' ? state.weekend.weatherId : state.quickRace.weatherId);

  if (state.quickRace.opponents > 20) {
    issues.push({ severity: 'warning', key: 'validate.gridTooBig', params: { n: state.quickRace.opponents } });
  }
  if (state.quickRace.laps < 3) {
    issues.push({ severity: 'info', key: 'validate.shortRace' });
  }
  if (isWet(weather) && rules.formationLap.startType === 'standing' && weather.standingWater > 0.6) {
    issues.push({ severity: 'warning', key: 'validate.standingStartInStorm' });
  }
  if (rules.redFlag.onSevereWeather && weather.standingWater > 0.9) {
    issues.push({ severity: 'info', key: 'validate.redFlagLikely' });
  }
  if (!rules.trackLimits.enabled) {
    issues.push({ severity: 'info', key: 'validate.noTrackLimits' });
  }
  if (rules.safetyCar.enabled && rules.safetyCar.minLaps > rules.safetyCar.maxLaps) {
    issues.push({ severity: 'error', key: 'validate.scLapWindow' });
  }
  if (rules.stewards.mode === 'review-queue' && rules.stewards.autoSeverityCap === 'disqualify') {
    issues.push({ severity: 'warning', key: 'validate.autoDsq' });
  }
  if (rules.damage.mode === 'off' && rules.contact.incidentPoints) {
    issues.push({ severity: 'info', key: 'validate.damageOffIncidentsOn' });
  }
  const fuel = fuelPerLapL(car, track);
  const raceLaps = state.quickRace.laps;
  if (fuel * raceLaps > car.fuelCapacityL * 1.02) {
    issues.push({
      severity: 'info',
      key: 'validate.refuelNeeded',
      params: { fuel: Math.round(fuel * raceLaps), tank: car.fuelCapacityL },
    });
  }
  if (track.spec.widthM < 11 && car.classId === 'lmp3') {
    issues.push({ severity: 'warning', key: 'validate.prototypeOnNarrow' });
  }
  if (rules.pit.enabled && rules.pit.minStopS < 2) {
    issues.push({ severity: 'warning', key: 'validate.pitTooFast' });
  }
  return issues;
}

/** Human-readable summary of a weekend plan, used by the launch card. */
export function describeSessionPlan(sessions: SessionPlan[]): string {
  return sessions
    .map((s) => (s.limit === 'laps' ? `${s.laps}L` : `${s.durationMin}m`))
    .join(' · ');
}

/** Estimated total race distance in kilometres. */
export function raceDistanceKm(laps: number, track: TrackGeometry): number {
  return (laps * track.lengthM) / 1000;
}
