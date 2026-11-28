'use strict';
/**
 * Logo für die PDFs: PNG oder JPEG einlesen und für die Einbettung ins PDF vorbereiten.
 * Ergebnis: { w, h, filter, colorSpace, bpc, data, smask? }  (data/smask schon fertig für den PDF-Stream)
 */
const zlib = require('node:zlib');

class ImageError extends Error {}
const fail = (m) => { throw new ImageError(m); };

function prepare(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 32) fail('Die Datei ist kein gültiges Bild.');
  if (buf[0] === 0xFF && buf[1] === 0xD8) return jpeg(buf);
  if (buf.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return png(buf);
  return fail('Bitte ein Logo als PNG oder JPEG hochladen.');
}

/* ---------- JPEG: unverändert einbetten, nur Größe und Farbkanäle lesen ---------- */
function jpeg(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      if (m !== 0xC0 && m !== 0xC1 && m !== 0xC2) fail('Dieses JPEG-Format wird nicht unterstützt. Bitte als PNG speichern.');
      const h = buf.readUInt16BE(i + 5); const w = buf.readUInt16BE(i + 7); const comps = buf[i + 9];
      if (!w || !h) fail('Das Bild hat keine gültige Größe.');
      if (comps === 4) fail('CMYK-JPEGs werden nicht unterstützt. Bitte als PNG oder RGB-JPEG speichern.');
      return { w, h, bpc: 8, colorSpace: comps === 1 ? 'DeviceGray' : 'DeviceRGB', filter: 'DCTDecode', data: buf };
    }
    i += 2 + len;
  }
  return fail('Das JPEG konnte nicht gelesen werden.');
}

/* ---------- PNG: dekodieren, Farbe und Transparenz getrennt einbetten ---------- */
function png(buf) {
  let p = 8; let ihdr = null; let palette = null; let trns = null; const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p); const type = buf.toString('latin1', p + 4, p + 8);
    const d = buf.slice(p + 8, p + 8 + len);
    if (type === 'IHDR') ihdr = { w: d.readUInt32BE(0), h: d.readUInt32BE(4), depth: d[8], ct: d[9], interlace: d[12] };
    else if (type === 'PLTE') palette = d;
    else if (type === 'tRNS') trns = d;
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (!ihdr || !idat.length) fail('Das PNG konnte nicht gelesen werden.');
  const { w, h, depth, ct, interlace } = ihdr;
  if (!w || !h || w > 4000 || h > 4000) fail('Das Logo darf höchstens 4000 × 4000 Pixel groß sein.');
  if (interlace) fail('Interlaced-PNGs werden nicht unterstützt. Bitte ohne „Interlace“ speichern.');
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  if (!chans) fail('Unbekanntes PNG-Farbformat.');
  if (depth === 16) fail('16-Bit-PNGs werden nicht unterstützt. Bitte als 8-Bit-PNG speichern.');
  if (ct !== 3 && ct !== 0 && depth !== 8) fail('Dieses PNG-Format wird nicht unterstützt.');
  if (ct === 3 && !palette) fail('Das PNG hat keine Farbpalette.');

  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { fail('Das PNG ist beschädigt.'); }
  const bitsPerPixel = chans * depth;
  const stride = Math.ceil((w * bitsPerPixel) / 8);
  const bpp = Math.max(1, bitsPerPixel >> 3);
  if (raw.length < h * (stride + 1)) fail('Das PNG ist unvollständig.');
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1; const dst = y * stride; const up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0;
      const b = y ? px[up + x] : 0;
      const c = x >= bpp && y ? px[up + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) fail('Das PNG ist beschädigt.');
      px[dst + x] = v & 0xFF;
    }
  }
  // Einzelnen Pixelwert (für Paletten/Graustufen mit < 8 Bit) lesen
  const sample = (y, x) => {
    if (depth === 8) return px[y * stride + x];
    const bit = x * depth; const byte = px[y * stride + (bit >> 3)];
    return (byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const gray = ct === 0 || ct === 4;
  const outC = gray ? 1 : 3;
  const color = Buffer.alloc(w * h * outC); const alpha = Buffer.alloc(w * h, 255);
  let hasAlpha = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (ct === 3) {
        const k = sample(y, x);
        color[i * 3] = palette[k * 3]; color[i * 3 + 1] = palette[k * 3 + 1]; color[i * 3 + 2] = palette[k * 3 + 2];
        if (trns && k < trns.length) alpha[i] = trns[k];
      } else if (ct === 0) {
        const v = sample(y, x); color[i] = depth === 8 ? v : Math.round((v * 255) / ((1 << depth) - 1));
      } else {
        const o = y * stride + x * chans;
        for (let c = 0; c < outC; c++) color[i * outC + c] = px[o + c];
        if (ct === 4 || ct === 6) alpha[i] = px[o + chans - 1];
      }
      if (alpha[i] !== 255) hasAlpha = true;
    }
  }
  const img = { w, h, bpc: 8, colorSpace: gray ? 'DeviceGray' : 'DeviceRGB', filter: 'FlateDecode', data: zlib.deflateSync(color) };
  if (hasAlpha) img.smask = zlib.deflateSync(alpha);
  return img;
}

module.exports = { prepare, ImageError };
