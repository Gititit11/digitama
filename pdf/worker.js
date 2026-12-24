/* PDF 용량 줄이기 — 작업 워커
 * 화면이 멈추지 않게 압축은 여기서 한다. 그림 다시 굽기는 recode.js.
 *
 * 받는 것: { id, bytes(ArrayBuffer), opts:{maxDim, quality, gray} }
 * 보내는 것: { type:'ready' } (불러오기를 마쳤을 때 한 번)
 *            { id, type:'progress', stage, done, total }
 *            { id, type:'done', bytes(ArrayBuffer), report }
 *            { id, type:'error', code:'locked'|'broken', message }
 */
importScripts('vendor/pdf-lib.min.js', 'engine.js', 'recode.js');

self.onmessage = async (e) => {
  const { id, bytes, opts } = e.data;
  const progress = (stage, done, total) => self.postMessage({ id, type: 'progress', stage, done, total });
  try {
    const { bytes: out, report } = await self.PdfSqueeze.squeeze(new Uint8Array(bytes), opts, { recode: self.PdfRecode, progress });
    const buf = out.buffer.byteLength === out.length ? out.buffer : out.slice().buffer;
    self.postMessage({ id, type: 'done', bytes: buf, report }, [buf]);
  } catch (err) {
    const locked = err instanceof self.PdfSqueeze.EncryptedPDFError || /encrypt/i.test(String(err && err.message));
    self.postMessage({ id, type: 'error', code: locked ? 'locked' : 'broken', message: String((err && err.message) || err) });
  }
};

self.postMessage({ type: 'ready' });
