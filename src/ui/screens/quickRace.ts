import type { ValidationIssue } from '../../core/session';
import type { TrackGeometry } from '../../core/types';
import { sampleAt } from '../../core/track';
import { estimateLapTime, fuelPerLapL, raceDistanceKm, validateConfig } from '../../core/session';
import { selectCar, selectTrack, setSection, updateQuickRace } from '../../core/state';
import { CARS, getCar, getCarClass } from '../../data/cars';
import { TRACK_SPECS, getTrackGeometry } from '../../data/tracks';
import { WEATHER, getWeather } from '../../data/weather';
import { formatLapTime, formatPower, formatSpeed } from '../../core/format';
import { card, chip, h, icon, numberField, pick, sectionHeader, slider, toggle, trackMap } from '../dom';
import type { UiContext } from '../app';

const WEATHER_CODE: Record<string, string> = {
  'dry-clear': 'CLR',
  'dry-overcast': 'OVC',
  'damp': 'DMP',
  'light-rain': 'L-R',
  'heavy-rain': 'H-R',
  'storm': 'STM',
};

export function issuesList(context: UiContext, issues: ValidationIssue[]): HTMLElement {
  if (issues.length === 0) {
    return h('div', { class: 'all-clear' }, [icon('check'), h('span', { text: context.t('screen.quickRace.allClear') })]);
  }
  return h('div', { class: 'issues' }, issues.map((issue) =>
    h('div', { class: `issue issue-${issue.severity}` }, [
      icon(issue.severity === 'error' ? 'alert' : issue.severity === 'warning' ? 'alert' : 'info'),
      h('span', { text: context.t(issue.key, issue.params) }),
    ]),
  ));
}

function metric(label: string, value: string, unit?: string): HTMLElement {
  return h('div', { class: 'metric' }, [
    h('div', {}, [
      h('span', { class: 'metric-value', text: value }),
      unit ? h('span', { class: 'metric-unit', text: unit }) : null,
    ]),
    h('div', { class: 'metric-label', text: label }),
  ]);
}

/** Turn labels are projected from the physical centreline, not painted on an image. */
function mapTurnMarks(geometry: TrackGeometry): Array<{ x: number; y: number; label: string }> {
  const { minX, maxX, minZ, maxZ } = geometry.bounds;
  const span = Math.max(maxX - minX, maxZ - minZ) || 1;
  const scale = 100 / span;
  const ox = (100 - (maxX - minX) * scale) / 2;
  const oy = (100 - (maxZ - minZ) * scale) / 2;
  return geometry.corners.map((corner, index) => {
    const apex = sampleAt(geometry, corner.apexS);
    return { x: ox + (apex.x - minX) * scale, y: oy + (apex.z - minZ) * scale, label: `T${index + 1}` };
  });
}

export function renderQuickRace(context: UiContext): HTMLElement {
  const { state, t } = context;
  const car = getCar(state.selection.carId);
  const geometry = getTrackGeometry(state.selection.trackId);
  const spec = geometry.spec;
  const weather = getWeather(state.quickRace.weatherId);
  const issues = validateConfig(state, 'quick-race');
  const lapEstimate = estimateLapTime(car, geometry);
  const fuelPerLap = fuelPerLapL(car, geometry);

  const trackCard = card({
    title: t('screen.quickRace.track'),
    subtitle: `${spec.city} · ${t(`track.direction.${spec.direction}`)} · ${geometry.corners.length} ${t('track.corners').toLowerCase()}`,
    actions: [chip(spec.countryCode, 'accent')],
    children: [
      h('div', { class: 'track-hero' }, [
        h('div', { class: 'map-wrap' }, [
          trackMap({
            path: geometry.svgPath,
            accent: spec.accent,
            start: geometry.mapStart,
            sectorMarks: geometry.mapSectors,
            turnMarks: spec.id === 'daytona' ? mapTurnMarks(geometry) : undefined,
          }),
          h('div', { class: 'map-watermark', text: `${spec.name} · ${(geometry.lengthM / 1000).toFixed(3)} km` }),
        ]),
        h('div', {}, [
          h('div', { class: 'grid grid-2' }, [
            metric(t('track.length'), (geometry.lengthM / 1000).toFixed(2), 'km'),
            metric(t('track.corners'), String(geometry.corners.length)),
            metric(t('track.longestStraight'), String(Math.round(geometry.longestStraightM)), t('common.meters')),
            metric(t('screen.quickRace.referenceLap'), formatLapTime(spec.referenceLapS)),
          ]),
          h('div', { class: 'sector-bar' }, [
            h('span', { style: { flex: String(geometry.sectorSplitsM[0]) } }),
            h('span', { style: { flex: String(geometry.sectorSplitsM[1] - geometry.sectorSplitsM[0]) } }),
            h('span', { style: { flex: String(geometry.lengthM - geometry.sectorSplitsM[1]) } }),
          ]),
          h('div', { class: 'row', style: { marginTop: '12px' } },
            spec.tagsRu && state.settings.language === 'ru'
              ? spec.tagsRu.map((tag) => chip(tag))
              : spec.tagsEn.map((tag) => chip(tag)),
          ),
        ]),
      ]),
      h('div', { class: 'divider' }),
      h('div', { class: 'pick-list' }, TRACK_SPECS.map((trackSpec) => {
        const geo = getTrackGeometry(trackSpec.id);
        return pick({
          active: trackSpec.id === spec.id,
          accent: trackSpec.accent,
          className: 'track-tile',
          onClick: () => selectTrack(trackSpec.id),
          children: [
            trackMap({ path: geo.svgPath, accent: trackSpec.accent }),
            h('span', { class: 'pick-name', text: trackSpec.name }),
            h('span', { class: 'pick-meta', text: `${(geo.lengthM / 1000).toFixed(2)} km · ${geo.corners.length} ${t('track.corners').toLowerCase()}` }),
          ],
        });
      })),
    ],
  });

  const weatherCard = card({
    title: t('screen.quickRace.weather'),
    subtitle: `${weather.airTempC}° / ${weather.trackTempC}° · ${t('weather.grip')} ${Math.round(weather.gripMultiplier * 100)}%`,
    children: [
      h('div', { class: 'pick-list' }, WEATHER.map((preset) =>
        pick({
          active: preset.id === weather.id,
          accent: preset.standingWater > 0.5 ? '#38d6e6' : '#ffc53d',
          className: 'weather-tile',
          onClick: () => updateQuickRace({ weatherId: preset.id }),
          children: [
            h('span', { class: 'weather-icon', text: WEATHER_CODE[preset.id] ?? '—' }),
            h('span', { class: 'pick-name', text: t(`weather.${preset.id}`) }),
            h('span', { class: 'pick-meta', text: `${preset.rainMmH.toFixed(1)} mm/h` }),
          ],
        }),
      )),
      h('div', { class: 'divider' }),
      slider({
        label: t('screen.quickRace.timeOfDay'),
        focusKey: 'qr-time',
        value: Number(state.quickRace.timeOfDay.slice(0, 2)) * 60 + Number(state.quickRace.timeOfDay.slice(3)),
        min: 0,
        max: 23 * 60 + 45,
        step: 15,
        format: (value) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`,
        onCommit: (value) =>
          updateQuickRace({
            timeOfDay: `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`,
          }),
      }),
    ],
  });

  const carCard = card({
    title: t('screen.quickRace.car'),
    subtitle: `${car.manufacturer} · ${car.year}`,
    actions: [chip(getCarClass(car.classId).code, 'accent')],
    children: [
      h('div', { class: 'pick-list' }, CARS.map((item) => {
        const itemClass = getCarClass(item.classId);
        return pick({
          active: item.id === car.id,
          accent: item.accentHex,
          onClick: () => selectCar(item.id),
          children: [
            h('span', { class: 'pick-meta', text: itemClass.code }),
            h('span', { class: 'pick-name', text: item.shortName }),
            h('span', { class: 'pick-meta', text: `${formatPower(item.engine.peakPowerKw, state.settings.units)} · ${item.massKg} kg` }),
          ],
        });
      })),
      h('div', { class: 'divider' }),
      h('p', { class: 'field-hint', text: state.settings.language === 'ru' ? car.blurbRu : car.blurbEn }),
      h('div', { class: 'row-between', style: { marginTop: '12px' } }, [
        h('span', { class: 'micro', text: `${t('screen.garage.topSpeed')} ${formatSpeed(car.topSpeedKph, state.settings.units)}` }),
        h('span', { class: 'micro', text: `${t('screen.garage.accel')} ${car.zeroToHundredS.toFixed(1)} s` }),
      ]),
    ],
  });

  const raceCard = card({
    title: t('screen.garage.chassis'),
    subtitle: t('screen.quickRace.estimate'),
    children: [
      h('div', { class: 'grid grid-2' }, [
        metric(t('screen.quickRace.estLap'), formatLapTime(lapEstimate)),
        metric(t('screen.quickRace.estRace'), formatLapTime(lapEstimate * state.quickRace.laps)),
        metric(t('screen.weekend.raceDistance'), raceDistanceKm(state.quickRace.laps, geometry).toFixed(1), 'km'),
        metric(t('screen.quickRace.estFuel'), fuelPerLap.toFixed(2), 'L'),
      ]),
      h('div', { class: 'divider' }),
      slider({
        label: t('screen.quickRace.opponents'),
        focusKey: 'qr-opponents',
        value: state.quickRace.opponents,
        min: 0,
        max: 30,
        format: (value) => `${value}`,
        onCommit: (value) => updateQuickRace({ opponents: value }),
      }),
      toggle({
        label: state.settings.language === 'ru' ? 'Режим NASCAR · плотный пелотон' : 'NASCAR mode · close pack racing',
        value: state.quickRace.nascarMode,
        hint: state.settings.language === 'ru'
          ? 'Слипстрим, плотная борьба, жёлтые флаги и рестарт пелотона. Можно выключить в любой момент.'
          : 'Drafting, close pack racing, cautions and pack restarts. Can be switched off any time.',
        onChange: (nascarMode) => updateQuickRace({ nascarMode }),
      }),
      slider({
        label: t('screen.quickRace.difficulty'),
        focusKey: 'qr-difficulty',
        value: state.quickRace.difficulty,
        min: 0,
        max: 100,
        format: (value) =>
          `${value}% · ${
            value < 25
              ? t('difficulty.rookie')
              : value < 55
                ? t('difficulty.amateur')
                : value < 85
                  ? t('difficulty.pro')
                  : t('difficulty.alien')
          }`,
        hint: t('difficulty.hint'),
        onCommit: (value) => updateQuickRace({ difficulty: value }),
      }),
      slider({
        label: t('screen.quickRace.discipline'),
        focusKey: 'qr-discipline',
        value: state.quickRace.discipline,
        min: 0,
        max: 100,
        format: (value) => `${value}%`,
        onCommit: (value) => updateQuickRace({ discipline: value }),
      }),
      numberField({
        label: t('screen.quickRace.laps'),
        focusKey: 'qr-laps',
        value: state.quickRace.laps,
        min: 1,
        max: 200,
        unit: t('common.laps'),
        onCommit: (value) => updateQuickRace({ laps: value }),
      }),
    ],
  });

  const rules = state.ruleset;
  const rulesCard = card({
    title: t('screen.quickRace.rules'),
    subtitle: t('screen.quickRace.rulesHint'),
    actions: [
      h('button', {
        class: 'ghost-button',
        attrs: { type: 'button' },
        on: { click: () => setSection('race-control') },
      }, [icon('radio'), h('span', { text: t('nav.raceControl') })]),
    ],
    children: [
      h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px' } }, [
        chip(t(`screen.raceControl.preset.${rules.presetId}`), 'accent'),
        chip(`${t('screen.raceControl.summary.limits')}: ${rules.trackLimits.enabled ? `${rules.trackLimits.toleranceCm} cm` : t('common.off')}`),
        chip(`${t('screen.raceControl.summary.yellow')}: ${rules.yellowFlags.enabled ? t(`rule.mode.${rules.yellowFlags.mode}`) : t('common.off')}`),
        chip(`${t('screen.raceControl.summary.sc')}: ${rules.safetyCar.enabled ? `${rules.safetyCar.minLaps}–${rules.safetyCar.maxLaps} L` : t('common.off')}`),
        chip(`${t('screen.raceControl.summary.red')}: ${rules.redFlag.enabled ? t('common.on') : t('common.off')}`),
        chip(`${t('screen.garage.aids')}: ${Object.values(state.settings.assists).filter(Boolean).length}`),
      ]),
      h('div', { class: 'divider' }),
      h('div', { class: 'micro', text: t('screen.quickRace.checklist') }),
      h('div', { style: { marginTop: '10px' } }, [issuesList(context, issues)]),
    ],
  });

  const launch = h('div', { class: 'launch-wrap' }, [
    h('button', {
      class: 'launch-button is-drive',
      attrs: { type: 'button', title: t('launch.driveFromMenuHint') },
      on: { click: () => context.driveNow() },
    }, [icon('flag', 'icon launch-icon'), h('span', { text: t('launch.driveFromMenu') })]),
    h('button', {
      class: 'launch-button is-secondary',
      attrs: { type: 'button' },
      on: { click: () => context.launch('quick-race') },
    }, [icon('check', 'icon launch-icon'), h('span', { text: t('screen.quickRace.launch') })]),
    h('span', { class: 'launch-hint', text: 'SHIFT + ENTER' }),
  ]);

  return h('div', { class: 'screen' }, [
    sectionHeader({
      eyebrow: 'MODE 01 / QUICK RACE',
      title: t('screen.quickRace.title'),
      subtitle: t('screen.quickRace.subtitle'),
      actions: [launch],
    }),
    h('div', { class: 'grid grid-2' }, [
      h('div', { class: 'stack' }, [trackCard, weatherCard]),
      h('div', { class: 'stack' }, [carCard, raceCard, rulesCard]),
    ]),
    h('div', { style: { marginTop: '16px' } }, [
      card({
        title: t('screen.quickRace.checklist'),
        subtitle: `${weather.airTempC}° ${t('weather.air')} · ${weather.trackTempC}° ${t('weather.track')} · ${t('weather.grip')} ${Math.round(weather.gripMultiplier * 100)}%`,
        children: [issuesList(context, issues)],
      }),
    ]),
  ]);
}
