// Central icon dictionary. Inline SVG strings keep rendering consistent
// across platforms (avoids glyph fonts rendering \u25b6 as raw text or
// tofu on initial load). Each icon is a 16x16 viewBox SVG using
// currentColor so it inherits the button text color.

const SVG = (body, { size = 16, fill = 'currentColor', stroke = 'none' } = {}) =>
  `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="${fill}" stroke="${stroke}" ` +
  `xmlns="http://www.w3.org/2000/svg" class="icon">${body}</svg>`;

export const ICONS = {
  play: () => SVG('<path d="M4 2.5v11l9-5.5z"/>'),
  stop: () => SVG('<rect x="3.5" y="3.5" width="9" height="9" rx="1"/>'),
  pause: () => SVG('<rect x="4" y="3" width="3" height="10" rx="1"/><rect x="9" y="3" width="3" height="10" rx="1"/>'),
  playFrame: () =>
    SVG('<path d="M3 2.5v11l7-5.5z"/><rect x="12" y="2.5" width="1.6" height="11" rx="0.6"/>'),
  select: () => SVG('<path d="M3 2l9 6-4 1-1 4z"/>'),
  marquee: () =>
    SVG('<rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2.5 2"/>'),
  note: () =>
    SVG('<rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/>'),
  rect: () =>
    SVG('<rect x="2" y="4" width="12" height="8" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/>'),
  ellipse: () =>
    SVG('<ellipse cx="8" cy="8" rx="6" ry="5" fill="none" stroke="currentColor" stroke-width="1.3"/>'),
  text: () =>
    SVG('<path d="M3 3h10v2.2h-0.2A1.8 1.8 0 0 0 11 3.8H9v8.4h1.4v1.8H5.6V12H7V3.8H5A1.8 1.8 0 0 0 3.2 5.2H3z"/>'),
  arrow: () =>
    SVG('<path d="M3 13L11 5M6 4.5h6v6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'),
  trash: () =>
    SVG('<path d="M3 4h10M6 4V2.8h4V4M4.5 4l.7 9h5.6l.7-9" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>'),
  plus: () =>
    SVG('<path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
  caret: () => SVG('<path d="M4 6l4 4 4-4z"/>'),
  gear: () =>
    SVG('<path d="M8 5.2A2.8 2.8 0 1 0 8 10.8 2.8 2.8 0 0 0 8 5.2zM13.4 8a5.4 5.4 0 0 0-.06-.8l1.2-.9-1.2-2-1.4.5a5.3 5.3 0 0 0-1.4-.8L10.3 2H5.7l-.24 1.5a5.3 5.3 0 0 0-1.4.8l-1.4-.5-1.2 2 1.2.9A5.4 5.4 0 0 0 2.6 8c0 .27.02.54.06.8l-1.2.9 1.2 2 1.4-.5c.42.33.9.6 1.4.8L5.7 14h4.6l.24-1.5c.5-.2.98-.47 1.4-.8l1.4.5 1.2-2-1.2-.9c.04-.26.06-.53.06-.8z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>'),
  download: () =>
    SVG('<path d="M8 2v7m0 0L5 6m3 3l3-3M3 12.5h10" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'),
  camera: () =>
    SVG('<path d="M2 5.5h2.2L5.4 4h5.2l1.2 1.5H14v7H2z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="8" cy="9" r="2.2" fill="none" stroke="currentColor" stroke-width="1.2"/>'),
};

// Return the SVG markup for an icon name (empty string if unknown).
export function icon(name, opts) {
  const fn = ICONS[name];
  return fn ? fn(opts) : '';
}

// Set an element's inner HTML to an icon, optionally followed by a label.
export function setIcon(el, name, label) {
  if (!el) return;
  el.innerHTML = icon(name) + (label ? `<span class="btn-label">${label}</span>` : '');
}
