const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html lang="ru"><body><div id="app"></div></body></html>', {
  url: 'http://localhost:5173/',
  pretendToBeVisual: true,
});
const { window } = dom;
// No WebGL in jsdom: the app must degrade instead of crashing.
window.HTMLCanvasElement.prototype.getContext = () => null;

for (const key of [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'HTMLInputElement',
  'Element', 'Node', 'DocumentFragment', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent',
  'CSS', 'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  'SVGElement', 'DOMParser',
]) {
  if (!(key in global) && window[key] !== undefined) global[key] = window[key];
}
global.self = window;

const errors = [];
const origError = console.error;
const origWarn = console.warn;
console.error = (...a) => { const m = a.join(' '); if (!/WebGL context/.test(m)) { errors.push('error: ' + m); origError(...a); } };
console.warn = (...a) => { if (!String(a[0]).includes('unavailable')) errors.push('warn: ' + a.join(' ')); origWarn(...a); };

const { mountApp } = require('./.out/ui/app.cjs');
const store = require('./.out/ui/app.cjs');

let pass = 0, fail = 0;
const check = (cond, msg) => { if (cond) { pass++; console.log('  ok ' + msg); } else { fail++; console.log('  x ' + msg); } };
const text = () => document.body.textContent.replace(/\s+/g, ' ');
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const clickText = (sel, needle) => {
  const el = $$(sel).find((n) => (n.textContent || '').includes(needle));
  if (!el) throw new Error(`no ${sel} containing "${needle}"`);
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  return el;
};

mountApp(document.getElementById('app'));
check($$('.rail-item').length === 6, 'rail has six sections');
check(text().includes('Быстрая гонка'), 'quick race screen renders by default');
check($$('.track-tile').length === 3 && text().includes('Daytona'), 'Daytona and the existing circuits are offered');
check($$('.track-hero .track-turn-marker').length === 4, 'Daytona map labels all four turns from the track geometry');
check($('.field-toggle')?.textContent.includes('NASCAR'), 'toggleable NASCAR pack-racing option is shown');
$('.field-toggle .toggle').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check($('.field-toggle .toggle')?.getAttribute('aria-pressed') === 'false', 'NASCAR pack mode can be switched off');
$('.field-toggle .toggle').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check($('.field-toggle .toggle')?.getAttribute('aria-pressed') === 'true', 'NASCAR pack mode can be switched back on');
check($$('.pick').length >= 5, 'picks rendered');
check($$('svg.track-map').length >= 2, `track maps drawn (${$$('svg.track-map').length})`);
check(text().includes('1 487') || text().includes('1487'), 'profile iRating shown in topbar');
check(!text().includes('undefined'), 'no literal "undefined" leaked into the UI');
check(!text().includes('[object Object]'), 'no "[object Object]" leaked into the UI');
check(!text().includes('validate.'), 'no raw validation keys leaked');
check($$('.launch-button').length >= 2, 'launch and test-drive buttons both present');

// 1 → 6: every section must mount
for (const label of ['Уик-энд', 'Гараж', 'Дирекция гонки', 'Настройки', 'Профиль']) {
  clickText('.rail-item', label);
  const heading = $('.section-title');
  check(!!heading && heading.textContent.length > 2, `section "${label}" renders a heading: ${heading ? heading.textContent : '—'}`);
}

// Settings: the assist toggles have to reflect real defaults, because the
// driving screen now feeds them straight into the physics.
clickText('.rail-item', 'Настройки');
check(text().includes('Трекшн-контроль'), 'settings shows the traction control toggle');
check(text().includes('Антиблокировка') || text().includes('ABS'), 'settings shows the ABS toggle');

// Garage: tabs must switch, showroom must degrade to a fallback
clickText('.rail-item', 'Гараж');
check(text().includes('Кривая момента'), 'garage shows the torque curve section');
const setupTab = $$('.segment').find((s) => s.textContent.includes('Сетап'));
setupTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check(text().includes('Давление перед'), 'setup tab renders pressure controls');
check(!text().includes('undefined'), 'setup tab has no undefined values');

// Race control: presets and rule toggles
clickText('.rail-item', 'Дирекция гонки');
check($$('.preset-card').length === 4, 'four rule-book presets');
const hardcore = $$('.preset-card').find((p) => p.textContent.includes('Хардкор'));
hardcore.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check(text().includes('drive-through') || text().includes('проезд через боксы'), 'hardcore preset applied to the summary');
const yt = $$('.toggle')[1];
if (yt) yt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check(true, 'rule toggle click does not throw');

// Language switch
clickText('.lang-toggle button', 'EN');
check(text().includes('Quick race') && text().includes('Race control'), 'interface switches to English');
clickText('.lang-toggle button', 'RU');
check(text().includes('Быстрая гонка'), 'interface switches back to Russian');

// Launch flow
clickText('.rail-item', 'Быстрая гонка');
// The config path is the secondary button; the primary one goes straight
// into the car and is covered at the end of the suite.
const launch = $('.launch-button.is-secondary');
launch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check(!!$('.modal'), 'launch opens the session modal');
const modalText = $('.modal') ? $('.modal').textContent : '';
check(modalText.includes('seed') && modalText.includes('sessions'), 'modal shows the assembled request');
check(modalText.includes('Daytona'), 'modal names the selected Daytona oval');
check($('.modal .code-block') && $('.modal .code-block').textContent.split('\n').length >= 8, 'modal prints the full config block');
$('.modal-foot .ghost-button').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check(!$('.modal'), 'modal closes');

// Weekend: session editing
clickText('.rail-item', 'Уик-энд');
const before = $$('.session-row').length;
const addPractice = $$('.ghost-button').find((b) => b.textContent.includes('Практика'));
addPractice.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check($$('.session-row').length === before + 1, `adding a practice session appends a row (${before} → ${$$('.session-row').length})`);
const del = $$('.icon-button.is-danger')[0];
del.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
check($$('.session-row').length === before, 'removing a session restores the count');
check($$('.timeline-seg').length === $$('.session-row').length, 'timeline matches the session list');

// Keyboard shortcuts
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '3', bubbles: true }));
check(text().includes('Гараж') && !!$('.showroom, .empty-state'), 'hotkey 3 opens the garage');

/* ------------------------------------------------------------- driving -- */
// Open a session and actually drive it for a moment. This is the end-to-end
// check that the physics, the input layer and the HUD are wired to each other.
(async () => {
  const drive = require('./.out/ui/app.cjs');
  clickText('.rail-item', 'Быстрая гонка');
  const configBtn = $('.launch-button.is-secondary');
  check(!!configBtn, 'quick race offers the config path');
  configBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check(!!$('.modal'), 'launch modal opens for the driving test');
  const startBtn = $('.modal .drive-cta-button');
  check(!!startBtn, 'the modal carries a prominent drive button');
  startBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  check(!!$('.drive-overlay'), 'driving view mounts');
  check(!!$('.drive-hud'), 'telemetry overlay is present');
check($$('.drive-camera-button').length === 3, 'chase, hood and cockpit camera selectors are present');
check(!!$('.drive-flag.is-green'), 'green race flag is shown at session start');
  check(!$('.modal'), 'menu modal closes when the session starts');

  const speedBefore = Number(($('.drive-speed-value') || {}).textContent || '0');
  // Hold throttle; the loop runs on requestAnimationFrame, and jsdom's frame
  // clock is slow and irregular, so wait for the car to move rather than for a
  // fixed number of milliseconds.
  document.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }));
  const readSpeed = () => Number(($('.drive-speed-value') || {}).textContent || '0');
  let speedAfter = speedBefore;
  const deadline = Date.now() + 5000;
  while (readSpeed() <= speedBefore && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  speedAfter = readSpeed();
  check(speedAfter > speedBefore, `car accelerates under throttle (${speedBefore} → ${speedAfter} km/h)`);
  check(($('.drive-gear-value') || {}).textContent !== 'N', `gear indicator leaves neutral (${($('.drive-gear-value') || {}).textContent})`);
  check(!/undefined|NaN/.test($('.drive-hud').textContent || ''), 'HUD shows no undefined or NaN');

  check(!!$('.drive-guide') && !!$('.drive-guide-arrow'), 'the HUD says which corner is next');
  const aidsOn = $$('.drive-aid.is-on').map((el) => el.textContent);
  check(aidsOn.includes('TC') && aidsOn.includes('ABS') && !aidsOn.includes('SC'), `the HUD shows the aids the physics is using (${aidsOn.join('/')})`);
  check(!!$('.drive-map-svg') && !!$('.drive-map-car'), 'the HUD shows a live map of the lap');
  check($$('.drive-map-opponent').length === 12, 'the map shows all twelve AI competitors');
  // The car dot has to actually be inside the map, not stuck in a corner.
  const dotX = Number($('.drive-map-car').getAttribute('cx'));
  const dotY = Number($('.drive-map-car').getAttribute('cy'));
  check(dotX >= 0 && dotX <= 100 && dotY >= 0 && dotY <= 100, `the car dot sits on the map (${dotX.toFixed(0)}, ${dotY.toFixed(0)})`);

  // Damage and aero are part of the HUD from day one: the player has to be able
  // to see that the car is bent, not just feel it.
  check(!!$('.drive-damage'), 'the HUD carries a damage panel');
  check($$('.drive-damage-row').length >= 5, `damage is shown per system (${$$('.drive-damage-row').length} rows)`);
  check(
    $$('.drive-damage-value').every((el) => el.textContent === '0%'),
    'a clean car shows no damage',
  );
  check(!!$('.drive-aero-value') && /\d+ kg/.test($('.drive-aero-value').textContent), `downforce is reported (${($('.drive-aero-value') || {}).textContent})`);

  const wheelTemp = $$('.drive-tyre-temp')[0];
  check(!!wheelTemp && /\d+°/.test(wheelTemp.textContent), 'tyre temperatures are reported');

  // Pause and leave.
  document.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
  check($('.drive-pause') && $('.drive-pause').style.display !== 'none', 'escape pauses the session');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
  check(!$('.drive-overlay'), 'escape again returns to the menu');
  check(!document.body.classList.contains('is-driving'), 'body leaves driving mode');

  // The short path: straight from the menu into the car, no modal in between.
  const testDrive = $('.launch-button.is-drive');
  check(!!testDrive, 'quick race has a direct test-drive button');
  testDrive.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check(!!$('.drive-overlay'), 'test drive puts the player in the car without a modal');
  check(!$('.modal'), 'no modal is left behind');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
  document.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
  check(!$('.drive-overlay'), 'leaving the test drive returns to the menu');

  console.log(`\n${pass} passed, ${fail} failed`);
  const fatal = errors.filter((e) => e.startsWith('error:'));
  if (fatal.length) {
    console.log('\nconsole errors:');
    for (const e of fatal.slice(0, 10)) console.log('  ' + e);
  }
  process.exitCode = fail || fatal.length ? 1 : 0;
  void drive;
})();

