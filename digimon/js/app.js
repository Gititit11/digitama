/* 디지몬 육성 화면 흐름
 *
 *   알 고르기 → 육성 화면 ─ 훈련 / 바코드 스캔 → 배틀 / 도감 / 정보 / 보관함
 *                    └ 진화 연출은 엔진이 남긴 사건(events)을 보고 띄운다
 *
 * 상태는 localStorage 한 칸에 둔다. 앱을 닫아 둔 사이의 시간은 열 때 엔진이 따라잡는다.
 * 보관함의 디지몬은 시간이 멈춰 있어서 따라잡을 것이 없다.
 * 주소에 ?dev=1 을 붙이면 정보 화면에 시간 건너뛰기 버튼이 생긴다 (시험용).
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'digimon:v2'; // v1(스타터 6종 시절) 저장은 규칙이 달라 이어 쓰지 않는다
  var D = DigiData, E = Engine, R = D.RULES, H = E.HOUR, M = E.MIN;
  var DEV = /[?&]dev=1/.test(location.search);

  // 앱 버전 (APK 는 빌드할 때 js/version.js 에 적힌다)
  var appVer = document.getElementById('appVer');
  if (appVer) appVer.textContent = typeof APP_VERSION !== 'undefined' && APP_VERSION ? 'v' + APP_VERSION : '웹 버전';

  /* 앱 업데이트 (APK 에서만): 켤 때와 다시 볼 때 새 버전이 있는지 묻고, 있으면 왼쪽 아래 버전 자리에 버튼을 띄운다.
   * 누르면 앱이 APK 를 받아 안드로이드 설치 화면을 연다 (MainActivity.Updater). 키우던 디지몬은 그대로 남는다. */
  var updBtn = document.getElementById('appUpdate'), updLast = 0, updNew = '';
  function verNum(v) { var m = /(\d+)\s*$/.exec(v || ''); return m ? +m[1] : 0; }
  function checkUpdate() {
    if (!window.DigitamaApp || typeof APP_VERSION === 'undefined' || !APP_VERSION) return;
    if (Date.now() - updLast < 30 * 60000) return; // 30분에 한 번만
    updLast = Date.now();
    try { window.DigitamaApp.check(); } catch (e) { }
  }
  window.onAppUpdate = function (json) {
    var info = null;
    try { info = JSON.parse(json); } catch (e) { }
    if (!info || verNum(info.version) <= verNum(APP_VERSION)) return;
    updNew = info.version;
    updBtn.textContent = '새 버전 v' + updNew + ' · 업데이트';
    updBtn.disabled = false; updBtn.hidden = false; appVer.hidden = true;
  };
  window.onAppUpdateProgress = function (p) {
    if (p === 'perm') { updBtn.disabled = false; updBtn.textContent = '설치 허용을 켠 뒤 다시 눌러 주세요'; }
    else if (p === 'fail') { updBtn.disabled = false; updBtn.textContent = '받지 못했어요 · 다시 시도'; }
    else if (p === 'done') { updBtn.disabled = false; updBtn.textContent = '설치 화면에서 설치를 눌러 주세요'; }
    else updBtn.textContent = '받는 중 ' + p + '%';
  };
  updBtn.addEventListener('click', function () {
    if (!window.DigitamaApp) return;
    updBtn.disabled = true; updBtn.textContent = '받는 중…';
    try { window.DigitamaApp.install(); } catch (e) { window.onAppUpdateProgress('fail'); }
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) checkUpdate(); });
  setTimeout(checkUpdate, 1500);

  var state = load();
  function now() { return Date.now() + (state.meta.offset || 0); }

  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY));
      if (s && s.v === 2) return E.fixStages(s);
    } catch (e) { }
    return E.newState();
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { }
  }

  /* ---------- 공통 ---------- */
  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 2600);
  }
  function hideToast() { clearTimeout(toastTimer); $('toast').classList.remove('show'); }
  // 받침이 있으면 a, 없으면 b (이/가, 은/는, 을/를)
  // 받침이 있으면 a, 없으면 b. "워가루몬(흑)" 처럼 괄호로 끝나면 괄호 안 마지막 글자로 본다.
  function josa(word, a, b) {
    var w = word.replace(/[)\s]+$/, ''), last = w[w.length - 1];
    var ro = a === '으로'; // ㄹ 받침 뒤에는 '로' (디지멘탈로, 일로)
    if (/\d/.test(last)) return word + ('013678'.indexOf(last) >= 0 && !(ro && '178'.indexOf(last) >= 0) ? a : b); // 영·일·삼·육·칠·팔은 받침
    var c = w.charCodeAt(w.length - 1) - 0xac00;
    return word + (c >= 0 && c <= 11171 && c % 28 && !(ro && c % 28 === 8) ? a : b);
  }
  function name(id) { return D.SPECIES[id].name; }
  function dur(ms) {
    ms = Math.max(0, ms);
    var d = Math.floor(ms / (24 * H)), h = Math.floor(ms % (24 * H) / H), m = Math.floor(ms % H / M);
    if (d) return d + '일 ' + h + '시간';
    if (h) return h + '시간 ' + m + '분';
    return m + '분';
  }
  /* 디지몬이 나오는 캔버스는 PX 배 해상도로 그린다. 좌표는 그대로 HTML 에 적힌 크기(c.W × c.H)로 쓰고,
   * 그림 한 점은 PX 칸이 된다. 그래서 원작 크기 배율(×1.25 · ×1.5 …)도 한 점이 정수 칸(5 · 6 …)이라 도트가 고르다. */
  var PX = 4;
  function hires(c) {
    var x = c.getContext('2d');
    if (c.W) return x;
    c.W = c.width; c.H = c.height;
    c.width = c.W * PX; c.height = c.H * PX;
    x.setTransform(PX, 0, 0, PX, 0, 0);
    x.imageSmoothingEnabled = false;
    x.px = PX; // Sprite.draw 가 한 점을 정수 칸으로 맞출 때 쓴다
    return x;
  }
  // 캔버스 가운데에 정수 배율로 크게 그린다. o.even 이면 누구든 1배로 그려 디지몬끼리 덩치 비율을 지킨다 (진화 화면)
  var pictures = [];
  function picture(c, id, o) {
    pictures = pictures.filter(function (p) { return p[0] !== c; }).concat([[c, id, o]]);
    var x = hires(c), m = Sprite.measure(id);
    var fit = (c.W - 8) / Math.max(m.w, m.h);
    var sc = fit < 1 ? fit : o.even ? 1 : Math.floor(fit); // 칸보다 큰 보스는 줄여서 그린다
    x.clearRect(0, 0, c.W, c.H);
    Sprite.draw(x, id, Math.floor((c.W - m.w * sc) / 2), Math.floor((c.H - m.h * sc) / 2), sc, o);
  }
  function vibrate(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { } }

  /* ---------- 화면 전환 (안드로이드 뒤로가기로 닫히게 history 를 쓴다) ---------- */
  // 화면은 위로 쌓인다 (도감 위에 도감 한 칸). replace 면 맨 위 화면을 바꿔 끼운다 (스캔 → 배틀).
  var stack = [];
  function top() { return stack[stack.length - 1] || null; }
  function show(name, replace) {
    if (replace && stack.length) {
      $(stack.pop()).hidden = true;
      history.replaceState({ scr: name }, '');
    } else history.pushState({ scr: name }, '');
    stack.push(name);
    $(name).hidden = false;
  }
  function closeScreen() { if (stack.length) history.back(); }
  window.addEventListener('popstate', function () {
    if (ignorePops > 0) { ignorePops--; return; }
    if (!stack.length) return;
    var was = stack.pop();
    $(was).hidden = true;
    onClosed(was);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
    b.addEventListener('click', closeScreen);
  });
  function onClosed(was) {
    if (was === 'dexCard') stopDexAnim();
    if (was === 'train') stopTrain();
    if (was === 'scan') stopCam();
    if (was === 'battle' && battle && !battle.over) finishBattle(true); // 도망쳐도 패배로 친다
    if (!stack.length) render();
  }

  /* ---------- 알 고르기 ---------- */
  var choosing = false; // 키우던 디지몬이 있는데 새 알을 고르는 중
  function alive() { return state.mon && !state.mon.dead ? state.mon : null; }
  function renderEggs() {
    var cur = alive(), left = E.slotsLeft(state);
    $('eggsBack').hidden = !cur;
    $('eggsNote').textContent = cur
      ? '고른 알은 5분 뒤에 깨어나요. 키우던 ' + josa(name(E.form(cur)), '은', '는') + ' 보관함으로 가요 (남은 칸 ' + left + ').'
      : '고른 알은 5분 동안 흔들리다가 깨어나요. 시간은 실제 시간으로 흘러요.';
    $('eggBox').hidden = !state.box.length || !!cur;
    if (!cur) monList($('eggBoxList'), false);
    var ul = $('eggList');
    ul.innerHTML = '';
    D.LINE_ORDER.forEach(function (id) {
      var L = D.LINES[id];
      var li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button';
      var c = document.createElement('canvas');
      c.width = 64; c.height = 80;
      var em = Sprite.measure('egg_' + id);
      Sprite.egg(c.getContext('2d'), id, Math.floor((64 - em.w * 2) / 2), 80 - em.h * 2, 2);
      var tx = document.createElement('span');
      tx.className = 'n';
      tx.textContent = L.name + '의 디지타마';
      b.appendChild(c); b.appendChild(tx);
      b.disabled = left <= 0;
      b.addEventListener('click', function () {
        if (!confirm(L.name + '의 디지타마를 고를까요?')) return;
        if (!E.hatch(state, id, now())) { toast('보관함이 가득 찼어요. 한 마리를 떠나보내 주세요'); return; }
        state.events = []; choosing = false;
        save(); render();
        toast(L.name + '의 디지타마를 받았어요! ' + R.eggMinutes + '분 뒤에 깨어나요');
      });
      li.appendChild(b); ul.appendChild(li);
    });
  }
  $('eggsBack').addEventListener('click', function () { choosing = false; render(); });

  /* ---------- 보관함 ---------- */
  // 키우는 디지몬과 보관함의 디지몬을 줄로 그린다. withActive 면 키우는 디지몬도 맨 위에.
  function monList(ul, withActive) {
    ul.innerHTML = '';
    var t = now(), rows = [];
    if (withActive && alive()) rows.push(state.mon);
    rows = rows.concat(state.box);
    rows.forEach(function (mon) {
      var on = mon === state.mon, id = E.form(mon);
      var li = document.createElement('li'); li.className = 'mon-row' + (on ? ' on' : '');
      if (LINE_THEME[mon.line]) li.setAttribute('data-theme', LINE_THEME[mon.line]); // 줄마다 자기 라인 색
      li.appendChild(Sprite.canvas(id, 56, { anim: 'idle' }));
      var tx = document.createElement('div'); tx.className = 'txt';
      var age = (on ? t : mon.pausedAt) - mon.born;
      tx.innerHTML = '<div class="n"></div><div class="t"></div><div class="t"></div>';
      tx.children[0].textContent = name(id);
      tx.children[1].textContent = (D.SPECIES[id].armor ? '아머체' : D.STAGE_NAMES[mon.stage]) + ' · ' +
        D.LINES[mon.line].name + ' 라인 · ' + dur(age) + '째';
      tx.children[2].textContent = on ? '키우는 중' : '보관 중 · 눌러서 데려오기';
      li.appendChild(tx);
      if (!on) {
        // 줄을 누르면 데려온다
        li.classList.add('tap');
        li.addEventListener('click', function () {
          var cur = alive();
          if (cur && !confirm(josa(name(E.form(cur)), '을', '를') + ' 보관함에 넣고 ' + josa(name(id), '을', '를') + ' 데려올까요?')) return;
          E.resume(state, mon.uid, now());
          choosing = false;
          save(); closeAll(); render(); drainEvents();
          toast(josa(name(id), '이', '가') + ' 돌아왔어요');
        });
        var bye = document.createElement('button'); bye.className = 'btn danger'; bye.textContent = '떠나보내기';
        bye.addEventListener('click', function (e) {
          e.stopPropagation();
          if (!confirm(josa(name(id), '을', '를') + ' 떠나보낼까요? 되돌릴 수 없어요. (도감 기록은 남아요)')) return;
          E.release(state, mon.uid, now());
          save(); renderBox(); renderEggs();
        });
        li.appendChild(bye);
      }
      ul.appendChild(li);
    });
  }
  function renderBox() {
    monList($('boxList'), true);
    var n = R.slots - E.slotsLeft(state);
    $('boxCount').textContent = n + ' / ' + R.slots;
    $('boxNew').disabled = E.slotsLeft(state) <= 0;
    $('boxNew').textContent = E.slotsLeft(state) > 0 ? '새 디지타마 받기' : '칸이 가득 찼어요';
  }
  $('boxNew').addEventListener('click', function () {
    choosing = true;
    closeAll(); render();
    window.scrollTo(0, 0);
  });
  // 열린 화면을 모두 닫는다 (history 는 한꺼번에 되돌린다)
  function closeAll() {
    if (!stack.length) return;
    var n = stack.length;
    while (stack.length) { var w = stack.pop(); $(w).hidden = true; onClosedQuiet(w); }
    history.go(-n);
    ignorePops = 1; // go(-n) 은 popstate 를 한 번만 부른다
  }
  var ignorePops = 0;
  function onClosedQuiet(was) {
    if (was === 'dexCard') stopDexAnim();
    if (was === 'train') stopTrain();
    if (was === 'scan') stopCam();
  }

  /* ---------- 육성 화면 ---------- */
  function pips(el, n) {
    el.innerHTML = '';
    for (var i = 0; i < 4; i++) { var p = document.createElement('i'); if (i < n) p.className = 'on'; el.appendChild(p); }
  }

  // 스타팅 라인마다 판 색(테마)이 정해져 있다. 알을 고를 때처럼 키우는 디지몬이 없으면 기본 화면
  var LINE_THEME = { agumon: 'orange', gabumon: 'blue', veemon: 'mint', guilmon: 'red', impmon: 'purple', renamon: 'pink' };
  var lcdColor = '#d7e8c4', lcdInk = '#28331f';
  function applyTheme(line) {
    var t = LINE_THEME[line] || '', root = document.documentElement;
    if ((root.getAttribute('data-theme') || '') === t) return;
    if (t) root.setAttribute('data-theme', t); else root.removeAttribute('data-theme');
    var css = getComputedStyle(root);
    lcdColor = css.getPropertyValue('--lcd').trim() || '#d7e8c4';
    lcdInk = css.getPropertyValue('--lcd-ink').trim() || '#28331f';
    document.querySelector('meta[name="theme-color"]').setAttribute('content', t ? css.getPropertyValue('--t-bg').trim() : '#0f1115');
  }

  function render() {
    var mon = state.mon, t = now();
    if (mon && mon.dead) { $('eggs').hidden = true; showDead(); return; }
    var eggs = !mon || choosing;
    $('eggs').hidden = !eggs;
    $('home').hidden = eggs;
    applyTheme(eggs ? null : mon.line);
    if (eggs) { renderEggs(); return; }

    var id = E.form(mon), S = D.SPECIES[id], egg = mon.stage === 'egg';
    $('monName').textContent = egg ? D.LINES[mon.line].name + '의 디지타마' : S.name;
    $('monStage').textContent = S.armor ? '아머체' : D.STAGE_NAMES[mon.stage];
    $('monAttr').textContent = egg ? '' : D.ATTR_NAMES[S.attr];
    $('monAge').textContent = dur(t - mon.born) + '째';
    var shownLv = lvfxShownLevel();
    $('trainLv').textContent = egg ? '' : '훈련 Lv.' + (shownLv != null ? shownLv : E.trainLevel(mon));
    $('lcdBox').classList.toggle('off', !mon.lights);
    pips($('hunger'), mon.hunger);
    pips($('strength'), mon.strength);

    var msg = $('msg'), warn = E.warning(mon, t), text = '', bad = false;
    if (egg) text = mon.stageEnd - t > 60000 ? '흔들흔들… 안에서 뭔가 움직여요' : '금이 가고 있어요! 곧 깨어나요';
    else if (mon.sleeping) { text = mon.lights ? '잠들었어요. 불을 꺼 주세요!' : '쿨쿨…'; bad = mon.lights; }
    else if (mon.sick) { text = '아파요… 💊 약을 주세요'; bad = true; }
    else if (mon.callH > 0 && mon.hunger === 0) { text = '배고파해요!'; bad = true; }
    else if (mon.callS > 0 && mon.strength === 0) { text = '힘이 없어요. 간식이나 훈련을!'; bad = true; }
    else if (mon.poops.length) { text = '똥을 치워 주세요'; }
    else if (warn) { text = '몸 색이 어두워졌어요… 뭔가 잘못되고 있어요'; bad = true; }
    else text = ''; // 기분이 좋으면 말 대신 화면에서 하트·음표로 보여 준다
    if (!mon.sleeping && warn && text !== '몸 색이 어두워졌어요… 뭔가 잘못되고 있어요') text += ' · 색이 어두워요';
    msg.textContent = text; msg.className = 'msg' + (bad ? ' warn' : '');

    var next; // LCD 오른쪽 위
    if (egg) next = '부화까지 ' + clock(mon.stageEnd - t);
    else if (mon.stageEnd) next = '진화까지 ' + dur(mon.stageEnd - t);
    else if ((D.LINES[mon.line].armor || {})[mon.species]) next = '디지멘탈로 진화';
    else if (D.ENDING[mon.species]) next = D.ENDING_NAMES[D.ENDING[mon.species]];
    else next = ''; // 궁극체에서 변신이 남았으면 비워 둔다 (변신은 시간이 아니라 보스를 이겨서 한다)
    $('next').textContent = next;

    $('lightsLabel').textContent = mon.lights ? '불 끄기' : '불 켜기';
    var bulb = mon.lights ? 'img/ui/light.png' : 'img/ui/light-off.png';
    if ($('lightsIcon').getAttribute('src') !== bulb) $('lightsIcon').src = bulb;
    document.querySelector('[data-act="wake"]').disabled = !mon.sleeping;
    document.querySelector('[data-act="battle"]').disabled = !E.canBattle(state).ok;
    // 아머진화 · 디지 칩 · 리셋 플로피는 '아이템' 버튼 하나로 모은다 (쓸 게 있을 때만 보인다)
    document.querySelector('[data-act="items"]').hidden = !itemOptions(t).length;
    // 디지타마일 때는 돌볼 것이 없다
    ['feed', 'snack', 'train', 'clean', 'lights'].forEach(function (k) {
      document.querySelector('[data-act="' + k + '"]').disabled = egg;
    });
    // 먹는 중에는 다 먹을 때까지 더 줄 수 없다.
    // 약 버튼도 여기서 매번 새로 정해야 한 번 꺼진 채로 남지 않는다.
    var eating = isEating();
    ['feed', 'snack', 'medicine'].forEach(function (k) {
      document.querySelector('[data-act="' + k + '"]').disabled = egg || eating;
    });
    if (!mon.sick) document.querySelector('[data-act="medicine"]').disabled = true; // 아플 때만 누를 수 있다
  }
  // 아이템 창에 나오는 것: 지금 쓸 수 있는 것만
  function itemOptions(t) {
    var mon = state.mon, it = state.meta.items, out = [];
    if (!mon || mon.dead || mon.stage === 'egg') return out;
    if (E.canArmor(state, t)) out.push({ label: '아머진화 · 디지멘탈로 진화', fn: function () { ACTS.armor(); }, keep: true });
    if (it.chip) out.push({ label: '디지 칩 ×' + it.chip + ' · 진화 시간 10% 단축', fn: function () { ACTS.chip(); } });
    if (it.floppy) out.push({ label: '리셋 플로피 ×' + it.floppy + ' · 케어 실수 1 지우기', fn: function () { ACTS.floppy(); } });
    return out;
  }
  var FLOPPY_TEXT = '리셋 플로피: 지금 단계의 케어 실수를 1 줄여요.';
  // 승률 조건이 있는 진화의 최소 배틀 수 (engine.passes 와 같다: 성숙기 ⑤⑦⑧⑬⑳ 15번, 완전체 ⑨⑮ 15번)
  var BATTLE_MIN = { adult: 15, perfect: 15 };
  // 디지타마·유년기는 배틀을 하지 않아 전투력이 없다
  function noPower(mon) { return !R.stagePower[mon.stage]; }
  // 전투력과 그중 훈련으로 오른 몫 (퍼센트가 아니라 전투력 숫자로 보여 준다)
  function trainBonus(mon) {
    var p = E.myPower(mon), lv = E.trainLevel(mon), total = Math.round(p);
    return { total: total, bonus: total - Math.round(p / (1 + R.trainLvPower * lv)) };
  }
  // "40 (기본 34 · 컨디션 +2 · 훈련 +4)" — 기본은 단계·종으로 정해진 값, 컨디션은 힘·배부름, 훈련은 훈련 레벨.
  // 각각 반올림한 차이라 세 숫자를 더하면 항상 전투력이 된다
  function powerText(mon) {
    var tb = trainBonus(mon), S = D.SPECIES[E.form(mon)];
    var base = Math.round(R.stagePower[D.STAGES[E.battleStage(mon)]] * S.mult), cond = tb.total - tb.bonus - base;
    return tb.total + ' (기본 ' + base + ' · 컨디션 ' + (cond < 0 ? cond : '+' + cond) + ' · 훈련 +' + tb.bonus + ')';
  }
  // 훈련 레벨: "Lv 3 (전투력 +5) · 다음 레벨까지 성공 7번"
  function trainText(mon) {
    var lv = E.trainLevel(mon), ok = mon.trainOk || 0;
    var t = 'Lv ' + lv + (noPower(mon) ? '' : ' (전투력 +' + trainBonus(mon).bonus + ')');
    return lv >= R.trainLvMax ? t + ' · 최고 레벨' : t + ' · 다음 레벨까지 성공 ' + ((lv + 1) * R.trainLvEvery - ok) + '번';
  }
  function clock(ms) { // 분:초
    var sec = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(sec / 60) + '분 ' + (sec % 60 < 10 ? '0' : '') + sec % 60 + '초';
  }

  /* ---------- 화면(LCD) 그리기 ---------- */
  var lcd = $('lcd'), lx = hires(lcd), LCD_FLOOR = 124; // 208x128 화면의 바닥 줄 (×2 디지몬도 들어가게 크게 잡았다)
  var walk = { x: 60, dir: -1, frame: 0, rest: 0 }, effect = null, lastFrame = 0, lastStep = 0;
  // 배변 도트 (24x24, 위쪽 검은 선은 냄새). 좌우로 번갈아 뒤집어 냄새가 일렁이게 한다.
  var poopImg = new Image();
  poopImg.src = 'img/poop.png';
  /* 음식 도트 (24x24 를 가로로 이은 그림). 디지몬이 오른쪽에서 먹는 그림이고, 디지몬이 왼쪽에 있으면 뒤집는다.
   *   meat  먹이(고기): 그대로 · 한 입 · 두 입 · 뼈
   *   snack 간식(딸기): 그대로 · 한 입 · 두 입 (세 입째에 사라진다)
   *   pill  약(캡슐):   그대로 · 한 입 · 두 입 (세 입째에 사라진다) */
  var FOOD_IMG = {};
  ['meat', 'snack', 'pill'].forEach(function (k) {
    FOOD_IMG[k] = new Image();
    FOOD_IMG[k].src = 'img/' + (k === 'pill' ? 'medicine' : k) + '.png';
  });
  var FOOD_SIZE = 24, FOOD_DROP = 450, FOOD_BITES = [800, 1150, 1500];
  function foodSize() { return { w: FOOD_SIZE, h: FOOD_SIZE }; }

  // 바닥에 놓인 음식. bites 번 베어 문 만큼 줄어든 그림을 그린다.
  function drawFood(kind, x, y, flip, bites) {
    var im = FOOD_IMG[kind], n = im.naturalWidth / FOOD_SIZE;
    if (!im.complete || !n || bites >= n) return; // 다 먹었다
    lx.save();
    if (flip) { lx.translate(x + FOOD_SIZE, y); lx.scale(-1, 1); x = 0; y = 0; }
    lx.drawImage(im, bites * FOOD_SIZE, 0, FOOD_SIZE, FOOD_SIZE, x, y, FOOD_SIZE, FOOD_SIZE);
    lx.restore();
  }

  function drawLcd(ts) {
    requestAnimationFrame(drawLcd);
    var eating = effect && effect.food && ts < effect.until;
    if (ts - lastFrame < (eating || lvfx ? 50 : 220)) return; // 음식이 떨어질 때·레벨업 때는 부드럽게
    lastFrame = ts;
    var mon = state.mon;
    if (!mon || mon.dead || $('home').hidden || stack.length) return;
    var W = lcd.W, Hh = lcd.H, dark = !mon.lights;
    lx.fillStyle = dark ? '#1a1f2a' : lcdColor;
    lx.fillRect(0, 0, W, Hh);
    lx.fillStyle = dark ? 'rgba(255,255,255,.03)' : 'rgba(0,0,0,.04)';
    for (var gy = 0; gy < Hh; gy += 4) lx.fillRect(0, gy, W, 1);

    if (mon.stage === 'egg') { drawEgg(mon, W, LCD_FLOOR); return; }
    var id = E.form(mon), m = Sprite.measure(id), sw = m.w;
    var floor = LCD_FLOOR, y = floor - m.h, acting = effect && ts < effect.until && effect.anim;
    if (!(eating || lvfx) || Math.floor(ts / 220) !== Math.floor(lastStep / 220)) { walk.frame++; lastStep = ts; }
    // 기분이 좋으면 가끔 멈춰서 기뻐하고 머리 위로 하트나 음표를 띄운다
    if (goodMood(mon) && !acting && !eating && !lvfx) {
      if (!mood || ts > mood.next) mood = { t0: ts, kind: Math.random() < 0.5 ? 'heart' : 'note', next: ts + 6000 + Math.random() * 6000 };
    } else mood = null;
    var cheering = mood && ts - mood.t0 < MOOD_MS;
    if (mon.sleeping) {
      walk.x = (W - sw) / 2 - 12;
    } else if (!acting && !eating && !mon.sick && !cheering) {
      // 걷다가 가끔 멈춰 선다
      if (walk.rest > 0) walk.rest--;
      else {
        walk.x += walk.dir * 3;
        var maxX = W - sw - 30;
        if (walk.x > maxX) { walk.x = maxX; walk.dir = -1; }
        if (walk.x < 4) { walk.x = 4; walk.dir = 1; }
        if (Math.random() < 0.06) walk.dir *= -1;
        if (Math.random() < 0.05) walk.rest = 6 + Math.floor(Math.random() * 10);
      }
    }
    var anim = mon.sleeping ? 'sleep' : acting ? effect.anim : walk.rest > 0 ? 'idle' : 'walk';
    if (eating && ts - effect.t0 < FOOD_DROP + 200) anim = 'idle'; // 음식이 놓인 뒤에 먹기 시작
    if (cheering) anim = ts - mood.t0 < MOOD_MS / 2 ? 'happy' : 'idle';
    var bob = SHEETS[id] || mon.sleeping ? 0 : (walk.frame & 1) * 2; // 시트는 프레임에 움직임이 들어 있다
    if (lvfx) drawLevelUpLight(ts, Hh, Math.round(walk.x + sw / 2));
    // 시트는 왼쪽을 보는 그림이라 오른쪽으로 갈 때 뒤집는다
    Sprite.draw(lx, id, Math.round(walk.x), y + bob, 1, {
      flip: walk.dir > 0, frame: walk.frame, anim: anim, dark: E.warning(mon, now())
    });
    if (cheering) drawMood(mood, ts, Math.round(walk.x + (walk.dir > 0 ? sw * 0.65 : sw * 0.35)), y);
    // 먹이·간식: 위에서 떨어진 뒤 세 입에 먹는다 (과식이면 먹지 않고 그대로 둔다)
    if (effect && effect.food && ts < effect.until) {
      var et = ts - effect.t0, fz = foodSize(effect.food), fw = fz.w, fh = fz.h;
      var left = walk.dir < 0; // 왼쪽을 보고 있으면 음식은 왼쪽에
      var fx0 = left ? Math.round(walk.x) - fw - 2 : Math.round(walk.x) + sw + 2;
      var fy = et < FOOD_DROP ? Math.round(-fh + (floor - 2) * et / FOOD_DROP) : floor - fh - 2;
      var bites = effect.refuse ? 0 : FOOD_BITES.filter(function (b) { return et >= b; }).length;
      drawFood(effect.food, fx0, Math.min(fy, floor - fh - 2), !left, bites);
    }
    if (dark) { lx.fillStyle = 'rgba(10,12,20,.55)'; lx.fillRect(0, 0, W, Hh); }

    // 배변
    // 오른쪽 아래부터 두 줄로 쌓는다. 아래 것을 먼저 그려야 위 똥이 아래 똥의 냄새 선을 덮는다.
    if (poopImg.complete && poopImg.naturalWidth) {
      var wave = (walk.frame >> 1) & 1;
      mon.poops.slice(0, 6).forEach(function (p, i) {
        var px = W - 24 - (i % 2) * 18, py = floor - 23 - Math.floor(i / 2) * 14;
        lx.save();
        if ((i + wave) & 1) { lx.translate(px + 24, py); lx.scale(-1, 1); lx.drawImage(poopImg, 0, 0); }
        else lx.drawImage(poopImg, px, py);
        lx.restore();
      });
    }

    lx.font = 'bold 12px monospace';
    if (mon.sleeping) {
      lx.fillStyle = dark ? '#c9d4ff' : '#1b1f17';
      lx.fillText(walk.frame & 2 ? 'Z z' : 'z Z', (W + sw) / 2 - 8, y + 4);
    }
    if (!mon.sleeping && ((mon.callH > 0 && mon.hunger === 0) || (mon.callS > 0 && mon.strength === 0))) {
      lx.fillStyle = '#d6332f';
      lx.fillRect(6, 6, 14, 16);
      lx.fillStyle = '#fff'; lx.fillText('!', 10, 18);
    }
    if (mon.sick && !mon.sleeping) drawSkull(W - 24, 6, (walk.frame >> 1) & 1);
    if (lvfx) drawLevelUp(ts, W);
    if (effect && ts < effect.until && effect.text) {
      lx.font = 'bold 14px sans-serif';
      lx.fillStyle = dark ? '#fff' : '#1b1f17';
      lx.fillText(effect.text, 8, 36);
    }
  }
  /* 기분 표시: 돌볼 것이 하나도 없을 때(배부름·힘 1칸 이상, 똥·병·경고 없음) 가끔 하트나 음표가 떠오른다 */
  var mood = null, MOOD_MS = 1800;
  var MOOD_ICON = {
    heart: { color: '#ff5f8a', rows: ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'] },
    note: { color: '#3b5bd8', rows: ['.XXXXX', '.X...X', '.X...X', '.X...X', 'XX..XX', 'XX..XX'] },
    note1: { color: '#3b5bd8', rows: ['..XX.', '..X.X', '..X..', '..X..', 'XXX..', 'XXX..'] }
  };
  function goodMood(mon) {
    return !mon.sleeping && !mon.sick && !mon.poops.length && mon.hunger > 0 && mon.strength > 0 &&
      !E.warning(mon, now());
  }
  function drawIcon(kind, x, y) {
    var ic = MOOD_ICON[kind];
    ic.rows.forEach(function (row, ry) {
      for (var rx = 0; rx < row.length; rx++) if (row[rx] === 'X') {
        lx.fillStyle = '#1b1f17'; lx.fillRect(x + rx * 2 - 1, y + ry * 2 - 1, 4, 4); // 테두리
      }
    });
    ic.rows.forEach(function (row, ry) {
      for (var rx = 0; rx < row.length; rx++) if (row[rx] === 'X') {
        lx.fillStyle = ic.color; lx.fillRect(x + rx * 2, y + ry * 2, 2, 2);
      }
    });
  }
  // 머리 위에서 흔들리며 떠오른다. 음표는 두 개가 번갈아 뜬다.
  function drawMood(md, ts, hx, top) {
    var k = (ts - md.t0) / MOOD_MS, rise = Math.round(k * 14), sway = Math.round(Math.sin(k * 9) * 3);
    var y = Math.max(2, top - 16 - rise);
    if (md.kind === 'heart') drawIcon('heart', hx - 7 + sway, y);
    else {
      drawIcon('note', hx - 12 + sway, y);
      if (k > 0.3) drawIcon('note1', hx + 4 - sway, y + 6);
    }
  }

  // 아플 때 오른쪽 위에 깜빡이는 해골
  var SKULL = ['.XXXXX.', 'XXXXXXX', 'X..X..X', 'XXXXXXX', '.XX.XX.', '.XXXXX.', '.X.X.X.'];
  function drawSkull(x, y, blink) {
    lx.fillStyle = '#5a3a7a'; lx.fillRect(x - 2, y, 18, 18);
    if (blink) return;
    lx.fillStyle = '#f4efe4';
    SKULL.forEach(function (row, ry) {
      for (var rx = 0; rx < row.length; rx++) if (row[rx] === 'X') lx.fillRect(x + rx * 2, y + 2 + ry * 2, 2, 2);
    });
  }

  // 디지타마: 흔들흔들하다가 마지막 1분 동안 금이 점점 커진다 (프레임 2-6)
  function drawEgg(mon, W, floor) {
    var left = mon.stageEnd - now(), m = Sprite.measure('egg_' + mon.line), S = 2;
    var frame = left > 60000 ? null : 2 + Math.min(4, Math.floor((60000 - Math.max(0, left)) / 12000));
    var x = Math.round((W - m.w * S) / 2), y = floor - m.h * S;
    if (frame == null) Sprite.egg(lx, mon.line, x, y, S, (walk.frame++ >> 1) & 1); // 천천히 흔들기
    else Sprite.egg(lx, mon.line, x + ((walk.frame++ & 1) ? 1 : -1), y, S, frame);
  }
  function fx(text, anim) { effect = { text: text, anim: anim, until: performance.now() + 1600 }; }

  /* 훈련 레벨업: 발밑에서 빛 기둥과 금색 고리가 올라가고, 위에 LEVEL UP!, 그 아래 '훈련 Lv.' 숫자가 굴러 바뀐다.
   * 시간(ms): 빛 180–1560 · 기쁨 360–1560 · LEVEL UP! 360 부터 떨어져 내려옴 · 숫자 660 부터 360 동안 굴러감 · 3200 에 끝 */
  var lvfx = null, LVFX_MS = 3200, LV_NEW = '#8e1068';
  function levelUpFx(from, to) {
    lvfx = { t0: performance.now(), from: from, to: to };
    effect = { text: '', anim: 'happy', until: lvfx.t0 + 1560 };
    render();
    setTimeout(render, 1320); // 숫자가 다 굴러간 뒤 LCD 위 줄도 새 레벨로
  }
  function lvfxShownLevel() { // LCD 위 줄 숫자는 이펙트 숫자가 다 바뀐 뒤에 바꾼다
    return lvfx && performance.now() - lvfx.t0 < 1300 ? lvfx.from : null;
  }
  function lcdText(s, x, y, fill, outline) {
    if (outline) {
      lx.fillStyle = outline;
      [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].forEach(function (o) { lx.fillText(s, x + o[0], y + o[1]); });
    }
    lx.fillStyle = fill; lx.fillText(s, x, y);
  }
  // 빛 기둥·고리: 디지몬 뒤에 그린다
  function drawLevelUpLight(ts, Hh, mx) {
    var k = ts - lvfx.t0;
    if (k >= 180 && k < 1560) {
      var a = Math.min(1, (k - 180) / 240) * Math.min(1, Math.max(0, (1560 - k) / 300));
      lx.fillStyle = 'rgba(255,250,200,' + 0.6 * a + ')'; lx.fillRect(mx - 16, 0, 33, Hh - 4);
      lx.fillStyle = 'rgba(255,255,255,' + 0.67 * a + ')'; lx.fillRect(mx - 8, 0, 17, Hh - 4);
      lx.strokeStyle = '#ffd250'; lx.lineWidth = 1;
      for (var j = 0; j < 3; j++) {
        var ry = Hh - 6 - ((Math.floor((k - 180) / 60) * 4 + j * 14) % (Hh - 10));
        if (ry > 30) { lx.beginPath(); lx.ellipse(mx + 0.5, ry + 0.5, 22, 3, 0, 0, Math.PI * 2); lx.stroke(); }
      }
    }
  }
  // 글자: 맨 위에 덧그린다
  function drawLevelUp(ts, W) {
    var k = ts - lvfx.t0;
    if (k > LVFX_MS) { lvfx = null; render(); return; }
    lx.font = '11px Galmuri11, monospace'; lx.textAlign = 'center'; lx.textBaseline = 'middle';
    var cx = W / 2;
    if (k >= 360) {
      var f = Math.floor((k - 360) / 60), y = 9 - Math.max(0, 8 - f * 2) + (f === 4 || f === 5 ? 2 : 0);
      lcdText('LEVEL UP!', cx, y, '#ffe65a', '#5a2800');
    }
    if (k >= 660) {
      var ink = lcdInk, roll = Math.min(6, Math.floor((k - 660) / 60));
      lx.textAlign = 'right'; lcdText('훈련 Lv.', cx + 13, 23, ink); lx.textAlign = 'center';
      lx.save(); lx.beginPath(); lx.rect(cx + 14, 16, 13, 14); lx.clip();
      if (roll < 6) lcdText(String(lvfx.from), cx + 20, 23 - roll * 2, ink);
      lcdText(String(lvfx.to), cx + 20, 35 - roll * 2, LV_NEW);
      lx.restore();
    }
    lx.textAlign = 'start'; lx.textBaseline = 'alphabetic';
  }
  // 먹는 연출이 끝나기 전까지는 먹는 중이다
  function isEating() {
    return !!(effect && effect.food && performance.now() < effect.until);
  }
  function eatingGuard() {
    if (!isEating()) return false;
    toast('아직 먹고 있어요');
    return true;
  }
  // 음식을 내려놓는다. 디지몬 앞에 자리가 없으면 반대쪽을 보게 돌려세운다.
  function feedFx(kind, refuse) {
    var fw = foodSize(kind).w + 4, m = Sprite.measure(E.form(state.mon));
    if (walk.dir < 0 && walk.x < fw) walk.dir = 1;
    else if (walk.dir > 0 && walk.x + m.w + fw > lcd.W) walk.dir = -1;
    walk.rest = 0;
    var t0 = performance.now();
    effect = {
      food: kind, refuse: refuse, t0: t0, until: t0 + (refuse ? 1500 : 2000),
      anim: refuse ? 'idle' : 'eat', text: refuse ? '윽…' : ''
    };
    // 다 먹으면 버튼을 바로 다시 켠다
    setTimeout(function () { if (!stack.length) render(); }, effect.until - t0 + 50);
  }

  /* ---------- 돌보기 ---------- */
  function sleepingGuard() {
    if (!state.mon.sleeping) return false;
    toast('자고 있어요. 깨우려면 ⏰ 깨우기 (수면 방해로 쳐요)');
    return true;
  }

  var ACTS = {
    feed: function () {
      if (sleepingGuard() || eatingGuard()) return;
      var r = E.feed(state);
      if (r.over) toast('배가 불러요… 과식했어요');
      feedFx('meat', r.over);
    },
    snack: function () {
      if (sleepingGuard() || eatingGuard()) return;
      var r = E.snack(state);
      if (r.over) toast('배부른데 간식까지… 과식했어요');
      feedFx('snack', r.over);
    },
    train: function () {
      if (sleepingGuard()) return;
      if (state.mon.sick) { toast('아파서 훈련할 수 없어요. 약을 먼저 주세요'); return; }
      startTrain();
    },
    medicine: function () {
      if (sleepingGuard() || eatingGuard()) return;
      if (E.medicine(state).ok) { feedFx('pill', false); toast('약을 먹었어요. 이제 괜찮아요!'); }
    },
    clean: function () {
      var r = E.clean(state);
      toast(r.n ? '깨끗해졌어요' : '치울 게 없어요');
      if (r.n) fx('', 'happy');
    },
    lights: function () { E.toggleLights(state); },
    wake: function () {
      if (!state.mon.sleeping) return;
      if (!confirm('자는 걸 깨우면 수면 방해로 쳐요. 깨울까요?')) return;
      E.wake(state, now()); fx('하암…', 'idle');
    },
    battle: function () { openScan(); },
    dex: function () { renderDex(); show('dex'); },
    info: function () { renderInfo(); show('info'); },
    guide: function () { show('guide'); },
    box: function () { renderBox(); show('box'); },
    armor: function () {
      var mon = state.mon, L = D.LINES[mon.line], A = L.armor[mon.species];
      openPick('아머진화', '디지멘탈의 힘으로 아머진화해요. 아머체는 디지멘탈로만 다음 단계로 진화해요. 디지멘탈은 닳지 않아요.',
        E.armorKinds(state, now()).map(function (k) {
          // 무엇으로 진화하는지는 진화하는 순간까지 알려 주지 않는다
          var to = A[k], more = !!L.armor[to];
          return {
            label: D.RULE_HINTS[k],
            fn: function () {
              if (!confirm(josa(D.RULE_HINTS[k], '으로', '로') + ' 아머진화할까요?\n아머진화하면 ' + josa(name(mon.species), '으로', '로') +
                ' 돌아갈 수 없어요.\n' + (more ? '아머체는 디지멘탈이 있어야만 다음 단계로 진화해요.'
                  : '이번 아머진화가 마지막이라 더 이상 진화하지 않아요.'))) return;
              E.armor(state, now(), k);
            }
          };
        }));
    },
    items: function () {
      openPick('아이템', '', itemOptions(now()));
    },
    chip: function () {
      var h = E.chipHours(state.mon);
      if (!h) { toast('지금 모습은 진화 시간이 없어서 쓸 수 없어요'); return; }
      var hh = Math.round(h * 10) / 10;
      if (!confirm('진화를 ' + hh + '시간 앞당길까요?\n너무 당기면 진화 조건을 못 채울 수 있어요.')) return;
      if (E.useChip(state).ok) { E.tick(state, now()); toast('디지 칩을 썼어요. 진화가 ' + hh + '시간 앞당겨졌어요'); }
    },
    floppy: function () {
      var c = state.mon.c;
      if (!c.mistakes) { toast('지울 케어 실수가 없어요'); return; }
      if (!confirm(FLOPPY_TEXT + '\n\n지금 케어 실수 ' + c.mistakes + ' → ' + (c.mistakes - 1) + '\n쓸까요?')) return;
      var r = E.useFloppy(state);
      if (r.ok) { save(); render(); toast('리셋 플로피를 썼어요. 케어 실수 ' + r.mistakes); }
      else toast(r.reason === 'sleep' ? '자고 있어요' : '지금은 쓸 수 없어요');
    }
  };
  Array.prototype.forEach.call(document.querySelectorAll('[data-act]'), function (b) {
    b.addEventListener('click', function () {
      if (!state.mon || state.mon.dead) return;
      E.tick(state, now());
      ACTS[b.getAttribute('data-act')]();
      save(); if (!stack.length) render(); drainEvents();
    });
  });

  /* ---------- 고르기 ---------- */
  // 고르기 창. 이미 열려 있으면 그 자리에서 내용만 바꾼다 (아이템 → 아머진화 처럼 이어질 때).
  // keep 인 선택지는 창을 닫지 않고 다음 고르기로 넘어간다
  function openPick(title, note, options) {
    $('pickTitle').textContent = title;
    $('pickNote').textContent = note;
    $('pickNote').hidden = !note;
    var box = $('pickList');
    box.innerHTML = '';
    options.forEach(function (o) {
      var b = document.createElement('button'); b.className = 'btn'; b.textContent = o.label;
      b.addEventListener('click', function () {
        if (!o.keep) closeScreen();
        E.tick(state, now()); o.fn(); save(); drainEvents();
      });
      box.appendChild(b);
    });
    if (stack[stack.length - 1] !== 'pick') show('pick');
  }

  // 궁극체에서 보스 격파로 일어나는 진화의 진행 상황
  /* ---------- 훈련 미니게임 ----------
   * 훈련할 때마다 네 가지 중 하나가 나온다. 어느 게임이든 세 판 중 두 판을 맞히면 성공이다.
   *   bar    막대 맞히기: 왔다 갔다 하는 막대가 초록 칸에 들어왔을 때 누른다
   *   guard  위·아래 공격: 상대 방패가 없는 쪽을 친다 (공격이 닿기까지 0.4초 걸려서 방패 움직임을 읽어야 한다)
   *   react  반응 속도: 기다리다 '!' 가 뜨면 바로 누른다. 먼저 누르거나 제한 시간(REACT_LIMIT)을 넘기면 실패
   *   jump   피하기: 굴러오는 공을 점프로 넘는다
   * 막대 · 피하기는 누를 수 있는 시간 폭이 판마다 약 130 → 113 → 100ms 로 같다 (TRAIN_WINDOW)
   */
  var TRAIN_GAMES = {
    bar: { name: '막대 맞히기', note: '막대가 초록 칸에 들어왔을 때 누르세요.', btn: '지금!' },
    guard: { name: '위·아래 공격', note: '방패가 없는 쪽 과녁을 공격하세요. 공격은 0.4초 뒤에 닿으니, 방패가 막 옮겨갔을 때 반대쪽을 노리세요.' },
    react: { name: '반응 속도', note: '화면에 ! 가 뜨면 바로 누르세요. 먼저 누르면 실패예요.', btn: '지금!' },
    jump: { name: '피하기', note: '공이 굴러오면 점프로 피하세요.', btn: '점프!' }
  };
  var GUARD_HIT_MS = 400, JUMP_HOP = 30, REACT_MS = 450;
  var TRAIN_WINDOW = [130, 113, 100]; // ms, 판마다
  var REACT_LIMIT = [300, 300, 300];  // ms, '!' 가 뜬 뒤 눌러야 하는 시간 (판마다)
  var REACT_SHOW_MS = 800;            // 반응 시간 글자를 보여 주는 시간
  var tr = null;
  function startTrain(kind) {
    hideToast(); // 아래쪽 알림이 훈련 버튼을 가리지 않게
    var kinds = Object.keys(TRAIN_GAMES);
    kind = kind || kinds[Math.floor(Math.random() * kinds.length)];
    tr = { kind: kind, round: 0, hits: [], raf: 0, t0: performance.now(), busy: false };
    var G = TRAIN_GAMES[kind];
    $('trainTitle').textContent = '훈련 · ' + G.name;
    $('trainNote').textContent = G.note + ' 세 번 중 두 번 성공하면 힘이 오르고 훈련 횟수가 쌓여요.';
    $('trainGauge').hidden = kind !== 'bar';
    $('trainHit').hidden = kind === 'guard';
    $('trainUp').hidden = $('trainDown').hidden = kind !== 'guard';
    if (G.btn) $('trainHit').textContent = G.btn;
    [$('trainHit'), $('trainUp'), $('trainDown')].forEach(function (b) { b.disabled = false; });
    newRound();
    showTries();
    show('train');
    tr.raf = requestAnimationFrame(trainLoop);
  }
  // 세 번의 기회: 빈 원 · 성공(채운 원) · 실패(X). 글자 대신 같은 크기 칸으로 그려서 결과마다 크기가 바뀌지 않게 한다
  function showTries() {
    $('tries').innerHTML = [0, 1, 2].map(function (i) {
      return '<i class="' + (i < tr.hits.length ? (tr.hits[i] ? 'hit' : 'miss') : '') + '"></i>';
    }).join('');
  }
  // 판이 갈수록 조금씩 어려워진다
  function newRound() {
    var r = tr.round, ts = performance.now();
    tr.busy = false;
    if (tr.kind === 'bar') {
      tr.speed = (tr.speed || 1.4 + Math.random() * 0.6) + (r ? 0.25 : 0);
      tr.zw = 18 + Math.random() * 8;
      tr.zx = 6 + Math.random() * (88 - tr.zw);
      $('zone').style.left = tr.zx + '%'; $('zone').style.width = tr.zw + '%';
      $('marker').hidden = false;
    } else if (tr.kind === 'guard') {
      tr.side = Math.random() < 0.5 ? 'up' : 'down';
      tr.next = ts + guardDwell();
      tr.atk = null;
    } else if (tr.kind === 'react') {
      tr.sigAt = ts + 1200 + Math.random() * 2000; // 언제 뜰지 모르게
      tr.limit = REACT_LIMIT[r];
      tr.msg = '';
    } else if (tr.kind === 'jump') {
      tr.ball = { launch: ts + 500 + Math.random() * 900, v: 120 + r * 25 + Math.random() * 10, x: null };
      tr.jumpT = 0;
      // 점프 길이를 공 속도에 맞춰, 공이 발밑을 지나가는 동안 떠 있을 수 있는 여유가 TRAIN_WINDOW 가 되게 한다
      var jb = jumpBox(), cross = (2 * jb.half + 8) / tr.ball.v * 1000;
      var air = 1 - 2 * Math.asin(10 / JUMP_HOP) / Math.PI; // 점프 중 발이 공 높이(10)보다 위에 있는 비율
      tr.jumpMs = (cross + TRAIN_WINDOW[r]) / air;
    }
  }
  function guardDwell() { return (300 + Math.random() * 900) * (1 - tr.round * 0.12); }

  function trainLoop(ts) {
    if (!tr) return;
    if (tr.kind === 'bar') {
      var p = ((ts - tr.t0) / 1000 * tr.speed) % 2;
      tr.pos = (p < 1 ? p : 2 - p) * 100; // 왕복
      $('marker').style.left = tr.pos + '%';
    } else if (tr.kind === 'guard') {
      if (ts > tr.next) { tr.side = tr.side === 'up' ? 'down' : 'up'; tr.next = ts + guardDwell(); }
      if (tr.atk && !tr.busy && ts - tr.atk.t >= GUARD_HIT_MS) {
        tr.atk.ok = tr.side !== tr.atk.side; // 닿는 순간 방패가 그쪽에 없으면 맞는다
        roundResult(tr.atk.ok);
      }
    } else if (tr.kind === 'react') {
      if (!tr.busy && ts > tr.sigAt + tr.limit) { tr.msg = '늦었어요'; roundResult(false); }
    } else if (tr.kind === 'jump') {
      var b = tr.ball;
      if (!tr.busy && ts > b.launch) {
        b.x = 160 - (ts - b.launch) / 1000 * b.v;
        // 발 쪽 좁은 칸만 부딪힘으로 친다 (큰 디지몬도 넘을 수 있게)
        var me = jumpBox(), cx = me.x + me.w / 2, half = me.half, feet = 80 - 4 - jumpHop(ts);
        if (b.x < cx + half && b.x + 8 > cx - half && feet > 80 - 4 - 8 - 2) roundResult(false, true); // 부딪혔다
        else if (b.x + 8 < cx - half) roundResult(true);
      }
    }
    tr.last = ts;
    drawTrainee(ts);
    tr.raf = requestAnimationFrame(trainLoop);
  }
  function jumpHop(ts) {
    if (!tr.jumpT || ts - tr.jumpT > tr.jumpMs) return 0;
    var k = (ts - tr.jumpT) / tr.jumpMs;
    return Math.round(Math.sin(k * Math.PI) * JUMP_HOP);
  }
  function jumpBox() {
    var m = Sprite.measure(E.form(state.mon)), sc = Math.min(1, 52 / m.h, 64 / m.w);
    var w = Math.round(m.w * sc);
    return { x: 12, w: w, h: Math.round(m.h * sc), sc: sc, half: Math.min(12, w * 0.3) };
  }

  // 훈련하는 동안 디지몬은 서 있기만 한다 (아령 같은 훈련 동작은 성공한 뒤 홈 화면에서).
  // 판이 끝난 직후 잠깐은 맞히면 공격, 놓치면 멈칫.
  function drawTrainee(ts) {
    var id = E.form(state.mon), o, hop = 0, noAnim = !Sprite.has(id, 'train') && !Sprite.has(id, 'attack');
    var react = tr.react && ts - tr.react.t < REACT_MS ? tr.react : null;
    if (noAnim) {
      // 유년기처럼 훈련·공격 칸이 없는 디지몬은 제자리에서 폴짝폴짝 뛴다
      o = { anim: 'idle', frame: Math.floor(ts / 260) };
      hop = tr.kind === 'jump' ? 0 : Math.abs(Math.sin(ts / 180)) * 8;
      if (react) hop = react.ok ? 12 : 0;
    } else if (react) o = react.ok ? { anim: 'attack', frame: 0 } : { anim: 'idle', frame: 0 };
    else o = { anim: 'idle', frame: Math.floor(ts / 260) };
    var c = $('trainPic'), x = hires(c), m = Sprite.measure(id), W = c.W, H = c.H;
    x.clearRect(0, 0, W, H);
    x.fillStyle = lcdInk;
    if (tr.kind === 'guard') return drawGuard(x, id, m, o, ts, W, H);
    if (tr.kind === 'jump') {
      var jb = jumpBox(), jh = jumpHop(ts);
      if (!noAnim && jh) o = { anim: 'run', frame: 0 };
      Sprite.draw(x, id, jb.x, H - 4 - jb.h - jh, jb.sc, Object.assign({ flip: true }, o));
      if (tr.ball.x != null && !(react && react.hit === false)) drawBall(x, Math.round(tr.ball.x), H - 4 - 8, ts);
      x.globalAlpha = 0.3; x.fillRect(0, H - 4, W, 1); x.globalAlpha = 1;
      return;
    }
    var sc = Math.min(1, (H - 6) / m.h, (W - 8) / m.w);
    if (tr.kind === 'react') sc = Math.min(1, (H - 26) / m.h, (W - 8) / m.w); // 위에 ! 자리를 남긴다
    var dx = Math.floor((W - m.w * sc) / 2), dy = Math.floor(H - 4 - m.h * sc - hop);
    Sprite.draw(x, id, dx, dy, sc, o);
    if (tr.kind === 'react') drawReact(x, ts, W, dy);
  }
  // 반응 속도: 신호가 뜨면 머리 위에 빨간 ! , 누르면 걸린 시간을 보여 준다
  function drawReact(x, ts, W, top) {
    var shown = tr.react && ts - tr.react.t < REACT_SHOW_MS;
    if (ts >= tr.sigAt && (!tr.busy || shown) && tr.msg !== '너무 빨라요') {
      var bx = Math.round(W / 2) - 7, by = Math.max(1, top - 20);
      x.fillStyle = '#d6332f'; x.fillRect(bx, by, 14, 18);
      x.fillStyle = '#fff'; x.fillRect(bx + 6, by + 3, 3, 8); x.fillRect(bx + 6, by + 13, 3, 3);
    }
    if (shown && tr.msg) {
      x.font = '11px Galmuri11, monospace'; x.textAlign = 'left'; x.textBaseline = 'top';
      x.fillStyle = tr.react.ok ? lcdInk : '#d6332f'; x.fillText(tr.msg, 4, 3);
      x.textBaseline = 'alphabetic';
    }
  }
  // 위·아래: 왼쪽에 내 디지몬, 오른쪽에 과녁 두 개와 방패
  function drawGuard(x, id, m, o, ts, W, H) {
    var sc = Math.min(1, 56 / m.h, 64 / m.w), dash = 0, atk = tr.atk;
    if (atk) { var k = Math.min(1, (ts - atk.t) / GUARD_HIT_MS); dash = Math.round((k < 1 ? k : 1) * 26); o = { anim: 'run', frame: 0 }; }
    if (tr.react && ts - tr.react.t < REACT_MS) { dash = 26; o = tr.react.ok ? { anim: 'attack', frame: 0 } : { anim: 'idle', frame: 0 }; }
    Sprite.draw(x, id, 6 + dash, H - 4 - Math.round(m.h * sc), sc, Object.assign({ flip: true }, o));
    var px = W - 30;
    x.fillRect(px + 9, 8, 3, H - 12);                          // 기둥
    [['up', 22], ['down', H - 24]].forEach(function (t) {      // 과녁
      var hit = tr.react && ts - tr.react.t < REACT_MS && tr.react.side === t[0];
      x.fillStyle = hit ? (tr.react.ok ? '#e0503a' : lcdInk) : lcdInk;
      x.fillRect(px, t[1] - 8, 21, 16);
      x.fillStyle = lcdColor; x.fillRect(px + 3, t[1] - 5, 15, 10);
      x.fillStyle = hit && tr.react.ok ? '#e0503a' : lcdInk; x.fillRect(px + 7, t[1] - 2, 7, 4);
    });
    var sy = tr.side === 'up' ? 22 : H - 24;                    // 방패
    x.fillStyle = '#5a6a8a'; x.fillRect(px - 8, sy - 13, 7, 26);
    x.fillStyle = lcdInk; x.fillRect(px - 9, sy - 14, 9, 1); x.fillRect(px - 9, sy + 13, 9, 1);
    x.fillRect(px - 9, sy - 14, 1, 28); x.fillRect(px - 1, sy - 14, 1, 28);
  }
  function drawBall(x, bx, by, ts) {
    var roll = Math.floor(ts / 90) % 2;
    x.fillStyle = lcdInk; x.fillRect(bx + 2, by, 4, 8); x.fillRect(bx, by + 2, 8, 4); x.fillRect(bx + 1, by + 1, 6, 6);
    x.fillStyle = '#e0503a'; x.fillRect(bx + 2, by + 2, 4, 4);
    x.fillStyle = '#fff'; x.fillRect(bx + 2 + roll * 2, by + 2, 2, 2);
  }

  function stopTrain() { if (tr) cancelAnimationFrame(tr.raf); tr = null; }
  // 한 판 끝: 표시하고, 세 판이 끝나면 결과를 엔진에 넘긴다
  function roundResult(ok, hit) {
    if (!tr || tr.busy) return;
    tr.busy = true;
    tr.hits.push(ok); tr.round++;
    tr.react = { ok: ok, t: performance.now(), side: tr.atk && tr.atk.side, hit: hit ? false : undefined };
    vibrate(ok ? 30 : [20, 40, 20]);
    showTries();
    if (tr.round < 3) { setTimeout(function () { if (tr) newRound(); }, tr.kind === 'bar' ? 0 : tr.kind === 'react' ? REACT_SHOW_MS : REACT_MS); return; }
    var hits = tr.hits.filter(Boolean).length;
    [$('trainHit'), $('trainUp'), $('trainDown')].forEach(function (b) { b.disabled = true; });
    E.tick(state, now());
    var r = E.train(state, hits);
    save();
    setTimeout(function () {
      closeScreen();
      if (r.levelUp) { levelUpFx(r.level - 1, r.level); return; } // 알림 문구 없이 LCD 이펙트로만
      // 결과는 LCD 안에 띄운다. 아래쪽 알림으로 띄우면 이어서 훈련할 때 버튼을 가린다
      fx(r.good ? '훈련 성공!' : '훈련 실패…', r.good ? 'train' : 'idle');
    }, 450);
  }
  $('trainHit').addEventListener('click', function () {
    if (!tr || tr.busy) return;
    if (tr.kind === 'bar') roundResult(tr.pos >= tr.zx && tr.pos <= tr.zx + tr.zw);
    else if (tr.kind === 'jump' && !tr.jumpT) { tr.jumpT = performance.now(); vibrate(15); }
  });
  // 반응 속도는 손을 뗄 때(click)가 아니라 닿는 순간에 잰다
  $('trainHit').addEventListener('pointerdown', function () {
    if (!tr || tr.kind !== 'react' || tr.busy) return;
    var t = performance.now();
    if (t < tr.sigAt) { tr.msg = '너무 빨라요'; roundResult(false); return; }
    var rt = t - tr.sigAt;
    tr.msg = (rt / 1000).toFixed(2) + '초';
    roundResult(rt <= tr.limit);
  });
  [['trainUp', 'up'], ['trainDown', 'down']].forEach(function (b) {
    $(b[0]).addEventListener('click', function () {
      if (!tr || tr.kind !== 'guard' || tr.busy || tr.atk) return;
      tr.atk = { side: b[1], t: performance.now() };
    });
  });

  /* ---------- 바코드 스캔 ---------- */
  var cam = { stream: null, timer: 0, detector: null }, found = null;
  var canDetect = 'BarcodeDetector' in window && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  var PRODUCT = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
  var CAM_WARMUP = 1500, CAM_READS = 4, CAM_HOLD = 1000; // ms, 번, ms

  function openScan() {
    var can = E.canBattle(state);
    if (!can.ok) {
      toast(can.reason === 'sleep' ? '자고 있어요' : can.reason === 'sick' ? '아파서 배틀할 수 없어요. 약을 먼저 주세요' : '성장기부터 배틀할 수 있어요');
      return;
    }
    if (E.scansLeft(state, now()) <= 0) { toast(REASON.limit); return; } // 오늘 배틀을 다 했으면 카메라를 켜지 않는다
    found = null;
    $('wildCard').hidden = true; $('fight').hidden = true;
    cam.read = null;
    $('codeCheck').hidden = true;
    $('camStart').textContent = '카메라로 찍기';
    $('camStart').hidden = !canDetect;
    $('camNote').hidden = canDetect;
    updateScanLeft();
    show('scan');
  }
  function updateScanLeft() {
    $('scanLeft').textContent = R.scansPerDay ? '오늘 잔여 배틀 횟수 : ' + E.scansLeft(state, now()) + ' / ' + R.scansPerDay : '배틀 무제한 (테스트)';
  }
  // EAN-8 · UPC-A · EAN-13 · GTIN-14 의 마지막 자리(검증 숫자)가 맞는지. 다른 바코드는 그대로 통과.
  function checkDigitOk(raw) {
    if (!/^(\d{8}|\d{12,14})$/.test(raw)) return true;
    var sum = 0, n = raw.length;
    for (var i = 0; i < n - 1; i++) sum += +raw[n - 2 - i] * (i % 2 ? 1 : 3);
    return (10 - sum % 10) % 10 === +raw[n - 1];
  }
  // 숫자는 카메라로만 받는다 (직접 넣거나 고칠 수 없다). 읽은 숫자를 보여 주고, 맞으면 찾기 · 아니면 다시 찍기.
  function confirmRead(raw) {
    vibrate(60);
    cam.read = raw;
    $('codeRead').textContent = raw;
    $('codeCheck').hidden = false;
    $('camStart').textContent = '다시 찍기';
    $('camStart').hidden = false;
  }
  $('codeGo').addEventListener('click', function () { if (cam.read) lookUp(cam.read); });

  // 줌: 가까이 대면 초점이 안 맞으니 조금 떨어져서 찍도록 2배로 시작하고,
  // 바코드가 화면에서 작게 잡히면 조금씩 더 당긴다. 줌을 못 쓰는 기기는 그냥 넘어간다.
  // 처음엔 줌 없이(1배) 시작한다. 2배로 시작하면 바코드가 작아 보여 폰을 더 들이밀게 되고,
  // 렌즈의 최소 초점 거리보다 가까워져 흐려진다. 바코드가 작게 잡힐 때만 당긴다.
  var ZOOM_START = 1, ZOOM_MAX = 4, ZOOM_SMALL = 0.35;
  function zoomCaps(track) {
    var c = track && track.getCapabilities ? track.getCapabilities() : null;
    return c && c.zoom && c.zoom.max > c.zoom.min ? c.zoom : null;
  }
  function setZoom(z) {
    var track = cam.stream && cam.stream.getVideoTracks()[0], c = zoomCaps(track);
    if (!c) return false;
    z = Math.max(c.min, Math.min(c.max, ZOOM_MAX, z));
    if (c.step) z = Math.round(z / c.step) * c.step;
    if (Math.abs(z - (cam.zoom || 0)) < 0.01) return false;
    cam.zoom = z;
    applyCam(track, { zoom: z });
    return true;
  }
  // applyConstraints 는 전에 건 조건을 통째로 바꾼다. 줌만 넘기면 연속 초점이 풀리므로 늘 같이 건다.
  function applyCam(track, extra) {
    var c = track.getCapabilities ? track.getCapabilities() : {}, a = {};
    if (c.focusMode && c.focusMode.indexOf('continuous') >= 0) a.focusMode = 'continuous';
    if (cam.zoom && c.zoom) a.zoom = cam.zoom;
    for (var k in extra) a[k] = extra[k];
    return track.applyConstraints({ advanced: [a] }).catch(function () { });
  }
  function hasAutoFocus(track) {
    var c = track && track.getCapabilities ? track.getCapabilities() : {};
    return !!(c.focusMode && c.focusMode.indexOf('continuous') >= 0);
  }
  // 뒷면 카메라가 여럿인 폰(광각·망원·매크로)은 웹에 아무 렌즈나 먼저 줄 수 있다. 광각은 초점이 고정이라
  // 가까이 대면 흐리다. 자동 초점이 되는 뒷면 렌즈를 찾아 쓰고, 찾은 렌즈는 기억해 둔다.
  var CAM_KEY = 'digimon:camera';
  function openCam(deviceId) {
    function get(zoom) {
      var v = { width: { ideal: 1920 }, height: { ideal: 1080 } };
      if (deviceId) v.deviceId = { exact: deviceId }; else v.facingMode = 'environment';
      if (zoom) v.zoom = true; // 줌을 쓰겠다는 요청. 거절하는 기기면 줌 없이 다시 연다
      return navigator.mediaDevices.getUserMedia({ video: v, audio: false });
    }
    return get(true).catch(function () { return get(false); });
  }
  function stopStream(s) { if (s) s.getTracks().forEach(function (t) { t.stop(); }); }
  function pickCamera() {
    var saved = null;
    try { saved = localStorage.getItem(CAM_KEY); } catch (e) { }
    var first = saved ? openCam(saved).catch(function () { return openCam(null); }) : openCam(null);
    return first.then(function (s) {
      if (hasAutoFocus(s.getVideoTracks()[0]) || !navigator.mediaDevices.enumerateDevices) return s;
      // 지금 렌즈는 자동 초점이 안 된다 → 다른 뒷면 렌즈를 하나씩 열어 본다 ("camera2 0" 이 보통 주 카메라)
      return navigator.mediaDevices.enumerateDevices().then(function (list) {
        var cur = s.getVideoTracks()[0].getSettings().deviceId;
        var backs = list.filter(function (d) {
          return d.kind === 'videoinput' && d.deviceId !== cur && !/front|user|전면/i.test(d.label);
        }).sort(function (a, b) { return (/\b0\b/.test(b.label) ? 1 : 0) - (/\b0\b/.test(a.label) ? 1 : 0); });
        function next(i) {
          if (i >= backs.length) return openCam(cur); // 다 안 되면 처음 렌즈로
          return openCam(backs[i].deviceId).then(function (t) {
            if (hasAutoFocus(t.getVideoTracks()[0])) {
              try { localStorage.setItem(CAM_KEY, backs[i].deviceId); } catch (e) { }
              return t;
            }
            stopStream(t);
            return next(i + 1);
          }, function () { return next(i + 1); });
        }
        stopStream(s);
        return next(0);
      });
    });
  }
  function zoomTag() { return cam.zoom ? ' · ' + cam.zoom.toFixed(1) + '배' : ''; }
  $('camStart').addEventListener('click', function () {
    if (E.scansLeft(state, now()) <= 0) { toast(REASON.limit); return; }
    $('codeCheck').hidden = true;
    $('camStart').hidden = true;
    cam.last = null; cam.same = 0; cam.first = 0; cam.t0 = 0; cam.zoom = 0; cam.read = null; cam.seen = 0;
    $('camStatus').textContent = '카메라 켜는 중…';
    // 상품 바코드 형식만 찾는다 (다른 형식으로 잘못 읽는 일이 줄어든다)
    try { cam.detector = new BarcodeDetector({ formats: PRODUCT }); } catch (e) {
      try { cam.detector = new BarcodeDetector(); } catch (e2) { $('camNote').hidden = false; return; }
    }
    pickCamera().then(function (s) {
      cam.stream = s;
      var v = $('cam');
      v.srcObject = s; v.play();
      $('camBox').hidden = false;
      applyCam(s.getVideoTracks()[0], {}); // 연속 초점 (되는 기기만)
      cam.timer = setInterval(function () {
        if (v.readyState < 2) return;
        var t = performance.now();
        // 켜자마자는 초점이 안 맞아 잘못 읽기 쉬우니 처음 1.5초는 읽지 않는다
        if (!cam.t0) cam.t0 = t;
        if (t - cam.t0 < CAM_WARMUP) { $('camStatus').textContent = '초점 맞추는 중… 바코드에서 한 뼘쯤 떨어져 주세요' + zoomTag(); return; }
        cam.detector.detect(v).then(function (codes) {
          if (!cam.stream) return;
          var now = performance.now();
          if (!codes.length) {
            // 한참 못 찾으면 바코드가 화면 밖으로 나간 것일 수 있으니 처음 줌으로 돌린다
            if (cam.seen && now - cam.seen > 3000 && cam.zoom > ZOOM_START) setZoom(ZOOM_START);
            $('camStatus').textContent = '바코드를 빨간 선에 맞추고 잠깐 멈춰 주세요' + zoomTag();
            return;
          }
          cam.seen = now;
          var raw = codes[0].rawValue, box = codes[0].boundingBox;
          // 바코드가 화면 폭의 35% 보다 작으면 더 당긴다 (당기는 동안은 세던 것을 처음부터)
          if (box && v.videoWidth && box.width / v.videoWidth < ZOOM_SMALL && setZoom((cam.zoom || 1) * 1.25)) {
            cam.last = null; cam.same = 0;
            $('camStatus').textContent = '확대하는 중…' + zoomTag();
            return;
          }
          // 잘못 읽은 값으로 엉뚱한 디지몬이 나오지 않게: 검증 숫자가 맞고,
          // 같은 값이 1초 넘게 4번 이상 읽혀야 받아들인다
          if (!checkDigitOk(raw)) return;
          if (raw !== cam.last) { cam.last = raw; cam.same = 1; cam.first = now; }
          else cam.same++;
          $('camStatus').textContent = '읽는 중… ' + Math.min(cam.same, CAM_READS) + ' / ' + CAM_READS + zoomTag();
          if (cam.same < CAM_READS || now - cam.first < CAM_HOLD) return;
          stopCam();
          confirmRead(raw);
        }).catch(function () { });
      }, 250);
    }).catch(function () {
      $('camStart').hidden = false;
      toast('카메라를 열 수 없어요. 카메라 권한을 확인해 주세요');
    });
  });
  // 화면을 누르면 그 자리에서 초점을 한 번 다시 잡는다 (되는 기기만)
  $('camBox').addEventListener('click', function () {
    var track = cam.stream && cam.stream.getVideoTracks()[0];
    if (!track || !track.getCapabilities) return;
    var c = track.getCapabilities();
    if (!c.focusMode || c.focusMode.indexOf('single-shot') < 0) return;
    applyCam(track, { focusMode: 'single-shot' });
    $('camStatus').textContent = '초점 다시 맞추는 중…';
    setTimeout(function () { if (cam.stream) applyCam(track, {}); }, 1200);
  });
  function stopCam() {
    clearInterval(cam.timer);
    if (cam.stream) cam.stream.getTracks().forEach(function (t) { t.stop(); });
    cam.stream = null;
    $('camBox').hidden = true;
    if (canDetect && !found) $('camStart').hidden = false;
  }

  var REASON = {
    empty: '바코드 숫자를 넣어 주세요',
    limit: '이 디지몬은 오늘 바코드 배틀을 다 했어요. 내일 다시!', sleep: '자고 있어요', baby: '성장기부터 배틀할 수 있어요'
  };
  function lookUp(code) {
    $('codeCheck').hidden = true;
    E.tick(state, now());
    var r = E.scan(state, code, now());
    if (!r.ok) { toast(REASON[r.reason] || '스캔할 수 없어요'); return; }
    found = r.wild;
    save(); updateScanLeft();
    var w = r.wild, S = D.SPECIES[w.id];
    picture($('wildPic'), w.id, {});
    var nm = $('wildName');
    nm.textContent = '야생 ' + S.name;
    if (w.grade !== 'normal') {
      var g = document.createElement('span');
      g.className = 'grade ' + w.grade; g.textContent = D.GRADE_NAMES[w.grade];
      nm.appendChild(g);
    }
    $('wildInfo').textContent = D.STAGE_NAMES[D.STAGES[w.level]] + ' · ' + D.ATTR_NAMES[w.attr] +
      (state.meta.dex[w.id].beaten ? ' · 이긴 적 있음' : ' · 아직 못 이긴 디지몬');
    var me = D.SPECIES[E.form(state.mon)], adv = E.advantage(me.attr, w.attr);
    $('wildAdv').textContent = adv > 1 ? '상성 유리!' : adv < 1 ? '상성 불리…' : '상성 보통';
    stopCam(); $('camStart').hidden = true;
    encounter(w, function () { $('wildCard').hidden = false; $('fight').hidden = false; });
  }

  /* 상대 등장 연출: (보스·전설은 경고) → 느낌표 → 빛줄기 속에서 실루엣이 다가옴 → 번쩍! 정체 공개 → 이름 */
  var ENC_COLOR = { normal: '#7fd3ff', rare: '#8ea6ff', boss: '#ff4d5e', legend: '#f5c242' };
  function encounter(w, done) {
    var el = $('encounter'), cv = $('encCv'), x = hires(cv), W = cv.W, H = cv.H;
    var big = w.grade === 'boss' || w.grade === 'legend', col = ENC_COLOR[w.grade];
    var pre = big ? 1100 : 0, REVEAL = pre + 1300, END = pre + 2700;
    var sp = D.SPECIES[w.id], m = Sprite.measure(w.id);
    // 누구든 똑같이 2배: 칸에 맞춰 키우면 작은 디지몬이 거대 디지몬보다 크게 나온다. 가장 큰 그림(128px)도 256px 로 들어간다
    var sc = 2, FEET = 278; // FEET: 발이 이 아래로 내려가면 이름 글자와 겹친다
    var sparks = [];
    for (var i = 0; i < 40; i++) sparks.push([Math.random() * W, Math.random() * H, 0.5 + Math.random() * 1.5, Math.random() * 6.28]);
    var t0 = performance.now(), shook = false, fin = false;
    el.hidden = false;
    vibrate(big ? [80, 80, 80, 80, 80] : 40);
    function finish() {
      if (fin) return; fin = true;
      el.hidden = true; el.onclick = null; done();
    }
    el.onclick = finish;
    function ease(a) { a = Math.max(0, Math.min(1, a)); return 1 - Math.pow(1 - a, 3); }
    function frame(ts) {
      if (fin) return;
      var t = ts - t0;
      if (t >= END) { finish(); return; }
      x.setTransform(PX, 0, 0, PX, 0, 0);
      // 정체가 드러날 때 화면이 흔들린다
      if (t > REVEAL && t < REVEAL + 450) {
        var k = (1 - (t - REVEAL) / 450) * (big ? 9 : 5);
        x.setTransform(PX, 0, 0, PX, (Math.random() - .5) * k * 2 * PX, (Math.random() - .5) * k * 2 * PX);
      }
      var g = x.createRadialGradient(W / 2, 170, 10, W / 2, 170, 300);
      g.addColorStop(0, t > pre ? col + '33' : '#000'); g.addColorStop(1, '#050608');
      x.fillStyle = g; x.fillRect(-20, -20, W + 40, H + 40);

      // 보스·전설: 경고 띠
      if (big && t < pre + 300) {
        var on = Math.floor(t / 180) % 2 === 0;
        x.fillStyle = on ? col : '#1a0b0e';
        x.globalAlpha = 0.25 + 0.2 * Math.sin(t / 60);
        x.fillRect(0, 0, W, H);
        x.globalAlpha = 1;
        for (var b = 0; b < 2; b++) {
          var y = b ? H - 70 : 40, off = (t / 6) % 40 * (b ? -1 : 1);
          x.fillStyle = col; x.fillRect(0, y, W, 30);
          x.fillStyle = '#111';
          for (var s = -40; s < W + 40; s += 40) {
            x.beginPath(); x.moveTo(s + off, y); x.lineTo(s + off + 18, y); x.lineTo(s + off + 6, y + 30); x.lineTo(s + off - 12, y + 30); x.fill();
          }
        }
        x.fillStyle = on ? '#fff' : col;
        x.font = '900 40px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText('WARNING', W / 2, H / 2 - 14);
        x.font = '700 16px system-ui, sans-serif';
        x.fillText(w.grade === 'legend' ? '전설의 디지몬이 다가온다' : '강력한 보스가 다가온다', W / 2, H / 2 + 22);
        if (t < pre) { requestAnimationFrame(frame); return; }
      }
      var u = t - pre;
      // 회전하는 빛줄기
      if (u > 200) {
        x.save(); x.translate(W / 2, 170); x.rotate(u / (big ? 900 : 1400));
        x.globalAlpha = Math.min(1, (u - 200) / 500) * (u > 1300 ? 0.55 : 0.35);
        x.fillStyle = col;
        for (var r = 0; r < 12; r++) {
          x.rotate(Math.PI / 6);
          x.beginPath(); x.moveTo(0, 0); x.lineTo(-18, -420); x.lineTo(18, -420); x.fill();
        }
        x.restore(); x.globalAlpha = 1;
      }
      // 반짝이 (등장 뒤에 떠오른다)
      if (u > 1300) {
        x.fillStyle = col;
        sparks.forEach(function (p) {
          var yy = (p[1] - (u - 1300) * 0.05 * p[2] + H) % H;
          x.globalAlpha = 0.4 + 0.6 * Math.abs(Math.sin(u / 200 + p[3]));
          x.fillRect(p[0], yy, p[2] * 2, p[2] * 2);
        });
        x.globalAlpha = 1;
      }
      // 느낌표
      if (u < 450) {
        var a = ease(u / 150);
        x.fillStyle = '#fff'; x.font = '900 ' + Math.round(40 + 60 * a) + 'px system-ui, sans-serif';
        x.textAlign = 'center'; x.textBaseline = 'middle';
        x.globalAlpha = u > 300 ? 1 - (u - 300) / 150 : 1;
        x.fillText('!', W / 2, 170); x.globalAlpha = 1;
      }
      // 디지몬: 실루엣으로 다가오다가 번쩍 하고 드러난다
      if (u > 300) {
        var z = u < 1300 ? 0.35 + 0.65 * ease((u - 300) / 1000) : 1 + 0.12 * Math.max(0, 1 - (u - 1300) / 250);
        var s2 = sc * z, dw = m.w * s2, dh = m.h * s2;
        Sprite.draw(x, w.id, Math.round(W / 2 - dw / 2), Math.round(Math.min(170 + dh / 2, FEET) - dh), s2,
          { anim: 'idle', silhouette: u < 1300, flip: false });
      }
      // 번쩍
      if (u > 1250 && u < 1650) {
        x.globalAlpha = u < 1300 ? (u - 1250) / 50 : 1 - (u - 1300) / 350;
        x.fillStyle = '#fff'; x.fillRect(-20, -20, W + 40, H + 40); x.globalAlpha = 1;
        if (!shook) { shook = true; vibrate(big ? 220 : 90); }
      }
      // 이름
      if (u > 1400) {
        var q = ease((u - 1400) / 260), zz = 1 + (1 - q) * 1.2;
        x.save(); x.translate(W / 2, 320); x.scale(zz, zz); x.globalAlpha = q;
        x.textAlign = 'center'; x.textBaseline = 'middle';
        var head = (w.grade === 'normal' ? '' : D.GRADE_NAMES[w.grade] + ' ') + '야생 디지몬 출현!';
        x.font = '800 15px system-ui, sans-serif'; x.lineWidth = 4; x.strokeStyle = '#000';
        x.strokeText(head, 0, -26); x.fillStyle = col; x.fillText(head, 0, -26);
        x.font = '900 30px system-ui, sans-serif';
        x.lineWidth = 6; x.strokeStyle = '#000'; x.strokeText(sp.name, 0, 8);
        x.fillStyle = '#fff'; x.fillText(sp.name, 0, 8);
        var sub = D.STAGE_NAMES[D.STAGES[w.level]] + ' · ' + D.ATTR_NAMES[w.attr];
        x.font = '700 13px system-ui, sans-serif'; x.lineWidth = 4; x.strokeStyle = '#000';
        x.strokeText(sub, 0, 40); x.fillStyle = '#e6e9f0'; x.fillText(sub, 0, 40);
        x.restore();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  $('fight').addEventListener('click', function () {
    if (!found) return;
    E.tick(state, now());
    var t = E.takeBattle(state, now()); // 배틀에 들어갈 때만 횟수를 쓴다
    if (!t.ok) { toast(REASON.limit); return; }
    var w = found; found = null;
    save();
    startBattle(w);
  });
  function gradeTag(g) { return g === 'normal' ? '' : ' (' + D.GRADE_NAMES[g] + ')'; }

  /* ---------- 배틀 ---------- */
  var battle = null, arena = $('arena'), ax = hires(arena);
  var CMD_NAMES = { attack: '공격', special: '필살기', guard: '방어' };
  var view = null; // 화면에 그리는 두 디지몬 (배틀이 끝나도 결과 화면에 남는다)
  var turn = null; // 지금 재생 중인 한 턴의 연출

  function startBattle(w) {
    E.tick(state, now());
    battle = E.startBattle(state, w);
    view = { me: battle.me, foe: w.id, php: 100, ehp: 100,
      grade: w.grade, intro: performance.now() };
    turn = null;
    $('pName').textContent = name(battle.me);
    $('eName').textContent = w.name + gradeTag(w.grade);
    $('blog').textContent = josa('야생 ' + w.name, '이', '가') + ' 나타났다!' + (battle.hungry ? ' (배가 고파 힘이 빠져 있다)' : '');
    $('cmds').hidden = false; $('battleDone').hidden = true;
    setCmds(false); // 시작 연출이 끝나면 켠다
    hpBars(); gauges();
    show('battle', true);
    requestAnimationFrame(arenaLoop);
  }
  function hpBars() {
    $('pHp').style.width = view.php + '%';
    $('eHp').style.width = view.ehp + '%';
  }
  // 필살기 게이지 (가득 차면 반짝인다)
  function gauges() {
    [['pGauge', battle ? battle.pGauge : 0], ['eGauge', battle ? battle.eGauge : 0]].forEach(function (g) {
      var el = $(g[0]);
      Array.prototype.forEach.call(el.children, function (pip, i) { pip.className = i < g[1] ? 'on' : ''; });
      el.className = 'spg' + (g[1] >= R.gaugeMax ? ' full' : '');
    });
  }

  /* ----- 배틀 연출 -----
   * 한 턴 = 내 행동 → 상대 행동. 공격은 상대 쪽으로 튀어나갔다 돌아오고, 필살기는 디지몬마다 정해진 연출(js/fx.js)을 쓴다.
   * 맞으면 깜빡이며 흔들리고, 머리 위로 피해 숫자가 떠오른다. 방어는 앞에 방패를 세운다.
   */
  var INTRO = { walk: 900, end: 1800 };
  var AW = arena.W, AH = arena.H; // 보스(레이드 128px)도 들어가게 크게 잡는다
  /* 한 턴의 시간표. 공격·방어는 늘 같고(맞는 순간 280ms, 돌아옴 460ms), 필살기는 그 디지몬 연출의 길이를 따른다.
   * 내 행동이 끝나고 140ms 뒤에 상대가 움직이고, 상대가 돌아온 뒤 440ms 쉬고 턴이 끝난다. */
  function turnTimes(r) {
    function len(cmd, id) {
      if (cmd !== 'special') return { hit: 280, back: 460 };
      var f = Fx.info(D.SPECIES[id].special);
      return { hit: f.hit, back: f.end };
    }
    var p = len(r.pCmd, view.me), e = len(r.eCmd, view.foe), eGo = p.back + 140;
    return { pGo: 0, pHit: p.hit, pBack: p.back, eGo: eGo, eHit: eGo + e.hit, eBack: eGo + e.back, end: eGo + e.back + 440 };
  }
  // 3x5 도트 글꼴 (피해 숫자용)
  var FONT = {
    0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'], 2: ['111', '001', '111', '100', '111'],
    3: ['111', '001', '111', '001', '111'], 4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '111', '001', '111'],
    6: ['111', '100', '111', '101', '111'], 7: ['111', '001', '010', '010', '010'], 8: ['111', '101', '111', '101', '111'],
    9: ['111', '101', '111', '001', '111'], M: ['10001', '11011', '10101', '10001', '10001'], I: ['111', '010', '010', '010', '111'],
    S: ['011', '100', '010', '001', '110'], '?': ['111', '001', '011', '000', '010'], '!': ['1', '1', '1', '0', '1'],
    V: ['101', '101', '101', '101', '010'], B: ['110', '101', '110', '101', '110'], O: ['111', '101', '101', '101', '111'],
    L: ['100', '100', '100', '100', '111'], E: ['111', '100', '110', '100', '111'], G: ['111', '100', '101', '101', '111'],
    N: ['1001', '1101', '1011', '1001', '1001'], D: ['110', '101', '101', '101', '110']
  };
  function textWidth(str, px) {
    var w = 0;
    for (var i = 0; i < str.length; i++) w += (FONT[str[i]][0].length + 1) * px;
    return w - px;
  }
  function pixelText(str, cx, y, px, color) {
    var x = Math.round(cx - textWidth(str, px) / 2);
    for (var i = 0; i < str.length; i++) {
      var g = FONT[str[i]];
      [['#1b1f17', 1], [color, 0]].forEach(function (pass) { // 테두리 먼저, 그 위에 글자
        ax.fillStyle = pass[0];
        g.forEach(function (row, ry) {
          for (var rx = 0; rx < row.length; rx++) if (row[rx] === '1') {
            if (pass[1]) {
              for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) ax.fillRect(x + rx * px + dx, y + ry * px + dy, px, px);
            } else ax.fillRect(x + rx * px, y + ry * px, px, px);
          }
        });
      });
      x += (g[0].length + 1) * px;
    }
  }
  function ease(t) { return t < 0 ? 0 : t > 1 ? 1 : 1 - (1 - t) * (1 - t); }
  // 튀어나간 정도 (0..1)
  function lunge(t, go, hit, back) {
    if (t < go || t >= back) return 0;
    return t < hit ? ease((t - go) / (hit - go)) : 1 - ease((t - hit) / (back - hit));
  }
  function burst(cx, cy, k, cols) { // 맞은 자리의 별 모양 불꽃
    var r = 4 + k * 10;
    for (var i = 0; i < 8; i++) {
      var a = i * Math.PI / 4, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      ax.fillStyle = cols[i % 2 ? 1 : 0]; ax.fillRect(Math.round(x) - 2, Math.round(y) - 2, 4, 4);
    }
    ax.fillStyle = cols[0]; ax.fillRect(cx - 3, cy - 3, 6, 6);
  }
  function shield(x, y, h, dir, hit) { // 방어: 앞쪽에 세운 도트 방패
    ax.fillStyle = hit ? '#ffffff' : 'rgba(120,200,255,.85)';
    ax.fillRect(x, y + 4, 3, h - 8);
    ax.fillRect(x + dir * 3, y, 3, 6); ax.fillRect(x + dir * 3, y + h - 6, 3, 6);
    ax.fillStyle = 'rgba(200,240,255,.9)'; ax.fillRect(x + (dir > 0 ? 0 : 1), y + 6, 2, 6);
  }

  // 내 디지몬 위에 같은 모양의 빨간 막을 덮는다 (폭주 연출)
  var rageCv = document.createElement('canvas');
  function rageTint(id, x, y, anim, frame, alpha) {
    var m = Sprite.measure(id); rageCv.width = m.w * PX; rageCv.height = m.h * PX; // 화면과 같은 해상도
    var c = rageCv.getContext('2d');
    c.setTransform(PX, 0, 0, PX, 0, 0); c.imageSmoothingEnabled = false; c.px = PX;
    c.clearRect(0, 0, m.w, m.h);
    Sprite.draw(c, id, 0, 0, 1, { flip: true, anim: anim, frame: frame });
    c.globalCompositeOperation = 'source-atop'; c.fillStyle = '#ff1e1e'; c.fillRect(0, 0, m.w, m.h);
    c.globalCompositeOperation = 'source-over';
    ax.globalAlpha = alpha; ax.drawImage(rageCv, x, y, m.w, m.h); ax.globalAlpha = 1;
  }

  function arenaLoop(ts) {
    if ($('battle').hidden || !view) return;
    drawArena(ts);
    requestAnimationFrame(arenaLoop);
  }
  function drawArena(ts) {
    if (!view) return;
    ts = ts || performance.now();
    ax.fillStyle = lcdColor; ax.fillRect(0, 0, AW, AH);
    ax.fillStyle = 'rgba(0,0,0,.05)'; ax.fillRect(0, AH - 8, AW, 8); // 바닥
    var a = view.me, b = view.foe, ma = Sprite.measure(a), mb = Sprite.measure(b);
    var px0 = 10, ex0 = AW - 10 - mb.w, floor = AH - 6;
    var gap = Math.max(0, ex0 - (px0 + ma.w)), reach = Math.min(gap - 4, 70);
    var idleF = Math.floor(ts / 420);
    var P = { x: px0, anim: 'idle', frame: idleF, hide: false }, Q = { x: ex0, anim: 'idle', frame: idleF, hide: false };
    var fx = [], shake = 0; // shake: 필살기가 화면을 흔드는 세기

    // 시작 연출: 양쪽에서 걸어 들어온 뒤 VS (보스·전설이면 경고 글자도)
    if (view.intro) {
      var it = ts - view.intro, w = Math.min(1, it / INTRO.walk); // 걸음은 일정한 속도로
      P.x = -ma.w + (px0 + ma.w) * w; Q.x = AW + (ex0 - AW) * w;
      if (it < INTRO.walk) { P.anim = Q.anim = 'walk'; P.frame = Q.frame = Math.floor(it / 120); }
      if (it >= INTRO.walk && it < INTRO.walk + 70) { ax.fillStyle = '#ffffff'; ax.fillRect(0, 0, AW, AH); }
      if (it >= INTRO.walk) {
        var k = Math.min(1, (it - INTRO.walk) / 160), size = Math.round(6 - 3 * k);
        fx.push(function () { pixelText('VS', AW / 2, AH / 2 - 8 - size * 2.5, size, '#ff9d3a'); });
        if (view.grade === 'boss' || view.grade === 'legend') {
          var on = Math.floor((it - INTRO.walk) / 140) % 2 === 0;
          if (on) fx.push(function () {
            pixelText(view.grade === 'boss' ? 'BOSS!' : 'LEGEND!', ex0 + mb.w / 2, Math.max(2, floor - mb.h - 14), 2,
              view.grade === 'boss' ? '#ff5f6d' : '#f5c242');
          });
        }
      }
      if (it >= INTRO.end) { view.intro = null; if (battle && !battle.over) setCmds(true); }
    }

    if (turn) {
      var t = ts - turn.t0, r = turn.r, T = turn.T;
      // 내 차례
      act(t, r.pCmd, r.pDmg, P, Q, 1, T.pGo, T.pHit, T.pBack, '#ffd23f');
      // 상대 차례
      act(t, r.eCmd, r.eDmg, Q, P, -1, T.eGo, T.eHit, T.eBack, '#ff5f6d');
      // 폭주해서 말을 안 들으면: 몸이 붉게 번쩍이며 좌우로 흔들린다 (뒤쪽에 흔들림 선)
      if (r.ignored && t < 700) {
        P.rage = t < 600 && Math.floor(t / 100) % 2 === 0 ? 0.55 : 0.25;
        P.x += Math.floor(t / 50) % 2 ? 3 : -3;
        fx.push(function () {
          ax.fillStyle = '#dc2828';
          for (var k = 0; k < 3; k++) ax.fillRect(Math.round(P.x) - 9, floor - ma.h + Math.round(ma.h * (0.3 + k * 0.22)), 6, 2);
        });
      }
      // HP 는 맞는 순간 줄인다
      // 방어의 반격은 상대가 때리는 순간에 들어간다
      if (t >= (r.pCmd === 'guard' ? T.eHit : T.pHit) && !turn.eDone) { turn.eDone = true; view.ehp = battle ? battle.ehp : turn.ehp; hpBars(); }
      if (t >= (r.eCmd === 'guard' ? T.pHit : T.eHit) && !turn.pDone) { turn.pDone = true; view.php = battle ? battle.php : turn.php; hpBars(); if (r.eDmg) vibrate(40); }
      if (t >= T.end) { var done = turn.done; turn = null; done(); }
    }

    function act(t, cmd, dmg, me, foe, dir, go, hit, back, numCol) {
      var mm = dir > 0 ? ma : mb, fm = dir > 0 ? mb : ma;
      var fy = floor - fm.h, cy = fy + fm.h / 2;
      if (cmd === 'guard') {
        // 방어는 자기 차례와 상관없이 턴 내내 방패를 든다. 공격을 막으면 그 순간 반격한다.
        var hT = dir > 0 ? T.eHit : T.pHit;
        var hitNow = t > hT && t < hT + 120;
        fx.push(function () { shield(dir > 0 ? me.x + mm.w + 2 : me.x - 5, floor - mm.h + 2, mm.h - 4, dir, hitNow); });
        if (dmg && t >= hT && t < hT + 260) {
          var ce = (t - hT) / 260;
          foe.x += (Math.floor(t / 40) % 2 ? 2 : -2);
          foe.hide = Math.floor(t / 70) % 2 === 1;
          if (ce < 0.6) fx.push(function () { burst(Math.round(foe.x + fm.w / 2), Math.round(cy), ce, ['#c8f0ff', '#78c8ff']); });
        }
        if (dmg && t >= hT && t < hT + 620) {
          var cu = (t - hT) / 620;
          fx.push(function () {
            ax.globalAlpha = cu < 0.7 ? 1 : 1 - (cu - 0.7) / 0.3;
            pixelText(String(dmg), foe.x + fm.w / 2, Math.max(2, fy - 12 - cu * 14), 2, '#78c8ff');
            ax.globalAlpha = 1;
          });
        }
        return;
      }
      var k = lunge(t, go, hit, back);
      if (cmd === 'attack') {
        me.x += dir * reach * k;
        if (t >= go && t < back) { me.anim = t < hit ? 'run' : 'attack'; me.frame = Math.floor(t / 90); }
      } else if (t >= go && t < back) { // 필살기: 그 디지몬의 연출. 쓰는 쪽이 왼쪽에 있다고 보고 그리고, 상대가 쓰면 뒤집는다
        var type = D.SPECIES[dir > 0 ? a : b].special, tl = t - go;
        var S = Fx.stage(type, tl, { W: AW, H: AH, floor: floor, aw: mm.w, ah: mm.h, ew: fm.w, eh: fm.h,
          ax0: dir > 0 ? px0 : AW - ex0 - mb.w, ex: dir > 0 ? ex0 : AW - px0 - ma.w, tint: D.SPECIES[dir > 0 ? a : b].specialTint });
        me.x += dir * S.off;
        foe.x += dir * Fx.push(type, tl);
        shake = Math.max(shake, Fx.shake(type, tl));
        if (t < hit + 120) { me.anim = Fx.runs(type) && t < hit ? 'run' : 'attack'; me.frame = Math.floor(tl / 120); }
        fx.push(function () { Fx.draw(ax, type, tl, S, dir); });
      }
      // 맞는 순간
      if (t >= hit && t < hit + 260) {
        var e = (t - hit) / 260;
        if (dmg) {
          foe.x += (Math.floor(t / 40) % 2 ? 2 : -2) + dir * 3 * (1 - e);
          foe.hide = Math.floor(t / 70) % 2 === 1;
          foe.anim = 'idle';
          if (e < 0.6 && cmd !== 'special') fx.push(function () { burst(Math.round(foe.x + fm.w / 2), Math.round(cy), e, ['#ffffff', '#ffd23f']); });
        }
      }
      // 피해 숫자는 머리 위로 떠오르며 사라진다
      if (t >= hit && t < hit + 620) {
        var u = (t - hit) / 620, big = cmd === 'special' && dmg;
        fx.push(function () {
          ax.globalAlpha = u < 0.7 ? 1 : 1 - (u - 0.7) / 0.3;
          pixelText(dmg ? String(dmg) : 'MISS', foe.x + fm.w / 2, Math.max(2, fy - 12 - u * 14), big ? 3 : 2, dmg ? (big ? '#ffffff' : numCol) : '#93a0b4');
          ax.globalAlpha = 1;
        });
      }
    }

    ax.save();
    if (shake) ax.translate((Math.random() - .5) * 2 * shake, (Math.random() - .5) * 2 * shake);
    // 내 디지몬은 왼쪽에서 오른쪽을 본다 (그림은 왼쪽을 보므로 뒤집는다)
    if (!P.hide) {
      Sprite.draw(ax, a, Math.round(P.x), floor - ma.h, 1, { flip: true, anim: P.anim, frame: P.frame });
      if (P.rage) rageTint(a, Math.round(P.x), floor - ma.h, P.anim, P.frame, P.rage);
    }
    if (!Q.hide) Sprite.draw(ax, b, Math.round(Q.x), floor - mb.h, 1, { anim: Q.anim, frame: Q.frame });
    fx.forEach(function (f) { f(); });
    ax.restore();
  }
  function setCmds(on) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-cmd]'), function (b) {
      // 필살기는 게이지가 가득 찼을 때만
      b.disabled = !on || (b.getAttribute('data-cmd') === 'special' && !(battle && E.canSpecial(battle)));
    });
  }
  var EVENT_TEXT = { counter: '반격!', break: '가드 브레이크!', cut: '필살기를 끊었다!' };
  // 상대 수에 눌렸을 때도 적어 준다 (필살기가 공격에 끊기면 약해지고, 공격이 방어에 막히면 조금만 들어간다)
  var HURT_TEXT = { special: { attack: '(끊겨서 약해짐)' }, attack: { guard: '(막혀서 조금만)' } };
  function cmdLine(who, cmd, dmg, ev, other) {
    var hurt = HURT_TEXT[cmd] && HURT_TEXT[cmd][other];
    return who + ' ' + CMD_NAMES[cmd] + (ev ? ' ' + EVENT_TEXT[ev] : '') + (hurt ? ' ' + hurt : '') +
      (dmg ? ' → ' + dmg : cmd === 'guard' ? '' : ' → 막힘');
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-cmd]'), function (btn) {
    btn.addEventListener('click', function () {
      if (!battle || battle.over || turn) return;
      var r = E.battleTurn(battle, btn.getAttribute('data-cmd'));
      var me = name(battle.me), en = battle.wild.name, lines = [];
      if (r.ignored) lines.push(josa(me, '이', '가') + ' 폭주해서 말을 듣지 않는다!');
      lines.push(cmdLine(me, r.pCmd, r.pDmg, r.pEvent, r.eCmd));
      lines.push(cmdLine(en, r.eCmd, r.eDmg, r.eEvent, r.pCmd));
      if (!battle.over && battle.eGauge >= R.gaugeMax) lines.push(josa(en, '이', '가') + ' 기를 모으고 있다!');
      $('blog').textContent = lines.join(' · ');
      setCmds(false);
      turn = {
        t0: performance.now(), r: r, T: turnTimes(r), php: battle.php, ehp: battle.ehp,
        done: function () { gauges(); if (battle && battle.over) finishBattle(false); else setCmds(true); }
      };
    });
  });

  function finishBattle(fled) {
    var b = battle;
    if (fled) { b.over = true; b.won = false; }
    E.tick(state, now());
    var r = E.endBattle(state, b, now());
    battle = fled ? null : battle;
    save();
    if (fled) { toast('도망쳤어요. 패배로 기록돼요'); return; }
    var text = r.won ? '승리! ' + josa(b.wild.name, '이', '가') + ' 도감에 등록됐어요' : '패배… 다음엔 이길 거예요';
    if (r.reward === 'chip') text += ' · 디지 칩을 얻었어요!';
    else if (r.reward) text += ' · ' + josa(D.RULE_HINTS[r.reward], '을', '를') + ' 얻었어요!';
    if (r.floppy) text += ' · 리셋 플로피를 얻었어요! (케어 실수 1 감소)';
    if (r.injured) text += ' · 다쳤어요! 💊 약을 주세요';
    $('blog').textContent = text;
    $('cmds').hidden = true; $('battleDone').hidden = false;
    vibrate(r.won ? [40, 60, 40] : 120);
    battle = null;
  }

  /* ---------- 도감 ----------
   * 칸은 세 가지: 키웠거나 이긴 디지몬(그림), 만나기만 한 디지몬(실루엣 + 이름), 모르는 디지몬(???)
   * 칸을 누르면 진화 전후와 조건을 보여 준다.
   */
  function lineSpecies(k) {
    var L = D.LINES[k], seen = {}, out = [], q = [L.baby1, L.baby2, L.child];
    while (q.length) {
      var id = q.shift();
      if (seen[id]) continue;
      seen[id] = 1; out.push(id);
      (L.evo[id] || []).forEach(function (e) { q.push(e[1]); });
      if (L.special && L.special[id]) q.push(L.special[id].to);
      if (L.armor && L.armor[id]) D.DIGIMENTALS.forEach(function (d) { if (L.armor[id][d]) q.push(L.armor[id][d]); });
    }
    return out.sort(function (a, b) { return E.STAGE_IDX[D.SPECIES[a].stage] - E.STAGE_IDX[D.SPECIES[b].stage]; });
  }
  function dexSections() {
    var secs = [], used = {};
    function add(title, ids) {
      ids = ids.filter(function (id) { if (used[id]) return false; used[id] = 1; return true; });
      if (ids.length) secs.push({ title: title, ids: ids });
    }
    var anyLine = ['sukamon', 'etemon', 'metaletemon']; // 어느 라인에서든 나와서 따로 묶는다
    // 라인끼리는 겹쳐도 각 라인에 다 보여 준다 (오메가몬은 아구몬·파피몬 라인 둘 다에)
    var inLine = {};
    D.LINE_ORDER.forEach(function (k) {
      var ids = lineSpecies(k).filter(function (id) { return anyLine.indexOf(id) < 0; });
      ids.forEach(function (id) { inLine[id] = 1; });
      secs.push({ title: D.LINES[k].name + ' 라인', ids: ids });
    });
    Object.keys(inLine).forEach(function (id) { used[id] = 1; });
    add('어느 라인이든 (똥 방치)', anyLine);
    ['child', 'adult', 'perfect', 'ultimate'].forEach(function (st) {
      var ids = [];
      Object.keys(D.WILD[st]).forEach(function (a) { ids = ids.concat(D.WILD[st][a]); });
      add('야생 ' + D.STAGE_NAMES[st], ids);
    });
    add('보스', D.BOSSES.perfect.concat(D.BOSSES.ultimate));
    add('전설', D.LEGENDS);
    return secs;
  }
  function known(id) { var e = state.meta.dex[id]; return !!(e && (e.raised || e.beaten)); }
  function met(id) { return !!state.meta.dex[id]; }
  function renderDex() {
    var body = $('dexBody'), seen = {}, total = 0, have = 0, top0 = body.scrollTop;
    body.innerHTML = '';
    dexSections().forEach(function (sec) {
      var div = document.createElement('div'); div.className = 'dex-sec';
      var h = document.createElement('h3'), n = sec.ids.filter(known).length;
      h.textContent = sec.title + ' · ' + n + '/' + sec.ids.length;
      div.appendChild(h);
      var grid = document.createElement('div'); grid.className = 'dex-grid';
      sec.ids.forEach(function (id) {
        var got = known(id);
        if (!seen[id]) { seen[id] = 1; total++; if (got) have++; } // 두 라인에 나오는 디지몬은 한 번만 센다
        var cell = document.createElement('button'); cell.type = 'button';
        cell.className = 'dex-cell' + (got ? '' : ' no');
        cell.appendChild(Sprite.canvas(id, 48, { silhouette: !got }));
        var s = document.createElement('span');
        s.textContent = got || met(id) ? name(id) : '???';
        cell.appendChild(s); grid.appendChild(cell);
        cell.addEventListener('click', function () { openDexCard(id); });
      });
      div.appendChild(grid); body.appendChild(div);
    });
    $('dexCount').textContent = have + ' / ' + total;
    body.scrollTop = top0;
  }

  /* 도감 칸의 움직임 보기: 키웠거나 이긴 디지몬만. 동작을 하나씩 돌려 보여 주고, 누르면 그 동작만 */
  var MOVES = [['idle', '대기'], ['walk', '걷기'], ['run', '달리기'], ['train', '훈련'],
    ['happy', '기쁨'], ['attack', '공격'], ['eat', '먹기'], ['sleep', '잠']];
  var dexAnim = null;
  function pixelZ(x, zx, zy, n) { // n×n 칸짜리 Z
    x.fillRect(zx, zy, n, 1); x.fillRect(zx, zy + n - 1, n, 1);
    for (var k = 1; k < n - 1; k++) x.fillRect(zx + n - 1 - k, zy + k, 1, 1);
  }
  function stopDexAnim() { if (dexAnim) { clearInterval(dexAnim.timer); dexAnim = null; } }
  function startDexAnim(id) {
    stopDexAnim();
    var moves = MOVES.filter(function (mv) { return !SHEETS[id] || Sprite.has(id, mv[0]); });
    var box = $('dcAnims'), c = $('dcStage'), x = hires(c);
    var m = Sprite.measure(id), FLOOR = 68;
    var sc = Math.min(1, (FLOOR - 4) / m.h, (c.W - 8) / m.w);
    var a = dexAnim = { id: id, auto: true, i: 0, t: 0, pos: (c.W - m.w * sc) / 2, dir: -1 };
    box.innerHTML = '';
    function chip(label, on, fn) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      if (on) b.className = 'on';
      b.addEventListener('click', fn); box.appendChild(b); return b;
    }
    function paintChips() {
      Array.prototype.forEach.call(box.children, function (b, k) {
        b.className = (k === 0 ? a.auto : !a.auto && a.i === k - 1) ? 'on' : '';
      });
    }
    chip('자동', true, function () { a.auto = true; a.t = 0; paintChips(); });
    moves.forEach(function (mv, k) {
      chip(mv[1], false, function () { a.auto = false; a.i = k; a.t = 0; a.pos = (c.W - m.w * sc) / 2; paintChips(); });
    });
    var TICK = 125;
    function advance() {
      a.t++;
      if (a.auto && a.t >= 24) { a.t = 0; a.i = (a.i + 1) % moves.length; a.pos = (c.W - m.w * sc) / 2; paintChips(); }
      var mv = moves[a.i][0];
      if (mv === 'walk' || mv === 'run') { // 좌우로 오가며 걷는다. 시트는 왼쪽을 본다
        a.pos += a.dir * (mv === 'run' ? 2 : 1);
        var maxX = c.W - m.w * sc - 4;
        if (a.pos <= 4) { a.pos = 4; a.dir = 1; }
        if (a.pos >= maxX) { a.pos = maxX; a.dir = -1; }
      }
    }
    function paint() {
      var mv = moves[a.i][0], fast = mv === 'run' || mv === 'attack';
      var frame = Math.floor(a.t / (fast ? 2 : 4));
      x.fillStyle = lcdColor; x.fillRect(0, 0, c.W, c.H);
      x.fillStyle = lcdInk; x.globalAlpha = 0.25; x.fillRect(0, FLOOR, c.W, 1); x.globalAlpha = 1;
      Sprite.draw(x, id, Math.round(a.pos), FLOOR - Math.round(m.h * sc), sc,
        { anim: mv, frame: frame, flip: (mv === 'walk' || mv === 'run') && a.dir > 0 });
      if (mv === 'sleep') { // 잠: 도트 z 가 떠오른다
        x.fillStyle = lcdInk;
        var zx = Math.round(a.pos + m.w * sc - 8), zy = Math.round(FLOOR - m.h * sc - 6 - (a.t % 8) / 2);
        pixelZ(x, zx, zy, 3); if (a.t % 8 > 3) pixelZ(x, zx + 6, zy - 6, 4);
      }
    }
    paint(); // 열자마자 그린다 (안 그러면 첫 틱까지 앞서 본 디지몬이 남아 있다)
    a.timer = setInterval(function () {
      if (dexAnim !== a) return;
      advance(); paint();
    }, TICK);
    a.repaint = paint;
  }

  function openDexCard(id) {
    var S = D.SPECIES[id], e = state.meta.dex[id], got = known(id);
    picture($('dcPic'), id, { silhouette: !got, anim: 'idle' });
    $('dcMove').hidden = !got;
    if (got) startDexAnim(id); else stopDexAnim();
    var nm = $('dcName');
    nm.textContent = got || e ? S.name : '???';
    if (S.boss || S.legend) {
      var g = document.createElement('span');
      g.className = 'grade ' + (S.boss ? 'boss' : 'legend'); g.textContent = S.boss ? '보스' : '전설';
      nm.appendChild(g);
    }
    $('dcInfo').textContent = D.STAGE_NAMES[S.stage] + ' · ' + D.ATTR_NAMES[S.attr];

    var box = $('dcEvo');
    box.innerHTML = '';
    function section(title, rows) {
      if (!rows.length) return;
      var h = document.createElement('h4'); h.textContent = title; box.appendChild(h);
      rows.forEach(function (r) {
        var d = document.createElement('div'); d.className = 'evo-row';
        var b = document.createElement('b'); b.textContent = known(r[0]) || met(r[0]) ? name(r[0]) : '???';
        var sp = document.createElement('span'); sp.textContent = r[1];
        d.appendChild(b); d.appendChild(sp); box.appendChild(d);
      });
    }
    var from = [], to = [];
    D.LINE_ORDER.forEach(function (k) {
      var L = D.LINES[k], babies = [L.baby1, L.baby2, L.child];
      var bi = babies.indexOf(id);
      if (bi > 0) from.push([babies[bi - 1], '시간이 지나면']);
      if (bi >= 0 && bi < 2) to.push([babies[bi + 1], '시간이 지나면 (' + R.stageHours[D.SPECIES[id].stage] + '시간)']);
      Object.keys(L.evo).forEach(function (f) {
        L.evo[f].forEach(function (x) {
          if (x[1] === id) from.push([f, D.RULE_HINTS[x[0]]]);
          if (f === id) to.push([x[1], D.RULE_HINTS[x[0]]]);
        });
      });
      Object.keys(L.armor || {}).forEach(function (f) {
        D.DIGIMENTALS.forEach(function (dk) {
          var t = L.armor[f][dk];
          if (!t) return;
          if (t === id) from.push([f, D.RULE_HINTS[dk] + ' (아머진화)']);
          if (f === id) to.push([t, D.RULE_HINTS[dk] + ' · 아머진화 (디지멘탈이 있어야만)']);
        });
      });
      Object.keys(L.special || {}).forEach(function (f) {
        var x = L.special[f];
        if (x.to === id) from.push([f, D.RULE_HINTS[x.rule]]);
        if (f === id) to.push([x.to, D.RULE_HINTS[x.rule]]);
      });
    });
    var dedupe = function (rows) {
      var k = {}; return rows.filter(function (r) { var key = r[0] + r[1]; if (k[key]) return false; k[key] = 1; return true; });
    };
    section('진화 전', dedupe(from));
    section('진화 후', dedupe(to));
    if (!from.length && !to.length) {
      var where = S.legend ? '궁극체로 스캔하면 아주 드물게 (' + Math.round(R.stageOdds.ultimate.ultimate * R.gradeOdds.ultimate.legend * 1000) / 10 + '%)' : S.boss
        ? D.STAGE_NAMES[S.stage] + ' 상대 중 ' + Math.round(R.gradeOdds[S.stage].boss * 100) + '% 확률로'
        : D.STAGE_NAMES[S.stage] + ' 상대로 바코드 배틀에서';
      section('만나는 곳', [[id, where]]);
    }
    show('dexCard');
  }


  /* ---------- 정보 ---------- */
  function table(rows) {
    var t = document.createElement('table'); t.className = 'kv';
    rows.forEach(function (r) {
      var tr = document.createElement('tr'), th = document.createElement('th'), td = document.createElement('td');
      th.textContent = r[0]; td.textContent = r[1];
      tr.appendChild(th); tr.appendChild(td); t.appendChild(tr);
    });
    return t;
  }
  function heading(text) { var h = document.createElement('p'); h.className = 'info-h'; h.textContent = text; return h; }

  function renderInfo() {
    var body = $('infoBody'), mon = state.mon, t = now(), c = mon.c;
    body.innerHTML = '';
    if (DEV) {
      body.appendChild(heading('시험용 시간 건너뛰기'));
      var dev = document.createElement('div'); dev.className = 'dev';
      [['+15분', 15 * M], ['+1시간', H], ['+6시간', 6 * H], ['+1일', 24 * H]].forEach(function (o) {
        var b = document.createElement('button'); b.className = 'btn'; b.textContent = o[0];
        b.addEventListener('click', function () {
          state.meta.offset = (state.meta.offset || 0) + o[1];
          E.tick(state, now()); save(); renderInfo(); drainEvents();
        });
        dev.appendChild(b);
      });
      body.appendChild(dev);
    }
    var S = D.SPECIES[E.form(mon)];
    body.appendChild(heading('지금'));
    body.appendChild(table([
      ['디지몬', S.name + ' (' + D.LINES[mon.line].name + ' 라인)'],
      ['단계 · 속성', (S.armor ? '아머체' : D.STAGE_NAMES[mon.stage]) + ' · ' + D.ATTR_NAMES[S.attr]],
      ['나이', dur(t - mon.born)],
      ['다음 진화', mon.stageEnd ? dur(mon.stageEnd - t) + ' 뒤' : '없음'],
      ['전투력', noPower(mon) ? '- (성장기부터)' : powerText(mon)],
      ['훈련 레벨', trainText(mon)]
    ]));
    body.appendChild(heading('이 단계에서 쌓인 값 (진화 판정에 쓰여요)'));
    body.appendChild(table([
      ['케어 실수', c.mistakes], ['훈련 성공', c.training], ['과식', c.overfeed],
      ['위생 실수', c.hygiene], ['수면 방해', c.sleep],
      ['배틀', c.battles + '전 ' + c.wins + '승 ' + c.losses + '패' +
        (c.battles ? ' (승률 ' + Math.round(E.winRate(c) * 100) + '%)' : '')],
      ['훈련 퍼펙트', c.perfects || 0], ['최다 연패', c.maxStreak], ['보스 격파', c.bossWins + ' (서로 다른 ' + (c.bossBeaten || []).length + '종)'], ['배고픈 채 배틀', c.hungryBattles]
    ].concat(BATTLE_MIN[mon.stage] ? [['진화에 필요한 배틀', Math.min(c.battles, BATTLE_MIN[mon.stage]) + ' / ' + BATTLE_MIN[mon.stage] + '번' +
      (c.battles >= BATTLE_MIN[mon.stage] ? ' (충족)' : '')]] : [])));
    var it = state.meta.items;
    body.appendChild(heading('아이템 (모든 디지몬이 함께 써요)'));
    body.appendChild(table(D.DIGIMENTALS.map(function (k) {
      return [D.RULE_HINTS[k], it[k] ? '있음' : '없음'];
    }).concat([['디지 칩', it.chip + '개 (진화 시간 10% 단축)'],
      ['리셋 플로피', (it.floppy || 0) + '개 / 최대 ' + R.floppyMax + ' (케어 실수 1 감소)']])));
    if (state.meta.history.length) {
      body.appendChild(heading('지난 디지몬'));
      body.appendChild(table(state.meta.history.map(function (h) {
        return [name(h.species), D.LINES[h.line].name + ' 라인 · ' + dur(h.died - h.born) + (h.how === 'released' ? ' · 떠나보냄' : '')];
      })));
    }
  }

  /* ---------- 진화·사건 ---------- */
  var queue = [], evoOpen = false;
  var KIND = {
    normal: '진화!', mid: '진화!', bad: '진화…?', dark: '폭주 진화!', purify: '정화 진화!', hidden: '숨은 진화!',
    jogress: '조그레스 진화!', mode: '모드 체인지!', armor: '아머진화!', hatch: '부화!'
  };
  var NOTE = {
    dark: '돌보는 방식이 진화를 비틀었어요',
    purify: '어둠을 털어내고 정상 루트로 돌아왔어요',
    hidden: '조건을 넘치게 채워서 숨은 진화가 열렸어요',
    bad: '돌보기가 많이 서툴렀어요',
    jogress: '두 영웅의 힘이 하나가 됐어요',
    mode: '보스를 이겨 낸 힘으로 모습이 바뀌었어요',
    armor: '아머체로 진화했어요. 다음 진화는 디지멘탈로만 해요',
    hatch: '디지타마에서 깨어났어요. 잘 돌봐 주세요!'
  };
  function drainEvents() {
    var evs = state.events.splice(0);
    if (!evs.length) return;
    var t = now(), mistakes = 0, recentCall = false;
    evs.forEach(function (e) {
      if (e.type === 'evolve' || e.type === 'death') queue.push(e);
      else if (e.type === 'fail') queue.push(e);
      else if (e.type === 'armorEnd') toast('아머진화가 풀렸어요');
      else if (e.type === 'sick' && e.why === 'poop') toast('똥이 너무 쌓여서 병에 걸렸어요! 💊 약을 주세요');
      else if (e.type === 'mistake' && e.kind !== 'wake') mistakes++;
      else if (e.type === 'call' && t - e.t < 2 * M) recentCall = true;
    });
    if (recentCall) vibrate([80, 60, 80]);
    if (mistakes) toast(mistakes > 1 ? '자리를 비운 사이 실수가 ' + mistakes + '번 쌓였어요' : '돌보기 실수가 1번 쌓였어요');
    save();
    nextEvent();
  }
  function nextEvent() {
    if (evoOpen || !queue.length) return;
    var e = queue.shift();
    if (e.type === 'death') { showDead(); return; }
    evoOpen = true;
    var sec = $('evo'), id = e.to;
    picture($('evoPic'), id, { even: true, anim: e.type === 'fail' ? 'idle' : 'happy' });
    if (e.type === 'fail') {
      $('evoKind').textContent = '진화 실패';
      $('evoName').textContent = josa(name(id), '은', '는') + ' 그대로예요';
      $('evoNote').textContent = e.delay ? '조건이 모자랐어요. 다음 판정이 하루 늦어져요' : '조건이 모자랐어요. 다음 판정까지 다시 키워 봐요';
    } else {
      $('evoKind').textContent = KIND[e.kind] || '진화!';
      $('evoName').textContent = name(e.from) + ' → ' + name(id);
      var note = e.kind === 'armor' && !(D.LINES.veemon.armor || {})[e.to] ? '아머진화의 끝까지 왔어요' : NOTE[e.kind] || '';
      if (D.ENDING[id]) note = (note ? note + ' · ' : '') + D.ENDING_NAMES[D.ENDING[id]];
      $('evoNote').textContent = note;
      sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash');
      vibrate([60, 40, 60, 40, 160]);
    }
    sec.hidden = false;
  }
  $('evoOk').addEventListener('click', function () {
    $('evo').hidden = true; evoOpen = false;
    render(); nextEvent();
  });

  function showDead() {
    var mon = state.mon;
    $('home').hidden = true;
    picture($('deadPic'), mon.species, { even: true, dark: true, anim: 'sleep' });
    $('deadName').textContent = josa(name(mon.species), '이', '가') + ' 디지타마로 돌아갔어요';
    $('deadNote').textContent = dur((mon.deathAt || mon.lastTick) - mon.born) + ' 동안 함께했어요. 도감, 아이템, 보관함의 디지몬은 그대로 남아요.';
    $('dead').hidden = false;
  }
  $('newEgg').addEventListener('click', function () {
    state.mon = null; state.events = []; choosing = false; save();
    $('dead').hidden = true; queue = []; render();
  });

  /* ---------- 시작 ---------- */
  function loop() {
    if (state.mon && !state.mon.dead) {
      E.tick(state, now());
      drainEvents();
      if (!stack.length && !evoOpen) render();
      save();
    }
  }
  E.tick(state, now());
  render();
  drainEvents();
  save();
  setInterval(loop, 5000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) loop(); });
  requestAnimationFrame(drawLcd);
  // 시트를 처음 불러오면 그 그림이 들어간 화면을 다시 그린다
  Sprite.onload(function () {
    if (stack.indexOf('dex') >= 0) renderDex();
    if (top() === 'box') renderBox();
    if (!stack.length && !$('eggs').hidden) renderEggs();
    pictures.forEach(function (p) { picture(p[0], p[1], p[2]); });
    if (dexAnim && dexAnim.repaint) dexAnim.repaint();
  });

  // 안드로이드 앱(APK) 안에서는 파일이 이미 기기에 있어서 오프라인 캐시가 필요 없다
  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0 && !/DigitamaApp/.test(navigator.userAgent)) {
    navigator.serviceWorker.register('sw.js').catch(function () { });
  }
})();
