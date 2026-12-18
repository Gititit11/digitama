/* PDF 용량 줄이기 — 작업 워커
 * 화면이 멈추지 않게 압축은 여기서 한다. 그림은 OffscreenCanvas 로 줄이고 JPEG 로 다시 굽는다.
 *
 * 받는 것: { id, bytes(ArrayBuffer), opts:{maxDim, quality, gray} }
 * 보내는 것: { id, type:'progress', stage, done, total }
 *            { id, type:'done', bytes(ArrayBuffer), report }
 *            { id, type:'error', code:'locked'|'broken', message }
 */
importScripts('vendor/pdf-lib.min.js', 'engine.js');

self.onmessage = async (e) => {
  const { id, bytes, opts } = e.data;
  const progress = (stage, done, total) => self.postMessage({ id, type: 'progress', stage, done, total });
  try {
    const { bytes: out, report } = await self.PdfSqueeze.squeeze(new Uint8Array(bytes), opts, { recode, progress });
    const buf = out.buffer.byteLength === out.length ? out.buffer : out.slice().buffer;
    self.postMessage({ id, type: 'done', bytes: buf, report }, [buf]);
  } catch (err) {
    const locked = err instanceof self.PdfSqueeze.EncryptedPDFError || /encrypt/i.test(String(err && err.message));
    self.postMessage({ id, type: 'error', code: locked ? 'locked' : 'broken', message: String((err && err.message) || err) });
  }
};

/** 그림 하나를 outWidth×outHeight 로 줄여 JPEG 로 굽는다. 못 하면 null */
async function recode({ kind, data, width, height, comps, outWidth, outHeight, quality, gray }) {
  let src;
  if (kind === 'jpeg') {
    // PDF 의 색 공간을 따르므로 JPEG 안의 색 프로필은 쓰지 않는다 (PDF 보기 프로그램들도 그렇게 한다)
    src = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }), { colorSpaceConversion: 'none' });
    if (src.width !== width || src.height !== height) {
      // PDF 에 적힌 크기와 JPEG 실제 크기가 다르면 위험하니 건드리지 않는다
      src.close();
      return null;
    }
  } else {
    const px = new Uint8ClampedArray(width * height * 4);
    if (comps === 3) {
      for (let i = 0, j = 0; j < px.length; i += 3, j += 4) {
        px[j] = data[i]; px[j + 1] = data[i + 1]; px[j + 2] = data[i + 2]; px[j + 3] = 255;
      }
    } else {
      for (let i = 0, j = 0; j < px.length; i++, j += 4) {
        px[j] = px[j + 1] = px[j + 2] = data[i]; px[j + 3] = 255;
      }
    }
    const c = new OffscreenCanvas(width, height);
    c.getContext('2d').putImageData(new ImageData(px, width, height), 0, 0);
    src = c;
  }

  // 한 번에 크게 줄이면 거칠어서 반씩 여러 번 줄인다
  let cur = src, cw = width, ch = height;
  while (cw / 2 >= outWidth && ch / 2 >= outHeight) {
    const nw = Math.round(cw / 2), nh = Math.round(ch / 2);
    cur = draw(cur, nw, nh);
    cw = nw; ch = nh;
  }
  const out = draw(cur, outWidth, outHeight);
  if (src.close) src.close();

  if (gray) {
    const g = out.getContext('2d');
    const img = g.getImageData(0, 0, outWidth, outHeight);
    const p = img.data;
    for (let i = 0; i < p.length; i += 4) {
      const y = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8;
      p[i] = p[i + 1] = p[i + 2] = y;
    }
    g.putImageData(img, 0, 0);
  }
  const blob = await out.convertToBlob({ type: 'image/jpeg', quality });
  return new Uint8Array(await blob.arrayBuffer());
}

function draw(from, w, h) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(from, 0, 0, w, h);
  return c;
}
