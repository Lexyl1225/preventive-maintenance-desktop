/*
 * update-button.js — "Check for updates" button and its panel, injected by preload.js.
 *
 * Lives in a closed shadow root (like loader.js) so site CSS can't affect it, and the
 * remote page can't reach its buttons. All the update logic is in /updater.js.
 *
 *   mountUpdateButton({ ipcRenderer, header })  // header: #electron-header, or null
 */
'use strict';

const CSS = `
  :host {
    all: initial;
    position: absolute; top: 50%; right: 24px; transform: translateY(-50%);
    font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  }
  /* No header on this page, or the site covers it: sit in the corner instead */
  :host(.docked) { position: fixed; top: auto; right: auto; left: 16px; bottom: 16px; transform: none; z-index: 2147483000; }
  * { box-sizing: border-box; }
  button { font: inherit; cursor: pointer; }
  button:focus-visible { outline: 2px solid #00e5ff; outline-offset: 2px; }

  .pill {
    display: flex; align-items: center; gap: 8px;
    height: 34px; padding: 0 14px; border-radius: 999px;
    font-size: 12.5px; font-weight: 600; white-space: nowrap;
    color: #d0dce8; background: #111c30; border: 1px solid rgba(0, 229, 255, 0.28);
    transition: background 160ms, border-color 160ms;
  }
  .pill:hover { background: #182844; border-color: rgba(0, 229, 255, 0.55); }
  .pill svg { width: 15px; height: 15px; flex: none; }
  .pill.attention { color: #031018; background: #00c8e0; border-color: #00c8e0; }
  .pill.attention:hover { background: #00e5ff; }
  .pill.busy svg { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  .panel {
    color-scheme: dark;
    position: fixed; inset: auto; margin: 0; width: 330px; max-width: calc(100vw - 24px);
    padding: 18px; border-radius: 12px; color: #d0dce8; font-size: 13px; line-height: 1.5;
    background: linear-gradient(160deg, #121e34, #0a101c);
    border: 1px solid rgba(0, 229, 255, 0.2);
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5);
  }
  .title { font-size: 15px; font-weight: 600; color: #eef5fb; }
  .text { margin-top: 4px; color: #93abc3; }
  .notes {
    margin-top: 12px; padding: 10px 12px; max-height: 170px; overflow: auto;
    white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12.5px;
    background: rgba(255, 255, 255, 0.04); border-radius: 8px;
  }
  .track { margin-top: 14px; height: 6px; border-radius: 6px; overflow: hidden; background: rgba(255, 255, 255, 0.09); }
  .fill { height: 100%; width: 0; border-radius: 6px; background: #00c8e0; transition: width 200ms linear; }
  .actions { display: flex; align-items: center; gap: 8px; margin-top: 16px; }
  .actions button { padding: 8px 14px; border-radius: 8px; font-weight: 600; white-space: nowrap; }
  .main { color: #031018; background: #00c8e0; border: 1px solid #00c8e0; }
  .main:hover { background: #00e5ff; }
  .second { color: #d0dce8; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.14); }
  .second:hover { background: rgba(255, 255, 255, 0.1); }
  .actions .link { margin-left: auto; padding: 8px 0; color: #7fc9d8; background: none; border: 0; font-weight: 400; }
  .link:hover { text-decoration: underline; }
  [hidden] { display: none !important; }
  @media (prefers-reduced-motion: reduce) { .pill.busy svg { animation-duration: 3s; } }
  @media print { :host { display: none !important; } }
`;

const ICON = {
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7"/>',
  download: '<path d="M12 4v11m0 0 5-5m-5 5-5-5M5 20h14"/>',
  check: '<path d="m5 13 4.5 4.5L19 7"/>',
  alert: '<path d="M12 8v5m0 3.5v.1M12 3 2.5 20h19L12 3Z"/>'
};

const mb = (bytes) => `${(bytes / 1048576).toFixed(0)} MB`;

// What to show for each updater state
function describe(s) {
  const v = s.latest && s.latest.version;
  const installed = `You have version ${s.current}.`;
  switch (s.status) {
    case 'checking':
      return { label: 'Checking…', icon: 'refresh', busy: true, title: 'Checking for updates…', text: installed };
    case 'current':
      return { label: 'Up to date', icon: 'check', title: 'You’re up to date', text: `Version ${s.current} is the latest version.`,
        second: ['Check again', 'check'] };
    case 'available': {
      const date = s.latest.date ? ` · ${new Date(s.latest.date).toLocaleDateString()}` : '';
      return { label: `Update to ${v}`, icon: 'download', attention: true, title: `Version ${v} is available`,
        text: `${installed} Download size: ${mb(s.latest.size)}${date}`, notes: s.latest.notes,
        main: ['Download', 'download'], second: ['Later', null] };
    }
    case 'downloading': {
      const pct = s.total ? Math.floor((s.received / s.total) * 100) : 0;
      return { label: `Downloading ${pct}%`, icon: 'download', title: `Downloading version ${v}`, progress: pct,
        text: `${mb(s.received)} of ${mb(s.total)}. You can keep working.`, second: ['Cancel', 'cancel'] };
    }
    case 'verifying':
      return { label: 'Verifying…', icon: 'refresh', busy: true, title: 'Verifying the download…', text: 'This takes a few seconds.' };
    case 'ready':
      return { label: 'Restart to update', icon: 'refresh', attention: true, title: `Version ${v} is ready to install`,
        text: 'The app will close while it installs. Save your work first.',
        main: ['Install now', 'install'], second: ['Later', null] };
    case 'error':
      return { label: 'Update problem', icon: 'alert', title: 'The update didn’t work', text: s.message,
        main: ['Try again', s.retry] };
    default:
      return { label: 'Check for updates', icon: 'refresh', title: 'App updates', text: installed,
        main: ['Check for updates', 'check'] };
  }
}

function mountUpdateButton({ ipcRenderer, header }) {
  const host = document.createElement('epm-update');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML =
    `<style>${CSS}</style>` +
    `<button class="pill" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"></svg><span></span></button>` +
    `<div class="panel" popover="auto" role="dialog" aria-label="App updates">` +
      `<div aria-live="polite"><div class="title"></div><div class="text"></div></div>` +
      `<div class="notes" tabindex="0" aria-label="Release notes"></div>` +
      `<div class="track"><div class="fill"></div></div>` +
      `<div class="actions"><button class="main" type="button"></button><button class="second" type="button"></button>` +
      `<button class="link" type="button">View on GitHub</button></div>` +
    `</div>`;
  const $ = (sel) => shadow.querySelector(sel);
  const pill = $('.pill');
  const panel = $('.panel');
  const send = (action) => ipcRenderer.send('update:do', action);
  let state = null;
  let view = {};

  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

  function render(next) {
    if (!next) return;
    state = next;
    view = describe(state);
    setText($('.pill span'), view.label);
    if (pill.dataset.icon !== view.icon) {
      pill.dataset.icon = view.icon;
      $('.pill svg').innerHTML = ICON[view.icon];
    }
    pill.title = `App version ${state.current}`;
    pill.classList.toggle('attention', !!view.attention);
    pill.classList.toggle('busy', !!view.busy);

    setText($('.title'), view.title);
    setText($('.text'), view.text);
    setText($('.notes'), view.notes || '');
    $('.notes').hidden = !view.notes;
    $('.track').hidden = view.progress === undefined;
    $('.fill').style.width = `${view.progress || 0}%`;
    for (const name of ['main', 'second']) {
      const btn = $(`.${name}`);
      btn.hidden = !view[name];
      if (view[name]) setText(btn, view[name][0]);
    }
    if (panel.matches(':popover-open')) place();
  }

  // Open below the button, or above it when docked at the bottom
  function place() {
    const b = pill.getBoundingClientRect();
    const left = Math.min(Math.max(12, b.right - panel.offsetWidth), window.innerWidth - panel.offsetWidth - 12);
    const below = b.top < window.innerHeight / 2;
    panel.style.left = `${Math.max(12, left)}px`;
    panel.style.top = below ? `${Math.max(12, b.bottom + 8)}px` : 'auto';
    panel.style.bottom = below ? 'auto' : `${window.innerHeight - b.top + 8}px`;
  }

  for (const name of ['main', 'second']) {
    $(`.${name}`).addEventListener('click', () => {
      const action = view[name] && view[name][1];
      if (action) send(action); else panel.hidePopover();
    });
  }
  $('.link').addEventListener('click', () => send('page'));

  // Clicking the button opens/closes the panel, and starts a check if there is no news yet
  pill.popoverTargetElement = panel;
  panel.addEventListener('toggle', (e) => {
    if (e.newState !== 'open') return;
    place();
    if (state && (state.status === 'idle' || state.status === 'current')) send('check');
  });
  window.addEventListener('resize', () => { if (panel.matches(':popover-open')) place(); });

  // Use the header slot, unless the site draws its own bar over it
  function dock() {
    if (panel.matches(':popover-open')) return;
    let covered = !header || !header.isConnected;
    if (!covered && window.scrollY < 5) {
      const r = header.getBoundingClientRect();
      const top = document.elementsFromPoint(r.right - 60, r.top + r.height / 2)
        .find((el) => el !== host && el.localName !== 'epm-loader');
      covered = !!top && !header.contains(top);
    } else if (!covered) {
      return; // scrolled: can't tell, leave it where it is
    }
    const parent = covered ? document.documentElement : header;
    host.classList.toggle('docked', covered);
    if (host.parentNode !== parent) parent.appendChild(host);
  }
  dock();
  setInterval(dock, 2000); // the site is a single-page app, so its layout changes without a reload

  ipcRenderer.on('update:state', (_e, next) => render(next));
  ipcRenderer.on('update:open', () => { if (!panel.matches(':popover-open')) panel.showPopover(); });
  ipcRenderer.invoke('update:get').then(render).catch(() => {});
}

module.exports = { mountUpdateButton };
