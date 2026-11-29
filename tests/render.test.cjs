/**
 * Track-mesh checks.
 *
 * These exist because of a bug that cost a whole playtest: every ribbon the
 * drive scene draws — asphalt, run-off, white edge lines — was wound face down.
 * Three.js culls back faces, so none of it rendered. The circuit was invisible:
 * you looked over the car and saw nothing but grass, and there was no error
 * anywhere, because from WebGL's point of view everything was working.
 *
 * So: every horizontal surface must face *up*, and it must contain no NaN (a
 * single NaN vertex silently kills a whole mesh the same way).
 */
const THREE = require('three');
const { buildKerbGeometry, buildChequerGeometry, buildTerrainGeometry, buildTrackRibbon, kerbRuns } = require('./.out/core/src/render/trackMesh.js');
const { getTrackGeometry } = require('./.out/core/src/data/tracks.js');
const { ChaseCamera } = require('./.out/core/src/render/chaseCamera.js');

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

/**
 * Classify every triangle by the way it faces. A track surface is horizontal,
 * so "up" and "down" are the only two meaningful answers; anything else means
 * the ribbon is twisted.
 */
function facing(geometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  let up = 0;
  let down = 0;
  let sideways = 0;
  let nan = 0;
  for (let t = 0; t < count; t += 3) {
    const i0 = index ? index.getX(t) : t;
    const i1 = index ? index.getX(t + 1) : t + 1;
    const i2 = index ? index.getX(t + 2) : t + 2;
    const ax = position.getX(i0), ay = position.getY(i0), az = position.getZ(i0);
    const bx = position.getX(i1), by = position.getY(i1), bz = position.getZ(i1);
    const cx = position.getX(i2), cy = position.getY(i2), cz = position.getZ(i2);
    if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) {
      nan += 1;
      continue;
    }
    // Same convention as THREE.BufferGeometry.computeVertexNormals.
    const cbx = cx - bx, cby = cy - by, cbz = cz - bz;
    const abx = ax - bx, aby = ay - by, abz = az - bz;
    const ny = cbz * abx - cbx * abz;
    const magnitude = Math.hypot(cby * abz - cbz * aby, ny, cbx * aby - cby * abx);
    if (magnitude < 1e-9) continue;
    const normalY = ny / magnitude;
    if (normalY > 0.1) up += 1;
    else if (normalY < -0.1) down += 1;
    else sideways += 1;
  }
  return { up, down, sideways, nan, triangles: Math.floor(count / 3) };
}

/* --------------------------------------------------------------- ribbons -- */
for (const trackId of ['monza', 'volkovo']) {
  const geometry = getTrackGeometry(trackId);
  const width = geometry.spec.widthM;
  const surfaces = {
    asphalt: buildTrackRibbon(geometry, { widthM: width, liftM: 0.05 }),
    'run-off left': buildTrackRibbon(geometry, { widthM: 8, offsetM: -(width / 2 + 6.2), liftM: 0.015 }),
    'run-off right': buildTrackRibbon(geometry, { widthM: 8, offsetM: width / 2 + 6.2, liftM: 0.015 }),
    'edge line left': buildTrackRibbon(geometry, { widthM: 0.34, offsetM: width / 2 - 0.34, liftM: 0.062 }),
    'edge line right': buildTrackRibbon(geometry, { widthM: 0.34, offsetM: -(width / 2 - 0.34), liftM: 0.062 }),
    kerbs: buildKerbGeometry(geometry, width),
    'start line': buildChequerGeometry(geometry, { widthM: width }),
  };

  for (const [name, surface] of Object.entries(surfaces)) {
    const result = facing(surface);
    check(
      result.triangles > 0 && result.down === 0 && result.sideways === 0 && result.nan === 0,
      `${trackId}: ${name} faces the sky`,
      `${result.up}/${result.triangles} up, ${result.down} down, ${result.sideways} sideways, ${result.nan} NaN`,
    );
  }
}

/* -------------------------------------------------------------- terrain -- */
{
  /*
   * This suite exists for the third and worst version of the invisible circuit.
   *
   * Round one: every ribbon was wound face down. Round two: the ground was a
   * heightfield plus a separate huge FLAT plane at its average height — and
   * 38–49 % of every lap lies below that average (up to 34 m on the old hilly circuits),
   * so from above the plane was an opaque green sheet over half the circuit,
   * and dropping the camera under it made the world reappear. That is exactly
   * what "видно только снизу" describes.
   *
   * The invariant: the ground is ONE continuous surface, it starts at the edge
   * of the road and reaches the horizon, and nothing in it is ever above the
   * asphalt. The last part is checked by raycasting from above the road, which
   * sees any surface passing over it — a flat plane included.
   */
  let elevationBudget = 0;
  for (const trackId of ['monza', 'volkovo']) {
    const geometry = getTrackGeometry(trackId);
    const terrain = buildTerrainGeometry(geometry);
    elevationBudget += terrain.getAttribute('position').count;

    const result = facing(terrain);
    check(
      result.down === 0 && result.sideways === 0 && result.nan === 0,
      `${trackId}: the ground faces the sky`,
      `${result.up}/${result.triangles} up, ${result.down} down, ${result.nan} NaN`,
    );

    // It has to reach far enough that the horizon is ground, not sky, and be
    // one surface rather than a patch with a seam.
    const position = terrain.getAttribute('position');
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < position.count; i++) {
      minX = Math.min(minX, position.getX(i));
      maxX = Math.max(maxX, position.getX(i));
      minZ = Math.min(minZ, position.getZ(i));
      maxZ = Math.max(maxZ, position.getZ(i));
    }
    const reach = Math.min(maxX - minX, maxZ - minZ) / 2;
    check(reach > 2000, `${trackId}: the ground reaches the horizon`, `${(reach / 1000).toFixed(1)} km each way`);

    const mesh = new THREE.Mesh(terrain);
    const raycaster = new THREE.Raycaster();
    const asphalt = buildTrackRibbon(geometry, { widthM: geometry.spec.widthM, liftM: 0.05 }).getAttribute('position');

    // Nothing may pass over the road. Cast down from 120 m up, which catches
    // the asphalt itself as well as any stray plane above it.
    let buried = 0;
    let checkedPoints = 0;
    let worst = 0;
    for (let i = 0; i < asphalt.count; i += 61) {
      const x = asphalt.getX(i);
      const roadY = asphalt.getY(i);
      const z = asphalt.getZ(i);
      raycaster.set(new THREE.Vector3(x, roadY + 120, z), new THREE.Vector3(0, -1, 0));
      const hit = raycaster.intersectObject(mesh, false)[0];
      checkedPoints += 1;
      if (hit && hit.point.y > roadY - 0.02) {
        buried += 1;
        worst = Math.max(worst, hit.point.y - roadY);
      }
    }
    check(buried === 0, `${trackId}: no ground above the road, so no green sheet`, `${buried}/${checkedPoints} points, worst +${worst.toFixed(2)} m`);

    // And from the driver's eye the road ahead must be visible: a terrain
    // surface between the camera and the next corner is the same bug seen from
    // the inside.
    const step = geometry.samples[1].s - geometry.samples[0].s;
    const at = (s) => geometry.samples[Math.round((((s % geometry.lengthM) + geometry.lengthM) % geometry.lengthM) / step) % geometry.samples.length];
    let hidden = 0;
    let sampled = 0;
    for (let s = 0; s < geometry.lengthM; s += 120) {
      const car = at(s);
      const camera = new THREE.Vector3(
        car.x - Math.cos(car.heading) * 6.6,
        car.elevationM + 2.75,
        -car.z + Math.sin(car.heading) * 6.6,
      );
      let occluded = 0;
      for (const ahead of [40, 70, 100]) {
        const target = at(s + ahead);
        const point = new THREE.Vector3(target.x, target.elevationM + 0.1, -target.z);
        const direction = point.clone().sub(camera);
        const length = direction.length();
        raycaster.set(camera, direction.normalize());
        raycaster.far = length - 1;
        if (raycaster.intersectObject(mesh, false)[0]) occluded += 1;
      }
      sampled += 1;
      if (occluded >= 2) hidden += 1;
    }
    check(hidden === 0, `${trackId}: the road ahead is visible from the driving camera`, `${hidden}/${sampled} points blocked`);
  }
  check(elevationBudget < 120000, 'the ground stays cheap enough to load instantly', `${elevationBudget} vertices for two circuits`);
}

/* ------------------------------------------------------------ tyre smoke -- */
{
  // The particle system drawn behind the car, exercised through a real drive:
  // no smoke while cruising, smoke when the rears are cooked in a slide, and
  // the puffs must actually go somewhere instead of piling up on the patch.
  const { SmokeSystem } = require('./.out/core/src/render/tyreSmoke.js');
  const { DriveSession } = require('./.out/core/src/game/driveSession.js');
  const { getCar } = require('./.out/core/src/data/cars.js');
  const { defaultSetup } = require('./.out/core/src/core/setup.js');
  const { smokeSources } = require('./.out/core/src/render/tyreSmoke.js');

  const carSpec = getCar('falcon-gt3r');
  const track = getTrackGeometry('volkovo');
  const session = new DriveSession({
    car: carSpec,
    geometry: track,
    totalLaps: 0,
    context: {
      setup: defaultSetup(carSpec, track),
      surfaceGrip: 1,
      airTempC: 24,
      trackTempC: 38,
      autoShift: true,
      aids: { antiLockBrakes: true, tractionControl: true, stabilityControl: false },
    },
  });
  const dt = 1 / 120;
  const system = new SmokeSystem();
  const geometry = { wheelbaseM: 2.7, frontFraction: 0.54, trackWidthM: 1.68, radiusM: 0.34 };
  const sourcesAt = () =>
    smokeSources(
      session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).wheels.map((wheel) => ({
        slideSpeedMs: wheel.slideSpeedMs,
        surfaceTempC: wheel.surfaceTempC,
        loadN: wheel.loadN,
        forceN: Math.hypot(wheel.fx, wheel.fy),
        sliding: true,
        locked: wheel.locked,
        spinning: wheel.spinning,
      })),
      { surface: 'asphalt', trackTempC: 38 },
    );
  const carState = () => {
    const t = session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 });
    return { x: t.x, y: 0, z: t.z, yaw: t.yaw, speedMs: t.speedMs };
  };

  // 1. Cruising: get to 120 km/h in a straight line. Nothing should smoke.
  for (let i = 0; i < 120 * 40; i += 1) {
    const speed = Math.abs(session.vehicle.telemetry({ steer: 0, throttle: 0, brake: 0 }).speedMs);
    if (speed > 33) break;
    session.update(dt, { steer: 0, throttle: 0.85, brake: 0 });
    system.update(sourcesAt(), carState(), geometry, 38, dt, () => 0.5);
  }
  check(system.liveCount === 0, 'a car at 120 km/h in a straight line makes no smoke at all', `${system.liveCount} puffs`);

  // 2. Power slide: hold the lock on with the throttle down.
  for (let i = 0; i < 120 * 5; i += 1) {
    session.update(dt, { steer: 0.35, throttle: 1, brake: 0 });
    system.update(sourcesAt(), carState(), geometry, 38, dt, () => 0.5);
  }
  const intensity = Math.max(...system.intensity);
  check(intensity > 0.3, 'a power slide lights the rear tyres up', `peak ${intensity.toFixed(2)}`);
  check(system.liveCount > 4, 'and it actually puts particles in the air', `${system.liveCount} live puffs`);

  // 3. The puffs must trail behind and rise, not sit on the tyre.
  const alive = system.puffs.filter((puff) => puff.alive);
  const heights = alive.map((puff) => puff.y);
  check(Math.max(...heights) > 0.4, 'the smoke rises off the road', `up to ${Math.max(...heights).toFixed(1)} m`);
  const shown = alive.filter((puff) => puff.wheel >= 2).length;
  check(shown > alive.length * 0.5, 'most of it comes from the driven wheels', `${shown}/${alive.length} rear puffs`);

  // 4. Off the throttle the smoke stops being made and then clears away.
  for (let i = 0; i < 120 * 2; i += 1) {
    session.update(dt, { steer: 0, throttle: 0, brake: 1 });
    system.update(sourcesAt(), carState(), geometry, 38, dt, () => 0.5);
  }
  const before = system.liveCount;
  for (let i = 0; i < 120 * 8; i += 1) {
    session.update(dt, { steer: 0, throttle: 0, brake: 1 });
    system.update(sourcesAt(), carState(), geometry, 38, dt, () => 0.5);
  }
  check(system.liveCount < Math.max(1, before), 'smoke fades out once the tyre stops sliding', `${before} → ${system.liveCount} puffs`);

  // 5. The pool has to be big enough that a settled plume is not made of puffs
  //    recycled while still visible: at 22/s per wheel over a ~3 s life, a
  //    third of the plume used to vanish the instant a puff was re-used.
  {
    const steady = new SmokeSystem();
    const hot = smokeSources(
      [0, 1, 2, 3].map((wheel) => ({
        slideSpeedMs: 15,
        surfaceTempC: 165,
        loadN: 3800,
        forceN: 4200,
        sliding: true,
        locked: false,
        spinning: wheel >= 2,
      })),
      { surface: 'asphalt', trackTempC: 38 },
    );
    let recycled = 0;
    let cursorSeen = 0;
    for (let i = 0; i < 120 * 6; i += 1) {
      const before = steady.puffs.filter((puff) => puff.alive).length;
      steady.update(hot, { x: 0, y: 0, z: 0, yaw: 0, speedMs: 16 }, geometry, 38, 1 / 120, () => 0.5);
      const after = steady.puffs.filter((puff) => puff.alive).length;
      // A drop in the live count means a puff died, which is fine; what is not
      // fine is the count being pinned at the pool size.
      cursorSeen = Math.max(cursorSeen, after);
      if (after < before) recycled += 1;
    }
    check(cursorSeen < steady.puffs.length, 'a settled plume does not saturate the pool', `${cursorSeen}/${steady.puffs.length} puffs live`);
    check(steady.puffs.length >= 120, 'the pool holds a whole plume', `${steady.puffs.length} puffs`);
    check(recycled > 0, 'and puffs still expire normally', `${recycled} frames with a death`);
  }

  // 6. Alpha for the renderer: a dead puff must contribute nothing, and a live
  //    one must be dense enough to see — this is what the instanced shader uses.
  {
    const { SMOKE_DENSITY } = require('./.out/core/src/render/tyreSmoke.js');
    const live = { ...system.puffs[0], alive: true, ageS: 0, lifeS: 2 };
    const dead = { ...live, alive: false };
    check(SmokeSystem.instanceAlpha(dead) === 0, 'a dead puff draws nothing', 'alpha 0');
    check(Math.abs(SmokeSystem.instanceAlpha(live) - SMOKE_DENSITY) < 1e-9, 'a fresh puff is drawn at full density', `alpha ${SmokeSystem.instanceAlpha(live)}`);
  }

  // 7. A puff ages predictably: it grows and fades, and dies on schedule.
  const puff = { ...system.puffs[0], ageS: 0, lifeS: 2, sizeM: 0.5, growth: 2, alive: true };
  const sizeAtBirth = SmokeSystem.sizeAt(puff);
  const sizeAtHalf = SmokeSystem.sizeAt({ ...puff, ageS: 1 });
  check(sizeAtHalf > sizeAtBirth * 1.5, 'a puff grows as it ages', `${sizeAtBirth.toFixed(2)} → ${sizeAtHalf.toFixed(2)} m`);
  check(SmokeSystem.opacityAt({ ...puff, ageS: 1 }) < 0.5, 'and fades as it grows');
  check(SmokeSystem.opacityAt({ ...puff, ageS: 2 }) === 0, 'and is invisible at the end of its life');
}

/* --------------------------------------------------------- chase camera -- */
{
  // The bug this exists for: the camera began at the world origin and
  // interpolated towards the car, so the start of a session was a flight over
  // grass with no road in view. It must be on the car from the very first frame.
  const car = { x: -335, z: 730, yaw: 0.4, elevationM: 4, speedMs: 0 };
  const camera = new ChaseCamera();
  camera.update(car, 1 / 60);
  const dx = camera.position.x - car.x;
  const dz = camera.position.z - car.z;
  const behind = Math.hypot(dx, dz);
  check(
    behind > 5 && behind < 9,
    'the chase camera starts on the car, not at the world origin',
    `${behind.toFixed(1)} m behind, at (${camera.position.x.toFixed(0)}, ${camera.position.y.toFixed(0)}, ${camera.position.z.toFixed(0)})`,
  );
  check(Math.abs(camera.position.y - (car.elevationM + ChaseCamera.MIN_HEIGHT_M)) < 0.5, 'the camera sits just above the road', `${camera.position.y.toFixed(1)} m, road ${car.elevationM} m`);
  check(Math.abs(camera.yaw - car.yaw) < 1e-6, 'the camera starts pointing the way the car does');

  // Reset teleports the car back to the start line: the camera must follow
  // instantly instead of flying across the circuit.
  const far = { x: 400, z: -200, yaw: 2.1, elevationM: -3, speedMs: 0 };
  camera.update(far, 1 / 60);
  const jump = Math.hypot(camera.position.x - far.x, camera.position.z - far.z);
  check(jump > 5 && jump < 9, 'a reset snaps the camera back to the car', `${jump.toFixed(1)} m behind`);
  check(Math.abs(camera.position.y - (far.elevationM + ChaseCamera.MIN_HEIGHT_M)) < 0.5, 'the camera follows the road height after a reset');

  // Normal driving must not snap: the camera lags the car's heading.
  const camera2 = new ChaseCamera();
  camera2.update({ x: 0, z: 0, yaw: 0, elevationM: 0, speedMs: 40 }, 1 / 60);
  const before = camera2.yaw;
  camera2.update({ x: 0, z: 0, yaw: 0.5, elevationM: 0, speedMs: 40 }, 1 / 60);
  check(camera2.yaw > before && camera2.yaw < 0.5, 'the camera eases towards the car heading instead of snapping', `${camera2.yaw.toFixed(3)} of 0.5 rad`);

  // Higher speed pulls the camera back, which is what sells speed.
  const slow = new ChaseCamera();
  slow.update({ x: 0, z: 0, yaw: 0, elevationM: 0, speedMs: 0 }, 1 / 60);
  const fast = new ChaseCamera();
  fast.update({ x: 0, z: 0, yaw: 0, elevationM: 0, speedMs: 80 }, 1 / 60);
  // Heading zero means "along +x", so the gap behind the car is on the x axis.
  const gapSlow = Math.abs(slow.position.x);
  const gapFast = Math.abs(fast.position.x);
  check(gapFast > gapSlow, 'the camera pulls back with speed', `${gapSlow.toFixed(1)} m → ${gapFast.toFixed(1)} m behind`);
}


/* ------------------------------------------------------- trackside detail -- */
{
  /*
   * The circuits must look like circuits, not like a road painted on a field.
   * These checks are structural rather than aesthetic: they prove every piece of
   * furniture exists, sits outside the racing surface, and stands on the ground
   * the terrain actually has. A grandstand hovering two metres over the grass is
   * exactly the class of bug this suite exists to catch.
   */
  const {
    buildTrackDressing,
    buildBarrierGeometry,
  } = require('./.out/core/src/render/trackDressing.js');
  const { prepareTerrain, terrainHeightAt, toRenderZ } = require('./.out/core/src/render/trackMesh.js');

  /** Distance from a world point to the nearest centreline sample. */
  const distanceToTrack = (geometry, x, z) => {
    let best = Infinity;
    for (const sample of geometry.samples) {
      const dx = sample.x - x;
      const dz = sample.z - z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  };

  /** Every instance of an instanced mesh, as world positions. */
  const instances = (mesh) => {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const out = [];
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      out.push(position.clone());
    }
    return out;
  };

  for (const trackId of ['monza', 'volkovo']) {
    const geometry = getTrackGeometry(trackId);
    const field = prepareTerrain(geometry);
    const halfWidth = geometry.spec.widthM / 2;
    const started = Date.now();
    const { group, counts } = buildTrackDressing(geometry);
    const buildMs = Date.now() - started;

    const instanced = [];
    group.traverse((object) => {
      if (object.isInstancedMesh) instanced.push(object);
    });
    const rails = [];
    group.traverse((object) => {
      if (object.isMesh && object.name === 'armco-rail') rails.push(object);
    });

    check(
      counts.gravelTraps >= 4,
      `${trackId}: gravel traps on the outside of the fast corners`,
      `${counts.gravelTraps} traps`,
    );
    check(
      rails.length === 2 && counts.barrierMeters === Math.round(geometry.lengthM * 2),
      `${trackId}: Armco runs the whole lap on both sides`,
      `${(counts.barrierMeters / 1000).toFixed(2)} km`,
    );
    check(counts.marshalPosts >= 12, `${trackId}: marshal posts around the lap`, `${counts.marshalPosts} posts`);
    check(counts.grandstands === 2, `${trackId}: grandstands at the start and at the fastest corner`, `${counts.grandstands}`);
    check(counts.pitBuildings >= 5, `${trackId}: a pit lane with garages`, `${counts.pitBuildings} buildings`);
    check(counts.pitWallPanels >= 20, `${trackId}: a pit wall separates the lane from the track`, `${counts.pitWallPanels} panels`);
    check(counts.trees >= 150, `${trackId}: trees fill the horizon`, `${counts.trees} trees`);
    check(counts.tyreStacks >= 100, `${trackId}: tyre walls back the gravel traps`, `${counts.tyreStacks} tyres`);
    check(counts.gantryLights === 5, `${trackId}: start gantry with five lights`);
    check(instanced.length <= 16, `${trackId}: the dressing fits in a handful of draw calls`, `${instanced.length} instanced meshes`);
    check(buildMs < 2500, `${trackId}: dressing builds quickly`, `${buildMs} ms`);

    // Nothing may stand on the racing surface. Ten metres out is the run-off;
    // every piece of furniture is beyond it.
    const offRoad = (position, minimum) => distanceToTrack(geometry, position.x, -position.z) > minimum;
    let onRoad = 0;
    for (const mesh of instanced) {
      for (const position of instances(mesh)) {
        if (mesh.name === 'start-lights' || mesh.name === 'gantry') continue;
        if (!offRoad(position, halfWidth + 2)) onRoad += 1;
      }
    }
    check(onRoad === 0, `${trackId}: no furniture stands on the asphalt`, `${onRoad} offending instances`);

    // Gravel traps must be off the racing line too, and must face up like the
    // road does (a face-down trap is invisible and looks like grass).
    let gravelOnRoad = 0;
    let gravelDown = 0;
    let gravelVertices = 0;
    group.traverse((object) => {
      if (!(object.isMesh) || object.name !== 'gravel-trap') return;
      const attribute = object.geometry.getAttribute('position');
      const index = object.geometry.getIndex();
      for (let i = 0; i < attribute.count; i++) {
        gravelVertices += 1;
        if (distanceToTrack(geometry, attribute.getX(i), -attribute.getZ(i)) < halfWidth + 8) gravelOnRoad += 1;
      }
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      const ab = new THREE.Vector3(), ac = new THREE.Vector3();
      for (let i = 0; index && i < index.count; i += 3) {
        a.fromBufferAttribute(attribute, index.getX(i));
        b.fromBufferAttribute(attribute, index.getX(i + 1));
        c.fromBufferAttribute(attribute, index.getX(i + 2));
        const normal = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize();
        if (normal.y <= 0) gravelDown += 1;
      }
    });
    check(gravelVertices > 300, `${trackId}: gravel has real geometry`, `${gravelVertices} vertices`);
    check(gravelOnRoad === 0, `${trackId}: gravel traps sit outside the asphalt`, `${gravelOnRoad} vertices on the road`);
    check(gravelDown === 0, `${trackId}: gravel traps face up`);

    // The Armco bottom edge follows the ground, not the road: if it followed the
    // road it would float where the terrain dips away from the track.
    const rail = rails[0];
    const railPosition = rail.geometry.getAttribute('position');
    let worstFloat = 0;
    for (let i = 0; i < railPosition.count; i += 2) {
      const x = railPosition.getX(i);
      const z = -railPosition.getZ(i);
      const expected = terrainHeightAt(field, x, z);
      worstFloat = Math.max(worstFloat, Math.abs(railPosition.getY(i) - expected));
    }
    check(worstFloat < 0.02, `${trackId}: the Armco stands on the ground`, `worst gap ${worstFloat.toFixed(3)} m`);

    // Grandstands are the biggest object on the site; their instances must be
    // behind the barrier and must not be buried.
    const standMesh = instanced.find((mesh) => mesh.name === 'grandstand');
    const standPositions = instances(standMesh);
    const standMin = Math.min(...standPositions.map((position) => distanceToTrack(geometry, position.x, -position.z)));
    check(standMin > halfWidth + 18, `${trackId}: grandstands are behind the barrier`, `closest ${standMin.toFixed(1)} m`);
    let buriedSeats = 0;
    for (const position of standPositions) {
      if (position.y < terrainHeightAt(field, position.x, -position.z) - 0.05) buriedSeats += 1;
    }
    check(buriedSeats === 0, `${trackId}: no grandstand row is buried in the ground`, `${buriedSeats} rows`);

    // Trees: never on the circuit, always on the ground.
    let treesOnRoad = 0;
    let floatingTrees = 0;
    for (const name of ['trees-conifer', 'trees-broadleaf']) {
      const mesh = instanced.find((item) => item.name === name);
      if (!mesh) continue;
      for (const position of instances(mesh)) {
        if (distanceToTrack(geometry, position.x, -position.z) < halfWidth + 24) treesOnRoad += 1;
        if (Math.abs(position.y - terrainHeightAt(field, position.x, -position.z)) > 0.05) floatingTrees += 1;
      }
    }
    check(treesOnRoad === 0, `${trackId}: no tree stands on the circuit or inside the barrier`);
    check(floatingTrees === 0, `${trackId}: trees are planted, not floating`, `${floatingTrees} floating`);

    // The pit lane and its wall live on the start straight, on the right.
    const pitMesh = group.getObjectByName('pit-lane');
    check(Boolean(pitMesh), `${trackId}: pit lane geometry exists`);
  }

  // Cross-check the render mirror: an object's render x is the sim x, and its
  // render z is -z. Getting this wrong puts every grandstand across the road.
  const monza = getTrackGeometry('monza');
  const field = prepareTerrain(monza);
  const rail = buildBarrierGeometry(field, monza.spec.widthM / 2 + 21, 0.62);
  const first = monza.samples[0];
  const railPosition = rail.getAttribute('position');
  check(
    Math.abs(railPosition.getX(0) - (first.x + -Math.sin(first.heading) * (monza.spec.widthM / 2 + 21))) < 0.01 &&
      Math.abs(railPosition.getZ(0) - toRenderZ(first.z + Math.cos(first.heading) * (monza.spec.widthM / 2 + 21))) < 0.01,
    'barrier geometry mirrors z exactly once',
  );

  const daytona = getTrackGeometry('daytona');
  const bankedRoad = buildTrackRibbon(daytona, { widthM: daytona.spec.widthM, liftM: 0 });
  const roadPositions = bankedRoad.getAttribute('position');
  const sampleIndex = daytona.samples.findIndex((sample) => Math.abs(sample.curvature) > 0.002);
  check(
    sampleIndex >= 0 && Math.abs(roadPositions.getY(sampleIndex * 2) - roadPositions.getY(sampleIndex * 2 + 1)) > 5,
    'Daytona asphalt carries visible 31-degree banking across the oval',
  );
}

/* ------------------------------------------------------- interface fit -- */
{
  // A CSS-only invariant, so it is checked as text. The shell is a fixed-height
  // grid whose middle row must scroll; if #app has no height, the percentage
  // height of .app-shell resolves to auto and the whole menu grows past the
  // window and is clipped by body { overflow: hidden } with no scrollbar.
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'styles', 'main.css'), 'utf8');
  const rule = (selector) => {
    const index = css.indexOf(`${selector} {`);
    if (index < 0) return '';
    return css.slice(index, css.indexOf('}', index));
  };
  const app = rule('#app');
  check(/height:\s*100%/.test(app), 'the application root has a height, so the shell can be bounded', app.replace(/\s+/g, ' ').trim());
  const shell = rule('.app-shell');
  check(/min-height:\s*0/.test(shell), 'the shell is allowed to be smaller than its content');
  const content = rule('.content');
  check(/overflow-y:\s*auto/.test(content) && /min-height:\s*0/.test(content), 'the content column scrolls instead of running off the screen');
  check(/@media \(max-height:\s*\d+px\)/.test(css), 'the layout compacts on short windows, it does not just clip');
}

console.log(fail === 0 ? '\nALL CHECKS PASSED' : `\n${fail} CHECK(S) FAILED`);
process.exitCode = fail ? 1 : 0;
