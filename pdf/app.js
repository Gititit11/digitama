// PDF 용량 줄이기 — 화면
// 보통은 worker.js(엔진)가 그림만 줄이고, '그림으로' 모드나 잠긴 PDF 는 PDF.js 로 페이지를 그려서 새로 만든다.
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

  const jobs = [];
  let seq = 0;
  let busy = false;

  // ── 설정 ──────────────────────────────────────────────────────────────
  function settings() {
    const level = document.querySelector('input[name=level]:checked')?.value || 'medium';
    return { level, gray: $('gray').checked, raster: $('raster').checked };
  }
  const keyOf = (s) => `${s.level}|${s.gray}|${s.raster}`;
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!s) return;
      const r = $('lv-' + s.level);
      if (r) r.checked = true;
      $('gray').checked = !!s.gray;
      $('raster').checked = !!s.raster;
    } catch (e) { /* 저장소가 없어도 기본값으로 */ }
  }
  function saveSettings() {
    try { localStorage.setItem(STORE, JSON.stringify(settings())); } catch (e) { /* 무시 */ }
    renderAll();
  }

  // ── 파일 받기 ─────────────────────────────────────────────────────────
  async function addFiles(list) {
    const files = Array.from(list || []);
    const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (files.length && !pdfs.length) return toast('PDF 파일만 넣을 수 있어');
    if (pdfs.length < files.length) toast('PDF가 아닌 파일은 뺐어');
    for (const f of pdfs) {
      const job = { id: ++seq, name: f.name, file: f, orig: null, status: 'wait', out: null, stage: '', done: 0, total: 0 };
      jobs.push(job);
      drawCard(job);
      queue(job, false);
    }
    $('list').lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  const pending = [];
  // raster: 이 파일만 '그림으로' 줄이기 (잠긴 PDF 등). 한 번 정하면 그 파일은 계속 그렇게 한다
  function queue(job, raster, password) {
    job.status = 'wait';
    if (raster) job.forced = true;
    if (password) job.password = password;
    if (!pending.includes(job)) pending.push(job);
    drawCard(job);
    pump();
  }
  async function pump() {
    if (busy) return;
    const job = pending.shift();
    if (!job) return;
    busy = true;
    try { await run(job); } finally { busy = false; pump(); }
  }

  async function run(job) {
    if (!jobs.includes(job)) return;
    const s = settings();
    const raster = s.raster || !!job.forced;
    const lv = LEVELS[s.level];
    job.status = 'work';
    job.stage = 'read';
    job.note = '';
    job.done = job.total = 0;
    drawCard(job);
    try {
      if (!job.orig) job.orig = new Uint8Array(await job.file.arrayBuffer());
      let out, report = null;
      if (raster) {
        out = await rasterize(job, { dpi: lv.dpi, quality: lv.quality, gray: s.gray, password: job.password });
      } else {
        ({ bytes: out, report } = await smart(job, { maxDim: lv.maxDim, quality: lv.quality, gray: s.gray }));
      }
      job.key = keyOf({ ...s, raster });
      job.mode = raster ? 'raster' : 'smart';
      job.report = report;
      job.dpi = lv.dpi;
      if (out.length < job.orig.length * 0.99) {
        job.out = out;
        job.status = 'done';
      } else {
        job.out = null;
        job.status = 'same';
      }
      drawCard(job);
      thumb(job);
    } catch (e) {
      job.key = keyOf({ ...s, raster });
      // pdf-lib 이 못 연 파일은 PDF.js 로 한 번 열어 보고 무엇이 문제인지 가린다
      if (e && (e.code === 'locked' || e.code === 'broken')) {
        try {
          (await openPdf(job.orig)).destroy();
        } catch (e2) {
          e = e2;
        }
      }
      if (e && e.name === 'PasswordException') {
        job.status = 'password';
        job.badPw = !!job.password;
      } else if (e && e.code === 'locked') {
        job.status = 'locked';
      } else if (e && e.code === 'broken' && !raster) {
        job.status = 'broken';
      } else {
        job.status = 'fail';
        job.note = e && /Exception$/.test(e.name || '') ? '망가졌거나 PDF가 아닌 파일 같아.' : String((e && e.message) || e);
        console.error(e);
      }
      drawCard(job);
    }
    renderAll();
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
      if (w.ready) fail('crash', '파일이 너무 커서 이 기기에서 처리하지 못했어');
      else fail('noworker', 'worker did not start');
    };
    worker = w;
    return w;
  }
  async function smart(job, opts) {
    const progress = (stage, done, total) => { job.stage = stage; job.done = done; job.total = total; drawCard(job); };
    if (!noWorker) {
      try {
        return await new Promise((resolve, reject) => {
          const id = job.id + ':' + Date.now();
          waiting.set(id, { resolve, reject, progress: (m) => progress(m.stage, m.done, m.total) });
          const copy = job.orig.slice().buffer;
          getWorker().postMessage({ id, bytes: copy, opts }, [copy]);
        });
      } catch (e) {
        if (e.code !== 'noworker') throw e;
        noWorker = true;
      }
    }
    await loadScripts(['engine.js', 'recode.js']);
    try {
      return await self.PdfSqueeze.squeeze(job.orig.slice(), opts, { recode: self.PdfRecode, progress });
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
  async function rasterize(job, { dpi, quality, gray, password }) {
    const lib = await pdfjs();
    job.stage = 'open';
    drawCard(job);
    const doc = await openPdf(job.orig, password);
    job.pages = doc.numPages;
    try {
      const out = await PDFLib.PDFDocument.create();
      const canvas = document.createElement('canvas');
      const g = canvas.getContext('2d', { willReadFrequently: gray });
      for (let i = 1; i <= doc.numPages; i++) {
        job.stage = 'pages'; job.done = i - 1; job.total = doc.numPages; drawCard(job);
        const page = await doc.getPage(i);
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
      job.stage = 'save'; drawCard(job);
      return await out.save({ useObjectStreams: true });
    } finally {
      doc.destroy();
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

  async function thumb(job) {
    const bytes = job.out || job.orig;
    try {
      const doc = await openPdf(bytes, job.out ? undefined : job.password);
      const c = await renderPage(doc, 1, 84);
      job.pages = doc.numPages;
      doc.destroy();
      job.thumb = c.toDataURL('image/jpeg', 0.8);
      drawCard(job);
    } catch (e) { /* 미리보기는 없어도 된다 */ }
  }

  // ── 저장·공유 ─────────────────────────────────────────────────────────
  const outName = (name) => name.replace(/\.pdf$/i, '') + '-압축.pdf';
  const downloadsP = window.claude?.use ? window.claude.use('downloads').catch(() => null) : null;
  async function save(job) {
    const blob = new Blob([job.out], { type: 'application/pdf' });
    const filename = outName(job.name);
    if (app) {
      toast('저장하는 중…');
      const r = await toApp(job, 'save');
      if (r.status === 'saved') toast(r.detail ? `다운로드 폴더에 저장했어: ${r.detail}` : '저장했어');
      else if (r.status !== 'cancel') toast('저장하지 못했어');
      return;
    }
    if (downloadsP) {
      const dl = await downloadsP;
      if (!dl) return toast('여기서는 저장할 수 없어. 브라우저에서 열어 줘');
      try {
        await dl.save({ filename, data: blob });
        toast('저장했어');
      } catch (e) {
        const code = e && e.code;
        if (code === 'declined') return;
        if (code === 'rate_limited') return toast('저장 창이 이미 떠 있어. 잠깐 뒤에 다시 눌러 줘');
        if (code === 'host_unavailable') return toast('이 앱에서는 저장이 안 돼. 브라우저나 컴퓨터에서 열어 줘');
        toast('저장하지 못했어');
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
      if (r.status === 'fail') toast('공유하지 못했어');
      return;
    }
    const file = new File([job.out], outName(job.name), { type: 'application/pdf' });
    try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') toast('공유하지 못했어'); }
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
    else if (list.length) toast('받은 파일을 읽지 못했어');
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
    b.textContent = `새 버전 v${info.version} · 업데이트`;
    b.disabled = false;
    b.hidden = false;
  };
  window.onAppUpdateProgress = (p) => {
    const b = $('appUpdate');
    b.disabled = false;
    if (p === 'perm') b.textContent = '설치 허용을 켠 뒤 다시 눌러 줘';
    else if (p === 'fail') b.textContent = '받지 못했어 · 다시 시도';
    else if (p === 'done') b.textContent = '설치 화면에서 설치를 눌러 줘';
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

  function stageText(job) {
    const n = job.total ? ` ${Math.min(job.done + 1, job.total)}/${job.total}` : '';
    switch (job.stage) {
      case 'images': return job.total ? `사진·그림 줄이는 중${n}` : '정리하는 중';
      case 'pages': return `페이지 그리는 중${n}`;
      case 'save': return '새 PDF 만드는 중';
      default: return '여는 중';
    }
  }
  function reportText(job) {
    if (job.mode === 'raster') return `페이지 ${job.pages}장을 그림으로 바꿨어 (${job.dpi}dpi)`;
    const r = job.report;
    if (!r) return '';
    const parts = [];
    if (r.images) parts.push(`사진·그림 ${r.images}개 중 ${r.imagesShrunk}개 줄임`);
    if (r.merged) parts.push(`겹친 데이터 ${r.merged}개 합침`);
    if (r.dropped) parts.push(`안 쓰는 조각 ${r.dropped}개 지움`);
    if (!parts.length) parts.push('구조만 정리함');
    return parts.join(' · ');
  }

  function drawCard(job) {
    let li = document.getElementById('job-' + job.id);
    if (!li) {
      li = document.createElement('li');
      li.className = 'card';
      li.id = 'job-' + job.id;
      $('list').appendChild(li);
    }
    const stale = isStale(job);
    const orig = job.orig ? job.orig.length : job.file.size;
    let mid = '';
    let acts = '';
    const rasterBtn = '<button class="btn main" data-act="raster" type="button">그림으로 바꿔서 줄이기</button>';
    switch (job.status) {
      case 'wait':
        mid = `<div class="sizes">${size(orig)}</div><div class="bar work"><i style="width:0"></i></div><p class="note">차례 기다리는 중</p>`;
        break;
      case 'work': {
        const pct = job.total ? Math.round((job.done / job.total) * 100) : job.stage === 'save' ? 95 : 5;
        mid = `<div class="sizes">${size(orig)}</div><div class="bar work"><i style="width:${pct}%"></i></div><p class="note">${stageText(job)}</p>`;
        break;
      }
      case 'done': {
        const ratio = job.out.length / orig;
        mid = `<div class="line"><span class="pct">−${pct(ratio)}%</span><span class="sizes">${size(orig)} → <b>${size(job.out.length)}</b></span></div>
          <div class="bar"><i style="width:${Math.max(2, ratio * 100).toFixed(1)}%"></i></div>
          <p class="note">${esc(reportText(job))}</p>
          ${job.mode === 'raster' ? '<p class="note">페이지가 그림이 돼서 글자 검색·복사는 안 돼.</p>' : ''}`;
        acts = '<button class="btn main" data-act="save" type="button">저장</button><button class="btn" data-act="cmp" type="button">비교</button>' +
          (canShare ? '<button class="btn" data-act="share" type="button">공유</button>' : '');
        break;
      }
      case 'same':
        mid = `<div class="sizes">${size(orig)}</div><div class="bar"><i style="width:100%"></i></div>
          <p class="note warn">이미 가벼운 파일이라 더 줄지 않았어.${job.mode === 'raster' ? ' 더 강한 단계로 해 봐.' : ' 더 강한 단계로 하거나 페이지를 그림으로 바꿔 봐.'}</p>`;
        if (job.mode !== 'raster') acts = rasterBtn;
        break;
      case 'locked':
        mid = `<div class="sizes">${size(orig)}</div><p class="note warn">잠긴(보호된) PDF라 그대로는 못 줄여. 페이지를 그림으로 바꾸면 줄일 수 있어. 대신 글자 검색·복사는 안 돼.</p>`;
        acts = rasterBtn;
        break;
      case 'broken':
        mid = `<div class="sizes">${size(orig)}</div><p class="note warn">구조가 특이한 PDF라 그대로는 못 열었어. 페이지를 그림으로 바꾸면 줄여 볼 수 있어.</p>`;
        acts = rasterBtn;
        break;
      case 'password':
        mid = `<div class="sizes">${size(orig)}</div><p class="note warn">${job.badPw ? '비밀번호가 맞지 않아.' : '비밀번호가 걸린 PDF야.'} 비밀번호를 넣으면 페이지를 그림으로 바꿔서 줄일게. 결과에는 비밀번호가 없어.</p>
          <form class="pw" data-pw><input type="password" name="pw" autocomplete="off" aria-label="PDF 비밀번호" placeholder="비밀번호"><button class="btn main" type="submit">열기</button></form>`;
        break;
      case 'fail':
        mid = `<div class="sizes">${size(orig)}</div><p class="note warn">이 파일은 줄이지 못했어. ${esc(job.note || '')}</p>`;
        break;
    }
    if (stale) acts = '<button class="btn" data-act="again" type="button">바뀐 설정으로 다시</button>' + acts;
    acts += '<button class="btn x" data-act="del" type="button" aria-label="목록에서 빼기">✕</button>';
    li.innerHTML = `<div class="thumb">${job.thumb ? `<img src="${job.thumb}" alt="">` : DOC_ICON}</div>
      <div><div class="name" title="${esc(job.name)}">${esc(job.name)}</div>${mid}</div>
      <div class="acts">${acts}</div>`;
  }

  // 끝난 뒤에 설정이 바뀌었는지
  function isStale(job) {
    if (job.status !== 'done' && job.status !== 'same') return false;
    const s = settings();
    return job.key !== keyOf({ ...s, raster: s.raster || !!job.forced });
  }

  function renderAll() {
    for (const j of jobs) if (j.status === 'done' || j.status === 'same') drawCard(j);
    $('empty').hidden = jobs.length > 0;
    const stale = jobs.some(isStale);
    $('again').classList.toggle('show', stale);
    const finished = jobs.filter((j) => j.status === 'done' || j.status === 'same');
    if (finished.length > 1) {
      const a = finished.reduce((s, j) => s + j.orig.length, 0);
      const b = finished.reduce((s, j) => s + (j.out ? j.out.length : j.orig.length), 0);
      $('sum').innerHTML = `${finished.length}개 합쳐서 ${size(a)} → ${size(b)} <b>−${pct(b / a)}%</b>`;
    } else {
      $('sum').textContent = '';
    }
  }

  // ── 비교 창 ───────────────────────────────────────────────────────────
  const cmp = { job: null, docs: {}, side: 'out', page: 1, pages: 1, big: false, token: 0 };
  async function openCompare(job) {
    cmp.job = job;
    cmp.side = 'out';
    cmp.page = 1;
    $('cmpName').textContent = job.name;
    $('vOrig').textContent = `원본 ${size(job.orig.length)}`;
    $('vOut').textContent = `줄인 것 ${size(job.out.length)}`;
    $('view').innerHTML = '<div id="vmsg">불러오는 중…</div>';
    $('cmp').showModal();
    try {
      const [o, n] = await Promise.all([openPdf(job.orig, job.password), openPdf(job.out)]);
      if (cmp.job !== job) { o.destroy(); n.destroy(); return; }
      cmp.docs = { orig: o, out: n };
      cmp.pages = n.numPages;
      showPage();
    } catch (e) {
      $('view').innerHTML = '<div id="vmsg">미리보기를 그리지 못했어.</div>';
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
      if (t === cmp.token) view.innerHTML = '<div id="vmsg">이 페이지를 그리지 못했어.</div>';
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
  document.querySelectorAll('input[name=level]').forEach((r) => r.addEventListener('change', saveSettings));
  $('gray').addEventListener('change', saveSettings);
  $('raster').addEventListener('change', saveSettings);
  $('again').addEventListener('click', () => {
    for (const j of jobs) if (isStale(j)) queue(j, false);
    renderAll();
  });

  $('list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const job = jobs.find((j) => 'job-' + j.id === b.closest('.card').id);
    if (!job) return;
    switch (b.dataset.act) {
      case 'save': save(job); break;
      case 'share': share(job); break;
      case 'cmp': openCompare(job); break;
      case 'raster': queue(job, true); break;
      case 'again': queue(job, false); break;
      case 'del': {
        jobs.splice(jobs.indexOf(job), 1);
        const i = pending.indexOf(job);
        if (i >= 0) pending.splice(i, 1);
        document.getElementById('job-' + job.id)?.remove();
        renderAll();
        break;
      }
    }
  });
  $('list').addEventListener('submit', (e) => {
    const form = e.target.closest('form[data-pw]');
    if (!form) return;
    e.preventDefault();
    const job = jobs.find((j) => 'job-' + j.id === form.closest('.card').id);
    const pw = form.elements.pw.value;
    if (job && pw) queue(job, true, pw);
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
    $('dropHint').textContent = "다른 앱에서 '공유 → PDF 줄이기'로 보내도 돼";
    if (appVersion) $('appVer').textContent = `앱 v${appVersion}`;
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

  renderAll();
}
