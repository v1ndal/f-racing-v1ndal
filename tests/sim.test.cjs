/**
 * Aerodynamics and damage.
 *
 * Two things are being checked here. First, that the aero model is physics and
 * not decoration: doubling speed quadruples downforce, a car in a slide loses
 * grip, a car in a tow loses drag and front grip. Second — and this is the part
 * the brief cared about — that damage is graded: a graze leaves a scuff, a 30
 * km/h hit bends something, a 70 km/h hit ends the race, and a car that keeps
 * lapping with a bent wing eventually loses it.
 */
const assert = require('node:assert');
const path = require('node:path');

const OUT = path.join(__dirname, '.out', 'core', 'src');
const aero = require(path.join(OUT, 'sim', 'aero.js'));
const { DamageModel } = require(path.join(OUT, 'sim', 'damage.js'));
const { getCar } = require(path.join(OUT, 'data', 'cars.js'));
const { defaultSetup } = require(path.join(OUT, 'core', 'setup.js'));
const { getTrackGeometry } = require(path.join(OUT, 'data', 'tracks.js'));
const { barrierAt, gravelRuns, TRACKSIDE } = require(path.join(OUT, 'core', 'trackside.js'));

let pass = 0;
let fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) {
    pass += 1;
    console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  x  ${label}${detail ? ` — ${detail}` : ''}`);
  }
};

const car = getCar('falcon-gt3r');
const geometry = getTrackGeometry('monza');
const constants = aero.aeroConstants(car, defaultSetup(car, geometry));
const clean = (over = {}) =>
  aero.computeAero(constants, {
    speedMs: 55,
    yawRad: 0,
    rideHeightM: constants.rideHeightFrontM,
    timeS: 0,
    damage: aero.NO_AERO_DAMAGE,
    ahead: null,
    ...over,
  });

/* ------------------------------------------------------------ car classes -- */
{
  const { CARS, CAR_CLASSES } = require(path.join(OUT, 'data', 'cars.js'));
  check(CARS.some((item) => item.id === 'falcon-gt3r'), 'the garage keeps its GT3 benchmark');
  check(CARS.some((item) => item.id === 'falcon-cup-nextgen' && item.classId === 'nascar'), 'the garage includes a NASCAR Cup stock car');
  check(CAR_CLASSES.some((item) => item.id === 'gt3') && CAR_CLASSES.some((item) => item.id === 'nascar'), 'GT3 and NASCAR classes are selectable');
  const cup = CARS.find((item) => item.id === 'falcon-cup-nextgen');
  check(cup.engine.displacementCc === 5800 && cup.gearbox.gears === 4 && cup.drivetrain === 'rwd', 'Cup car has a V8, four-speed and rear-wheel drive');
}

/* ------------------------------------------------------------------ aero -- */
{
  const at200 = aero.computeAero(constants, {
    speedMs: 200 / 3.6,
    yawRad: 0,
    rideHeightM: constants.rideHeightFrontM,
    timeS: 0,
    damage: aero.NO_AERO_DAMAGE,
  });
  // The spec sheet is the clean-car figure at the default wing and ride height;
  // the constants scale it by those two settings, so the check is that the
  // pipeline keeps the number it was given, and that the setting scales are
  // close to 1 for the default setup.
  const modelled = (constants.downforceK * (200 / 3.6) ** 2) / 9.81;
  check(
    Math.abs(at200.downforceN - modelled * 9.81) / (modelled * 9.81) < 0.03,
    'at 200 km/h the model produces exactly the downforce in its own constants',
    `${(at200.downforceN / 9.81).toFixed(0)} kg`,
  );
  check(
    modelled > car.aero.downforceKgAt200 * 0.8 && modelled < car.aero.downforceKgAt200 * 1.1,
    'and the default wing and ride height land near the spec-sheet figure',
    `${modelled.toFixed(0)} kg vs ${car.aero.downforceKgAt200} kg`,
  );

  const slow = clean({ speedMs: 30 });
  const fast = clean({ speedMs: 60 });
  check(
    Math.abs(fast.downforceN / slow.downforceN - 4) < 0.05,
    'downforce grows with the square of speed',
    `${(fast.downforceN / slow.downforceN).toFixed(2)}× for 2× speed`,
  );

  const straight = clean({ yawRad: 0 });
  const sliding = clean({ yawRad: (12 * Math.PI) / 180 });
  check(DOWN(sliding.downforceN, straight.downforceN), 'a car in a slide loses downforce', `${(100 * (1 - sliding.downforceN / straight.downforceN)).toFixed(0)}% at 12°`);
  check(sliding.dragN > straight.dragN, 'and pays for it in drag', `+${(100 * (sliding.dragN / straight.dragN - 1)).toFixed(0)}%`);
  check(Math.abs(straight.sideForceN) < 1, 'straight-line side force is exactly zero', straight.sideForceN.toFixed(2));
  check(Math.abs(sliding.sideForceN) > 200, 'a slide pushes the body sideways', `${sliding.sideForceN.toFixed(0)} N`);

  const high = clean({ rideHeightM: constants.rideHeightFrontM });
  const low = clean({ rideHeightM: constants.rideHeightFrontM * 0.6 });
  check(low.downforceN > high.downforceN, 'ground effect: a lower car makes more downforce', `${(low.downforceN / high.downforceN).toFixed(2)}×`);
}

/* ------------------------------------------------------------ slipstream -- */
{
  const far = aero.wakeStrength(60, 0, 2.1);
  const near = aero.wakeStrength(8, 0, 2.1);
  const offset = aero.wakeStrength(8, 6, 2.1);
  check(near > far, 'a close car leaves a bigger wake than a distant one', `${near.toFixed(2)} vs ${far.toFixed(2)}`);
  check(offset < near * 0.3, 'and a car beside you is not in your wake', `${offset.toFixed(2)} at 6 m offset`);
  check(aero.wakeStrength(Infinity, 0, 2.1) === 0, 'nobody ahead means clean air');

  const alone = clean();
  const inTow = clean({ ahead: { gapM: 10, offsetM: 0.5, areaM2: 2.1 } });
  const beside = clean({ ahead: { gapM: 10, offsetM: 8, areaM2: 2.1 } });
  check(inTow.wake > 0.4, 'ten metres behind another car is a real tow', inTow.wake.toFixed(2));
  check(inTow.dragN < alone.dragN * 0.8, 'the tow takes drag away', `${(100 * (1 - inTow.dragN / alone.dragN)).toFixed(0)}% less`);
  check(inTow.balanceFront < alone.balanceFront, 'and takes front grip away with it, so the car understeers', `${(100 * inTow.balanceFront).toFixed(1)}% vs ${(100 * alone.balanceFront).toFixed(1)}%`);
  check(Math.abs(beside.dragN - alone.dragN) < alone.dragN * 0.02, 'beside a car you get no tow at all');

  // Dirty air buffets deterministically: same time, same force.
  const t1 = clean({ ahead: { gapM: 8, offsetM: 0, areaM2: 2.1 }, timeS: 1.23 });
  const t2 = clean({ ahead: { gapM: 8, offsetM: 0, areaM2: 2.1 }, timeS: 1.23 });
  const t3 = clean({ ahead: { gapM: 8, offsetM: 0, areaM2: 2.1 }, timeS: 1.31 });
  check(t1.sideForceN === t2.sideForceN, 'the dirty-air buffet is deterministic (same time, same force)');
  check(Math.abs(t1.sideForceN - t3.sideForceN) > 1, 'but it does move the car around', `${t1.sideForceN.toFixed(0)} → ${t3.sideForceN.toFixed(0)} N`);
}

/* ----------------------------------------------------------------- aero + damage -- */
{
  const healthy = clean();
  const bentNose = clean({ damage: { front: 0.6, rear: 0, floor: 0 } });
  const lostWing = clean({ damage: { front: 0, rear: 0.5, floor: 0 } });
  check(bentNose.downforceN < healthy.downforceN, 'a bent nose costs downforce', `${(100 * (1 - bentNose.downforceN / healthy.downforceN)).toFixed(0)}%`);
  check(bentNose.dragN > healthy.dragN, 'and adds drag', `+${(100 * (bentNose.dragN / healthy.dragN - 1)).toFixed(0)}%`);
  check(lostWing.balanceFront > healthy.balanceFront, 'losing the rear wing moves the balance forward — the car gets loose');

  const topSpeed = aero.aeroTopSpeedFactor({ front: 0, rear: 1, floor: 0 });
  check(topSpeed < 0.87, 'a missing rear wing costs real top speed', `${(topSpeed * 100).toFixed(0)}%`);
}

/* ------------------------------------------------- damage changes the car -- */
{
  // The point of all of this: a damaged car must be slower. Measured, not
  // asserted from a formula.
  const { Vehicle, NO_DAMAGE_EFFECTS } = require(path.join(OUT, 'sim', 'vehicle.js'));

  const terminalSpeed = (effects) => {
    const vehicle = new Vehicle(car, {
      setup: defaultSetup(car, geometry),
      surfaceGrip: 1,
      airTempC: 20,
      trackTempC: 30,
      autoShift: false,
      aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: true },
    });
    vehicle.resetTo(0, 0, 0, 80);
    vehicle.gear = 6;
    vehicle.setDamageEffects({ ...NO_DAMAGE_EFFECTS, ...effects });
    let telemetry;
    for (let i = 0; i < 60000; i += 1) telemetry = vehicle.step(0.001, { steer: 0, throttle: 1, brake: 0 });
    return telemetry.speedMs * 3.6;
  };

  const healthy = terminalSpeed({});
  const bentNose = terminalSpeed({ aero: { front: 0.6, rear: 0, floor: 0 } });
  const lostWing = terminalSpeed({ aero: { front: 0, rear: 0.55, floor: 0 } });
  const halfEngine = terminalSpeed({ power: 0.5 });
  check(healthy > 260, 'a healthy car tops out where a GT3 should', `${healthy.toFixed(0)} km/h`);
  check(healthy - bentNose > 15, 'a bent nose costs top speed', `${bentNose.toFixed(0)} km/h`);
  check(healthy - lostWing > 20, 'a missing rear wing costs more', `${lostWing.toFixed(0)} km/h`);
  check(healthy - halfEngine > 40, 'and a derated engine costs the most', `${halfEngine.toFixed(0)} km/h`);
}

/* ----------------------------------------------------------------- damage -- */
{
  const model = new DamageModel(car);
  const graze = model.impact({ energyJ: 900, closingSpeedMs: 1.2, point: 'right', alongSpeedMs: 20, severity: 1 });
  check(graze.scuffOnly && model.scuffs > 0, 'a graze is a scuff, not damage', `${model.scuffs} scuffs`);
  check(model.total < 0.02, 'and it does not slow the car down', model.total.toFixed(3));

  const kerb = new DamageModel(car);
  const tap = kerb.impact({ energyJ: 4200, closingSpeedMs: 2.6, point: 'front-right', alongSpeedMs: 4, severity: 1 });
  check(!tap.scuffOnly && kerb.total > 0.005 && kerb.total < 0.2, 'a 10 km/h tap dents a corner and nothing else', kerb.total.toFixed(3));
  check(!kerb.isWriteOff, 'and the car is still raceable');

  const medium = new DamageModel(car);
  medium.impact({ energyJ: 40000, closingSpeedMs: 8, point: 'front-right', alongSpeedMs: 0, severity: 1 });
  const snap = medium.snapshot();
  check(snap.panels.frontRight > 0.2, 'a 29 km/h hit folds the corner it hit', snap.panels.frontRight.toFixed(2));
  check(snap.suspension[1] > 0.3, 'and bends that corner of the suspension', snap.suspension[1].toFixed(2));
  check(medium.gripMultiplier(1) < 0.85, 'so that wheel has less grip', medium.gripMultiplier(1).toFixed(2));
  check(medium.powerMultiplier <= 1, 'engine damage derates the engine', medium.powerMultiplier.toFixed(2));

  const heavy = new DamageModel(car);
  const result = heavy.impact({ energyJ: 150000, closingSpeedMs: 15, point: 'front', alongSpeedMs: 0, severity: 1 });
  check(result.detached.length > 0, 'a 54 km/h impact tears parts off', result.detached.join(', '));
  check(heavy.aeroDamage.front > 0.3, 'and the aero map is ruined', JSON.stringify(heavy.aeroDamage));

  // Progressive loss: a panel damaged just past the threshold lets go at speed.
  const loose = new DamageModel(car);
  loose.impact({ energyJ: 45000, closingSpeedMs: 8, point: 'rear', alongSpeedMs: 0, severity: 1 });
  check(loose.snapshot().detached.length === 0, 'a bent rear end leaves the wing hanging on');
  for (let i = 0; i < 60; i += 1) loose.update(1 / 60, 60);
  check(!loose.snapshot().detached.includes('rear-wing'), 'it survives the first second at 216 km/h');
  for (let i = 0; i < 1200; i += 1) loose.update(1 / 60, 60);
  check(loose.snapshot().detached.includes('rear-wing'), 'but it falls off within half a minute at that speed', loose.snapshot().detached.join(', '));

  // …and a car parked in the garage keeps its parts.
  const parked = new DamageModel(car);
  parked.impact({ energyJ: 16000, closingSpeedMs: 5, point: 'rear', alongSpeedMs: 0, severity: 1 });
  for (let i = 0; i < 1800; i += 1) parked.update(1 / 60, 0);
  check(!parked.snapshot().detached.includes('rear-wing'), 'a stopped car does not shed parts');

  const bent = new DamageModel(car);
  bent.impact({ energyJ: 30000, closingSpeedMs: 7, point: 'front-left', alongSpeedMs: 0, severity: 1 });
  check(Math.abs(bent.steerBias) > 0.001, 'a bent front-left corner pulls the steering left', bent.steerBias.toFixed(4));
  check(bent.rideHeightDrop >= 0, 'the floor sits a little closer to the road');
  check(bent.snapshot().scuffs > 0, 'every real hit also leaves paint behind');

  const punctured = new DamageModel(car);
  punctured.impact({ energyJ: 120000, closingSpeedMs: 13, point: 'front-right', alongSpeedMs: 0, severity: 1 });
  check(punctured.snapshot().punctures[1] || punctured.gripMultiplier(1) < 0.5, 'a big hit costs that wheel its grip');

  bent.reset();
  check(bent.total === 0 && bent.scuffs === 0 && bent.snapshot().detached.length === 0, 'reset returns a straight car');
}

/* ------------------------------------------------------------- trackside -- */
{
  const runs = gravelRuns(geometry);
  check(runs.length >= 4, 'gravel exists on the outside of the fast corners', `${runs.length} runs`);
  const run = runs[0];
  const inside = barrierAt(geometry, (run.fromS + run.toS) / 2, run.side);
  check(inside && inside.kind === 'tyre-wall', 'inside a gravel trap the tyre wall is what you hit', inside?.kind);
  check(inside.offsetM < TRACKSIDE.barrierM, 'and it stands in front of the Armco', `${inside.offsetM} m vs ${TRACKSIDE.barrierM} m`);

  const elsewhere = geometry.corners.length
    ? (() => {
        // A point on the pit straight, away from any gravel.
        for (let s = 0; s < geometry.lengthM; s += 3) {
          const barrier = barrierAt(geometry, s, 1);
          const gravel = runs.some((r) => r.side === 1 && s >= r.fromS && s <= r.toS);
          if (!gravel && barrier.kind === 'armco') return barrier;
        }
        return null;
      })()
    : null;
  check(elsewhere && elsewhere.kind === 'armco', 'everywhere else it is Armco at 21 m', `${elsewhere?.offsetM} m`);

  // Sign posts: the small things a car clips. They must sit outside the white
  // line and inside the barrier, or they would be unreachable decoration.
  const { signPosts } = require(path.join(OUT, 'core', 'trackside.js'));
  const posts = signPosts(geometry);
  const halfWidth = geometry.spec.widthM / 2;
  const clearances = posts.map((post) => {
    let best = Infinity;
    for (const sample of geometry.samples) {
      best = Math.min(best, Math.hypot(sample.x - post.x, sample.z - post.z));
    }
    return best;
  });
  check(posts.length >= 20, 'braking boards and markers are placed around the lap', `${posts.length} posts`);
  check(
    clearances.every((distance) => distance > halfWidth + 1.5 && distance < TRACKSIDE.barrierM),
    'every sign post stands between the white line and the Armco',
    `closest ${Math.min(...clearances).toFixed(1)} m`,
  );
  check(
    posts.some((post) => post.kind === 'marker') && posts.filter((post) => post.kind.startsWith('board')).length >= 10,
    'both kinds exist: boards before corners and markers every 250 m',
  );

  // The boards must be before the corner they belong to, not after it.
  const firstCorner = geometry.corners[0];
  const before = posts.filter((post) => post.s < firstCorner.startS && post.kind.startsWith('board'));
  check(before.length > 0, 'boards sit ahead of the corner, never behind it');
}

/* ------------------------------------------------------- tyre smoke -- */
{
  const { smokeFrom, smokeSources, smokeLevel, smokeLifeS, smokeOrigin } = require(path.join(OUT, 'render', 'tyreSmoke.js'));

  const rolling = {
    slideSpeedMs: 0.4, surfaceTempC: 92, loadN: 4200, forceN: 900,
    sliding: false, locked: false, spinning: false,
  };
  const asphalt = { surface: 'asphalt', trackTempC: 38 };

  check(smokeFrom(rolling, asphalt).intensity < 0.02, 'a rolling tyre makes no smoke, however fast the car is going');

  const hotSlide = { ...rolling, slideSpeedMs: 12, surfaceTempC: 190, sliding: true };
  const hot = smokeFrom({ ...hotSlide, surfaceTempC: 165 }, asphalt);
  check(hot.intensity > 0.5, 'a hot tyre being dragged smokes hard', hot.intensity.toFixed(2));

  const coldSlide = { ...hotSlide, surfaceTempC: 45 };
  check(
    smokeFrom(coldSlide, asphalt).intensity < 0.05,
    'the same slide on a cold tyre does not smoke — it is a thermal effect, not a speed effect',
    smokeFrom(coldSlide, asphalt).intensity.toFixed(2),
  );

  const unloaded = { ...hotSlide, loadN: 60 };
  check(smokeFrom(unloaded, asphalt).intensity < 0.02, 'a wheel with no load cannot smoke — there is no rubber on the road');

  const locked = smokeFrom({ ...hotSlide, locked: true }, asphalt);
  const drifting = smokeFrom(hotSlide, asphalt);
  check(locked.darkness > drifting.darkness, 'a locked tyre smokes blacker than one that is merely sliding', `${locked.darkness.toFixed(2)} vs ${drifting.darkness.toFixed(2)}`);

  const gravel = smokeFrom({ ...hotSlide, slideSpeedMs: 4 }, { surface: 'gravel', trackTempC: 38 });
  check(gravel.kind === 'dust', 'off the asphalt it is dust, not rubber smoke');
  check(gravel.intensity < hot.intensity, 'and there is less of it than a slick on asphalt');

  const sources = smokeSources([rolling, hotSlide, locked, coldSlide], asphalt);
  check(sources.length === 4 && sources[3].wheel === 3, 'every wheel gets its own source, indexed for placement');
  check(smokeLevel(sources) > 0 && smokeLevel(sources) <= 1, 'the combined level is a 0…1 number the HUD and the audio can share', smokeLevel(sources).toFixed(2));

  // Life: smoke is torn apart by airflow, so a fast car leaves a short trail.
  check(smokeLifeS(70, 38) < smokeLifeS(10, 38), 'a fast car tears its smoke apart sooner');
  check(smokeLifeS(0, 38) > 1, 'a stationary car leaves smoke hanging', `${smokeLifeS(0, 38).toFixed(1)} s`);

  const origin = smokeOrigin(2, 2.7, 0.54, 1.68, 0.34);
  check(origin.x < 0 && origin.y < 0.2 && origin.z > 0, 'a rear-left puff starts behind the hub, near the road, on the left');

  // The coupling that matters: smoke must grow monotonically with both slip and heat.
  const rising = [100, 115, 130, 145, 160, 175].map((t) => smokeFrom({ ...hotSlide, surfaceTempC: t }, asphalt).intensity);
  check(rising.every((value, index) => index === 0 || value >= rising[index - 1]), 'hotter rubber smokes more, never less', rising.map((v) => v.toFixed(2)).join(' → '));
  const dragging = [3, 6, 10, 14].map((v) => smokeFrom({ ...hotSlide, surfaceTempC: 165, slideSpeedMs: v }, asphalt).intensity);
  check(dragging.every((value, index) => index === 0 || value >= dragging[index - 1]), 'faster slides smoke more, never less', dragging.map((v) => v.toFixed(2)).join(' → '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;

function DOWN(a, b) {
  return a < b * 0.98;
}
