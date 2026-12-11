// Reusable color picker: a row of predefined swatches plus a custom-color
// swatch backed by the native <input type="color">. Framework-free.
//
//   const picker = createColorPicker(containerEl, {
//     value: '#cfe3ff',
//     allowNone: true,              // show a transparent/"None" swatch
//     onInput: (color) => {...},    // live, while dragging the OS picker
//     onChange: (color) => {...},   // committed (swatch click or picker close)
//   });
//   picker.setValue('#333333');     // reflect external state (no callbacks)
//
// Colors are lowercase '#rrggbb', or 'transparent' when None is chosen.

// Common palette: a neutral ramp plus saturated accents that read well on the
// light and dark canvases.
export const COMMON_COLORS = [
  '#ffffff', '#e6e6ea', '#9aa0a6', '#4a4a52', '#1b1b20', '#000000',
  '#e5484d', '#f2711c', '#f5b301', '#30a46c', '#3a7bd5', '#5b8cff',
  '#8b5cf6', '#d6409f', '#ffe9a8', '#cfe3ff', '#d7f5d7', '#f7d6e0',
];

function normalizeHex(c) {
  if (typeof c !== 'string') return null;
  const s = c.trim().toLowerCase();
  if (s === 'transparent') return 'transparent';
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  return null;
}

export function createColorPicker(container, opts = {}) {
  const palette = opts.colors || COMMON_COLORS;
  const allowNone = !!opts.allowNone;
  let value = normalizeHex(opts.value) || palette[0];
  let customColor = value !== 'transparent' && !palette.includes(value) ? value : '#888888';

  container.classList.add('cp');
  container.innerHTML = '';

  const grid = document.createElement('div');
  grid.className = 'cp-grid';
  container.appendChild(grid);

  // Hidden native input drives the custom swatch.
  const native = document.createElement('input');
  native.type = 'color';
  native.className = 'cp-native';
  native.value = value !== 'transparent' && /^#[0-9a-f]{6}$/.test(value) ? value : customColor;
  container.appendChild(native);

  const swatches = []; // { el, color } for palette + special swatches

  function addSwatch(color, { kind = 'color', title } = {}) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'cp-swatch cp-' + kind;
    el.title = title || color;
    if (kind === 'color') el.style.background = color;
    if (kind === 'none') el.textContent = '\u2298'; // circle with slash
    if (kind === 'custom') el.textContent = '+';
    grid.appendChild(el);
    swatches.push({ el, color, kind });
    return el;
  }

  if (allowNone) {
    addSwatch('transparent', { kind: 'none', title: 'No fill' })
      .addEventListener('click', () => commit('transparent'));
  }
  for (const c of palette) {
    addSwatch(c).addEventListener('click', () => commit(c));
  }
  const customEl = addSwatch(customColor, { kind: 'custom', title: 'Custom color…' });
  customEl.addEventListener('click', () => {
    native.value = /^#[0-9a-f]{6}$/.test(customColor) ? customColor : '#888888';
    native.click();
  });

  native.addEventListener('input', () => {
    customColor = native.value;
    value = native.value;
    paintCustom();
    highlight();
    if (opts.onInput) opts.onInput(value);
  });
  native.addEventListener('change', () => {
    customColor = native.value;
    commit(native.value);
  });

  function paintCustom() {
    customEl.style.background = /^#[0-9a-f]{6}$/.test(customColor) ? customColor : '';
    customEl.classList.toggle('has-color', /^#[0-9a-f]{6}$/.test(customColor));
  }

  function highlight() {
    const match = normalizeHex(value);
    let matchedPalette = false;
    for (const s of swatches) {
      let active = false;
      if (s.kind === 'none') active = match === 'transparent';
      else if (s.kind === 'color') { active = match === s.color; if (active) matchedPalette = true; }
      s.el.classList.toggle('active', active);
    }
    // Custom swatch is active when the value is a color not in the palette.
    customEl.classList.toggle('active', match && match !== 'transparent' && !matchedPalette);
  }

  function commit(c) {
    value = normalizeHex(c) || c;
    paintCustom();
    highlight();
    if (opts.onChange) opts.onChange(value);
  }

  paintCustom();
  highlight();

  return {
    get value() { return value; },
    // Reflect external state without firing callbacks.
    setValue(c) {
      value = normalizeHex(c) || c;
      if (value !== 'transparent' && !palette.includes(value)) customColor = value;
      paintCustom();
      highlight();
    },
  };
}
