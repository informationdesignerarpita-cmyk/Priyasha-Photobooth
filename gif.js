/*
 * Tiny animated-GIF encoder (no dependencies).
 * - Median-cut colour quantisation per frame (256-colour local palette)
 * - Standard GIF LZW compression
 * Usage:
 *   const gif = new GifEncoder(width, height);
 *   gif.addFrame(imageData.data, delayInCentiseconds);
 *   const blob = gif.finish();
 */
(function (global) {
  'use strict';

  function quantize(px, maxColors) {
    const hist = new Uint32Array(32768);
    const n = px.length >> 2;
    const keys = new Uint16Array(n);
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const k = ((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3);
      keys[j] = k;
      hist[k]++;
    }
    const all = [];
    for (let k = 0; k < 32768; k++) if (hist[k]) all.push(k);

    function makeBox(arr) {
      let rmin = 31, rmax = 0, gmin = 31, gmax = 0, bmin = 31, bmax = 0, count = 0;
      for (let i = 0; i < arr.length; i++) {
        const k = arr[i];
        const r = k >> 10, g = (k >> 5) & 31, b = k & 31;
        if (r < rmin) rmin = r; if (r > rmax) rmax = r;
        if (g < gmin) gmin = g; if (g > gmax) gmax = g;
        if (b < bmin) bmin = b; if (b > bmax) bmax = b;
        count += hist[k];
      }
      const rr = rmax - rmin, gr = gmax - gmin, br = bmax - bmin;
      const ch = (gr >= rr && gr >= br) ? 1 : (rr >= br ? 0 : 2);
      return { arr, count, range: Math.max(rr, gr, br), ch };
    }

    const boxes = [makeBox(all)];
    while (boxes.length < maxColors) {
      let bi = -1, best = -1;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.arr.length < 2 || b.range === 0) continue;
        const score = b.range * Math.sqrt(b.count);
        if (score > best) { best = score; bi = i; }
      }
      if (bi < 0) break;
      const b = boxes[bi];
      const sh = b.ch === 0 ? 10 : b.ch === 1 ? 5 : 0;
      b.arr.sort((x, y) => ((x >> sh) & 31) - ((y >> sh) & 31));
      const half = b.count / 2;
      let acc = 0, cut = b.arr.length - 1;
      for (let i = 0; i < b.arr.length - 1; i++) {
        acc += hist[b.arr[i]];
        if (acc >= half) { cut = i + 1; break; }
      }
      boxes.splice(bi, 1, makeBox(b.arr.slice(0, cut)), makeBox(b.arr.slice(cut)));
    }

    const palette = new Uint8Array(256 * 3);
    const pr = [], pg = [], pb = [];
    boxes.forEach((b, i) => {
      let r = 0, g = 0, bl = 0;
      for (const k of b.arr) {
        const c = hist[k];
        r += ((k >> 10) * 8 + 4) * c;
        g += (((k >> 5) & 31) * 8 + 4) * c;
        bl += ((k & 31) * 8 + 4) * c;
      }
      const cnt = b.count || 1;
      pr[i] = Math.round(r / cnt); pg[i] = Math.round(g / cnt); pb[i] = Math.round(bl / cnt);
      palette[i * 3] = pr[i]; palette[i * 3 + 1] = pg[i]; palette[i * 3 + 2] = pb[i];
    });

    const cache = new Int16Array(32768).fill(-1);
    const indices = new Uint8Array(n);
    const pcount = boxes.length;
    for (let j = 0; j < n; j++) {
      const k = keys[j];
      let idx = cache[k];
      if (idx < 0) {
        const r = (k >> 10) * 8 + 4, g = ((k >> 5) & 31) * 8 + 4, b = (k & 31) * 8 + 4;
        let bd = Infinity;
        for (let p = 0; p < pcount; p++) {
          const dr = r - pr[p], dg = g - pg[p], db = b - pb[p];
          const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
          if (d < bd) { bd = d; idx = p; }
        }
        cache[k] = idx;
      }
      indices[j] = idx;
    }
    return { palette, indices };
  }

  function lzw(indices, minCodeSize) {
    const clearCode = 1 << minCodeSize;
    const eoi = clearCode + 1;
    let codeSize = minCodeSize + 1;
    let next = eoi + 1;
    const dict = new Map();
    const out = [];
    let cur = 0, bits = 0;
    const emit = (code) => {
      cur |= code << bits;
      bits += codeSize;
      while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; }
    };
    emit(clearCode);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = prefix * 256 + k;
      const v = dict.get(key);
      if (v !== undefined) { prefix = v; continue; }
      emit(prefix);
      if (next < 4096) {
        dict.set(key, next++);
        if (next > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(clearCode);
        dict.clear();
        codeSize = minCodeSize + 1;
        next = eoi + 1;
      }
      prefix = k;
    }
    emit(prefix);
    emit(eoi);
    if (bits > 0) out.push(cur & 255);
    return out;
  }

  class Bytes {
    constructor() { this.a = []; }
    u8(v) { this.a.push(v & 255); }
    u16(v) { this.a.push(v & 255, (v >> 8) & 255); }
    str(s) { for (let i = 0; i < s.length; i++) this.a.push(s.charCodeAt(i)); }
    raw(arr) { for (let i = 0; i < arr.length; i++) this.a.push(arr[i]); }
    done() { return new Uint8Array(this.a); }
  }

  class GifEncoder {
    constructor(width, height) {
      this.w = width; this.h = height;
      const b = new Bytes();
      b.str('GIF89a');
      b.u16(width); b.u16(height);
      b.u8(0); b.u8(0); b.u8(0);            // no global colour table
      b.u8(0x21); b.u8(0xff); b.u8(11);      // loop forever
      b.str('NETSCAPE2.0'); b.u8(3); b.u8(1); b.u16(0); b.u8(0);
      this.parts = [b.done()];
    }

    addFrame(rgba, delayCs) {
      const { palette, indices } = quantize(rgba, 256);
      const b = new Bytes();
      b.u8(0x21); b.u8(0xf9); b.u8(4); b.u8(0); b.u16(delayCs); b.u8(0); b.u8(0);
      b.u8(0x2c); b.u16(0); b.u16(0); b.u16(this.w); b.u16(this.h);
      b.u8(0x87);                              // local colour table, 256 entries
      b.raw(palette);
      b.u8(8);
      const data = lzw(indices, 8);
      for (let i = 0; i < data.length; i += 255) {
        const len = Math.min(255, data.length - i);
        b.u8(len);
        for (let j = 0; j < len; j++) b.a.push(data[i + j]);
      }
      b.u8(0);
      this.parts.push(b.done());
    }

    finish() {
      this.parts.push(new Uint8Array([0x3b]));
      return new Blob(this.parts, { type: 'image/gif' });
    }
  }

  global.GifEncoder = GifEncoder;
})(window);
