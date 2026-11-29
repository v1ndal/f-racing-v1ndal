/**
 * Minimal DOM toolkit. No framework: the app is a handful of screens that
 * re-render on state change, and focus/scroll are preserved by the shell.
 */

type Child = Node | string | number | null | undefined | false;

export interface ElProps {
  class?: string;
  text?: string;
  html?: string;
  title?: string;
  attrs?: Record<string, string | number | boolean | undefined>;
  style?: Partial<CSSStyleDeclaration>;
  on?: Partial<Record<keyof HTMLElementEventMap, (event: Event) => void>>;
  dataset?: Record<string, string>;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.html !== undefined) el.innerHTML = props.html;
  if (props.title) el.title = props.title;
  if (props.attrs) {
    for (const [key, value] of Object.entries(props.attrs)) {
      if (value === undefined || value === false) continue;
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  if (props.style) Object.assign(el.style, props.style);
  if (props.dataset) for (const [k, v] of Object.entries(props.dataset)) el.dataset[k] = v;
  if (props.on) {
    for (const [event, handler] of Object.entries(props.on)) {
      if (handler) el.addEventListener(event, handler as EventListener);
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'number' ? String(child) : child);
  }
  return el;
}

export function frag(children: Child[]): DocumentFragment {
  const f = document.createDocumentFragment();
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    f.append(typeof child === 'number' ? String(child) : child);
  }
  return f;
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/* ------------------------------------------------------------- icons -- */

const ICON_PATHS: Record<string, string> = {
  flag: 'M4 21V4m0 0 6 2.5L16 4l4 1.8v8.4L16 12.5 10 15 4 12.5',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  car: 'M3 15l1.8-5.2A2 2 0 0 1 6.7 8.5h10.6a2 2 0 0 1 1.9 1.3L21 15v4h-3v-2H6v2H3zM7 15h2m6 0h2',
  radio: 'M12 12v9M8.5 8.5l7 7M12 3a9 9 0 0 0-9 9M12 3a9 9 0 0 1 9 9',
  sliders: 'M4 7h10M18 7h2M4 17h6M14 17h6M14 4v6M8 14v6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  play: 'M7 4l13 8-13 8z',
  check: 'M4 12.5l5 5L20 6.5',
  alert: 'M12 3l9 17H3zM12 9v5M12 17.5v.5',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 7.5v.5',
  close: 'M5 5l14 14M19 5L5 19',
  chevron: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9S9.5 5.5 12 3z',
  timer: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 9v4.5l3 2M9 3h6',
  gauge: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 12l4-4M12 21v-1',
  tyre: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  sound: 'M4 9h4l5-4v14l-5-4H4zM17 8.5a5 5 0 0 1 0 7',
  reload: 'M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5',
};

export function icon(name: keyof typeof ICON_PATHS | string, className = 'icon'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICON_PATHS[name] ?? ICON_PATHS.info!);
  svg.append(path);
  return svg;
}

/* ----------------------------------------------------------- controls -- */

export interface SliderOptions {
  label: string;
  /** Stable key used to restore keyboard focus after a re-render. */
  focusKey?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Formats the visible value, e.g. "62 %". */
  format?: (value: number) => string;
  hint?: string;
  onCommit: (value: number) => void;
}

/**
 * Range slider that updates its own readout while dragging and commits to the
 * store on release — no full re-render during the drag, so it feels physical.
 */
export function slider(options: SliderOptions): HTMLElement {
  const format = options.format ?? ((v) => String(v));
  const value = h('span', { class: 'slider-value', text: format(options.value) });
  const input = h('input', {
    class: 'slider-input',
    dataset: options.focusKey ? { focus: options.focusKey } : undefined,
    attrs: {
      type: 'range',
      min: options.min,
      max: options.max,
      step: options.step ?? 1,
      value: options.value,
    },
  });
  input.addEventListener('input', () => {
    value.textContent = format(Number(input.value));
    const pct = ((Number(input.value) - options.min) / (options.max - options.min)) * 100;
    input.style.setProperty('--fill', `${pct}%`);
  });
  input.addEventListener('change', () => options.onCommit(Number(input.value)));
  const pct = ((options.value - options.min) / (options.max - options.min)) * 100;
  input.style.setProperty('--fill', `${pct}%`);

  return h('div', { class: 'field field-slider' }, [
    h('div', { class: 'field-head' }, [
      h('label', { class: 'field-label', text: options.label }),
      value,
    ]),
    input,
    options.hint ? h('div', { class: 'field-hint', text: options.hint }) : null,
  ]);
}

export interface NumberFieldOptions {
  label: string;
  focusKey?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onCommit: (value: number) => void;
}

export function numberField(options: NumberFieldOptions): HTMLElement {
  const clamp = (v: number) => Math.min(options.max, Math.max(options.min, v));
  const input = h('input', {
    class: 'number-input',
    dataset: options.focusKey ? { focus: options.focusKey } : undefined,
    attrs: {
      type: 'number',
      value: options.value,
      min: options.min,
      max: options.max,
      step: options.step ?? 1,
    },
  });
  const commit = () => {
    const raw = Number(input.value);
    const value = clamp(Number.isFinite(raw) ? raw : options.value);
    input.value = String(value);
    options.onCommit(value);
  };
  input.addEventListener('change', commit);
  input.addEventListener('blur', commit);
  return h('div', { class: 'field field-number' }, [
    h('label', { class: 'field-label', text: options.label }),
    h('div', { class: 'number-wrap' }, [
      input,
      options.unit ? h('span', { class: 'number-unit', text: options.unit }) : null,
    ]),
  ]);
}

export function toggle(options: {
  label: string;
  value: boolean;
  hint?: string;
  onChange: (value: boolean) => void;
}): HTMLElement {
  const button = h('button', {
    class: `toggle${options.value ? ' is-on' : ''}`,
    attrs: { type: 'button', 'aria-pressed': options.value ? 'true' : 'false' },
    on: {
      click: () => options.onChange(!options.value),
    },
  }, [h('span', { class: 'toggle-track' }, [h('span', { class: 'toggle-knob' })])]);
  return h('div', { class: 'field field-toggle' }, [
    h('div', { class: 'field-head' }, [
      h('span', { class: 'field-label', text: options.label }),
      button,
    ]),
    options.hint ? h('div', { class: 'field-hint', text: options.hint }) : null,
  ]);
}

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
}

export function segmented<T extends string | number>(options: {
  label?: string;
  value: T;
  items: SegmentedOption<T>[];
  onChange: (value: T) => void;
  compact?: boolean;
}): HTMLElement {
  const row = h(
    'div',
    { class: `segmented${options.compact ? ' is-compact' : ''}`, attrs: { role: 'group' } },
    options.items.map((item) =>
      h('button', {
        class: `segment${item.value === options.value ? ' is-active' : ''}`,
        text: item.label,
        attrs: { type: 'button', 'aria-pressed': item.value === options.value ? 'true' : 'false' },
        on: { click: () => options.onChange(item.value) },
      }),
    ),
  );
  if (!options.label) return row;
  return h('div', { class: 'field' }, [h('span', { class: 'field-label', text: options.label }), row]);
}

export function selectField<T extends string>(options: {
  label: string;
  focusKey?: string;
  value: T;
  items: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}): HTMLElement {
  const select = h(
    'select',
    { class: 'select-input', dataset: options.focusKey ? { focus: options.focusKey } : undefined },
    options.items.map((item) =>
      h('option', { text: item.label, attrs: { value: item.value, selected: item.value === options.value } }),
    ),
  );
  select.value = options.value;
  select.addEventListener('change', () => options.onChange(select.value as T));
  return h('div', { class: 'field' }, [
    h('label', { class: 'field-label', text: options.label }),
    select,
  ]);
}

export function textField(options: {
  label: string;
  focusKey?: string;
  value: string;
  placeholder?: string;
  maxLength?: number;
  onCommit: (value: string) => void;
}): HTMLElement {
  const input = h('input', {
    class: 'text-input',
    dataset: options.focusKey ? { focus: options.focusKey } : undefined,
    attrs: { type: 'text', value: options.value, placeholder: options.placeholder ?? '', maxlength: options.maxLength ?? 40 },
  });
  input.addEventListener('change', () => options.onCommit(input.value.trim()));
  return h('div', { class: 'field' }, [
    h('label', { class: 'field-label', text: options.label }),
    input,
  ]);
}

/* ------------------------------------------------------------ layout -- */

export function card(options: {
  title?: string;
  subtitle?: string;
  actions?: Child[];
  children?: Child[];
  className?: string;
  /** Adds a coloured edge, used for rule groups and class badges. */
  accent?: string;
}): HTMLElement {
  const head =
    options.title || options.actions
      ? h('header', { class: 'card-head' }, [
          h('div', {}, [
            options.title ? h('h3', { class: 'card-title', text: options.title }) : null,
            options.subtitle ? h('p', { class: 'card-subtitle', text: options.subtitle }) : null,
          ]),
          options.actions ? h('div', { class: 'card-actions' }, options.actions) : null,
        ])
      : null;
  const el = h('section', { class: `card${options.className ? ` ${options.className}` : ''}` }, [
    head,
    h('div', { class: 'card-body' }, options.children ?? []),
  ]);
  if (options.accent) el.style.setProperty('--accent', options.accent);
  return el;
}

export function statRows(rows: Array<{ label: string; value: string; mono?: boolean; muted?: boolean }>): HTMLElement {
  return h(
    'dl',
    { class: 'stat-rows' },
    rows.map((row) =>
      h('div', { class: 'stat-row' }, [
        h('dt', { class: 'stat-label', text: row.label }),
        h('dd', {
          class: `stat-value${row.mono ? ' is-mono' : ''}${row.muted ? ' is-muted' : ''}`,
          text: row.value,
        }),
      ]),
    ),
  );
}

export function chip(text: string, tone: 'neutral' | 'accent' | 'warn' | 'ok' = 'neutral'): HTMLElement {
  return h('span', { class: `chip chip-${tone}`, text });
}

export function pick(options: {
  active: boolean;
  accent?: string;
  className?: string;
  onClick: () => void;
  children: Child[];
}): HTMLElement {
  const el = h('button', {
    class: `pick${options.className ? ` ${options.className}` : ''}${options.active ? ' is-active' : ''}`,
    attrs: { type: 'button', 'aria-pressed': options.active ? 'true' : 'false' },
    on: { click: options.onClick },
  }, options.children);
  if (options.accent) el.style.setProperty('--pick-accent', options.accent);
  return el;
}

export function badge(text: string, accent?: string): HTMLElement {
  const el = h('span', { class: 'badge', text });
  if (accent) {
    el.style.setProperty('--badge', accent);
    el.classList.add('has-accent');
  }
  return el;
}

export function bigButton(options: {
  label: string;
  onClick: () => void;
  iconName?: string;
  disabled?: boolean;
  hint?: string;
}): HTMLElement {
  return h('div', { class: 'launch-wrap' }, [
    h('button', {
      class: 'launch-button',
      attrs: { type: 'button', disabled: options.disabled },
      on: { click: options.onClick },
    }, [
      icon(options.iconName ?? 'flag', 'icon launch-icon'),
      h('span', { text: options.label }),
    ]),
    options.hint ? h('div', { class: 'launch-hint', text: options.hint }) : null,
  ]);
}

export function sectionHeader(options: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: Child[];
}): HTMLElement {
  return h('header', { class: 'section-header' }, [
    h('div', { class: 'section-heading' }, [
      options.eyebrow ? h('div', { class: 'eyebrow', text: options.eyebrow }) : null,
      h('h2', { class: 'section-title', text: options.title }),
      options.subtitle ? h('p', { class: 'section-subtitle', text: options.subtitle }) : null,
    ]),
    options.actions ? h('div', { class: 'section-actions' }, options.actions) : null,
  ]);
}

export function iconButton(options: {
  iconName: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'default' | 'danger';
}): HTMLElement {
  return h('button', {
    class: `icon-button${options.tone === 'danger' ? ' is-danger' : ''}`,
    title: options.title,
    attrs: { type: 'button', 'aria-label': options.title, disabled: options.disabled },
    on: { click: options.onClick },
  }, [icon(options.iconName, 'icon')]);
}

/* ------------------------------------------------------------- charts -- */

/** Small sparkline with optional filled area, used for torque curves. */
export function lineChart(options: {
  points: Array<{ x: number; y: number }>;
  width?: number;
  height?: number;
  accent?: string;
  fill?: boolean;
  markers?: Array<{ x: number; y: number; label: string }>;
}): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const width = options.width ?? 320;
  const height = options.height ?? 110;
  const pad = 8;
  const xs = options.points.map((p) => p.x);
  const ys = options.points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scaleX = (x: number) => pad + ((x - minX) / (maxX - minX || 1)) * (width - pad * 2);
  const scaleY = (y: number) => height - pad - ((y - minY) / (maxY - minY || 1)) * (height - pad * 2);
  const line = options.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${scaleX(p.x).toFixed(1)},${scaleY(p.y).toFixed(1)}`).join(' ');

  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'chart');
  svg.setAttribute('preserveAspectRatio', 'none');

  const accent = options.accent ?? '#ff4a1c';
  if (options.fill) {
    const area = document.createElementNS(ns, 'path');
    area.setAttribute('d', `${line} L${scaleX(maxX).toFixed(1)},${height - pad} L${scaleX(minX).toFixed(1)},${height - pad} Z`);
    area.setAttribute('fill', accent);
    area.setAttribute('fill-opacity', '0.12');
    svg.append(area);
  }
  const grid = document.createElementNS(ns, 'g');
  grid.setAttribute('stroke', 'currentColor');
  grid.setAttribute('stroke-opacity', '0.12');
  for (let i = 1; i < 4; i++) {
    const l = document.createElementNS(ns, 'line');
    l.setAttribute('x1', String(pad));
    l.setAttribute('x2', String(width - pad));
    l.setAttribute('y1', String(pad + ((height - pad * 2) * i) / 4));
    l.setAttribute('y2', String(pad + ((height - pad * 2) * i) / 4));
    grid.append(l);
  }
  svg.append(grid);

  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', line);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', accent);
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);

  for (const marker of options.markers ?? []) {
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', String(scaleX(marker.x)));
    dot.setAttribute('cy', String(scaleY(marker.y)));
    dot.setAttribute('r', '3');
    dot.setAttribute('fill', accent);
    svg.append(dot);
  }
  return svg;
}

/** Racing-circuit map from a normalised SVG path (0..100 box). */
export function trackMap(options: {
  path: string;
  accent?: string;
  width?: number;
  height?: number;
  /** Optional start marker position in the 0..100 box. */
  start?: { x: number; y: number };
  sectorMarks?: Array<{ x: number; y: number; label: string }>;
  /** Corner labels placed from centreline apex coordinates. */
  turnMarks?: Array<{ x: number; y: number; label: string }>;
  className?: string;
}): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', `track-map ${options.className ?? ''}`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  const under = document.createElementNS(ns, 'path');
  under.setAttribute('d', options.path);
  under.setAttribute('fill', 'none');
  under.setAttribute('stroke', 'currentColor');
  under.setAttribute('stroke-opacity', '0.12');
  under.setAttribute('stroke-width', '6');
  under.setAttribute('stroke-linejoin', 'round');
  svg.append(under);

  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', options.path);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', options.accent ?? '#ff4a1c');
  path.setAttribute('stroke-width', '2.2');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('stroke-linecap', 'round');
  svg.append(path);

  for (const mark of options.sectorMarks ?? []) {
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', String(mark.x));
    text.setAttribute('y', String(mark.y));
    text.setAttribute('fill', 'currentColor');
    text.setAttribute('fill-opacity', '0.5');
    text.setAttribute('font-size', '4.6');
    text.setAttribute('font-family', 'ui-monospace, monospace');
    text.textContent = mark.label;
    svg.append(text);
  }

  for (const mark of options.turnMarks ?? []) {
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('class', 'track-turn-marker');
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', String(mark.x));
    dot.setAttribute('cy', String(mark.y));
    dot.setAttribute('r', '2.5');
    dot.setAttribute('fill', options.accent ?? '#ff4a1c');
    dot.setAttribute('stroke', '#080a0e');
    dot.setAttribute('stroke-width', '0.8');
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', String(mark.x + 3));
    text.setAttribute('y', String(mark.y - 3));
    text.setAttribute('fill', '#f5f7fa');
    text.setAttribute('stroke', '#080a0e');
    text.setAttribute('stroke-width', '1.2');
    text.setAttribute('paint-order', 'stroke');
    text.setAttribute('font-size', '4.6');
    text.setAttribute('font-weight', '800');
    text.setAttribute('font-family', 'ui-monospace, monospace');
    text.textContent = mark.label;
    group.append(dot, text);
    svg.append(group);
  }

  if (options.start) {
    const start = document.createElementNS(ns, 'circle');
    start.setAttribute('cx', String(options.start.x));
    start.setAttribute('cy', String(options.start.y));
    start.setAttribute('r', '2.4');
    start.setAttribute('fill', '#e8eaee');
    start.setAttribute('stroke', options.accent ?? '#ff4a1c');
    start.setAttribute('stroke-width', '1.2');
    svg.append(start);
  }
  return svg;
}
