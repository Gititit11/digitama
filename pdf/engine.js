/* PDF 용량 줄이기 — 압축 엔진
 *
 * pdf-lib 로 PDF 를 열어서 글자·도형은 그대로 두고 무거운 것만 줄인다.
 *   1. 아무도 가리키지 않는 조각 지우기 (덧붙여 저장하면서 남은 옛 그림 같은 것)
 *   2. 다른 프로그램이 남긴 개인 데이터(PieceInfo), 페이지 미리보기(Thumb) 지우기
 *   3. 똑같은 그림·글꼴이 여러 번 들어 있으면 하나로 합치기
 *   4. 큰 그림을 줄이고 JPEG 로 다시 굽기 (더 작아질 때만 바꿈)
 *   5. 압축 안 된 데이터 압축하기, 객체를 묶어서 압축해 저장하기
 *
 * 그림 다시 굽기(JPEG 인코딩)는 밖에서 recode 로 넣어 준다: 브라우저 워커는 OffscreenCanvas 를 쓰고,
 * node 시험은 가짜 함수를 쓴다. 브라우저에서는 self.PdfSqueeze, node 에서는 require 로 쓴다.
 */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make(require('./vendor/pdf-lib.min.js'));
  else root.PdfSqueeze = make(root.PDFLib);
})(typeof self !== 'undefined' ? self : this, function (L) {
  'use strict';

  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFStream, PDFNumber, PDFBool, PDFHeader, decodePDFRawStream } = L;
  const N = (s) => PDFName.of(s);

  // 이보다 작은 그림은 다시 구워도 얼마 안 줄어서 건드리지 않는다
  const MIN_IMAGE_BYTES = 12 * 1024;
  // 새 그림이 원래보다 이만큼은 작아야 바꾼다 (조금 줄자고 화질을 버리지 않게)
  const KEEP_RATIO = 0.9;
  // 너무 큰 그림은 폰 메모리가 모자랄 수 있어서 건너뛴다 (픽셀 수)
  const MAX_PIXELS = 60e6;
  // 이 필터들은 pdf-lib 로 풀 수 있다
  const PLAIN_FILTERS = new Set(['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode']);

  /**
   * @param {Uint8Array|ArrayBuffer} input 원본 PDF
   * @param {{maxDim:number, quality:number, gray?:boolean}} opts 그림 긴 변 최대 픽셀, JPEG 화질(0~1), 흑백
   * @param {{recode?:Function, progress?:Function}} hooks
   * @returns {Promise<{bytes:Uint8Array, report:object}>}
   */
  async function squeeze(input, opts, hooks = {}) {
    const progress = hooks.progress || (() => {});
    const recode = hooks.recode || null;
    progress('open', 0, 1);
    // 잠긴 PDF 는 여기서 EncryptedPDFError 가 난다 (밖에서 받아서 '그림으로 줄이기'를 권한다)
    const doc = await PDFDocument.load(input, { updateMetadata: false });
    const ctx = doc.context;
    const report = { images: 0, imagesShrunk: 0, merged: 0, junk: 0, packed: 0, dropped: 0 };

    report.junk = stripJunk(ctx);
    report.dropped = collectGarbage(ctx);
    report.merged = mergeTwins(ctx);

    const images = findImages(ctx);
    report.images = images.length;
    if (recode) {
      for (let i = 0; i < images.length; i++) {
        progress('images', i, images.length);
        if (await shrinkImage(ctx, images[i], opts, recode)) report.imagesShrunk++;
      }
      progress('images', images.length, images.length);
    }

    report.packed = repack(ctx);
    report.dropped += collectGarbage(ctx);
    // 객체 묶음(object stream)은 PDF 1.5 부터라서 머리글 버전을 올려 둔다
    if (Number(ctx.header.major + '.' + ctx.header.minor) < 1.5) ctx.header = PDFHeader.forVersion(1, 7);

    progress('save', 0, 1);
    const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
    progress('save', 1, 1);
    return { bytes, report };
  }

  // ── 1. 안 쓰는 조각 지우기 ────────────────────────────────────────────
  // 문서 뿌리(Root, Info)에서 닿는 것만 남긴다
  function collectGarbage(ctx) {
    const seen = new Set();
    const todo = [];
    const visit = (o) => {
      if (o instanceof PDFRef) {
        if (!seen.has(o)) { seen.add(o); const t = ctx.lookup(o); if (t) todo.push(t); }
      } else if (o instanceof PDFDict) {
        for (const [, v] of o.entries()) visit(v);
      } else if (o instanceof PDFArray) {
        for (let i = 0; i < o.size(); i++) visit(o.get(i));
      } else if (o instanceof PDFStream) {
        visit(o.dict);
      }
    };
    const t = ctx.trailerInfo;
    if (!t.Root) return 0; // 뿌리를 못 찾으면 아무것도 지우지 않는다
    visit(t.Root);
    if (t.Info) visit(t.Info);
    while (todo.length) visit(todo.pop());
    let n = 0;
    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (!seen.has(ref)) { ctx.delete(ref); n++; }
    }
    return n;
  }

  // ── 2. 남의 프로그램 데이터, 페이지 미리보기 지우기 ─────────────────────
  // PieceInfo 는 일러스트레이터 같은 프로그램이 자기 편집용으로 넣는 것이라 보기에는 필요 없다
  function stripJunk(ctx) {
    let n = 0;
    for (const [, obj] of ctx.enumerateIndirectObjects()) {
      const d = obj instanceof PDFDict ? obj : obj instanceof PDFStream ? obj.dict : null;
      if (!d) continue;
      if (d.has(N('PieceInfo'))) { d.delete(N('PieceInfo')); n++; }
      if (d.has(N('Thumb')) && d.lookup(N('Type')) === N('Page')) { d.delete(N('Thumb')); n++; }
    }
    return n;
  }

  // ── 3. 똑같은 데이터 합치기 ─────────────────────────────────────────────
  // 여러 PDF 를 합친 파일에는 같은 글꼴·로고가 몇 번씩 들어 있는 일이 많다
  function mergeTwins(ctx) {
    let total = 0;
    // 그림과 그 투명 마스크처럼 서로 가리키는 것은 한 번 합친 뒤에야 같아지므로 몇 번 돈다
    for (let pass = 0; pass < 3; pass++) {
      const byKey = new Map();
      const remap = new Map();
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
        if (!(obj instanceof PDFRawStream) || obj.contents.length < 64) continue;
        const key = obj.contents.length + ':' + fnv(obj.contents) + ':' + dictKey(obj.dict);
        const list = byKey.get(key);
        if (!list) { byKey.set(key, [ref]); continue; }
        const twin = list.find((r) => sameBytes(ctx.lookup(r).contents, obj.contents));
        if (twin) remap.set(ref, twin);
        else list.push(ref);
      }
      if (!remap.size) break;
      pointElsewhere(ctx, remap);
      for (const ref of remap.keys()) ctx.delete(ref);
      total += remap.size;
    }
    return total;
  }

  function dictKey(dict) {
    let s = '';
    for (const [k, v] of dict.entries()) {
      if (k === N('Length')) continue;
      s += k.asString() + ' ' + v.toString() + ' ';
    }
    return s;
  }

  function fnv(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // remap 에 있는 참조를 전부 짝꿍으로 바꿔 단다
  function pointElsewhere(ctx, remap) {
    const fix = (o) => {
      if (o instanceof PDFDict) {
        for (const [k, v] of o.entries()) {
          if (v instanceof PDFRef) { const r = remap.get(v); if (r) o.set(k, r); } else fix(v);
        }
      } else if (o instanceof PDFArray) {
        for (let i = 0; i < o.size(); i++) {
          const v = o.get(i);
          if (v instanceof PDFRef) { const r = remap.get(v); if (r) o.set(i, r); } else fix(v);
        }
      } else if (o instanceof PDFStream) {
        fix(o.dict);
      }
    };
    for (const [, obj] of ctx.enumerateIndirectObjects()) fix(obj);
  }

  // ── 4. 그림 줄이기 ──────────────────────────────────────────────────────
  function findImages(ctx) {
    const masks = new Set();
    const images = [];
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream) || obj.dict.lookup(N('Subtype')) !== N('Image')) continue;
      images.push(ref);
      for (const key of ['SMask', 'Mask']) {
        const m = obj.dict.get(N(key));
        if (m instanceof PDFRef) masks.add(m);
      }
    }
    // 투명도 마스크는 흑백 한 채널이어야 해서 JPEG(RGB)로 바꾸지 않는다
    return images.filter((r) => !masks.has(r));
  }

  /** 그림 하나를 줄여 본다. 바꿨으면 true */
  async function shrinkImage(ctx, ref, opts, recode) {
    const s = ctx.lookup(ref);
    const d = s.dict;
    const info = describeImage(ctx, s);
    if (!info) return false;
    const { width: w, height: h, comps, kind } = info;

    let data;
    if (kind === 'jpeg') {
      data = s.contents;
      // [/ASCII85Decode /DCTDecode] 처럼 JPEG 앞에 다른 포장이 있으면 그것부터 벗긴다
      if (info.wrappers.length) {
        try {
          data = decodePDFRawStream({ dict: ctx.obj({ Filter: info.wrappers }), contents: s.contents }).decode();
        } catch (e) {
          return false;
        }
      }
    } else {
      try {
        data = decodePDFRawStream(s).decode();
        data = unpredict(data, info.params, w, comps);
      } catch (e) {
        return false;
      }
      if (!data || data.length < w * h * comps) return false;
    }

    const scale = Math.min(1, opts.maxDim / Math.max(w, h));
    const outWidth = Math.max(1, Math.round(w * scale));
    const outHeight = Math.max(1, Math.round(h * scale));
    let jpg = null;
    try {
      jpg = await recode({ kind, data, width: w, height: h, comps, outWidth, outHeight, quality: opts.quality, gray: !!opts.gray });
    } catch (e) {
      jpg = null;
    }
    if (!jpg || !jpg.length || jpg.length >= s.contents.length * KEEP_RATIO) return false;

    const nd = d.clone(ctx);
    for (const k of ['Filter', 'DecodeParms', 'Decode', 'Length', 'DL']) nd.delete(N(k));
    nd.set(N('Width'), PDFNumber.of(outWidth));
    nd.set(N('Height'), PDFNumber.of(outHeight));
    nd.set(N('BitsPerComponent'), PDFNumber.of(8));
    nd.set(N('Filter'), N('DCTDecode'));
    // 캔버스가 굽는 JPEG 는 늘 RGB 다. 원래 RGB 였으면 색 공간(ICC 등)을 그대로 둔다
    if (comps !== 3 || opts.gray) nd.set(N('ColorSpace'), N('DeviceRGB'));
    ctx.assign(ref, PDFRawStream.of(nd, jpg));
    return true;
  }

  /** 다시 구울 수 있는 그림인지 본다. 못 하면 null */
  function describeImage(ctx, s) {
    const d = s.dict;
    if (s.contents.length < MIN_IMAGE_BYTES) return null;
    if (d.lookup(N('ImageMask')) === PDFBool.True) return null;
    const width = num(d.lookup(N('Width')));
    const height = num(d.lookup(N('Height')));
    if (!width || !height || width * height > MAX_PIXELS) return null;
    if (num(d.lookup(N('BitsPerComponent'))) !== 8) return null;
    if (d.has(N('Decode'))) return null; // 색을 뒤집는 그림은 건드리지 않는다
    if (d.lookup(N('Mask')) instanceof PDFArray) return null; // 특정 색을 투명하게 하는 그림은 JPEG 로 하면 깨진다
    const smask = d.lookup(N('SMask'));
    if (smask instanceof PDFStream && smask.dict.has(N('Matte'))) return null; // 마스크와 크기가 같아야 하는 그림
    const comps = colorComps(d.lookup(N('ColorSpace')));
    if (comps !== 1 && comps !== 3) return null; // CMYK·색인 색 같은 것은 그대로 둔다

    const filters = filterNames(d);
    if (!filters) return null;
    const params = paramList(d, filters.length);
    if (filters.length && filters[filters.length - 1] === 'DCTDecode') {
      const wrappers = filters.slice(0, -1);
      if (!wrappers.every((f) => PLAIN_FILTERS.has(f))) return null;
      if (params.some(Boolean)) return null; // ColorTransform 을 따로 정한 JPEG 는 브라우저와 색이 달라질 수 있다
      return { width, height, comps, kind: 'jpeg', wrappers };
    }
    if (!filters.every((f) => PLAIN_FILTERS.has(f))) return null; // JPEG2000, JBIG2, 팩스 압축 등
    // 예측(Predictor)은 마지막 단계에만 있는 경우만 푼다
    for (let i = 0; i < params.length - 1; i++) if (predictorOf(params[i]) > 1) return null;
    return { width, height, comps, kind: 'raw', params: params[params.length - 1] || null };
  }

  function num(o) {
    return o instanceof PDFNumber ? o.asNumber() : 0;
  }

  function colorComps(cs) {
    if (cs instanceof PDFName) {
      return { DeviceRGB: 3, CalRGB: 3, DeviceGray: 1, CalGray: 1 }[cs.decodeText()] || 0;
    }
    if (cs instanceof PDFArray && cs.size() > 0) {
      const family = cs.lookup(0);
      if (!(family instanceof PDFName)) return 0;
      const name = family.decodeText();
      if (name === 'CalRGB') return 3;
      if (name === 'CalGray') return 1;
      if (name === 'ICCBased') {
        const icc = cs.lookup(1);
        return icc instanceof PDFStream ? num(icc.dict.lookup(N('N'))) : 0;
      }
    }
    return 0;
  }

  function filterNames(d) {
    const f = d.lookup(N('Filter'));
    if (!f) return [];
    if (f instanceof PDFName) return [f.decodeText()];
    if (f instanceof PDFArray) {
      const out = [];
      for (let i = 0; i < f.size(); i++) {
        const x = f.lookup(i);
        if (!(x instanceof PDFName)) return null;
        out.push(x.decodeText());
      }
      return out;
    }
    return null;
  }

  function paramList(d, n) {
    const p = d.lookup(N('DecodeParms'));
    const out = new Array(n).fill(null);
    if (p instanceof PDFDict) out[0] = p;
    else if (p instanceof PDFArray) for (let i = 0; i < n && i < p.size(); i++) {
      const x = p.lookup(i);
      out[i] = x instanceof PDFDict ? x : null;
    }
    return out;
  }

  function predictorOf(p) {
    return p ? num(p.lookup(N('Predictor'))) || 1 : 1;
  }

  /** Flate/LZW 의 예측(Predictor)을 풀어서 순수 픽셀만 남긴다 */
  function unpredict(data, params, width, comps) {
    const predictor = predictorOf(params);
    if (predictor <= 1) return data;
    const colors = num(params.lookup(N('Colors'))) || 1;
    const bpc = num(params.lookup(N('BitsPerComponent'))) || 8;
    const columns = num(params.lookup(N('Columns'))) || 1;
    if (bpc !== 8 || colors !== comps || columns !== width) return null;
    const bpp = colors;
    const rowLen = columns * colors;

    if (predictor === 2) { // TIFF: 왼쪽 픽셀과의 차이
      const out = new Uint8Array(data);
      for (let row = 0; row * rowLen < out.length; row++) {
        const base = row * rowLen;
        for (let i = bpp; i < rowLen && base + i < out.length; i++) out[base + i] = (out[base + i] + out[base + i - bpp]) & 255;
      }
      return out;
    }

    // PNG: 줄마다 앞에 필터 종류 1바이트
    const rows = Math.floor(data.length / (rowLen + 1));
    const out = new Uint8Array(rows * rowLen);
    let prev = new Uint8Array(rowLen);
    for (let r = 0; r < rows; r++) {
      const type = data[r * (rowLen + 1)];
      const src = r * (rowLen + 1) + 1;
      const dst = r * rowLen;
      for (let i = 0; i < rowLen; i++) {
        const x = data[src + i];
        const a = i >= bpp ? out[dst + i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let v;
        switch (type) {
          case 0: v = x; break;
          case 1: v = x + a; break;
          case 2: v = x + b; break;
          case 3: v = x + ((a + b) >> 1); break;
          case 4: {
            const p = a + b - c;
            const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
            break;
          }
          default: return null;
        }
        out[dst + i] = v & 255;
      }
      prev = out.subarray(dst, dst + rowLen);
    }
    return out;
  }

  // ── 5. 압축 안 된(또는 덜 된) 데이터를 Flate 로 다시 싸기 ──────────────────
  // 압축이 없거나, 글자로 풀어 쓴 인코딩(ASCIIHex·ASCII85)·옛 방식(LZW·RunLength)만 걸린 것
  function repack(ctx) {
    let n = 0;
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream) || obj.contents.length < 256) continue;
      const d = obj.dict;
      if (d.lookup(N('Type')) === N('Metadata')) continue; // XMP 는 다른 프로그램이 읽을 수 있게 그대로 둔다
      const filters = filterNames(d);
      if (!filters || !filters.every((f) => PLAIN_FILTERS.has(f))) continue;
      if (filters.length === 1 && filters[0] === 'FlateDecode') continue;
      if (filters.length && d.has(N('DecodeParms'))) continue;
      let raw;
      try {
        raw = filters.length ? decodePDFRawStream(obj).decode() : obj.contents;
      } catch (e) {
        continue;
      }
      const packed = ctx.flateStream(raw).contents;
      if (packed.length >= obj.contents.length) continue;
      const nd = d.clone(ctx);
      for (const k of ['Filter', 'DecodeParms', 'Length', 'DL']) nd.delete(N(k));
      nd.set(N('Filter'), N('FlateDecode'));
      ctx.assign(ref, PDFRawStream.of(nd, packed));
      n++;
    }
    return n;
  }

  return { squeeze, unpredict, EncryptedPDFError: L.EncryptedPDFError };
});
