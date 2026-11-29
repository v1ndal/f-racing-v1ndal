import type { AppState, CarSpec, TrackGeometry, WeatherPreset } from '../../core/types';
import { defaultSetup, setupKey } from '../../core/setup';
import { getTrackGeometry } from '../../data/tracks';
import { getCar } from '../../data/cars';
import { getWeather } from '../../data/weather';
import { DriveSession } from '../../game/driveSession';
import { FlagSystem } from '../../game/flags';
import { OpponentField } from '../../game/opponents';
import type { DriveCameraMode } from '../../render/driveScene';
import { nextCorner } from '../../core/track';
import { DriveScene } from '../../render/driveScene';
import { smokeSources, type SmokeSource } from '../../render/tyreSmoke';
import { InputManager, type DriveInput } from '../../input/inputManager';
import { h, trackMap } from '../dom';
import { engineAudio, type DrivingAudioState, type TyreSurface } from '../../audio/engineAudio';
import type { I18nKey } from '../../i18n';

export interface DriveModeOptions {
  state: AppState;
  t: (key: I18nKey | string, params?: Record<string, string | number>) => string;
  carId: string;
  trackId: string;
  weatherId: string;
  laps: number;
  onExit: () => void;
}

interface Hooks {
  overlay: HTMLElement;
  session: DriveSession;
  scene: DriveScene | null;
  input: InputManager;
  dispose: () => void;
}

let active: Hooks | null = null;

export function isDriveModeOpen(): boolean {
  return active !== null;
}

export function closeDriveMode(): void {
  active?.dispose();
  active = null;
}

/**
 * The driving screen: a full-screen canvas with a telemetry overlay on top.
 *
 * Everything on the overlay is fed from the same `DriveFrame` the renderer uses,
 * so what the driver reads is exactly what the physics computed that step — no
 * separate display-only state that can drift from the car.
 */
export function openDriveMode(options: DriveModeOptions): void {
  closeDriveMode();
  const { t } = options;

  const car: CarSpec = getCar(options.carId);
  const geometry: TrackGeometry = getTrackGeometry(options.trackId);
  const weather: WeatherPreset = getWeather(options.weatherId as WeatherPreset['id']);
  const setup = defaultSetup(car, geometry);
  void setupKey(car.id, geometry.spec.id);

  const opponentField = new OpponentField(geometry, car, options.state.quickRace.opponents, options.state.quickRace.difficulty, options.state.quickRace.nascarMode);

  const session = new DriveSession({
    car,
    geometry,
    totalLaps: options.laps,
    context: {
      setup,
      surfaceGrip: weather.gripMultiplier,
      airTempC: weather.airTempC,
      trackTempC: weather.trackTempC,
      autoShift: false,
      // Whatever the player chose in Settings. Hard-coding these made the
      // assist toggles a decoration, which is exactly the kind of lie a
      // simulator cannot afford.
      aids: {
        antiLockBrakes: options.state.settings.assists.antiLockBrakes,
        tractionControl: options.state.settings.assists.tractionControl,
        stabilityControl: options.state.settings.assists.stabilityControl,
      },
    },
  });

  const canvas = h('canvas', { class: 'drive-canvas', attrs: { 'aria-label': options.t('drive.session') } });

  /* ------------------------------------------------------------ overlay -- */
  const speedValue = h('span', { class: 'drive-speed-value', text: '0' });
  const gearValue = h('span', { class: 'drive-gear-value', text: 'N' });
  const rpmFill = h('div', { class: 'drive-rpm-fill' });
  const rpmLabel = h('span', { class: 'micro', text: '0' });
  const lapValue = h('span', { text: '1' });
  const lapTotal = h('span', { text: String(options.laps || '∞') });
  const currentTime = h('span', { class: 'drive-time', text: '0:00.000' });
  const lastTime = h('span', { text: '—' });
  const bestTime = h('span', { text: '—' });
  const sectorEls = [0, 1, 2].map(() => h('span', { class: 'drive-sector', text: '—' }));
  const offTrackBadge = h('div', { class: 'drive-off-track', text: t('drive.offTrack') });
  const throttleFill = h('div', { class: 'drive-pedal-fill is-throttle' });
  const brakeFill = h('div', { class: 'drive-pedal-fill is-brake' });
  const ffbFill = h('div', { class: 'drive-bar-fill' });
  const gDot = h('div', { class: 'drive-g-dot' });
  const gText = h('span', { class: 'micro', text: '0.0 g' });
  const sourceBadge = h('span', { class: 'drive-source', text: t('drive.source.none') });
  // Which aids are actually on. The physics reads the player's Settings, so the
  // HUD has to show the same three switches, or nobody can tell why the car
  // does or does not light its rear tyres.
  const aids = options.state.settings.assists;
  const aidBadges = h('div', { class: 'drive-aids-badges' }, [
    h('span', { class: `drive-aid${aids.tractionControl ? ' is-on' : ''}`, text: t('drive.tc') }),
    h('span', { class: `drive-aid${aids.antiLockBrakes ? ' is-on' : ''}`, text: t('drive.abs') }),
    h('span', { class: `drive-aid${aids.stabilityControl ? ' is-on' : ''}`, text: t('drive.sc') }),
  ]);
  const fuelValue = h('span', { text: '—' });
  const fpsBadge = h('span', { class: 'micro drive-fps', text: '' });
  const flagDisplay = h('div', { class: 'drive-flag is-green', attrs: { role: 'status', 'aria-live': 'polite' } }, [
    h('span', { class: 'drive-flag-light' }),
    h('strong', { class: 'drive-flag-name', text: options.state.settings.language === 'ru' ? 'ЗЕЛЁНЫЙ' : 'GREEN' }),
    h('span', { class: 'drive-flag-message', text: options.state.settings.language === 'ru' ? 'ГОНКА' : 'RACE' }),
  ]);
  const cameraNames: Record<DriveCameraMode, string> = options.state.settings.language === 'ru'
    ? { chase: '3-е лицо', hood: 'Капот', cockpit: 'Кокпит' }
    : { chase: 'Chase', hood: 'Hood', cockpit: 'Cockpit' };
  const cameraButtons = (['chase', 'hood', 'cockpit'] as DriveCameraMode[]).map((mode) =>
    h('button', {
      class: `drive-camera-button${mode === 'chase' ? ' is-active' : ''}`,
      attrs: { type: 'button', 'data-camera': mode, 'aria-pressed': String(mode === 'chase') },
      text: cameraNames[mode],
    }),
  );
  const cameraControl = h('div', { class: 'drive-camera-control', attrs: { 'aria-label': options.state.settings.language === 'ru' ? 'Выбор камеры' : 'Camera view' } }, cameraButtons);

  // Next-corner guide. On a circuit where you cannot see the next corner, the
  // two things that actually tell you where to go are the shape of the track on
  // a map and how far away the next turn is.
  const guideArrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  guideArrow.setAttribute('viewBox', '0 0 40 40');
  guideArrow.setAttribute('class', 'drive-guide-arrow');
  {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    // A right-hand turn; CSS mirrors it for left-handers.
    path.setAttribute('d', 'M12 35 V20 a7 7 0 0 1 7 -7 H27 M21 6 l8 7 -8 7');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '3.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    guideArrow.append(path);
  }
  const guideLabel = h('strong', { class: 'drive-guide-label', text: '—' });
  const guideDistance = h('span', { class: 'drive-guide-distance', text: '—' });
  const guideDirection = h('span', { class: 'micro drive-guide-direction', text: '' });
  const guidePanel = h('div', { class: 'drive-panel drive-guide' }, [
    h('div', { class: 'micro', text: t('drive.nextCorner') }),
    h('div', { class: 'drive-guide-row' }, [guideArrow, h('div', { class: 'drive-guide-text' }, [guideLabel, guideDistance, guideDirection])]),
  ]);

  // Mini-map with a live car dot.
  const bounds = geometry.bounds;
  const mapSpan = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) || 1;
  const mapScale = 100 / mapSpan;
  const mapOx = (100 - (bounds.maxX - bounds.minX) * mapScale) / 2;
  const mapOy = (100 - (bounds.maxZ - bounds.minZ) * mapScale) / 2;
  const trackMapSvg = trackMap({
    path: geometry.svgPath,
    accent: geometry.spec.accent,
    start: geometry.mapStart,
    className: 'drive-map-svg',
  });
  const opponentDots = Array.from({ length: options.state.quickRace.opponents }, (_, index) => {
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('r', '1.65');
    dot.setAttribute('class', 'drive-map-opponent');
    dot.setAttribute('data-opponent', String(index));
    return dot;
  });
  trackMapSvg.append(...opponentDots);
  const carDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  carDot.setAttribute('r', '3.1');
  carDot.setAttribute('class', 'drive-map-car');
  trackMapSvg.append(carDot);

  const tyreRows = [0, 1, 2, 3].map((index) =>
    h('div', { class: `drive-tyre tyre-${index}` }, [
      h('span', { class: 'drive-tyre-label', text: ['FL', 'FR', 'RL', 'RR'][index]! }),
      h('span', { class: 'drive-tyre-temp', text: '—' }),
      h('span', { class: 'drive-tyre-press', text: '—' }),
      h('div', { class: 'drive-tyre-wear' }, [h('div', { class: 'drive-tyre-wear-fill' })]),
      // How hard the tyre is actually being abused right now. It is the same
      // number the smoke in the 3D view is drawn from, so the panel and the
      // plume can never tell the player two different stories.
      h('div', { class: 'drive-tyre-smoke' }, [h('div', { class: 'drive-tyre-smoke-fill' })]),
    ]),
  );

  /* -------------------------------------------------------------- damage -- */
  // One bar per system, plus the scuff counter. A car that is bent has to look
  // bent in the HUD, not just drive worse.
  const damageBars = new Map<string, { fill: HTMLElement; value: HTMLElement }>();
  const damageSystems: Array<[string, string]> = [
    ['body', t('drive.damage.body')],
    ['aero', t('drive.damage.aero')],
    ['suspension', t('drive.damage.suspension')],
    ['engine', t('drive.damage.engine')],
  ];
  const damageRows = damageSystems.map(([id, label]) => {
    const fill = h('div', { class: 'drive-damage-fill' });
    const value = h('span', { class: 'drive-damage-value', text: '0%' });
    damageBars.set(id, { fill, value });
    return h('div', { class: 'drive-damage-row', attrs: { 'data-system': id } }, [
      h('span', { class: 'drive-damage-label', text: label }),
      h('div', { class: 'drive-damage-track' }, [fill]),
      value,
    ]);
  });
  const scuffValue = h('span', { class: 'drive-damage-scuffs', text: '0' });
  const damagePanel = h('div', { class: 'drive-panel drive-damage' }, [
    h('div', { class: 'micro', text: t('drive.damage.title') }),
    ...damageRows,
    h('div', { class: 'drive-damage-row' }, [
      h('span', { class: 'drive-damage-label', text: t('drive.damage.scuffs') }),
      scuffValue,
    ]),
  ]);
  const damageToast = h('div', { class: 'drive-damage-toast' });
  damageToast.style.display = 'none';
  let toastUntil = 0;

  const aeroValue = h('span', { class: 'drive-aero-value', text: '0 kg' });
  const wakeBadge = h('span', { class: 'drive-wake', text: t('drive.tow') });
  wakeBadge.style.display = 'none';

  const pausePanel = h('div', { class: 'drive-pause' }, [
    h('div', { class: 'drive-pause-card' }, [
      h('h2', { class: 'modal-title', text: t('drive.paused') }),
      h('p', { class: 'modal-sub', text: t('drive.hint') }),
      h('div', { class: 'row-actions', style: { marginTop: '18px' } }, [
        h('button', { class: 'primary-button', attrs: { type: 'button' }, on: { click: () => togglePause() } }, [
          h('span', { text: t('drive.resume') }),
        ]),
        h('button', { class: 'ghost-button', attrs: { type: 'button' }, on: { click: () => exit() } }, [
          h('span', { text: t('drive.exit') }),
        ]),
      ]),
    ]),
  ]);
  pausePanel.style.display = 'none';

  const overlay = h('div', { class: 'drive-overlay', attrs: { role: 'application', 'aria-label': t('drive.telemetry') } }, [
    canvas,
    h('div', { class: 'drive-hud' }, [
      h('div', { class: 'drive-hud-top' }, [
        h('div', { class: 'drive-panel drive-session' }, [
          h('div', { class: 'micro', text: `${car.shortName} · ${geometry.spec.name}` }),
          h('div', { class: 'drive-lap' }, [
            h('span', { text: t('drive.lap') }),
            h('strong', {}, [lapValue, h('span', { class: 'drive-lap-sep', text: '/' }), lapTotal]),
          ]),
          fuelValue,
          h('div', { class: 'drive-aero' }, [
            h('span', { class: 'micro', text: t('drive.downforce') }),
            aeroValue,
            wakeBadge,
          ]),
          h('div', { class: 'drive-map' }, [h('div', { class: 'micro', text: t('drive.trackMap') }), trackMapSvg]),
        ]),
        guidePanel,
        h('div', { class: 'drive-panel drive-tower' }, [
          h('div', { class: 'drive-tower-row' }, [h('span', { class: 'micro', text: t('drive.lap') }), currentTime]),
          h('div', { class: 'drive-tower-row' }, [h('span', { class: 'micro', text: t('drive.last') }), lastTime]),
          h('div', { class: 'drive-tower-row' }, [h('span', { class: 'micro', text: t('drive.best') }), bestTime]),
          h('div', { class: 'drive-sectors' }, sectorEls),
        ]),
      ]),
      h('div', { class: 'drive-badges' }, [flagDisplay, cameraControl, offTrackBadge, aidBadges, sourceBadge, fpsBadge]),
      h('div', { class: 'drive-hud-bottom' }, [
        h('div', { class: 'drive-panel drive-tyres' }, [
          h('div', { class: 'micro', text: t('drive.tyres') }),
          h('div', { class: 'drive-tyre-grid' }, tyreRows),
        ]),
        damagePanel,
        h('div', { class: 'drive-cluster' }, [
          h('div', { class: 'drive-rpm' }, [rpmFill, h('div', { class: 'drive-rpm-label' }, [rpmLabel, h('span', { class: 'micro', text: ` ${t('drive.rpm')}` })])]),
          h('div', { class: 'drive-gear-speed' }, [
            h('div', { class: 'drive-gear' }, [h('span', { class: 'micro', text: t('drive.gear') }), gearValue]),
            h('div', { class: 'drive-speed' }, [speedValue, h('span', { class: 'drive-speed-unit', text: 'km/h' })]),
          ]),
        ]),
        h('div', { class: 'drive-panel drive-aids' }, [
          h('div', { class: 'micro', text: t('drive.gMeter') }),
          h('div', { class: 'drive-g-meter' }, [h('span', { class: 'drive-g-cross-h' }), h('span', { class: 'drive-g-cross-v' }), gDot]),
          gText,
          h('div', { class: 'drive-bars' }, [
            h('div', { class: 'drive-bar' }, [h('span', { class: 'micro', text: t('drive.throttle') }), h('div', { class: 'drive-pedal' }, [throttleFill])]),
            h('div', { class: 'drive-bar' }, [h('span', { class: 'micro', text: t('drive.brake') }), h('div', { class: 'drive-pedal' }, [brakeFill])]),
            h('div', { class: 'drive-bar' }, [h('span', { class: 'micro', text: t('drive.ffb') }), h('div', { class: 'drive-bar-track' }, [ffbFill])]),
          ]),
        ]),
      ]),
    ]),
    damageToast,
    pausePanel,
  ]);

  /* --------------------------------------------------------------- loop -- */
  const input = new InputManager(document);
  input.attach();

  let scene: DriveScene | null = null;
  try {
    scene = new DriveScene(canvas, { geometry, car, opponentCount: opponentField.cars.length });
  } catch (error) {
    console.warn('[f-racing] driving renderer unavailable', error);
    overlay.classList.add('no-webgl');
    const note = h('div', { class: 'drive-no-webgl', text: t('drive.noWebgl') });
    overlay.append(note);
  }

  const flagSystem = new FlagSystem();
  const setCamera = (mode: DriveCameraMode) => {
    scene?.setCameraMode(mode);
    for (const button of cameraButtons) {
      const activeMode = button.dataset.camera === mode;
      button.classList.toggle('is-active', activeMode);
      button.setAttribute('aria-pressed', String(activeMode));
    }
  };
  cameraButtons.forEach((button) => button.addEventListener('click', () => {
    const mode = button.dataset.camera as DriveCameraMode | undefined;
    if (mode) setCamera(mode);
  }));

  // Sound. The click that opened this screen is the user gesture the browser
  // needs, so the context can start here; if the platform still refuses, the
  // sim keeps running silently rather than throwing.
  engineAudio.setVolumes({
    master: options.state.settings.masterVolume,
    engine: options.state.settings.engineVolume,
    tyres: options.state.settings.tyreVolume,
  });
  engineAudio.setMuted(false);
  void engineAudio.ensure();
  const soundBadge = h('span', { class: 'drive-sound', text: t('drive.sound.on') });
  fpsBadge.after(soundBadge);

  // Sign posts the car has already knocked down; the renderer needs the list
  // so they stay down for the rest of the session.
  const knockedSigns: number[] = [];

  let paused = false;
  let last = performance.now();
  let frameHandle = 0;
  let disposed = false;
  let frames = 0;
  let fpsClock = 0;
  let lastSpeedMs = 0;
  let playerS = 0;
  let playerLateralM = 0;

  const togglePause = () => {
    paused = !paused;
    pausePanel.style.display = paused ? 'grid' : 'none';
    last = performance.now();
  };

  const exit = () => {
    cleanup();
    options.onExit();
  };

  const onResize = () => scene?.resize();
  window.addEventListener('resize', onResize);

  const onKey = (event: KeyboardEvent) => {
    if (event.code === 'Escape') {
      if (paused) exit();
      else togglePause();
    }
    if (event.code === 'KeyP') togglePause();
    if (event.code === 'KeyR') { session.reset(); flagSystem.reset(); opponentField.reset(); }
    if (event.code === 'KeyV') {
      const modes: DriveCameraMode[] = ['chase', 'hood', 'cockpit'];
      const current = modes.findIndex((mode) => scene?.cameraMode === mode);
      setCamera(modes[(current + 1) % modes.length]!);
    }
    if (event.code === 'KeyM') {
      engineAudio.setMuted(!engineAudio.isMuted);
      soundBadge.textContent = engineAudio.isMuted ? t('drive.sound.off') : t('drive.sound.on');
      soundBadge.classList.toggle('is-off', engineAudio.isMuted);
    }
  };
  window.addEventListener('keydown', onKey);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frameHandle);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    input.detach();
    engineAudio.dispose();
    scene?.dispose();
    overlay.remove();
    active = null;
    document.body.classList.remove('is-driving');
  };

  /** Paint the damage bars. Any value above zero is a car that is not right. */
  const updateDamage = (damage: ReturnType<DriveSession['update']>['damage'], now: number) => {
    const panels = Object.values(damage.panels);
    const body = Math.max(0, ...panels);
    const aero = Math.max(damage.aero.front, damage.aero.rear, damage.aero.floor);
    const suspension = Math.max(...damage.suspension);
    const engine = Math.max(damage.engine, damage.gearbox);
    const values: Record<string, number> = { body, aero, suspension, engine };
    for (const [id, { fill, value }] of damageBars) {
      const amount = Math.min(1, values[id] ?? 0);
      fill.style.width = `${(amount * 100).toFixed(0)}%`;
      fill.classList.toggle('is-bad', amount > 0.55);
      fill.classList.toggle('is-warn', amount > 0.2 && amount <= 0.55);
      value.textContent = `${Math.round(amount * 100)}%`;
    }
    scuffValue.textContent = String(damage.scuffs);
    damagePanel.classList.toggle('is-damaged', damage.total > 0.05);
    if (now > toastUntil) damageToast.style.display = 'none';
  };

  const partName = (part: string): string => {
    const key = `drive.part.${part.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}` as I18nKey;
    return t(key);
  };

  const showToast = (text: string, tone: 'warn' | 'bad', now: number) => {
    damageToast.textContent = text;
    damageToast.dataset.tone = tone;
    damageToast.style.display = 'block';
    toastUntil = now + 3800;
  };

  const frame = (now: number) => {
    if (disposed) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    let driveInput: DriveInput = input.poll(dt, lastSpeedMs);
    if (paused) {
      driveInput = { ...driveInput, throttle: 0, brake: 1, steer: driveInput.steer };
    }
    const cautionActive = flagSystem.flag === 'yellow';
    const opponentStates = opponentField.update(paused ? 0 : dt, cautionActive);
    session.vehicle.setCarAhead(opponentField.wakeFor(playerS, playerLateralM));
    if (options.state.quickRace.nascarMode && cautionActive && lastSpeedMs > 22.2) {
      driveInput = {
        ...driveInput,
        throttle: 0,
        brake: Math.max(driveInput.brake, Math.min(0.8, 0.3 + (lastSpeedMs - 22.2) / 35)),
      };
    }

    const state = session.update(dt, {
      steer: driveInput.steer,
      throttle: driveInput.throttle,
      brake: driveInput.brake,
      clutch: driveInput.clutch,
      handbrake: driveInput.handbrake,
      shiftUp: driveInput.shiftUp,
      shiftDown: driveInput.shiftDown,
    });

    playerS = state.timing.s;
    playerLateralM = state.timing.lateralM;
    const flag = flagSystem.update(dt, state.timing.offTrack, state.events, session.finished);
    const flagText = options.state.settings.language === 'ru'
      ? { green: ['ЗЕЛЁНЫЙ', 'ГОНКА'], yellow: ['ЖЁЛТЫЙ', 'СБРОСИТЬ СКОРОСТЬ · ОБГОН ЗАПРЕЩЁН'], checkered: ['КЛЕТЧАТЫЙ', 'ФИНИШ'] }[flag]
      : { green: ['GREEN', 'RACE'], yellow: ['YELLOW', 'SLOW DOWN · NO OVERTAKING'], checkered: ['CHECKERED', 'FINISH'] }[flag];
    flagDisplay.className = `drive-flag is-${flag}`;
    const flagName = flagDisplay.querySelector('.drive-flag-name');
    const flagMessage = flagDisplay.querySelector('.drive-flag-message');
    if (flagName) flagName.textContent = flagText[0];
    if (flagMessage) flagMessage.textContent = flagText[1];

    // Damage first: it is what the player hears and sees, and it changes what
    // the car does next frame.
    for (const event of state.events) {
      if (event.type === 'impact') {
        engineAudio.crash(0.35 + 0.65 * event.intensity);
        if (event.intensity > 0.45) showToast(t('drive.toast.impact'), 'bad', now);
      } else if (event.type === 'scuff') {
        engineAudio.scrape(0.3 + 0.7 * event.intensity);
      } else if (event.type === 'sign' && event.sign !== undefined) {
        // A braking board is a bang and a bit of paint, not a crash.
        knockedSigns.push(event.sign);
        engineAudio.crash(0.2 + 0.3 * event.intensity);
        engineAudio.scrape(0.4);
      } else if (event.type === 'detached' && event.part) {
        engineAudio.crash(0.5);
        showToast(`${t('drive.toast.lost')}: ${partName(event.part)}`, 'bad', now);
      } else if (event.type === 'write-off') {
        showToast(t('drive.toast.writeOff'), 'bad', now);
      }
    }
    updateDamage(state.damage, now);

    lastSpeedMs = state.telemetry.speedMs;
    input.setForceFeedback(state.feedback);
    input.flush(dt);

    // What the tyres are actually rolling on. The smoke needs it — asphalt
    // burns, gravel and grass only raise dust — and so does the audio.
    const halfWidth = geometry.spec.widthM / 2;
    const lateral = state.timing.lateralM;
    const surface: TyreSurface = state.timing.offTrack
      ? Math.abs(lateral) > halfWidth + 8 ? 'grass' : 'gravel'
      : Math.abs(lateral) > halfWidth - 1.2 ? 'kerb' : 'asphalt';
    const smokeSurface = surface === 'asphalt' ? 'asphalt' : surface === 'kerb' ? 'kerb' : surface === 'grass' ? 'grass' : 'gravel';
    const carSmoke = smokeSources(
      state.telemetry.wheels.map((wheel) => ({
        slideSpeedMs: wheel.slideSpeedMs,
        surfaceTempC: wheel.surfaceTempC,
        loadN: wheel.loadN,
        forceN: Math.hypot(wheel.fx, wheel.fy),
        sliding: wheel.spinning || wheel.locked || Math.abs(wheel.slipAngleRad) > 0.12,
        locked: wheel.locked,
        spinning: wheel.spinning,
      })),
      { surface: smokeSurface, trackTempC: weather.trackTempC },
    );

    opponentStates.forEach((opponent, index) => {
      const dot = opponentDots[index];
      if (!dot) return;
      dot.setAttribute('cx', String(mapOx + (opponent.x - bounds.minX) * mapScale));
      dot.setAttribute('cy', String(mapOy + (opponent.z - bounds.minZ) * mapScale));
    });

    scene?.render(
      {
        x: state.telemetry.x,
        z: state.telemetry.z,
        yaw: state.telemetry.yaw,
        speedMs: state.telemetry.speedMs,
        steerRad: state.telemetry.steerRad,
        elevationM: state.elevationM,
        throttle: driveInput.throttle,
        brake: driveInput.brake,
        wheels: state.telemetry.wheels.map((wheel) => ({
          angularSpeedRad: wheel.angularSpeedRad,
          radiusM: wheel.radiusM,
        })),
        smoke: carSmoke,
        trackTempC: weather.trackTempC,
        gear: state.telemetry.gear,
        rpm: state.telemetry.rpm,
        damage: state.damage,
        knockedSigns,
        opponents: opponentStates,
      },
      dt,
    );

    // Audio gets the same numbers the dashboard does, and now the tyre squeal
    // is driven by the contact patch — the sliding speed and the tread
    // temperature — instead of by the steering wheel. Slip ratio alone said
    // nothing about a car that is sideways with its wheels still turning.
    const worstSlideMs = state.telemetry.wheels.reduce((worst, wheel) => Math.max(worst, wheel.slideSpeedMs), 0);
    const worstTempC = state.telemetry.wheels.reduce((worst, wheel) => Math.max(worst, wheel.surfaceTempC), 0);
    const audioState: DrivingAudioState = {
      rpm: state.telemetry.rpm,
      throttle: driveInput.throttle,
      brake: driveInput.brake,
      speedMs: state.telemetry.speedMs,
      gear: state.telemetry.gear,
      slipRatio: state.telemetry.wheels.reduce((sum, wheel) => sum + Math.abs(wheel.slipRatio), 0) / 4,
      patchSlipMs: worstSlideMs,
      treadTempC: worstTempC,
      steer: driveInput.steer,
      lateralM: lateral,
      halfWidthM: halfWidth,
      offTrack: state.timing.offTrack,
      travelledM: Math.abs(state.telemetry.speedMs) * dt,
      limiter: state.telemetry.rpm > car.engine.redlineRpm * 0.985,
      onKerb: surface === 'kerb',
    };
    engineAudio.update(audioState, dt);

    updateHud(state, driveInput, car, carSmoke);

    frames += 1;
    fpsClock += dt;
    if (fpsClock > 0.5) {
      fpsBadge.textContent = `${Math.round(frames / fpsClock)} fps`;
      frames = 0;
      fpsClock = 0;
    }

    frameHandle = requestAnimationFrame(frame);
  };

  const updateHud = (
    state: ReturnType<DriveSession['update']>,
    driveInput: DriveInput,
    spec: CarSpec,
    wheelSmoke: readonly SmokeSource[],
  ) => {
    const { telemetry, timing } = state;
    speedValue.textContent = String(Math.round(Math.abs(telemetry.speedMs) * 3.6));
    gearValue.textContent = telemetry.rpm < spec.engine.idleRpm * 1.35 && Math.abs(telemetry.speedMs) < 1 ? 'N' : String(telemetry.gear);
    const rpmFraction = Math.min(1, telemetry.rpm / spec.engine.redlineRpm);
    rpmFill.style.width = `${rpmFraction * 100}%`;
    rpmFill.classList.toggle('is-limiter', rpmFraction > 0.94);
    rpmLabel.textContent = String(Math.round(telemetry.rpm));

    lapValue.textContent = String(Math.min(timing.lap, options.laps || timing.lap));
    currentTime.textContent = formatTime(timing.currentS);
    lastTime.textContent = timing.lastS === null ? '—' : formatTime(timing.lastS);
    bestTime.textContent = timing.bestS === null ? '—' : formatTime(timing.bestS);
    timing.sectors.forEach((sector, index) => {
      const el = sectorEls[index]!;
      el.textContent = sector === null ? '—' : sector.toFixed(2);
      const best = timing.bestSectors[index];
      el.classList.toggle('is-best', sector !== null && best !== null && Math.abs(sector - best) < 0.001);
    });

    offTrackBadge.classList.toggle('is-visible', timing.offTrack);
    throttleFill.style.height = `${driveInput.throttle * 100}%`;
    brakeFill.style.height = `${driveInput.brake * 100}%`;
    const feedback = input.feedback;
    ffbFill.style.width = `${Math.abs(feedback) * 100}%`;
    ffbFill.style.marginLeft = feedback >= 0 ? '0' : 'auto';
    ffbFill.style.marginRight = feedback >= 0 ? 'auto' : '0';

    const gx = Math.max(-1.5, Math.min(1.5, telemetry.ax / 9.81));
    const gy = Math.max(-1.5, Math.min(1.5, telemetry.ay / 9.81));
    gDot.style.transform = `translate(${gy * 33}%, ${-gx * 33}%)`;
    gText.textContent = `${Math.hypot(gx, gy).toFixed(1)} g`;

    const labels: Record<string, string> = {
      keyboard: t('drive.source.keyboard'),
      gamepad: t('drive.source.gamepad'),
      wheel: t('drive.source.wheel'),
      none: t('drive.source.none'),
    };
    sourceBadge.textContent = labels[driveInput.source] ?? t('drive.source.none');
    sourceBadge.dataset.source = driveInput.source;
    fuelValue.textContent = `${t('drive.fuel')} ${telemetry.fuelL.toFixed(1)} L`;
    // Downforce in kilograms is how a driver talks about it, and it is the
    // number that falls when the front end has been into a wall.
    aeroValue.textContent = `${Math.round(telemetry.aeroDownforceN / 9.81)} kg`;
    aeroValue.classList.toggle('is-low', telemetry.aeroDownforceN / 9.81 < 200 && Math.abs(telemetry.speedMs) > 30);
    wakeBadge.style.display = telemetry.wake > 0.05 ? 'inline-flex' : 'none';
    if (telemetry.wake > 0.05) wakeBadge.textContent = `${t('drive.tow')} ${Math.round(telemetry.wake * 100)}%`;

    // Where to go next.
    const corner = nextCorner(geometry, timing.s);
    if (corner) {
      const distance = ((corner.startS - timing.s) % geometry.lengthM + geometry.lengthM) % geometry.lengthM;
      guideLabel.textContent = corner.label;
      guideDistance.textContent = `${Math.round(distance)} m`;
      guideDirection.textContent = `${corner.direction === 'left' ? t('drive.corner.left') : t('drive.corner.right')} · ${Math.round(corner.radiusM)} m`;
      guidePanel.dataset.direction = corner.direction;
      guidePanel.classList.toggle('is-close', distance < 70);
    }
    carDot.setAttribute('cx', String(mapOx + (telemetry.x - bounds.minX) * mapScale));
    carDot.setAttribute('cy', String(mapOy + (telemetry.z - bounds.minZ) * mapScale));

    telemetry.wheels.forEach((wheel, index) => {
      const el = tyreRows[index]!;
      const temp = el.querySelector('.drive-tyre-temp');
      const press = el.querySelector('.drive-tyre-press');
      const wear = el.querySelector('.drive-tyre-wear-fill') as HTMLElement | null;
      const smokeFill = el.querySelector('.drive-tyre-smoke-fill') as HTMLElement | null;
      if (temp) temp.textContent = `${wheel.surfaceTempC.toFixed(0)}°`;
      if (press) press.textContent = `${wheel.pressureKpa.toFixed(0)}`;
      if (wear) wear.style.width = `${wheel.wear * 100}%`;
      // The smoke bar is the same 0…1 the 3D plume is drawn from, so a tyre
      // that is smoking in the view is smoking on the panel.
      const smoke = wheelSmoke[index]?.intensity ?? 0;
      if (smokeFill) smokeFill.style.width = `${Math.round(smoke * 100)}%`;
      el.classList.toggle('is-hot', wheel.surfaceTempC > 115);
      el.classList.toggle('is-cold', wheel.surfaceTempC < 70);
      el.classList.toggle('is-sliding', wheel.spinning || wheel.locked);
      el.classList.toggle('is-smoking', smoke > 0.05);
    });
  };

  active = { overlay, session, scene, input, dispose: cleanup };
  document.body.append(overlay);
  document.body.classList.add('is-driving');
  overlay.addEventListener('click', () => canvas.focus?.());
  frameHandle = requestAnimationFrame(frame);
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}:${rest.toFixed(3).padStart(6, '0')}`;
}
