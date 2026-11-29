import type { CarClass, CarSpec } from '../core/types';

/**
 * Car classes. Codes are shown in UI badges; accents drive the 3D showroom
 * and the class colour used across the interface.
 */
export const CAR_CLASSES: CarClass[] = [
  { id: 'gt3', code: 'GT3', nameRu: 'GT3', nameEn: 'GT3', accent: '#ff4a1c' },
  { id: 'nascar', code: 'CUP', nameRu: 'NASCAR Cup', nameEn: 'NASCAR Cup', accent: '#ffb21a' },
];

/**
 * One car. The GT3-R is the benchmark class of the sim: soft aero, big brakes,
 * 1290 kg and electronics that hide exactly as much as a real GT3 does. Every
 * other car in the old garage was a paper exercise — one car done properly beats
 * six tuned by feel, and the damage model below is written against this chassis.
 */
export const CARS: CarSpec[] = [
  {
    id: 'falcon-gt3r',
    name: 'Falcon GT3-R',
    shortName: 'GT3-R',
    classId: 'gt3',
    manufacturer: 'Falcon Automotive',
    model: 'GT3-R',
    year: 2024,
    massKg: 1290,
    driverMassKg: 0,
    fuelCapacityL: 100,
    weightDistFrontPct: 54,
    wheelbaseMm: 2700,
    trackWidthMm: 1680,
    centreOfGravityMm: 400,
    engine: {
      layout: 'V8 · 4.2',
      displacementCc: 4200,
      aspiration: 'na',
      peakPowerKw: 405,
      peakPowerRpm: 7000,
      peakTorqueNm: 600,
      redlineRpm: 7600,
      idleRpm: 1000,
      curve: [
        { rpm: 1500, nm: 450 },
        { rpm: 2500, nm: 540 },
        { rpm: 4000, nm: 585 },
        { rpm: 5500, nm: 600 },
        { rpm: 6500, nm: 575 },
        { rpm: 7600, nm: 480 },
      ],
    },
    aero: { downforceKgAt200: 900, dragCoefficient: 0.55, frontalAreaM2: 2.1, balanceFrontPct: 45 },
    tyre: {
      compound: 'slick-medium',
      frontWidthMm: 300,
      rearWidthMm: 325,
      rimIn: 18,
      peakMu: 1.58,
      peakSlipAngleDeg: 5.8,
      operatingTempC: [75, 110],
      wearPerKm: 0.0015,
      pressureColdKpa: 165,
      thermalMass: 1.4,
    },
    drivetrain: 'rwd',
    gearbox: { gears: 6, type: 'sequential', shiftTimeS: 0.045,
      ratios: [2.681, 2.153, 1.73, 1.389, 1.116, 0.896],
      finalDrive: 3.5,
      efficiency: 0.95,
    },
    brakes: { discFrontMm: 390, discRearMm: 355, biasFrontPct: 56, maxTorqueNm: 9400 },

    aids: ['ABS', 'TC'],
    accentHex: '#ff4a1c',
    topSpeedKph: 300,
    zeroToHundredS: 3.2,
    blurbRu:
      'Мягкая аэродинамика, злые тормоза и электроника, которую надо уметь отключать. Эталон класса GT3.',
    blurbEn:
      'Compliant aero, ferocious brakes and electronics you must learn to switch off. The GT3 benchmark.',
  },
  {
    id: 'falcon-cup-nextgen',
    name: 'Falcon Cup Next Gen',
    shortName: 'Cup Next Gen',
    classId: 'nascar',
    manufacturer: 'Falcon Automotive',
    model: 'Cup Next Gen',
    year: 2026,
    massKg: 1520,
    driverMassKg: 80,
    fuelCapacityL: 75,
    weightDistFrontPct: 53,
    wheelbaseMm: 2794,
    trackWidthMm: 1900,
    centreOfGravityMm: 520,
    engine: {
      layout: 'V8 · 5.8', displacementCc: 5800, aspiration: 'na',
      peakPowerKw: 522, peakPowerRpm: 7600, peakTorqueNm: 690,
      redlineRpm: 9000, idleRpm: 1100,
      curve: [
        { rpm: 1800, nm: 490 }, { rpm: 3000, nm: 600 },
        { rpm: 5000, nm: 680 }, { rpm: 6500, nm: 690 },
        { rpm: 7600, nm: 655 }, { rpm: 9000, nm: 520 },
      ],
    },
    aero: { downforceKgAt200: 520, dragCoefficient: 0.68, frontalAreaM2: 2.25, balanceFrontPct: 47 },
    tyre: {
      compound: 'slick-hard', frontWidthMm: 305, rearWidthMm: 305, rimIn: 18,
      peakMu: 1.42, peakSlipAngleDeg: 7.2, operatingTempC: [80, 115],
      wearPerKm: 0.0022, pressureColdKpa: 172, thermalMass: 1.7,
    },
    drivetrain: 'rwd',
    gearbox: { gears: 4, type: 'sequential', shiftTimeS: 0.12, ratios: [2.86, 2.02, 1.44, 1.0], finalDrive: 3.25, efficiency: 0.94 },
    brakes: { discFrontMm: 330, discRearMm: 300, biasFrontPct: 55, maxTorqueNm: 8200 },
    aids: [],
    accentHex: '#f2b12c',
    topSpeedKph: 315,
    zeroToHundredS: 3.4,
    blurbRu: 'Атмосферный V8, задний привод и плотная борьба в слипстриме. Гоночный силуэт Cup Next Gen для Дайтоны.',
    blurbEn: 'A naturally aspirated V8, rear-wheel drive and close drafting. A Cup Next Gen stock car built for Daytona.',
  }
];

export const CAR_BY_ID = new Map<string, CarSpec>(CARS.map((c) => [c.id, c]));

export function getCar(id: string): CarSpec {
  return CAR_BY_ID.get(id) ?? CARS[0]!;
}

export function getCarClass(id: CarSpec['classId']): CarClass {
  return CAR_CLASSES.find((c) => c.id === id) ?? CAR_CLASSES[0]!;
}
