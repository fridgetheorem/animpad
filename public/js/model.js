// Data model for animpad boards.
//
// A board has frames. Each frame is a SELF-CONTAINED whiteboard with its own
// local timeline (0 .. frame.duration ms). Frames do not tween into each
// other; they only relate through duplication.
//
// Animation within a frame comes from two places:
//   1. Per-shape start->end tween. A shape's base fields are its START state;
//      shape.anim.end holds property overrides for its END state. The shape
//      interpolates base->end across the frame using shape.anim.curve.
//   2. Effect clips on the frame timeline (frame.clips). A clip applies an
//      effect (e.g. 'flow') to a shape over [start,end] ms. Clips are laid out
//      on shared tracks in the UI. The clip `type` is extensible.

export const DEFAULT_FRAME_MS = 900;
export const DEFAULT_MARGIN = 60;

export function uid() {
  return 'id-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// Fields that a shape's end-state may override for tweening.
export const ANIMATABLE = ['x', 'y', 'w', 'h', 'x2', 'y2', 'curve'];

export function createShape(type, props = {}) {
  const base = {
    id: uid(),
    type,            // 'note' | 'rect' | 'ellipse' | 'text' | 'arrow' | 'image'
    x: 0,
    y: 0,
    w: 160,
    h: 90,
    text: '',
    textMode: 'plain',   // 'plain' | 'markdown'
    fill: defaultFill(type),
    stroke: '#333333',
    x2: 0,               // arrow end point
    y2: 0,
    curve: 0,            // arrow curvature
    startBind: type === 'arrow' ? null : undefined,
    endBind: type === 'arrow' ? null : undefined,
    src: type === 'image' ? '' : undefined,
    // Per-frame start->end tween for this shape.
    anim: defaultAnim(),
  };
  return { ...base, ...props };
}

// Shape start->end tween. end = { field: value } overrides applied at t=1.
export function defaultAnim() {
  return { enabled: false, curve: 'easeInOut', end: {} };
}

// Available tween curves, keyed by name. Each maps t in [0,1] -> eased t.
export const CURVES = {
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => 1 - (1 - t) * (1 - t),
  easeInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
};

export function applyCurve(name, t) {
  const fn = CURVES[name] || CURVES.easeInOut;
  return fn(Math.max(0, Math.min(1, t)));
}

// An effect clip on a frame's timeline. type is extensible; params holds the
// effect-specific config. Times are ms within the frame.
export function createClip(type, shapeId, start, end, params = {}) {
  return { id: uid(), type, shapeId, start, end, params: { ...clipDefaults(type), ...params } };
}

export function clipDefaults(type) {
  switch (type) {
    case 'flow':
      return { kind: 'dot', text: '', color: '#e5484d', size: 10, loop: false };
    case 'fade':
      return { from: 0, to: 1 }; // opacity from->to
    default:
      return {};
  }
}

function defaultFill(type) {
  switch (type) {
    case 'note': return '#ffe9a8';
    case 'rect': return '#cfe3ff';
    case 'ellipse': return '#d7f5d7';
    default: return 'transparent';
  }
}

export function createFrame(name) {
  return {
    id: uid(),
    name: name || 'Frame',
    shapes: [],
    clips: [],              // effect clips on this frame's timeline
    duration: DEFAULT_FRAME_MS,
    region: null,
    margin: DEFAULT_MARGIN,
    // Transition INTO this frame from the previous one (ignored on frame 0).
    // type 'default' defers to the app/preference default; extensible.
    transition: defaultTransition(),
  };
}

// Available transition types, keyed by name. Extend this list to add more.
// 'default' is a sentinel meaning "use the preference default".
export const TRANSITIONS = ['none', 'fade', 'tween'];
export const DEFAULT_TRANSITION_MS = 400;

export function defaultTransition() {
  return { type: 'default', duration: null }; // null duration -> use default
}

// Current on-disk/export schema version for a board. Bump when the shape of
// the data changes in a way importers should notice.
export const SCHEMA_VERSION = 1;

export function createBoard(name) {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid(),
    name: name || 'Untitled board',
    created: Date.now(),
    updated: Date.now(),
    frames: [createFrame('Frame 1')],
  };
}

// Bring older/partial/hand-edited boards up to the current shape. Mutates &
// returns. Safe to run on an externally edited JSON file: missing ids/names
// are filled in, arrays defaulted, and legacy fields migrated.
export function normalizeBoard(board) {
  if (!board || typeof board !== 'object') board = {};
  board.schemaVersion = SCHEMA_VERSION;
  if (!board.id) board.id = uid();
  if (!board.name) board.name = 'Untitled board';
  if (typeof board.created !== 'number') board.created = Date.now();
  if (typeof board.updated !== 'number') board.updated = Date.now();
  if (!board.frames || !board.frames.length) board.frames = [createFrame('Frame 1')];
  for (const frame of board.frames) {
    if (!frame.id) frame.id = uid();
    if (typeof frame.name !== 'string') frame.name = 'Frame';
    if (typeof frame.duration !== 'number') frame.duration = DEFAULT_FRAME_MS;
    if (!Array.isArray(frame.shapes)) frame.shapes = [];
    if (!Array.isArray(frame.clips)) frame.clips = [];
    if (frame.region === undefined) frame.region = null;
    if (typeof frame.margin !== 'number') frame.margin = DEFAULT_MARGIN;
    if (!frame.transition || typeof frame.transition !== 'object') {
      frame.transition = defaultTransition();
    } else {
      if (typeof frame.transition.type !== 'string') frame.transition.type = 'default';
      if (frame.transition.duration !== null && typeof frame.transition.duration !== 'number') {
        frame.transition.duration = null;
      }
    }
    for (const s of frame.shapes) {
      if (!s.id) s.id = uid();
      if (typeof s.type !== 'string') s.type = 'rect';
      if (s.type === 'arrow' && typeof s.curve !== 'number') s.curve = 0;
      if (s.type === 'arrow' && s.startBind === undefined) s.startBind = null;
      if (s.type === 'arrow' && s.endBind === undefined) s.endBind = null;
      if (s.startBind) s.startBind = structuredClone(s.startBind);
      if (s.endBind) s.endBind = structuredClone(s.endBind);
      if (s.textMode === undefined) s.textMode = 'plain';
      if (!s.anim) s.anim = defaultAnim();

      // Migrate the legacy per-shape flow object into a frame clip.
      if (s.flow) {
        if (s.flow.enabled) {
          const dur = frame.duration;
          frame.clips.push(createClip('flow', s.id,
            Math.round((s.flow.start || 0) * dur),
            Math.round(Math.min(1, (s.flow.start || 0) + (s.flow.duration || 1)) * dur),
            { kind: s.flow.kind, text: s.flow.text, color: s.flow.color,
              size: s.flow.size, loop: s.flow.loop }));
        }
        delete s.flow;
      }
    }
    for (const c of frame.clips) {
      if (!c.id) c.id = uid();
      if (!c.params) c.params = clipDefaults(c.type);
    }
  }
  return board;
}
