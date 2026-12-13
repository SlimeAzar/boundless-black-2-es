// ndslib.js - Port a JavaScript de herramientas/ndslib.py, construir.py y
// graficos.py (solo lo necesario para parchear). Todo ocurre en el navegador.
'use strict';

const NDS = {};

NDS.crc16 = function (data) {
  let crc = 0xFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let k = 0; k < 8; k++) crc = (crc & 1) ? ((crc >>> 1) ^ 0xA001) : (crc >>> 1);
  }
  return crc;
};

function u16(d, o) { return d[o] | (d[o + 1] << 8); }
function u32(d, o) { return (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0; }
function w32(d, o, v) { d[o] = v & 255; d[o + 1] = (v >>> 8) & 255; d[o + 2] = (v >>> 16) & 255; d[o + 3] = (v >>> 24) & 255; }
function w16(d, o, v) { d[o] = v & 255; d[o + 1] = (v >>> 8) & 255; }

// ---------------------------------------------------------------- ROM en memoria
class Rom {
  constructor(data) {
    this.data = data;                      // Uint8Array con la ROM entera
    const d = data;
    this.gameCode = String.fromCharCode(d[12], d[13], d[14], d[15]);
    this.fntOff = u32(d, 0x40); this.fntSize = u32(d, 0x44);
    this.fatOff = u32(d, 0x48); this.fatSize = u32(d, 0x4C);
    this.nfiles = this.fatSize / 8;
    this.paths = {};
    walkFnt(d.subarray(this.fntOff, this.fntOff + this.fntSize), 0xF000, '', this.paths);
  }
  fatEntry(fid) { return [u32(this.data, this.fatOff + fid * 8), u32(this.data, this.fatOff + fid * 8 + 4)]; }
  readFile(key) {
    const fid = typeof key === 'string' ? this.paths[key] : key;
    const [s, e] = this.fatEntry(fid);
    return this.data.slice(s, e);
  }
  regions(skip) {
    const d = this.data, r = [[0, 0x8000]];
    for (let f = 0; f < this.nfiles; f++) {
      if (f === skip) continue;
      const [s, e] = this.fatEntry(f);
      if (e > s) r.push([s, e]);
    }
    for (const [o, l] of [[0x20, 0x2C], [0x30, 0x3C], [0x40, 0x44], [0x48, 0x4C], [0x50, 0x54], [0x58, 0x5C], [0x1C0, 0x1CC], [0x1D0, 0x1DC]]) {
      const a = u32(d, o), n = u32(d, l);
      if (a && n) r.push([a, a + n]);
    }
    const icon = u32(d, 0x68);
    if (icon) r.push([icon, icon + 0x2400]);
    r.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    return r;
  }
  ntrLimit() { const v = u16(this.data, 0x90); return v ? v * 0x80000 : 0x20000000; }
  replaceFile(key, nuevo) {
    const fid = typeof key === 'string' ? this.paths[key] : key;
    const [s, e] = this.fatEntry(fid);
    const regs = this.regions(fid), lim = this.ntrLimit(), size = nuevo.length;
    const cands = []; let prev = 0;
    for (const [rs, re] of regs.concat([[lim, lim]])) {
      const start = (prev + 0x1FF) & ~0x1FF;
      if (rs - start >= size && start + size <= lim) cands.push(start);
      prev = Math.max(prev, re);
    }
    if (!cands.length) throw new Error('No hay hueco libre en la ROM para un archivo de ' + size + ' bytes');
    let nxt = lim;
    for (const [rs] of regs) if (rs >= s && rs < nxt) nxt = rs;
    let ns;
    if (s + size <= nxt && !regs.some(([rs, re]) => rs < s && s < re)) ns = s;
    else { ns = cands[0]; this.data.fill(0xFF, s, e); }
    this.data.set(nuevo, ns);
    w32(this.data, this.fatOff + fid * 8, ns);
    w32(this.data, this.fatOff + fid * 8 + 4, ns + size);
    const used = Math.max(u32(this.data, 0x80), ns + size);
    w32(this.data, 0x80, used);
  }
  finalize() { w16(this.data, 0x15E, NDS.crc16(this.data.subarray(0, 0x15E))); return this.data; }
}

function walkFnt(fnt, did, prefix, out) {
  let off = u32(fnt, (did & 0xFFF) * 8), fid = u16(fnt, (did & 0xFFF) * 8 + 4);
  for (;;) {
    const b = fnt[off++];
    if (b === 0) break;
    const n = b & 0x7F;
    let name = '';
    for (let i = 0; i < n; i++) name += String.fromCharCode(fnt[off + i]);
    off += n;
    if (b & 0x80) { const sub = u16(fnt, off); off += 2; walkFnt(fnt, sub, prefix + name + '/', out); }
    else { out[prefix + name] = fid++; }
  }
}

// ROM de Boundless sin cargarla entera (512 MB no caben en el navegador de un móvil).
// Solo se leen la cabecera, la FNT, la FAT y los archivos que se van a tocar
// (prefetch). Los cambios se guardan como parches y la ROM final es un Blob
// hecho de trozos del archivo original + los parches: casi no gasta memoria.
// Hace exactamente lo mismo que Rom (y que el parcheador de Python).
class SparseRom {
  static async open(file) {
    const r = new SparseRom(); r.file = file; r.size = file.size;
    r.hdr = new Uint8Array(await file.slice(0, 0x200).arrayBuffer());
    const h = r.hdr;
    r.gameCode = String.fromCharCode(h[12], h[13], h[14], h[15]);
    const fntOff = u32(h, 0x40), fntSize = u32(h, 0x44);
    r.fatOff = u32(h, 0x48); r.fatSize = u32(h, 0x4C); r.nfiles = r.fatSize / 8;
    const fnt = new Uint8Array(await file.slice(fntOff, fntOff + fntSize).arrayBuffer());
    r.fat = new Uint8Array(await file.slice(r.fatOff, r.fatOff + r.fatSize).arrayBuffer());
    r.paths = {}; walkFnt(fnt, 0xF000, '', r.paths);
    r.cache = {}; r.parches = [];
    return r;
  }
  fid(key) { return typeof key === 'string' ? this.paths[key] : key; }
  fatEntry(fid) { return [u32(this.fat, fid * 8), u32(this.fat, fid * 8 + 4)]; }
  async prefetch(keys) {
    for (const k of keys) {
      const fid = this.fid(k);
      if (fid === undefined || this.cache[fid]) continue;
      const [s, e] = this.fatEntry(fid);
      this.cache[fid] = new Uint8Array(await this.file.slice(s, e).arrayBuffer());
    }
  }
  readFile(key) {
    const fid = this.fid(key);
    if (!this.cache[fid]) throw new Error('Archivo no precargado: ' + key);
    return this.cache[fid].slice();
  }
  regions(skip) {
    const d = this.hdr, r = [[0, 0x8000]];
    for (let f = 0; f < this.nfiles; f++) {
      if (f === skip) continue;
      const [s, e] = this.fatEntry(f);
      if (e > s) r.push([s, e]);
    }
    for (const [o, l] of [[0x20, 0x2C], [0x30, 0x3C], [0x40, 0x44], [0x48, 0x4C], [0x50, 0x54], [0x58, 0x5C], [0x1C0, 0x1CC], [0x1D0, 0x1DC]]) {
      const a = u32(d, o), n = u32(d, l);
      if (a && n) r.push([a, a + n]);
    }
    const icon = u32(d, 0x68);
    if (icon) r.push([icon, icon + 0x2400]);
    r.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    return r;
  }
  ntrLimit() { const v = u16(this.hdr, 0x90); return v ? v * 0x80000 : 0x20000000; }
  replaceFile(key, nuevo) {
    const fid = this.fid(key);
    const [s, e] = this.fatEntry(fid);
    const regs = this.regions(fid), lim = this.ntrLimit(), size = nuevo.length;
    const cands = []; let prev = 0;
    for (const [rs, re] of regs.concat([[lim, lim]])) {
      const start = (prev + 0x1FF) & ~0x1FF;
      if (rs - start >= size && start + size <= lim) cands.push(start);
      prev = Math.max(prev, re);
    }
    if (!cands.length) throw new Error('No hay hueco libre en la ROM para un archivo de ' + size + ' bytes');
    let nxt = lim;
    for (const [rs] of regs) if (rs >= s && rs < nxt) nxt = rs;
    let ns;
    if (s + size <= nxt && !regs.some(([rs, re]) => rs < s && s < re)) ns = s;
    else { ns = cands[0]; this.parches.push({ a: s, b: e, relleno: 0xFF }); }
    this.parches.push({ a: ns, b: ns + size, buf: nuevo });
    this.cache[fid] = nuevo;
    w32(this.fat, fid * 8, ns);
    w32(this.fat, fid * 8 + 4, ns + size);
    w32(this.hdr, 0x80, Math.max(u32(this.hdr, 0x80), ns + size));
  }
  // Devuelve la ROM final como Blob: trozos del original + parches (el último gana).
  finalize() {
    w16(this.hdr, 0x15E, NDS.crc16(this.hdr.subarray(0, 0x15E)));
    const ps = this.parches.concat([{ a: this.fatOff, b: this.fatOff + this.fatSize, buf: this.fat },
                                    { a: 0, b: 0x200, buf: this.hdr }]);
    let tramos = [{ a: 0, b: this.size, orig: true }];
    for (const p of ps) {
      const nuevos = [];
      for (const t of tramos) {
        if (t.b <= p.a || t.a >= p.b) { nuevos.push(t); continue; }
        if (t.a < p.a) nuevos.push(Object.assign({}, t, { b: p.a }));
        if (t.b > p.b) nuevos.push(Object.assign({}, t, { a: p.b, desde: (t.desde || 0) + (p.b - t.a) }));
      }
      nuevos.push({ a: p.a, b: p.b, buf: p.buf, relleno: p.relleno, desde: 0 });
      tramos = nuevos.sort((x, y) => x.a - y.a);
    }
    const partes = tramos.map(t => t.orig ? this.file.slice(t.a, t.b)
      : t.buf ? t.buf.subarray(t.desde, t.desde + (t.b - t.a))
      : new Uint8Array(t.b - t.a).fill(t.relleno));
    return new Blob(partes, { type: 'application/octet-stream' });
  }
}

// ROM leída por trozos desde un File (para el Negro 2: no hace falta cargarla entera)
class LazyRom {
  static async open(file) {
    const r = new LazyRom(); r.file = file;
    const hdr = new Uint8Array(await file.slice(0, 0x200).arrayBuffer());
    r.gameCode = String.fromCharCode(hdr[12], hdr[13], hdr[14], hdr[15]);
    const fntOff = u32(hdr, 0x40), fntSize = u32(hdr, 0x44);
    r.fatOff = u32(hdr, 0x48); const fatSize = u32(hdr, 0x4C);
    const fnt = new Uint8Array(await file.slice(fntOff, fntOff + fntSize).arrayBuffer());
    r.fat = new Uint8Array(await file.slice(r.fatOff, r.fatOff + fatSize).arrayBuffer());
    r.paths = {}; walkFnt(fnt, 0xF000, '', r.paths);
    return r;
  }
  async readFile(key) {
    const fid = this.paths[key];
    const s = u32(this.fat, fid * 8), e = u32(this.fat, fid * 8 + 4);
    return new Uint8Array(await this.file.slice(s, e).arrayBuffer());
  }
}

// ---------------------------------------------------------------- NARC
NDS.narcUnpack = function (d) {
  const hs = u16(d, 0xC); let off = hs;
  const btafSize = u32(d, off + 4), count = u16(d, off + 8);
  const ent = [];
  for (let i = 0; i < count; i++) ent.push([u32(d, off + 12 + i * 8), u32(d, off + 16 + i * 8)]);
  off += btafSize;
  const btnfSize = u32(d, off + 4);
  const btnf = d.slice(off + 8, off + btnfSize);
  off += btnfSize;
  const base = off + 8;
  return { files: ent.map(([s, e]) => d.slice(base + s, base + e)), btnf };
};

NDS.narcPack = function (files, btnf) {
  if (!btnf) btnf = new Uint8Array([4, 0, 0, 0, 0, 0, 1, 0]);
  const pad = (-btnf.length) & 3;
  const bt = new Uint8Array(btnf.length + pad); bt.fill(0xFF); bt.set(btnf);
  let gsize = 0; const pos = [];
  for (const f of files) { pos.push([gsize, gsize + f.length]); gsize += f.length; gsize += (-gsize) & 3; }
  const btafLen = 12 + files.length * 8, btnfLen = 8 + bt.length, gmifLen = 8 + gsize;
  const total = 16 + btafLen + btnfLen + gmifLen;
  const out = new Uint8Array(total);
  out.set([0x4E, 0x41, 0x52, 0x43]); w16(out, 4, 0xFFFE); w16(out, 6, 0x0100); w32(out, 8, total); w16(out, 12, 16); w16(out, 14, 3);
  let o = 16;
  out.set([0x42, 0x54, 0x41, 0x46], o); w32(out, o + 4, btafLen); w16(out, o + 8, files.length); w16(out, o + 10, 0);
  pos.forEach(([s, e], i) => { w32(out, o + 12 + i * 8, s); w32(out, o + 16 + i * 8, e); });
  o += btafLen;
  out.set([0x42, 0x54, 0x4E, 0x46], o); w32(out, o + 4, btnfLen); out.set(bt, o + 8); o += btnfLen;
  out.set([0x47, 0x4D, 0x49, 0x46], o); w32(out, o + 4, gmifLen);
  const base = o + 8;
  files.forEach((f, i) => {
    out.set(f, base + pos[i][0]);
    const end = base + pos[i][1], next = (i + 1 < files.length) ? base + pos[i + 1][0] : base + gsize;
    out.fill(0xFF, end, next);
  });
  return out;
};

// ---------------------------------------------------------------- Textos Gen 5
const rotl = k => ((k << 3) | (k >>> 13)) & 0xFFFF;
const rotr = k => ((k >>> 3) | (k << 13)) & 0xFFFF;
const hex4 = v => v.toString(16).toUpperCase().padStart(4, '0');

function printable(c) {
  if (c === 0x7B || c === 0x7D || c === 0x5C) return false;
  if (c >= 0x20 && c < 0x7F) return true;
  if (c >= 0xA0 && c <= 0x17F) return true;
  return [0x2026, 0x201C, 0x201D, 0x2018, 0x2019, 0x2014, 0x2013, 0x2022].includes(c);
}

function decodeChars(chars) {
  const out = []; let i = 0; const n = chars.length;
  while (i < n) {
    const c = chars[i];
    if (c === 0xFFFF) break;
    if (c === 0xFFFE) { out.push('\\n'); i++; }
    else if (c === 0xF000 && i + 2 < n) {
      const cmd = chars[i + 1], argc = chars[i + 2];
      const args = chars.slice(i + 3, i + 3 + argc);
      let s = '{' + hex4(cmd);
      if (argc) s += '|' + args.map(a => a.toString(16).toUpperCase()).join(',');
      out.push(s + '}'); i += 3 + argc;
    } else if (c === 0xF100) {
      let bits = 0n, nb = 0; const dec = []; let done = false;
      for (const w of chars.slice(i + 1)) {
        bits |= BigInt(w) << BigInt(nb); nb += 16;
        while (nb >= 9) {
          const v = Number(bits & 0x1FFn); bits >>= 9n; nb -= 9;
          if (v === 0x1FF) { done = true; break; }
          dec.push(v);
        }
        if (done) break;
      }
      const rest = decodeChars(dec.concat([0xFFFF]));
      if (rest === null) return null;
      out.push(rest); break;
    } else if (printable(c)) { out.push(String.fromCharCode(c)); i++; }
    else if (c === 0x7B) { out.push('{{'); i++; }
    else if (c === 0x7D) { out.push('}}'); i++; }
    else { out.push('{U:' + hex4(c) + '}'); i++; }
  }
  return out.join('');
}

function encodeText(s) {
  if (s.startsWith('{RAW:')) {
    const h = s.slice(5, -1), r = [];
    for (let j = 0; j < h.length; j += 4) r.push(parseInt(h.substr(j, 4), 16));
    return r;
  }
  const chars = []; let i = 0;
  while (i < s.length) {
    if (s.startsWith('\\n', i)) { chars.push(0xFFFE); i += 2; }
    else if (s.startsWith('{{', i)) { chars.push(0x7B); i += 2; }
    else if (s.startsWith('}}', i)) { chars.push(0x7D); i += 2; }
    else if (s[i] === '{') {
      const j = s.indexOf('}', i), tok = s.slice(i + 1, j);
      if (tok.startsWith('U:')) chars.push(parseInt(tok.slice(2), 16));
      else {
        let cmd = tok, args = [];
        if (tok.includes('|')) { const p = tok.split('|'); cmd = p[0]; args = p[1].split(',').map(x => parseInt(x, 16)); }
        chars.push(0xF000, parseInt(cmd, 16), args.length, ...args);
      }
      i = j + 1;
    } else { chars.push(s.charCodeAt(i)); i++; }
  }
  chars.push(0xFFFF);
  return chars;
}

function stripPad(chars) {
  const k = chars.indexOf(0xFFFF);
  if (k >= 0 && chars.slice(k).every(c => c === 0xFFFF)) return chars.slice(0, k + 1);
  return chars;
}
const eqArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

NDS.textDecode = function (d) {
  const nsec = u16(d, 0), nent = u16(d, 2), secs = [];
  for (let s = 0; s < nsec; s++) {
    const so = u32(d, 12 + s * 4), strings = [];
    for (let i = 0; i < nent; i++) {
      const eo = u32(d, so + 4 + i * 8), ln = u16(d, so + 8 + i * 8);
      const dec = new Array(ln);
      if (ln) {
        let key = u16(d, so + eo + (ln - 1) * 2) ^ 0xFFFF;
        for (let j = ln - 1; j >= 0; j--) { dec[j] = u16(d, so + eo + j * 2) ^ key; key = rotr(key); }
      }
      let str = decodeChars(dec);
      if (str !== null && dec.length && dec[0] === 0xF100) { /* comprimido */ }
      else if (str !== null && eqArr(encodeText(str), stripPad(dec))) { /* relleno */ }
      else if (str === null || !eqArr(encodeText(str), dec)) str = '{RAW:' + dec.map(hex4).join('') + '}';
      strings.push(str);
    }
    secs.push(strings);
  }
  return secs;
};

NDS.textEncode = function (sections) {
  const nsec = sections.length, nent = sections[0].length, blobs = [];
  for (const strings of sections) {
    const table = new Uint8Array(nent * 8), bodyParts = []; let bodyLen = 0;
    const base = 4 + nent * 8;
    strings.forEach((s, i) => {
      const chars = encodeText(s);
      let key = (0x7C89 + i * 0x2983) & 0xFFFF;
      const enc = new Uint8Array(chars.length * 2);
      chars.forEach((c, k) => { w16(enc, k * 2, c ^ key); key = rotl(key); });
      w32(table, i * 8, base + bodyLen); w16(table, i * 8 + 4, chars.length); w16(table, i * 8 + 6, 0);
      bodyParts.push(enc); bodyLen += enc.length;
    });
    let secLen = nent * 8 + bodyLen;
    const pad = ((secLen + 4) % 4) ? 4 - (secLen + 4) % 4 : 0;
    const blob = new Uint8Array(4 + secLen + pad);
    w32(blob, 0, secLen + pad + 4); blob.set(table, 4);
    let o = 4 + table.length; for (const p of bodyParts) { blob.set(p, o); o += p.length; }
    blobs.push(blob);
  }
  const hdrSize = 12 + 4 * nsec; let total = hdrSize; const offs = [];
  for (const b of blobs) { offs.push(total); total += b.length; }
  const out = new Uint8Array(total);
  w16(out, 0, nsec); w16(out, 2, nent); w32(out, 4, Math.max(...blobs.map(b => b.length))); w32(out, 8, 0);
  offs.forEach((o, i) => w32(out, 12 + i * 4, o));
  blobs.forEach((b, i) => out.set(b, offs[i]));
  return out;
};

// ---------------------------------------------------------------- Aplicar traducción
const ARCHIVOS = { a002: 'a/0/0/2', a003: 'a/0/0/3' };

// Igual que construir.aplicar: 1) número + inglés conocidos, 2) el mismo inglés en
// otro número del archivo (el más cercano), 3) se queda en inglés y se apunta.
const VACIOS = new Set(['', '???', '-----', '--', 'no data', '(?)']);
NDS.aplicarTexto = function (rom, trad, origen, versiones, log) {
  let cambios = 0, movidas = 0; const revisar = [];
  versiones = versiones || {};
  const union = (a, b) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].sort();
  for (const narc of union(trad, versiones)) {
    const ruta = ARCHIVOS[narc];
    const { files, btnf } = NDS.narcUnpack(rom.readFile(ruta));
    for (const arch of union(trad[narc], versiones[narc])) {
      const lineas = (trad[narc] || {})[arch] || {};
      const idx = parseInt(arch, 10);
      if (idx >= files.length) { revisar.push(narc + '/' + arch + ': el archivo ya no existe'); continue; }
      const secs = NDS.textDecode(files[idx]);
      const org = ((origen || {})[narc] || {})[arch] || {};
      const ver = (versiones[narc] || {})[arch] || [];
      const pares = Object.keys(lineas).filter(li => li in org).map(li => [parseInt(li, 10), org[li], lineas[li]]).concat(ver);
      pares.sort((x, y) => x[0] - y[0]);
      const mem = new Map(), exacta = new Map();
      for (const [i, en, es] of pares) if (!VACIOS.has(en)) { if (!mem.has(en)) mem.set(en, []); mem.get(en).push([i, es]); }
      for (const [i, en, es] of ver) exacta.set(i + '\u0000' + en, es);
      for (let i = 0; i < secs[0].length; i++) {
        const actual = secs[0][i], li = String(i), clave = i + '\u0000' + actual;
        let texto;
        if (exacta.has(clave)) texto = exacta.get(clave);
        else if (li in lineas && (!origen || !(li in org) || org[li] === actual)) texto = lineas[li];
        else if (mem.has(actual)) {
          let mejor = null;
          for (const c of mem.get(actual)) if (!mejor || Math.abs(c[0] - i) < Math.abs(mejor[0] - i)) mejor = c;
          texto = mejor[1]; movidas++;
        } else {
          if (li in lineas && !VACIOS.has(actual))
            revisar.push(narc + '/' + arch + '/' + li + ': cambió en esta versión\n   antes: ' + org[li] + '\n   ahora: ' + actual);
          continue;
        }
        if (actual !== texto) { secs[0][i] = texto; cambios++; }
      }
      files[idx] = NDS.textEncode(secs);
    }
    rom.replaceFile(ruta, NDS.narcPack(files, btnf));
  }
  log('Líneas traducidas: ' + cambios);
  if (movidas) log('Líneas encontradas en otro número: ' + movidas);
  return revisar;
};

async function sha1hex(u8) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', u8));
  return Array.from(h, b => b.toString(16).padStart(2, '0')).join('');
}
const eqU8 = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

NDS.aplicarGraficos = async function (rom, es, cfg, log) {
  let total = 0, saltados = 0;
  for (const [ruta, idx] of Object.entries(cfg.copiar)) {
    const { files: fb, btnf } = NDS.narcUnpack(rom.readFile(ruta));
    const { files: fe } = NDS.narcUnpack(await es.readFile(ruta));
    const n = Math.min(fb.length, fe.length), h = (cfg.huellas || {})[ruta] || {};
    let c = 0;
    for (const i of idx) {
      if (i < n && !eqU8(fb[i], fe[i])) {
        if (h[i] && await sha1hex(fb[i]) !== h[i]) { saltados++; continue; }
        fb[i] = fe[i];
        const rel = ((cfg.rellenar || {})[ruta] || {})[i];
        if (rel) { fb[i] = fe[i].slice(); for (const [t, v] of rel) {
          const o = 16 + 0x20 + t * 32;
          if (typeof v === 'string') for (let k = 0; k < 32; k++) fb[i][o + k] = parseInt(v.substr(k * 2, 2), 16);
          else fb[i].fill(v, o, o + 32);
        } }
        c++;
      }
    }
    if (c) { rom.replaceFile(ruta, NDS.narcPack(fb, btnf)); total += c; }
  }
  if (saltados) log('Gráficos distintos en esta versión (se dejan como están): ' + saltados);
  return total;
};

// Icono HADA (igual que graficos.icono_hada)
function grid(px) {
  const g = Array.from({ length: 16 }, () => new Array(32).fill(0));
  for (let t = 0; t < 8; t++) {
    const bx = (t % 4) * 8, by = Math.floor(t / 4) * 8;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++)
      g[by + y][bx + x] = (px[t * 32 + y * 4 + (x >> 1)] >> (4 * (x & 1))) & 15;
  }
  return g;
}
function ungrid(g) {
  const out = new Uint8Array(256);
  for (let t = 0; t < 8; t++) {
    const bx = (t % 4) * 8, by = Math.floor(t / 4) * 8;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x += 2)
      out[t * 32 + y * 4 + (x >> 1)] = g[by + y][bx + x] | (g[by + y][bx + x + 1] << 4);
  }
  return out;
}
const ncgrPx = d => { const ds = u32(d, 16 + 24); return [16 + 0x20, d.slice(16 + 0x20, 16 + 0x20 + ds)]; };

NDS.aplicarHada = async function (rom, es, huella, log) {
  const { files: fb, btnf } = NDS.narcUnpack(rom.readFile('a/0/8/2'));
  const { files: fe } = NDS.narcUnpack(await es.readFile('a/0/8/2'));
  if (huella && await sha1hex(fb[51]) !== huella) { log('El icono FAIRY cambió en esta versión: no se toca.'); return; }
  const letra = (ic, c0) => { const g = grid(ncgrPx(ic)[1]); return Array.from({ length: 8 }, (_, y) => Array.from({ length: 5 }, (_, x) => { const v = g[4 + y][c0 + x]; return (v === 14 || v === 15) ? v : null; })); };
  const H = letra(fe[48], 4), A = letra(fe[44], 5), D = letra(fe[49], 1);
  const [off, px] = ncgrPx(fb[51]); const g = grid(px), fondo = g[6][2];
  for (let y = 4; y < 12; y++) for (let x = 1; x < 31; x++) if (g[y][x] === 14 || g[y][x] === 15) g[y][x] = fondo;
  const x0 = 1 + Math.floor((30 - 23) / 2);
  [H, A, D, A].forEach((L, k) => { for (let y = 0; y < 8; y++) for (let x = 0; x < 5; x++) if (L[y][x] !== null) g[4 + y][x0 + k * 6 + x] = L[y][x]; });
  const tiles = ungrid(g);
  const nuevo = fb[51].slice(); nuevo.set(tiles, off); fb[51] = nuevo;
  rom.replaceFile('a/0/8/2', NDS.narcPack(fb, btnf));
  const { files: hb, btnf: hbtnf } = NDS.narcUnpack(rom.readFile('a/1/2/5'));
  const { files: he } = NDS.narcUnpack(await es.readFile('a/1/2/5'));
  const hoja = he[23].slice(); hoja.set(tiles, ncgrPx(he[23])[0] + 136 * 32); hb[23] = hoja;
  rom.replaceFile('a/1/2/5', NDS.narcPack(hb, hbtnf));
  log('Icono HADA dibujado.');
};

// Carteles CAMPO y TIEMPO del combate (dibujos propios: no necesitan el Negro 2)
NDS.aplicarCarteles = async function (rom, cfg, log) {
  if (!cfg) return 0;
  const { files, btnf } = NDS.narcUnpack(rom.readFile(cfg.ruta));
  let n = 0;
  for (const [i, m] of Object.entries(cfg.miembros)) {
    if (i >= files.length || await sha1hex(files[i]) !== m.sha1) continue;
    const d = files[i].slice(), b = Uint8Array.from(m.datos.match(/../g), x => parseInt(x, 16));
    for (const o of m.desde) d.set(b, o);
    files[i] = d; n++;
  }
  if (n) rom.replaceFile(cfg.ruta, NDS.narcPack(files, btnf));
  log('Carteles CAMPO y TIEMPO: ' + n);
  return n;
};

// DexNav: el paquete trae el miembro ya traducido; solo se pone si el de la ROM es el esperado.
NDS.aplicarDexNav = async function (rom, d, log) {
  if (!d) return false;
  const { files, btnf } = NDS.narcUnpack(rom.readFile(d.narc));
  let n = 0; const total = Object.keys(d.miembros).length;
  for (const [m, variantes] of Object.entries(d.miembros)) {
    const datos = variantes[await sha1hex(files[m])];
    if (!datos) continue;
    const bin = atob(datos), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    files[m] = u; n++;
  }
  if (n) rom.replaceFile(d.narc, NDS.narcPack(files, btnf));
  log('DexNav traducido: ' + n + ' de ' + total + ' pantallas');
  return n === total;
};

NDS.Rom = Rom; NDS.LazyRom = LazyRom; NDS.SparseRom = SparseRom;
// archivos que lee el parche (para precargarlos en SparseRom)
NDS.archivosNecesarios = paq => ['a/0/0/2', 'a/0/0/3', 'a/0/8/2', 'a/1/2/5']
  .concat(Object.keys((paq.graficos || {}).copiar || {}), paq.dexnav ? [paq.dexnav.narc] : [], paq.carteles ? [paq.carteles.ruta] : []);
if (typeof module !== 'undefined') module.exports = NDS;
