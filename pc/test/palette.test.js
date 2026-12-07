// The accent comes from your wallpaper, whatever it is: a gold picture gives gold, a blue one blue, a grey one
// falls back to the calm default; and each side's brightness decides how much shade goes under the text.
const assert = require('assert');
const P = require('../app/ui/palette');

function img(fill, w, h) {
  w = w || 40; h = h || 30;
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = fill(x / w, y / h), i = (y * w + x) * 4;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  return d;
}
const hue = function (c) {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return 0;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const lum = (c) => (c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722) / 255;

const fall = P.pick(img(function (x, y) { return y < 0.5 ? [242, 166, 32] : [110, 80, 55]; }), 40);
assert(hue(fall.accent) > 28 && hue(fall.accent) < 48, 'gold accent, got hue ' + hue(fall.accent));
assert(lum(fall.accent) > 0.45, 'readable gold');

const sea = P.pick(img(function (x, y) { return y < 0.6 ? [40, 110, 200] : [230, 220, 200]; }), 40);
assert(hue(sea.accent) > 200 && hue(sea.accent) < 230, 'blue accent, got hue ' + hue(sea.accent));
assert(lum(sea.accent) > 0.4, 'a light enough blue to read on dark glass: ' + lum(sea.accent));

const grey = P.pick(img(function () { return [128, 128, 130]; }), 40);
assert.deepStrictEqual(grey.accent, P.DEFAULT.accent);
assert(grey.tint.every((v) => v < 30), 'tint stays dark');

// a picture bright on the right and dark on the left: more shade on the right
const half = P.pick(img(function (x) { return x > 0.5 ? [245, 245, 240] : [20, 24, 30]; }), 40);
assert(half.light.right > 0.85 && half.light.left < 0.15, JSON.stringify(half.light));
assert(P.scrim(half.light.right) > P.scrim(half.light.left) + 0.3);
assert(P.scrim(0) >= 0.2 && P.scrim(1) <= 0.66);

assert.deepStrictEqual(P.pick(new Uint8Array(0)), P.DEFAULT);
console.log('palette ok');
