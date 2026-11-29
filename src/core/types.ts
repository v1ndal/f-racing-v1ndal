/**
 * F-Racing — domain model.
 *
 * Everything the simulator knows about cars, tracks, sessions and regulations
 * lives here. This file is the contract between the UI (garage, race director
 * panels), the future physics core and the future network layer.
 *
 * Units: SI everywhere (metres, kilograms, seconds, newtons, watts, kelvin
 * offsets in °C). Kilometres per hour exist only at the presentation layer.
 */

/* ------------------------------------------------------------------ cars -- */

export type CarClassId = 'formula4' | 'gt4' | 'gt3' | 'tcr' | 'lmp3' | 'road' | 'nascar';

export interface CarClass {
  id: CarClassId;
  code: string;
  nameRu: string;
  nameEn: string;
  accent: string;
}

export type Aspiration = 'na' | 'turbo' | 'twin-turbo' | 'supercharged';

/** A point on the engine torque curve: rpm → crank torque in Nm. */
export interface TorquePoint {
  rpm: number;
  nm: number;
}

export interface EngineSpec {
  layout: string;
  displacementCc: number;
  aspiration: Aspiration;
  peakPowerKw: number;
  peakPowerRpm: number;
  /** Peak crank torque actually observed on the curve below. */
  peakTorqueNm: number;
  redlineRpm: number;
  idleRpm: number;
  /** Torque curve the physics core will interpolate (monotone cubic). */
  curve: TorquePoint[];
}

export interface AeroSpec {
  /** Total downforce at 200 km/h, kg. */
  downforceKgAt200: number;
  /** Cd (dimensionless). */
  dragCoefficient: number;
  frontalAreaM2: number;
  /** Static aero balance, % of total downforce on the front axle. */
  balanceFrontPct: number;
}

export type TyreCompoundId =
  | 'slick-soft'
  | 'slick-medium'
  | 'slick-hard'
  | 'semi-slick'
  | 'treaded'
  | 'road';

export interface TyreSpec {
  compound: TyreCompoundId;
  frontWidthMm: number;
  rearWidthMm: number;
  rimIn: number;
  /** Peak friction coefficient at optimal slip, temperature and pressure. */
  peakMu: number;
  /** Slip angle (deg) at which peak lateral force occurs. */
  peakSlipAngleDeg: number;
  /** Operating window in °C. */
  operatingTempC: [number, number];
  /** Fraction of usable rubber consumed per kilometre at race pace (0..1). */
  wearPerKm: number;
  pressureColdKpa: number;
  /** Heat capacity multiplier — how quickly the carcass responds. */
  thermalMass: number;
}

export interface GearboxSpec {
  gears: number;
  type: 'sequential' | 'h-pattern' | 'dct' | 'single';
  /** Seconds for a full-throttle upshift at race pace. */
  shiftTimeS: number;
  /** Gear ratios, 1st → top, excluding the final drive. */
  ratios: number[];
  finalDrive: number;
  /** Drivetrain efficiency, 0..1. */
  efficiency: number;
}

export interface BrakeSpec {
  discFrontMm: number;
  discRearMm: number;
  /** Static bias, % of pedal pressure to the front axle. */
  biasFrontPct: number;
  /** Total braking torque available at full pedal, Nm (all four wheels). */
  maxTorqueNm: number;
}

export interface CarSpec {
  id: string;
  name: string;
  shortName: string;
  classId: CarClassId;
  manufacturer: string;
  model: string;
  year: number;
  massKg: number;
  driverMassKg: number;
  fuelCapacityL: number;
  /** Static weight distribution with driver, % front. */
  weightDistFrontPct: number;
  wheelbaseMm: number;
  trackWidthMm: number;
  centreOfGravityMm: number;
  engine: EngineSpec;
  aero: AeroSpec;
  tyre: TyreSpec;
  drivetrain: 'rwd' | 'fwd' | 'awd';
  gearbox: GearboxSpec;
  brakes: BrakeSpec;
  /** Free-text driver aids the real car has (ABS, TC, ...). */
  aids: string[];
  /** Livery accent colour (hex) used by UI and the 3D showroom. */
  accentHex: string;
  /** Reference performance figures, used only for the garage card. */
  topSpeedKph: number;
  zeroToHundredS: number;
  /** Short pitch shown in the garage. */
  blurbRu: string;
  blurbEn: string;
}

/* ---------------------------------------------------------------- tracks -- */

export interface TrackPoint {
  /** Metres, world X. */
  x: number;
  /** Metres, world Z. */
  z: number;
}

export type TrackDirection = 'cw' | 'ccw';

export interface TrackSpec {
  id: string;
  name: string;
  city: string;
  countryRu: string;
  countryEn: string;
  countryCode: string;
  /** Nominal track width, metres. */
  widthM: number;
  direction: TrackDirection;
  /** Closed Catmull-Rom control points, metres. */
  controlPoints: TrackPoint[];
  /** Total elevation change, metres (visual only for now). */
  elevationM: number;
  /** Superelevation on banked oval turns; zero/omitted on flat circuits. */
  bankingDeg?: number;
  /** Fraction of the lap where each sector ends (last sector ends at 1). */
  sectorSplits: [number, number, number];
  /** Track-record reference used for the "target lap" display, seconds. */
  referenceLapS: number;
  accent: string;
  tagsRu: string[];
  tagsEn: string[];
  /**
   * Optional real names for the corners, in lap order. Real circuits are
   * remembered by their corner names — "Parabolica" tells a driver far more
   * than "T9" — and a named circuit should not lose that.
   */
  cornerNames?: string[];
}

export interface TrackSample {
  x: number;
  z: number;
  /** Distance along the centreline from the start line, metres. */
  s: number;
  /** Tangent heading in radians (atan2 of dz/dx). */
  heading: number;
  /** Signed curvature, 1/m. Positive = left-hand corner. */
  curvature: number;
  /** Elevation above the reference plane, metres. */
  elevationM: number;
}

export type CornerDirection = 'left' | 'right';

export interface Corner {
  index: number;
  /** Apex position along the lap. */
  apexS: number;
  /** Where the corner starts / ends along the lap. */
  startS: number;
  endS: number;
  direction: CornerDirection;
  /** Minimum radius through the corner, metres. */
  radiusM: number;
  /** Total heading change, degrees (positive). */
  angleDeg: number;
  /** Short display name, e.g. "T4". */
  label: string;
}

export interface TrackGeometry {
  spec: TrackSpec;
  lengthM: number;
  samples: TrackSample[];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  corners: Corner[];
  longestStraightM: number;
  /** Sector index per sample, 1-based. */
  sectorSplitsM: [number, number, number];
  /** SVG path in a 0..100 box for UI maps. */
  svgPath: string;
  /** Start-line position inside the 0..100 map box. */
  mapStart: { x: number; y: number };
  /** Sector split markers inside the 0..100 map box. */
  mapSectors: Array<{ x: number; y: number; label: string }>;
  /** Start-line position/heading, pre-computed for the grid generator. */
  start: TrackSample;
}

/* -------------------------------------------------------------- sessions -- */

export type SessionKind = 'practice' | 'qualifying' | 'warmup' | 'race';

export interface SessionPlan {
  id: string;
  kind: SessionKind;
  /** Ordinal within the weekend for the same kind (1, 2, ...). */
  ordinal: number;
  /** Minutes for timed sessions; 0 when lap-limited. */
  durationMin: number;
  /** Laps for race sessions; 0 when time-limited. */
  laps: number;
  limit: 'time' | 'laps';
  /** How the session result shapes the next one. */
  feeds: 'none' | 'grid' | 'reverse-grid';
}

export type WeatherPresetId =
  | 'dry-clear'
  | 'dry-overcast'
  | 'damp'
  | 'light-rain'
  | 'heavy-rain'
  | 'storm';

export interface WeatherPreset {
  id: WeatherPresetId;
  airTempC: number;
  trackTempC: number;
  /** Steady-state rain rate, mm/h. */
  rainMmH: number;
  /** 0 = bone dry, 1 = standing water. */
  standingWater: number;
  humidityPct: number;
  windKph: number;
  windDirDeg: number;
  cloudPct: number;
  /** How stable the conditions are over a session, 0..1 (1 = fully stable). */
  stability: number;
  gripMultiplier: number;
}

/* ----------------------------------------------------------- regulations -- */

export type PenaltySeverity =
  | 'warning'
  | 'time-penalty'
  | 'drive-through'
  | 'stop-go'
  | 'disqualify';

export interface TrackLimitsRules {
  enabled: boolean;
  /** How far past the white line is tolerated, cm. */
  toleranceCm: number;
  /** Free warnings per session before the first penalty. */
  warningsBeforePenalty: number;
  severity: PenaltySeverity;
  /** Add penalty seconds at the end instead of serving it. */
  applyAtRaceEnd: boolean;
  /** Laps a penalty remains valid for. */
  expiryLaps: number;
}

export interface YellowFlagRules {
  enabled: boolean;
  mode: 'local' | 'sector' | 'full-course';
  /** Minimum time a yellow stays out, seconds. */
  minDurationS: number;
  /** Speed cap drivers must respect under yellow, km/h. */
  speedLimitKph: number;
  noOvertaking: boolean;
  /** Seconds a hazard may exist before a yellow is thrown. */
  reactionTimeS: number;
}

export interface SafetyCarRules {
  enabled: boolean;
  /** Cars stopped on track / in gravel that trigger deployment. */
  deployOnStoppedCars: number;
  deployOnDebris: boolean;
  deployOnMajorContact: boolean;
  minLaps: number;
  maxLaps: number;
  lappedCarsWaveAround: boolean;
  restartType: 'rolling' | 'standing';
  /** Laps between the "safety car in this lap" call and the restart. */
  restartWarningLaps: number;
}

export interface RedFlagRules {
  enabled: boolean;
  onMajorCrash: boolean;
  onBarrierDamage: boolean;
  onSevereWeather: boolean;
  /** Stopped cars that force a red regardless of other triggers. */
  stoppedCarsThreshold: number;
  /** Minimum suspension of the session, seconds. */
  minStoppageS: number;
  restartType: 'standing' | 'rolling' | 'resume';
}

export interface ContactRules {
  avoidableContact: 'none' | 'warning' | 'penalty' | 'review';
  /** Incident-point system (iRacing-style SR) enabled. */
  incidentPoints: boolean;
  /** Incident points per 1x contact / 2x off-track / 4x heavy contact. */
  scale: { contact: number; offTrack: number; heavy: number };
  /** Minimum safety rating (0..4.99) required to keep a licence. */
  safetyRatingThreshold: number;
}

export interface DamageRules {
  mode: 'off' | 'cosmetic' | 'mechanical' | 'full';
  /** % of damage at which the car is retired. */
  dnfThresholdPct: number;
  /** Seconds of repair per 10% damage. */
  repairPer10PctS: number;
}

export interface StewardRules {
  mode: 'automatic' | 'review-queue';
  /** Seconds after an incident during which it can still be reported. */
  reviewWindowS: number;
  /** Penalties the automatic steward may issue without human input. */
  autoSeverityCap: PenaltySeverity;
}

export interface FormationLapRules {
  enabled: boolean;
  startType: 'standing' | 'rolling' | 'indy';
  /** Minimum speed under the safety car on the formation lap, km/h. */
  minSpeedKph: number;
}

export interface PitRules {
  enabled: boolean;
  minStopS: number;
  refuelling: boolean;
  tyreChange: boolean;
  /** Pit entry closed except for emergencies. */
  closedUnlessEmergency: boolean;
  pitLaneSpeedKph: number;
}

export type RulesetPresetId = 'club' | 'pro' | 'hardcore' | 'custom';

export interface Ruleset {
  presetId: RulesetPresetId;
  trackLimits: TrackLimitsRules;
  yellowFlags: YellowFlagRules;
  safetyCar: SafetyCarRules;
  redFlag: RedFlagRules;
  contact: ContactRules;
  damage: DamageRules;
  stewards: StewardRules;
  formationLap: FormationLapRules;
  pit: PitRules;
}

/* ------------------------------------------------------------- interface -- */

export type Language = 'ru' | 'en';
export type UnitSystem = 'metric' | 'imperial';

export interface DriverAssists {
  autoClutch: boolean;
  autoBlip: boolean;
  stabilityControl: boolean;
  antiLockBrakes: boolean;
  tractionControl: boolean;
}

export interface Settings {
  language: Language;
  units: UnitSystem;
  physicsHz: 500 | 1000 | 2000;
  renderQuality: 'low' | 'medium' | 'high';
  fovDeg: number;
  cameraShakePct: number;
  masterVolume: number;
  engineVolume: number;
  tyreVolume: number;
  spotterVolume: number;
  showTelemetryHud: boolean;
  reducedMotion: boolean;
  assists: DriverAssists;
}

export type LicenceId = 'rookie' | 'd' | 'c' | 'b' | 'a' | 'pro';

export interface Profile {
  driverName: string;
  countryCode: string;
  number: number;
  team: string;
  licence: LicenceId;
  irating: number;
  safetyRating: number;
  starts: number;
  wins: number;
  podiums: number;
  poles: number;
}

export interface QuickRaceConfig {
  /** NASCAR pack-racing rules: tight drafting field, cautions and restart behaviour. */
  nascarMode: boolean;
  opponents: number;
  /** 0..100 — AI skill, 100 = alien. */
  difficulty: number;
  laps: number;
  weatherId: WeatherPresetId;
  /** Local time of day, "HH:MM". */
  timeOfDay: string;
  /** 0..100 — how much the AI respects the rules. */
  discipline: number;
}

export interface WeekendConfig {
  sessions: SessionPlan[];
  weatherId: WeatherPresetId;
  timeOfDay: string;
  /** Deterministic seed for the whole event. */
  seed: number;
  dynamicWeather: boolean;
  useSharedRuleset: boolean;
}

/**
 * A setup is authored per car *and* per track: the same car needs different
 * wing and ride height at Sable Ridge and at Kestrel Bay. Values are the ones
 * the physics core will consume directly.
 */
export interface CarSetup {
  compound: TyreCompoundId;
  pressureFrontKpa: number;
  pressureRearKpa: number;
  camberFrontDeg: number;
  camberRearDeg: number;
  arbFront: number;
  arbRear: number;
  springFrontNmm: number;
  springRearNmm: number;
  rideFrontMm: number;
  rideRearMm: number;
  rearWing: number;
  brakeBiasPct: number;
  diffPreload: number;
  diffPowerLock: number;
  diffCoastLock: number;
  fuelL: number;
}

export interface SelectionState {
  carId: string;
  trackId: string;
}

export type MenuSectionId =
  | 'quick-race'
  | 'weekend'
  | 'garage'
  | 'race-control'
  | 'settings'
  | 'profile';

export interface AppState {
  version: number;
  profile: Profile;
  settings: Settings;
  selection: SelectionState;
  /** Setups keyed by `${carId}:${trackId}`. */
  setups: Record<string, CarSetup>;
  quickRace: QuickRaceConfig;
  weekend: WeekendConfig;
  ruleset: Ruleset;
  section: MenuSectionId;
  /** Incremented whenever a session is launched — keeps launches auditable. */
  launchCount: number;
}

/** Immutable description of a session handed to the simulation layer. */
export interface SessionLaunchRequest {
  id: string;
  nascarMode: boolean;
  createdAt: number;
  mode: 'quick-race' | 'weekend';
  car: CarSpec;
  track: TrackSpec;
  ruleset: Ruleset;
  weather: WeatherPreset;
  timeOfDay: string;
  /** Sessions to run, in order. Quick race always has one. */
  sessions: SessionPlan[];
  opponents: number;
  difficulty: number;
  discipline: number;
  seed: number;
  driver: { name: string; number: number; team: string; countryCode: string };
}
