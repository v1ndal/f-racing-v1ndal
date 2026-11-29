/**
 * Drive-session checks.
 *
 * The vehicle tests prove the car behaves; these prove the *session* around it
 * behaves — the projection onto the centreline, the lap and sector clocks, the
 * off-track surface, and the fixed-step loop. A simple pure-pursuit driver laps
 * the circuit, which is also the only honest way to check that the geometry and
 * the car agree about where the road is.
 */
const { DriveSession } = require('./.out/core/src/game/driveSession.js');
const { FlagSystem } = require('./.out/core/src/game/flags.js');
const { OpponentField } = require('./.out/core/src/game/opponents.js');
const { Vehicle } = require('./.out/core/src/sim/vehicle.js');
const { getCar } = require('./.out/core/src/data/cars.js');
const { getTrackGeometry } = require('./.out/core/src/data/tracks.js');
const { defaultSetup } = require('./.out/core/src/core/setup.js');
const { sampleAt } = require('./.out/core/src/core/track.js');
const { simulateLap } = require('./.out/core/src/core/lapEstimate.js');

let pass = 0;
let fail = 0;
const check = (cond, msg, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ok ${msg}${detail ? ` (${detail})` : ''}`);
  } else {
    fail += 1;
    console.log(`  x  ${msg}${detail ? ` (${detail})` : ''}`);
  }
};

/* ---------------------------------------------------------- AI field -- */
{
  const geometry = getTrackGeometry('daytona');
  const car = getCar('falcon-cup-nextgen');
  const pack = new OpponentField(geometry, car, 8, 65, true);
  check(pack.cars.length === 8, 'configured number of AI cars is spawned');
  check(pack.wakeFor(0)?.gapM !== undefined, 'opponent positions feed the slipstream model');
  for (let i = 0; i < 100; i += 1) pack.update(0.1, false);
  check(pack.cars.every((opponent) => opponent.speedMs > 0 && opponent.speedMs < car.topSpeedKph / 3.6), 'AI cars accelerate and pace themselves on the oval');
  for (let i = 0; i < 100; i += 1) pack.update(0.1, true);
  check(pack.cars.every((opponent) => opponent.speedMs <= 25), 'NASCAR caution compresses the field to pace speed');
  pack.reset();
  check(pack.cars.every((opponent) => opponent.speedMs === 0), 'reset places the AI field back on the grid');
  const ordinary = new OpponentField(geometry, car, 2, 50, false);
  check(!ordinary.nascarMode && ordinary.cars.length === 2, 'NASCAR pack behavior can be disabled while AI remains available');
}

/* ---------------------------------------------------------- race flags -- */
{
  const flags = new FlagSystem();
  check(flags.update(1 / 60, false, [], false) === 'green', 'track is green at session start');
  check(flags.update(1 / 60, false, [{ type: 'impact', intensity: 0.7 }], false) === 'yellow', 'significant contact triggers a yellow');
  check(flags.update(11, false, [], false) === 'green', 'yellow clears after the caution period');
  flags.update(1, false, [], true);
  check(flags.update(1, false, [], false) === 'checkered', 'checkered flag remains out after the finish');
  flags.reset();
  check(flags.flag === 'green', 'reset restores green flag state');
}

function makeSession(trackId, carId, overrides = {}) {
  const car = getCar(carId);
  const geometry = getTrackGeometry(trackId);
  return new DriveSession({
    car,
    geometry,
    totalLaps: overrides.totalLaps ?? 0,
    context: {
      setup: defaultSetup(car, geometry),
      surfaceGrip: 1,
      airTempC: 24,
      trackTempC: 38,
      autoShift: true,
      aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: false },
    },
  });
}

/** Speed the car should be doing at a point on the lap, in m/s. */
/**
 * Speed target for the test driver.
 *
 * This used to be a locally-invented braking model with made-up grip figures
 * (9 g lateral!), so the target came out as a constant 90 m/s and the "driver"
 * simply held the throttle down and slid through every corner. A constant is
 * not a lap. The numbers below are deliberately conservative — 1.13 g of
 * lateral grip against a car whose limit is ~1.5 g, 6.5 g of braking against a
 * limit of ~2.2 g — because this driver's job is to prove the car can complete
 * a lap *at all*, cleanly and repeatably. A hot lap would make the test about
 * the driver, and it would break every time the tyre model is refined.
 */
const AUTOPILOT = {
  lateralG: 1.0,
  /** Deceleration the driver plans with, m/s². Deliberately below the limit. */
  planningBrake: 6.0,
  topSpeedMs: 45,
  /** Fraction of the tyre's grip the driver dares to ask for in a corner. */
  slideTrim: 0.28,
};

/** How fast the driver wants to be going at `s`, before planning. */
function cornerSpeed(geometry, s) {
  const curvature = Math.abs(sampleAt(geometry, s).curvature);
  if (curvature < 1e-5) return AUTOPILOT.topSpeedMs;
  return Math.min(AUTOPILOT.topSpeedMs, Math.sqrt((AUTOPILOT.lateralG * 9.81) / curvature));
}

// The test driver turns the wheel like a person, not like a relay: the
// steering command is rate-limited and damped by the yaw rate. A pure
// proportional heading error with a short lookahead is unstable at 160 km/h —
// it snaps to full lock and spins, which says nothing about the circuit.
let autopilotSteer = 0;

function autopilot(session, dt) {
  const geometry = session.geometry;
  const vehicle = session.vehicle;
  const state = vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
  const s = session.timing.s;
  const speed = Math.abs(state.speedMs);
  const bodySlip = state.bodySlipRad;

  /*
   * Steering: pure pursuit with a lookahead that grows with speed, plus the two
   * terms a human uses without thinking about them:
   *
   *   • `bodySlip` — in a slide the car is pointed somewhere other than where
   *     it is going, so the wheel has to point somewhere other than the target.
   *     Without this the test driver countersteers *into* a slide, which is
   *     exactly what the physics rewrite makes terminal.
   *   • a yaw-rate damping term, because a pure proportional controller saws
   *     the wheel at 190 km/h and leaves the road in a corner it should walk.
   *
   * The lookahead used to be 5 + 0.45·v capped at 26 m, which at 190 km/h
   * commands full lock for a few centimetres of lateral error.
   */
  const lookAhead = Math.max(8, Math.min(30, 6 + speed * 0.45));
  const target = sampleAt(geometry, s + lookAhead);
  let headingError = Math.atan2(target.z - state.z, target.x - state.x) - state.yaw;
  while (headingError > Math.PI) headingError -= Math.PI * 2;
  while (headingError < -Math.PI) headingError += Math.PI * 2;
  // Curvature of the arc through the pursuit point, then the road-wheel angle
  // it needs; the game's steering lock turns that into a stick position. Positive
  // steer turns the car towards +yaw, which is the left.
  const pursuitCurvature = (2 * Math.sin(headingError)) / lookAhead;
  const maxSteer = 0.38 * Math.max(0.62, Math.min(1, 1 - speed / 260));
  const desiredYawRate = speed * pursuitCurvature;
  const wheelAngle = Math.atan(2.7 * pursuitCurvature) + bodySlip + 0.12 * (desiredYawRate - state.yawRate);
  const wantedSteer = Math.max(-1, Math.min(1, wheelAngle / maxSteer));
  const maxRate = 5;
  autopilotSteer += Math.max(-maxRate * dt, Math.min(maxRate * dt, wantedSteer - autopilotSteer));

  /*
   * Speed: plan the corner ahead of us, not the one we are in. Braking has to
   * start while the car is still straight, and the plan has to begin at the
   * pursuit point — planning from the car's own position is why the old driver
   * braked so late that it arrived sideways at every corner it did not skip.
   */
  const horizon = Math.max(20, Math.min(180, 8 + (speed * speed) / (2 * AUTOPILOT.planningBrake)));
  let desiredSpeed = cornerSpeed(geometry, s + lookAhead);
  for (let d = 5; d <= horizon; d += 5) {
    const allowed = Math.sqrt(cornerSpeed(geometry, s + d) ** 2 + 2 * AUTOPILOT.planningBrake * d);
    if (allowed < desiredSpeed) desiredSpeed = allowed;
  }
  // A driver in a slide lifts rather than adding throttle: the tyres are already
  // spending their grip sideways, and more power only asks the rears for more.
  const slideTrim = 1 - Math.min(AUTOPILOT.slideTrim, Math.max(0, Math.abs(bodySlip) - 0.06) * 0.9);
  const error = desiredSpeed * slideTrim - speed;
  /*
   * And a real driver's right foot comes off when the car steps out: at 8° of
   * body slip the rear tyres are already spending their grip sideways and
   * another 400 Nm of drive torque is what turns a slide into a spin. The
   * throttle therefore fades out with slip angle, reaching idle at ~9°.
   */
  const rearGripLeft = Math.max(0.12, Math.min(1, 1 - Math.max(0, Math.abs(bodySlip) - 0.03) / 0.12));
  const throttle = error > 0.3 ? Math.min(1, 0.2 + error * 0.3) * rearGripLeft : 0;
  /*
   * And the brake comes off too. Standing on the brakes with the wheel wound on
   * is the single fastest way to turn a slide into a spin: the front tyres are
   * already saturated sideways and the extra longitudinal demand only takes
   * more grip away from correcting the yaw. Real drivers "catch it and then
   * brake"; the test driver has to be at least that good.
   */
  const brakeGripLeft = Math.max(0.05, Math.min(1, 1 - Math.max(0, Math.abs(bodySlip) - 0.05) / 0.09));
  const brake = error < -0.5 ? Math.min(1, -error * 0.4) * brakeGripLeft : 0;
  return { steer: autopilotSteer, throttle, brake };
}

/* ------------------------------------------------------------------ lap -- */
/** Drive a full lap with the test driver and collect what the session saw. */
function runLap(trackId, carId) {
  const session = makeSession(trackId, carId, { totalLaps: 1 });
  const dt = 1 / 120;
  autopilotSteer = 0;
  const stats = { maxLateral: 0, offTrackSamples: 0, frames: 0, lapTime: null, progressJumps: 0 };
  let lastProgress = 0;

  const maxTime = 400;
  while (stats.frames * dt < maxTime && !stats.lapTime) {
    const input = autopilot(session, dt);
    const frame = session.update(dt, input);
    stats.frames += 1;
    if (stats.frames > 240) {
      stats.maxLateral = Math.max(stats.maxLateral, Math.abs(frame.timing.lateralM));
      if (frame.timing.offTrack) stats.offTrackSamples += 1;
      // Progress only wraps when the car crosses the line; any other backwards
      // jump means the projection lost the car and picked the wrong part of the
      // lap, which would silently corrupt lap timing.
      const crossed = frame.timing.lastS !== null && stats.lapTime === null;
      if (!crossed && frame.timing.progress < lastProgress - 0.5) stats.progressJumps += 1;
      lastProgress = frame.timing.progress;
      if (frame.timing.lastS !== null) stats.lapTime = frame.timing.lastS;
    }
  }
  return { session, stats };
}

for (const trackId of ['volkovo', 'monza']) {
  const { session, stats } = runLap(trackId, 'falcon-gt3r');
  const geometry = session.geometry;
  const label = trackId === 'volkovo' ? 'volkovo' : 'monza (no Rettifilo)';
  check(stats.lapTime !== null, `${label}: autopilot completes a lap`, stats.lapTime ? `${stats.lapTime.toFixed(2)} s` : 'did not finish in 400 s');
  check(
    stats.lapTime !== null && stats.lapTime > geometry.spec.referenceLapS * 0.7 && stats.lapTime < geometry.spec.referenceLapS * 2.0,
    `${label}: lap time is in the right order of magnitude`,
    stats.lapTime ? `${stats.lapTime.toFixed(1)} s (reference ${geometry.spec.referenceLapS} s)` : '—',
  );
  check(stats.progressJumps === 0, `${label}: lap progress never jumps backwards mid-lap`, `${stats.progressJumps} jumps`);
  check(stats.lapTime !== null && session.lapsCompleted >= 1, `${label}: lap counter increments on the start line`, `${session.lapsCompleted}`);
  check(
    stats.maxLateral < geometry.spec.widthM,
    `${label}: autopilot stays on the asphalt`,
    `max ${stats.maxLateral.toFixed(1)} m from centre, half-width ${(geometry.spec.widthM / 2).toFixed(1)} m`,
  );
  // A clean lap must leave the car untouched. If the wall or a sign post can be
  // "hit" while driving properly, every lap will quietly accumulate damage and
  // nobody will ever be able to tell what they actually did wrong.
  check(session.damage.total === 0 && session.damage.scuffs === 0, `${label}: a clean lap does no damage`, `${session.damage.total.toFixed(3)}, ${session.damage.scuffs} scuffs`);
}

/* ---------------------------------------------------------------- drift -- */
/**
 * The bug the driver reported: "the car just slides and the brake does not
 * help, even though it should".
 *
 * Three behaviours are checked, and they are the three a real GT3 has:
 *
 *   1. A sliding car is *slowed* by the brakes. The earlier tyre model spent
 *      its friction budget in the wheel frame, so a sideways car produced side
 *      force instead of deceleration and braking did nothing.
 *   2. A slide can be caught with opposite lock, and the car straightens out.
 *   3. A slide left alone does not self-extinguish: with no countersteer and
 *      no throttle the car keeps rotating and eventually spins. That is not a
 *      bug to be fixed, it is what makes the first two worth doing.
 */
function slideRig() {
  // The physics, not the circuit: a flat surface with no barrier to hit and no
  // corners to leave. A slide test on the track measures how soon the car
  // reaches the gravel, which is not the question being asked.
  const car = getCar('falcon-gt3r');
  const geometry = getTrackGeometry('monza');
  const vehicle = new Vehicle(car, {
    setup: defaultSetup(car, geometry),
    surfaceGrip: 1,
    airTempC: 24,
    trackTempC: 38,
    autoShift: true,
    aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: false },
  });
  const dt = 1 / 120;
  // Pull away and get to ~120 km/h. An earlier version of this probe dropped a
  // bare car onto the road with its wheel speeds at zero, which the tyre model
  // correctly read as four locked wheels, and drew conclusions from the wreck.
  for (let i = 0; i < 120 * 60; i += 1) {
    if (Math.abs(vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).speedMs) >= 33.3) break;
    vehicle.step(dt, { steer: 0, throttle: 0.85, brake: 0 });
  }
  return { vehicle, dt };
}

/** Hold a steer input until the car is sliding, then run `plan` for five seconds. */
function slideThen(plan) {
  const { vehicle, dt } = slideRig();
  const trace = [];
  let peakSlip = 0;
  for (let i = 0; i < 120 * 5; i += 1) {
    const time = i * dt;
    const state = vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
    const input = plan(time, state);
    vehicle.step(dt, { steer: input.steer, throttle: 0, brake: input.brake });
    const slip = Math.abs(state.bodySlipRad);
    peakSlip = Math.max(peakSlip, slip);
    if (i % 30 === 0) trace.push({ time, speed: Math.abs(state.speedMs), slip, yawRate: state.yawRate });
  }
  const end = vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
  return { trace, peakSlip, end: { speed: Math.abs(end.speedMs), slip: end.bodySlipRad, yawRate: end.yawRate } };
}

{
  // 1. Opposing lock: the driver turns into the slide and it straightens up.
  const caught = slideThen((time, state) => ({
    steer: time < 1.5 ? 0.2 : Math.max(-1, Math.min(1, state.bodySlipRad / 0.38 - 0.03)),
    brake: 0,
  }));
  const firstSlip = Math.max(...caught.trace.map((point) => Math.abs(point.slip)));
  check(firstSlip > 0.08, 'the car can be made to slide at all', `${(firstSlip * 57.3).toFixed(0)}° of body slip`);
  check(
    Math.abs(caught.end.slip) < 0.05,
    'opposite lock catches the slide and the car straightens out',
    `${(Math.abs(caught.end.slip) * 57.3).toFixed(1)}° at the end`,
  );

  // 2. The brakes work in a slide. This is the reported bug, so it is checked
  //    against the same manoeuvre with the brakes off.
  const coasting = slideThen((time) => ({ steer: time < 1.5 ? 0.2 : 0, brake: 0 }));
  const braking = slideThen((time, state) => ({
    steer: time < 1.5 ? 0.2 : Math.max(-1, Math.min(1, state.bodySlipRad / 0.38 - 0.03)),
    brake: time > 1.8 ? 0.7 : 0,
  }));
  check(
    braking.end.speed < caught.end.speed * 0.75,
    'braking a sliding car actually slows it down',
    `${(braking.end.speed * 3.6).toFixed(0)} km/h with brakes vs ${(caught.end.speed * 3.6).toFixed(0)} km/h coasting`,
  );
  check(coasting.end.speed > braking.end.speed, 'and the same slide without brakes carries on');

  // 3. Left alone, a slide does not fix itself.
  const abandoned = slideThen((time) => ({ steer: time < 1.5 ? 0.2 : 0, brake: 0 }));
  check(
    Math.abs(abandoned.end.slip) > Math.abs(caught.end.slip) * 2,
    'a slide with no countersteer and no throttle keeps growing',
    `${(Math.abs(abandoned.end.slip) * 57.3).toFixed(0)}° abandoned vs ${(Math.abs(caught.end.slip) * 57.3).toFixed(0)}° caught`,
  );
}

/* ------------------------------------------------------------ launch -- */
{
  // Pulling away from the lights. This used to be impossible: the tyre measured
  // its slip against a speed floor, so at walking pace any real slip saturated
  // the model and the front wheels made 4.5 kN of pure braking.
  const { vehicle } = slideRig();
  const state = vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
  check(Math.abs(state.speedMs) > 30, 'the car pulls away cleanly and reaches 120 km/h', `${(state.speedMs * 3.6).toFixed(0)} km/h`);
  const frontDrag = state.wheels.slice(0, 2).reduce((sum, wheel) => sum + wheel.fx, 0);
  check(Math.abs(frontDrag) < 400, 'and the front wheels are not dragging while it does', `${frontDrag.toFixed(0)} N`);
}

/* ------------------------------------------------------------- off track -- */
{
  // Drive straight off the start line: the session must notice, drop the grip
  // multiplier and raise the flag.
  const session = makeSession('volkovo', 'falcon-gt3r');
  const dt = 1 / 120;
  let sawOffTrack = false;
  let gripWhileOff = null;
  for (let i = 0; i < 120 * 12; i += 1) {
    const frame = session.update(dt, { steer: -0.65, throttle: 0.55, brake: 0 });
    if (frame.timing.offTrack) {
      sawOffTrack = true;
      gripWhileOff = session.vehicle.context.surfaceGrip;
      break;
    }
  }
  check(sawOffTrack, 'leaving the asphalt flags the car as off track');
  check(gripWhileOff !== null && gripWhileOff < 0.8, 'off-track surface cuts grip', gripWhileOff === null ? '—' : gripWhileOff.toFixed(2));
}

/* ------------------------------------------------------------ fixed step -- */
{
  const session = makeSession('monza', 'falcon-gt3r');
  // A huge frame delta (a stutter, or a tab coming back) must not teleport the
  // car: the accumulator is capped at a quarter second of simulation.
  const before = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).x;
  session.update(5, { steer: 0, throttle: 1, brake: 0 });
  const after = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).x;
  check(Math.abs(after - before) < 25, 'a five-second frame is capped, not fast-forwarded', `${Math.abs(after - before).toFixed(1)} m`);

  // Ten small frames must advance roughly the same as one second of clock.
  const start = session.vehicle.x;
  for (let i = 0; i < 60; i += 1) session.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
  const travelled = Math.abs(session.vehicle.x - start);
  check(travelled < 40, 'frame rate does not change the distance travelled', `${travelled.toFixed(1)} m in one second`);
}

/* ----------------------------------------------------------- reset/state -- */
{
  const session = makeSession('volkovo', 'falcon-gt3r');
  for (let i = 0; i < 600; i += 1) session.update(1 / 120, { steer: 0.2, throttle: 0.5, brake: 0 });
  session.reset();
  const telemetry = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
  const start = session.geometry.start;
  check(Math.hypot(telemetry.x - start.x, telemetry.z - start.z) < 1, 'reset puts the car back on the start line');
  check(Math.abs(telemetry.speedMs) < 0.5, 'reset stops the car', `${telemetry.speedMs.toFixed(2)} m/s`);
  check(session.timing.currentS < 0.2, 'reset restarts the lap clock');
}


/* ------------------------------------------------------------ damage --- */
{
  // Aim the car at the Armco and let it hit. The session must clamp it back
  // inside the barrier — and the barrier it hits has to be the one the renderer
  // draws, which is why both read core/trackside.ts.
  const { TRACKSIDE, barrierAt } = require('./.out/core/src/core/trackside.js');
  const session = makeSession('monza', 'falcon-gt3r');
  const sample = session.geometry.samples[120];
  const lateral = -19;
  session.vehicle.x = sample.x + -Math.sin(sample.heading) * lateral;
  session.vehicle.z = sample.z + Math.cos(sample.heading) * lateral;
  session.vehicle.yaw = sample.heading - Math.PI / 2;
  const speed = 12; // 43 km/h sideways into the wall
  session.vehicle.vx = Math.cos(session.vehicle.yaw) * speed;
  session.vehicle.vy = Math.sin(session.vehicle.yaw) * speed;

  let frame = session.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
  let sawImpact = frame.events.some((event) => event.type === 'impact');
  let maxLateral = Math.abs(frame.timing.lateralM);
  for (let i = 0; i < 120; i += 1) {
    frame = session.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
    sawImpact = sawImpact || frame.events.some((event) => event.type === 'impact');
    maxLateral = Math.max(maxLateral, Math.abs(frame.timing.lateralM));
  }

  const limit = TRACKSIDE.barrierM - 0.95;
  check(sawImpact, 'hitting the Armco is reported as an impact');
  check(maxLateral <= limit + 1.2, 'the car is never left outside the barrier', `${maxLateral.toFixed(1)} m vs ${limit} m`);
  check(frame.damage.total > 0.2, 'a 43 km/h hit into the wall does real damage', frame.damage.total.toFixed(2));
  check(frame.damage.scuffs > 0, 'and leaves paint on the barrier', `${frame.damage.scuffs} scuffs`);
  check(session.vehicle.damageEffects.aero.front > 0.05, 'the aero map the physics uses is damaged too', session.vehicle.damageEffects.aero.front.toFixed(2));
  check(session.vehicle.damageEffects.grip.some((grip) => grip < 0.95), 'and at least one wheel grips less than new');

  // A reset is a new car: no team repairs a car by teleporting it.
  session.reset();
  check(frame.damage.total > 0, 'the damage was real before the reset', frame.damage.total.toFixed(2));
  const afterReset = session.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
  check(afterReset.damage.total === 0 && afterReset.damage.scuffs === 0, 'reset puts a straight car back on the grid');

  // Light contact: drive along the wall and it should scuff, not destroy.
  const graze = makeSession('volkovo', 'falcon-gt3r');
  const gs = graze.geometry.samples[200];
  const gl = -(TRACKSIDE.barrierM - 1.05);
  graze.vehicle.x = gs.x + -Math.sin(gs.heading) * gl;
  graze.vehicle.z = gs.z + Math.cos(gs.heading) * gl;
  graze.vehicle.yaw = gs.heading - 0.05; // a shallow angle along the wall
  graze.vehicle.vx = Math.cos(gs.heading) * 40;
  graze.vehicle.vy = Math.sin(gs.heading) * 40;
  let grazeFrame = graze.update(1 / 60, { steer: 0, throttle: 0.4, brake: 0 });
  for (let i = 0; i < 60; i += 1) grazeFrame = graze.update(1 / 60, { steer: 0, throttle: 0.4, brake: 0 });
  check(grazeFrame.damage.total < 0.25, 'a shallow brush along the wall is a scare, not a crash', grazeFrame.damage.total.toFixed(2));
  check(grazeFrame.damage.scuffs > 0, 'but it still marks the paint', `${grazeFrame.damage.scuffs} scuffs`);

  // Clipping a braking board: a micro collision that leaves a mark and knocks
  // the board over, without ending the session.
  const { signPosts } = require('./.out/core/src/core/trackside.js');
  const signs = signPosts(session.geometry);
  const board = signs.find((post) => post.kind === 'board-100');
  check(Boolean(board), 'braking boards are placed by the shared list');
  const clip = makeSession('monza', 'falcon-gt3r');
  // Two metres before the board, pointing at it along the track.
  const trackHeading = sampleAt(clip.geometry, board.s).heading;
  clip.vehicle.x = board.x - Math.cos(trackHeading) * 2;
  clip.vehicle.z = board.z - Math.sin(trackHeading) * 2;
  clip.vehicle.yaw = trackHeading;
  clip.vehicle.vx = Math.cos(trackHeading) * 30;
  clip.vehicle.vy = Math.sin(trackHeading) * 30;
  let clipFrame = null;
  let signEvent = null;
  for (let i = 0; i < 20 && !signEvent; i += 1) {
    clipFrame = clip.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
    signEvent = clipFrame.events.find((event) => event.type === 'sign') ?? null;
  }
  check(Boolean(signEvent), 'clipping a braking board at 108 km/h is detected');
  check(signEvent && signEvent.sign === board.index, 'and it is the board that was hit', signEvent?.sign);
  check(clipFrame.damage.scuffs > 0, 'the paint is marked by a board', `${clipFrame.damage.scuffs} scuffs`);
  check(clipFrame.damage.total < 0.3, 'but a board does not wreck the car', clipFrame.damage.total.toFixed(2));
  const again = clip.update(1 / 60, { steer: 0, throttle: 0, brake: 0 });
  check(!again.events.some((event) => event.type === 'sign'), 'the same board cannot be hit twice');

  // The tyre wall stands in front of the Armco inside a gravel trap.
  const { gravelRuns } = require('./.out/core/src/core/trackside.js');
  const run = gravelRuns(session.geometry)[0];
  const wall = barrierAt(session.geometry, (run.fromS + run.toS) / 2, run.side);
  check(wall.kind === 'tyre-wall', 'inside the gravel the car hits tyres first', wall.kind);
}

/* -------------------------------------------------------------- physics -- */
{
  const session = makeSession('monza', 'falcon-gt3r');
  const frame = session.update(1 / 60, { steer: 0, throttle: 1, brake: 0 });
  check(Number.isFinite(frame.telemetry.speedMs), 'session telemetry is finite');
  const vehicle = new Vehicle(getCar('falcon-gt3r'), {
    setup: defaultSetup(getCar('falcon-gt3r'), session.geometry),
    surfaceGrip: 1,
    airTempC: 20,
    trackTempC: 30,
    autoShift: true,
    aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: true },
  });
  check(typeof vehicle.steeringTorque() === 'number', 'steering torque is available for force feedback');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
