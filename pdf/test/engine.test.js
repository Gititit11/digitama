// 압축 엔진 시험: node --test pdf/test/*.test.js
// 그림 굽기는 브라우저 일이라 여기서는 가짜 recode 로 엔진의 정리 단계만 본다.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../vendor/pdf-lib.min.js');
const { squeeze, unpredict } = require('../engine.js');
const { PDFDocument, PDFName, PDFRawStream } = L;

function noise(n, seed) {
  const a = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; a[i] = x >>> 24; }
  return a;
}

const FAKE_JPEG = new Uint8Array(2000).fill(7);

async function sampleDoc() {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pixels = noise(200 * 200 * 3, 1);
  // 똑같은 그림을 따로따로 두 번 넣는다 (합쳐져야 함)
  const img = () => ctx.register(ctx.flateStream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: 200, Height: 200, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  const content = 'q 200 0 0 200 50 50 cm /Im0 Do Q\n' + 'BT /F1 12 Tf 50 30 Td (hello) Tj ET\n'.repeat(40);
  for (const ref of [img(), img()]) {
    const page = doc.addPage([300, 300]);
    page.node.setXObject(PDFName.of('Im0'), ref);
    // 압축 안 된 내용 (Flate 로 싸여야 함)
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
    page.node.set(PDFName.of('PieceInfo'), ctx.obj({ Illustrator: { Private: 'x' } }));
  }
  // 아무도 안 가리키는 조각 (지워져야 함)
  ctx.register(ctx.stream(noise(5000, 9)));
  // 글자로 풀어 쓴 데이터 (Flate 로 바뀌어야 함)
  const hex = Buffer.from(content).toString('hex').toUpperCase() + '>';
  const extra = ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'ASCIIHexDecode' }), new TextEncoder().encode(hex)));
  doc.getPage(0).node.set(PDFName.of('Contents'), ctx.obj([doc.getPage(0).node.get(PDFName.of('Contents')), extra]));
  return doc.save({ useObjectStreams: false });
}

test('합치고, 지우고, 다시 싸고, 그림을 바꾼다', async () => {
  const input = await sampleDoc();
  const calls = [];
  const { bytes, report } = await squeeze(input, { maxDim: 100, quality: 0.6 }, {
    recode: async (job) => { calls.push(job); return FAKE_JPEG; },
  });
  assert.equal(report.merged, 2, '같은 그림 두 개, 같은 내용 두 개가 하나씩으로');
  assert.ok(report.dropped >= 1, '안 쓰는 조각 지움');
  assert.ok(report.junk >= 2, 'PieceInfo 지움');
  assert.ok(report.packed >= 2, '압축 안 된 내용 다시 쌈');
  assert.equal(report.images, 1);
  assert.equal(report.imagesShrunk, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'raw');
  assert.equal(calls[0].outWidth, 100);
  assert.equal(calls[0].data.length, 200 * 200 * 3);
  assert.ok(bytes.length < input.length / 2, `${input.length} → ${bytes.length}`);

  const out = await PDFDocument.load(bytes);
  assert.equal(out.getPageCount(), 2);
  const images = out.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
  assert.equal(images.length, 1);
  const d = images[0][1].dict;
  assert.equal(d.lookup(PDFName.of('Filter')), PDFName.of('DCTDecode'));
  assert.equal(d.lookup(PDFName.of('Width')).asNumber(), 100);
  for (const p of out.getPages()) assert.equal(p.node.has(PDFName.of('PieceInfo')), false);
});

test('그림이 별로 안 줄면 원래 것을 둔다', async () => {
  const input = await sampleDoc();
  const { bytes, report } = await squeeze(input, { maxDim: 4000, quality: 0.9 }, {
    recode: async () => noise(130000, 3), // 원래(약 120KB)보다 큼
  });
  assert.equal(report.imagesShrunk, 0);
  const out = await PDFDocument.load(bytes);
  const img = out.context.enumerateIndirectObjects().find(([, o]) => o instanceof PDFRawStream && o.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
  assert.equal(img[1].dict.lookup(PDFName.of('Filter')), PDFName.of('FlateDecode'));
});

test('PNG·TIFF 예측을 푼다', () => {
  const width = 5, comps = 3, rows = 6, rowLen = width * comps;
  const pixels = noise(rowLen * rows, 5);
  const enc = [];
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = r % 5;
    const cur = pixels.subarray(r * rowLen, (r + 1) * rowLen);
    enc.push(type);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= comps ? cur[i - comps] : 0, b = prev[i], c = i >= comps ? prev[i - comps] : 0;
      let pred = 0;
      if (type === 1) pred = a;
      if (type === 2) pred = b;
      if (type === 3) pred = (a + b) >> 1;
      if (type === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      enc.push((cur[i] - pred) & 255);
    }
    prev = cur;
  }
  const ctx = L.PDFContext.create();
  const params = ctx.obj({ Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width });
  assert.deepEqual(Array.from(unpredict(Uint8Array.from(enc), params, width, comps)), Array.from(pixels));

  const tiff = new Uint8Array(pixels);
  for (let r = 0; r < rows; r++) for (let i = rowLen - 1; i >= comps; i--) tiff[r * rowLen + i] = (pixels[r * rowLen + i] - pixels[r * rowLen + i - comps]) & 255;
  const p2 = ctx.obj({ Predictor: 2, Colors: 3, BitsPerComponent: 8, Columns: width });
  assert.deepEqual(Array.from(unpredict(tiff, p2, width, comps)), Array.from(pixels));
});
