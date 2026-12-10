// Data model for animpad boards.
// A board has frames; each frame holds shapes in world coordinates.
// Shapes are plain objects so they serialize to JSON cleanly.

export const DEFAULT_FRAME_MS = 900;
export const DEFAULT_MARGIN = 60;

export function uid() {
  return 'id-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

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
    // arrow uses x,y (start) and x2,y2 (end)
    x2: 0,
    y2: 0,
    // arrow curvature: signed perpendicular offset of the bezier control
    // point from the chord midpoint, in world units. 0 = straight line.
    curve: 0,
    // arrow endpoint bindings: when set, the endpoint tracks a shape's anchor.
    // { shapeId, anchor } where anchor is 'c'|'n'|'e'|'s'|'w'. null = free.
    startBind: type === 'arrow' ? null : undefined,
    endBind: type === 'arrow' ? null : undefined,
    // image shapes carry a data URL in `src`.
    src: type === 'image' ? '' : undefined,
    // flow: optional marker that travels along an arrow during playback.
    flow: type === 'arrow' ? defaultFlow() : null,
  };
  return { ...base, ...props };
}

export function defaultFlow() {
  return {
    enabled: false,
    kind: 'dot',      // 'dot' | 'pulse' | 'text'
    text: '',         // used when kind === 'text'
    color: '#e5484d',
    size: 10,         // radius for dot/pulse, font px for text
    start: 0,         // fraction of a frame's duration to begin (0..1)
    duration: 1,      // fraction of a frame's duration the travel takes (0..1)
    loop: false,      // repeat within the frame while it is shown
  };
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
    duration: DEFAULT_FRAME_MS,
    // Output region in world coords. null = auto-fit this frame's content.
    region: null,
    margin: DEFAULT_MARGIN, // used by auto-fit
  };
}

export function createBoard(name) {
  return {
    id: uid(),
    name: name || 'Untitled board',
    created: Date.now(),
    updated: Date.now(),
    frames: [createFrame('Frame 1')],
  };
}

// Bring older/partial saved boards up to the current shape. Mutates and returns.
export function normalizeBoard(board) {
  if (!board.frames || !board.frames.length) board.frames = [createFrame('Frame 1')];
  for (const frame of board.frames) {
    if (typeof frame.duration !== 'number') frame.duration = DEFAULT_FRAME_MS;
    if (!Array.isArray(frame.shapes)) frame.shapes = [];
    if (frame.region === undefined) frame.region = null;
    if (typeof frame.margin !== 'number') frame.margin = DEFAULT_MARGIN;
    for (const s of frame.shapes) {
      if (s.type === 'arrow' && !s.flow) s.flow = defaultFlow();
      if (s.type === 'arrow' && typeof s.curve !== 'number') s.curve = 0;
      if (s.type === 'arrow' && s.startBind === undefined) s.startBind = null;
      if (s.type === 'arrow' && s.endBind === undefined) s.endBind = null;
      // Break any shared nested-object references from the old shallow-clone
      // bug so each frame's shape owns its own flow/bindings.
      if (s.flow) s.flow = structuredClone(s.flow);
      if (s.startBind) s.startBind = structuredClone(s.startBind);
      if (s.endBind) s.endBind = structuredClone(s.endBind);
      // Text rendering mode: 'plain' (default) or 'markdown'.
      if (s.textMode === undefined) s.textMode = 'plain';
    }
  }
  return board;
}
