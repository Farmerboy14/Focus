// The accent colour taken from your wallpaper, so the dial and highlights match whatever picture you choose,
// and how bright each side of the picture is, so the text over it stays readable.
// pick() is pure (RGBA bytes in, colours out) so it can be tested in Node; fromImage() samples a loaded <img>.
(function (root) {
  'use strict';

  function hsv(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx / 255];
  }

  function toHsl(c) {
    const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    let h = 0, s = 0;
    if (d) {
      s = d / (1 - Math.abs(2 * l - 1));
      h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    }
    return [(h * 60 + 360) % 360, s, l];
  }

  function fromHsl(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const k = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return k.map(function (v) { return Math.round((v + m) * 255); });
  }

  const clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  const hex = function (c) { return '#' + c.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join(''); };

  // no wallpaper, or one with no real colour in it (black and white, grey sky): a calm blue
  const DEFAULT = { accent: [168, 199, 250], soft: [214, 227, 252], tint: [14, 15, 18], light: { left: 0.3, right: 0.3 } };

  // Hue histogram: each pixel votes for its hue, weighted so vivid, bright colours count far more than browns.
  function histogram(data, minS, minV, ps, pv) {
    const BINS = 24, w = new Float64Array(BINS), sum = [];
    for (let i = 0; i < BINS; i++) sum.push([0, 0, 0]);
    for (let i = 0; i + 3 < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2], c = hsv(r, g, b);
      if (c[1] < minS || c[2] < minV) continue;
      const k = Math.floor(c[0] / (360 / BINS)) % BINS, wt = Math.pow(c[1], ps) * Math.pow(c[2], pv);
      w[k] += wt; sum[k][0] += r * wt; sum[k][1] += g * wt; sum[k][2] += b * wt;
    }
    const bins = [];
    for (let k = 0; k < BINS; k++) if (w[k] > 0) bins.push({ w: w[k], c: [sum[k][0] / w[k], sum[k][1] / w[k], sum[k][2] / w[k]] });
    return bins.sort(function (a, b) { return b.w - a.w; });
  }

  /** How bright the left and right thirds are (0 dark … 1 white), so the side under the text can be shaded enough. */
  function sides(data, w) {
    const n = Math.floor(data.length / 4);
    if (!w || !n) return { left: 0.3, right: 0.3 };
    const h = Math.floor(n / w), acc = { left: [0, 0], right: [0, 0] };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const side = x < w / 3 ? 'left' : x >= w * 2 / 3 ? 'right' : null;
      if (!side) continue;
      const i = (y * w + x) * 4;
      acc[side][0] += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255; acc[side][1]++;
    }
    return { left: acc.left[1] ? acc.left[0] / acc.left[1] : 0.3, right: acc.right[1] ? acc.right[0] / acc.right[1] : 0.3 };
  }

  /** RGBA bytes (and the image's width) → { accent, soft, tint (rgb arrays), light: { left, right } }. */
  function pick(data, width) {
    const n = Math.floor(data.length / 4);
    if (!n) return DEFAULT;
    const all = [0, 0, 0];
    for (let i = 0; i + 3 < data.length; i += 4) { all[0] += data[i]; all[1] += data[i + 1]; all[2] += data[i + 2]; }
    const avg = toHsl(all.map(function (v) { return v / n; }));
    const tint = fromHsl(avg[0], Math.min(avg[1], 0.3), 0.06);
    const light = sides(data, width);
    const bins = histogram(data, 0.35, 0.35, 2, 3);          // the picture's brightest, boldest colour
    if (!bins.length || bins[0].w < n * 0.006) return { accent: DEFAULT.accent, soft: DEFAULT.soft, tint: tint, light: light };
    const top = toHsl(bins[0].c);
    // blues and purples need more lightness to read as well as yellows on a dark glass
    const cool = top[0] > 190 && top[0] < 300;
    const accent = fromHsl(top[0], clamp(top[1], 0.55, 0.85), cool ? 0.72 : clamp(top[2], 0.62, 0.68));
    const soft = fromHsl(top[0], clamp(top[1], 0.45, 0.75), 0.88);
    return { accent: accent, soft: soft, tint: tint, light: light };
  }

  /** Samples a decoded image (small and quick) and returns pick()'s colours. */
  function fromImage(img) {
    const c = document.createElement('canvas');
    const iw = img.naturalWidth || img.width || 1, ih = img.naturalHeight || img.height || 1, k = 96 / Math.max(iw, ih);
    c.width = Math.max(1, Math.round(iw * k)); c.height = Math.max(1, Math.round(ih * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, c.width, c.height);
    return pick(g.getImageData(0, 0, c.width, c.height).data, c.width);
  }

  /** Puts the colours on the page as CSS variables. --scrim-l / --scrim-r: how much to shade each side under text. */
  function apply(p, el) {
    const s = (el || document.body).style, j = function (c) { return c.join(', '); };
    s.setProperty('--ice-rgb', j(p.accent)); s.setProperty('--ice', hex(p.accent));
    s.setProperty('--ice-soft-rgb', j(p.soft)); s.setProperty('--ice-soft', hex(p.soft));
    s.setProperty('--tint-rgb', j(p.tint));
    const l = p.light || DEFAULT.light;
    s.setProperty('--scrim-l', scrim(l.left).toFixed(2)); s.setProperty('--scrim-r', scrim(l.right).toFixed(2));
  }
  function scrim(lum) { return clamp(0.16 + lum * 0.62, 0.2, 0.66); }
  function clear(el) {
    const s = (el || document.body).style;
    ['--ice-rgb', '--ice', '--ice-soft-rgb', '--ice-soft', '--tint-rgb', '--scrim-l', '--scrim-r'].forEach(function (k) { s.removeProperty(k); });
  }

  const api = { pick: pick, fromImage: fromImage, apply: apply, clear: clear, scrim: scrim, DEFAULT: DEFAULT, hex: hex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FocusPalette = api;
})(this);
