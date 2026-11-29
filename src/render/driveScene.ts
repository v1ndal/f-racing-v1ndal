import * as THREE from 'three';
import type { CarSpec, TrackGeometry } from '../core/types';
import { signPosts } from '../core/trackside';
import {
  buildTrackDressing,
  type DressingCounts,
} from './trackDressing';
import { ChaseCamera } from './chaseCamera';
import type { OpponentState } from '../game/opponents';
import { SmokeSystem, type SmokeSource } from './tyreSmoke';
import {
  buildKerbGeometry,
  buildTrackRibbon,
  buildChequerGeometry,
  buildTerrainGeometry,
  makeBoardTexture,
  makeGrassTexture,
  prepareTerrain,
  terrainHeightAt,
  toRenderZ,
  type TerrainField,
} from './trackMesh';

/**
 * The driving view.
 *
 * Deliberately built from primitives: the point of this stage is to make the
 * physics *drivable* and judgeable — the camera, the road surface and the sense
 * of speed are what tell you whether the car is behaving. Hand-made car models
 * and lighting come later; everything here is disposable.
 */
export type DriveCameraMode = 'chase' | 'hood' | 'cockpit';

export interface DriveSceneOptions {
  geometry: TrackGeometry;
  car: CarSpec;
  opponentCount?: number;
}

const CAR_ACCENT: Record<string, number> = {
  road: 0xd8dde3,
  f4: 0x2f7ce0,
  tcr: 0xe0b23a,
  gt4: 0x39b26a,
  gt3: 0xd9432a,
  prototype: 0x8b5cf6,
  nascar: 0xf2b12c,
};

/** Placeholder body proportions, derived from the wheelbase and track width. */
export function bodyProportions(car: CarSpec): { lengthM: number; widthM: number; heightM: number } {
  const wheelbase = car.wheelbaseMm / 1000;
  const track = car.trackWidthMm / 1000;
  const heightByClass: Record<string, number> = {
    road: 1.22,
    tcr: 1.35,
    gt4: 1.2,
    gt3: 1.16,
    f4: 0.98,
    prototype: 1.02,
    nascar: 1.32,
  };
  return {
    lengthM: wheelbase * 1.62,
    widthM: track + 0.16,
    heightM: heightByClass[car.classId] ?? 1.2,
  };
}

/**
 * A soft round puff, drawn into a 64×64 canvas at load.
 *
 * Generated rather than fetched so the drive screen never waits on a texture,
 * and so the smoke is the same grey in every session. The alpha falls off
 * smoothly to zero at the rim: a hard edge on a particle this close to the
 * camera reads as a flat disc, which looks worse than no smoke at all.
 */
function makeSmokeTexture(): THREE.Texture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
    gradient.addColorStop(0.45, 'rgba(255,255,255,0.55)');
    gradient.addColorStop(0.8, 'rgba(255,255,255,0.16)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class DriveScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private carGroup = new THREE.Group();
  private wheels: THREE.Object3D[] = [];
  private opponentCars: THREE.Group[] = [];
  private opponentWheels: THREE.Object3D[][] = [];
  private wheelPivots: THREE.Object3D[] = [];
  private brakeLights: THREE.Mesh[] = [];
  private chase = new ChaseCamera();
  private chaseTarget = new THREE.Vector3();
  cameraMode: DriveCameraMode = 'chase';
  private cameraPositionTarget = new THREE.Vector3();
  private cameraLookTarget = new THREE.Vector3();
  /** What the dressing generator actually placed; surfaced for tests and HUD. */
  dressingCounts: DressingCounts | null = null;
  private bodyMaterial: THREE.MeshStandardMaterial | null = null;
  private bodyAccent = 0xcccccc;
  private parts = new Map<string, THREE.Object3D>();
  /** Sign posts by index, in the physics list's order. */
  private signMeshes: THREE.Object3D[] = [];
  private knocked = new Set<number>();
  private terrainField: TerrainField | null = null;
  private wear = 0;

  /* ------------------------------------------------------------ tyre smoke -- */
  /**
   * One puff per wheel, recycled. A tyre makes a continuous plume, not a
   * particle explosion: eight quads per wheel at the draw-call cost of a single
   * instanced mesh is plenty at chase-camera distance, and it costs nothing when
   * nobody is sliding.
   */
  private smokeMesh!: THREE.InstancedMesh;
  private smokeAlpha!: THREE.InstancedBufferAttribute;
  /**
   * The particle system itself lives in `tyreSmoke.ts` so it can be tested
   * without WebGL; this class only writes it into an InstancedMesh.
   */
  private smoke = new SmokeSystem();
  /** Latest per-wheel intensity, exposed for tests and the HUD. */
  readonly smokeIntensity = this.smoke.intensity;

  private disposed = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private options: DriveSceneOptions,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene.fog = new THREE.Fog(0x9fb7cd, 260, 1100);
    this.scene.background = new THREE.Color(0x8ea9c2);

    this.camera = new THREE.PerspectiveCamera(62, 1, 0.3, 4000);
    this.camera.up.set(0, 1, 0);

    const hemi = new THREE.HemisphereLight(0xdce9ff, 0x30402c, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff2dd, 2.4);
    sun.position.set(-160, 220, 120);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 700;
    const shadowSize = 120;
    sun.shadow.camera.left = -shadowSize;
    sun.shadow.camera.right = shadowSize;
    sun.shadow.camera.top = shadowSize;
    sun.shadow.camera.bottom = -shadowSize;
    this.scene.add(sun);
    this.scene.add(sun.target);

    this.buildTerrain();
    this.buildTrack();
    this.buildCar();
    this.buildOpponents(options.opponentCount ?? 0);
    this.collectParts();
    this.scene.add(this.carGroup);

    this.sun = sun;
    this.resize();
  }

  private sun: THREE.DirectionalLight;

  private buildTerrain(): void {
    /*
     * The ground follows the circuit's elevation profile, and it is one
     * continuous surface from the edge of the asphalt out to the horizon.
     *
     * It used to be a heightfield plus a separate huge flat plane at the
     * terrain's average height. That plane cut straight through the scenery:
     * 38–49 % of every lap lies below the average, up to 34 m below on Sable
     * Ridge, so from above it was an opaque green sheet covering half the
     * circuit, and dipping the camera under it made the world reappear. The
     * grid now stretches geometrically to the horizon instead, so there is
     * nothing to intersect.
     */
    const grassTexture = makeGrassTexture();
    const terrainGeometry = buildTerrainGeometry(this.options.geometry);
    this.terrainField = prepareTerrain(this.options.geometry);
    const grass = new THREE.Mesh(
      terrainGeometry,
      new THREE.MeshStandardMaterial({
        color: grassTexture ? 0xffffff : 0x51663c,
        map: grassTexture ?? null,
        roughness: 0.98,
        metalness: 0,
      }),
    );
    grass.receiveShadow = true;
    this.scene.add(grass);
  }

  private buildTrack(): void {
    const { geometry } = this.options;
    const width = geometry.spec.widthM;

    // Run-off either side. Real circuits have asphalt or gravel here, and it is
    // the first thing that tells the eye where the circuit ends: without it the
    // asphalt and the grass meet with nothing in between.
    // A strip of grass between the white line and the run-off keeps the two
    // greys from merging into one wide road.
    const runOff = new THREE.MeshStandardMaterial({ color: 0x76786e, roughness: 0.96 });
    for (const side of [-1, 1]) {
      const surface = new THREE.Mesh(
        buildTrackRibbon(geometry, {
          widthM: 8,
          offsetM: side * (width / 2 + 2.2 + 4),
          liftM: 0.015,
        }),
        runOff,
      );
      surface.receiveShadow = true;
      this.scene.add(surface);
    }

    const asphalt = new THREE.Mesh(
      buildTrackRibbon(geometry, { widthM: width, liftM: 0.05 }),
      new THREE.MeshStandardMaterial({ color: 0x3b3f45, roughness: 0.94, metalness: 0.02 }),
    );
    asphalt.receiveShadow = true;
    this.scene.add(asphalt);

    // White edge lines. These are the single most useful thing on the screen
    // when you cannot see the road ahead: they bound the drivable surface for
    // the whole lap, including round blind corners.
    const lineMaterial = new THREE.MeshStandardMaterial({
      color: 0xf3f6f9,
      roughness: 0.6,
      emissive: 0x1a1d21,
      emissiveIntensity: 0.4,
    });
    for (const side of [-1, 1]) {
      const line = new THREE.Mesh(
        buildTrackRibbon(geometry, {
          widthM: 0.34,
          offsetM: side * (width / 2 - 0.34),
          liftM: 0.062,
        }),
        lineMaterial,
      );
      this.scene.add(line);
    }

    // Kerbs at the corners, red and white in two-metre blocks.
    const kerbs = new THREE.Mesh(
      buildKerbGeometry(geometry, width),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }),
    );
    kerbs.receiveShadow = true;
    this.scene.add(kerbs);

    // Start / finish: a chequered strip across the full width.
    const startLine = new THREE.Mesh(
      buildChequerGeometry(geometry, { widthM: width, depthM: 1.6 }),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
    );
    this.scene.add(startLine);

    // Braking boards and distance markers. They are built from the same list
    // the physics collides with (`signPosts`), so a board that is where the car
    // hits it is a board that falls over when the car hits it.
    const boardMaterials = new Map<number, THREE.Material>();
    const markerMaterial = new THREE.MeshStandardMaterial({ color: 0xe8eef6, roughness: 0.8 });
    for (const post of signPosts(geometry)) {
      if (post.kind === 'marker') {
        const marker = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.6, 0.22), markerMaterial);
        marker.position.set(post.x, this.groundHeight(post.x, post.z) + 0.8, toRenderZ(post.z));
        marker.rotation.y = post.heading;
        marker.castShadow = true;
        this.signMeshes[post.index] = marker;
        this.scene.add(marker);
        continue;
      }
      const distance = Number(post.kind.split('-')[1]);
      let material = boardMaterials.get(distance);
      if (!material) {
        const texture = makeBoardTexture(String(distance));
        material = new THREE.MeshStandardMaterial({
          map: texture ?? null,
          color: texture ? 0xffffff : 0xe8eef6,
          roughness: 0.75,
        });
        boardMaterials.set(distance, material);
      }
      const board = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.35, 0.1), material);
      board.position.set(post.x, this.groundHeight(post.x, post.z) + 1.1, toRenderZ(post.z));
      // Face back down the track, towards the car that is about to brake.
      board.rotation.y = post.heading;
      board.castShadow = true;
      this.signMeshes[post.index] = board;
      this.scene.add(board);
    }

    // Everything that is not asphalt: gravel traps, Armco, marshal posts, pit
    // lane, grandstands, trees. The lap is unreadable without them — a road in a
    // green field gives the eye nothing to measure speed or distance against.
    const dressing = buildTrackDressing(geometry);
    this.scene.add(dressing.group);
    this.dressingCounts = dressing.counts;
  }

  /** Ground height at a world point, for props that stand on the terrain. */
  private groundHeight(x: number, z: number): number {
    return this.terrainField ? terrainHeightAt(this.terrainField, x, z) : 0;
  }

  /**
   * A clipped board is knocked flat. Pure presentation: the physics already
   * registered the contact the moment it happened.
   */
  private knockSign(index: number): void {
    if (this.knocked.has(index)) return;
    this.knocked.add(index);
    const mesh = this.signMeshes[index];
    if (!mesh) return;
    mesh.rotation.z = Math.PI / 2.2;
    mesh.position.y -= 0.35;
  }

  /** Named parts, so damage can hide exactly the thing that fell off. */
  private collectParts(): void {
    for (const name of ['nose', 'splitter', 'rear-wing', 'diffuser', 'front-endplate-left', 'front-endplate-right', 'mirror-left', 'mirror-right']) {
      const part = this.carGroup.getObjectByName(name);
      if (part) this.parts.set(name, part);
    }
  }

  /**
   * Show the damage. Detached parts disappear, paint gets scuffed and darker,
   * a bent corner sits at an angle. This is presentation only — the physics gets
   * its numbers from the session, not from here.
   */
  applyDamage(damage: {
    detached: readonly string[];
    panels: Record<string, number>;
    suspension: readonly number[];
    bodyWear: number;
  }): void {
    for (const [name, part] of this.parts) {
      part.visible = !damage.detached.includes(name);
    }
    // Paint: a scuffed car is duller and darker where it hit things.
    const wear = Math.min(1, Math.max(damage.bodyWear, 0));
    if (this.bodyMaterial && Math.abs(wear - this.wear) > 0.01) {
      this.wear = wear;
      this.bodyMaterial.color.setHex(this.bodyAccent).multiplyScalar(1 - 0.35 * wear);
      this.bodyMaterial.roughness = 0.35 + 0.5 * wear;
    }
    // A bent suspension corner leans the wheel in, which reads instantly.
    damage.suspension.forEach((bend, index) => {
      const pivot = this.wheelPivots[index];
      if (!pivot) return;
      pivot.rotation.z = -Math.min(0.35, bend * 0.4) * (index % 2 === 0 ? 1 : -1);
    });
  }

  private buildCar(): void {
    const car = this.options.car;
    const accent = Number.parseInt(car.accentHex.replace('#', ''), 16) || CAR_ACCENT[car.classId] || 0xcccccc;
    const bodyMaterial = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.35, metalness: 0.45 });
    const darkMaterial = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.55, metalness: 0.3 });
    const glassMaterial = new THREE.MeshStandardMaterial({
      color: 0x0d1620,
      roughness: 0.12,
      metalness: 0.85,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });

    // The spec sheet has wheelbase and track width; body proportions are derived
    // from them by class, which is enough for a placeholder shape.
    const proportions = bodyProportions(car);
    const length = proportions.lengthM;
    const widthBody = proportions.widthM;
    const height = proportions.heightM;

    this.bodyMaterial = bodyMaterial;
    this.bodyAccent = accent;
    const extrudedProfile = (points: Array<[number, number]>, depth: number): THREE.ExtrudeGeometry => {
      const profile = new THREE.Shape();
      profile.moveTo(points[0]![0], points[0]![1]);
      for (const [x, y] of points.slice(1)) profile.lineTo(x, y);
      profile.closePath();
      const shape = new THREE.ExtrudeGeometry(profile, {
        depth,
        bevelEnabled: true,
        bevelSegments: 2,
        steps: 1,
        bevelSize: 0.035,
        bevelThickness: 0.025,
        curveSegments: 8,
      });
      shape.translate(0, 0, -depth / 2);
      return shape;
    };
    // The old full-height rectangular tub made every class read as a block.
    // A rounded side-profile extruded across the chassis gives the GT3 and Cup
    // silhouettes a sloping nose, low sills and a raised cabin line.
    const bodyDepth = widthBody * 0.91;
    const hull = new THREE.Mesh(extrudedProfile([
      [-length * 0.52, height * 0.17], [-length * 0.49, height * 0.32],
      [-length * 0.40, height * 0.40], [-length * 0.25, height * 0.43],
      [length * 0.08, height * 0.43], [length * 0.26, height * 0.39],
      [length * 0.39, height * 0.32], [length * 0.46, height * 0.25],
      [length * 0.47, height * 0.17],
    ], bodyDepth), bodyMaterial);
    hull.name = 'hull';
    hull.castShadow = true;
    hull.receiveShadow = true;
    this.carGroup.add(hull);

    const nose = new THREE.Mesh(extrudedProfile([
      [length * 0.34, height * 0.17], [length * 0.36, height * 0.28],
      [length * 0.43, height * 0.32], [length * 0.52, height * 0.25],
      [length * 0.53, height * 0.17],
    ], widthBody * 0.8), bodyMaterial);
    nose.castShadow = true;
    nose.name = 'nose';
    this.carGroup.add(nose);

    // Parts that can be torn off. Each one is named after the damage model's id,
    // so `applyDamage` never has to keep a second list in sync.
    const splitter = new THREE.Mesh(new THREE.BoxGeometry(length * 0.3, 0.05, widthBody * 0.95), darkMaterial);
    splitter.position.set(length * 0.52, height * 0.12, 0);
    splitter.name = 'splitter';
    this.carGroup.add(splitter);

    for (const side of [-1, 1]) {
      const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.04), darkMaterial);
      endplate.position.set(length * 0.55, height * 0.4, (side * widthBody) / 2);
      endplate.name = side > 0 ? 'front-endplate-left' : 'front-endplate-right';
      this.carGroup.add(endplate);

      const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 0.2), darkMaterial);
      mirror.position.set(length * 0.1, height * 0.72, (side * widthBody) / 2.1);
      mirror.name = side > 0 ? 'mirror-left' : 'mirror-right';
      this.carGroup.add(mirror);
    }

    const diffuser = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.14, widthBody * 0.8), darkMaterial);
    diffuser.position.set(-length * 0.52, height * 0.14, 0);
    diffuser.name = 'diffuser';
    this.carGroup.add(diffuser);

    const isStockCar = car.classId === 'nascar';
    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(length * (isStockCar ? 0.39 : 0.36), height * (isStockCar ? 0.4 : 0.42), widthBody * 0.7),
      glassMaterial,
    );
    cabin.position.set(-length * 0.04, height * (isStockCar ? 0.76 : 0.78), 0);
    cabin.castShadow = true;
    this.carGroup.add(cabin);

    // A real cockpit silhouette needs a sloped windscreen, rear glass and a
    // contrasting roof, not one opaque cube. These small, angled panes catch
    // the sun and make the stock-car and GT3 profiles read differently.
    const windowMaterial = new THREE.MeshStandardMaterial({ color: 0x182632, roughness: 0.18, metalness: 0.35, transparent: true, opacity: 0.42, depthWrite: false });
    const roofMaterial = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.34, metalness: 0.3 });
    const roof = new THREE.Mesh(new THREE.BoxGeometry(length * 0.19, height * 0.07, widthBody * 0.54), roofMaterial);
    roof.position.set(-length * 0.04, height * 0.99, 0);
    roof.name = 'roof';
    roof.castShadow = true;
    this.carGroup.add(roof);
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(length * 0.15, 0.035, widthBody * 0.62), windowMaterial);
    windshield.position.set(length * 0.105, height * 0.91, 0);
    windshield.rotation.z = -0.42;
    this.carGroup.add(windshield);
    const rearGlass = new THREE.Mesh(new THREE.BoxGeometry(length * 0.12, 0.035, widthBody * 0.58), windowMaterial);
    rearGlass.position.set(-length * 0.23, height * 0.91, 0);
    rearGlass.rotation.z = 0.48;
    this.carGroup.add(rearGlass);

    // Hood vents, side intakes, skirts, grille and LED headlamps add readable
    // high-frequency detail without external assets or a blurry texture pack.
    const ventMaterial = new THREE.MeshStandardMaterial({ color: 0x101319, roughness: 0.72, metalness: 0.18 });
    const trimMaterial = new THREE.MeshStandardMaterial({ color: 0x252a32, roughness: 0.62, metalness: 0.42 });
    const lampMaterial = new THREE.MeshStandardMaterial({ color: 0xe7f2ff, emissive: 0x82b9ff, emissiveIntensity: 0.42, roughness: 0.24 });
    const box = (name: string, size: [number, number, number], position: [number, number, number], material: THREE.Material, rotationZ = 0) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      mesh.name = name;
      mesh.position.set(...position);
      mesh.rotation.z = rotationZ;
      mesh.castShadow = true;
      this.carGroup.add(mesh);
      return mesh;
    };
    // Front splitter and a slightly tapered visual hood line.
    box('grille', [0.045, height * 0.16, widthBody * 0.34], [length * 0.52, height * 0.24, 0], ventMaterial);
    for (const side of [-1, 1]) {
      box('headlamp', [0.045, height * 0.11, widthBody * 0.18], [length * 0.49, height * 0.43, side * widthBody * 0.29], lampMaterial);
      box('side-skirt', [length * 0.45, 0.09, 0.08], [-length * 0.04, height * 0.13, side * widthBody * 0.49], darkMaterial);
      box('side-intake', [0.46, height * 0.11, 0.035], [-length * 0.08, height * 0.43, side * widthBody * 0.48], ventMaterial);
      box('fender-vent', [0.33, 0.035, 0.035], [length * 0.22, height * 0.69, side * widthBody * 0.43], trimMaterial, -0.08);
      box('hood-louver', [0.25, 0.025, 0.055], [length * 0.28, height * 0.58, side * widthBody * 0.13], ventMaterial, -0.04);
      box('rear-light', [0.045, height * 0.11, widthBody * 0.21], [-length * 0.52, height * 0.48, side * widthBody * 0.29], lampMaterial);
    }
    if (isStockCar) {
      // Next Gen cars have a squared-off deck, a low spoiler and broad door
      // numbers; GT3 instead gets the tall wing installed below.
      box('cup-spoiler', [0.1, 0.16, widthBody * 0.82], [-length * 0.49, height * 0.76, 0], darkMaterial);
      box('cup-spoiler-blade', [0.23, 0.045, widthBody * 0.92], [-length * 0.48, height * 0.84, 0], trimMaterial);
    }
    // A compact, generated race number and a contrasting roof panel make the
    // livery identifiable even when the car is viewed from the chase camera.
    const numberCanvas = document.createElement('canvas');
    numberCanvas.width = 256; numberCanvas.height = 128;
    const numberContext = numberCanvas.getContext('2d');
    if (numberContext) {
      numberContext.fillStyle = isStockCar ? '#f2b12c' : '#f4f6f8';
      numberContext.fillRect(0, 0, 256, 128);
      numberContext.fillStyle = isStockCar ? '#101319' : '#11151b';
      numberContext.font = 'italic 900 92px Arial';
      numberContext.textAlign = 'center'; numberContext.textBaseline = 'middle';
      numberContext.fillText(isStockCar ? '24' : '21', 128, 67);
      numberContext.font = '700 16px Arial';
      numberContext.fillText(isStockCar ? 'FALCON CUP' : 'FALCON GT3', 128, 112);
    }
    const numberTexture = new THREE.CanvasTexture(numberCanvas);
    numberTexture.colorSpace = THREE.SRGBColorSpace;
    const decalMaterial = new THREE.MeshBasicMaterial({ map: numberTexture, side: THREE.DoubleSide, toneMapped: false });
    for (const side of [-1, 1]) {
      const decal = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.41), decalMaterial);
      decal.position.set(-length * 0.03, height * 0.53, side * (widthBody * 0.505));
      decal.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.carGroup.add(decal);
    }
    const dashMaterial = new THREE.MeshStandardMaterial({ color: 0x141820, roughness: 0.8, metalness: 0.12 });
    box('cockpit-dashboard', [0.56, 0.11, widthBody * 0.52], [length * 0.12, height * 0.65, 0], dashMaterial);
    const steeringWheel = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.025, 8, 24), darkMaterial);
    steeringWheel.position.set(-length * 0.12, height * 0.76, 0);
    steeringWheel.rotation.y = Math.PI / 2;
    this.carGroup.add(steeringWheel);

    // Rear wing — on every car in the garage it is the biggest visual cue of class.
    const wing = new THREE.Mesh(new THREE.BoxGeometry(isStockCar ? 0.04 : 0.34, isStockCar ? 0.04 : 0.06, widthBody * (isStockCar ? 0.7 : 1.02)), darkMaterial);
    wing.position.set(-length * 0.46, height * (isStockCar ? 0.83 : 0.95), 0);
    wing.castShadow = true;
    wing.name = 'rear-wing';
    this.carGroup.add(wing);

    for (const side of [-1, 1]) {
      const stay = new THREE.Mesh(new THREE.BoxGeometry(0.1, height * 0.42, 0.05), darkMaterial);
      stay.position.set(-length * 0.46, height * 0.72, side * widthBody * 0.38);
      this.carGroup.add(stay);
    }

    // Wheels: pivot (steering) with a spinning cylinder inside.
    const radius = 0.34;
    const tyreMaterial = new THREE.MeshStandardMaterial({ color: 0x121316, roughness: 0.95 });
    const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, roughness: 0.35, metalness: 0.85 });
    const wheelGeometry = new THREE.CylinderGeometry(radius, radius, 0.28, 20);
    wheelGeometry.rotateX(Math.PI / 2);
    const rimGeometry = new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, 0.29, 12);
    rimGeometry.rotateX(Math.PI / 2);

    const trackWidth = car.trackWidthMm / 1000;
    const wheelbase = car.wheelbaseMm / 1000;
    const positions: Array<[number, number]> = [
      [wheelbase * 0.5, 1],
      [wheelbase * 0.5, -1],
      [-wheelbase * 0.5, 1],
      [-wheelbase * 0.5, -1],
    ];
    for (const [wheelIndex, [x, side]] of positions.entries()) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, radius, (side * trackWidth) / 2);
      const wheel = new THREE.Mesh(wheelGeometry, tyreMaterial);
      wheel.name = `rolling-wheel-${wheelIndex}`;
      wheel.castShadow = true;
      const rim = new THREE.Mesh(rimGeometry, rimMaterial);
      wheel.add(rim);
      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.48, radius * 0.48, 0.3, 24), new THREE.MeshStandardMaterial({ color: 0x737981, roughness: 0.48, metalness: 0.82 }));
      rotor.rotation.x = Math.PI / 2;
      wheel.add(rotor);
      const spokeMaterial = new THREE.MeshStandardMaterial({ color: 0xd7dde4, roughness: 0.28, metalness: 0.92 });
      for (let spoke = 0; spoke < 8; spoke += 1) {
        const spokeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.045, radius * 0.72, 0.035), spokeMaterial);
        spokeMesh.position.set(0, radius * 0.1, 0.16);
        spokeMesh.rotation.z = spoke * Math.PI / 4;
        wheel.add(spokeMesh);
      }
      pivot.add(wheel);
      this.carGroup.add(pivot);
      this.wheels.push(wheel);
      this.wheelPivots.push(pivot);
    }

    // Brake lights: an emissive strip at the back.
    const lightMaterial = new THREE.MeshStandardMaterial({ color: 0x3a0a06, emissive: 0xff2a12, emissiveIntensity: 0.4 });
    for (const side of [-1, 1]) {
      const light = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.26), lightMaterial.clone());
      light.position.set(-length * 0.5, height * 0.5, side * widthBody * 0.28);
      this.carGroup.add(light);
      this.brakeLights.push(light);
    }

    /* ------------------------------------------------------------ smoke -- */
    // A soft round sprite, generated rather than loaded: no texture fetch, no
    // asset pipeline, and it behaves the same offline.
    const puffTexture = makeSmokeTexture();
    /*
     * Per-instance opacity.
     *
     * A single `opacity` on the material is shared by every instance, so a
     * puff could be scaled out of existence but never *faded* — and scaling a
     * billboard out while its colour stays put pops visibly. `instanceColor`
     * gives each instance its own colour but not its own alpha, so the alpha
     * rides in as an instanced attribute and the shader multiplies it in.
     */
    const puffMaterial = new THREE.MeshBasicMaterial({
      map: puffTexture,
      transparent: true,
      depthWrite: false,
      opacity: 1,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    });
    puffMaterial.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vInstanceAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstanceAlpha = instanceAlpha;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vInstanceAlpha;')
        .replace('#include <alphamap_fragment>', '#include <alphamap_fragment>\ndiffuseColor.a *= vInstanceAlpha;');
    };
    this.smokeMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), puffMaterial, this.smoke.puffs.length);
    this.smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.renderOrder = 4;
    const colour = new THREE.Color(1, 1, 1);
    for (let i = 0; i < this.smoke.puffs.length; i += 1) this.smokeMesh.setColorAt(i, colour);
    this.smokeMesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.smokeAlpha = new THREE.InstancedBufferAttribute(new Float32Array(this.smoke.puffs.length), 1);
    this.smokeAlpha.setUsage(THREE.DynamicDrawUsage);
    this.smokeMesh.geometry.setAttribute('instanceAlpha', this.smokeAlpha);
    this.scene.add(this.smokeMesh);
  }

  /** Render the lightweight opponent field with copies of the selected car. */
  private buildOpponents(count: number): void {
    const palette = [0x2c74d8, 0xe34a35, 0xf2b12c, 0x39aa77, 0x8d63cd, 0xd95d9c, 0x42a8bd, 0xe27b2e];
    for (let i = 0; i < Math.min(30, count); i += 1) {
      const opponent = this.carGroup.clone(true);
      const paint = palette[i % palette.length]!;
      opponent.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.material = Array.isArray(object.material)
          ? object.material.map((material) => material.clone())
          : object.material.clone();
        if (object.name === 'hull' || object.name === 'nose' || object.name === 'roof') {
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) {
            if ('color' in material) (material as THREE.MeshStandardMaterial).color.setHex(paint);
          }
        }
      });
      opponent.name = `opponent-${i + 1}`;
      opponent.visible = false;
      this.opponentCars.push(opponent);
      const rolling: THREE.Object3D[] = [];
      for (let wheel = 0; wheel < 4; wheel += 1) {
        const mesh = opponent.getObjectByName(`rolling-wheel-${wheel}`);
        if (mesh) rolling.push(mesh);
      }
      this.opponentWheels.push(rolling);
      this.scene.add(opponent);
    }
  }

  private updateOpponents(states: readonly OpponentState[], dt: number): void {
    for (let index = 0; index < this.opponentCars.length; index += 1) {
      const mesh = this.opponentCars[index]!;
      const state = states[index];
      if (!state) { mesh.visible = false; continue; }
      mesh.visible = true;
      mesh.position.set(state.x, state.elevationM, toRenderZ(state.z));
      mesh.rotation.set(0, state.yaw, 0);
      for (const wheel of this.opponentWheels[index] ?? []) {
        wheel.rotation.z -= ((state.speedMs / 0.34) * dt) % (Math.PI * 2);
      }
    }
  }

  /**
   * Advance the particle system and write it into the instanced mesh.
   *
   * All the physics-facing decisions are in `tyreSmoke.ts`; this method only
   * moves numbers into matrices. That split is deliberate: the tests can then
   * assert on what the smoke *is* without a WebGL context.
   */
  private updateSmoke(
    sources: readonly SmokeSource[],
    trackTempC: number,
    state: { x: number; z: number; yaw: number; speedMs: number; elevationM: number },
    dt: number,
  ): void {
    const car = this.options.car;
    this.smoke.update(
      sources,
      { x: state.x, y: state.elevationM, z: toRenderZ(state.z), yaw: state.yaw, speedMs: state.speedMs },
      {
        wheelbaseM: car.wheelbaseMm / 1000,
        frontFraction: car.weightDistFrontPct / 100,
        trackWidthM: car.trackWidthMm / 1000,
        radiusM: 0.34,
      },
      trackTempC,
      dt,
    );

    const matrix = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    const position = new THREE.Vector3();
    const colour = new THREE.Color();
    // The camera is behind the car, so billboards face it. The puffs live in
    // world space and are not parented to the car: smoke stays where it is
    // made, it does not drive along with you.
    const cameraQuaternion = this.camera.quaternion;

    for (let i = 0; i < this.smoke.puffs.length; i += 1) {
      const puff = this.smoke.puffs[i]!;
      const size = SmokeSystem.sizeAt(puff);
      // Fading out is the material's job, not the geometry's: a puff that
      // simply shrinks to nothing reads as a pop, not as smoke.
      this.smokeAlpha.setX(i, SmokeSystem.instanceAlpha(puff));
      if (!puff.alive) {
        matrix.makeScale(0, 0, 0);
        matrix.setPosition(0, -5000, 0);
        this.smokeMesh.setMatrixAt(i, matrix);
        continue;
      }
      position.set(puff.x, puff.y, puff.z);
      scale.set(size, size, size);
      matrix.compose(position, cameraQuaternion, scale);
      this.smokeMesh.setMatrixAt(i, matrix);
      // Darkness is the rubber burning: black smoke off a locked tyre, pale
      // grey haze off a tyre that is simply hot.
      const shade = Math.max(0.12, 1 - puff.darkness * 0.85);
      colour.setRGB(shade, shade * 0.99, shade * 0.97);
      this.smokeMesh.setColorAt(i, colour);
    }
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    this.smokeAlpha.needsUpdate = true;
    if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;
  }

  setCameraMode(mode: DriveCameraMode): void {
    this.cameraMode = mode;
    if (mode === 'chase') this.chase = new ChaseCamera();
  }

  resize(): void {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Draw one frame. `state` comes straight from the simulation; nothing here is
   * allowed to influence the physics.
   */
  render(state: {
    x: number;
    z: number;
    yaw: number;
    speedMs: number;
    steerRad: number;
    elevationM: number;
    throttle: number;
    brake: number;
    wheels: Array<{ angularSpeedRad: number; radiusM: number }>;
    /**
     * Tyre smoke, straight from the thermal/slip state of the tyre model. Omit
     * it and no smoke is drawn; the renderer never invents its own.
     */
    smoke?: readonly SmokeSource[];
    /** Track temperature, °C — decides how long a puff hangs about. */
    trackTempC?: number;
    gear: number;
    rpm: number;
    /** Sign posts the car has knocked over, by index. */
    knockedSigns?: readonly number[];
    /** Kinematic opponent field positions. */
    opponents?: readonly OpponentState[];
    /** Present once the session knows about damage. */
    damage?: {
      detached: readonly string[];
      panels: Record<string, number>;
      suspension: readonly number[];
      bodyWear: number;
    };
  }, dt: number): void {
    if (this.disposed) return;

    if (state.damage) this.applyDamage(state.damage);
    this.updateOpponents(state.opponents ?? [], dt);
    for (const index of state.knockedSigns ?? []) this.knockSign(index);
    this.carGroup.position.set(state.x, state.elevationM, toRenderZ(state.z));
    this.carGroup.rotation.y = state.yaw;
    // Pitch the body with longitudinal load for a little life (visual only).
    const pitch = Math.max(-0.06, Math.min(0.06, (state.brake - state.throttle) * 0.035));
    this.carGroup.rotation.x = 0;
    this.carGroup.rotation.z = -pitch;

    for (let i = 0; i < 4; i++) {
      const wheel = this.wheels[i]!;
      const info = state.wheels[i];
      if (info) wheel.rotation.z -= (info.angularSpeedRad * dt) % (Math.PI * 2) * (i % 2 === 0 ? 1 : 1);
      const pivot = this.wheelPivots[i]!;
      if (i < 2) pivot.rotation.y = -state.steerRad;
    }
    this.updateSmoke(state.smoke ?? [], state.trackTempC ?? 30, state, dt);
    for (const light of this.brakeLights) {
      const material = light.material as THREE.MeshStandardMaterial;
      material.emissiveIntensity = state.brake > 0.05 ? 2.4 : 0.35;
    }

    // Chase camera: follows the car's heading with lag, so a slide still reads
    // as a slide instead of the camera snapping to the nose. See ChaseCamera
    // for why it starts on the car rather than at the origin.
    const speed = Math.abs(state.speedMs);
    const car = {
      x: state.x,
      z: toRenderZ(state.z),
      yaw: state.yaw,
      elevationM: state.elevationM,
      speedMs: state.speedMs,
    };
    if (this.cameraMode === 'chase') {
      const pose = this.chase.update(car, dt);
      this.camera.position.copy(pose.position);
      this.chase.lookAt(car, this.chaseTarget);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.chaseTarget);
    } else {
      const proportions = bodyProportions(this.options.car);
      const cockpit = this.cameraMode === 'cockpit';
      // The camera is attached to the chassis in local forward coordinates.
      // Hood sits above the bonnet; cockpit is just behind the windscreen.
      const localForward = cockpit ? -proportions.lengthM * 0.075 : proportions.lengthM * 0.19;
      const localHeight = cockpit ? proportions.heightM * 0.82 : proportions.heightM * 0.78;
      this.cameraPositionTarget.set(
        state.x + Math.cos(state.yaw) * localForward,
        state.elevationM + localHeight,
        toRenderZ(state.z) - Math.sin(state.yaw) * localForward,
      );
      this.camera.position.lerp(this.cameraPositionTarget, Math.min(1, dt * 14));
      const lookAhead = cockpit ? 24 : 32;
      this.cameraLookTarget.set(
        state.x + Math.cos(state.yaw) * lookAhead,
        state.elevationM + localHeight - (cockpit ? 0.3 : 0.5),
        toRenderZ(state.z) - Math.sin(state.yaw) * lookAhead,
      );
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.cameraLookTarget);
    }

    const targetFov = this.cameraMode === 'cockpit'
      ? 72 + Math.min(5, speed * 0.06)
      : this.cameraMode === 'hood' ? 70 + Math.min(7, speed * 0.08) : 62 + Math.min(14, speed * 0.26);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 2);
    this.camera.updateProjectionMatrix();

    // Keep the shadow frustum around the car — a full-track shadow map is waste.
    this.sun.position.set(state.x - 160, 220, toRenderZ(state.z) + 120);
    this.sun.target.position.set(state.x, state.elevationM, toRenderZ(state.z));
    this.sun.target.updateMatrixWorld();

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
      }
    });
    this.renderer.dispose();
  }
}
