'use strict';
/**
 * Minimaler PDF-Schreiber ohne Abhängigkeiten: A4, Standardschrift Helvetica (WinAnsi), Text, Linien, Rechtecke.
 * Koordinaten: Punkte (1/72 Zoll), Ursprung links oben, y wächst nach unten.
 */
const zlib = require('node:zlib');
const WIDTHS = require('./fontmetrics');

const W = 595.28; const H = 841.89;
const SPECIAL = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89,
  0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F,
};
/* Zeichen ohne Grundbuchstaben nach Unicode-Zerlegung (ł, đ, ı …) und typografische Varianten */
const TRANSLIT = { 0x0141: 'L', 0x0142: 'l', 0x0110: 'D', 0x0111: 'd', 0x0131: 'i', 0x0126: 'H', 0x0127: 'h', 0x0166: 'T', 0x0167: 't',
  0x0218: 'S', 0x0219: 's', 0x021A: 'T', 0x021B: 't', 0x2010: '-', 0x2011: '-', 0x2012: '-', 0x2212: '-', 0x2032: "'", 0x2033: '"' };
const SPACES = /[\u2000-\u200A\u202F\u205F\u3000]/;
const INVISIBLE = /[\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF\p{M}\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{E0000}-\u{E007F}]/u;
function winAnsiCode(c) {
  if (c >= 0x20 && c <= 0x7E) return c;
  if (c >= 0xA0 && c <= 0xFF) return c;
  if (SPECIAL[c]) return SPECIAL[c];
  return 0;
}
/* Text für die Standardschrift: was WinAnsi kennt, bleibt; sonst Umschrift (ș → s, ć → c), unsichtbare Zeichen und Emojis entfallen. */
function toWinAnsi(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    const direct = winAnsiCode(c);
    if (direct) { out.push(direct); continue; }
    if (c === 0x09 || c === 0x0A || SPACES.test(ch)) { out.push(0x20); continue; }
    if (TRANSLIT[c]) { for (const t of TRANSLIT[c]) out.push(t.charCodeAt(0)); continue; }
    if (INVISIBLE.test(ch) || c < 0x20) continue;
    const base = [...ch.normalize('NFD')].map((x) => winAnsiCode(x.codePointAt(0))).filter(Boolean);
    if (base.length) { out.push(...base); continue; }
    out.push(0x3F);
  }
  return Buffer.from(out);
}
function charWidth(code, bold) {
  const w = (bold ? WIDTHS.bold : WIDTHS.regular)[code];
  return w || (code === 0x80 ? 556 : code >= 32 ? 556 : 0);
}
function textWidth(str, size, bold) {
  let w = 0;
  for (const b of toWinAnsi(str)) w += charWidth(b, bold);
  return (w * size) / 1000;
}
/** Kürzt Text mit Auslassungszeichen, bis er in die Breite passt. */
function fit(str, width, size, bold) {
  str = String(str);
  if (textWidth(str, size, bold) <= width) return str;
  let s = str;
  while (s.length > 1 && textWidth(s + '…', size, bold) > width) s = s.slice(0, -1);
  return s + '…';
}
const num = (n) => (Math.round(n * 100) / 100).toString();
function color(c) {
  if (!c) return '0 0 0';
  return c.map((v) => num(v)).join(' ');
}

class Pdf {
  constructor(info = {}) {
    this.info = info; this.pages = []; this.cur = null; this.images = [];
  }
  /** Bild (aus image.prepare) in das Rechteck x,y,w,h zeichnen. */
  image(img, x, y, w, h) {
    let n = this.images.indexOf(img);
    if (n < 0) { this.images.push(img); n = this.images.length - 1; }
    this.cur.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(H - y - h)} cm /Im${n + 1} Do Q`);
  }
  addPage() { this.cur = []; this.pages.push(this.cur); return this.pages.length; }
  text(x, y, str, o = {}) {
    const size = o.size || 10; const bold = !!o.bold;
    let px = x;
    const w = textWidth(str, size, bold);
    if (o.align === 'right') px = x - w; else if (o.align === 'center') px = x - w / 2;
    const hex = toWinAnsi(str).toString('hex');
    this.cur.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${color(o.color)} rg ${num(px)} ${num(H - y)} Td <${hex}> Tj ET`);
    return w;
  }
  line(x1, y1, x2, y2, o = {}) {
    this.cur.push(`${num(o.width || 0.5)} w ${color(o.color || [0, 0, 0])} RG ${num(x1)} ${num(H - y1)} m ${num(x2)} ${num(H - y2)} l S`);
  }
  rect(x, y, w, h, o = {}) {
    const parts = [];
    if (o.fill) parts.push(`${color(o.fill)} rg`);
    if (o.stroke) parts.push(`${color(o.stroke)} RG ${num(o.width || 0.5)} w`);
    parts.push(`${num(x)} ${num(H - y - h)} ${num(w)} ${num(h)} re ${o.fill && o.stroke ? 'B' : o.fill ? 'f' : 'S'}`);
    this.cur.push(parts.join(' '));
  }
  build() {
    const objs = []; // Index = Objektnummer-1
    const add = (body) => { objs.push(body); return objs.length; };
    const catalog = add(null); const pagesObj = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const xo = this.images.map((img, i) => {
      let smask = '';
      if (img.smask) smask = ` /SMask ${add({ stream: img.smask, dict: `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode` })} 0 R`;
      const id = add({ stream: img.data, dict: `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /${img.colorSpace} /BitsPerComponent ${img.bpc} /Filter /${img.filter}${smask}` });
      return `/Im${i + 1} ${id} 0 R`;
    });
    const xobj = xo.length ? ` /XObject << ${xo.join(' ')} >>` : '';
    const kids = [];
    for (const ops of this.pages) {
      const data = zlib.deflateSync(Buffer.from(ops.join('\n'), 'latin1'));
      const content = add({ stream: data, dict: '/Filter /FlateDecode' });
      const page = add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xobj} >> /Contents ${content} 0 R >>`);
      kids.push(page);
    }
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R /Lang (de-DE) >>`;
    const esc = (s) => '(' + toWinAnsi(s).toString('latin1').replace(/[\\()]/g, (m) => '\\' + m) + ')';
    const infoObj = add(`<< /Title ${esc(this.info.title || '')} /Author ${esc(this.info.author || '')} /Creator (Zeiterfassung) /Producer (Zeiterfassung) >>`);

    const chunks = []; const offsets = [];
    let pos = 0;
    const push = (b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'); chunks.push(buf); pos += buf.length; };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    objs.forEach((o, i) => {
      offsets.push(pos);
      push(`${i + 1} 0 obj\n`);
      if (o && o.stream) {
        push(`<< ${o.dict} /Length ${o.stream.length} >>\nstream\n`); push(o.stream); push('\nendstream');
      } else push(o);
      push('\nendobj\n');
    });
    const xref = pos;
    push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
    offsets.forEach((o) => push(String(o).padStart(10, '0') + ' 00000 n \n'));
    push(`trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return Buffer.concat(chunks);
  }
}

module.exports = { Pdf, textWidth, fit, toWinAnsi, W, H };
