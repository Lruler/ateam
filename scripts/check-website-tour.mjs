// Run with node scripts/check-website-tour.mjs. Exercise the actual tour renderer
// at export cadence, including frames between a wide shot and its detail.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const website = new URL('../website/', import.meta.url);
const read = (file) => readFileSync(new URL(file, website));
const window = {};
class Capture {
  set src(url) {
    const data = read(url);
    assert.equal(data.toString('ascii', 12, 16), 'VP8 ', 'Expected a 2x VP8 WebP capture: ' + url);
    this.naturalWidth = data.readUInt16LE(26) & 0x3fff;
    this.naturalHeight = data.readUInt16LE(28) & 0x3fff;
  }
}
runInNewContext(read('showcase.js').toString(), {
  window,
  Image: Capture,
  document: { querySelector: () => null },
});
const { frame, shots, duration } = window.AteamFilm;
const fps = 30;
const count = Math.round(duration * fps);
const noop = () => {};
const fits = ([x, y, w, h], width, height, margin = -1e-6) =>
  w > 0 &&
  h > 0 &&
  x >= margin &&
  y >= margin &&
  x + w <= width - margin &&
  y + h <= height - margin;
function separate([x, y, w, h], [a, b, c, d]) {
  return x + w <= a || a + c <= x || y + h <= b || b + d <= y;
}

for (const [width, height] of [
  [1800, 924],
  [1018, 606],
  [738, 439],
  [568, 338],
  [352, 440],
  [286, 358],
  [398, 238],
  [2048, 1280],
]) {
  const margin = 0.01 * Math.min(width, height);
  const seen = new Set();
  const clicks = new Set();
  const ctx = {
    canvas: { width, height },
    clearRect() {
      this.window = null;
      this.details = [];
      this.pointer = null;
      this.samples = [];
    },
    drawImage(img, ...args) {
      let sw = img.naturalWidth,
        sh = img.naturalHeight;
      const dest = args.slice(-4);
      assert(
        !this.window || this.window === img,
        'Previous capture is bleeding into the next shot',
      );
      this.window = img;
      if (args.length === 8) {
        const source = args.slice(0, 4);
        assert(fits(source, sw, sh), 'Camera exceeds capture');
        sw = source[2];
        sh = source[3];
        if (this.globalAlpha === 1) {
          for (const prior of this.details) assert(separate(prior, dest), 'Details overlap');
          this.details.push(dest);
        } else {
          assert.equal(this.globalAlpha, 1 / (this.samples.length + 1), 'Invalid exposure weight');
        }
        this.samples.push({ source, scale: dest[2] / sw });
      }
      assert(fits(dest, width, height, margin), 'Window or detail cropped');
      assert(Math.abs(dest[2] / dest[3] - sw / sh) < 1e-6, 'Incorrect aspect ratio');
    },
    translate(x, y) {
      this.pointer = [x, y];
    },
    save: noop,
    restore: noop,
    beginPath: noop,
    roundRect: noop,
    scale: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    fill: noop,
    arc: noop,
    stroke: noop,
    strokeRect: noop,
  };
  // Pausing and reduced motion must yield one sharp image per detail.
  for (const shot of shots) {
    const views = Array.isArray(shot.view?.[0]) ? shot.view : [shot.view];
    frame(ctx, shot.at + 0.35, false, true);
    assert.equal(ctx.samples.length, views.length);
    frame(ctx, shot.at, true);
    assert.equal(ctx.samples.length, views.length);
    views.forEach((view, j) => {
      if (!view) return;
      const [x, y, w, h] = ctx.samples[j].source.map((v) => v / 2);
      const [l, t, r, b] = view;
      assert(fits([l - x, t - y, r - l, b - t], w, h), shot.name + ' target outside frame');
    });
  }
  function readPose(time) {
    frame(ctx, time, false, true);
    return ctx.samples[0];
  }
  if (width / height > 1.1) {
    const wide = readPose(0),
      close = readPose(1.2);
    assert(close.scale / wide.scale > 1.9 && close.scale / wide.scale <= 2.051);
    const progress = (readPose(0.62).scale - wide.scale) / (close.scale - wide.scale);
    assert(progress > 0.89 && progress < 0.93);
    assert(
      readPose(shots[1].at + 1.2).source[0] > close.source[0] + 420,
      'Expected a pan to the team',
    );
    frame(ctx, 0.35);
    assert(ctx.samples.length > 1, 'Fast movement should integrate multiple samples');
  }
  for (let i = 0; i < count; i++) {
    const time = i / fps;
    try {
      const shot = frame(ctx, time);
      assert(shot && ctx.window);
      if (ctx.details.length || !shot.view) seen.add(shot);
      if (ctx.pointer) {
        const [x, y] = ctx.pointer;
        assert(
          ctx.details.some(([l, t, w, h]) => x >= l && x <= l + w && y >= t && y <= t + h),
          'Pointer outside its panel',
        );
        clicks.add(shot);
      }
    } catch (error) {
      const shot = shots.findLast((s) => s.at <= time);
      throw new Error(`${width}×${height}, ${shot.name}, frame ${i} (${time}s)`, { cause: error });
    }
  }
  assert.equal(seen.size, shots.length);
  assert.equal(clicks.size, shots.filter((s) => s.click).length);
  console.log(
    `PASS ${width}×${height}: ${count} frames, ${seen.size} shots, ${clicks.size} click targets`,
  );
}
