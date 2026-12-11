// Reusable "a new build is available" watcher + banner.
//
// Polls a small JSON endpoint (default /version.json) and compares its build
// id against the one present when the page loaded. When it changes, it fires
// once and (by default) shows a dismissible reload banner. Drop-in reusable:
//   import { watchVersion } from './version-watch.js';
//   watchVersion();                       // defaults: /version.json, banner
//   watchVersion({ onUpdate: info => ... }) // custom handling, no banner
//
// Design notes:
//   - Fires onUpdate at most once per distinct new build (re-arms if the
//     build changes again, e.g. another sync after dismissal).
//   - Polling pauses while the tab is hidden and does an immediate check when
//     it becomes visible again, so a backgrounded tab notices on focus.
//   - Network/parse errors are swallowed; a flaky poll never breaks the app.

const DEFAULTS = {
  url: '/version.json',
  interval: 30000,        // ms between polls while visible
  key: (info) => info && (info.build ?? info.version), // comparable build id
  showBanner: true,       // use the built-in banner on change
};

// Start watching. Returns a handle with stop() to cancel.
export function watchVersion(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  // Seed the baseline from the build this page was served with (stamped into
  // a <meta name="app-build"> by the server), so a sync that happened before
  // the first poll is still detected.
  const stamped = document.querySelector('meta[name="app-build"]');
  let baseline = stamped ? stamped.getAttribute('content') : undefined;
  let notified = null;   // build id we've already reported for
  let timer = null;
  let stopped = false;

  let warned = false;    // one-time warning when the endpoint is unusable

  async function fetchInfo() {
    try {
      const res = await fetch(cfg.url, { cache: 'no-store' });
      if (!res.ok) {
        warnOnce(`version-watch: ${cfg.url} returned ${res.status}. ` +
          `The reload banner can't work until this endpoint is served ` +
          `(is the server running the current code / restarted?).`);
        return null;
      }
      return await res.json();
    } catch (err) {
      warnOnce(`version-watch: could not reach ${cfg.url} (${err.message}). ` +
        `The reload banner is disabled until it responds.`);
      return null;
    }
  }

  function warnOnce(msg) {
    if (warned) return;
    warned = true;
    console.warn(msg);
  }

  async function poll() {
    if (stopped) return;
    const info = await fetchInfo();
    if (info) {
      warned = false;           // endpoint healthy again; re-arm warning
      const id = cfg.key(info);
      if (baseline == null) {
        baseline = id;            // establish the running build on first poll
      } else if (id != null && id !== baseline && id !== notified) {
        notified = id;
        handleUpdate(info, cfg);
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped || document.hidden) return;
    timer = setTimeout(tick, cfg.interval);
  }

  async function tick() {
    await poll();
    schedule();
  }

  function onVisibility() {
    if (document.hidden) { clearTimeout(timer); }
    else { clearTimeout(timer); tick(); } // immediate check on refocus, then resume
  }

  document.addEventListener('visibilitychange', onVisibility);
  // Kick off after a short delay so it never competes with first paint.
  timer = setTimeout(tick, 1500);

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    },
    // Force an immediate check (useful for tests / manual triggers).
    checkNow: tick,
  };
}

function handleUpdate(info, cfg) {
  if (typeof cfg.onUpdate === 'function') cfg.onUpdate(info);
  if (cfg.showBanner) showUpdateBanner(info);
}

// --- Built-in reload banner -------------------------------------------------

let bannerEl = null;

// Show a dismissible banner announcing a new build. Idempotent: calling it
// again just refreshes the text. Reusable on its own.
export function showUpdateBanner(info = {}) {
  injectStyles();
  if (!bannerEl) {
    bannerEl = document.createElement('div');
    bannerEl.className = 'version-banner';
    bannerEl.setAttribute('role', 'status');
    document.body.appendChild(bannerEl);
  }
  const buildLabel = info.build ? String(info.build) : '';
  bannerEl.innerHTML =
    `<span class="vb-msg">A new version of this app is available.` +
    (buildLabel ? ` <span class="vb-build">(${escapeHtml(buildLabel)})</span>` : '') +
    `</span>` +
    `<span class="vb-actions">` +
    `<button class="vb-reload">Reload</button>` +
    `<button class="vb-dismiss" aria-label="Dismiss">&times;</button>` +
    `</span>`;
  bannerEl.querySelector('.vb-reload').onclick = () => location.reload();
  bannerEl.querySelector('.vb-dismiss').onclick = () => hideUpdateBanner();
  requestAnimationFrame(() => bannerEl.classList.add('show'));
}

export function hideUpdateBanner() {
  if (!bannerEl) return;
  bannerEl.classList.remove('show');
  const el = bannerEl;
  bannerEl = null;
  setTimeout(() => el.remove(), 250);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const css = `
.version-banner {
  position: fixed;
  left: 50%;
  bottom: 18px;
  transform: translate(-50%, 140%);
  display: flex;
  align-items: center;
  gap: 16px;
  max-width: calc(100vw - 32px);
  padding: 10px 12px 10px 16px;
  background: #27272f;
  color: #e6e6ea;
  border: 1px solid #3a3a44;
  border-left: 3px solid #5b8cff;
  border-radius: 10px;
  box-shadow: 0 10px 30px rgba(0,0,0,0.4);
  font: 13px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  z-index: 9999;
  opacity: 0;
  transition: transform .25s ease, opacity .25s ease;
}
.version-banner.show { transform: translate(-50%, 0); opacity: 1; }
.version-banner .vb-build { color: #9a9aa6; }
.version-banner .vb-actions { display: flex; align-items: center; gap: 6px; }
.version-banner .vb-reload {
  background: #5b8cff; color: #fff; border: none; border-radius: 6px;
  padding: 5px 12px; font-size: 13px; cursor: pointer;
}
.version-banner .vb-reload:hover { background: #4a7bf0; }
.version-banner .vb-dismiss {
  background: transparent; color: #9a9aa6; border: none; font-size: 18px;
  line-height: 1; cursor: pointer; padding: 0 4px;
}
.version-banner .vb-dismiss:hover { color: #e6e6ea; }
`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
}
