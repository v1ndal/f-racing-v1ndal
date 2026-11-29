const { TRACK_SPECS, getTrackGeometry } = require('./.out/core/src/data/tracks.js');
const { CARS } = require('./.out/core/src/data/cars.js');
const { estimateLapTime, fuelPerLapL, buildSessionRequest, validateConfig, seedFromString } = require('./.out/core/src/core/session.js');
const { rulesetForPreset, defaultWeekendSessions } = require('./.out/core/src/data/rulesets.js');

let fail = 0;
const check = (cond, msg) => { if (!cond) { console.log('  x ' + msg); fail++; } else console.log('  ok ' + msg); };

for (const spec of TRACK_SPECS) {
  const g = getTrackGeometry(spec.id);
  const step = g.samples[1].s - g.samples[0].s;
  console.log(`\n${spec.name}  ${(g.lengthM/1000).toFixed(3)} km · ${g.corners.length} corners · longest ${Math.round(g.longestStraightM)} m`);
  check(g.samples.length > 500, `sampled ${g.samples.length} points at ~${step.toFixed(2)} m`);
  const cornersValid = spec.id === 'daytona'
    ? g.corners.length === 4
    : g.corners.length >= 8 && g.corners.length <= 25;
  check(cornersValid, spec.id === 'daytona' ? 'oval has four banked turns' : `corner count ${g.corners.length} in range`);
  if (spec.id === 'daytona') {
    check(Math.abs(g.lengthM - 4023) < 8, 'Daytona has the 4.023 km oval distance');
    check(g.spec.bankingDeg === 31 && g.longestStraightM > 500, 'Daytona carries high-banked oval metadata and long straights');
  }
  check(g.corners.every(c => c.radiusM > 10 && c.radiusM < 5000), 'every corner has a sane radius');
  check(g.corners.every(c => c.angleDeg > 3), 'every corner turns the car');
  check(g.sectorSplitsM[0] < g.sectorSplitsM[1] && g.sectorSplitsM[1] < g.lengthM, 'sector splits ordered');
  check(g.mapStart.x >= 0 && g.mapStart.x <= 100 && g.mapStart.y >= 0 && g.mapStart.y <= 100, 'start marker inside map box');
  const ys = g.samples.map(s => s.elevationM);
  const range = Math.max(...ys) - Math.min(...ys);
  check(Math.abs(range - spec.elevationM) < spec.elevationM * 0.35, `elevation range ${range.toFixed(1)} m vs ${spec.elevationM} m`);
  const totalTurn = g.samples.reduce((a, s, i) => {
    const next = g.samples[(i+1) % g.samples.length];
    let d = next.heading - s.heading;
    while (d > Math.PI) d -= 2*Math.PI;
    while (d < -Math.PI) d += 2*Math.PI;
    return a + d;
  }, 0);
  check(Math.abs(Math.abs(totalTurn) - 2*Math.PI) < 0.05, `heading closes (${(totalTurn*180/Math.PI).toFixed(2)} deg)`);
  check(g.longestStraightM > 250, `longest straight ${Math.round(g.longestStraightM)} m`);
  const fm = g.corners.reduce((m,c)=>Math.min(m,c.radiusM), 1e9);
  console.log(`    tightest corner ${fm.toFixed(0)} m · sectors ${g.sectorSplitsM.map(s=>Math.round(s)).join(' / ')} m`);
}

console.log('\nCars:');
for (const car of CARS) {
  const g = getTrackGeometry('volkovo');
  const lap = estimateLapTime(car, g);
  const fuel = fuelPerLapL(car, g);
  const peak = car.engine.curve.reduce((b,p)=>p.nm>b.nm?p:b);
  console.log(`  ${car.shortName.padEnd(10)} lap est ${lap.toFixed(1)}s · fuel ${fuel.toFixed(2)} L/lap · peak ${peak.nm} Nm @ ${peak.rpm}`);
  check(lap > 55 && lap < 200, `${car.shortName} lap estimate plausible`);
  check(fuel > 0.5 && fuel < 6, `${car.shortName} fuel per lap plausible`);
  check(Math.abs(peak.nm - car.engine.peakTorqueNm) < 1, `${car.shortName} torque curve peaks at the declared value`);
}

console.log('\nSession assembly:');
const base = {
  version: 1,
  profile: { driverName: 'Test Driver', countryCode: 'BY', number: 21, team: 'Test', licence: 'd', irating: 1500, safetyRating: 2.8, starts: 1, wins: 0, podiums: 0, poles: 0 },
  settings: { language: 'ru', units: 'metric', physicsHz: 1000, renderQuality: 'high', fovDeg: 58, cameraShakePct: 45, masterVolume: 80, engineVolume: 85, tyreVolume: 70, spotterVolume: 75, showTelemetryHud: true, reducedMotion: false, assists: { autoClutch: true, autoBlip: true, stabilityControl: false, antiLockBrakes: true, tractionControl: false } },
  selection: { carId: 'falcon-gt3r', trackId: 'monza' },
  setups: {},
  quickRace: { opponents: 12, difficulty: 62, laps: 12, weatherId: 'dry-clear', timeOfDay: '14:00', discipline: 70 },
  weekend: { sessions: defaultWeekendSessions(12), weatherId: 'dry-overcast', timeOfDay: '11:00', seed: 20260101, dynamicWeather: true, useSharedRuleset: false },
  ruleset: rulesetForPreset('pro'),
  section: 'quick-race',
  launchCount: 0,
};

const qr = buildSessionRequest(base, 'quick-race');
check(qr.car.id === 'falcon-gt3r' && qr.track.id === 'monza', 'quick race carries selection');
check(qr.sessions.length === 1 && qr.sessions[0].laps === 12, 'quick race has one 12-lap race');
check(qr.seed === seedFromString(`quick-race|falcon-gt3r|monza|dry-clear|14:00|62|open|12|quick-race:12:0`), 'seed is deterministic');
check(JSON.stringify(buildSessionRequest(base, 'quick-race').sessions) === JSON.stringify(qr.sessions), 'same state -> same sessions');

const wk = buildSessionRequest(base, 'weekend');
check(wk.sessions.length === 4, 'weekend carries four sessions');
check(wk.mode === 'weekend' && wk.weather.id === 'dry-overcast', 'weekend weather applied');

const issues = validateConfig(base, 'quick-race');
console.log(`  validation issues: ${issues.map(i=>i.key).join(', ') || 'none'}`);
const bad = JSON.parse(JSON.stringify(base));
bad.ruleset.safetyCar.minLaps = 9; bad.ruleset.safetyCar.maxLaps = 2;
check(validateConfig(bad, 'quick-race').some(i=>i.key==='validate.scLapWindow' && i.severity==='error'), 'invalid safety-car window is an error');


// World-coordinate continuity across the start line: no jump, no kink.
{
  const { sampleAt } = require('./.out/core/src/core/track.js');
  const g = getTrackGeometry('volkovo');
  const step = g.samples[1].s - g.samples[0].s;
  let maxStep = 0, maxTurn = 0;
  for (let i = 0; i < g.samples.length; i++) {
    const a = g.samples[i], b = g.samples[(i + 1) % g.samples.length];
    maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.z - a.z));
    let d = b.heading - a.heading;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    maxTurn = Math.max(maxTurn, Math.abs(d));
  }
  check(Math.abs(maxStep - step) < 0.25, `sample spacing uniform across the lap (max ${maxStep.toFixed(3)} vs ${step.toFixed(3)})`);
  check(maxTurn < 0.2, `no kink anywhere, including the start line (max ${(maxTurn * 180 / Math.PI).toFixed(2)} deg per sample)`);
  const mid = sampleAt(g, g.lengthM * 0.5);
  check(Number.isFinite(mid.x) && Number.isFinite(mid.heading), 'interpolated sample works');
  const wrapped = sampleAt(g, -5);
  check(Math.abs(wrapped.s - (g.lengthM - 5)) < 1e-6, 'negative distance wraps');
}

// Determinism: identical input must give an identical config and geometry.
{
  const a = buildSessionRequest(base, 'weekend');
  const b = buildSessionRequest(base, 'weekend');
  const same = a.seed === b.seed
    && JSON.stringify(a.sessions) === JSON.stringify(b.sessions)
    && JSON.stringify(a.ruleset) === JSON.stringify(b.ruleset);
  check(same, 'identical state produces an identical seed, rule book and session plan');
  check(getTrackGeometry('monza') === getTrackGeometry('monza'), 'track geometry is cached and stable');
}

// World-coordinate continuity across the start line: no jump, no kink.
{
  const { sampleAt } = require('./.out/core/src/core/track.js');
  const g = getTrackGeometry('volkovo');
  const step = g.samples[1].s - g.samples[0].s;
  let maxStep = 0, maxTurn = 0;
  for (let i = 0; i < g.samples.length; i++) {
    const a = g.samples[i], b = g.samples[(i + 1) % g.samples.length];
    maxStep = Math.max(maxStep, Math.hypot(b.x - a.x, b.z - a.z));
    let d = b.heading - a.heading;
    while (d > Math.PI) d -= 2*Math.PI;
    while (d < -Math.PI) d += 2*Math.PI;
    maxTurn = Math.max(maxTurn, Math.abs(d));
  }
  check(Math.abs(maxStep - step) < 0.25, `sample spacing uniform across the lap (max ${maxStep.toFixed(3)} vs ${step.toFixed(3)})`);
  check(maxTurn < 0.2, `no kink anywhere, including the start line (max ${(maxTurn*180/Math.PI).toFixed(2)} deg per sample)`);
  const mid = sampleAt(g, g.lengthM * 0.5);
  check(Number.isFinite(mid.x) && Number.isFinite(mid.heading), 'interpolated sample works');
  const wrapped = sampleAt(g, -5);
  check(Math.abs(wrapped.s - (g.lengthM - 5)) < 1e-6, 'negative distance wraps');
}

// Monza is drawn without the Rettifilo chicane, so its corners must still be
// the real ones and the layout must close.
{
  const g = getTrackGeometry('monza');
  const labels = g.corners.map((c) => c.label);
  check(labels.length === 9, `monza has nine corners (${labels.length})`);
  check(labels[0] === 'Curva Grande', `monza starts with Curva Grande, not the Rettifilo (${labels[0]})`);
  check(labels[labels.length - 1] === 'Parabolica', `monza ends with Parabolica (${labels[labels.length - 1]})`);
  const end = g.samples[g.samples.length - 1];
  const start = g.samples[0];
  check(Math.hypot(end.x - start.x, end.z - start.z) < 3, 'monza closes on itself');
  check(g.longestStraightM > 900, `monza has a long start straight (${g.longestStraightM.toFixed(0)} m)`);
}

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} CHECK(S) FAILED`);
process.exitCode = fail ? 1 : 0;
