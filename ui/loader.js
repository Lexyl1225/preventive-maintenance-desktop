/*
 * loader.js — full-window gear loading overlay, injected by preload.js.
 *
 * Rendered inside a closed shadow root so the remote site's CSS can't affect it
 * (and it can't affect the site).
 *
 *   const loader = createLoader();
 *   loader.show();             // immediately
 *   loader.show({ delay: 150 }) // only if still loading after 150 ms (avoids flicker)
 *   loader.hide();
 */
'use strict';

const { createGearSVG } = require('./gears');

const CSS = `
  :host { all: initial; }
  .wrap {
    position: fixed; inset: 0;
    z-index: 2147483647;
    display: grid; place-items: center;
    background: rgba(6, 10, 18, 0.78);
    backdrop-filter: blur(6px) saturate(120%);
    -webkit-backdrop-filter: blur(6px) saturate(120%);
    opacity: 0; visibility: hidden;
    transition: opacity 220ms ease, visibility 0s linear 220ms;
    font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    cursor: progress;
  }
  .wrap.on {
    opacity: 1; visibility: visible;
    transition: opacity 180ms ease, visibility 0s;
  }
  .panel {
    display: flex; flex-direction: column; align-items: center;
    padding: 26px 34px 22px;
    border-radius: 14px;
    background: linear-gradient(160deg, rgba(18, 30, 52, 0.92), rgba(10, 16, 28, 0.94));
    border: 1px solid rgba(0, 229, 255, 0.14);
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.04);
    transform: translateY(6px) scale(0.98);
    transition: transform 260ms cubic-bezier(.2,.8,.2,1);
  }
  .wrap.on .panel { transform: none; }
  .gears { width: 118px; height: 118px; }
  .gears svg { width: 100%; height: 100%; filter: drop-shadow(0 4px 12px rgba(0, 229, 255, 0.2)); }
  .label {
    margin-top: 14px;
    font-size: 13px; font-weight: 600; letter-spacing: 0.3px;
    color: #d0dce8;
  }
  .label::after { content: ""; display: inline-block; width: 1.2em; text-align: left; animation: dots 1.2s steps(4, end) infinite; }
  .host { margin-top: 3px; font-size: 11.5px; color: #5f7d9a; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar {
    position: fixed; top: 0; left: 0; right: 0; height: 2px; overflow: hidden;
  }
  .bar::after {
    content: ""; position: absolute; top: 0; bottom: 0; width: 30%;
    background: linear-gradient(90deg, transparent, #00e5ff, transparent);
    animation: sweep 1.1s ease-in-out infinite;
  }
  @keyframes sweep { from { left: -30%; } to { left: 100%; } }
  @keyframes dots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }
  @media print { .wrap { display: none !important; } }
`;

function createLoader() {
  const host = document.createElement('epm-loader');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML =
    `<style>${CSS}</style>` +
    `<div class="wrap" role="status" aria-live="polite">` +
      `<div class="bar"></div>` +
      `<div class="panel">` +
        `<div class="gears">${createGearSVG({ id: 'epm-ld', period: 5 })}</div>` +
        `<div class="label">Loading</div>` +
        `<div class="host"></div>` +
      `</div>` +
    `</div>`;
  const wrap = shadow.querySelector('.wrap');
  const hostLabel = shadow.querySelector('.host');

  let showTimer = null;
  let safetyTimer = null;

  // Attach as early as possible — at preload time <html> may not exist yet.
  function mount() {
    if (host.isConnected) return;
    if (document.documentElement) {
      document.documentElement.appendChild(host);
    } else {
      const mo = new MutationObserver(() => {
        if (document.documentElement) { mo.disconnect(); document.documentElement.appendChild(host); }
      });
      mo.observe(document, { childList: true });
    }
  }

  function show({ delay = 0, label } = {}) {
    clearTimeout(showTimer);
    const go = () => {
      mount();
      // Some pages replace <body>/<html> children; make sure we're still attached
      if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
      hostLabel.textContent = label || '';
      wrap.classList.add('on');
      clearTimeout(safetyTimer);
      safetyTimer = setTimeout(hide, 30000); // never trap the user behind the overlay
    };
    if (delay > 0) showTimer = setTimeout(go, delay); else go();
  }

  function hide() {
    clearTimeout(showTimer);
    clearTimeout(safetyTimer);
    wrap.classList.remove('on');
  }

  return { show, hide };
}

module.exports = { createLoader };
