/* ============================================================
   🔠 하핑 글씨 설정 — 글씨체 4종 · 크기 4단계 (7개 앱 공용 로더)
   비서실에서 고르면 폰에 저장(localStorage) + 가족 앱 DB(잎 경로)에 남아
   같은 폰의 7개 앱이 같이 바뀝니다. 기존 데이터는 건드리지 않습니다.
   ============================================================ */
(function () {
  if (window.HapingFont) return;

  var LS = 'haping_font_pref';
  var DB = 'https://family-dashboard-782e7-default-rtdb.asia-southeast1.firebasedatabase.app';
  var DB_PATH = 'homes/6013b071e038aa90/settings/font';   /* 새 잎 경로만 사용 */
  var KYOBO_SRC = "url('fonts/KyoboHandwriting2019.woff') format('woff')," +
    "url('https://laima0213-web.github.io/haping-office/fonts/KyoboHandwriting2019.woff') format('woff')";

  var FONTS = [
    { key: 'kyobo2019', name: '교보손글씨 2019', note: '차분하고 단정한 손글씨', face: 'KyoboHandwriting2019', base: 94, src: KYOBO_SRC },
    { key: 'ryuttung', name: '온글잎 류뚱체', note: '큼직하고 시원한 손글씨', face: 'Ownglyph_ryuttung-Rg', base: 104,
      src: "url('https://fastly.jsdelivr.net/gh/projectnoonnu/2405-2@1.0/Ownglyph_ryuttung-Rg.woff2') format('woff2')" },
    { key: 'meetme', name: '온글잎 밑미체', note: '아기자기 · 톡톡 튀는 글씨', face: 'Ownglyph_meetme-Rg', base: 106,
      src: "url('https://fastly.jsdelivr.net/gh/projectnoonnu/noonfonts_2402_1@1.0/Ownglyph_meetme-Rg.woff2') format('woff2')" },
    { key: 'seoyun', name: '이서윤체', note: '다꾸감성 · 귀엽고 순한 손글씨', face: 'LeeSeoyun', base: 91,
      src: "url('https://fastly.jsdelivr.net/gh/projectnoonnu/noonfonts_2202-2@1.0/LeeSeoyun.woff') format('woff')" }
  ];
  var SCALES = [90, 100, 110, 120];
  var DEFAULT = { family: 'kyobo2019', scale: 100 };
  var listeners = [];
  var current = null;

  function byKey(k) {
    for (var i = 0; i < FONTS.length; i++) if (FONTS[i].key === k) return FONTS[i];
    return FONTS[0];
  }
  function norm(p) {
    p = p || {};
    var f = byKey(p.family);
    var s = Number(p.scale);
    if (SCALES.indexOf(s) < 0) s = Math.min(120, Math.max(90, s || 100));
    return { family: f.key, scale: s };
  }
  function load() {
    try {
      var raw = localStorage.getItem(LS);
      if (raw) return norm(JSON.parse(raw));
    } catch (e) {}
    return norm(DEFAULT);
  }
  function save(p, quiet) {
    try { localStorage.setItem(LS, JSON.stringify({ family: p.family, scale: p.scale, at: Date.now() })); } catch (e) {}
    if (!quiet) pushRemote(p);
  }

  /* 앱마다 지금 쓰던 교보 크기(window.HAPING_FONT_KY)에 맞춰 다른 글씨체도 같은 느낌으로 */
  function sizeAdjust(f, scale) {
    var ky = Number(window.HAPING_FONT_KY) || 94;
    var v = f.base * (ky / 94) * (scale / 100);
    return Math.round(v * 10) / 10;
  }

  function cssFor(p) {
    var sel = byKey(p.family);
    var faces = '';
    /* 미리보기 카드용 — 4종을 각자의 기준 크기로 미리 선언 */
    for (var i = 0; i < FONTS.length; i++) {
      var f = FONTS[i];
      faces += "@font-face{font-family:'" + f.face + "';src:" + f.src +
        ";font-weight:normal;font-style:normal;font-display:swap;size-adjust:" + sizeAdjust(f, 100) + "%;}";
    }
    /* 실제 화면용 — 고른 글씨체를 고른 크기로 */
    faces += "@font-face{font-family:'HPFont';src:" + sel.src +
      ";font-weight:normal;font-style:normal;font-display:swap;size-adjust:" + sizeAdjust(sel, p.scale) + "%;}";
    var rule = "html,body{font-family:'HPFont','Jua','Noto Sans KR',sans-serif !important}" +
      "body *{font-family:'HPFont','Jua','Noto Sans KR',sans-serif !important}" +
      /* 글씨체 미리보기 카드처럼 앱 글씨를 따르지 않는 부분 */
      "body *[data-hp-keep]{font-family:var(--hp-keep,'HPFont','Jua',sans-serif) !important}";
    return faces + rule;
  }

  function apply(p) {
    p = norm(p);
    current = p;
    var el = document.getElementById('hpFontStyle');
    if (!el) {
      el = document.createElement('style');
      el.id = 'hpFontStyle';
    }
    el.textContent = cssFor(p);
    /* 항상 문서 맨 끝에 두어 앱 자체 규칙보다 나중에 적용되게 */
    (document.body || document.documentElement).appendChild(el);
    try {
      document.documentElement.setAttribute('data-hp-font', p.family + '-' + p.scale);
    } catch (e) {}
  }

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](current); } catch (e) {}
    }
  }

  function broadcast(p) {
    var msg = { type: 'haping-font', family: p.family, scale: p.scale };
    try { if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*'); } catch (e) {}
    try {
      for (var i = 0; i < window.frames.length; i++) window.frames[i].postMessage(msg, '*');
    } catch (e) {}
  }

  /* 가족 앱 DB(잎 경로)에 남기고, 다른 기기에서 바꾼 값이 있으면 따라가기 */
  function authUser() {
    try {
      if (!window.firebase || !firebase.auth) return null;
      return firebase.auth().currentUser || null;
    } catch (e) { return null; }
  }
  function pushRemote(p) {
    var u = authUser();
    if (!u || !u.getIdToken) return;
    u.getIdToken().then(function (t) {
      if (!t) return;
      return fetch(DB + '/' + DB_PATH + '.json?auth=' + encodeURIComponent(t), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ family: p.family, scale: p.scale, at: Date.now() })
      });
    }).catch(function () {});
  }
  function pullRemote() {
    var u = authUser();
    if (!u || !u.getIdToken) return;
    u.getIdToken().then(function (t) {
      if (!t) return;
      return fetch(DB + '/' + DB_PATH + '.json?auth=' + encodeURIComponent(t)).then(function (r) {
        return r.ok ? r.json() : null;
      }).then(function (d) {
        if (!d || !d.family) return;
        var local = load();
        var localAt = 0;
        try { localAt = (JSON.parse(localStorage.getItem(LS)) || {}).at || 0; } catch (e) {}
        if ((d.at || 0) <= localAt) return;
        var p = norm(d);
        save(p, true);
        apply(p);
        notify();
      });
    }).catch(function () {});
  }

  var api = {
    FONTS: FONTS,
    SCALES: SCALES,
    DEFAULT: DEFAULT,
    font: byKey,
    get: function () { return norm(current || load()); },
    set: function (family, scale) {
      var p = norm({ family: family, scale: scale });
      var same = current && current.family === p.family && current.scale === p.scale;
      save(p);
      apply(p);
      broadcast(p);
      if (!same) notify();
      return p;
    },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    refresh: function () { apply(load()); notify(); }
  };
  window.HapingFont = api;

  /* 시작 — 저장된 값으로 바로 */
  apply(load());

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { apply(current); });
  }
  /* 다른 탭·iframe(같은 폰의 다른 앱)에서 바꾸면 바로 따라오기 */
  window.addEventListener('storage', function (e) {
    if (e.key !== LS) return;
    apply(load());
    notify();
  });
  window.addEventListener('message', function (e) {
    if (!e.data || e.data.type !== 'haping-font') return;
    try { if (e.origin && new URL(e.origin).host !== location.host) return; } catch (x) { return; }
    var p = norm({ family: e.data.family, scale: e.data.scale });
    if (current && current.family === p.family && current.scale === p.scale) return;
    /* 받은 쪽은 다시 알리거나 DB에 올리지 않고 조용히 따라만 감 (메시지가 빙빙 돌지 않게) */
    save(p, true);
    apply(p);
    notify();
  });
  /* 앱을 다시 열 때 저장값 재확인 + 가족 DB에서 다른 기기 설정 확인 */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') { apply(load()); notify(); pullRemote(); }
  });
  if (document.readyState === 'complete') setTimeout(pullRemote, 1200);
  else window.addEventListener('load', function () { setTimeout(pullRemote, 1200); });
})();
