// PDF 용량 줄이기 — 화면
// PDF 하나를 열어 두고 압축 정도를 바꿔 가며 크기를 견준다.
// 보통은 worker.js(엔진)가 그림만 줄이고, '이미지로 변환'이나 잠긴 PDF 는 PDF.js 로 페이지를 그려서 새로 만든다.
// 안드로이드 앱(pdf/android) 안에서는 window.PdfApp 으로 저장·공유·받은 파일·업데이트를 앱에 맡긴다.
{
  const $ = (id) => document.getElementById(id);
  const app = window.PdfApp || null;

  // 압축 정도. maxDim: 그림 긴 변 최대 픽셀, quality: JPEG 화질, dpi: '그림으로' 모드 해상도
  const LEVELS = {
    low: { maxDim: 2400, quality: 0.85, dpi: 200 },
    medium: { maxDim: 1800, quality: 0.72, dpi: 150 },
    high: { maxDim: 1280, quality: 0.6, dpi: 120 },
    max: { maxDim: 900, quality: 0.45, dpi: 90 },
  };
  const STORE = 'pdf-squeeze-settings';
  const DOC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="#0a2540" stroke-width="2"><path d="M6 2h9l5 5v15H6z"/><path d="M15 2v5h5"/></svg>';

  // 지금 열린 PDF 하나. 압축 정도·흑백·이미지로 변환 조합마다 결과를 따로 기억해서, 다시 누르면 바로 보인다
  let doc = null;
  let busy = false;
  const prefs = { level: 'medium', gray: false, raster: false };

  // ── 설정 ──────────────────────────────────────────────────────────────
  const keyOf = (level, gray, raster) => `${level}|${gray}|${raster}`;
  const rasterOn = () => prefs.raster || !!(doc && doc.forced);
  const curKey = () => keyOf(prefs.level, prefs.gray, rasterOn());
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (s && LEVELS[s.level]) prefs.level = s.level;
      if (s) { prefs.gray = !!s.gray; prefs.raster = !!s.raster; }
    } catch (e) { /* 저장소가 없어도 기본값으로 */ }
    $('lv-' + prefs.level).checked = true;
    $('gray').checked = prefs.gray;
    $('raster').checked = prefs.raster;
  }
  function changeSettings() {
    prefs.level = document.querySelector('input[name=level]:checked')?.value || 'medium';
    prefs.gray = $('gray').checked;
    if (!$('raster').disabled) prefs.raster = $('raster').checked;
    try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch (e) { /* 무시 */ }
    pump();
  }

  // ── 파일 받기 ─────────────────────────────────────────────────────────
  // 한 번에 하나만 연다. 새 파일을 넣으면 앞의 것은 닫는다
  function addFiles(list) {
    const files = Array.from(list || []);
    if (!files.length) return;
    const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return toast('PDF만 넣을 수 있어');
    if (files.length > 1) toast('하나씩만 열 수 있어');
    load(pdfs[0]);
  }
  async function load(file) {
    if ($('cmp').open) $('cmp').close();
    const d = { name: file.name, size: file.size, orig: null, results: new Map(), work: null, block: null, fatal: null, forced: null, password: null, thumb: null, pages: 0 };
    doc = d;
    render();
    try {
      d.orig = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      d.fatal = '파일을 못 읽었어';
    }
    if (doc !== d) return;
    if (d.orig) thumb(d);
    pump();
  }

  // 지금 고른 설정의 결과가 없으면 만든다. 만드는 중에 설정을 또 바꾸면, 끝난 뒤 마지막 설정으로 만든다
  async function pump() {
    render();
    const d = doc;
    if (busy || !d || !d.orig || d.block || d.fatal || d.results.has(curKey())) return;
    busy = true;
    try {
      await compute(d, { ...prefs, raster: rasterOn() });
    } finally {
      busy = false;
    }
    pump();
  }

  async function compute(d, s) {
    const lv = LEVELS[s.level];
    const key = keyOf(s.level, s.gray, s.raster);
    d.work = { key, stage: 'open', done: 0, total: 0 };
    const progress = (stage, done = 0, total = 0) => {
      Object.assign(d.work, { stage, done, total });
      if (d === doc) render();
    };
    render();
    try {
      const out = s.raster
        ? await rasterize(d.orig, { dpi: lv.dpi, quality: lv.quality, gray: s.gray, password: d.password }, progress)
        : (await smart(d.orig, { maxDim: lv.maxDim, quality: lv.quality, gray: s.gray }, progress)).bytes;
      d.results.set(key, out.length < d.orig.length * 0.99 ? { status: 'done', out } : { status: 'same' });
    } catch (err) {
      let e = err;
      // pdf-lib 이 못 연 파일은 PDF.js 로 한 번 열어 보고 무엇이 문제인지 가린다
      if (e && (e.code === 'locked' || e.code === 'broken')) {
        try { (await openPdf(d.orig)).destroy(); } catch (e2) { e = e2; }
      }
      if (e && e.name === 'PasswordException') {
        d.block = d.password ? 'badpw' : 'password';
      } else if (e && (e.code === 'locked' || e.code === 'broken') && !s.raster) {
        d.forced = e.code; // 그대로는 못 줄이니 이 파일은 이미지로 바꿔서 줄인다
      } else if (e && /Exception$/.test(e.name || '')) {
        d.fatal = '열 수 없는 파일';
      } else {
        console.error(e);
        d.results.set(key, { status: 'fail', note: String((e && e.message) || e) });
      }
    } finally {
      d.work = null;
    }
  }

  // ── 보통 모드: 워커에서 그림만 줄이기 ──────────────────────────────────
  // 워커를 못 띄우는 곳(일부 앱 속 브라우저)에서는 같은 엔진을 화면에서 돌린다 (조금 버벅일 수 있다)
  let worker = null;
  let noWorker = false;
  const waiting = new Map();
  function getWorker() {
    if (worker) return worker;
    const w = new Worker(new URL('worker.js', import.meta.url));
    w.ready = false;
    const fail = (code, msg) => {
      for (const x of waiting.values()) x.reject(Object.assign(new Error(msg), { code }));
      waiting.clear();
      w.terminate();
      if (worker === w) worker = null;
    };
    // 10초 안에 준비됐다는 말이 없으면 못 쓰는 것으로 본다
    const timer = setTimeout(() => { if (!w.ready) fail('noworker', 'worker did not start'); }, 10000);
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') { w.ready = true; clearTimeout(timer); return; }
      const x = waiting.get(m.id);
      if (!x) return;
      if (m.type === 'progress') return x.progress(m);
      waiting.delete(m.id);
      if (m.type === 'done') x.resolve({ bytes: new Uint8Array(m.bytes), report: m.report });
      else x.reject(Object.assign(new Error(m.message), { code: m.code }));
    };
    // 뜨지도 못했으면 화면에서 돌리고, 일하다 죽었으면(메모리 부족) 실패로 돌린 뒤 다음에 새로 만든다
    w.onerror = (e) => {
      e.preventDefault?.();
      clearTimeout(timer);
      if (w.ready) fail('crash', '파일이 너무 커');
      else fail('noworker', 'worker did not start');
    };
    worker = w;
    return w;
  }
  let reqSeq = 0;
  async function smart(orig, opts, progress) {
    if (!noWorker) {
      try {
        return await new Promise((resolve, reject) => {
          const id = 'r' + ++reqSeq;
          waiting.set(id, { resolve, reject, progress: (m) => progress(m.stage, m.done, m.total) });
          const copy = orig.slice().buffer;
          getWorker().postMessage({ id, bytes: copy, opts }, [copy]);
        });
      } catch (e) {
        if (e.code !== 'noworker') throw e;
        noWorker = true;
      }
    }
    await loadScripts(['engine.js', 'recode.js']);
    try {
      return await self.PdfSqueeze.squeeze(orig.slice(), opts, { recode: self.PdfRecode, progress });
    } catch (err) {
      const locked = err instanceof self.PdfSqueeze.EncryptedPDFError || /encrypt/i.test(String(err && err.message));
      throw Object.assign(new Error(String((err && err.message) || err)), { code: locked ? 'locked' : 'broken' });
    }
  }
  let scriptsP = null;
  function loadScripts(names) {
    scriptsP ||= names.reduce((p, name) => p.then(() => new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = new URL(name, import.meta.url).href;
      el.onload = resolve;
      el.onerror = () => reject(new Error(name + ' 를 불러오지 못했어'));
      document.head.appendChild(el);
    })), Promise.resolve());
    return scriptsP;
  }

  // ── PDF.js (그림으로 모드, 미리보기, 비교) ─────────────────────────────
  let pdfjsP = null;
  let cmapPack = null;
  // 한글·일본어·중국어 글꼴 표(CMap)를 파일 하나로 묶어 두고 필요할 때만 읽는다
  class PackedCMaps {
    async fetch({ name }) {
      cmapPack ||= fetch(new URL('vendor/cmaps.json', import.meta.url)).then((r) => r.json());
      const b64 = (await cmapPack)[name];
      if (!b64) throw new Error('CMap 없음: ' + name);
      const bin = atob(b64);
      const data = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
      return { cMapData: data, isCompressed: true };
    }
  }
  function pdfjs() {
    pdfjsP ||= import('./vendor/pdf.min.js').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.js', import.meta.url).href;
      return lib;
    });
    return pdfjsP;
  }
  async function openPdf(bytes, password) {
    const lib = await pdfjs();
    // PDF.js 는 넘긴 버퍼를 가져가 버리므로 늘 복사본을 준다
    return lib.getDocument({ data: bytes.slice(), password, CMapReaderFactory: PackedCMaps, useWorkerFetch: false, isEvalSupported: false }).promise;
  }

  // 페이지마다 그림으로 그려서 JPEG 페이지로 된 새 PDF 를 만든다
  async function rasterize(orig, { dpi, quality, gray, password }, progress) {
    const lib = await pdfjs();
    progress('open');
    const pdf = await openPdf(orig, password);
    try {
      const out = await PDFLib.PDFDocument.create();
      const canvas = document.createElement('canvas');
      const g = canvas.getContext('2d', { willReadFrequently: gray });
      for (let i = 1; i <= pdf.numPages; i++) {
        progress('pages', i - 1, pdf.numPages);
        const page = await pdf.getPage(i);
        const base = page.getViewport({ scale: 1 });
        // 폰 캔버스 한계(약 1,600만 픽셀) 안으로
        let scale = dpi / 72;
        const px = base.width * base.height * scale * scale;
        if (px > 16e6) scale *= Math.sqrt(16e6 / px);
        const vp = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        g.fillStyle = '#fff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: g, viewport: vp, intent: 'print', annotationMode: lib.AnnotationMode.ENABLE_STORAGE }).promise;
        if (gray) toGray(g, canvas.width, canvas.height);
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
        const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
        out.addPage([base.width, base.height]).drawImage(img, { x: 0, y: 0, width: base.width, height: base.height });
        page.cleanup();
      }
      progress('save');
      return await out.save({ useObjectStreams: true });
    } finally {
      pdf.destroy();
    }
  }
  function toGray(g, w, h) {
    const img = g.getImageData(0, 0, w, h);
    const p = img.data;
    for (let i = 0; i < p.length; i += 4) {
      const y = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8;
      p[i] = p[i + 1] = p[i + 2] = y;
    }
    g.putImageData(img, 0, 0);
  }

  async function renderPage(doc, no, cssWidth) {
    const page = await doc.getPage(no);
    const base = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    let scale = (cssWidth * dpr) / base.width;
    const px = base.width * base.height * scale * scale;
    if (px > 16e6) scale *= Math.sqrt(16e6 / px);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width);
    c.height = Math.floor(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    page.cleanup();
    return c;
  }

  // 열린 파일의 첫 페이지 미리보기
  async function thumb(d) {
    try {
      const pdf = await openPdf(d.orig, d.password);
      const c = await renderPage(pdf, 1, 84);
      d.pages = pdf.numPages;
      pdf.destroy();
      d.thumb = c.toDataURL('image/jpeg', 0.8);
      if (d === doc) render();
    } catch (e) { /* 미리보기는 없어도 된다 */ }
  }

  // ── 저장·공유 ─────────────────────────────────────────────────────────
  const outName = (name) => name.replace(/\.pdf$/i, '') + '-압축.pdf';
  const downloadsP = window.claude?.use ? window.claude.use('downloads').catch(() => null) : null;
  async function save(job) {
    const blob = new Blob([job.out], { type: 'application/pdf' });
    const filename = outName(job.name);
    if (app) {
      const r = await toApp(job, 'save');
      if (r.status === 'saved') toast(r.detail ? '다운로드 폴더에 저장했어' : '저장했어');
      else if (r.status !== 'cancel') toast('저장 실패');
      return;
    }
    if (downloadsP) {
      const dl = await downloadsP;
      if (!dl) return toast('여기서는 저장 안 돼');
      try {
        await dl.save({ filename, data: blob });
        toast('저장했어');
      } catch (e) {
        const code = e && e.code;
        if (code === 'declined') return;
        if (code === 'rate_limited') return toast('잠시 뒤 다시 눌러 줘');
        if (code === 'host_unavailable') return toast('여기서는 저장 안 돼');
        toast('저장 실패');
      }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const canShare = !!app || (!downloadsP && !!navigator.canShare && (() => {
    try { return navigator.canShare({ files: [new File([new Uint8Array(1)], 'a.pdf', { type: 'application/pdf' })] }); } catch (e) { return false; }
  })());
  async function share(job) {
    if (app) {
      const r = await toApp(job, 'share');
      if (r.status === 'fail') toast('공유 실패');
      return;
    }
    const file = new File([job.out], outName(job.name), { type: 'application/pdf' });
    try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') toast('공유 실패'); }
  }

  // 앱에 줄인 PDF 를 넘긴다. 다리(JavascriptInterface)는 글자만 받아서 base64 조각으로 나눠 보낸다
  const appDone = new Map();
  window.onPdfAppDone = (token, status, detail) => {
    const resolve = appDone.get(token);
    appDone.delete(token);
    if (resolve) resolve({ status, detail });
  };
  async function toApp(job, action) {
    try {
      const token = app.begin(outName(job.name));
      if (!token) throw new Error('begin');
      const blob = new Blob([job.out]);
      const CHUNK = 768 * 1024;
      for (let i = 0; i < blob.size; i += CHUNK) {
        if (!app.chunk(token, await base64(blob.slice(i, i + CHUNK)))) throw new Error('chunk');
      }
      const result = new Promise((resolve) => appDone.set(token, resolve));
      app.finish(token, action);
      return await result;
    } catch (e) {
      console.error(e);
      return { status: 'fail', detail: String(e.message || e) };
    }
  }
  function base64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  // 다른 앱에서 '공유'로 보낸 PDF: 앱이 받아 두면 목록을 가져와 /incoming/ 주소에서 읽는다
  window.pdfAppShared = async () => {
    let list = [];
    try { list = JSON.parse(app.takeShared()); } catch (e) { /* 없으면 그만 */ }
    const files = [];
    for (const it of list) {
      try {
        const blob = await (await fetch(it.url)).blob();
        files.push(new File([blob], it.name, { type: 'application/pdf' }));
      } catch (e) { /* 못 읽은 것은 건너뛴다 */ }
    }
    if (files.length) addFiles(files);
    else if (list.length) toast('파일을 못 읽었어');
  };
  window.pdfAppToast = (msg) => toast(msg);
  // 앱의 뒤로 가기: 비교 창이 열려 있으면 닫고 true
  window.pdfAppBack = () => {
    if (!$('cmp').open) return false;
    $('cmp').close();
    return true;
  };

  // ── 앱 업데이트 (APK 에서만) ──────────────────────────────────────────
  // 켤 때와 다시 볼 때 새 버전이 있는지 묻고, 있으면 아래에 버튼을 띄운다. 누르면 앱이 APK 를 받아 설치 화면을 연다
  const appVersion = app ? (() => { try { return app.version(); } catch (e) { return ''; } })() : '';
  const verNum = (v) => { const m = /(\d+)\s*$/.exec(v || ''); return m ? +m[1] : 0; };
  let updLast = 0;
  function checkUpdate() {
    if (!app || !appVersion || Date.now() - updLast < 30 * 60000) return;
    updLast = Date.now();
    try { app.check(); } catch (e) { /* 그만 */ }
  }
  window.onAppUpdate = (json) => {
    let info = null;
    try { info = JSON.parse(json); } catch (e) { /* 그만 */ }
    if (!info || verNum(info.version) <= verNum(appVersion)) return;
    const b = $('appUpdate');
    b.textContent = `업데이트 v${info.version}`;
    b.disabled = false;
    b.hidden = false;
  };
  window.onAppUpdateProgress = (p) => {
    const b = $('appUpdate');
    b.disabled = false;
    if (p === 'perm') b.textContent = '설치 허용 후 다시 누르기';
    else if (p === 'fail') b.textContent = '다시 시도';
    else if (p === 'done') b.textContent = '설치를 눌러 줘';
    else { b.disabled = true; b.textContent = `받는 중 ${p}%`; }
  };

  // ── 그리기 ────────────────────────────────────────────────────────────
  function size(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }
  // 줄어든 비율. 14KB/3.3MB 같은 것을 100% 로 보이지 않게 내림한다
  const pct = (ratio) => Math.floor((1 - ratio) * 100);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function stageText(w) {
    const n = w.total ? ` ${Math.min(w.done + 1, w.total)}/${w.total}` : '';
    switch (w.stage) {
      case 'images': return `압축 중${n}`;
      case 'pages': return `변환 중${n}`;
      case 'save': return '저장 중';
      default: return '여는 중';
    }
  }
  // 같은 내용이면 다시 그리지 않는다 (진행 중에 자주 불려서, 비밀번호 입력도 지워지지 않게)
  function put(el, html) {
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  function render() {
    const d = doc;
    $('drop').hidden = !!d;
    $('doc').hidden = $('opts').hidden = $('res').hidden = !d;
    if (!d) return;
    const orig = d.orig ? d.orig.length : d.size;

    put($('docThumb'), d.thumb ? `<img src="${d.thumb}" alt="">` : DOC_ICON);
    $('docName').textContent = d.name;
    $('docName').title = d.name;
    $('docSize').textContent = size(orig) + (d.pages ? ` · ${d.pages}쪽` : '');

    // 단계 버튼마다 그 단계로 줄인 크기
    const raster = rasterOn();
    for (const lv of Object.keys(LEVELS)) {
      const key = keyOf(lv, prefs.gray, raster);
      const r = d.results.get(key);
      $('sz-' + lv).textContent = r
        ? (r.status === 'done' ? size(r.out.length) : r.status === 'same' ? '그대로' : '실패')
        : d.work && d.work.key === key ? '…' : '';
    }
    $('raster').checked = raster;
    $('raster').disabled = !!d.forced;

    const key = curKey();
    const r = d.results.get(key);
    let html = '';
    let acts = '';
    if (d.fatal) {
      html = `<p class="note warn">실패: ${esc(d.fatal)}</p>`;
    } else if (d.block) {
      html = `<p class="note warn">${d.block === 'badpw' ? '비밀번호가 틀렸어' : '비밀번호 필요'}</p>
        <form class="pw" id="pwForm"><input type="password" name="pw" autocomplete="off" aria-label="PDF 비밀번호" placeholder="비밀번호"><button class="btn main" type="submit">열기</button></form>`;
    } else if (r && r.status === 'done') {
      const ratio = r.out.length / orig;
      html = `<div class="line"><span class="pct">−${pct(ratio)}%</span><span class="sizes">${size(orig)} → <b>${size(r.out.length)}</b></span></div>
        <div class="bar"><i style="width:${Math.max(2, ratio * 100).toFixed(1)}%"></i></div>`;
      acts = '<button class="btn main" data-act="save" type="button">저장</button><button class="btn" data-act="cmp" type="button">비교</button>' +
        (canShare ? '<button class="btn" data-act="share" type="button">공유</button>' : '');
    } else if (r && r.status === 'same') {
      html = `<div class="line"><span class="state">더 줄일 수 없음</span><span class="sizes">${size(orig)}</span></div>
        <div class="bar"><i style="width:100%"></i></div>`;
    } else if (r) {
      html = `<p class="note warn">실패: ${esc(r.note)}</p>`;
    } else {
      const w = d.work && d.work.key === key ? d.work : null;
      const p = w ? (w.total ? Math.round((w.done / w.total) * 100) : w.stage === 'save' ? 95 : 5) : 0;
      html = `<div class="line"><span class="state">${w ? stageText(w) : '대기'}</span><span class="sizes">${size(orig)}</span></div>
        <div class="bar work"><i style="width:${p}%"></i></div>`;
    }
    if (!d.fatal && !d.block && (d.forced === 'locked' || d.forced === 'broken')) {
      html += `<p class="note">${d.forced === 'locked' ? '잠긴 PDF라 이미지로 변환' : '그대로 못 열어서 이미지로 변환'}</p>`;
    }
    put($('out'), html);
    put($('acts'), acts);
  }

  // ── 비교 창 ───────────────────────────────────────────────────────────
  const cmp = { job: null, docs: {}, side: 'out', page: 1, pages: 1, big: false, token: 0 };
  async function openCompare(job) {
    cmp.job = job;
    cmp.side = 'out';
    cmp.page = 1;
    $('cmpName').textContent = job.name;
    $('vOrig').textContent = `원본 ${size(job.orig.length)}`;
    $('vOut').textContent = `압축 ${size(job.out.length)}`;
    $('view').innerHTML = '<div id="vmsg">불러오는 중…</div>';
    $('cmp').showModal();
    try {
      const [o, n] = await Promise.all([openPdf(job.orig, job.password), openPdf(job.out)]);
      if (cmp.job !== job) { o.destroy(); n.destroy(); return; }
      cmp.docs = { orig: o, out: n };
      cmp.pages = n.numPages;
      showPage();
    } catch (e) {
      $('view').innerHTML = '<div id="vmsg">미리보기 실패</div>';
    }
  }
  async function showPage() {
    const doc = cmp.docs[cmp.side];
    if (!doc) return;
    const t = ++cmp.token;
    $('vOrig').setAttribute('aria-pressed', String(cmp.side === 'orig'));
    $('vOut').setAttribute('aria-pressed', String(cmp.side === 'out'));
    $('zFit').setAttribute('aria-pressed', String(!cmp.big));
    $('zBig').setAttribute('aria-pressed', String(cmp.big));
    $('pNo').textContent = `${cmp.page} / ${cmp.pages}`;
    $('pPrev').disabled = cmp.page <= 1;
    $('pNext').disabled = cmp.page >= cmp.pages;
    const view = $('view');
    view.classList.toggle('fit', !cmp.big);
    const width = Math.max(200, view.clientWidth - 24) * (cmp.big ? 2.5 : 1);
    try {
      const c = await renderPage(doc, Math.min(cmp.page, doc.numPages), width);
      if (t !== cmp.token) return;
      c.style.width = width + 'px';
      const keep = { left: view.scrollLeft, top: view.scrollTop };
      view.replaceChildren(c);
      view.scrollLeft = keep.left;
      view.scrollTop = keep.top;
    } catch (e) {
      if (t === cmp.token) view.innerHTML = '<div id="vmsg">미리보기 실패</div>';
    }
  }
  function closeCompare() {
    cmp.job = null;
    for (const d of Object.values(cmp.docs)) d.destroy();
    cmp.docs = {};
  }

  // ── 알림 ──────────────────────────────────────────────────────────────
  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // ── 이벤트 ────────────────────────────────────────────────────────────
  loadSettings();
  $('file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  const drop = $('drop');
  let dragDepth = 0;
  addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; drop.classList.add('over'); });
  addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drop.classList.remove('over'); } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    drop.classList.remove('over');
    addFiles(e.dataTransfer?.files);
  });
  document.querySelectorAll('input[name=level]').forEach((r) => r.addEventListener('change', changeSettings));
  $('gray').addEventListener('change', changeSettings);
  $('raster').addEventListener('change', changeSettings);
  $('pick2').addEventListener('click', () => $('file').click());

  $('acts').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    const r = doc && doc.results.get(curKey());
    if (!b || !r || !r.out) return;
    const item = { name: doc.name, orig: doc.orig, out: r.out, password: doc.password };
    if (b.dataset.act === 'save') save(item);
    else if (b.dataset.act === 'share') share(item);
    else if (b.dataset.act === 'cmp') openCompare(item);
  });
  $('out').addEventListener('submit', (e) => {
    if (e.target.id !== 'pwForm') return;
    e.preventDefault();
    const pw = e.target.elements.pw.value;
    if (!pw || !doc) return;
    doc.password = pw;
    doc.block = null;
    doc.forced ||= 'password';
    thumb(doc);
    pump();
  });

  $('cmp').addEventListener('close', closeCompare);
  $('cmpClose').addEventListener('click', () => $('cmp').close());
  $('vOrig').addEventListener('click', () => { cmp.side = 'orig'; showPage(); });
  $('vOut').addEventListener('click', () => { cmp.side = 'out'; showPage(); });
  $('zFit').addEventListener('click', () => { cmp.big = false; showPage(); });
  $('zBig').addEventListener('click', () => { cmp.big = true; showPage(); });
  $('pPrev').addEventListener('click', () => { if (cmp.page > 1) { cmp.page--; showPage(); } });
  $('pNext').addEventListener('click', () => { if (cmp.page < cmp.pages) { cmp.page++; showPage(); } });
  $('cmp').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') $('pPrev').click();
    if (e.key === 'ArrowRight') $('pNext').click();
  });

  if (app) {
    document.documentElement.classList.add('in-app');
    if (appVersion) $('appVer').textContent = `v${appVersion}`;
    $('appUpdate').addEventListener('click', () => {
      const b = $('appUpdate');
      b.disabled = true;
      b.textContent = '받는 중…';
      try { app.install(); } catch (e) { window.onAppUpdateProgress('fail'); }
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
    setTimeout(checkUpdate, 1500);
    window.pdfAppShared(); // 앱이 켜지면서 받은 파일이 있으면 가져온다
  }

  render();
}
