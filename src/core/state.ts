import type {
  AppState,
  Language,
  MenuSectionId,
  Profile,
  Ruleset,
  Settings,
  UnitSystem,
} from './types';
import { rulesetForPreset, defaultWeekendSessions } from '../data/rulesets';

/**
 * Application state: everything the menu layer owns. The simulation gets an
 * immutable snapshot (SessionLaunchRequest) built from it — never this object.
 *
 * Persistence is local (localStorage) and versioned; unknown or older payloads
 * are merged over the defaults so a shape change can never brick the UI.
 */

const STORAGE_KEY = 'fracing.appstate.v1';
// 4: add a toggleable NASCAR race mode and make the Cup car / Daytona oval the default.
const SCHEMA_VERSION = 4;

export const DEFAULT_PROFILE: Profile = {
  driverName: 'Alex Volkov',
  countryCode: 'BY',
  number: 21,
  team: 'Volkovo Motorsport',
  licence: 'd',
  irating: 1487,
  safetyRating: 2.84,
  starts: 62,
  wins: 5,
  podiums: 17,
  poles: 3,
};

export const DEFAULT_SETTINGS: Settings = {
  language: 'ru',
  units: 'metric',
  physicsHz: 1000,
  renderQuality: 'high',
  fovDeg: 58,
  cameraShakePct: 45,
  masterVolume: 80,
  engineVolume: 85,
  tyreVolume: 70,
  spotterVolume: 75,
  showTelemetryHud: true,
  reducedMotion: false,
  assists: {
    autoClutch: true,
    autoBlip: true,
    stabilityControl: false,
    antiLockBrakes: true,
    // Every GT3 in the world runs traction control; turning it off is a choice,
    // not the default. ABS likewise. Stability control is not standard fit.
    tractionControl: true,
  },
};

export function createDefaultState(): AppState {
  return {
    version: SCHEMA_VERSION,
    profile: { ...DEFAULT_PROFILE },
    settings: { ...DEFAULT_SETTINGS, assists: { ...DEFAULT_SETTINGS.assists } },
    selection: { carId: 'falcon-cup-nextgen', trackId: 'daytona' },
    setups: {},
    quickRace: {
      nascarMode: true,
      opponents: 12,
      difficulty: 62,
      laps: 12,
      weatherId: 'dry-clear',
      timeOfDay: '14:00',
      discipline: 70,
    },
    weekend: {
      sessions: defaultWeekendSessions(12),
      weatherId: 'dry-overcast',
      timeOfDay: '11:00',
      seed: 20260101,
      dynamicWeather: true,
      useSharedRuleset: false,
    },
    ruleset: rulesetForPreset('pro'),
    section: 'quick-race',
    launchCount: 0,
  };
}

type Listener = (state: AppState, prev: AppState) => void;

/**
 * Tiny observable store. Depth-limited structural sharing keeps reference
 * equality meaningful for the render layer (only changed branches re-render).
 */
class Store {
  private state: AppState;
  private listeners = new Set<Listener>();
  private saveTimer: number | null = null;

  constructor() {
    this.state = loadState();
    window.addEventListener('beforeunload', () => this.flush());
  }

  get(): AppState {
    return this.state;
  }

  set(updater: (draft: AppState) => AppState | void): void {
    const prev = this.state;
    const result = updater(this.state);
    const next = result === undefined ? this.state : result;
    if (next === prev) return;
    this.state = { ...next, version: SCHEMA_VERSION };
    for (const listener of this.listeners) listener(this.state, prev);
    this.scheduleSave();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) return;
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 250);
  }

  flush(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Storage can be full or blocked (private mode); the app stays usable.
    }
  }

  reset(): void {
    const fresh = createDefaultState();
    this.set(() => fresh);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep merge stored values over defaults, ignoring unknown shapes. */
function mergeDefaults<T>(defaults: T, stored: unknown): T {
  if (!isRecord(defaults) || !isRecord(stored)) {
    return (typeof stored === typeof defaults ? stored : defaults) as T;
  }
  const out: Record<string, unknown> = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (key in stored) {
      out[key] = mergeDefaults((defaults as Record<string, unknown>)[key], stored[key]);
    }
  }
  return out as T;
}

function loadState(): AppState {
  const defaults = createDefaultState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return defaults;
    if (parsed.version !== SCHEMA_VERSION) return defaults;
    const merged = mergeDefaults(defaults, parsed);
    // Session plans are user-editable lists; keep stored ones if they look sane.
    return merged;
  } catch {
    return defaults;
  }
}

export const store = new Store();

/* ------------------------------------------------------------- actions -- */

export function setSection(section: MenuSectionId): void {
  store.set((s) => ({ ...s, section }));
}

export function setLanguage(language: Language): void {
  store.set((s) => ({ ...s, settings: { ...s.settings, language } }));
}

export function setUnits(units: UnitSystem): void {
  store.set((s) => ({ ...s, settings: { ...s.settings, units } }));
}

export function updateSettings(patch: Partial<Settings>): void {
  store.set((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
}

export function updateAssists(patch: Partial<Settings['assists']>): void {
  store.set((s) => ({
    ...s,
    settings: { ...s.settings, assists: { ...s.settings.assists, ...patch } },
  }));
}

export function updateProfile(patch: Partial<Profile>): void {
  store.set((s) => ({ ...s, profile: { ...s.profile, ...patch } }));
}

export function setSetup(key: string, setup: AppState['setups'][string]): void {
  store.set((s) => ({ ...s, setups: { ...s.setups, [key]: setup } }));
}

export function selectCar(carId: string): void {
  store.set((s) => ({ ...s, selection: { ...s.selection, carId } }));
}

export function selectTrack(trackId: string): void {
  store.set((s) => ({ ...s, selection: { ...s.selection, trackId } }));
}

export function updateQuickRace(patch: Partial<AppState['quickRace']>): void {
  store.set((s) => ({ ...s, quickRace: { ...s.quickRace, ...patch } }));
}

export function updateWeekend(patch: Partial<AppState['weekend']>): void {
  store.set((s) => ({ ...s, weekend: { ...s.weekend, ...patch } }));
}

export function setRuleset(ruleset: Ruleset): void {
  store.set((s) => ({ ...s, ruleset }));
}

export function applyRulesetPreset(id: Ruleset['presetId']): void {
  setRuleset(rulesetForPreset(id));
}

/** Mutate one rule group, marking the ruleset as custom. */
export function updateRulesetGroup<K extends keyof Ruleset>(
  group: K,
  patch: Partial<Ruleset[K]>,
): void {
  store.set((s) => {
    const current = s.ruleset[group];
    if (typeof current !== 'object' || current === null) return s;
    return {
      ...s,
      ruleset: {
        ...s.ruleset,
        presetId: 'custom',
        [group]: { ...(current as object), ...(patch as object) },
      },
    };
  });
}

export function bumpLaunchCount(): void {
  store.set((s) => ({ ...s, launchCount: s.launchCount + 1 }));
}
