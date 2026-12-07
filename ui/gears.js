/*
 * gears.js — builds an SVG of three interlocking gears.
 *
 * The gears are generated geometrically so they mesh correctly:
 *  - all gears share one tooth "module", so pitch radius is proportional to tooth count
 *  - centre distance = sum of pitch radii
 *  - each driven gear is phase-shifted so a tooth sits in its partner's gap
 *  - speed is inversely proportional to tooth count, direction alternates
 *
 * Works both in the browser (window.EPMGears) and via require() in the preload script.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EPMGears = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MODULE = 6; // tooth size, in SVG units

  const DEG = Math.PI / 180;
  const fmt = (n) => Math.round(n * 100) / 100;
  const pt = (r, a) => `${fmt(r * Math.cos(a))} ${fmt(r * Math.sin(a))}`;

  // Path for one gear centred on (0,0), with a bore and lightening holes (use fill-rule evenodd)
  function gearPath(teeth) {
    const pitch = (MODULE * teeth) / 2;
    const rTip = pitch + 0.9 * MODULE;
    const rRoot = pitch - 1.1 * MODULE;
    const step = (2 * Math.PI) / teeth;

    // Sturdy, slightly tapered teeth (thickness at pitch circle ≈ 0.4 of the pitch,
    // leaving clearance for the mating tooth)
    let d = '';
    for (let i = 0; i < teeth; i++) {
      const a = i * step;
      const r0 = a - 0.25 * step, t0 = a - 0.15 * step;
      const t1 = a + 0.15 * step, r1 = a + 0.25 * step;
      d += (i === 0 ? 'M' : 'L') + pt(rRoot, r0);
      d += 'L' + pt(rTip, t0);
      d += `A${fmt(rTip)} ${fmt(rTip)} 0 0 1 ` + pt(rTip, t1);
      d += 'L' + pt(rRoot, r1);
      d += `A${fmt(rRoot)} ${fmt(rRoot)} 0 0 1 ` + pt(rRoot, a + 0.75 * step);
    }
    d += 'Z';

    // Bore
    const bore = Math.max(4.5, rRoot * 0.3);
    d += circle(bore);
    return { d, pitch, rTip, rRoot, bore, step: 360 / teeth };
  }

  function circle(r, cx = 0, cy = 0) {
    return `M${fmt(cx + r)} ${fmt(cy)}A${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(cx - r)} ${fmt(cy)}` +
           `A${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(cx + r)} ${fmt(cy)}Z`;
  }

  const frac = (x) => x - Math.floor(x);

  /**
   * @param {object} opts
   * @param {string} [opts.id='g']      prefix for gradient ids (must be unique per document)
   * @param {number} [opts.period=6]    seconds for one turn of the main gear
   * @param {string} [opts.className]
   */
  function createGearSVG(opts = {}) {
    const id = opts.id || 'g';
    const period = opts.period || 6;

    // Gear train: main gear, a small gear upper-right, a medium gear lower-left
    const spec = [
      { teeth: 14, fill: `url(#${id}-a)` },
      { teeth: 9, parent: 0, angle: -38, fill: `url(#${id}-b)` },
      { teeth: 11, parent: 0, angle: 152, fill: `url(#${id}-c)` }
    ];

    const gears = spec.map((s) => Object.assign({}, s, gearPath(s.teeth)));
    gears[0].x = 0; gears[0].y = 0; gears[0].offset = 0; gears[0].dir = 1;

    for (let i = 1; i < gears.length; i++) {
      const g = gears[i], p = gears[g.parent];
      const dist = g.pitch + p.pitch + 0.6; // small backlash
      g.x = p.x + dist * Math.cos(g.angle * DEG);
      g.y = p.y + dist * Math.sin(g.angle * DEG);
      g.dir = -p.dir;
      // Phase: if the parent has fraction f of a tooth at the contact line,
      // the child needs fraction (0.5 - f) there so a gap faces the tooth.
      const fParent = frac((g.angle - p.offset) / p.step);
      g.offset = g.angle + 180 - g.step * (0.5 - fParent);
    }

    // Bounding box
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    gears.forEach((g) => {
      minX = Math.min(minX, g.x - g.rTip); maxX = Math.max(maxX, g.x + g.rTip);
      minY = Math.min(minY, g.y - g.rTip); maxY = Math.max(maxY, g.y + g.rTip);
    });
    const pad = 4;
    const vb = [minX - pad, minY - pad, maxX - minX + 2 * pad, maxY - minY + 2 * pad].map(fmt).join(' ');

    const main = gears[0].teeth;
    const body = gears.map((g) => {
      const dur = fmt(period * g.teeth / main);
      const to = g.dir > 0 ? 360 : -360;
      return `<g transform="translate(${fmt(g.x)} ${fmt(g.y)}) rotate(${fmt(g.offset)})">` +
        `<g><animateTransform attributeName="transform" type="rotate" from="0" to="${to}" dur="${dur}s" repeatCount="indefinite"/>` +
        `<path d="${g.d}" fill="${g.fill}" fill-rule="evenodd" stroke="rgba(255,255,255,0.18)" stroke-width="0.8" stroke-linejoin="round"/>` +
        `<circle r="${fmt(g.rRoot * 0.72)}" fill="none" stroke="rgba(0,0,0,0.22)" stroke-width="1.6"/>` +
        `<circle r="${fmt(g.bore + 2.4)}" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="1.5"/>` +
        `</g></g>`;
    }).join('');

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" class="${opts.className || ''}" role="img" aria-label="Loading">` +
      `<defs>` +
      `<linearGradient id="${id}-a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5cf0ff"/><stop offset="1" stop-color="#0090b0"/></linearGradient>` +
      `<linearGradient id="${id}-b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e6eef6"/><stop offset="1" stop-color="#8ea4bb"/></linearGradient>` +
      `<linearGradient id="${id}-c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6d8cab"/><stop offset="1" stop-color="#34506b"/></linearGradient>` +
      `</defs>${body}</svg>`;
  }

  return { createGearSVG };
});
