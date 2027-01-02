/* ============================================================
   app.js — 우리집 가계부 (PWA)
   ------------------------------------------------------------
   · 이 파일은 **공개 저장소에 올라가는 코드**입니다.
     개인 거래내역·이메일·비밀번호·PIN 평문은 절대 넣지 않습니다.
   · 실제 데이터는 ① 이 기기(localStorage) ② seed-ledger.json(가져오기용, git 제외)
     ③ (다음 단계) Firebase 실시간 DB 에만 있습니다.
   ============================================================ */
(function () {
  'use strict';

  /* ============================================================
     0. 배포 설정 — 다음 단계에서 여기만 채우면 클라우드 동기화가 켜집니다.
        (비어 있으면 이 기기 저장 모드로 안전하게 동작)
        · firebaseConfig : Firebase 콘솔 > 프로젝트 설정 > 웹 앱
        · DB_ROOT        : 이 앱이 읽고 쓸 DB 경로 — ledgers/<내 계정 UID> 하위에서만 읽고 씁니다
                           (루트에는 쓰기 권한이 없어 반드시 이 경로의 ref 로 update 합니다)
        · ACCOUNT        : 가계부 전용 계정 아이디(이메일). **비밀번호는 코드에 절대 넣지 않습니다.**
                           처음 한 번만 화면에서 직접 입력하고, 이후에는 로그인이 기억됩니다.
        · PIN 잠금은 평문 대신 SHA-256 해시만 auth/pinHash · auth/salt 로 저장합니다.
     ============================================================ */
  var CLOUD = {
    firebaseConfig: {
      apiKey: "AIzaSyDKviQMHHcZiBCHKH_G8YqHWSEZj_NrE2o",
      authDomain: "family-dashboard-782e7.firebaseapp.com",
      databaseURL: "https://family-dashboard-782e7-default-rtdb.asia-southeast1.firebasedatabase.app",
      projectId: "family-dashboard-782e7",
      storageBucket: "family-dashboard-782e7.firebasestorage.app",
      messagingSenderId: "530235893435",
      appId: "1:530235893435:web:a5f2030bc6310f1933eb9e"
    },
    DB_ROOT: "ledgers/41CtUwOvUPZyYcflaxJq0PiCFUx2",
    ACCOUNT: "mybudget@family.local",
    SDK: {
      app: "https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js",
      auth: "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js",
      db: "https://www.gstatic.com/firebasejs/10.14.1/firebase-database-compat.js"
    }
  };
  function cloudConfigured() {
    return !!(CLOUD.firebaseConfig.apiKey && CLOUD.firebaseConfig.databaseURL);
  }

  var APP = {
    version: 1,
    LS: "myBudget.v1",
    LS_PREFS: "myBudget.prefs.v1",
    BCAST: "my-budget-v1",
    SEED_URL: "seed-ledger.json",
    PIN_SCHEME: "my-budget|v1|",   // sha256(PIN_SCHEME + salt + '|' + pin)
    PIN_LEN: 4,
    PIN_MAX_FAIL: 5,
    PIN_COOL_MS: 15000,
    /* 🔔 새로 추가된 내역 알림 — 이 기기에서 이미 본 거래 id · 아직 확인 안 한 새 거래 id */
    NEWTX_SEEN: "mybudget_seen_tx_ids_v1",
    NEWTX_UNSEEN: "mybudget_unseen_tx_ids_v1"
  };

  /* ============================================================
     1. 작은 도구들
     ============================================================ */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* ---------- 금액(원) 입력칸 자동 쉼표 ----------
     type="text" inputmode="numeric" data-comma 인 칸은 치는 대로 숫자만 남겨 1,500,000 처럼 보여 줍니다.
     · 저장할 때는 Core.num()이 쉼표를 걷어 내고 숫자로 읽으니 계산·저장은 예전과 같습니다.
     · 날짜·회차·% 처럼 소수·정수가 필요한 칸은 여기에 넣지 않습니다. */
  function commaDigits(v) { return String(v == null ? '' : v).replace(/[^\d]/g, '').replace(/^0+(?=\d)/, ''); }
  function commaFmt(digits) {
    if (!digits) return '';
    try { return Number(digits).toLocaleString('ko-KR'); } catch (e) { return Core.money(digits); }
  }
  /* 처음 칸을 채울 때 보여 줄 값 — 0·빈 값은 빈 칸으로 둡니다 */
  function amtValue(v) { var n = Core.num(v); return n ? commaFmt(commaDigits(String(Math.abs(Math.round(n))))) : ''; }
  /* 입력 중인 칸을 그 자리에서 다시 쓰기 — 커서는 치던 자리(앞의 숫자 개수)에 그대로 둡니다 */
  function commaInput(el) {
    var raw = el.value, caret = el.selectionStart;
    var before = caret == null ? raw.length : (raw.slice(0, caret).match(/\d/g) || []).length;
    var digits = commaDigits(raw), out = commaFmt(digits);
    if (out === raw) return;
    el.value = out;
    if (caret == null) return;
    if (before > digits.length) before = digits.length;
    var pos = 0, seen = 0;
    while (pos < out.length && seen < before) { if (/\d/.test(out[pos])) seen++; pos++; }
    try { el.setSelectionRange(pos, pos); } catch (e) {}
  }

  /* ---------- 아이콘 (이모지 대신 SVG — 어떤 기기에서도 똑같이 보임) ---------- */
  var SVG = {
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    receipt: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/>',
    trend: '<path d="M3 17l6-6 4 4 7-7"/><path d="M15 8h6v6"/>',
    repeat: '<path d="M3 11a8 8 0 0 1 13.7-5.7L20 8"/><path d="M20 3v5h-5"/><path d="M21 13a8 8 0 0 1-13.7 5.7L4 16"/><path d="M4 21v-5h5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
    cloud: '<path d="M7 18a4 4 0 0 1 0-8 5.5 5.5 0 0 1 10.6-1A3.5 3.5 0 0 1 18 18z"/>',
    food: '<path d="M7 3v7a2 2 0 0 0 4 0V3"/><path d="M9 10v11"/><path d="M17 3c-1.5 1.5-2 3-2 5s.5 3 2 3 2-1 2-3-.5-3.5-2-5z"/><path d="M17 11v10"/>',
    card: '<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M2.5 10h19"/><path d="M6 15h4"/>',
    bank: '<path d="M3 10l9-6 9 6"/><path d="M5 10v9M9.5 10v9M14.5 10v9M19 10v9"/><path d="M3 21h18"/>',
    tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.4"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".7"/>',
    lock: '<rect x="4.5" y="10" width="15" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.2"/>',
    download: '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
    upload: '<path d="M12 21V9"/><path d="M7 13l5-5 5 5"/><path d="M4 4h16"/>',
    sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
    coin: '<circle cx="12" cy="12" r="8.5"/><path d="M9 9.5c0-1 1.3-1.8 3-1.8s3 .8 3 1.8-1.3 1.7-3 1.7-3 .8-3 1.8 1.3 1.8 3 1.8 3-.8 3-1.8"/><path d="M12 6v12"/>',
    wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18"/><circle cx="17" cy="14.5" r="1.2"/>',
    swap: '<path d="M4 9h13l-3-3"/><path d="M20 15H7l3 3"/>',
    pie: '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M12 8V3a9 9 0 0 1 9 9h-5"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14.5 5.5l4 4"/>',
    expand: '<path d="M9 4H4v5"/><path d="M15 20h5v-5"/><path d="M4 4l6 6"/><path d="M20 20l-6-6"/>',
    share: '<path d="M12 16V4"/><path d="M8 8l4-4 4 4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    /* 🛡️ 보험 탭 아이콘 — 단순한 선 아이콘만 (유아틱한 캐릭터 없음) */
    shield: '<path d="M12 3l7 3v5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6z"/>',
    person: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    ext: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    umbrella: '<path d="M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9z"/><path d="M12 12v7a2 2 0 0 0 4 0"/>',
    heart: '<path d="M12 20s-7-4.3-7-9.5A3.8 3.8 0 0 1 12 8a3.8 3.8 0 0 1 7 2.5C19 15.7 12 20 12 20z"/>',
    child: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 13.5c1 1.3 2.2 2 3.5 2s2.5-.7 3.5-2"/><circle cx="9" cy="10" r=".8"/><circle cx="15" cy="10" r=".8"/>',
    car: '<path d="M4 14l1.6-4.5A2 2 0 0 1 7.5 8h9a2 2 0 0 1 1.9 1.5L20 14"/><rect x="3" y="14" width="18" height="4.5" rx="1.5"/><circle cx="7.5" cy="19" r="1.3"/><circle cx="16.5" cy="19" r="1.3"/>',
    hospital: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>',
    pill: '<rect x="2.5" y="8.5" width="19" height="7" rx="3.5"/><path d="M12 8.5v7"/>',
    bed: '<path d="M3 19v-9M3 14h18v5M7 14v-2.5A1.5 1.5 0 0 1 8.5 10h4a1.5 1.5 0 0 1 1.5 1.5V14"/>',
    shieldplus: '<path d="M12 3l7 3v5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6z"/><path d="M12 9v5M9.5 11.5h5"/>',
    thermo: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><circle cx="12" cy="17" r="1.2"/>',
    heartpulse: '<path d="M12 20s-7-4.3-7-9.5A3.8 3.8 0 0 1 12 8a3.8 3.8 0 0 1 7 2.5C19 15.7 12 20 12 20z"/><path d="M8 12h2l1.2-2 1.8 4 1.2-2H16"/>',
    plane: '<path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"/>',
    /* v54 보험 아이콘 — 집·치아·복사·인쇄·시계 */
    home: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/>',
    tooth: '<path d="M8 3.5c1.6 0 2.4.8 4 .8s2.4-.8 4-.8c2 0 3 1.6 3 4.2 0 3.4-1.2 5.5-2 8-.7 2.2-1.3 3.3-2.2 3.3-1.4 0-1-3.9-2.8-3.9s-1.4 3.9-2.8 3.9c-.9 0-1.5-1.1-2.2-3.3-.8-2.5-2-4.6-2-8 0-2.6 1-4.2 3-4.2z"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    print: '<path d="M7 8V3h10v5"/><rect x="4" y="8" width="16" height="9" rx="2"/><path d="M7 17h10v4H7z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>'
  };
  function ic(name, size, cls) {
    return '<svg class="ico ' + (cls || '') + '" viewBox="0 0 24 24" width="' + (size || 16) + '" height="' + (size || 16) +
      '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (SVG[name] || '') + '</svg>';
  }
  var toastTimer = null;
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }
  function haptic(ms) { try { if (navigator.vibrate) navigator.vibrate(ms || 8); } catch (e) {} }

  /* ---------- SHA-256 (crypto.subtle 없을 때 폴백) ---------- */
  function sha256Sync(ascii) {
    function rightRotate(v, a) { return (v >>> a) | (v << (32 - a)); }
    var mathPow = Math.pow, maxWord = mathPow(2, 32), result = '', words = [], asciiBitLength = ascii.length * 8;
    var hash = sha256Sync.h = sha256Sync.h || [];
    var k = sha256Sync.k = sha256Sync.k || [];
    var primeCounter = k.length, isComposite = {};
    for (var candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (var i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    ascii += '\x80';
    while (ascii.length % 64 - 56) ascii += '\x00';
    for (i = 0; i < ascii.length; i++) {
      var j = ascii.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = ((asciiBitLength / maxWord) | 0);
    words[words.length] = (asciiBitLength);
    for (j = 0; j < words.length;) {
      var w = words.slice(j, j += 16), oldHash = hash;
      hash = hash.slice(0, 8);
      for (i = 0; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2];
        var a = hash[0], e = hash[4];
        var temp1 = hash[7] + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i]
          + (w[i] = (i < 16) ? w[i] : (w[i - 16] + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
            + w[i - 7] + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) | 0);
        var temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash = [(temp1 + temp2) | 0].concat(hash);
        hash[4] = (hash[4] + temp1) | 0;
      }
      for (i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) {
      var b = (hash[i] >> (j * 8)) & 255;
      result += ((b < 16) ? '0' : '') + b.toString(16);
    }
    return result;
  }
  function sha256Hex(str) {
    try {
      if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest && window.TextEncoder) {
        var buf = new TextEncoder().encode(str);
        return window.crypto.subtle.digest('SHA-256', buf).then(function (d) {
          var b = new Uint8Array(d), out = '';
          for (var i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
          return out;
        });
      }
    } catch (e) { /* 폴백 */ }
    return Promise.resolve(sha256Sync(str));
  }
  function pinDigest(pin, salt) { return sha256Hex(APP.PIN_SCHEME + (salt || '') + '|' + String(pin)); }

  /* ============================================================
     2. 상태
     ============================================================ */
  var S = null;        // 데이터
  var ui = {
    tab: 'summary', ym: Core.ymOf(Core.todayStr()), year: new Date().getFullYear(),
    trendSeg: 'year', catAll: false, q: '', fKind: '', fCat: '', fMethod: '',
    catNoSurprise: false,  /* '지출 분류별' 카드: false 깜짝지출 포함(기본) · true 깜짝지출 빼고 */
    flowMode: 'pct',       /* 💸 돈의 흐름: 'pct' 비율(기본) · 'amt' 금액 */
    flowNoSurprise: false, /* 💸 돈의 흐름: 깜짝지출 빼고 보기 (요약 분류별 토글과 별개) */
    flowHidden: {},        /* 💸 돈의 흐름: '표시할 항목'에서 숨긴 잎 {key:1} */
    flowSel: '',           /* 💸 돈의 흐름: 누른 항목 ('leaf:분류' · 'income' · 'src0' …) */
    listView: 'cal',   // 거래 탭 기본 화면: 'cal' 한달 달력 / 'list' 내역 목록
    selDate: '', selWeek: null,   // 달력에서 고른 날짜 · 주 (달을 바꾸면 풀림)
    fixedDay: '',   // 고정비 탭 납부 달력에서 고른 날짜(일) — 달을 바꾸면 풀림
    openCats: {}, openMethods: {}, openLimits: {},  // 요약에서 펼쳐 둔 분류·결제수단·핵심 루틴 (달을 바꾸면 접힘)
    cloudState: 'local', seedApplied: false, lockFail: 0, lockUntil: 0,
    skipPin: false,   // 방금 이메일+비밀번호로 직접 로그인했을 때는 PIN을 또 묻지 않아요
    pinPassed: false,  // 이번에 앱을 연 뒤 PIN을 통과했는지
    perfSel: 'all',    // 실적 탭에서 고른 카드 ('all' = 한눈에)
    cpkCat: 'hospital',  // v63 실적 탭 맨 위 '결제 카드 추천'에서 고른 카테고리 칩 (화면 상태만)
    /* 🛡️ 보험 탭 — 서브 탭·필터·펼침 상태 (화면 상태만, 데이터 아님) */
    insSub: 'home', insCat: '', insWho: 'all', insOpen: {},
    insSitF: 'all', insSitOpen: '', insRadarWho: 'avg', insGraphWho: 'all',
    insStepWho: '',  /* v57 나이대별 보장 금액 변화 — 사람별 필터 ('' = p2, 없으면 계약 있는 첫 구성원) */
    insClaimSeg: 'docs', insClaimSit: 'out'   /* v61 긴급·점검 안 청구 도우미 — 'docs' 병원 서류 체크 / 'insurers' 보험사 청구 · 고른 상황 */
  };
  var memPrefs = {};

  function defaultCats() {
    return ['식비', '교통', '생활용품', '주거·공과금', '병원·약국', '문화·여가', '경조사', '기타'];
  }
  /* 카드실적 탭의 다섯 카드 — 기본 목표는 신한 30만원, 나머지는 조건 없음(0원) */
  function defaultCardGoals() {
    return {
      shinhan: { goal: 300000, alias: '신한카드' },
      kb: { goal: 0, alias: '국민카드' },
      samsung: { goal: 0, alias: '삼성카드' },
      yangka: { goal: 0, alias: '양카' },
      bc: { goal: 0, alias: '비씨카드' }
    };
  }
  /* 체크카드 혜택 메모 — 실적 탭 맨 아래 카드의 기본값. 은혜님은 체크카드 지출을 가계부에 '현금'으로 적으므로
     결제수단·실적 계산과는 무관한 메모입니다. 공개 저장소이므로 카드명과 혜택 내용만 두고 카드번호·실명은 넣지 않습니다. */
  function defaultCardNotes() {
    return [
      { name: '롯데 국민행복카드 (체크)', reach: '전월 30만', benefits: [
        '학원·학습지 10% 캐시백 (월 1회, 10만 원 내 최대 1만 원)',
        '병원·약국 5% 캐시백 (월 5만 원 내 최대 2,500원)',
        '쇼핑(롯데마트·G마켓·옥션·인터파크 등) 5% 캐시백 (월 2회, 건당 최대 5,000원)',
        '유원지·놀이시설 10% 캐시백 (전월 30만 원 시 5% 통합한도 · 할인 건 실적 제외)'
      ] },
      { name: '카카오뱅크 체크카드', reach: '전월 30만', benefits: [
        'GS편의점 5,000원 결제하면 100원 캐시백',
        '컴포즈커피·빽다방 2,000원 결제하면 100원 캐시백',
        '평일 0.2% · 주말·공휴일 0.4% 캐시백'
      ] }
    ];
  }
  /* 혜택 목록은 배열 · 한 줄씩 쓴 글자 · Firebase 가 돌려주는 객체 모양을 모두 받아들입니다 */
  function noteBenefits(v) {
    var list = arrOf(v);
    if (!list.length && typeof v === 'string') list = v.split('\n');
    return list.map(function (s) {
      return String(s == null ? '' : s).replace(/^\s*[·•\-*]\s*/, '').trim();
    }).filter(Boolean);
  }
  function emptyState() {
    return {
      v: 1,
      settings: {
        expCats: defaultCats().map(function (n) { return { name: n, budget: 0 }; }),
        incCats: ['급여', '부수입'],
        methods: ['현금', '체크카드', '신용카드'],
        targetRate: 0.3,
        monthBudget: 0,
        budgetBasis: 'var',   /* 오늘 남은 돈: 'var' 고정비 빼고(기본) · 'all' 고정비 포함 */
        assetCols: ['입출금·현금', '예금·적금', '투자(주식·펀드)', '연금', '기타 자산'],
        assetStart: Core.ymOf(Core.todayStr()),
        hiddenCats: [],      /* 설정에 없는 분류 중 '목록에서 숨기기'로 감춘 이름 (거래는 그대로) */
        cardGoals: defaultCardGoals(),   /* 실적 탭: 카드별 목표 실적·별칭 */
        cardPrepay: {}                   /* 실적 탭: 카드·월별 직접 선결제 금액 { ym: { 결제수단: 금액 } } */
      },
      /* updatedAt 을 0 으로 두는 이유:
         로그인 전(빈 화면) 상태가 '지금 시각'을 들고 있으면, 클라우드보다 최신이라고 판단해
         빈 가계부로 DB 를 덮어써 버립니다. 0 이면 절대 '내가 최신'이 되지 않아요. */
      tx: [], fixed: [], assets: {}, auth: null, insurance: insDefault(), updatedAt: 0
    };
  }
  /* Firebase 는 배열을 키 0·1·2… 인 객체로 돌려줄 때가 있어요(중간이 비면 특히).
     두 모양 모두 배열로 받아들입니다. */
  function arrOf(v) {
    if (!v) return [];
    if (Array.isArray(v)) return v;
    if (typeof v === 'object') return Object.keys(v).map(function (k) { return v[k]; }).filter(function (x) { return x != null; });
    return [];
  }
  function normalize(d) {
    var base = emptyState(), out = Object.assign(base, d || {});
    out.settings = Object.assign(base.settings, (d && d.settings) || {});
    out.settings.expCats = (out.settings.expCats || []).map(function (c) {
      return (typeof c === 'string') ? { name: c, budget: 0 } : { name: c.name, budget: Core.num(c.budget) };
    });
    out.settings.incCats = (out.settings.incCats || []).slice();
    out.settings.methods = (out.settings.methods || []).slice();
    out.settings.assetCols = (out.settings.assetCols || base.settings.assetCols).slice();
    out.settings.monthBudget = Core.num(out.settings.monthBudget);
    out.settings.budgetBasis = out.settings.budgetBasis === 'all' ? 'all' : 'var';
    out.settings.hiddenCats = (out.settings.hiddenCats || []).slice();
    /* 핵심 루틴 한도: Firebase 가 돌려주는 객체 모양도 배열로 받아들이고, 값이 없으면 아예 지워 기본 추천이 보이게 합니다 */
    var rawLimits = normRoutineLimits(out.settings.routineLimits);
    if (rawLimits.length) out.settings.routineLimits = rawLimits;
    else delete out.settings.routineLimits;
    /* 카드실적: 목표·별칭은 숫자로 저장된 예전 값도 받아들이고, 빠진 카드는 기본값으로 채웁니다 */
    var rawGoals = out.settings.cardGoals || {}, goals = {};
    Object.keys(defaultCardGoals()).forEach(function (k) {
      var d = defaultCardGoals()[k], v = rawGoals[k];
      if (typeof v === 'number') goals[k] = { goal: Core.num(v), alias: d.alias };
      else if (v && typeof v === 'object') goals[k] = { goal: Core.num(v.goal), alias: (v.alias && String(v.alias).trim()) ? String(v.alias) : d.alias };
      else goals[k] = d;
    });
    Object.keys(rawGoals).forEach(function (k) {
      if (goals[k]) return;
      var v = rawGoals[k];
      if (typeof v === 'number') goals[k] = { goal: Core.num(v), alias: k };
      else if (v && typeof v === 'object') goals[k] = { goal: Core.num(v.goal), alias: (v.alias && String(v.alias).trim()) ? String(v.alias) : k };
    });
    out.settings.cardGoals = goals;
    var rawPre = out.settings.cardPrepay || {}, pre = {};
    Object.keys(rawPre).forEach(function (m) {
      var one = rawPre[m];
      if (!one || typeof one !== 'object') return;
      var keep = {};
      Object.keys(one).forEach(function (mt) { var n = Core.num(one[mt]); if (n) keep[mt] = n; });
      if (Object.keys(keep).length) pre[m] = keep;
    });
    out.settings.cardPrepay = pre;
    /* 체크카드 혜택 메모: 저장된 값이 없거나 비어 있으면 기본 2종을 보여 줍니다(수정해 저장했을 때만 DB에 남아요) */
    var rawNotes = arrOf(out.settings.cardNotes), notes = [];
    rawNotes.forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      var name = String(c.name || '').trim();
      var bens = noteBenefits(c.benefits);
      if (!name && !bens.length) return;
      notes.push({ name: name, reach: String(c.reach || '').trim(), benefits: bens });
    });
    if (notes.length) out.settings.cardNotes = notes;
    else delete out.settings.cardNotes;
    /* 카드 그림은 개인 DB(ledgers/<uid>/cardImgs)에서만 옵니다. S 를 통째로 저장해도 잃지 않게 여기서 보관합니다. */
    out.cardImgs = (out.cardImgs && typeof out.cardImgs === 'object') ? out.cardImgs : {};
    out.tx = arrOf(out.tx).map(function (t) {
      var r = { id: t.id || uid(), date: t.date, kind: t.kind || '지출', cat: t.cat || '', item: t.item || '',
        amount: Core.num(t.amount), method: t.method || '', memo: t.memo || '' };
      /* 실적 탭에서 켠 '선결 ✓'와 고정비에서 넣은 표시는 거래를 고쳐도 잃지 않습니다 */
      if (t.prepaid) r.prepaid = true;
      if (t.fixedId) r.fixedId = t.fixedId;
      /* 새로 넣은 거래에만 붙는 생성 시각(epoch ms). 예전 거래에는 채워 넣지 않고, 있을 때만 그대로 둡니다 */
      if (Core.num(t.createdAt) > 0) r.createdAt = Core.num(t.createdAt);
      /* 고정비 일괄 넣기 1건이 어떤 항목들을 묶었는지도 저장·동기화에서 잃지 않습니다
         (Firebase 가 배열을 객체 모양으로 돌려줘도 배열로 받아들입니다) */
      var fids = arrOf(t.fixedIds).map(function (x) { return (x == null) ? '' : String(x); }).filter(Boolean);
      if (fids.length) r.fixedIds = fids;
      return r;
    });
    out.fixed = arrOf(out.fixed).map(function (f) {
      var r = { id: f.id || uid(), item: f.item || '', cat: f.cat || '', amount: Core.num(f.amount),
        method: f.method || '', day: f.day == null ? '' : String(f.day), memo: f.memo || '', ex: !!f.ex };
      /* 대출처럼 회차마다 금액이 바뀌는 고정비: 이 세 가지는 절대 버리지 않습니다 */
      if (f.startYm) r.startYm = String(f.startYm);
      if (f.endYm) r.endYm = String(f.endYm);
      if (f.amort) r.amort = { principal: Core.num(f.amort.principal), rate: Core.num(f.amort.rate), months: Math.round(Core.num(f.amort.months)) };
      return r;
    });
    out.assets = out.assets || {};
    Object.keys(out.assets).forEach(function (k) {
      var a = out.assets[k] || {};
      out.assets[k] = { v: (a.v || []).map(Core.num), debt: Core.num(a.debt), ex: !!a.ex };
    });
    out.auth = out.auth || null;
    /* 🛡️ 보험 탭 데이터 — 개인 DB 의 insurance 잎 경로(localStorage 안에도 함께)에만 있습니다.
       공개 코드에는 빈 틀만 있고, 실제 계약·금액·전화번호는 여기로 들어온 값뿐입니다. */
    out.insurance = normIns(d && d.insurance);
    return out;
  }
  function fromSeed(seed) {
    return normalize({
      settings: {
        expCats: (seed.settings.expCats || []).map(function (c) { return { name: c.name, budget: Core.num(c.budget) }; }),
        incCats: seed.settings.incCats, methods: seed.settings.methods,
        targetRate: seed.settings.targetRate, monthBudget: seed.settings.monthBudget || 0,
        assetCols: seed.settings.assetCols, assetStart: seed.settings.assetStart
      },
      tx: (seed.tx || []).map(function (t) { return Object.assign({ id: uid() }, t); }),
      fixed: (seed.fixed || []).map(function (f) { return Object.assign({ id: uid() }, f); }),
      assets: seed.assets || {},
      auth: seed.auth ? { pinHash: seed.auth.pinHash, salt: seed.auth.salt, updatedAt: seed.auth.updatedAt || Date.now() } : null
    });
  }

  /* ---------- 저장 ---------- */
  var saveTimer = null;
  function save(opts) {
    opts = opts || {};
    S.updatedAt = Date.now();
    try { localStorage.setItem(APP.LS, JSON.stringify(S)); } catch (e) { /* 저장 못 하는 환경 */ }
    try { if (window.BroadcastChannel) { var ch = new BroadcastChannel(APP.BCAST); ch.postMessage({ t: 'patch' }); ch.close(); } } catch (e) {}
    if (Cloud.ready) Cloud.queuePush();
    if (opts.render !== false) render();
  }
  function saveLocal() {
    try { localStorage.setItem(APP.LS, JSON.stringify(S)); } catch (e) { /* 저장 못 하는 환경 */ }
    try { if (window.BroadcastChannel) { var ch = new BroadcastChannel(APP.BCAST); ch.postMessage({ t: 'patch' }); ch.close(); } } catch (e) {}
  }
  function loadLocal() {
    try {
      var raw = localStorage.getItem(APP.LS);
      if (!raw) return null;
      return normalize(JSON.parse(raw));
    } catch (e) { return null; }
  }

  /* ============================================================
     2-b. 🔔 새로 추가된 내역 알림 (다른 기기에서 들어온 거래)
     ------------------------------------------------------------
     · 이 기기에서 이미 본 거래 id 를 localStorage 에 남기고, 아직 못 본 id 를 모읍니다.
     · 처음 켤 때는 그때 불러온 거래 전부를 '본 것'으로 시작해 예전 내역이
       새 내역처럼 뜨지 않게 합니다. (기존 거래는 고치지 않습니다)
     · 이 기기에서 직접 넣은 거래는 바로 '본 것'으로 표시해 알림이 뜨지 않습니다.
     · 말일 고정비 자동 묶음(fixedId '__batch__')은 건너뜁니다.
     ============================================================ */
  var newTxHL = null;   /* '내역 보기'로 넘어갔을 때 한 번만 강조할 새 거래 id 들 */
  function txSeenLoad() {
    try {
      var raw = localStorage.getItem(APP.NEWTX_SEEN);
      if (raw === null) return null;          /* key 가 없으면 '이 기기 첫 실행' */
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch (e) { return []; }
  }
  function txUnseenLoad() {
    try {
      var raw = localStorage.getItem(APP.NEWTX_UNSEEN);
      if (raw === null) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch (e) { return []; }
  }
  function txSeenSave(arr) { try { localStorage.setItem(APP.NEWTX_SEEN, JSON.stringify(arr)); } catch (e) {} }
  function txUnseenSave(arr) { try { localStorage.setItem(APP.NEWTX_UNSEEN, JSON.stringify(arr)); } catch (e) {} }
  function txIdOf(t) { return (t && t.id != null) ? String(t.id) : ''; }

  /* 이 기기 첫 실행 — 지금 불러온 거래 전부를 '본 것'으로 기준 잡기 (데이터가 아직 없으면 미룸) */
  function txBaseline() {
    if (!S || !Array.isArray(S.tx) || !S.tx.length) return false;
    var ids = [], seen = {};
    S.tx.forEach(function (t) {
      var id = txIdOf(t);
      if (id && !seen[id]) { seen[id] = 1; ids.push(id); }
    });
    txSeenSave(ids);
    txUnseenSave([]);
    return true;
  }

  /* 지금 S 에 있는 거래 중 아직 못 본 id 를 unseen 으로 옮깁니다. 바뀐 게 있으면 true */
  function syncNewTx() {
    if (!S || !Array.isArray(S.tx)) return false;
    var seenArr = txSeenLoad();
    if (seenArr === null) return txBaseline();
    var seen = {}, unseen = {}, present = {}, changed = false;
    seenArr.forEach(function (id) { seen[id] = 1; });
    var unseenArr = txUnseenLoad();
    unseenArr.forEach(function (id) { unseen[id] = 1; });
    var seenAdd = [];
    S.tx.forEach(function (t) {
      var id = txIdOf(t);
      if (!id) return;
      present[id] = 1;
      if (seen[id]) return;
      if (t.fixedId === '__batch__') { seen[id] = 1; seenAdd.push(id); return; }
      if (!unseen[id]) { unseen[id] = 1; unseenArr.push(id); changed = true; }
    });
    var kept = unseenArr.filter(function (id) { return present[id] && unseen[id]; });
    if (kept.length !== unseenArr.length) { unseenArr = kept; changed = true; }
    if (seenAdd.length) { seenArr = seenArr.concat(seenAdd); txSeenSave(seenArr); }
    if (changed) txUnseenSave(unseenArr);
    return changed;
  }

  /* 이 기기에서 방금 넣은 거래는 바로 '본 것'으로 (내가 넣은 건 알림 X) */
  function noteOwnTxSeen(id) {
    id = (id == null) ? '' : String(id);
    if (!id) return;
    var seenArr = txSeenLoad();
    if (seenArr === null) return;             /* 첫 실행이면 곧 전체를 기준으로 잡습니다 */
    if (seenArr.indexOf(id) < 0) { seenArr.push(id); txSeenSave(seenArr); }
    var unseenArr = txUnseenLoad();
    if (unseenArr.indexOf(id) >= 0) txUnseenSave(unseenArr.filter(function (x) { return x !== id; }));
  }

  /* 배너의 '확인' · '내역 보기' — 넘긴 id 들을 '본 것'으로 옮기고 unseen 에서 뺍니다 */
  function markTxSeen(ids) {
    if (!ids || !ids.length) return;
    var seenArr = txSeenLoad() || [], seen = {};
    seenArr.forEach(function (id) { seen[id] = 1; });
    var unseenArr = txUnseenLoad(), unseen = {};
    unseenArr.forEach(function (id) { unseen[id] = 1; });
    ids.forEach(function (id) {
      id = String(id);
      if (!seen[id]) { seen[id] = 1; seenArr.push(id); }
      if (unseen[id]) delete unseen[id];
    });
    txSeenSave(seenArr);
    txUnseenSave(unseenArr.filter(function (id) { return unseen[id]; }));
  }

  /* 지금 데이터에 실제로 있는 새 거래 목록 — 최근 날짜·최근 생성 순 */
  function unseenTxList() {
    if (!S || !Array.isArray(S.tx) || !S.tx.length) return [];
    var unseenArr = txUnseenLoad();
    if (!unseenArr.length) return [];
    var map = {};
    unseenArr.forEach(function (id) { map[id] = 1; });
    var list = S.tx.filter(function (t) { return t && map[txIdOf(t)]; });
    list.sort(function (a, b) {
      var da = String(a.date || ''), db = String(b.date || '');
      if (da !== db) return da < db ? 1 : -1;
      var ca = Core.num(a.createdAt), cb = Core.num(b.createdAt);
      if (ca !== cb) return cb - ca;
      var ia = txIdOf(a), ib = txIdOf(b);
      return ia < ib ? 1 : ia > ib ? -1 : 0;
    });
    return list;
  }
  function newTxShortDate(d) {
    var s = String(d || '');
    var m = s.match(/^\d{4}-(\d{2})-(\d{2})/);
    return m ? (m[1] + '.' + m[2]) : s;
  }
  function newTxAmtTxt(t) {
    var a = Math.abs(Core.num(t.amount));
    if (t.kind === '수입') return '+' + Core.money(a) + '원';
    if (t.kind === '카드할인') return Core.signedWon(Core.num(t.amount));
    if (t.kind === '이체') return Core.money(a) + '원';
    return '−' + Core.money(a) + '원';
  }
  function newTxBannerHtml(list) {
    var n = list.length, top = list[0], total = 0;
    list.forEach(function (t) { total += Math.abs(Core.num(t.amount)); });
    var preview = [newTxShortDate(top.date), top.cat || top.kind || '내역', top.item || top.memo || '', newTxAmtTxt(top)]
      .filter(function (x) { return x != null && x !== ''; }).join(' · ');
    if (n > 1) preview += ' · 외 ' + (n - 1) + '건';
    return '<div class="newtx-card">' +
      '<div class="newtx-top"><span class="newtx-bell" aria-hidden="true">🔔</span>' +
      '<span class="newtx-title">새로 추가된 내역 <b>' + n + '건</b></span>' +
      '<span class="newtx-sum num">총 ' + Core.money(total) + '원</span></div>' +
      '<div class="newtx-prev">' + esc(preview) + '</div>' +
      '<div class="newtx-acts">' +
      '<button type="button" class="newtx-btn ghost" data-act="newtx-ack">확인</button>' +
      '<button type="button" class="newtx-btn go" data-act="newtx-view">내역 보기</button>' +
      '</div></div>';
  }
  /* 앱 위쪽 배너와 '거래' 탭 숫자 뱃지 — 바뀐 게 있을 때만 그립니다 */
  function updateNewTxUI() {
    var bar = document.getElementById('newtxbar');
    var badge = document.getElementById('newtxbadge');
    var list = unseenTxList();
    var n = list.length;
    if (bar) {
      if (!n) { if (!bar.hidden || bar.innerHTML) { bar.hidden = true; bar.innerHTML = ''; } }
      else {
        var html = newTxBannerHtml(list);
        if (bar.innerHTML !== html) bar.innerHTML = html;
        bar.hidden = false;
      }
    }
    if (badge) {
      if (!n) { if (!badge.hidden || badge.textContent) { badge.hidden = true; badge.textContent = ''; } }
      else {
        var txt = n > 99 ? '99+' : String(n);
        if (badge.textContent !== txt) badge.textContent = txt;
        badge.hidden = false;
      }
    }
    var navBtn = document.querySelector('#nav .nav[data-v="list"]');
    if (navBtn) navBtn.setAttribute('aria-label', n ? ('거래 · 새 내역 ' + n + '건') : '거래');
  }
  function fetchSeed() {
    if (window.__SEED__) return Promise.resolve(window.__SEED__);
    return fetch(APP.SEED_URL, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('no-seed');
      return r.json();
    }).catch(function () { return null; });
  }

  /* ============================================================
     3. 클라우드(Firebase RTDB) — 설정을 채우면 켜집니다
     ============================================================ */
  var Cloud = {
    ready: false, ref: null, pushTimer: null, pending: false,
    loadScript: function (src) {
      return new Promise(function (res, rej) {
        if (document.querySelector('script[src="' + src + '"]')) return res();
        var s = document.createElement('script'); s.src = src; s.async = true;
        s.onload = function () { res(); }; s.onerror = function () { rej(new Error('sdk')); };
        document.head.appendChild(s);
      });
    },
    init: function () {
      var self = this;
      if (!cloudConfigured()) return Promise.resolve(false);
      if (self.initing) return self.initing;
      self.initing = self.loadScript(CLOUD.SDK.app).then(function () { return self.loadScript(CLOUD.SDK.auth); })
        .then(function () {
          /* 같은 주소(github.io)의 가족 대시보드도 이 Firebase 프로젝트를 씁니다.
             기본 앱을 함께 쓰면 두 앱이 같은 로그인 자리를 덮어써서,
             대시보드에 로그인된 기기에서는 가계부가 '남의 계정으로 로그인됨'이 되어 버립니다.
             그래서 가계부는 이름이 다른(budget) 앱을 따로 만들어 로그인 자리를 분리합니다. */
          var bapp = null;
          (firebase.apps || []).forEach(function (a) { if (a.name === 'budget') bapp = a; });
          if (!bapp) bapp = firebase.initializeApp(CLOUD.firebaseConfig, 'budget');
          var auth = bapp.auth();
          return auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(function () {});
        })
        .then(function () { return self.loadScript(CLOUD.SDK.db); })
        .then(function () { return self.connectIfSignedIn(); })
        .catch(function () {
          ui.cloudState = 'error';
          hideSplash();
          showGate('서버에 연결하지 못했어요 · 잠시 뒤 다시 시도해 주세요');
          return false;
        });
      return self.initing;
    },
    /* 로그인 자리(Firebase auth)는 앱을 여는 동안 한 번만 지켜봅니다.
       로그인·로그아웃이 일어나면 onUser 가 이어받아 데이터를 불러옵니다. */
    connectIfSignedIn: function () {
      var self = this;
      if (!cloudConfigured()) return Promise.resolve(false);
      if (!self.watching) {
        self.watching = true;
        self.first = new Promise(function (res) { self.firstRes = res; });
        firebase.app('budget').auth().onAuthStateChanged(function (u) { self.onUser(u); });
      }
      return self.first;
    },
    onUser: function (u) {
      var self = this;
      var done = function (ok) {
        if (self.firstRes) { var r = self.firstRes; self.firstRes = null; r(ok); }
      };
      /* ① 로그인 안 된 상태 — 빈 0원 화면을 보여 주는 대신 로그인 화면을 자동으로 띄웁니다 */
      if (!u) {
        self.detach();
        ui.cloudState = 'signed-out';
        hideSplash();
        if (cloudConfigured()) showGate('');
        done(false);
        return;
      }
      if (self.uid === u.uid && self.ref) { hideGate(); hideSplash(); done(true); return; }
      self.uid = u.uid;
      var db = firebase.app('budget').database();
      self.ref = db.ref(CLOUD.DB_ROOT);
      self.ready = true; ui.cloudState = 'live';
      self.loadCardImgs();
      self.loadInsurance();
      try {
        db.ref('.info/connected').on('value', function (s) { ui.cloudState = (s && s.val()) ? 'live' : 'offline'; });
      } catch (e) {}
      /* ② 처음 한 번: DB 와 이 기기 중 무엇이 최신인지 견줘 정한다.
         (빈 기기에서 실수로 DB 를 지우지 않도록, 이 기기에 기록이 없거나 updatedAt 이 0이면 DB 를 따른다) */
      self.ref.once('value').then(function (snap) {
        var root = snap.val();
        var localTx = (S && S.tx) ? S.tx.length : 0;
        var localAt = Core.num(S && S.updatedAt);
        if (!root) { self.pushAll(); }
        else if (!localTx || !localAt) { self.applyRemote(root); }
        else if (!Core.num(root.updatedAt) || localAt > Core.num(root.updatedAt)) { self.pushAll(); }
        else { self.applyRemote(root); }
        /* 🛡️ 보험은 따로 잎 경로에만 있습니다. 이 기기 것이 서버보다 새로우면(로그인 전에 적어 둔 경우) 한 번 올려 맞춥니다 */
        var rIns = root && root.insurance ? normIns(root.insurance) : null;
        if (S && S.insurance && Core.num(S.insurance.updatedAt) > (rIns ? Core.num(rIns.updatedAt) : 0)) self.saveInsurance();
        hideGate();
        hideSplash();
        render();
        if (!self.pinChecked) {
          self.pinChecked = true;
          if (!ui.skipPin && S.auth && S.auth.pinHash && !ui.pinPassed && !$('#lock').classList.contains('on')) showLock();
          ui.skipPin = false;
        }
        if (!self.valueBound) {
          self.valueBound = true;
          self.ref.on('value', function (sn2) {
            var r2 = sn2.val();
            if (!r2) return;
            /* 원격이 이 기기보다 오래됐거나 같을 때만 무시하고,
               더 새로운 원격(다른 기기에서 방금 넣은 지출)은 바로 받아옵니다 */
            if (r2.updatedAt && S && Core.num(S.updatedAt) >= Core.num(r2.updatedAt)) return;
            self.applyRemote(r2); render();
          }, function () { ui.cloudState = 'offline'; });
        }
        done(true);
      }).catch(function () {
        ui.cloudState = 'offline';
        hideSplash();
        if (!(S && S.tx && S.tx.length)) showGate('불러오지 못했어요 · 잠시 뒤 다시 시도해 주세요');
        done(false);
      });
    },
    detach: function () {
      try { if (this.ref) this.ref.off(); } catch (e) {}
      try { if (this.imgRef) this.imgRef.off(); } catch (e) {}
      this.ref = null; this.imgRef = null; this.insRef = null; this.ready = false; this.uid = null;
      this.valueBound = false; this.pinChecked = false;
      this.imgBound = false; this.insBound = false;
    },
    signIn: function (email, pw) {
      return new Promise(function (res, rej) {
        if (!cloudConfigured()) return rej(new Error('not-configured'));
        var bapp = null;
        try { bapp = firebase.app('budget'); } catch (e) { bapp = null; }
        if (!bapp) return rej(new Error('sdk-not-ready'));
        bapp.auth().signInWithEmailAndPassword(String(email).trim(), String(pw)).then(res, rej);
      });
    },
    /* 다른 기기(클라우드) 내용을 이 기기에 받아들일 때.
       이때 save() 를 쓰면 updatedAt 이 새로 매겨지고 다시 클라우드로 올라가,
       '올림 → 내려옴 → 또 올림' 이 끝없이 반복됩니다. 그래서 이 기기에만 적고 올리지 않습니다. */
    applyRemote: function (root) {
      var prevImgs = (S && S.cardImgs) || null;
      var prevIns = (S && S.insurance) || null;
      S = normalize(root);
      if (root && root.updatedAt) S.updatedAt = root.updatedAt;
      /* 카드 그림은 별도 칸(cardImgs)에서 따로 받아 두므로, 본문에 없어도 잃지 않게 합칩니다 */
      if (prevImgs && (!S.cardImgs || !Object.keys(S.cardImgs).length)) S.cardImgs = prevImgs;
      /* 보험은 별도 잎 경로(insurance)에서 따로 받으므로, 이 기기 것이 더 새로우면 그대로 지킵니다 */
      if (prevIns && Core.num(prevIns.updatedAt) > Core.num(S.insurance && S.insurance.updatedAt)) S.insurance = prevIns;
      saveLocal();
    },
    pushAll: function () {
      if (!this.ready) return;
      this.ref.update({ settings: S.settings, tx: S.tx, fixed: S.fixed, assets: S.assets, auth: S.auth, updatedAt: Date.now() })
        .catch(function () {});
    },
    queuePush: function () {
      var self = this;
      clearTimeout(self.pushTimer);
      self.pushTimer = setTimeout(function () { self.pushAll(); }, 700);
    },
    /* ---------- 카드 그림(개인 DB 전용) ----------
       그림은 공개 저장소에 올리지 않고 개인 DB 의 ledgers/<uid>/cardImgs 에만 둡니다.
       카드·월 데이터(tx·settings)와 다른 칸이라, 가계부를 저장해도 그림이 지워지지 않아요. */
    loadCardImgs: function () {
      var self = this;
      if (!self.ready || self.imgBound) return;
      self.imgBound = true;
      var db = firebase.app('budget').database();
      self.imgRef = db.ref(CLOUD.DB_ROOT + '/cardImgs');
      self.imgRef.on('value', function (snap) {
        var v = snap.val();
        if (!v || typeof v !== 'object') return;
        S.cardImgs = v;
        saveLocal();
        if (ui.tab === 'perf') render();
      }, function () {});
    },
    setCardImg: function (key, url) {
      var self = this;
      if (!self.ready) return Promise.resolve(false);
      var db = firebase.app('budget').database();
      return db.ref(CLOUD.DB_ROOT + '/cardImgs/' + key).set(url).then(function () { return true; }).catch(function () { return false; });
    },
    /* ---------- 🛡️ 보험(개인 DB의 잎 경로에만) ----------
       ledgers/<uid>/insurance 한 칸만 쓰고 읽습니다. 기존 거래·고정비·예산이 있는
       본문(updatedAt)은 건드리지 않아서 가계부 데이터와 서로 덮어쓰지 않아요. */
    loadInsurance: function () {
      var self = this;
      if (!self.ready || self.insBound) return;
      self.insBound = true;
      var db = firebase.app('budget').database();
      self.insRef = db.ref(CLOUD.DB_ROOT + '/insurance');
      self.insRef.on('value', function (snap) {
        var v = snap.val();
        if (!v || typeof v !== 'object') return;
        var remote = normIns(v);
        var local = (S && S.insurance) || null;
        /* 이 기기에서 방금 올린 값(같거나 더 새로움)은 그대로 두고, 다른 기기의 더 새 값만 받아옵니다 */
        if (local && Core.num(local.updatedAt) >= remote.updatedAt) return;
        S.insurance = remote;
        saveLocal();
        if (ui.tab === 'insurance') render();
      }, function () {});
    },
    saveInsurance: function () {
      var self = this;
      if (!self.ready) return Promise.resolve(false);
      var db = firebase.app('budget').database();
      return db.ref(CLOUD.DB_ROOT + '/insurance').set(S.insurance).then(function () { return true; }).catch(function () { return false; });
    }
  };

  /* ============================================================
     4. 부팅
     ============================================================ */
  var booted = false;
  function boot() {
    S = loadLocal();
    if (S) { afterBoot(false); return; }
    fetchSeed().then(function (seed) {
      if (seed && seed.tx && seed.tx.length) {
        S = fromSeed(seed);
        ui.seedApplied = true;
        if (seed.viewMonth) ui.ym = seed.viewMonth;
        var y = (seed.tx[0] && String(seed.tx[0].date).slice(0, 4)) || ui.year;
        ui.year = parseInt(y, 10) || ui.year;
        save({ render: false });
      } else {
        S = emptyState();
      }
      afterBoot(true);
    });
  }
  function afterBoot(fresh) {
    if (booted) return; booted = true;
    bindEvents();
    /* 이미 이 폰에서 로그인했던 기기면 PIN 부터 (데이터는 그 뒤에 채워집니다) */
    if (S.auth && S.auth.pinHash) showLock();
    render();
    if (fresh && S.tx.length) toast('엑셀 가계부 ' + S.tx.length + '건을 불러왔어요');
    if (!cloudConfigured()) { hideSplash(); return; }
    /* 로그인 세션이 없으면 빈 0원 화면 대신 로그인 화면이 뜹니다(onUser).
       세션이 있으면 데이터를 받는 동안 '가계부 불러오는 중…' 을 보여 줘 0원이 깜빡이지 않게 해요. */
    showSplash('가계부 불러오는 중…');
    Cloud.init();
    /* 네트워크가 막히면 로딩 화면에 갇히지 않도록 15초 뒤 풀어 줍니다 */
    setTimeout(function () {
      if (Cloud.ready) return;
      hideSplash();
      if (ui.cloudState !== 'live') showGate('연결이 늦어지고 있어요 · 다시 시도해 주세요');
    }, 15000);
  }

  /* ============================================================
     4-b. 첫 접속 로그인 화면(자동) · 불러오는 중 표시
     ============================================================ */
  var gateBusy = false;
  function setGateMsg(t) { var m = $('#gateMsg'); if (m) m.textContent = t || ''; }
  function showGate(msg) {
    if (!cloudConfigured()) return;
    var g = $('#gate'); if (!g) return;
    var em = $('#gateEmail');
    if (em && !em.value) em.value = CLOUD.ACCOUNT;
    setGateMsg(msg || '');
    g.hidden = false;
    setTimeout(function () { var p = $('#gatePw'); if (p && !p.value && !p.disabled) { try { p.focus(); } catch (e) {} } }, 260);
  }
  function hideGate() {
    var g = $('#gate'); if (g) g.hidden = true;
    var p = $('#gatePw'); if (p) p.value = '';
    setGateMsg('');
  }
  function gateBusySet(on) {
    gateBusy = !!on;
    var b = $('#gateBtn'), e = $('#gateEmail'), p = $('#gatePw');
    if (b) { b.disabled = gateBusy; b.textContent = gateBusy ? '가계부 불러오는 중…' : '로그인'; }
    if (e) e.disabled = gateBusy;
    if (p) p.disabled = gateBusy;
  }
  function gateErr(e) {
    var c = ((e && e.code) || '') + ' ' + ((e && e.message) || '');
    if (c.indexOf('wrong-password') >= 0 || c.indexOf('invalid-credential') >= 0 || c.indexOf('invalid-login') >= 0) return '비밀번호가 맞지 않아요';
    if (c.indexOf('user-not-found') >= 0) return '등록된 이메일이 아니에요';
    if (c.indexOf('too-many-requests') >= 0) return '조금 뒤에 다시 시도해 주세요';
    if (c.indexOf('network') >= 0) return '인터넷 연결을 확인해 주세요';
    if (c.indexOf('sdk-not-ready') >= 0 || c.indexOf('no-firebase') >= 0) return '서버에 연결하지 못했어요 · 잠시 뒤 다시 시도해 주세요';
    return '로그인하지 못했어요 · 다시 시도해 주세요';
  }
  function gateSubmit() {
    if (gateBusy || !cloudConfigured()) return;
    var emailEl = $('#gateEmail'), pwEl = $('#gatePw');
    var email = (emailEl && emailEl.value ? emailEl.value : '').trim() || CLOUD.ACCOUNT;
    var pw = pwEl ? pwEl.value : '';
    if (!pw || pw.length < 4) { setGateMsg('비밀번호를 넣어 주세요'); if (pwEl) pwEl.focus(); return; }
    gateBusySet(true); setGateMsg('');
    ui.skipPin = true;
    var ready = (window.firebase && Cloud.watching) ? Promise.resolve(true) : Cloud.init();
    ready.then(function () { return Cloud.signIn(email, pw); })
      .then(function () { gateBusySet(false); })
      .catch(function (e) {
        ui.skipPin = false;
        gateBusySet(false);
        hideSplash();
        setGateMsg(gateErr(e));
        try { if (pwEl) { pwEl.value = ''; pwEl.focus(); } } catch (err) {}
      });
  }
  function showSplash(msg) {
    var s = $('#splash'); if (!s) return;
    var p = s.querySelector('p'); if (p && msg) p.textContent = msg;
    s.hidden = false;
  }
  function hideSplash() { var s = $('#splash'); if (s) s.hidden = true; }

  /* ============================================================
     5. 화면 틀
     ============================================================ */
  function render() {
    if (S) syncNewTx();   /* 클라우드·로컬에서 새로 들어온 거래가 있는지 확인 (있을 때만 알림) */
    $$('#nav .nav').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-v') === ui.tab); });
    /* 카드실적 탭은 시안대로 파스텔 핑크 화면이라 앱 바탕도 그 탭에서만 핑크로 바뀝니다 */
    try { document.body.classList.toggle('perf-mode', ui.tab === 'perf'); } catch (e) {}
    var v = $('#view');
    if (ui.tab === 'summary') v.innerHTML = viewSummary();
    else if (ui.tab === 'list') v.innerHTML = viewList();
    else if (ui.tab === 'trend') v.innerHTML = viewTrend();
    else if (ui.tab === 'fixed') v.innerHTML = viewFixed();
    else if (ui.tab === 'perf') v.innerHTML = viewPerf();
    else if (ui.tab === 'insurance') v.innerHTML = viewInsurance();
    else if (ui.tab === 'settings') v.innerHTML = viewSettings();
    if (ui.tab === 'list') { var q = $('#q'); if (q) { q.value = ui.q; } }
    newTxHL = null;   /* '내역 보기' 새 거래 강조는 이번 화면 한 번만 */
    updateNewTxUI();
    /* 순서 바꾸기처럼 제자리에 머물러야 하는 동작은 holdScroll()로 잠깐 위치를 잡아 둡니다.
       (클라우드에서 같은 내용이 한 번 더 내려와 다시 그려질 때도 맨 위로 튀지 않게) */
    if (holdY !== null && ui.tab === 'fixed') { window.scrollTo(0, holdY); scrollNextFrame(holdY); }
    else window.scrollTo(0, 0);
    avTell();   /* 비서실 안이면 '뒤로 갈 곳이 있는지'를 알려 둡니다 */
  }

  /* 다시 그린 직후 스크롤을 그 자리에 붙잡아 둡니다 — render()가 맨 위로 올린 뒤 바로 되돌리고,
     브라우저가 화면을 다시 계산한 다음 프레임에도 한 번 더 맞춰 줍니다. */
  var holdY = null, holdTimer = null;
  function scrollNextFrame(y) {
    if (!window.requestAnimationFrame) return;
    window.requestAnimationFrame(function () { window.scrollTo(0, y); });
  }
  function holdScroll(y) {
    holdY = y;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(function () { holdY = null; }, 5000);
  }
  function releaseScroll() { holdY = null; clearTimeout(holdTimer); }
  function monthBar(ym, opts) {
    opts = opts || {};
    return '<div class="monthbar">' +
      '<button class="nav" data-act="mon" data-v="-1" aria-label="이전 달">◀</button>' +
      '<div class="cur">' + esc(ym.slice(0, 4)) + '년 ' + esc(ym.slice(5, 7)) + '월</div>' +
      '<button class="nav" data-act="mon" data-v="1" aria-label="다음 달">▶</button>' +
      (opts.noToday ? '' : '<button class="today" data-act="today">이번 달</button>') +
      '</div>';
  }
  /* 카드 한 장 — opts 를 주면 그 카드를 눌러 다른 화면으로 넘어가는 버튼으로 그립니다.
     (예: 요약의 '이번 달 수입' → 거래 탭 · 내역 목록 · 수입만) */
  function kpi(cls, label, value, cap, extra, opts) {
    opts = opts || {};
    var inner = '<div class="lb">' + label +
      (opts.go ? '<span class="go">' + opts.go + '</span>' : '') + '</div>' +
      '<div class="vl num">' + value + '</div>' +
      '<div class="cap num">' + (cap || '') + (extra || '') + '</div>';
    if (!opts.act) return '<div class="kpi ' + (cls || '') + '">' + inner + '</div>';
    return '<button type="button" class="kpi tap ' + (cls || '') + '" data-act="' + opts.act + '"' +
      (opts.aria ? ' aria-label="' + esc(opts.aria) + '"' : '') + '>' + inner + '</button>';
  }

  /* ---------- 주별 지출 막대 그림 (요약 카드·달력 카드 공용) ----------
     막대 하나하나가 '그 주에 얼마 썼는지'를 그림으로 보여 줍니다. */
  function weekBars(cal, opts) {
    opts = opts || {};
    var scale = Math.max(1, cal.maxWeek) * 1.02, avg = cal.avgWeek, out = [];
    cal.weeks.forEach(function (w) {
      if (w.startDay === null) return;
      var pct = w.expense ? Math.max(4, w.expense / scale * 100) : 0;
      var top = w.expense > 0 && w.expense >= cal.maxWeek;
      var sel = !!opts.sel && ui.selWeek === w.idx;
      var inner = '<span class="wk">' + w.label + '</span>' +
        '<span class="wbar"><i class="' + (top ? 'top' : '') + '" style="width:' + pct.toFixed(1) + '%"></i>' +
        (opts.avg ? '<b class="avg" style="left:' + Math.min(98, avg / scale * 100).toFixed(1) + '%"></b>' : '') + '</span>' +
        '<span class="wamt num">' + (w.expense ? Core.money(w.expense) + '<small>원</small>' : '<span class="muted">—</span>') + '</span>';
      out.push('<button class="wrow' + (sel ? ' sel' : '') + (top ? ' top' : '') + '" data-act="' + (opts.act || 'calweek') + '" data-v="' + w.idx + '" aria-label="' + w.label + ' 지출 ' + Core.money(w.expense) + '원">' + inner + '</button>');
    });
    return out.join('');
  }

  /* ---------- 지출 비중 그림 (도넛 + 순위 목록) ----------
     지출이 있는 분류를 큰 순서로 하나도 묶지 않고 전부 도넛 조각으로 보여 줍니다.
     식비 3가지는 한 가지 색으로, 나머지 분류는 서로 겹치지 않는 차분한 색을 돌아가며 씁니다.
     도넛 띠 안에는 그 조각의 이름을 짧게 흰 글씨로 적어, 색만 보고도 어디에 썼는지 읽히게 합니다.
     글자는 놓기 전에 자리를 계산해(상자끼리 비교) 서로 겹치지 않게 하고,
     띠가 아주 얇아 글자가 들어갈 수 없는 조각은 도넛에 이름을 적지 않고 아래 목록에서 보여 줍니다. */
  var DONUT_FOOD = '#CE7B67';                 /* 식비 3가지 공통 색 */
  var FOOD_GROUP_KEY = '__food__';            /* '지출 분류별' 목록의 '식비 전체' 묶음 줄 (펼침 상태 키) */
  var DONUT_COLORS = ['#7FA98A', '#D6A94C', '#7E9FC0', '#C98F9E', '#9DAF6B', '#A99BC4',
    '#B58F6E', '#6FA3A0', '#D79C5E', '#8894B8', '#7DB198', '#A98BA8',
    '#86AEC1', '#A5AB70', '#6E8F7C', '#7C6E8F'];
  var DONUT_GEO = { cx: 150, cy: 150, R: 84, w: 62 };   /* viewBox 300 · 띠 두께 62 */
  var DONUT_INSIDE_DEG = 18;                  /* 5% 이상 — 띠 안 정가운데 이름 */
  var DONUT_MIN_DEG = 7.5;                    /* 1.5% 미만 — 도넛에 이름 없이 목록에서만 */
  var DONUT_FS = 10.5;                        /* 띠 안 이름 글자 크기 */
  var DONUT_OUT_FS = 10;                      /* 띠 밖 이름 글자 크기 */
  var DONUT_OUT_R = 137;                      /* 띠 밖 이름 중심 거리 */
  var DONUT_SHORT = {
    '식비(배달외식)': '배달외식', '식비(식재료)': '식재료', '식비(간식)': '간식',
    '교통,주유': '교통주유', '헤어뷰티.패션': '뷰티패션', '가구,가전': '가구가전',
    '경조사비,모임회비': '경조사', '문화생활.여행': '문화여행', '병원,약국': '병원약국',
    '관리비,통신비,정수기': '관리비', '대출이자.세금': '대출이자', '학원,교재비': '학원교재'
  };

  function donutParts(cats) {
    var list = [], total = 0, i;
    for (i = 0; i < cats.length; i++) {
      var now = Core.num(cats[i].now);
      if (now > 0) { list.push({ name: cats[i].name, now: now, unknown: !!cats[i].unknown }); total += now; }
    }
    list.sort(function (a, b) { return b.now - a.now || (a.name < b.name ? -1 : 1); });
    var ci = 0;
    for (i = 0; i < list.length; i++) {
      list[i].food = list[i].name.indexOf('식비') === 0;
      list[i].color = list[i].food ? DONUT_FOOD : DONUT_COLORS[ci++ % DONUT_COLORS.length];
    }
    return { parts: list, total: total, count: list.length };
  }

  /* 띠 안에 적을 짧은 이름 — 모르는 분류는 괄호 안(있으면)이나 앞 4자 */
  function donutShortName(name) {
    var s = String(name || '');
    if (DONUT_SHORT[s]) return DONUT_SHORT[s];
    var p = s.match(/^[^(]+\(([^)]+)\)$/);
    if (p) s = p[1];
    s = s.replace(/[,.·\/\s]/g, '');
    return s.length > 4 ? s.slice(0, 4) : s;
  }
  function donutHalfName(nm) { return nm.length > 2 ? nm.slice(0, 2) : nm; }

  /* 글자 폭 어림 (한글은 글자 크기만큼, 영문·숫자는 조금 좁게) */
  function textWidth(s, fs) {
    var w = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i), c = s.charCodeAt(i);
      if (c >= 0x1100) w += fs;
      else if (/[A-Za-z0-9]/.test(ch)) w += fs * 0.66;
      else if (ch === ' ') w += fs * 0.3;
      else w += fs * 0.45;
    }
    return w;
  }
  function boxHit(a, b) {
    return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
  }

  /* 도넛 조각 위의 한글 이름
     · 5% 이상 넓은 조각: 띠 안 정가운데에 온 이름 (넓은 조각부터 자리를 잡음)
     · 1.5~5% 좁은 조각: 두 글자로 줄여 띠 안에 (자리가 없으면 띠 밖 짧은 이름 + 연결선)
     · 1.5% 미만: 색 띠만 남기고 이름은 아래 목록에서
     놓기 전 상자끼리 비교해서 글자가 서로 겹치는 일이 없게 합니다. */
  function donutLabels(parts, total) {
    var G = DONUT_GEO, placed = [], out = [], acc = 0, i, j;
    function freeBox(b) {
      if (b.x1 < 2 || b.x2 > 298 || b.y1 < 2 || b.y2 > 278) return false;
      for (j = 0; j < placed.length; j++) if (boxHit(b, placed[j])) return false;
      return true;
    }
    for (i = 0; i < parts.length; i++) {
      var share = total ? parts[i].now / total : 0;
      var deg = share * 360, mid = acc + deg / 2;
      acc += deg;
      if (deg < DONUT_MIN_DEG) continue;
      var rad = mid * Math.PI / 180, sn = Math.sin(rad), cs = Math.cos(rad);
      var full = donutShortName(parts[i].name);
      var box = null, txt = '';

      /* 띠 안 — 조각 가운데 각도, 넓은 조각은 온 이름, 좁은 조각은 두 글자.
         이웃 글자와 부딪히면 띠 안에서 조금 안/밖으로 반지름을 옮겨 보고,
         그래도 자리가 없으면 띠 밖에 연결선으로 적습니다.
         · 이름이 그 조각의 폭(현 길이)보다 넓으면 옆 조각 위로 넘쳐 잘린 듯 보이므로
           띠 안에는 쓰지 않습니다(띠 밖 이름이나 목록에서 보이게). */
      var names = deg >= DONUT_INSIDE_DEG ? (full.length > 2 ? [full, donutHalfName(full)] : [full])
        : [donutHalfName(full)];
      var radii = [G.R, G.R + 10, G.R - 10];
      var chord = 2 * Math.sin(Math.min(Math.PI, deg * Math.PI / 180) / 2);   /* 반지름 1 기준 조각 현 */
      for (var ri = 0; ri < radii.length && !box; ri++) {
        var x = G.cx + radii[ri] * sn, y = G.cy - radii[ri] * cs;
        for (var k = 0; k < names.length && !box; k++) {
          var w = textWidth(names[k], DONUT_FS);
          if (w > radii[ri] * chord * 0.92) continue;
          var b = { x1: x - w / 2 - 1.5, x2: x + w / 2 + 1.5,
            y1: y - DONUT_FS * 0.62 - 1, y2: y + DONUT_FS * 0.62 + 1, x: x, y: y };
          if (freeBox(b)) { box = b; txt = names[k]; }
        }
      }
      if (box) {
        placed.push(box);
        out.push('<text class="dlbl" x="' + box.x.toFixed(1) + '" y="' + box.y.toFixed(1) + '" text-anchor="middle" dy=".34em">' + esc(txt) + '</text>');
        continue;
      }

      /* 띠 밖 — 짧은 이름 + 연결선 */
      txt = donutHalfName(full);
      var ow = textWidth(txt, DONUT_OUT_FS), oh = DONUT_OUT_FS * 0.62;
      var ox = G.cx + DONUT_OUT_R * sn, oy = G.cy - DONUT_OUT_R * cs;
      var moves = [[0, 0], [0, -13], [0, 13], [-10, -7], [10, -7], [0, -26], [0, 26], [-14, 8], [14, 8], [-16, -14], [16, -14]];
      for (var m = 0; m < moves.length && !box; m++) {
        var bx = ox + moves[m][0], by = oy + moves[m][1];
        if (Math.sqrt((bx - G.cx) * (bx - G.cx) + (by - G.cy) * (by - G.cy)) < G.R + G.w / 2 + 6) continue;  /* 띠 위로는 놓지 않음 */
        var b2 = { x1: bx - ow / 2 - 1, x2: bx + ow / 2 + 1, y1: by - oh - 1, y2: by + oh + 1, x: bx, y: by };
        if (freeBox(b2)) { box = b2; }
      }
      if (!box) continue;
      placed.push(box);
      var r1 = G.R + G.w / 2 + 1, r2 = DONUT_OUT_R - oh - 6;
      out.push('<line class="dlead" stroke="' + parts[i].color + '" x1="' + (G.cx + r1 * sn).toFixed(1) + '" y1="' + (G.cy - r1 * cs).toFixed(1) +
        '" x2="' + (G.cx + r2 * sn).toFixed(1) + '" y2="' + (G.cy - r2 * cs).toFixed(1) + '"/>');
      out.push('<text class="dout" x="' + box.x.toFixed(1) + '" y="' + box.y.toFixed(1) + '" text-anchor="middle" dy=".34em">' + esc(txt) + '</text>');
    }
    return out.join('');
  }

  /* 비중 표기 — 0원은 —, 0.1% 미만은 <0.1% (10% 이상도 18.4% 처럼 한 자리) */
  function shareLabel(share) {
    var p = share * 100;
    if (!p) return '—';
    if (p < 0.1) return '&lt;0.1%';
    return p.toFixed(1) + '%';
  }

  function svgDonut(parts, total, centerLb) {
    centerLb = centerLb || '총 지출';
    var G = DONUT_GEO, C = 2 * Math.PI * G.R, gap = parts.length > 1 ? 1.2 : 0, acc = 0, segs = '', i;
    for (i = 0; i < parts.length; i++) {
      var len = total ? parts[i].now / total * C : 0;
      var dash = Math.max(0, len - gap);
      segs += '<circle class="dseg" cx="' + G.cx + '" cy="' + G.cy + '" r="' + G.R + '" stroke="' + parts[i].color + '"' +
        ' stroke-dasharray="' + dash.toFixed(2) + ' ' + (C - dash).toFixed(2) + '"' +
        ' stroke-dashoffset="' + (-(acc + gap / 2)).toFixed(2) + '"/>';
      acc += len;
    }
    return '<svg class="donut" viewBox="0 0 300 280" role="img" aria-label="지출 비중 도넛 · ' + esc(centerLb) + ' ' + Core.money(total) + '원">' +
      '<g transform="rotate(-90 ' + G.cx + ' ' + G.cy + ')">' + segs + '</g>' +
      donutLabels(parts, total) +
      '<text class="dctr-lb" x="' + G.cx + '" y="134" text-anchor="middle">' + esc(centerLb) + '</text>' +
      '<text class="dctr-amt" x="' + G.cx + '" y="159" text-anchor="middle">' + Core.money(total) + '원</text>' +
      '</svg>';
  }

  /* 도넛 그림 — '지출 분류별' 카드 안 위쪽에 들어갑니다.
     · 지출이 있는 분류를 하나도 묶지 않고 그대로 그리고(식비 3가지는 같은 색),
       띠 안에 이름·가운데에 총 지출을 적습니다.
     · 비중·금액·전월·예산과 분류별 내역 펼침은 바로 아래 '지출 분류별' 목록이 맡으므로
       도넛 그림만 그립니다(같은 내용을 두 번 세우지 않음).
     · 지출이 0원인 달은 그림 없이 카드의 빈 상태 문구만 남깁니다. */
  function donutFigure(cats, centerLb) {
    var dp = donutParts(cats);
    if (!dp.total) return { html: '', total: 0, parts: [] };
    return {
      html: '<div class="catdonut"><div class="donutbox">' + svgDonut(dp.parts, dp.total, centerLb) + '</div></div>',
      total: dp.total, parts: dp.parts
    };
  }

  /* ---------- 요약 ---------- */
  /* 💵 현금 지출 — 카드로 안 쓴 현금 지출(지출·할부·카드할인) 합계와 건수.
     '결제수단별 청구액'의 현금 'billed'(Core.methodSummary: 지출·할부 사용액 + 할부·카드할인)와
     같은 기준이라 카드 숫자와 내역 목록 합계가 1원까지 맞습니다. */
  function cashTotals(ym) {
    var sum = 0, cnt = 0;
    Core.txOf(S, ym).forEach(function (t) {
      if (!(t.kind === '지출' || t.kind === '할부' || t.kind === '카드할인')) return;
      if ((t.method || '') !== '현금') return;
      sum += Core.num(t.amount); cnt++;
    });
    return { sum: sum, cnt: cnt };
  }

  function viewSummary() {
    var ym = ui.ym, st = Core.stats(S, ym), prev = Core.stats(S, Core.addMonths(ym, -1));
    /* 💳 결제 예정 — 이번 달 카드 사용액에서 선결제(실적 탭 체크 + 직접 입력)를 뺀 '앞으로 결제해야 할 금액'.
       전에는 이 자리에 '저축률' 카드가 있었는데, 12-13 은혜님이 "저축률 빼고 선결제 빼고 결제해야 할 금액"으로 바꿔 달라고 하셔서 교체했습니다. */
    var prepay = prepayTotals();
    var out = [];

    out.push(monthBar(ym));
    /* 오늘 남은 돈 (하루치) — 이번 달을 보고 있을 때만 (다른 달은 '오늘'을 셀 수 없어요) */
    if (ym === Core.ymOf(Core.todayStr())) out.push(haruchiCard());
    out.push('<div class="kpis">');
    /* 이 카드를 누르면 이 달 수입 내역을 바로 — 거래 탭 · 내역 목록에서 수입만 보이게 */
    out.push(kpi('mint', '이번 달 수입', Core.money(st.income), '전월 대비 ' + Core.signedWon(st.income - prev.income), '',
      { act: 'sum-income', go: '내역 ›', aria: esc(ym.slice(5, 7)) + '월 수입 내역 보기' }));
    out.push(kpi('rose', '실질 지출', Core.money(st.real),
      (st.installment ? '할부 ' + Core.money(st.installment) + ' 포함' : '지출 ' + Core.money(st.expense)) +
      (st.discount ? ' · 할인 ' + Core.signed(st.discount) : ''), '',
      { act: 'sum-real', go: '내역 ›', aria: esc(ym.slice(5, 7)) + '월 실질 지출 내역 보기' }));
    /* 💵 현금 지출 — 전에는 이 자리에 '이번 달 수지' 카드가 있었는데,
       12-13 은혜님이 "이번달수지는 지워줘 / 대신 뭐넣지 거기.." 하시고 '현금 지출'을 고르셨어요. */
    var cash = cashTotals(ym), prevCash = cashTotals(Core.addMonths(ym, -1));
    out.push(kpi('', '현금 지출', Core.money(cash.sum),
      '현금 ' + cash.cnt + '건' + (prevCash.sum ? ' · 전월 ' + Core.money(prevCash.sum) : ''), '',
      { act: 'sum-cash', go: '내역 ›', aria: esc(ym.slice(5, 7)) + '월 현금 지출 내역 보기' }));
    out.push(kpi('sage', '결제 예정', Core.money(prepay.billed),
      prepay.prepay > 0 ? ('선결 ' + Core.money(prepay.prepay) + '원 빼고') : '선결제 0원 · 카드 사용액', '',
      { act: 'sum-prepay', go: '내역 ›', aria: esc(ym.slice(5, 7)) + '월 결제 예정 내역 보기' }));
    /* 순자산 카드는 12-14 은혜님 요청으로 요약에서 뺐습니다(자산은 '추이 > 자산'에 그대로). */
    out.push('</div>');

    /* 📅 한달 달력 · 주별 지출 그림 바로가기 (문을 한 번에 찾게) */
    var calSum = Core.monthCalendar(S, ym);
    out.push('<div class="card calcue">' +
      '<h2>' + ic('coin', 15) + ' 한달 달력 · 주별 지출 그림 <span class="sub">' + esc(ym.slice(5, 7)) + '월</span></h2>' +
      '<div class="weekchart">' + weekBars(calSum, { avg: true, act: 'gocal' }) + '</div>' +
      '<div class="calcue-foot"><span class="tiny muted num">' + calSum.spentDays + '일 지출 · 주 평균 ' + Core.money(calSum.avgWeek) + '원</span>' +
      '<button class="chip mini gobtn" data-act="gocal">한달 달력으로 보기 ›</button></div></div>');

    /* 🍴 지출 분류별 — 카드 위쪽에 지출 비중 도넛, 그 아래에 분류별 목록(전월·예산·내역 펼침)
       · 헤더의 `깜짝지출 포함 ⇄ / 깜짝지출 빼고 ⇄`(12-14 은혜님 요청)로
         깜짝지출 분류를 도넛·목록에서 빼고, 도넛 가운데와 각 분류 %(묶은 '식비 전체' 포함)를
         깜짝지출을 뺀 합계 100% 기준으로 다시 셉니다.
       · 예산 사용률 게이지·배지는 그 분류 예산 대비 그대로라 토글과 상관없이 같은 값을 보여 줍니다. */
    var SURPRISE_CAT = '깜짝지출';
    var allCats = Core.catSummary(S, ym, { all: true });
    var surpriseNow = 0, hasSurpriseCat = false;
    allCats.forEach(function (r) {
      if (r.name !== SURPRISE_CAT) return;
      hasSurpriseCat = true; surpriseNow += Core.num(r.now);
    });
    /* 토글 상태(버튼 글씨)와 실제로 빼는지는 따로 — 이 달에 빼야 할 깜짝지출이 있을 때만 뺍니다 */
    var svOn = hasSurpriseCat && !!ui.catNoSurprise;
    var hideSurprise = svOn && surpriseNow > 0;
    var shownCats = hideSurprise ? allCats.filter(function (r) { return r.name !== SURPRISE_CAT; }) : allCats;
    var donut = donutFigure(shownCats, hideSurprise ? '깜짝지출 제외' : '총 지출');
    var catTotal = donut.total;
    var catMax = 0;

    var cats = shownCats.filter(function (r) { return ui.catAll || r.now || r.prev || r.budget; });

    /* 🍽️ 식비 묶기 — '식비(배달외식)'·'식비(간식)'·'식비(식재료)' 처럼 이름이 '식비'로 시작하는 분류가
       2개 이상이면 목록에서 '식비 전체' 한 줄로 묶어 금액·비중·전월·막대를 보여 주고,
       그 줄을 누르면 세부 식비가 └ 하위 줄로 펼쳐집니다(세부 줄을 누르면 그 분류 내역까지).
       · 설정에 없는 이름(unknown)은 '정리'로 이어져야 해서 묶지 않고 그대로 한 줄로 둡니다.
       · 도넛 그림은 위에서처럼 식비 3조각 그대로예요. */
    var isFood = function (r) { return r.name.indexOf('식비') === 0 && !r.unknown; };
    var foodCats = cats.filter(isFood);
    var foodGrouped = foodCats.length >= 2;
    var topRows = cats.filter(function (r) { return !(foodGrouped && isFood(r)); });
    if (foodGrouped) {
      var grp = { group: true, name: FOOD_GROUP_KEY, label: '식비 전체', subs: foodCats.slice(), now: 0, prev: 0, budget: 0 };
      foodCats.forEach(function (r) {
        grp.now += Core.num(r.now); grp.prev += Core.num(r.prev); grp.budget += Core.num(r.budget);
      });
      grp.diff = grp.now - grp.prev;
      grp.useRate = grp.budget ? grp.now / grp.budget : null;
      grp.subs.sort(function (a, b) { return b.now - a.now || b.prev - a.prev; });
      topRows.push(grp);
    }
    /* 금액 큰 순서 — 묶음 줄은 세부 식비 합계로 줄을 세웁니다 */
    topRows.sort(function (a, b) { return b.now - a.now || b.prev - a.prev; });

    /* 막대는 목록에 실제로 보이는 줄(묶은 '식비 전체' 포함) 중 가장 큰 금액을 100%로 */
    catMax = 0;
    topRows.forEach(function (r) { if (Core.num(r.now) > catMax) catMax = Core.num(r.now); });

    var catRows = topRows.slice(0, ui.catAll ? 99 : 8);
    /* 이 달 쓴 돈이 '깜짝지출'뿐이라 '빼고' 보면 0원이 되는 달 —
       0원짜리 줄 대신 한 줄 안내만 남깁니다(빈 도넛·빈 목록 대신). */
    var svEmpty = hideSurprise && !donut.total;
    if (svEmpty) catRows = [];
    /* 안내 한 줄 — ① 빼면 0원이 되는 달 ② 깜짝지출이 아예 없는 달 */
    var svNote = svEmpty ? '깜짝지출 ' + Core.money(surpriseNow) + '원을 빼면 이 달 쓴 돈이 없어요'
      : (svOn && !surpriseNow && donut.total ? '이 달은 깜짝지출이 없어요' : '');
    /* 헤더 토글 — '오늘 남은 돈' 카드의 '고정비 빼고 ⇄' 칩과 같은 모양 */
    var svBtn = !hasSurpriseCat ? '' :
      '<button type="button" class="catsv' + (svOn ? ' hide' : '') + '" data-act="catsv"' +
      ' aria-pressed="' + (svOn ? 'true' : 'false') + '"' +
      ' aria-label="' + (svOn ? '지금 깜짝지출 빼고 보는 중 · 눌러서 깜짝지출 포함' : '지금 깜짝지출 포함 보는 중 · 눌러서 깜짝지출 빼기') + '">' +
      (svOn ? '깜짝지출 빼고' : '깜짝지출 포함') + ic('swap', 10) + '</button>';
    out.push('<div class="card catcard"><h2 class="cath">' + ic('food', 15) + ' 지출 분류별 ' + svBtn +
      '<span class="sub">이번 달 · 예산 사용률</span></h2>' +
      donut.html +
      (svNote ? '<p class="catsv-note">' + svNote + '</p>' : '') +
      '<div class="rows">');
    if (!catRows.length && !svEmpty) out.push('<div class="empty">' + (hideSurprise ? '깜짝지출을 빼면 이 달 지출이 없어요' : '이 달 지출이 아직 없어요') + '</div>');

    /* 한 줄의 아래쪽 — 예산 게이지 · 사용률 % · 안전/주의/초과 배지 + 예산(또는 전월) 설명
       · 예산이 있는 분류는 '이번 달 얼마 썼는지 / 예산'을 게이지로, 80% 미만 안전(세이지)·
         80~100% 주의(골드)·100% 이상 초과(로즈) 색과 배지로 바로 읽히게 합니다(핵심 루틴 한도 체크와 같은 기준).
       · 예산이 없는 분류(설정에 없음 등)는 예전처럼 전체 지출 대비 비중 막대 + 전월 금액. */
    function catBar(r) {
      if (r.useRate !== null) {
        var bst = limitState(r.useRate);
        return '<span class="bar"><i class="' + bst + '" style="width:' + Math.min(100, Math.max(2, r.useRate * 100)).toFixed(1) + '%"></i></span>';
      }
      /* 전체 지출 대비 비중 — 예산이 없어도 이 줄이 몇 % 인지 바로 읽히게 */
      var shareW = r.now && catMax ? Math.max(3, r.now / catMax * 100) : 0;
      return shareW ? '<span class="bar share"><i style="width:' + shareW.toFixed(1) + '%"></i></span>' : '';
    }
    /* 게이지 오른쪽 — 사용률 % 와 상태 배지 (예산이 있을 때만) */
    function catRateBg(r) {
      if (r.useRate === null) return '';
      var st = limitState(r.useRate);
      return '<span class="urate num ' + st + '">' + Core.pct(r.useRate, 0) + '</span>' +
        '<span class="st ' + st + '">' + RLIM_LB[st] + '</span>';
    }
    function catMeta(r) {
      if (r.useRate !== null) return '예산 ' + Core.money(r.budget);
      return r.prev ? '전월 ' + Core.money(r.prev) + ' (' + Core.signed(r.diff) + ')' : '전월 —';
    }
    function catShare(r) { return shareLabel(catTotal ? r.now / catTotal : 0); }

    catRows.forEach(function (r) {
      if (r.group) {
        /* '식비 전체' — 누르면 세부 식비가 바로 아래로 펼쳐짐 */
        var gopen = !!ui.openCats[r.name];
        out.push('<button class="row rowtap foodgrp' + (gopen ? ' open' : '') + '" data-act="sum-food" data-cat="' + r.name + '"' +
          ' aria-expanded="' + (gopen ? 'true' : 'false') + '">' +
          '<span class="l1"><i class="dot" style="background:' + DONUT_FOOD + '"></i>' +
          '<span class="nm">' + r.label + '</span>' +
          '<span class="dgrp">' + r.subs.length + '개 묶음</span>' +
          '<span class="pc num' + (r.now ? '' : ' zero') + '">' + catShare(r) + '</span>' +
          '<span class="amt num">' + Core.money(r.now) + '</span>' +
          '<span class="chev" aria-hidden="true">' + (gopen ? '▾' : '▸') + '</span></span>' +
          '<span class="l2">' + catBar(r) + catRateBg(r) +
          '<span class="meta">' + esc(catMeta(r)) + '</span></span></button>');
        if (gopen) {
          r.subs.forEach(function (sub) {
            var sopen = !!ui.openCats[sub.name];
            out.push('<button class="row rowtap foodsub' + (sopen ? ' open' : '') + '" data-act="sum-cat" data-cat="' + esc(sub.name) + '"' +
              ' aria-expanded="' + (sopen ? 'true' : 'false') + '">' +
              '<span class="l1">' +
              '<span class="nm"><span class="dbr" aria-hidden="true">└</span>' + esc(sub.name) + '</span>' +
              '<span class="pc num' + (sub.now ? '' : ' zero') + '">' + catShare(sub) + '</span>' +
              '<span class="amt num">' + Core.money(sub.now) + '</span>' +
              '<span class="chev" aria-hidden="true">' + (sopen ? '▾' : '▸') + '</span></span>' +
              '<span class="l2">' + catBar(sub) + catRateBg(sub) +
              '<span class="meta">' + esc(catMeta(sub)) + '</span></span></button>');
            /* 세부 식비 줄을 누르면 그 분류의 이 달 거래 내역이 그 줄 아래에 */
            if (sopen) out.push(detailRows(Core.catTx(S, ym, sub.name), 'cat', 'foodsubrows'));
          });
        }
        return;
      }
      var open = !!ui.openCats[r.name];
      /* 설정에 없는 분류는 펼치는 대신 '정리' 화면으로 — 옮기기(합치기)·숨기기·지우기를 거기서 고릅니다 */
      out.push('<button class="row rowtap' + (open && !r.unknown ? ' open' : '') + '" data-act="' + (r.unknown ? 'catclean' : 'sum-cat') + '" data-cat="' + esc(r.name) + '"' +
        (r.unknown ? ' aria-label="' + esc(r.name) + ' 설정에 없는 분류 정리"' : ' aria-expanded="' + (open ? 'true' : 'false') + '"') + '>' +
        '<span class="l1">' +
        '<span class="nm">' + esc(r.name) + (r.unknown ? ' <span class="badge warn">설정에 없음</span>' : '') + '</span>' +
        '<span class="pc num' + (r.now ? '' : ' zero') + '">' + catShare(r) + '</span>' +
        '<span class="amt num">' + Core.money(r.now) + '</span>' +
        '<span class="chev' + (r.unknown ? ' clean' : '') + '" aria-hidden="true">' + (r.unknown ? '정리' : (open ? '▾' : '▸')) + '</span></span>' +
        '<span class="l2">' + catBar(r) + catRateBg(r) +
        '<span class="meta">' + esc(catMeta(r)) + '</span></span></button>');
      if (open && !r.unknown) out.push(detailRows(Core.catTx(S, ym, r.name), 'cat'));
    });
    if (topRows.length > 8 && !svEmpty) out.push('<button class="btn ghost sm" data-act="catall" style="margin-top:8px">' + (ui.catAll ? '접기' : '분류 ' + topRows.length + '개 모두 보기') + '</button>');
    if (hiddenCatNames().length && !svEmpty) out.push('<button class="chip mini" data-act="cathidden" style="margin-top:8px">숨긴 분류 ' + hiddenCatNames().length + '개 · 다시 보기</button>');
    out.push('<div class="totrow"><span>' + (hideSurprise ? '지출 합계 · 깜짝지출 빼고' : '지출 합계') + '</span><span class="muted tiny">카드할인 ' + Core.signed(st.discount) + '</span><span class="amt num">' +
      Core.money(hideSurprise ? Core.num(st.real) - surpriseNow : st.real) + '</span></div>');
    out.push('</div>');
    if (!svEmpty && !cats.some(function (r) { return r.budget; })) out.push('<p class="hint">막대는 이번 달 지출 중 이 분류가 차지하는 비중이에요. 설정에서 분류별 월 예산을 넣으면 예산 사용률 막대로 바뀝니다.</p>');
    out.push('</div>');

    /* 💸 돈의 흐름 — 2026-12-17 은혜님 지시: '요약' 탭에서 '핵심 루틴' 바로 위에 */
    out.push(flowCard(ym));

    /* 🎯 핵심 루틴 한도 체크 — '지출 분류별' 카드 바로 아래 · '결제수단별 청구액' 카드 바로 위
       (2026-12-13 은혜님 지정: 분류 예산 사용률 바로 밑에서 핵심 루틴만 따로 다시 확인) */
    out.push(routineLimitCard(ym));

    /* 결제수단 */
    var ms = Core.methodSummary(S, ym);
    out.push('<div class="card"><h2>' + ic('card', 15) + ' 결제수단별 청구액 <span class="sub">사용액 · 할인 · 청구</span></h2><div class="rows">');
    ms.rows.forEach(function (r) {
      if (!r.used && !r.discount) return;
      var open = !!ui.openMethods[r.name];
      out.push('<button class="row rowtap' + (open ? ' open' : '') + '" data-act="sum-method" data-method="' + esc(r.name) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="l1"><span class="nm">' + esc(r.name) + '</span>' +
        '<span class="amt num">' + Core.money(r.billed) + '</span>' +
        '<span class="chev" aria-hidden="true">' + (open ? '▾' : '▸') + '</span></span>' +
        '<span class="l2"><span class="meta">사용 ' + Core.money(r.used) + (r.discount ? ' · 할인 ' + Core.signed(r.discount) : '') + '</span></span></button>');
      if (open) out.push(detailRows(Core.methodTx(S, ym, r.name), 'method'));
    });
    out.push('<div class="totrow"><span>합계</span><span class="muted tiny">' + (ms.total.discount ? '할인 ' + Core.signed(ms.total.discount) : '') + '</span>' +
      '<span class="amt num">' + Core.money(ms.total.billed) + '</span></div></div>');
    if (!ms.total.used) out.push('<p class="hint">이 달 결제수단이 적힌 지출이 없어요.</p>');
    out.push('</div>');

    /* 6개월 추이 */
    var tr = Core.trend(S, ym, 6);
    out.push('<div class="card"><h2>' + ic('trend', 15) + ' 최근 6개월 수입 vs 실질 지출</h2>' + svgBars(tr) +
      '<div class="legend"><span><i style="background:#A9CDB4"></i>수입</span><span><i style="background:#EBD9C4"></i>실질 지출</span></div>');
    out.push('</div>');
    return out.join('');
  }

  /* ---------- 요약 맨 위: 오늘 남은 돈 (하루치) ----------
     은혜님 요구: 깔끔한 어른용 모던 카드 — 유아틱 그림 대신 큰 숫자·한 줄 요약·진행률 막대.
     예산이 없으면 계산 대신 예산을 정하는 단추를 보여 줍니다. */
  function wonAbs(v) { v = Math.round(Core.num(v)); return (v < 0 ? '−' : '') + Core.money(Math.abs(v)); }
  function haruchiCard() {
    var h = Core.haruchi(S, ui.ym), out = [];
    var basisLb = h.basis === 'all' ? '고정비 포함' : '고정비 빼고';
    var spendLb = h.basis === 'all' ? '총지출' : '변동지출';
    out.push('<div class="haru' + (h.budget > 0 ? '' : ' set') + '">');

    if (!(h.budget > 0)) {
      out.push('<div class="haru-top"><span class="haru-title">오늘 남은 돈</span>' +
        '<span class="haru-badge none"><i></i>예산 미설정</span></div>');
      out.push('<p class="haru-set">이번 달 예산을 정하면<br>오늘 하루 얼마 쓸 수 있는지 계산해 드려요</p>');
      out.push('<div class="haru-foot"><span class="t">이번 달 ' + spendLb + ' <b>' + Core.money(h.spent) + '원</b>' +
        (h.isCurrent ? ' · 남은 <b>' + h.daysLeft + '일</b>' : '') + '</span></div>');
      out.push('<button class="haru-setbtn" data-act="monthbudget">이번 달 예산 정하기</button>');
      out.push('</div>');
      return out.join('');
    }

    var stateLb = h.state === 'free' ? '여유 있어요' : h.state === 'tight' ? '조금 빠듯해요' : '초과했어요';
    var neg = h.todayLeft < 0;
    var pctShow = Math.max(0, h.pct);
    var pct = Math.max(0, Math.min(100, h.pct * 100));
    out.push('<div class="haru-top"><span class="haru-title">오늘 남은 돈</span>' +
      '<button class="haru-basis" data-act="harubasis" aria-label="' + basisLb + '로 계산 중 · 눌러서 바꾸기">' + basisLb + ic('swap', 10) + '</button>' +
      '<span class="haru-badge ' + h.state + '"><i></i>' + stateLb + '</span></div>');
    out.push('<div class="haru-val num' + (neg ? ' over' : '') + '">' + wonAbs(h.todayLeft) + '<small>원</small></div>');
    /* 예산을 이미 넘겼을 때는 '-1,686,696원 하루치' 같은 어색한 숫자 대신 넘은 금액을 말로 보여 줍니다 */
    out.push('<div class="haru-sub">' + (h.todayAllowance < 0
      ? '이번 달 예산을 <b>' + Core.money(Math.abs(Math.round(h.monthLeft))) + '원</b> 넘었어요 · 오늘 쓴 돈 <b>' + wonAbs(h.todaySpent) + '원</b>'
      : '오늘 하루치 <b>' + wonAbs(h.todayAllowance) + '원</b> · 오늘 쓴 돈 <b>' + wonAbs(h.todaySpent) + '원</b>') + '</div>');
    out.push('<div class="haru-bar"><i class="' + (h.pct > 1 ? 'over' : '') + '" style="width:' + pct.toFixed(1) + '%"></i></div>');
    /* 2026-12-17 은혜님 "예산수정은어디있어." — 카드 맨 아래 작은 연필 대신,
       '이번 달 예산' 줄을 따로 세워 그 오른쪽에 '✎ 예산 수정'을 또렷하게 둡니다. (예산 값은 그대로) */
    out.push('<div class="haru-bud"><span class="t">이번 달 예산 <b>' + Core.money(h.budget) + '원</b></span>' +
      '<button class="haru-edit" data-act="monthbudget" aria-label="이번 달 예산 수정">' + ic('pencil', 12) + '예산 수정</button></div>');
    out.push('<div class="haru-foot"><span class="t"><b class="pc">' + Core.pct(pctShow, 0) + '</b> 씀 · ' + spendLb + ' <b>' + Core.money(h.spent) + '원</b></span></div>');
    out.push('<p class="haru-hint">남은 ' + h.daysLeft + '일(오늘 포함) · 하루치 = 어제까지 남은 예산 ÷ 남은 날짜</p>');
    out.push('</div>');
    return out.join('');
  }

  /* ============================================================
     🎯 핵심 루틴 한도 체크 — 요약 · '지출 분류별' 카드 바로 아래 · '결제수단별 청구액' 카드 바로 위
     ============================================================
     매달 지키고 싶은 생활비 몇 가지를 골라 '이번 달 얼마 썼는지 / 한도'를
     게이지로 보여 줍니다. 저장은 settings.routineLimits = [{ cat, limit }] 하나뿐이고
     거래·예산·분류·고정비는 건드리지 않습니다.
     · 80% 미만 안전(세이지) · 80~100% 주의(골드) · 100% 이상 초과(로즈)
     · 아직 저장한 값이 없으면 설정의 지출 분류에서 실제로 있는 생활비 이름을 골라
       '기본 추천 항목'으로 보여 주고(저장은 하지 않음), '한도 설정 ✎'에서 바꾸면 그때 남습니다. */
  var RLIM_LB = { safe: '안전', warn: '주의', over: '초과' };
  /* 기본 추천으로 먼저 살펴볼 생활비 분류 — 실제로 있는 이름만 씁니다(없으면 건너뜀) */
  var RLIM_PICK = ['식비(배달외식)', '식비(식재료)', '생활용품', '식비(간식)'];
  /* 은혜님 분류 이름은 바뀌어 왔습니다(생활용품 → 잡화소모). 그대로 없으면 가까운 이름을 찾습니다 */
  var RLIM_ALIAS = {
    '식비(배달외식)': ['배달', '외식'],
    '식비(식재료)': ['식재료', '장보기'],
    '생활용품': ['잡화소모', '생활용품', '생활', '잡화'],
    '식비(간식)': ['간식', '카페']
  };
  /* 기본 추천을 채울 때는 학원·보험·대출처럼 매달 거의 고정으로 나가는 큰 분류는 뺍니다 */
  var RLIM_SKIP = /(학원|보험|대출|관리비|통신|세금|경조|모임|OTT)/;

  /* 원하는 이름 → 실제 설정에 있는 이름 (정확한 이름 우선, 없으면 가까운 이름) */
  function rlimPickCat(want, cats) {
    if (cats.indexOf(want) >= 0) return want;
    var alias = RLIM_ALIAS[want] || [], i, hit;
    for (i = 0; i < alias.length; i++) {
      if (cats.indexOf(alias[i]) >= 0) return alias[i];
      hit = cats.filter(function (c) { return c.indexOf(alias[i]) >= 0; })[0];
      if (hit) return hit;
    }
    return '';
  }

  function normRoutineLimits(v) {
    return arrOf(v).map(function (r) {
      return {
        cat: String((r && r.cat) || '').trim(),
        limit: Math.round(Core.num(r && r.limit))
      };
    }).filter(function (r) { return r.cat && r.limit > 0; });
  }
  /* 저장된 값 (없으면 빈 배열) — 이때만 설정에서 고른 항목이에요 */
  function routineLimitsSaved() {
    return normRoutineLimits(S.settings && S.settings.routineLimits);
  }
  /* 보여 줄 목록: 저장값이 있으면 그것, 없으면 기본 추천 세트 */
  function routineLimitsFor(ym) {
    var saved = routineLimitsSaved();
    if (saved.length) return { list: saved, isDefault: false };
    return { list: routineLimitsDefault(ym), isDefault: true };
  }
  function normLimitAmount(v) {
    v = Core.num(v);
    return v > 0 ? Math.max(10000, Math.ceil(v / 10000) * 10000) : 0;
  }
  /* 기본 추천 한도 금액 — 그 분류에 월 예산이 있으면 예산, 없으면 지난달 지출을 1만 원 단위로 올림
     (지난달에 안 썼으면 이번 달 지출 기준, 둘 다 0원이면 추천에서 뺍니다) */
  function routineLimitsDefault(ym) {
    var cats = (S.settings.expCats || []).map(function (c) { return c.name; });
    var cur = {}, prev = {}, bud = {};
    Core.catSummary(S, ym, { all: true }).forEach(function (r) { cur[r.name] = Core.num(r.now); bud[r.name] = Core.num(r.budget); });
    Core.catSummary(S, Core.addMonths(ym, -1), { all: true }).forEach(function (r) { prev[r.name] = Core.num(r.now); });
    var pick = [], i;
    for (i = 0; i < RLIM_PICK.length; i++) {
      var n = rlimPickCat(RLIM_PICK[i], cats);
      if (n && pick.indexOf(n) < 0) pick.push(n);
    }
    /* 우선순위 이름으로 3개가 안 되면 지난달 지출이 큰 생활비 분류로 채웁니다 */
    if (pick.length < 3) {
      cats.slice().sort(function (a, b) { return Core.num(prev[b]) - Core.num(prev[a]) || Core.num(cur[b]) - Core.num(cur[a]); })
        .forEach(function (c) {
          if (pick.length >= 4 || pick.indexOf(c) >= 0 || RLIM_SKIP.test(c)) return;
          if (Core.num(prev[c]) > 0) pick.push(c);
        });
    }
    var list = [];
    pick.forEach(function (c) {
      var lim = Core.num(bud[c]) || normLimitAmount(Core.num(prev[c]) || Core.num(cur[c]));
      if (lim > 0) list.push({ cat: c, limit: lim });
    });
    return list.slice(0, 4);
  }
  function limitState(rate) { return rate >= 1 ? 'over' : rate >= 0.8 ? 'warn' : 'safe'; }
  function limitBar(rate, st) {
    var w = rate > 0 ? Math.max(2, Math.min(100, rate * 100)) : 0;
    return '<span class="rlim-bar"><i class="' + st + '" style="width:' + w.toFixed(1) + '%"></i></span>';
  }
  function rlimAmount(used, lim) {
    return '<span class="amt num">' + Core.money(used) + ' <i>/ ' + Core.money(lim) + '</i></span>';
  }

  /* ============================================================
     💸 돈의 흐름 (생키 다이어그램) — 요약 · '핵심 루틴 한도 체크' 바로 위
     ------------------------------------------------------------
     2026-12-17 은혜님이 확정한 시안(work/budget-money-flow-mockup.png)대로
     그 달 장부로  유입 → 지출 → 고정/변동 → 분류  흐름을 그립니다.
       · + 금액 / ✓ 비율 전환   · 깜짝지출 빼고 보기   · 표시할 항목(칩)
       · 넓게 보기(가로로 보기)   · 이미지 저장(PNG)   · 공유하기
     계산은 core.js 의 Core.moneyFlow 가 맡고, 여기서는 그림 위치만 정합니다.
     ============================================================ */
  var FLOW_SRC_COLORS = ['#6FAE8B', '#7BA4CE', '#C9A063', '#A08CB8'];
  var FLOW_COL = { income: '#4CA98C', def: '#CE7B67', spend: '#2E7A67', fixed: '#79B396', variable: '#D2A25E', left: '#8FA8A0' };
  var FLOW_SHORT = {
    '식비': '식비', '깜짝지출': '깜짝지출', '잡화소모': '잡화소모', '반려동물': '반려동물',
    'OTT': 'OTT', '보험': '보험', '기타': '기타', '그 밖': '그 밖', '잔액': '잔액',
    '대출이자.세금': '대출이자', '학원,교재비': '학원교재', '관리비,통신비,정수기': '관리비',
    '경조사비,모임회비': '경조사', '문화생활.여행': '문화여행', '헤어뷰티.패션': '뷰티패션',
    '교통,주유': '교통주유', '가구,가전': '가구가전', '병원,약국': '병원약국',
    '식비(배달외식)': '배달외식', '식비(식재료)': '식재료', '식비(간식)': '간식'
  };
  function flowShort(nm) {
    var s = String(nm || '');
    if (FLOW_SHORT[s]) return FLOW_SHORT[s];
    return donutShortName(s);
  }
  /* 흰색으로 톤 다운 (시안과 같은 파스텔 리본) */
  function flowMix(hex, w) {
    var n = parseInt(String(hex).replace('#', ''), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function f(c) { return Math.round(c + (255 - c) * w); }
    return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')';
  }
  function flowN(v) { return Math.round(v * 10) / 10; }
  /* 그림 안 금액은 짧게 — 185만 · 1.2억 */
  function flowCompact(v) {
    v = Math.round(Core.num(v));
    if (v >= 100000000) return (v / 100000000).toFixed(1).replace(/\.0$/, '') + '억';
    if (v >= 1000000) return Math.round(v / 10000) + '만';
    if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '만';
    return Core.money(v);
  }
  function flowFontFamily() {
    try { return getComputedStyle(document.body).fontFamily || "'KyoboHandwriting2019','Noto Sans KR',sans-serif"; }
    catch (e) { return "'KyoboHandwriting2019','Noto Sans KR',sans-serif"; }
  }

  /* 이 달 흐름 데이터 (+ 잎 색 — 숨겨도 색이 바뀌지 않게 전체 목록 기준으로 먼저 정함) */
  function flowData(ym) {
    var all = Core.moneyFlow(S, ym, { noSurprise: !!ui.flowNoSurprise });
    var ci = 0;
    all.leaves.forEach(function (L) {
      L.color = (L.key === '__food__') ? DONUT_FOOD : DONUT_COLORS[ci++ % DONUT_COLORS.length];
    });
    var allExpense = 0;
    all.leaves.forEach(function (L) { allExpense += L.now; });
    var f = Core.moneyFlow(S, ym, { hidden: ui.flowHidden, noSurprise: !!ui.flowNoSurprise });
    var colorOf = {};
    all.leaves.forEach(function (L) { colorOf[L.key] = L.color; });
    f.allLeaves = all.leaves;
    f.allExpense = allExpense;
    f.allTotal = Math.max(f.income, allExpense);
    f.leaves.forEach(function (L) { L.color = colorOf[L.key] || DONUT_COLORS[0]; });
    return f;
  }

  /* 한 묶음의 % — 합이 target(반올림한 정확한 합)에 맞게 (최대 나머지 방식) */
  function flowPct(items, total) {
    var m = {};
    if (!items.length) return m;
    total = Math.max(1, total);
    var ex = items.map(function (n) { return n.v / total * 100; });
    var base = ex.map(function (e) { return Math.floor(e); });
    var target = Math.round(ex.reduce(function (a, b) { return a + b; }, 0));
    var add = target - base.reduce(function (a, b) { return a + b; }, 0);
    var order = ex.map(function (e, i) { return { i: i, r: e - Math.floor(e) }; }).sort(function (a, b) { return b.r - a.r; });
    for (var i = 0; i < order.length && add > 0; i++) { base[order[i].i]++; add--; }
    items.forEach(function (n, i) { m[n.id] = base[i]; });
    return m;
  }

  /* ---------- 그림 위치 계산 ---------- */
  /* 열 5개 — ① 수입원 ② 수입(+부족) ③ 지출 ④ 고정/변동 ⑤ 분류(+잔액)
     시안처럼 위에서 시작해 수평으로 흐르고, 적자면 '부족'이 지출로 합쳐지고
     흑자면 '잔액'이 오른쪽 아래로 빠집니다.
     · 2026-12-17 은혜님 "기타로 하지말고 다 나눠줘" — 분류가 15개쯤 되어도 막대가 실처럼
       얇아지지 않게 분류(잎)는 최소 높이를 주고, 이름표는 최소 간격을 두고 아래로 밀어 그립니다.
       (밀린 이름표는 막대와 짧은 선으로 이어 둡니다)
     · 2026-12-17 은혜님 "하나씩 누를때마다 금액연결" — 막대·이름표마다 누를 수 있는 자리(G.hits)를
       만들어 두고, 누르면 그 항목만 남기고 나머지를 흐리게 그립니다. */
  function flowGeom(f, opt) {
    opt = opt || {};
    var wide = !!opt.wide;
    /* 넓게 보기 — 모달 폭에 맞춰 그리되 세로로 더 길게(칸마다 여유) · 글씨도 조금 크게 */
    var W = wide ? 340 : 320;
    var BAR = wide ? 6 : 5;
    var GAP = wide ? 10 : 8, LEAFGAP = wide ? 4 : 3.2, TOP = wide ? 16 : 12;
    var VALH = wide ? 600 : 452;
    var COLX = wide ? [2, 58, 118, 178, W - BAR - 18] : [2, 52, 104, 160, W - BAR - 18];
    var FS = wide ? 1.16 : 1;
    var total = Math.max(1, f.total);
    var k = VALH / total;
    var MINLEAF = wide ? 5 : 4.2;      /* 분류 막대 최소 높이 — 눌러도 잡히는 두께 */
    function hv(v) { return Math.max(1.6, v * k); }

    var cols = [[], [], [], [], []];
    f.sources.forEach(function (s, i) {
      cols[0].push({ id: 'src' + i, name: s.name, v: s.v, col: FLOW_SRC_COLORS[i % FLOW_SRC_COLORS.length], kind: 'src' });
    });
    var incomeN = null, defN = null, spendN = null, fixN = null, varN = null, leftN = null;
    if (f.income > 0) { incomeN = { id: 'income', name: '수입', v: f.income, col: FLOW_COL.income, kind: 'mid' }; cols[1].push(incomeN); }
    if (f.kind === 'deficit' && f.gap > 0 && f.income > 0) { defN = { id: 'def', name: '부족', v: f.gap, col: FLOW_COL.def, kind: 'def', dash: 1 }; cols[1].push(defN); }
    if (f.expense > 0) { spendN = { id: 'spend', name: '지출', v: f.expense, col: FLOW_COL.spend, kind: 'mid' }; cols[2].push(spendN); }
    if (f.fixed > 0) { fixN = { id: 'fixed', name: '고정 지출', v: f.fixed, col: FLOW_COL.fixed, kind: 'mid' }; cols[3].push(fixN); }
    if (f.variable > 0) { varN = { id: 'var', name: '변동 지출', v: f.variable, col: FLOW_COL.variable, kind: 'mid' }; cols[3].push(varN); }
    /* 분류는 고정이 많이 잡힌 순서로 위에서부터 — 고정 리본이 위쪽으로 모이게 */
    f.leaves.slice().sort(function (a, b) { return (b.fixed - a.fixed) || (b.now - a.now); }).forEach(function (L) {
      cols[4].push({ id: 'leaf:' + L.key, name: L.name, v: L.now, lf: L.fixed, col: L.color, kind: 'leaf', leaf: L });
    });
    if (f.kind === 'surplus' && f.gap > 0) { leftN = { id: 'left', name: '잔액', v: f.gap, col: FLOW_COL.left, kind: 'left' }; cols[4].push(leftN); }

    var maxH = 0;
    cols.forEach(function (c, ci) {
      var y = TOP;
      c.forEach(function (n, i) {
        n.h = (n.kind === 'leaf') ? Math.max(MINLEAF, n.v * k) : hv(n.v);
        n.x = COLX[ci]; n.w = BAR; n.ci = ci; n.oi = i;
        if (i) y += (ci === 4 ? LEAFGAP : GAP);
        n.y = y; n.cy = y + n.h / 2; y += n.h;
      });
      c.totalH = y;
      if (y > maxH) maxH = y;
    });

    /* 분류 이름표 자리 — 노드 가운데가 기본, 서로 붙으면 최소 간격(step)만큼 아래로 밀어 둡니다.
       (밀린 만큼은 막대와 연결선으로 이어서 어느 막대의 이름인지 알 수 있게) */
    var leafNodes = [];
    cols[4].forEach(function (n) { if (n.kind === 'leaf') leafNodes.push(n); });
    var step = wide ? 17.5 : 15.5;
    var lbTop = TOP;
    var lbBot = leftN ? Math.min(leftN.y + leftN.h * 0.5 - 16, cols[4].totalH + 4) : (cols[4].totalH + 4);
    if (leafNodes.length && leafNodes.length * step > lbBot - lbTop) step = Math.max(7.5, (lbBot - lbTop) / leafNodes.length);
    function layLeaves(st) {
      var l = -1e9;
      leafNodes.forEach(function (n) { n.ly = Math.max(n.cy, l + st); l = n.ly; });
    }
    layLeaves(step);
    /* 이름표가 바닥을 넘으면 간격을 조금씩 줄여 다시 — 억지로 통째로 밀어 올리지 않게 */
    for (var it = 0; it < 6 && leafNodes.length; it++) {
      var lastLy = leafNodes[leafNodes.length - 1].ly;
      if (lastLy <= lbBot + 0.5) break;
      var nst = Math.max(7.5, step - (lastLy - lbBot) / Math.max(1, leafNodes.length - 1));
      if (nst >= step - 0.01) break;
      step = nst;
      layLeaves(step);
    }
    if (leafNodes.length) {
      var over = leafNodes[leafNodes.length - 1].ly - lbBot;
      if (over > 0) leafNodes.forEach(function (n) { n.ly -= over; });
      var up = lbTop - leafNodes[0].ly;
      if (up > 0) leafNodes.forEach(function (n) { n.ly += up; });
    }
    /* 분류 이름표가 끝나는 자리 아래로 '잔액' 띠를 내려 두어 이름표와 겹치지 않게 */
    if (leftN && leafNodes.length) {
      var lbNeed = leafNodes[leafNodes.length - 1].ly + step * 0.9;
      if (lbNeed > leftN.y) {
        var dy = lbNeed - leftN.y;
        leftN.y += dy; leftN.cy += dy;
        cols[4].totalH += dy;
        if (cols[4].totalH > maxH) maxH = cols[4].totalH;
      }
    }

    var byId = {};
    cols.forEach(function (c) { c.forEach(function (n) { byId[n.id] = n; }); });
    var links = [];
    function addL(a, b, v) { if (a && b && v > 0) links.push({ a: a, b: b, v: v }); }
    if (incomeN) f.sources.forEach(function (s, i) { addL(byId['src' + i], incomeN, s.v); });
    addL(incomeN, spendN, Math.min(f.income, f.expense));
    addL(defN, spendN, f.gap);
    addL(incomeN, leftN, f.gap);
    addL(spendN, fixN, f.fixed);
    addL(spendN, varN, f.variable);
    cols[4].forEach(function (n) {
      if (!n.leaf) return;
      addL(fixN, n, n.lf);
      addL(varN, n, Math.max(0, n.v - n.lf));
    });

    /* 리본 두께 — 시작 노드·끝 노드의 높이를 각각 채우게 나눕니다.
       (분류 최소 높이 때문에 생기는 차이는 사다리꼴로 자연스럽게) */
    var outV = {}, inV = {};
    links.forEach(function (L) {
      outV[L.a.id] = (outV[L.a.id] || 0) + L.v;
      inV[L.b.id] = (inV[L.b.id] || 0) + L.v;
    });
    links.forEach(function (L) {
      L.hs = outV[L.a.id] > 0 ? L.a.h * L.v / outV[L.a.id] : hv(L.v);
      L.ht = inV[L.b.id] > 0 ? L.b.h * L.v / inV[L.b.id] : hv(L.v);
      L.h = Math.min(L.hs, L.ht);
    });
    var outL = {}, inL = {};
    links.forEach(function (L) {
      (outL[L.a.id] = outL[L.a.id] || []).push(L);
      (inL[L.b.id] = inL[L.b.id] || []).push(L);
    });
    function ord(n) { return n.ci * 100 + n.oi; }
    Object.keys(outL).forEach(function (id) { outL[id].sort(function (a, b) { return ord(a.b) - ord(b.b); }); });
    Object.keys(inL).forEach(function (id) { inL[id].sort(function (a, b) { return ord(a.a) - ord(b.a); }); });
    Object.keys(byId).forEach(function (id) { byId[id].o = 0; byId[id].i = 0; });
    links.forEach(function (L) {
      L.sy = L.a.y + L.a.o; L.a.o += L.hs;
      L.ty = L.b.y + L.b.i; L.b.i += L.ht;
    });
    links.forEach(function (L) {
      var x0 = L.a.x + L.a.w, x1 = L.b.x, mx = (x1 - x0) * 0.46;
      var g = Math.min(1.7, L.h * 0.3);
      var sy0 = L.sy + g / 2, sy1 = L.sy + L.hs - g / 2, ty0 = L.ty + g / 2, ty1 = L.ty + L.ht - g / 2;
      L.d = 'M' + flowN(x0) + ',' + flowN(sy0) +
        'C' + flowN(x0 + mx) + ',' + flowN(sy0) + ' ' + flowN(x1 - mx) + ',' + flowN(ty0) + ' ' + flowN(x1) + ',' + flowN(ty0) +
        'L' + flowN(x1) + ',' + flowN(ty1) +
        'C' + flowN(x1 - mx) + ',' + flowN(ty1) + ' ' + flowN(x0 + mx) + ',' + flowN(sy1) + ' ' + flowN(x0) + ',' + flowN(sy1) + 'Z';
      if (L.b.leaf) L.stops = [[0, flowMix(L.b.col, .42)], [55, flowMix(L.b.col, .30)], [100, flowMix(L.b.col, .20)]];
      else if (L.a.kind === 'def') L.stops = [[0, flowMix(FLOW_COL.def, .34)], [100, flowMix(FLOW_COL.def, .24)]];
      else if (L.a.kind === 'src') L.stops = [[0, flowMix(L.a.col, .42)], [100, flowMix(L.a.col, .30)]];
      else if (L.b.id === 'left') L.stops = [[0, flowMix(FLOW_COL.left, .34)], [100, flowMix(FLOW_COL.left, .22)]];
      else L.stops = [[0, flowMix('#3E8F6C', .36)], [100, flowMix('#2E7A67', .24)]];
    });

    var G = {
      W: W, H: (leafNodes.length ? Math.max(maxH, leafNodes[leafNodes.length - 1].ly + 6) : maxH) + 8,
      FS: FS, links: links, bars: [], texts: [], lines: [], hits: [], wide: wide
    };
    cols.forEach(function (c) {
      c.forEach(function (n) {
        G.bars.push({
          id: n.id, x: n.x, y: n.y, w: n.w, h: n.h, rx: Math.min(3.2, n.w / 2),
          fill: n.dash ? '#FDF1ED' : n.col,
          stroke: n.dash ? n.col : null, sw: n.dash ? 1.3 : 0, dash: n.dash ? '2.6 2.2' : ''
        });
      });
    });

    /* 값 표시 — 비율은 '전체 유입' 기준, 금액은 짧게. 한 열의 % 합이 100에 맞게 (최대 나머지) */
    var mode = ui.flowMode === 'amt' ? 'amt' : 'pct';
    function pctMap(list) { return flowPct(list.map(function (n) { return { id: n.id, v: n.v }; }), total); }
    var nmS = 9.6 * FS, pcS = 8.9 * FS, nmB = 10.8 * FS, pcB = 9.8 * FS, BIG = 26 * FS;
    var labelW = {};   /* 이름표 폭 — 누를 수 있는 자리를 이름표 끝까지 넓히려고 */
    cols.forEach(function (c, ci) {
      if (!c.length) return;
      var pm = pctMap(c);
      c.forEach(function (n) {
        var left = ci === 4;
        var ly = (n.kind === 'leaf') ? n.ly : n.cy;
        var x = left ? n.x - 6 * FS : n.x + n.w + 6 * FS;
        var anchor = left ? 'end' : 'start';
        var pcFill = n.dash ? '#A85544' : '#77857B';
        var val = mode === 'amt' ? flowCompact(n.v) : (pm[n.id] + '%');
        if ((left && n.id !== 'left') || n.h < BIG) {
          var nmT = left ? flowShort(n.name) : n.name;
          labelW[n.id] = textWidth(nmT, nmS) + 3 + textWidth(val, pcS);
          G.texts.push({
            nid: n.id, x: x, y: ly + 3.2 * FS, anchor: anchor, halo: true, parts: [
              { t: nmT, size: nmS, weight: 700, fill: n.dash ? '#A85544' : '#2C3630' },
              { t: val, size: pcS, weight: 700, fill: pcFill, gap: 3 }
            ]
          });
          return;
        }
        var big = (ci === 1 || ci === 2);
        /* 잔액은 넓은 띠라 %와 함께 금액을 같이 적어 둡니다 (금액 모드는 금액만) */
        var val2 = (n.id === 'left' && mode === 'pct') ? val + ' · ' + Core.money(n.v) + '원' : val;
        labelW[n.id] = Math.max(textWidth(n.name, big ? nmB : nmS), textWidth(val2, big ? pcB : pcS));
        G.texts.push({ nid: n.id, x: x, y: ly - 1.8 * FS, anchor: anchor, halo: true, parts: [{ t: n.name, size: big ? nmB : nmS, weight: big ? 800 : 700, fill: n.dash ? '#A85544' : '#2C3630' }] });
        G.texts.push({ nid: n.id, x: x, y: ly + 9 * FS, anchor: anchor, halo: true, parts: [{ t: val2, size: big ? pcB : pcS, weight: 700, fill: pcFill }] });
      });
    });

    /* 이름표가 밀린 분류는 막대에서 이름표까지 짧은 연결선 (+막대 끝에 작은 점) */
    leafNodes.forEach(function (n) {
      if (Math.abs(n.ly - n.cy) < 3) return;
      G.lines.push({ x: n.x - 2.4, y0: n.cy, y1: n.ly, col: n.col, dot: n.cy });
    });

    /* 누를 수 있는 자리 — 막대 + 이름표 전체 (보이지 않는 사각형) */
    cols.forEach(function (c) {
      c.forEach(function (n) {
        var tw = labelW[n.id] || 0, left = n.ci === 4;
        var hx = left ? (n.x - tw - 8 * FS) : n.x;
        var hw = left ? (tw + 8 * FS + n.w + 4) : (n.w + 8 * FS + tw + 4);
        var hy, hh;
        if (n.kind === 'leaf') {
          var a = Math.min(n.cy, n.ly), b = Math.max(n.cy, n.ly);
          hy = a - Math.min(step * 0.5, 7);
          hh = (b - a) + Math.min(step, 14);
        } else {
          hy = n.y - Math.min(GAP * 0.35, 3);
          hh = n.h + Math.min(GAP * 0.7, 6);
        }
        if (hh < 17) { hy = (n.kind === 'leaf' ? Math.min(n.cy, n.ly) : n.cy) - 8.5; hh = 17; }
        G.hits.push({ id: n.id, x: hx, y: hy, w: hw, h: hh });
      });
    });
    return G;
  }

  /* ---------- 그림(SVG) ---------- */
  var flowUid = 0;
  function flowSvg(f, opt) {
    var G = flowGeom(f, opt);
    if (!G.bars.length) return '';
    var uid = 'xf' + (++flowUid) + '-';
    /* 고른 항목이 이 그림에 있으면 그 항목만 또렷하게, 나머지는 흐리게 */
    var selId = ui.flowSel || '', selOK = false;
    G.bars.forEach(function (b) { if (b.id === selId) selOK = true; });
    if (!selOK) selId = '';
    var defs = '', body = '';
    G.links.forEach(function (L, i) {
      var id = uid + i;
      defs += '<linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="0">' +
        L.stops.map(function (s) { return '<stop offset="' + s[0] + '%" stop-color="' + s[1] + '"/>'; }).join('') + '</linearGradient>';
      var on = !selId || L.a.id === selId || L.b.id === selId;
      body += '<path d="' + L.d + '" fill="url(#' + id + ')"' + (on ? '' : ' opacity="0.16"') + '/>';
    });
    G.lines.forEach(function (l) {
      body += '<line x1="' + flowN(l.x) + '" y1="' + flowN(l.y0) + '" x2="' + flowN(l.x) + '" y2="' + flowN(l.y1) + '" stroke="' + l.col +
        '" stroke-width="0.7" stroke-linecap="round" opacity="0.55"/>' +
        '<circle cx="' + flowN(l.x) + '" cy="' + flowN(l.dot) + '" r="1.3" fill="' + l.col + '"/>';
    });
    G.bars.forEach(function (b) {
      var on = !selId || b.id === selId;
      body += '<rect x="' + flowN(b.x) + '" y="' + flowN(b.y) + '" width="' + flowN(b.w) + '" height="' + flowN(b.h) + '" rx="' + flowN(b.rx) + '" fill="' + b.fill + '"' +
        (b.stroke ? ' stroke="' + b.stroke + '" stroke-width="' + b.sw + '" stroke-dasharray="' + b.dash + '"' : '') +
        (on ? '' : ' opacity="0.24"') + '/>';
    });
    G.texts.forEach(function (t) {
      var on = !selId || t.nid === selId;
      body += '<text x="' + flowN(t.x) + '" y="' + flowN(t.y) + '" text-anchor="' + t.anchor + '"' + (t.halo ? ' class="xf-halo"' : '') +
        (on ? '' : ' opacity="0.34"') + '>' +
        t.parts.map(function (p, i) {
          return '<tspan' + (i && p.gap ? ' dx="' + p.gap + '"' : '') +
            ' style="font-size:' + flowN(p.size) + 'px;font-weight:' + p.weight + ';fill:' + p.fill + '">' + esc(p.t) + '</tspan>';
        }).join('') + '</text>';
    });
    /* 누를 수 있는 자리 — 막대·이름표를 그대로 덮는 투명 사각형 (터치) */
    G.hits.forEach(function (h) {
      body += '<rect x="' + flowN(h.x) + '" y="' + flowN(h.y) + '" width="' + flowN(h.w) + '" height="' + flowN(h.h) + '" rx="4"' +
        ' fill="#FFFFFF" fill-opacity="0.001" style="pointer-events:all"' +
        ' data-act="flowpick" data-v="' + esc(h.id) + '"><title>' + esc(h.id.replace('leaf:', '')) + '</title></rect>';
    });
    return '<svg class="xf-svg" viewBox="0 0 ' + G.W + ' ' + G.H + '" role="img" aria-label="' +
      esc(Core.monthLabel(f.ym)) + ' 돈의 흐름 · 들어온 돈 ' + Core.money(f.income) + '원 · 나간 돈 ' + Core.money(f.expense) +
      '원 · ' + (f.kind === 'deficit' ? '모자람 ' : f.kind === 'surplus' ? '남은 돈 ' : '') +
      (f.kind === 'even' ? '같음' : Core.money(f.gap) + '원') + '. 막대나 이름을 누르면 그 항목 금액과 내역이 연결됩니다.">' +
      '<defs>' + defs + '</defs>' + body + '</svg>';
  }

  /* ---------- 설명 문장 ---------- */
  function flowCapText(f) {
    var m = Core.monthLabel(f.ym), l1 = '', l2 = '', l3 = '';
    if (!f.income && !f.expense) l1 = '이 달은 수입·지출 기록이 없어요';
    else if (f.kind === 'deficit') l1 = m + '은 나간 돈 ' + Core.money(f.expense) + '원이 들어온 돈 ' + Core.money(f.income) + '원보다 많아 ' + Core.money(f.gap) + '원 모자랐어요';
    else if (f.kind === 'surplus') l1 = m + '은 들어온 돈 ' + Core.money(f.income) + '원에서 ' + Core.money(f.expense) + '원을 쓰고 ' + Core.money(f.gap) + '원 남았어요';
    else l1 = m + '은 들어온 돈과 나간 돈이 똑같아요';
    var etc = null;
    f.leaves.forEach(function (L) { if (L.key === '__etc__') etc = L; });
    if (etc) {
      var names = etc.members.map(flowShort);
      l2 = '기타 = ' + names.slice(0, 5).join(' · ') + (names.length > 5 ? ' 외 ' + (names.length - 5) + '개' : '');
    }
    if (f.expense > 0 && f.planTotal > 0 && !f.fixedEntered) l3 = '고정비는 장부에 넣은 것만 세요 — 이 달은 아직 고정비 납부가 들어가지 않았어요';
    return { l1: l1, l2: l2, l3: l3 };
  }
  function flowCapHTML(f) {
    var c = flowCapText(f), out = '<div class="xf-cap"><p class="l1">';
    if (f.kind === 'deficit') {
      out += Core.monthLabel(f.ym) + '은 나간 돈 <b>' + Core.money(f.expense) + '원</b>이 들어온 돈 ' + Core.money(f.income) + '원보다 많아 <b>' + Core.money(f.gap) + '원</b> 모자랐어요';
    } else if (f.kind === 'surplus') {
      out += Core.monthLabel(f.ym) + '은 들어온 돈 ' + Core.money(f.income) + '원에서 ' + Core.money(f.expense) + '원을 쓰고 <b class="ok">' + Core.money(f.gap) + '원</b> 남았어요';
    } else if (!f.income && !f.expense) {
      out += c.l1;
    } else {
      out += Core.monthLabel(f.ym) + '은 들어온 돈 ' + Core.money(f.income) + '원을 모두 썼어요';
    }
    out += '</p>';
    if (c.l2) out += '<p class="l2">' + esc(c.l2) + '</p>';
    if (c.l3) out += '<p class="l2">' + esc(c.l3) + '</p>';
    return out + '</div>';
  }

  /* ---------- 표시할 항목 칩 · 아래 버튼 ---------- */
  function flowLegend(f, wide) {
    var all = f.allLeaves;
    if (!all.length) return '';
    var hid = ui.flowHidden || {}, hidN = 0;
    all.forEach(function (L) { if (hid[L.key]) hidN++; });
    /* 칩 % 는 '이 달 전체' 기준 — 그림(비율)과 같은 반올림이라 모두 보일 때 숫자가 같아요 */
    var pm = flowPct(all.map(function (L) { return { id: L.key, v: L.now }; }).concat([{ id: '__gap__', v: Math.abs(f.income - f.allExpense) }]), f.allTotal);
    var out = ['<div class="xf-show"><div class="hd"><span class="t">표시할 항목</span>' +
      '<button class="a" data-act="flowall">' + (hidN >= all.length ? '모두 보이기' : '모두 숨기기') + '</button></div><div class="fch">'];
    all.forEach(function (L) {
      var on = !hid[L.key];
      var pc = pm[L.key] || 0;
      out.push('<button class="xf-k' + (on ? '' : ' off') + '" data-act="flowhide" data-v="' + esc(L.key) + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + esc(L.name) + ' ' + (on ? '숨기기' : '보이기') + '">' +
        '<i style="background:' + L.color + '"></i>' + esc(L.name === '__food__' ? '식비' : L.name) +
        ' <span class="num">' + (ui.flowMode === 'amt' ? flowCompact(L.now) : pc + '%') + '</span></button>');
    });
    out.push('</div></div>');
    return out.join('');
  }
  function flowActions(wide) {
    return '<div class="xf-acts">' +
      (wide ? '' : '<button data-act="flowwide">' + ic('expand', 13) + '넓게 보기</button>') +
      '<button class="pri" data-act="flowsave">' + ic('download', 13) + '이미지 저장</button>' +
      '<button data-act="flowshare">' + ic('share', 13) + '공유하기</button></div>';
  }
  function flowChips(mode) {
    return '<div class="xf-chips">' +
      '<button class="xf-c' + (mode === 'amt' ? ' on' : '') + '" data-act="flowmode" data-v="amt">+ 금액</button>' +
      '<button class="xf-c' + (mode === 'pct' ? ' on' : '') + '" data-act="flowmode" data-v="pct">✓ 비율</button>' +
      '<button class="xf-c" data-act="flowwide">⤢ 넓게 보기</button></div>' +
      '<p class="xf-hint">' + (mode === 'pct' ? '비율은 <b>전체 유입</b> 기준이에요' : '금액은 그 달 장부에 적힌 그대로예요') + '</p>';
  }
  function flowToggle(f) {
    if (!f.hasSurprise) return '';
    var on = !!ui.flowNoSurprise;
    return '<div class="xf-tog"><span>깜짝지출 빼고 보기</span>' +
      '<button class="xf-sw' + (on ? ' on' : '') + '" data-act="flowsurp" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="깜짝지출 빼고 보기"></button></div>';
  }

  /* ---------- 누른 항목의 금액·건수·내역 연결 ----------
     2026-12-17 은혜님 "하나씩 누를때마다 금액연결되게해줘" —
     그림에서 막대·이름을 누르면 그 항목의 이름·금액·비율·건수를 그림 바로 아래에 한 줄로 보여 주고,
     '내역 보기 ›'로 거래 탭의 그 달·그 분류 내역까지 바로 이어 줍니다. */
  function flowSelInfo(f, id) {
    if (!id) return null;
    var total = Math.max(1, f.total), n = null, i, m;
    if (id === 'income') return { id: id, name: '수입', v: f.income, cnt: f.incomeCnt, col: FLOW_COL.income, go: { kind: '수입' } };
    if (id === 'spend') return { id: id, name: '지출', v: f.expense, cnt: f.expenseCnt, col: FLOW_COL.spend, go: { kind: '실질' } };
    if (id === 'fixed') return { id: id, name: '고정 지출', v: f.fixed, cnt: null, col: FLOW_COL.fixed };
    if (id === 'var') return { id: id, name: '변동 지출', v: f.variable, cnt: null, col: FLOW_COL.variable };
    if (id === 'left') return { id: id, name: '잔액', v: f.gap, cnt: null, col: FLOW_COL.left, note: '쓰지 않고 남은 돈' };
    if (id === 'def') return { id: id, name: '부족', v: f.gap, cnt: null, col: FLOW_COL.def, note: '수입보다 많이 쓴 돈' };
    if (id.indexOf('src') === 0) {
      i = parseInt(id.slice(3), 10) || 0;
      n = f.sources[i];
      if (!n) return null;
      return {
        id: id, name: n.name, v: n.v, cnt: n.cnt, col: FLOW_SRC_COLORS[i % FLOW_SRC_COLORS.length],
        go: { kind: '수입', q: (n.key === 'in:__etc__' ? '' : String(n.name)) }
      };
    }
    if (id.indexOf('leaf:') === 0) {
      var key = id.slice(5);
      f.leaves.forEach(function (L) { if (L.key === key) n = L; });
      if (!n) return null;
      /* '식비'로 묶은 칸은 세 분류를 한 번에 — 검색어 '식비'로 거래 탭에서 걸립니다 */
      return {
        id: id, name: n.name, v: n.now, cnt: n.cnt, col: n.color, members: n.members,
        go: (key === '__food__' ? { kind: '실질', q: '식비' } : { kind: '실질', cat: n.name })
      };
    }
    return null;
  }
  function flowSelPanel(f) {
    var s = flowSelInfo(f, ui.flowSel);
    if (!s) return '';
    var pc = Math.round(s.v / Math.max(1, f.total) * 100);
    var out = ['<div class="xf-sel" id="xfSel">'];
    out.push('<div class="l1"><span class="lb">선택한 항목:</span><span class="nm"><i style="background:' + s.col + '"></i>' + esc(s.name) + '</span>' +
      '<button class="x" data-act="flowclear" aria-label="선택 해제">✕</button></div>');
    out.push('<div class="l2"><span class="amt num">' + Core.money(s.v) + '<small>원</small></span>' +
      '<span class="mt num">(' + pc + '%' + (s.cnt ? ', ' + s.cnt + '건' : '') + ')</span>' +
      (s.go ? '<button class="go" data-act="flowgo">내역 보기 ›</button>' : '') + '</div>');
    if (s.note) out.push('<p class="nt">' + esc(s.note) + '</p>');
    else if (s.id === 'fixed' || s.id === 'var') out.push('<p class="nt">' + (s.id === 'fixed' ? '이 달 장부에 들어간 고정비' : '고정비를 뺀 나머지 지출') + ' · 내역은 위 막대에서 분류를 눌러 보세요</p>');
    out.push('</div>');
    return out.join('');
  }

  /* ---------- 요약 카드 ---------- */
  function flowCardBody(ym) {
    var f = flowData(ym);
    var mode = ui.flowMode === 'amt' ? 'amt' : 'pct';
    var out = [];
    out.push('<h2>💸 돈의 흐름 <span class="sub">' + esc(Core.monthLabel(ym)) + '</span></h2>');
    out.push(flowChips(mode));
    out.push(flowToggle(f));
    if (!f.income && !f.expense) {
      out.push('<div class="xf-empty">이 달은 기록된 수입·지출이 없어요</div>');
      return out.join('');
    }
    if (!f.leaves.length && f.allLeaves.length) {   /* 표시할 항목을 모두 숨긴 경우 */
      out.push('<div class="xf-empty">표시할 항목을 모두 숨겼어요</div>');
      out.push(flowLegend(f, false));
      return out.join('');
    }
    out.push('<div class="xf-fig">' + flowSvg(f) + '</div>');
    out.push(flowSelPanel(f));
    out.push(flowCapHTML(f));
    out.push('<p class="xf-tip">👆 그림의 막대나 이름을 누르면 그 항목의 금액·건수와 내역이 바로 연결돼요</p>');
    out.push(flowLegend(f, false));
    out.push(flowActions(false));
    return out.join('');
  }
  function flowCard(ym) {
    return '<div class="card xflow" id="flowcard">' + flowCardBody(ym) + '</div>';
  }

  /* ---------- 넓게 보기 (가로로 보기) ---------- */
  function flowWideBody() {
    var f = flowData(ui.ym);
    var mode = ui.flowMode === 'amt' ? 'amt' : 'pct';
    var out = [];
    out.push('<div class="xf-mbar">' +
      '<button class="xf-arrow" data-act="flowmon" data-v="-1" aria-label="이전 달">◀</button>' +
      '<b>' + esc(ui.ym.slice(0, 4)) + '년 ' + esc(ui.ym.slice(5, 7)) + '월</b>' +
      '<button class="xf-arrow" data-act="flowmon" data-v="1" aria-label="다음 달">▶</button></div>');
    out.push(flowChips(mode));
    out.push(flowToggle(f));
    if (!f.income && !f.expense) out.push('<div class="xf-empty">이 달은 기록된 수입·지출이 없어요</div>');
    else if (!f.leaves.length && f.allLeaves.length) out.push('<div class="xf-empty">표시할 항목을 모두 숨겼어요</div>');
    else {
      out.push('<div class="xf-fig wide">' + flowSvg(f, { wide: true }) + '</div>');
      out.push(flowSelPanel(f));
      out.push(flowCapHTML(f));
      out.push('<p class="xf-tip">👆 막대나 이름을 누르면 그 항목의 금액·건수와 내역이 바로 연결돼요</p>');
    }
    out.push(flowLegend(f, true));
    out.push('<div class="xf-acts"><button data-act="flowwide">이번 달 요약으로</button><button class="pri" data-act="flowsave">' + ic('download', 13) + '이미지 저장</button><button data-act="flowshare">' + ic('share', 13) + '공유하기</button></div>');
    return out.join('');
  }
  function openFlowWide() {
    var w = sheet('돈의 흐름', flowWideBody(), {});
    w.classList.add('xfwide');
    return w;
  }
  function redrawFlowWide(el) {
    var w = el && el.closest ? el.closest('.sheetwrap') : null;
    if (w && w.body) w.body.innerHTML = flowWideBody();
  }

  /* ---------- 이미지 저장 (PNG) ---------- */
  /* 화면의 그림과 같은 모양을 캔버스에 다시 그립니다 — 글씨는 지금 앱 글씨체 그대로. */
  function flowLineWrap(ctx, text, maxW) {
    var words = String(text).split(' '), lines = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var t = cur ? cur + ' ' + words[i] : words[i];
      if (cur && ctx.measureText(t).width > maxW) { lines.push(cur); cur = words[i]; }
      else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function flowDrawImage(f) {
    var G = flowGeom(f, {});
    if (!G.bars.length) return null;
    var FF = flowFontFamily();
    var pad = 20, boxPad = 9;
    var cv0 = document.createElement('canvas');
    var m0 = cv0.getContext('2d');
    var cap = flowCapText(f);
    var textW = G.W;

    m0.font = '400 11.5px ' + FF;
    var capLines = [];
    if (cap.l1) capLines = capLines.concat(flowLineWrap(m0, cap.l1, textW));
    if (cap.l2) capLines = capLines.concat(flowLineWrap(m0, cap.l2, textW));
    if (cap.l3) capLines = capLines.concat(flowLineWrap(m0, cap.l3, textW));

    /* 범례 줄 나누기 */
    m0.font = '700 10.5px ' + FF;
    var legPm = flowPct(f.leaves.map(function (L) { return { id: L.key, v: L.now }; }), f.total);
    var legend = f.leaves.map(function (L) {
      return { t: (L.name === '__food__' ? '식비' : L.name), pc: (ui.flowMode === 'amt' ? flowCompact(L.now) : (legPm[L.key] || 0) + '%'), col: L.color, w: 0 };
    });
    var rows = [], cur = [], curW = 0;
    legend.forEach(function (it) {
      var w = 7 + 4 + m0.measureText(it.t + ' ' + it.pc).width + 12;
      it.w = w;
      if (cur.length && curW + w > textW) { rows.push(cur); cur = []; curW = 0; }
      cur.push(it); curW += w;
    });
    if (cur.length) rows.push(cur);

    var W = G.W + pad * 2;
    var yTitle = pad + 16;
    var ySub = yTitle + 17;
    var boxY = ySub + 11;
    var boxH = G.H + boxPad * 2;
    var yCap = boxY + boxH + 20;
    var capH = capLines.length * 16;
    var yLeg = yCap + capH + (rows.length ? 8 : 0);
    var H = yLeg + rows.length * 20 + 26;

    var dpr = 3;   /* 인쇄해도 또렷하게 */
    var cv = document.createElement('canvas');
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    var ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#FBF8F1'; ctx.fillRect(0, 0, W, H);

    /* 제목·한 줄 요약 */
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#2C3630'; ctx.font = '700 18px ' + FF;
    ctx.fillText(Core.monthLabel(f.ym) + ' 돈의 흐름', pad, yTitle);
    ctx.fillStyle = '#8A978D'; ctx.font = '400 10.5px ' + FF;
    var sub = '수입 ' + Core.money(f.income) + '원 · 지출 ' + Core.money(f.expense) + '원' +
      (f.kind === 'deficit' ? ' · 모자람 ' + Core.money(f.gap) + '원' : f.kind === 'surplus' ? ' · 남은 돈 ' + Core.money(f.gap) + '원' : '');
    ctx.fillText(sub, pad, ySub);

    /* 그림 상자 */
    ctx.fillStyle = '#FFFDF8'; ctx.strokeStyle = '#E7E1D3'; ctx.lineWidth = 1;
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(pad - 2, boxY, W - pad * 2 + 4, boxH, 16); ctx.fill(); ctx.stroke(); }
    else { ctx.fillRect(pad - 2, boxY, W - pad * 2 + 4, boxH); ctx.strokeRect(pad - 2, boxY, W - pad * 2 + 4, boxH); }

    ctx.save();
    ctx.translate(pad + boxPad - 2, boxY + boxPad);
    G.links.forEach(function (L) {
      var g = ctx.createLinearGradient(L.a.x + L.a.w, 0, L.b.x, 0);
      L.stops.forEach(function (s) { g.addColorStop(Math.max(0, Math.min(1, s[0] / 100)), s[1]); });
      ctx.fillStyle = g;
      ctx.fill(new Path2D(L.d));
    });
    G.bars.forEach(function (b) {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(b.x, b.y, b.w, b.h, b.rx);
      else ctx.rect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = b.fill; ctx.fill();
      if (b.stroke) {
        ctx.strokeStyle = b.stroke; ctx.lineWidth = b.sw;
        if (b.dash) { try { ctx.setLineDash(b.dash.split(' ').map(Number)); } catch (e) {} }
        ctx.stroke();
        if (b.dash) { try { ctx.setLineDash([]); } catch (e) {} }
      }
    });
    G.texts.forEach(function (t) {
      function fontOf(p) { return (p.weight >= 700 ? '700 ' : '400 ') + p.size + 'px ' + FF; }
      var total = 0;
      t.parts.forEach(function (p, i) { ctx.font = fontOf(p); total += (i && p.gap ? p.gap : 0) + ctx.measureText(p.t).width; });
      var x = t.anchor === 'end' ? t.x - total : t.x;
      t.parts.forEach(function (p, i) {
        if (i && p.gap) x += p.gap;
        ctx.font = fontOf(p);
        ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = '#FFFDF8';
        ctx.strokeText(p.t, x, t.y);
        ctx.fillStyle = p.fill; ctx.fillText(p.t, x, t.y);
        x += ctx.measureText(p.t).width;
      });
    });
    /* 이름표가 밀린 분류의 연결선 (그림 좌표계 안에서) */
    G.lines.forEach(function (l) {
      ctx.save();
      ctx.globalAlpha = 0.55; ctx.strokeStyle = l.col; ctx.lineWidth = 0.7; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(l.x, l.y0); ctx.lineTo(l.x, l.y1); ctx.stroke();
      ctx.globalAlpha = 1; ctx.fillStyle = l.col;
      ctx.beginPath(); ctx.arc(l.x, l.dot, 1.3, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    });
    ctx.restore();

    /* 설명 */
    ctx.fillStyle = '#8A978D'; ctx.font = '400 11.5px ' + FF;
    capLines.forEach(function (ln, i) { ctx.fillText(ln, pad, yCap + 11 + i * 16); });
    /* 범례 */
    ctx.font = '700 10.5px ' + FF;
    rows.forEach(function (row, ri) {
      var x = pad;
      row.forEach(function (it) {
        ctx.fillStyle = it.col;
        if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, yLeg + ri * 20 + 3, 7, 7, 2.5); ctx.fill(); }
        else ctx.fillRect(x, yLeg + ri * 20 + 3, 7, 7, 2.5);
        ctx.fillStyle = '#2C3630'; ctx.fillText(it.t, x + 11, yLeg + ri * 20 + 10);
        var tw = ctx.measureText(it.t).width;
        ctx.fillStyle = '#8A978D'; ctx.fillText(' ' + it.pc, x + 11 + tw, yLeg + ri * 20 + 10);
        x += it.w;
      });
    });
    ctx.fillStyle = '#BDB6A6'; ctx.font = '400 9.5px ' + FF;
    ctx.fillText('우리집 가계부 · laima0213-web.github.io/my-budget', pad, H - 10);
    return cv;
  }
  function flowSaveImage(share) {
    var f = flowData(ui.ym);
    if (!f.income && !f.expense) { toast('이 달은 기록이 없어 이미지로 만들 수 없어요'); return; }
    if (!f.leaves.length && f.allLeaves.length) { toast('표시할 항목이 없어 이미지로 만들 수 없어요'); return; }
    var cv = flowDrawImage(f);
    if (!cv) { toast('그림을 만들지 못했어요'); return; }
    var name = '돈의흐름-' + f.ym + '.png';
    cv.toBlob(function (b) {
      if (!b) { toast('이미지를 만들지 못했어요'); return; }
      if (share && navigator.canShare && navigator.share) {
        try {
          var file = new File([b], name, { type: 'image/png' });
          if (navigator.canShare({ files: [file] })) {
            navigator.share({ files: [file], title: '돈의 흐름 ' + Core.monthLabel(f.ym) }).catch(function () {});
            return;
          }
        } catch (e) {}
      }
      var url = URL.createObjectURL(b), a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 1600);
      toast(share ? '이미지를 내려받았어요' : '이미지를 저장했어요');
    }, 'image/png');
  }

  function routineLimitCard(ym) {
    var rl = routineLimitsFor(ym), list = rl.list, out = [];
    var nowBy = {};
    Core.catSummary(S, ym, { all: true }).forEach(function (r) { nowBy[r.name] = Core.num(r.now); });

    out.push('<div class="card rlim"><h2>' + ic('target', 15) + ' 핵심 루틴 한도 체크' +
      '<button class="chip mini rlim-set" data-act="rlimset">한도 설정 ✎</button></h2>');

    if (!list.length) {
      out.push('<div class="rlim-empty">매달 지키고 싶은 생활비 몇 가지만 골라 두면<br>얼마나 썼는지 게이지로 한눈에 보여 드려요</div>' +
        '<button class="btn ghost sm rlim-emptybtn" data-act="rlimset">핵심 루틴 고르기</button></div>');
      return out.join('');
    }
    if (rl.isDefault) out.push('<p class="rlim-note">' + ic('sparkle', 11) + ' 기본 추천 항목 · 한도 설정에서 바꿀 수 있어요</p>');

    var tUsed = 0, tLimit = 0;
    out.push('<div class="rlim-rows">');
    list.forEach(function (it) {
      var used = Core.num(nowBy[it.cat]), lim = Core.num(it.limit);
      var rate = lim ? used / lim : 0, st = limitState(rate), left = lim - used;
      tUsed += used; tLimit += lim;
      var open = !!ui.openLimits[it.cat];
      out.push('<button class="rlim-row' + (open ? ' open' : '') + '" data-act="rlimcat" data-cat="' + esc(it.cat) + '"' +
        ' aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="rlim-l1"><span class="nm">' + esc(it.cat) + '</span>' + rlimAmount(used, lim) + '</span>' +
        '<span class="rlim-l2">' + limitBar(rate, st) +
        '<span class="pc num ' + st + '">' + Core.pct(rate, 0) + '</span>' +
        '<span class="st ' + st + '">' + RLIM_LB[st] + '</span></span>' +
        '<span class="rlim-l3 num' + (left < 0 ? ' over' : '') + '">' +
        (left < 0 ? Core.money(-left) + '원 초과' : '남은 한도 ' + Core.money(left) + '원') + '</span></button>');
      /* 누르면 그 분류의 이 달 지출 내역이 바로 아래에 (기존 '지출 분류별' 펼침과 같은 모양) */
      if (open) out.push(detailRows(Core.catTx(S, ym, it.cat), 'cat', 'rlimsubrows'));
    });
    out.push('</div>');

    var tRate = tLimit ? tUsed / tLimit : 0, tst = limitState(tRate);
    out.push('<div class="rlim-total">' +
      '<span class="rlim-l1"><span class="nm">루틴 합계</span>' + rlimAmount(tUsed, tLimit) + '</span>' +
      '<span class="rlim-l2">' + limitBar(tRate, tst) +
      '<span class="pc num ' + tst + '">' + Core.pct(tRate, 0) + '</span>' +
      '<span class="st ' + tst + '">' + RLIM_LB[tst] + '</span></span></div>');
    out.push('</div>');
    return out.join('');
  }

  /* ---------- 핵심 루틴 한도 설정 시트 ---------- */
  function openRoutineLimitSheet() {
    var saved = routineLimitsSaved();
    var w = sheet('핵심 루틴 한도 설정',
      '<p class="hint" style="margin-top:0">매달 지키고 싶은 분류와 월 한도를 골라 두면 요약에 게이지로 보여 드려요. 한도를 넘으면 색이 바뀝니다.</p>' +
      '<div class="rl-rows"></div>' +
      '<div class="btnrow"><button class="btn ghost sm" data-act="rladd">＋ 항목 추가</button>' +
      (saved.length ? '<button class="btn ghost sm" data-act="rlreset" style="margin-left:auto">기본 추천으로</button>' : '') + '</div>' +
      '<div class="btnrow" style="margin-top:14px"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="rlsave">저장</button></div>');
    /* 열 때는 화면에 보이던 목록(저장값 또는 기본 추천)을 그대로 채워 둡니다 */
    w.rlim = saved.length ? saved : routineLimitsDefault(ui.ym);
    drawRoutineLimits(w);
    return w;
  }
  function rlimCatOptions(cur, sel) {
    var names = (S.settings.expCats || []).map(function (c) { return c.name; });
    if (sel && names.indexOf(sel) < 0) names = [sel].concat(names);   /* 설정에서 사라진 이름도 그대로 보이게 */
    return names.map(function (n) {
      return '<option value="' + esc(n) + '"' + (n === sel ? ' selected' : '') + '>' + esc(n) + '</option>';
    }).join('');
  }
  function drawRoutineLimits(w) {
    var list = w.rlim || [], box = $('.rl-rows', w.body);
    if (!box) return;
    box.innerHTML = list.length ? list.map(function (it, i) {
      return '<div class="rl-row">' +
        '<div class="rl-hd"><span class="rl-no">루틴 ' + (i + 1) + '</span>' +
        '<button class="rl-del" data-act="rldel" data-v="' + i + '">✕ 지우기</button></div>' +
        '<div class="field"><label>분류</label><select class="rlCat">' + rlimCatOptions(it.cat, it.cat) + '</select></div>' +
        '<div class="field"><label>월 한도 (원)</label>' +
        '<input type="text" inputmode="numeric" data-comma class="rlLimit" value="' + amtValue(it.limit) + '" placeholder="예: 300,000"></div></div>';
    }).join('') : '<div class="rl-empty">항목이 없어요. 아래 <b>＋ 항목 추가</b>로 골라 주세요.<br>저장하지 않고 닫으면 그대로예요.</div>';
  }
  /* 시트에 적힌 값을 그대로 읽습니다 — 추가·삭제로 줄을 다시 그릴 때 씨앗 */
  function readRoutineRows(w) {
    var list = [];
    $$('.rl-row', w.body).forEach(function (row) {
      list.push({
        cat: String(($('.rlCat', row) || {}).value || '').trim(),
        limit: Math.round(Core.num(($('.rlLimit', row) || {}).value))
      });
    });
    return list;
  }
  /* 저장할 때 검사 — 분류를 골랐는데 금액을 비웠거나 같은 분류가 두 번이면 저장하지 않고 알려 줍니다 */
  function readRoutineLimits(w) {
    var list = [], err = '', seen = {};
    $$('.rl-row', w.body).forEach(function (row) {
      var cat = String(($('.rlCat', row) || {}).value || '').trim();
      var raw = String(($('.rlLimit', row) || {}).value || '').trim();
      var lim = Math.round(Core.num(raw));
      if (!cat) return;
      if (!(lim > 0)) { err = err || '‘' + cat + '’ 한도 금액을 적어 주세요'; return; }
      if (seen[cat]) { err = err || '같은 분류가 두 번 있어요 · 하나만 남겨 주세요'; return; }
      seen[cat] = 1;
      list.push({ cat: cat, limit: lim });
    });
    return { list: list, err: err };
  }

  /* 요약 행 아래에 펼칠 내역 — 날짜 · 항목 · 결제수단 · 메모 · 금액(할인은 −) */
  function signedMoney(v) { v = Core.num(v); return (v < 0 ? '−' : '') + Core.money(Math.abs(v)); }
  function detailRows(list, kind, extra) {
    var sum = 0;
    list.forEach(function (t) { sum += Core.num(t.amount); });
    var out = ['<div class="subrows' + (extra ? ' ' + extra : '') + '" role="group" aria-label="' + (kind === 'method' ? '이 결제수단' : '이 분류') + ' 내역">'];
    out.push('<div class="subhead"><span>' + list.length + '건' + (kind === 'method' && list.some(function (t) { return t.kind === '카드할인'; }) ? ' · 카드할인 포함' : '') + '</span>' +
      '<span>합계 ' + signedMoney(sum) + '원</span></div>');
    if (!list.length) out.push('<div class="subempty">이 달에는 내역이 없어요</div>');
    list.forEach(function (t) {
      var sub = [];
      if (t.kind === '할부') sub.push('할부');
      if (t.kind === '카드할인') sub.push('카드할인');
      if (t.method && t.kind !== '수입') sub.push(t.method);
      if (t.memo) sub.push(t.memo);
      out.push('<button class="tx sub" data-act="txopen" data-v="' + esc(t.id) + '">' +
        '<span class="td num">' + esc(String(t.date).slice(5, 7)) + '/' + esc(String(t.date).slice(8, 10)) + '</span>' +
        '<span class="tb"><span class="ti">' + esc(t.item || t.cat || '(항목 없음)') + '</span>' +
        '<span class="tm">' + esc(sub.join(' · ') || '—') + '</span></span>' +
        '<span class="ta num">' + (t.kind === '카드할인' ? signedMoney(t.amount) : signedMoney(-Math.abs(Core.num(t.amount)))) + '</span></button>');
    });
    out.push('</div>');
    return out.join('');
  }

  /* 요약 아코디언: 펼침/접힘을 기억하고, 누른 줄이 화면 밖으로 밀리지 않게 자리를 지킵니다 */
  function toggleSumRow(key, name, act, attr) {
    if (name == null) return;
    var y = window.pageYOffset || window.scrollY || 0;
    if (!ui[key]) ui[key] = {};
    var opening = !ui[key][name];
    if (opening) ui[key][name] = 1; else delete ui[key][name];
    render();
    window.scrollTo(0, y);
    var els = $$('[data-act="' + act + '"]'), box = null;
    for (var i = 0; i < els.length; i++) if (els[i].getAttribute(attr) === name) { box = els[i]; break; }
    if (!box) return;
    var rect = box.getBoundingClientRect(), limit = window.innerHeight - 76;
    if (rect.top < 56 || (opening && rect.bottom > limit)) window.scrollTo(0, Math.max(0, y + rect.top - 62));
  }

  /* ---------- 설정에 없는 분류 정리 (합치기 · 숨기기 · 거래 지우기) ----------
     설정에서 분류를 지우거나 이름을 바꾸면, 예전 거래에 남은 이름이 '설정에 없음'으로 남습니다.
     그 줄을 눌러 (1) 같은 뜻의 분류로 합치기 (2) 목록에서만 숨기기 (3) 거래 지우기 중에 고르게 합니다.
     기본은 거래를 잃지 않는 '합치기'이고, 지우기는 건수·금액을 보여 준 뒤 한 번 더 물어봅니다. */
  function hiddenCatNames() {
    var hid = S.settings.hiddenCats || [];
    return hid.filter(function (n) {
      return (S.tx || []).some(function (t) { return (t.cat || '(분류 없음)') === n; });
    });
  }

  /* '경조사비' → '경조사비,모임회비' 처럼 이름이 겹치는 분류를 먼저 찾아 줍니다 */
  function guessCat(name) {
    var n = String(name).replace(/\s+/g, ''), parts = n.split(',').filter(Boolean), hit = null;
    S.settings.expCats.forEach(function (c) {
      if (hit) return;
      var cn = String(c.name).replace(/\s+/g, '');
      if (cn === n) { hit = c.name; return; }
      if (parts.length && parts.every(function (p) { return cn.indexOf(p) >= 0; })) { hit = c.name; return; }
      if (cn.indexOf(n) >= 0 || n.indexOf(cn) >= 0) hit = c.name;
    });
    return hit;
  }
  function ymLb(m) { return m.slice(0, 4) + '년 ' + parseInt(m.slice(5, 7), 10) + '월'; }
  function closeSheet(el) { var w = el && el.closest ? el.closest('.sheetwrap') : null; if (w && w.close) w.close(); }

  function openCatCleanSheet(name) {
    var w = sheet('‘' + name + '’ 정리', '');
    drawCatClean(w, name);
    return w;
  }

  function drawCatClean(w, name) {
    var use = Core.catUsage(S, name), guess = guessCat(name), h = [];
    var list = (S.tx || []).filter(function (t) { return (t.cat || '(분류 없음)') === name; })
      .sort(function (a, b) { return (a.date < b.date ? -1 : a.date > b.date ? 1 : 0); });

    h.push('<p class="cleanlead">설정의 지출 분류에 없는 이름이에요.<br>' +
      '<b>' + use.count + '건 · ' + Core.money(use.sum) + '원</b>' +
      (use.months.length ? ' <span class="muted tiny">' + use.months.map(ymLb).join(' · ') + '</span>' : '') + '</p>');

    if (list.length) {
      h.push('<div class="cleanlines">');
      list.slice(0, 8).forEach(function (t) {
        h.push('<button class="cl" data-act="catfix" data-v="' + esc(t.id) + '" aria-label="' + esc(t.item || '이 거래') + ' 고치기">' +
          '<span class="d num">' + esc(String(t.date).slice(5).replace('-', '/')) + '</span>' +
          '<span class="i">' + esc(t.item || '(항목 없음)') + (t.method ? ' <span class="muted tiny">' + esc(t.method) + '</span>' : '') + '</span>' +
          '<span class="a num">' + Core.money(t.amount) + '</span>' +
          '<span class="fix" aria-hidden="true">고치기 ›</span></button>');
      });
      if (list.length > 8) h.push('<div class="cl more">외 ' + (list.length - 8) + '건</div>');
      h.push('</div>');
    }

    if (guess) {
      h.push('<button class="btn" data-act="catmerge" data-cat="' + esc(name) + '" data-to="' + esc(guess) + '">‘' + esc(guess) + '’ 로 합치기</button>');
      h.push('<p class="hint">이 이름으로 적힌 거래 ' + use.count + '건의 분류 이름만 바뀌고, 금액·날짜·메모는 그대로 남아요.</p>');
    }
    var others = S.settings.expCats.map(function (c) { return c.name; }).filter(function (n) { return n !== guess; });
    if (others.length) {
      h.push('<div class="field" style="margin-top:14px"><label>' + (guess ? '다른 분류로 합치기' : '분류로 합치기') + '</label>' +
        '<div class="cleanpick"><select id="cleanTo">' + others.map(function (n) {
          return '<option value="' + esc(n) + '">' + esc(n) + '</option>';
        }).join('') + '</select><button class="btn sm" data-act="catmergepick" data-cat="' + esc(name) + '">합치기</button></div></div>');
    }
    h.push('<p class="hint">‘목록에서 숨기기’는 이 줄만 감추고 거래·합계는 그대로예요. ‘거래 지우기’는 거래 자체를 지워요.</p>');
    h.push('<div class="btnrow"><button class="btn ghost" data-act="cathide" data-cat="' + esc(name) + '">목록에서 숨기기</button>' +
      '<button class="btn danger-ghost" data-act="catwipeask" data-cat="' + esc(name) + '">거래 지우기</button></div>');
    w.body.innerHTML = h.join('');
  }

  function drawCatWipe(w, name) {
    var use = Core.catUsage(S, name);
    w.body.innerHTML = '<div class="cleanwipe"><p><b>‘' + esc(name) + '’</b>로 적힌 거래 <b>' + use.count + '건</b>을 지울까요?</p>' +
      '<p class="tiny">합계 ' + Core.money(use.sum) + '원 · 이 달 합계와 분류 금액이 그만큼 줄고, 되돌릴 수 없어요.</p></div>' +
      '<div class="btnrow"><button class="btn ghost" data-act="catcleanback" data-cat="' + esc(name) + '">취소</button>' +
      '<button class="btn danger" data-act="catwipego" data-cat="' + esc(name) + '">지우기</button></div>';
  }

  function openHiddenCatsSheet() {
    var names = hiddenCatNames(), h = ['<p class="hint" style="margin-top:0">목록에서만 감춘 분류예요. 거래와 합계는 그대로 들어 있어요.</p>'];
    if (!names.length) h.push('<div class="empty">숨긴 분류가 없어요</div>');
    names.forEach(function (n) {
      var use = Core.catUsage(S, n);
      h.push('<div class="hiddenrow"><span class="hi"><b>' + esc(n) + '</b><span class="tiny muted"> ' + use.count + '건 · ' + Core.money(use.sum) + '원</span></span>' +
        '<button class="btn sm" data-act="catunhide" data-cat="' + esc(n) + '">다시 보이기</button></div>');
    });
    sheet('숨긴 분류', h.join(''));
  }

  function doCatMerge(name, to, el) {
    if (!to || to === name) return;
    var n = 0;
    (S.tx || []).forEach(function (t) { if ((t.cat || '(분류 없음)') === name) { t.cat = to; n++; } });
    (S.fixed || []).forEach(function (f) { if ((f.cat || '') === name) f.cat = to; });
    S.settings.hiddenCats = (S.settings.hiddenCats || []).filter(function (x) { return x !== name; });
    save({ render: false });
    closeSheet(el);
    render();
    toast('‘' + name + '’ ' + n + '건을 ‘' + to + '’로 합쳤어요');
  }

  /* ---------- 차트: 월별 막대 ---------- */
  function svgBars(items) {
    var W = 320, H = 150, pl = 2, pr = 50, pt = 18, pb = 16;
    var max = 1;
    items.forEach(function (i) { max = Math.max(max, i.income, i.real); });
    var step = niceStep(max), top = Math.ceil(max / step) * step || 1;
    var n = items.length, slot = (W - pl - pr) / n, bw = Math.min(14, slot * 0.30);
    var y = function (v) { return pt + (H - pt - pb) * (1 - v / top); };
    var g = '';
    for (var k = 0; k <= 2; k++) {
      var val = top * k / 2, yy = y(val);
      g += '<line class="grid" x1="' + pl + '" x2="' + (W - pr + 2) + '" y1="' + yy.toFixed(1) + '" y2="' + yy.toFixed(1) + '"/>';
      g += '<text class="lbl" x="' + (W - 1) + '" y="' + (yy + 3).toFixed(1) + '" text-anchor="end">' + shortNum(val) + '</text>';
    }
    var bars = '';
    items.forEach(function (it, i) {
      var cx = pl + slot * (i + 0.5);
      var h1 = Math.max(0, H - pb - y(it.income)), h2 = Math.max(0, H - pb - y(it.real));
      bars += '<rect class="inc" x="' + (cx - bw - 1).toFixed(1) + '" y="' + y(it.income).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h1.toFixed(1) + '" rx="3"/>';
      bars += '<rect class="exp" x="' + (cx + 1).toFixed(1) + '" y="' + y(it.real).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h2.toFixed(1) + '" rx="3"/>';
      bars += '<text class="lbl" x="' + cx.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">' + esc(it.label) + '</text>';
    });
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="월별 수입과 실질 지출">' + g + bars + '</svg>';
  }
  function niceStep(max) {
    var p = Math.pow(10, Math.floor(Math.log(max) / Math.LN10));
    var n = max / p;
    var m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return m * p;
  }
  function shortNum(v) {
    var s = v < 0 ? '-' : '';
    v = Math.abs(v);
    if (v >= 100000000) return s + (v / 100000000).toFixed(v % 100000000 ? 1 : 0) + '억';
    if (v >= 10000) return s + (v / 10000 >= 10 ? Math.round(v / 10000) : (v / 10000).toFixed(1).replace(/\.0$/, '')) + '만';
    if (v >= 1000) return s + Math.round(v / 1000) + '천';
    return s + String(Math.round(v));
  }

  /* ---------- 거래 탭: 한달 달력 / 내역 목록 ---------- */
  function viewList() {
    var seg = '<div class="seg listseg">' +
      '<button class="' + (ui.listView === 'cal' ? 'on' : '') + '" data-act="listseg" data-v="cal">📅 한달 달력</button>' +
      '<button class="' + (ui.listView === 'list' ? 'on' : '') + '" data-act="listseg" data-v="list">📋 내역 목록</button></div>';
    return monthBar(ui.ym) + seg + (ui.listView === 'cal' ? viewCalendar() : viewTxList());
  }

  /* ---------- 한달 달력 · 주간 총액 그림 ---------- */
  /* 달력 칸 금액은 '만' 으로 줄이지 않고 정확한 숫자 그대로 (1,184,001 / −12,000) */
  function calAmt(v) {
    v = Math.round(Core.num(v));
    if (!v) return '';
    return v < 0 ? '−' + Core.money(-v) : Core.money(v);
  }
  function heatLevel(exp, max) {
    if (!exp || !max) return 0;
    var r = exp / max;
    return r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1;
  }
  /* ---------- 무지출 도장 (2026-12-11) ----------
     · 고정비를 빼고 직접 쓴 돈이 0원인 날에 치이카와 도장을 찍습니다.
     · 그림은 개인 DB(ledgers/<uid>/cardImgs)의 사진만 씁니다 — 공개 저장소에는 그림이 없어요.
     · 아직 그림을 못 받았으면 작은 핑크·민트 점으로 대신 보여 줍니다. */
  var NS_IMG_KEYS = ['hdr', 'sum', 'ban', 'shinhan', 'kb', 'samsung', 'yangka', 'bc'];
  function noSpendImgs() {
    var out = [], imgs = S.cardImgs || {};
    NS_IMG_KEYS.forEach(function (k) { if (imgs[k]) out.push(imgs[k]); });
    Object.keys(imgs).forEach(function (k) { if (NS_IMG_KEYS.indexOf(k) < 0 && imgs[k]) out.push(imgs[k]); });
    return out;
  }
  function noSpendStamp(c, nsd, imgs, size) {
    var src = imgs.length ? imgs[(c.day - 1) % imgs.length] : '';
    return '<span class="nospend-stamp ' + size + '" aria-hidden="true">' +
      (src ? '<img src="' + esc(src) + '" alt="">' : '<i class="fb"></i>') + '</span>';
  }
  function calCell(c, cal, today, ns, imgs) {
    if (!c) return '<div class="calcell blank" aria-hidden="true"></div>';
    var lv = heatLevel(c.expense, cal.maxDay);
    var nsd = ns && ns.map ? ns.map[c.date] : null;
    var cls = 'calcell' + (lv ? ' h' + lv : '') +
      (c.date === today ? ' today' : '') +
      (c.dow === 0 ? ' sun' : c.dow === 6 ? ' sat' : '') +
      (ui.selDate === c.date ? ' sel' : '') +
      (nsd ? ' ns' + ((nsd.onlyFixed || c.expense) ? ' sm' : ' big') : '');
    var amt = c.expense ? calAmt(c.expense) : '';
    var digits = amt.replace(/[^0-9]/g, '').length;
    var low = amt ? '<span class="dspend num' + (c.expense < 0 ? ' neg' : '') + (digits >= 7 ? ' long' : '') + '">' + amt + '</span>' : '';
    /* 고정비만 나간 날은 날짜 숫자 옆에 작게, 완전히 빈 날은 가운데에 크게 */
    var numRow = '<span class="calrow"><span class="dnum num">' + c.day + '</span>' +
      (nsd && (nsd.onlyFixed || amt) ? noSpendStamp(c, nsd, imgs, 'sm') : '') + '</span>';
    var big = (nsd && !(nsd.onlyFixed || amt)) ? noSpendStamp(c, nsd, imgs, 'big') : '';
    return '<button class="' + cls + '" data-act="calsel" data-v="' + c.date + '" aria-label="' + c.day + '일' +
      (c.expense > 0 ? ' 지출 ' + Core.money(c.expense) + '원' : c.expense < 0 ? ' 할인 ' + Core.money(-c.expense) + '원' : ' 지출 없음') +
      (c.income ? ' 수입 ' + Core.money(c.income) + '원' : '') + (nsd ? ' · 무지출' : '') + '">' +
      numRow + low + big + '</button>';
  }
  function viewCalendar() {
    var ym = ui.ym, cal = Core.monthCalendar(S, ym), today = Core.todayStr();
    var ns = Core.noSpend(S, ym, today), imgs = noSpendImgs();
    var out = [], DOW = ['월', '화', '수', '목', '금', '토', '일'];
    var isCur = (String(today).slice(0, 7) === ym);
    var isFuture = (String(today).slice(0, 7) < ym);
    var showNs = !isFuture && cal.count > 0;
    var nsTitle = isCur ? '무지출 ' + ns.count + '일 ✨' : '무지출 ' + ns.count + '일';

    /* ① 주별 지출 총액 그림 */
    out.push('<div class="card weekcard"><h2>' + ic('chart', 15) + ' 주별 지출 그림 <span class="sub">1주~' + cal.weeks.length + '주</span></h2>' +
      '<div class="weekchart">' + weekBars(cal, { avg: true, sel: true }) + '</div>' +
      '<p class="hint" style="margin-top:4px">' + (cal.maxWeek ? '가장 많이 쓴 주는 <b>' + cal.maxWeekIdx + '주</b> (' + Core.money(cal.maxWeek) + '원) · 점선은 주 평균 ' + Core.money(cal.avgWeek) + '원' : '아직 지출이 없어요') + '</p></div>');

    /* ② 한 달 달력 표 (월~일 · 매 주 아래 주간 합계 띠) */
    out.push('<div class="card calcard"><h2>' + ic('receipt', 15) + ' 한 달 달력 <span class="sub">' + esc(ym.slice(0, 4)) + '년 ' + cal.month + '월</span>' +
      (showNs ? '<span class="nsbadge' + (ns.count ? '' : ' off') + '" title="고정비를 빼고 직접 쓴 돈이 0원인 날">' + nsTitle + '</span>' : '') + '</h2>');
    out.push('<div class="caldow">' + DOW.map(function (d, i) {
      return '<span class="' + (i === 5 ? 'sat' : i === 6 ? 'sun' : '') + '">' + d + '</span>';
    }).join('') + '</div>');
    cal.weeks.forEach(function (w) {
      out.push('<div class="calweek">' + w.days.map(function (c) { return calCell(c, cal, today, ns, imgs); }).join('') + '</div>');
      if (w.startDay === null) return;
      var pct = cal.maxWeek ? Math.max(3, w.expense / (cal.maxWeek * 1.02) * 100) : 0;
      out.push('<button class="calwk' + (ui.selWeek === w.idx ? ' sel' : '') + (w.expense >= cal.maxWeek && w.expense ? ' top' : '') + '" data-act="calweek" data-v="' + w.idx + '" aria-label="' + w.label + ' 합계 ' + Core.money(w.expense) + '원">' +
        '<span class="lb"><b>' + w.label + '</b><i>' + w.range + '</i></span>' +
        '<span class="wbar"><i style="width:' + pct.toFixed(1) + '%"></i></span>' +
        '<span class="amt num">' + (w.expense ? Core.money(w.expense) + '<small>원</small>' : '<span class="muted">—</span>') + '</span></button>');
    });
    out.push('<div class="caltot"><span>이 달 합계</span><span class="num">' + Core.money(cal.totalExpense) + '원</span></div>' +
      '<p class="hint">하루 평균 ' + Core.money(cal.avgDay) + '원 · ' + cal.count + '건 · 색이 진할수록 그날 지출이 많아요' +
      (ns.count ? ' · 도장은 고정비 빼고 직접 쓴 돈이 0원인 날' : '') + '</p></div>');

    /* ③ 고른 날짜·주 상세 */
    if (ui.selDate) out.push(calDayCard(ui.selDate));
    else if (ui.selWeek) out.push(calWeekCard(cal, ui.selWeek));
    else out.push('<p class="hint" style="text-align:center;margin:2px 0 8px">날짜를 누르면 그날 내역이, 주차를 누르면 그 주 내역이 아래에 펼쳐져요</p>');
    return out.join('');
  }

  function calDayCard(date) {
    var txs = (S.tx || []).filter(function (t) { return t.date === date; });
    txs.sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : 1; });
    var exp = 0, inc = 0, i;
    for (i = 0; i < txs.length; i++) {
      var a = Core.num(txs[i].amount);
      if (txs[i].kind === '수입') inc += a;
      else if (Core.OUTGOING[txs[i].kind] || txs[i].kind === '카드할인') exp += a;
    }
    var out = ['<div class="card daycard"><h2>' + ic('receipt', 15) + ' ' + esc(Core.dayLabel(date)) +
      '<span class="sub num">' + (exp ? '지출 ' + Core.money(exp) : '지출 없음') + (inc ? ' · 수입 ' + Core.money(inc) : '') + '</span></h2>'];
    if (!txs.length) out.push('<div class="empty">이날은 적은 내역이 없어요</div>');
    else {
      out.push('<div class="txlist">');
      txs.forEach(function (t) {
        var sub = [];
        if (t.cat) sub.push(t.cat);
        if (t.method && t.kind !== '수입') sub.push(t.method);
        if (t.memo) sub.push(t.memo);
        var sign = (t.kind === '지출' || t.kind === '할부') ? '−' : (t.kind === '수입' ? '+' : '');
        var amtTxt = t.kind === '카드할인' ? Core.signed(t.amount) : sign + Core.money(Math.abs(t.amount));
        out.push('<button class="tx k-' + esc(t.kind) + '" data-act="txopen" data-v="' + esc(t.id) + '">' +
          '<span class="tc">' + kindIcon(t.kind, 15) + '</span>' +
          '<span class="tb"><span class="ti">' + esc(t.item || '(항목 없음)') + '</span>' +
          '<span class="tm">' + esc(sub.join(' · ') || t.kind) + '</span></span>' +
          '<span class="ta num">' + amtTxt + '</span></button>');
      });
      out.push('</div>');
    }
    out.push('<button class="btn ghost sm widebtn" data-act="caladd" data-v="' + esc(date) + '">＋ 이날 거래 추가</button></div>');
    return out.join('');
  }

  function calWeekCard(cal, idx) {
    var w = cal.weeks.filter(function (x) { return x.idx === idx; })[0];
    if (!w) return '';
    var out = ['<div class="card daycard"><h2>' + ic('trend', 15) + ' ' + w.label + ' 내역 <span class="sub num">' +
      esc(w.range) + ' · ' + (w.expense ? '지출 ' + Core.money(w.expense) + '원' : '지출 없음') + '</span></h2>'];
    var any = false;
    w.days.forEach(function (c) {
      if (!c || !c.tx.length) return;
      var rows = c.tx.filter(function (t) { return t.kind === '카드할인' || Core.OUTGOING[t.kind]; });
      if (!rows.length) return;
      any = true;
      out.push('<div class="daygroup" style="margin-bottom:8px"><div class="dayhead"><span>' + esc(Core.dayLabel(c.date)) + '</span>' +
        '<span class="dsum num">' + (c.expense ? '지출 ' + Core.money(c.expense) : '지출 없음') + '</span></div><div class="txlist">');
      rows.forEach(function (t) {
        var sub = [];
        if (t.cat) sub.push(t.cat);
        if (t.method && t.kind !== '수입') sub.push(t.method);
        var sign = (t.kind === '지출' || t.kind === '할부') ? '−' : (t.kind === '수입' ? '+' : '');
        var amtTxt = t.kind === '카드할인' ? Core.signed(t.amount) : sign + Core.money(Math.abs(t.amount));
        out.push('<button class="tx k-' + esc(t.kind) + '" data-act="txopen" data-v="' + esc(t.id) + '">' +
          '<span class="tc">' + kindIcon(t.kind, 15) + '</span>' +
          '<span class="tb"><span class="ti">' + esc(t.item || '(항목 없음)') + '</span>' +
          '<span class="tm">' + esc(sub.join(' · ') || t.kind) + '</span></span>' +
          '<span class="ta num">' + amtTxt + '</span></button>');
      });
      out.push('</div></div>');
    });
    if (!any) out.push('<div class="empty">이 주에는 적은 내역이 없어요</div>');
    out.push('</div>');
    return out.join('');
  }

  /* ---------- 거래 목록 ---------- */
  /* 여러 구분을 한 번에 보는 필터 — 합계가 요약 카드 금액과 1원까지 맞도록
     실질 = 지출 + 할부 + 카드할인(음수) / 수지 = 이체만 빼고 전부 */
  var KIND_PRESET = {
    '실질': ['지출', '할부', '카드할인'],
    '수지': ['수입', '지출', '할부', '카드할인']
  };
  function viewTxList() {
    var ym = ui.ym, all = Core.txOf(S, ym), out = [];
    var list = all.slice();
    if (ui.q) {
      var q = ui.q.toLowerCase();
      list = list.filter(function (t) {
        return (t.item || '').toLowerCase().indexOf(q) >= 0 || (t.cat || '').toLowerCase().indexOf(q) >= 0 ||
          (t.memo || '').toLowerCase().indexOf(q) >= 0 || (t.method || '').toLowerCase().indexOf(q) >= 0 ||
          Core.money(t.amount).indexOf(q) >= 0;
      });
    }
    /* '실질'(지출+할부+카드할인) · '수지'(이체만 빼고 전부)는 여러 구분을 한 번에 보는 필터입니다.
       '결제예정'은 이번 달 카드 거래 중 아직 선결제 체크를 안 한 것만 골라 '앞으로 결제할 금액'과 맞춥니다.
       (현금·상품권·포인트·계좌·이체는 카드 실적·결제 예정 계산에서 빼므로 여기서도 뺍니다) */
    var ppMode = ui.fKind === '결제예정';
    /* 결제수단 필터가 카드인지 — 현금·상품권 같은 결제수단에 '…로 선결제 안 한 거래가 없어요'를 붙이지 않으려고 */
    var ppFilterIsCard = !!(ppMode && ui.fMethod && perfDefs().some(function (d) { return d.method === ui.fMethod; }));
    if (ui.fKind) {
      if (ppMode) {
        list = list.filter(function (t) {
          return (t.kind === '지출' || t.kind === '할부') && t.method && !PERF_NOCARD.test(t.method) && !t.prepaid;
        });
      } else {
        var preset = KIND_PRESET[ui.fKind];
        list = preset ? list.filter(function (t) { return preset.indexOf(t.kind) >= 0; })
                      : list.filter(function (t) { return t.kind === ui.fKind; });
      }
    }
    if (ui.fCat) list = list.filter(function (t) { return t.cat === ui.fCat; });
    if (ui.fMethod) list = list.filter(function (t) { return t.method === ui.fMethod; });
    list.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1); });

    var iss = Core.issues(S, ym), issMap = {};
    iss.forEach(function (i) { issMap[i.id] = i.reasons; });
    out.push('<div class="searchbar"><input id="q" type="search" inputmode="search" placeholder="🔍 항목·분류·메모·금액 검색" value="' + esc(ui.q) + '" data-act="q"></div>');
    /* '전체' 바로 뒤에 '결제예정' 칩을 늘 세워 둡니다 — 요약의 '결제 예정' 카드로 들어오든
       하단 '거래' 탭을 직접 눌러 들어오든 같은 자리에서 바로 고를 수 있게.
       '실질'·'수지'는 지금처럼 요약 카드에서 들어왔을 때만 맨 앞에 세웁니다. */
    var kindChips = ['', '결제예정', '지출', '수입', '이체', '카드할인', '할부'];
    if (ui.fKind && KIND_PRESET[ui.fKind]) kindChips.unshift(ui.fKind);
    out.push('<div class="filters">' + kindChips.map(function (k) {
      return '<button class="chip' + (ui.fKind === k ? ' on' : '') + '" data-act="fkind" data-v="' + k + '">' + (k || '전체') + '</button>';
    }).join('') + '</div>');

    var catNames = S.settings.expCats.map(function (c) { return c.name; }).concat(S.settings.incCats);
    var uniqCats = catNames.filter(function (v, i, a) { return a.indexOf(v) === i; });
    out.push('<div class="filters">' +
      '<select class="chip" data-act="fcat" style="max-width:44%">' + '<option value="">분류 전체</option>' +
      uniqCats.map(function (c) { return '<option value="' + esc(c) + '"' + (ui.fCat === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
      '<select class="chip" data-act="fmethod" style="max-width:44%">' + '<option value="">결제수단 전체</option>' +
      S.settings.methods.map(function (m) { return '<option value="' + esc(m) + '"' + (ui.fMethod === m ? ' selected' : '') + '>' + esc(m) + '</option>'; }).join('') + '</select>' +
      (ui.fCat || ui.fMethod || ui.fKind || ui.q ? '<button class="chip mini" data-act="fclear">필터 지우기</button>' : '') +
      '</div>');

    /* 💳 결제 예정 내역 — 위에 카드별 '사용 · 선결 · 남은 결제'를 먼저 보여 줘서
       어떤 카드에서 얼마가 왜 빠졌는지 한눈에 확인하게 합니다 (선결제 금액은 실적 탭에서 고칠 수 있어요) */
    if (ppMode) {
      var pt = prepayTotals();
      /* 카드 행 자체를 누를 수 있게(button) — 누르면 그 카드로 쓴 내역만 아래 목록에 걸러 보입니다.
         지금 걸러 보고 있는 카드는 .on + '▾ 선택됨'으로 또렷이 표시하고, 다시 누르면 전체 카드로 돌아갑니다. */
      var ppRows = pt.rows.map(function (r) {
        var on = !!(r.method && ui.fMethod === r.method);
        var chev = r.method ? '<span class="pp-chev">' + (on ? '▾ 선택됨' : '▸') + '</span>' : '';
        var inner = '<div class="pp-l1"><span class="pp-nm">' + esc(r.label) + '</span>' + chev +
          '<span class="pp-am num">' + Core.money(r.billed) + '원</span></div>' +
          '<div class="pp-l2 num">사용 ' + Core.money(r.spend) + ' · 선결 ' + Core.money(r.prepay) + '</div>';
        if (!r.method) return '<div class="pp-row">' + inner + '</div>';
        return '<button type="button" class="pp-row pp-card tap' + (on ? ' on' : '') + '" data-act="ppcard" data-v="' + esc(r.method) + '"' +
          ' aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + esc(r.label) + (on ? ' 필터 풀고 전체 카드 내역 보기' : '로 쓴 내역만 보기') + '">' + inner + '</button>';
      }).join('');
      out.push('<div class="card ppbox"><h2>' + ic('card', 15) + ' 카드별 결제 예정 <span class="sub">' + esc(ym.slice(5, 7)) + '월 · 선결제 빼고</span></h2>' +
        (ppRows ? '<div class="pp-list">' + ppRows + '</div>' : '<div class="empty">이 달 카드 결제가 없어요</div>') +
        '<div class="pp-total"><span class="num">카드 사용 ' + Core.money(pt.spend) + ' − 선결 ' + Core.money(pt.prepay) + '</span>' +
        '<b class="num">남은 결제 ' + Core.money(pt.billed) + '원</b></div>' +
        (ppRows ? (ppFilterIsCard
          ? '<p class="pp-sel on">🔎 <b>' + esc(ui.fMethod) + '</b>로 쓴 내역만 보고 있어요 · 카드를 다시 누르면 전체</p>'
          : '<p class="pp-sel">카드를 누르면 그 카드로 쓴 내역만 아래에 걸러서 보여 줘요.</p>') : '') +
        (pt.prepay > 0 ? '<p class="pp-note">선결 = 실적 탭에서 <b>선결 ✓</b>한 거래 + 직접 입력한 금액. 직접 입력한 금액은 거래 한 건씩이 아니라 카드 금액에서 한 번에 빼요.</p>' : '') +
        '</div>');
    }

    if (iss.length) {
      out.push('<div class="card" style="border-color:#F0DDB6;background:#FEF9EE"><h2 style="color:#7D5A15">' + ic('tag', 15) + ' 점검할 줄 ' + iss.length + '개</h2>' +
        '<p class="hint" style="margin:0">설정에 없는 분류·결제수단이거나 분류가 비어 있어요. 줄을 눌러 고칠 수 있어요.</p></div>');
    }

    var listSum = 0;
    list.forEach(function (t) { if (t.kind === '지출' || t.kind === '할부') listSum += Core.num(t.amount); });
    /* 걸러 보고 있는 카드가 있으면 건수 줄에도 어떤 카드인지 함께 적습니다 */
    var ppCardNm = (ppMode && ui.fMethod) ? ui.fMethod : '';
    out.push('<div class="card" style="padding:10px 12px"><div class="l1" style="display:flex;align-items:baseline;gap:6px">' +
      '<b style="font-size:13px">' + esc(ym.slice(5, 7)) + '월 ' + (ppMode ? (ppCardNm ? esc(ppCardNm) + ' ' : '') + '결제할 거래 ' : '') + list.length + '건</b>' +
      '<span class="muted tiny" style="margin-left:auto">' + (ppMode
        ? '선결제 빼고 ' + Core.money(listSum) + '원'
        : '수입 ' + Core.money(Core.stats(S, ym).income) + ' · 실질지출 ' + Core.money(Core.stats(S, ym).real)) + '</span></div></div>');

    if (!list.length) {
      out.push('<div class="card"><div class="empty">' + (ppMode ? (ppFilterIsCard ? esc(ui.fMethod) + '로 선결제 안 한 거래가 없어요'
        : (ui.fMethod || ui.fCat || ui.q ? '조건에 맞는 거래가 없어요' : '이 달에 선결제 안 한 카드 거래가 없어요')) :
        (all.length ? '조건에 맞는 거래가 없어요' : '이 달 거래가 없어요.<br>아래 ＋ 로 첫 거래를 적어 보세요')) + '</div></div>');
      return out.join('');
    }

    var groups = {}, order = [];
    list.forEach(function (t) {
      if (!groups[t.date]) { groups[t.date] = []; order.push(t.date); }
      groups[t.date].push(t);
    });
    order.forEach(function (d) {
      var daySum = 0, dayIn = 0;
      groups[d].forEach(function (t) {
        if (t.kind === '지출' || t.kind === '할부') daySum += Core.num(t.amount);
        else if (t.kind === '카드할인') daySum += Core.num(t.amount);
        else if (t.kind === '수입') dayIn += Core.num(t.amount);
      });
      out.push('<div class="daygroup"><div class="dayhead"><span>' + esc(Core.dayLabel(d)) + '</span>' +
        '<span class="dsum">' + (daySum ? '지출 ' + Core.money(daySum) : '') + (dayIn ? (daySum ? ' · ' : '') + '수입 ' + Core.money(dayIn) : '') + '</span></div><div class="txlist">');
      groups[d].forEach(function (t) {
        var warn = issMap[t.id] ? '<span class="warn" title="' + esc(issMap[t.id].join(', ')) + '">⚠️</span>' : '';
        var isNew = !!(newTxHL && newTxHL[txIdOf(t)]);
        var sub = [];
        if (t.cat) sub.push(t.cat);
        if (t.method && t.kind !== '수입') sub.push(t.method);
        if (t.memo) sub.push(t.memo);
        var sign = (t.kind === '지출' || t.kind === '할부') ? '−' : (t.kind === '수입' ? '+' : '');
        var amtTxt = t.kind === '카드할인' ? Core.signed(t.amount) : sign + Core.money(Math.abs(t.amount));
        out.push('<button class="tx k-' + esc(t.kind) + (isNew ? ' newtx' : '') + '" data-act="txopen" data-v="' + esc(t.id) + '">' +
          '<span class="tc">' + kindIcon(t.kind, 15) + '</span>' +
          '<span class="tb"><span class="ti">' + esc(t.item || '(항목 없음)') + warn + (isNew ? '<span class="newtag">새 내역</span>' : '') + '</span>' +
          '<span class="tm">' + esc(sub.join(' · ') || t.kind) + '</span></span>' +
          '<span class="ta num">' + amtTxt + '</span></button>');
      });
      out.push('</div></div>');
    });
    return out.join('');
  }
  function kindIcon(k, size) {
    var m = { '지출': 'coin', '수입': 'wallet', '이체': 'swap', '카드할인': 'tag', '할부': 'receipt' };
    return ic(m[k] || 'coin', size || 14);
  }

  /* ---------- 추이 ---------- */
  function viewTrend() {
    var out = [];
    out.push('<div class="seg">' +
      '<button class="' + (ui.trendSeg === 'year' ? 'on' : '') + '" data-act="tseg" data-v="year">' + ic('trend', 14) + ' 연간추이</button>' +
      '<button class="' + (ui.trendSeg === 'asset' ? 'on' : '') + '" data-act="tseg" data-v="asset">' + ic('bank', 14) + ' 자산추이</button></div>');
    out.push(ui.trendSeg === 'year' ? viewYear() : viewAsset());
    return out.join('');
  }

  function viewYear() {
    var t = Core.yearTable(S, ui.year), ct = Core.yearCatTotals(S, ui.year), out = [];
    out.push('<div class="monthbar">' +
      '<button class="nav" data-act="year" data-v="-1">◀</button>' +
      '<div class="cur">' + ui.year + '년</div>' +
      '<button class="nav" data-act="year" data-v="1">▶</button>' +
      '<button class="today" data-act="yearnow">올해</button></div>');

    out.push('<div class="card"><h2>' + ui.year + '년 한 해 <span class="sub">월별</span></h2>' +
      '<table class="tbl"><thead><tr><th>월</th><th>수입</th><th>실질 지출</th><th>수지</th></tr></thead><tbody>');
    t.rows.forEach(function (r) {
      var zero = !r.count;
      out.push('<tr class="' + (zero ? 'zero' : '') + '"><td>' + r.month + '월</td>' +
        '<td>' + (zero ? '·' : Core.money(r.income)) + '</td>' +
        '<td>' + (zero ? '·' : Core.money(r.real)) + '</td>' +
        '<td>' + (zero ? '·' : Core.signed(r.balance)) + '</td></tr>');
    });
    out.push('</tbody><tfoot><tr><td>합계</td><td>' + Core.money(t.total.income) + '</td><td>' + Core.money(t.total.real) + '</td><td>' + Core.signed(t.total.balance) + '</td></tr>' +
      '<tr><td>월평균</td><td>' + Core.money(t.total.avgIncome) + '</td><td>' + Core.money(t.total.avgReal) + '</td><td>' +
      (t.total.months ? Core.signed(t.total.balance / t.total.months) : '—') + '</td></tr></tfoot></table>' +
      '<p class="hint">기록이 있는 달 ' + t.total.months + '개월 기준</p></div>');

    out.push('<div class="card"><h2>월별 그래프</h2>' + svgBars(t.rows.map(function (r) {
      return { label: r.month + '', income: r.income, real: r.real };
    })) + '<div class="legend"><span><i style="background:#A9CDB4"></i>수입</span><span><i style="background:#EBD9C4"></i>실질 지출</span></div></div>');

    out.push('<div class="card"><h2>분류별 연간 지출 <span class="sub">' + ui.year + '년 합계</span></h2><div class="rows">');
    if (!ct.length) out.push('<div class="empty">아직 지출 기록이 없어요</div>');
    ct.forEach(function (r) {
      var share = t.total.real ? r.total / (t.total.expense + t.total.installment) : 0;
      out.push('<div class="row"><div class="l1"><span class="nm">' + esc(r.name) + '</span><span class="amt num">' + Core.money(r.total) + '</span></div>' +
        '<div class="l2"><div class="bar"><i style="width:' + Math.min(100, Math.max(1, share * 100)) + '%"></i></div><span class="meta">' + Core.pct(share, 0) + '</span></div></div>');
    });
    out.push('</div></div>');
    return out.join('');
  }

  function viewAsset() {
    var series = Core.assetSeries(S), out = [];
    var cols = S.settings.assetCols || [];
    var exCount = series.filter(function (r) { return r.ex; }).length;
    var cur = Core.assetRow(S, ui.ym);

    out.push('<div class="card"><h2>' + ic('bank', 15) + ' 자산추이 <span class="sub">한 달에 한 번 적으면 그래프가 그려져요</span></h2>' +
      '<p class="hint" style="margin-top:0">시작 ' + esc(S.settings.assetStart || '—') + ' · 적은 달 ' + series.length + '개 · 항목 ' + cols.length + '개</p>' +
      '<p class="hint" style="margin-top:2px">' + cols.map(function (c) { return esc(c); }).join(' · ') + '</p>' +
      '<div class="btnline"><button class="btn ghost sm" data-act="assetmon">이번 달 잔액 적기</button>' +
      '<button class="btn ghost sm" data-act="assetcols">항목명 편집</button>' +
      (exCount ? '<button class="btn ghost sm" data-act="assetclear">예시 ' + exCount + '개 지우기</button>' : '') +
      '</div></div>');

    out.push('<div class="card"><h2>순자산 흐름</h2>' + svgLine(series) + '</div>');

    out.push('<div class="card"><h2>월별 자산 <span class="sub">' + (series.length ? series[0].ym + ' ~ ' + series[series.length - 1].ym : '') + '</span></h2><div class="rows">');
    if (!series.length) out.push('<div class="empty">자산을 적으면 여기에 달마다 쌓여요</div>');
    series.slice().reverse().forEach(function (r) {
      out.push('<button class="arow" style="width:100%;text-align:left;background:none" data-act="assetopen" data-v="' + esc(r.ym) + '">' +
        '<span class="am">' + esc(r.ym.slice(2)) + '</span>' +
        '<span class="ab"><span class="an num">' + Core.money(r.net) + '</span>' +
        '<div class="as">총자산 ' + Core.money(r.total) + ' · 부채 ' + Core.money(r.debt) +
        (r.delta === null ? '' : ' · 전월 ' + Core.signed(r.delta)) + '</div>' +
        '<div class="as">그 달 수지 ' + Core.signedWon(r.monthBalance) + (r.ex ? ' <span class="badge ex">예시</span>' : '') + '</div></span>' +
        '</button>');
    });
    out.push('</div>');
    if (cur) out.push('<p class="hint">' + esc(ui.ym) + ' 순자산 ' + Core.money(cur.net) + ' · 항목별로 눌러 고칠 수 있어요</p>');
    out.push('</div>');
    return out.join('');
  }
  function svgLine(series) {
    var W = 320, H = 150, pl = 2, pr = 48, pt = 18, pb = 20;
    if (!series.length) return '<div class="empty">아직 자산 기록이 없어요</div>';
    var vals = series.map(function (r) { return r.net; });
    var max = Math.max.apply(null, vals), min = Math.min.apply(null, vals);
    if (min > 0) min = 0;                                   // 모두 양수면 바닥은 0원부터
    if (max === min) { max = max + 100000; }
    var pad = (max - min) * 0.12; max += pad; if (min > 0) min = Math.max(0, min - pad);
    var x = function (i) { return pl + (W - pl - pr) * (series.length === 1 ? 0.5 : i / (series.length - 1)); };
    var y = function (v) { return pt + (H - pt - pb) * (1 - (v - min) / (max - min)); };
    var d = '', pts = [];
    series.forEach(function (r, i) {
      var px = x(i), py = y(r.net);
      pts.push([px, py]);
      d += (i ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1) + ' ';
    });
    var area = d + 'L' + x(series.length - 1).toFixed(1) + ' ' + (H - pb) + ' L' + x(0).toFixed(1) + ' ' + (H - pb) + ' Z';
    var g = '';
    for (var k = 0; k <= 2; k++) {
      var val = min + (max - min) * k / 2, yy = y(val);
      g += '<line class="grid" x1="' + pl + '" x2="' + (W - pr + 2) + '" y1="' + yy.toFixed(1) + '" y2="' + yy.toFixed(1) + '"/>' +
        '<text class="lbl" x="' + (W - 1) + '" y="' + (yy + 3).toFixed(1) + '" text-anchor="end">' + shortNum(val) + '</text>';
    }
    var dots = pts.map(function (p, i) {
      return '<circle class="dot" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3"/>';
    }).join('');
    var labels = series.map(function (r, i) {
      if (series.length > 8 && i % 2) return '';
      return '<text class="lbl" x="' + x(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(r.ym.slice(5)) + '</text>';
    }).join('');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="순자산 흐름">' +
      '<defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#A9CDB4"/><stop offset="1" stop-color="#A9CDB4" stop-opacity="0"/></linearGradient></defs>' +
      g + '<path class="area" d="' + area + '"/><path class="line" d="' + d + '"/>' + dots + labels + '</svg>';
  }

  /* ---------- 고정비 ---------- */
  /* 고정비 목록은 결제일(day)이 빠른 순서로 보여 줍니다.
     · day 가 1~31 숫자면 그 숫자, 비었거나 숫자가 없으면 맨 아래(999)
     · 같은 날짜끼리는 S.fixed 배열 순서를 그대로 지킵니다(안정 정렬 — 동점이면 원래 자리)
     · 저장된 S.fixed 는 건드리지 않고, 화면에 그릴 plan 만 정렬합니다 */
  function fixedDayKey(f) {
    var m = String((f && f.day != null) ? f.day : '').match(/\d+/);
    var d = m ? parseInt(m[0], 10) : 0;
    return (d >= 1 && d <= 31) ? d : 999;
  }
  function sortFixedPlan(plan) {
    return plan.map(function (p, i) { return { p: p, i: i, d: fixedDayKey(p.f) }; })
      .sort(function (a, b) { return (a.d - b.d) || (a.i - b.i); })
      .map(function (x) { return x.p; });
  }
  /* ============================================================
     5-c. 고정지출 장부 — '확인된 고정지출' 요약 + 'M월 납부 달력' (v48)
     ------------------------------------------------------------
     · 시안(work/budget-fixed-mockup.png, 승인본)을 그대로 옮겨 고정비 탭 맨 위에 놓습니다.
     · 완료 판정 — 이번 달: 결제일 ≤ 오늘 → 완료(초록) · 지난 달: 전부 완료 · 다음 달: 전부 예정
     · 결제일(day)이 없거나 금액이 빈 고정비는 달력·진행률에서 빠지고,
       '결제일 미입력 N건' 배지와 안내 줄로만 알려 줍니다.
     · 12-16 은혜님 "월급 리셋일은 필요 없다" → 월급날 리셋 문구·민트 강조·월급 배지는 없습니다.
     ============================================================ */
  var DOW_KR = ['일', '월', '화', '수', '목', '금', '토'];
  function fxDow(y, m, d) { return new Date(y, m - 1, d).getDay(); }
  function fxDayLabel(ym, d) {
    return d + '일 (' + DOW_KR[fxDow(parseInt(ym.slice(0, 4), 10), parseInt(ym.slice(5, 7), 10), d)] + ')';
  }
  /* 오늘부터 그 날짜까지 남은 날수 (D-N) — 오늘이면 0 */
  function fxLeftDays(ym, d) {
    var t = new Date(); t.setHours(0, 0, 0, 0);
    var g = new Date(parseInt(ym.slice(0, 4), 10), parseInt(ym.slice(5, 7), 10) - 1, d);
    return Math.round((g.getTime() - t.getTime()) / 86400000);
  }
  /* 이 달 고정지출 장부 계산 — 화면에 필요한 숫자만 뽑습니다 */
  function fixedLedgerModel() {
    var ym = ui.ym, dim = Core.daysInMonth(ym);
    var today = Core.todayStr(), tYm = today.slice(0, 7), tDay = parseInt(today.slice(8, 10), 10);
    var past = ym < tYm, future = ym > tYm, d, i;
    var plan = Core.fixedPlan(S, ym);
    var valid = 0, sum = 0, calN = 0, doneN = 0, noDay = 0, zeroN = 0, byDay = {};
    for (i = 0; i < plan.length; i++) {
      var p = plan[i];
      if (p.ex || p.beforeStart || p.afterEnd) continue;   /* 예시·기간 밖은 장부에서 뺍니다 */
      valid++; sum += Core.num(p.amount);
      var day = fixedDayKey(p.f);
      if (day === 999) { noDay++; continue; }                /* 결제일 없음 → 달력에 못 올림 */
      if (!(Core.num(p.amount) > 0)) { zeroN++; continue; }  /* 금액 없음 → 달력에서 뺌 */
      var done = past || (!future && day <= tDay);
      var c = byDay[day] || (byDay[day] = { day: day, done: done, n: 0, sum: 0, items: [] });
      c.items.push(p); c.n++; c.sum += Core.num(p.amount);
      calN++; if (done) doneN++;
    }
    /* 다음 납부 — 아직 지나지 않은 가장 가까운 결제일 (지난 달은 다음 납부가 없습니다) */
    var nextDay = 0;
    if (!past) {
      for (d = 1; d <= dim; d++) {
        if (!byDay[d]) continue;
        if (!future && d <= tDay) continue;
        nextDay = d; break;
      }
    }
    return { ym: ym, dim: dim, past: past, future: future, today: today, tDay: tDay,
      valid: valid, sum: sum, calN: calN, doneN: doneN, noDay: noDay, zeroN: zeroN,
      byDay: byDay, nextDay: nextDay };
  }
  function fixedLedgerCards() {
    var m = fixedLedgerModel(), out = [];
    var yy = parseInt(m.ym.slice(0, 4), 10), mo = parseInt(m.ym.slice(5, 7), 10);
    var mm = String(mo), d, i;
    var restN = m.calN - m.doneN, pct = m.calN ? Math.round(m.doneN / m.calN * 100) : 0;
    var tHead = m.today.slice(5, 7) + '.' + m.today.slice(8, 10) +
      ' (' + DOW_KR[fxDow(parseInt(m.today.slice(0, 4), 10), parseInt(m.today.slice(5, 7), 10), parseInt(m.today.slice(8, 10), 10))] + ')';

    /* --- 1. 확인된 고정지출 --- */
    out.push('<div class="card fx-sum"><div class="fx-hd"><span class="ttl">확인된 고정지출</span>' +
      (m.noDay ? '<span class="fx-bd">결제일 미입력 ' + m.noDay + '건</span>' : '') +
      '<span class="dt">' + esc(tHead) + '</span></div>' +
      '<div class="fx-rule">결제일이 지나면 <b>자동으로 완료 체크</b></div>' +
      '<div class="fx-amt"><span class="w">₩</span><span class="n">' + Core.money(m.sum) + '</span><span class="u">원</span></div>' +
      '<p class="fx-cap">' + esc(mm) + '월 고정지출 <b>' + m.valid + '건</b> 전체' +
      (m.calN ? ' · 그중 결제일이 있는 <b>' + m.calN + '건</b>을 달력에서 체크해요' : '') + '</p>');
    if (m.calN) {
      var seg = '';
      for (d = 1; d <= m.dim; d++) {
        var c0 = m.byDay[d]; if (!c0) continue;
        for (i = 0; i < c0.n; i++) seg += '<i class="' + (c0.done ? 'on' : '') + '"></i>';
      }
      out.push('<div class="fx-bar">' + seg + '</div>' +
        '<div class="fx-prog"><span>완료 <b>' + m.doneN + '</b> · 남은 <b>' + restN + '</b></span>' +
        '<span class="pc">' + pct + '%</span></div>');
    }
    out.push('<div class="fx-dash"></div>');
    if (m.calN && m.nextDay) {
      var nc = m.byDay[m.nextDay];
      var names = nc.items.map(function (p) { return p.f.item || '(항목 없음)'; });
      var shown = names.slice(0, 3).join(' · ') + (names.length > 3 ? ' 외 ' + (names.length - 3) + '건' : '');
      var dn = fxLeftDays(m.ym, m.nextDay), pill = dn <= 0 ? '오늘' : 'D-' + dn;
      out.push('<div class="fx-next">다음 납부 ' + nc.n + '건 <span class="pill">' + esc(pill) + '</span> ' +
        '<span class="nm">' + esc(shown) + '</span>' +
        '<span class="when">' + esc(mm + '월 ' + fxDayLabel(m.ym, m.nextDay)) + '</span></div>');
    } else if (m.calN) {
      out.push('<div class="fx-next none">' + esc(mm) + '월 납부는 결제일이 모두 지나 완료됐어요</div>');
    } else {
      out.push('<div class="fx-next none">아직 결제일이 입력된 고정비가 없어요</div>');
    }
    if (m.noDay) out.push('<p class="hint">결제일이 없는 고정비 ' + m.noDay + '건은 달력에 표시되지 않아요. 결제일을 넣으면 그날부터 자동으로 체크돼요.</p>');
    if (m.zeroN) out.push('<p class="hint">금액이 비어 있는 ' + m.zeroN + '건은 달력에서 빠져 있어요.</p>');
    out.push('</div>');

    /* --- 2. M월 납부 달력 --- */
    var dow = '';
    for (i = 0; i < 7; i++) dow += '<span class="fx-dow' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '') + '">' + DOW_KR[i] + '</span>';
    var cells = [], lead = fxDow(yy, mo, 1);
    for (i = 0; i < lead; i++) cells.push('<span class="fx-cell"></span>');
    for (d = 1; d <= m.dim; d++) {
      var c = m.byDay[d], w0 = fxDow(yy, mo, d);
      var isToday = (m.ym === m.today.slice(0, 7)) && d === m.tDay;
      var cls = 'fx-cell' + (w0 === 0 ? ' sun' : w0 === 6 ? ' sat' : '') +
        (c ? ' has ' + (c.done ? 'done' : 'plan') : '') + (isToday ? ' today' : '') +
        (c && ui.fixedDay === String(d) ? ' sel' : '');
      var inner = '<span class="d">' + d + '</span>';
      if (c) {
        var dots = '';
        for (i = 0; i < Math.min(3, c.n); i++) dots += '<i class="' + (c.done ? 'd' : 'p') + '"></i>';
        inner += '<span class="fx-dots">' + dots + '</span>';
      }
      if (isToday) inner += '<span class="fx-cnt">오늘</span>';
      else if (c && c.n >= 2) inner += '<span class="fx-cnt">' + c.n + '건</span>';
      cells.push(c
        ? '<button type="button" class="' + cls + ' tap" data-act="fxcalday" data-v="' + d + '" aria-label="' +
          esc(mm + '월 ' + d + '일 ' + c.n + '건 ' + Core.money(c.sum) + '원 ' + (c.done ? '완료' : '예정')) + '">' + inner + '</button>'
        : '<span class="' + cls + '">' + inner + '</span>');
    }
    var doneD = [], planD = [];
    for (d = 1; d <= m.dim; d++) {
      if (!m.byDay[d]) continue;
      (m.byDay[d].done ? doneD : planD).push(d + '일');
    }
    var foot = '';
    if (doneD.length && planD.length) foot = doneD.join(' · ') + '은 결제일이 지나 완료, ' + planD.join(' · ') + '은 아직이에요.';
    else if (doneD.length) foot = doneD.join(' · ') + ' 결제일이 모두 지나 완료됐어요.';
    else if (planD.length) foot = planD.join(' · ') + ' 납부가 남아 있어요.';
    out.push('<div class="card fx-cal"><div class="fx-calhd"><span class="ttl">' + esc(mm) + '월 납부 달력</span>' +
      '<span class="fx-legend"><span><i class="p"></i>예정</span><span><i class="d"></i>완료</span></span></div>' +
      '<p class="fx-calsub">1일~말일' + (m.calN ? ' · 날짜를 누르면 그날 납부 항목이 보여요' : '') + '</p>' +
      '<div class="fx-grid">' + dow + cells.join('') + '</div>' +
      (foot ? '<p class="fx-calfoot">' + esc(foot) + '</p>' : ''));
    /* 달력에서 고른 날의 납부 항목 (이름·금액) */
    var sc = m.byDay[parseInt(ui.fixedDay || '', 10)];
    if (sc) {
      out.push('<div class="fx-daysel" id="fxDaySel"><div class="fx-daysel-hd"><b>' +
        esc(mm + '월 ' + fxDayLabel(m.ym, sc.day)) + '</b>' +
        '<span class="tag ' + (sc.done ? 'd' : 'p') + '">' + (sc.done ? '완료' : '예정') + '</span>' +
        '<span class="sum">' + sc.n + '건 · ' + Core.money(sc.sum) + '원</span>' +
        '<button type="button" class="x" data-act="fxcalday" data-v="' + sc.day + '" aria-label="닫기">✕</button></div>' +
        sc.items.map(function (p) {
          return '<div class="fx-drow"><i class="' + (sc.done ? 'd' : 'p') + '"></i>' +
            '<span class="nm">' + esc(p.f.item || '(항목 없음)') + '</span>' +
            '<span class="amt">' + Core.money(p.amount) + '</span></div>';
        }).join('') + '</div>');
    }
    out.push('</div>');
    return out.join('');
  }

  function viewFixed() {
    var plan = sortFixedPlan(Core.fixedPlan(S, ui.ym)), out = [];
    out.push(monthBar(ui.ym));
    out.push(fixedLedgerCards());
    var sumF = 0, exN = 0, dupN = 0, addN = 0, zeroN = 0, zeroNo = 0, offN = 0;
    var dupTx = [], batchTx = null;
    plan.forEach(function (p) {
      if (p.ex) { exN++; return; }
      if (p.beforeStart || p.afterEnd) { offN++; return; }   /* 이 달에는 나가지 않는 고정비 — 합계·넣기에서 뺌 */
      sumF += p.amount;
      if (p.zero) { if (p.dupTx) { zeroN++; if (dupTx.indexOf(p.dupTx) < 0) dupTx.push(p.dupTx); } else zeroNo++; return; }
      if (p.dup) { dupN++; if (p.dupTx && dupTx.indexOf(p.dupTx) < 0) dupTx.push(p.dupTx); } else addN++;
    });
    /* 일괄 넣기는 1건이 여러 항목을 담으므로 버튼에는 '거래 건수'로 적습니다 */
    dupTx.forEach(function (t) { if (t && t.fixedIds && t.fixedIds.length && !batchTx) batchTx = t; });
    var mm = ui.ym.slice(5, 7), rmN = dupN + zeroN, rmTxN = dupTx.length;
    var rmLabel = (batchTx && rmTxN === 1) ? esc(mm) + '월 고정비 묶음 빼기' : esc(mm) + '월에서 ' + Math.max(1, rmTxN) + '건 빼기';
    out.push('<div class="card"><h2>' + ic('repeat', 15) + ' 고정비 <span class="sub">매달 반복되는 항목</span></h2>' +
      '<p class="hint" style="margin-top:0">한 번 적어 두면 매달 <b>이번 달 거래내역에 넣기</b> 한 번으로 입력이 끝나요. 넣으면 그 달 <b>말일 날짜에 1건</b>으로 묶여 들어가고, 잘못 들어간 달은 <b>빼기</b>로 이번 달 거래내역에서만 되돌리고 고정비 목록에는 그대로 남겨 둘 수 있어요.</p>' +
      '<div class="btnline"><button class="btn ghost sm" data-act="fixednew">＋ 고정비 추가</button>' +
      (addN ? '<button class="btn sm" data-act="fixedapply">' + ic('download', 14) + ' ' + esc(mm) + '월에 ' + addN + '건 넣기</button>' : '') +
      (rmN ? '<button class="btn danger-ghost sm" data-act="fixedunapply">' + ic('upload', 14) + ' ' + rmLabel + '</button>' : '') +
      (exN ? '<button class="btn ghost sm" data-act="fixedclear">예시 ' + exN + '개 지우기</button>' : '') +
      '</div></div>');

    out.push('<div class="card"><h2>목록 <span class="sub">합계 ' + Core.money(sumF) + '원 / 달</span></h2><div class="rows">');
    if (!plan.length) out.push('<div class="empty">아직 고정비가 없어요.<br>월세·통신비·구독처럼 매달 나가는 돈을 적어 두세요</div>');
    plan.forEach(function (p, pi) {
      var f = p.f, badge, acts = '';
      /* 순서 바꾸기는 같은 날짜(또는 같은 '날짜 없음') 묶음 안에서만 움직이므로,
         묶음의 맨 위는 ↑, 맨 아래는 ↓ 를 흐리게 하고 날짜 경계에서도 흐리게 합니다 */
      var dk = fixedDayKey(f);
      var upOff = pi === 0 || fixedDayKey(plan[pi - 1].f) !== dk;
      var downOff = pi === plan.length - 1 || fixedDayKey(plan[pi + 1].f) !== dk;
      var mvBtns = '<button class="fbtn mv" data-act="fixedup" data-v="' + esc(f.id) + '"' + (upOff ? ' disabled' : '') + ' aria-label="순서 위로 옮기기" title="위로">↑</button>' +
        '<button class="fbtn mv" data-act="fixeddown" data-v="' + esc(f.id) + '"' + (downOff ? ' disabled' : '') + ' aria-label="순서 아래로 옮기기" title="아래로">↓</button>';
      if (p.ex) {
        badge = '<span class="badge ex">예시</span>';
      } else if (p.beforeStart) {
        badge = '<span class="badge mute">' + esc(String(f.startYm).slice(2, 4) + '.' + String(f.startYm).slice(5, 7)) + '부터</span>';
      } else if (p.afterEnd) {
        badge = '<span class="badge mute">상환 완료</span>';
      } else if (p.zero && p.dupTx) {
        badge = '<span class="badge warn">0원으로 들어감</span>';
        acts = '<button class="mini" data-act="fixedtake" data-v="' + esc(f.id) + '">빼기</button>';
      } else if (p.zero) {
        badge = '<span class="badge warn">금액 미입력</span>';
      } else if (p.dup) {
        badge = '<span class="badge ok">이번 달 들어감</span>';
        acts = '<button class="mini del" data-act="fixedtake" data-v="' + esc(f.id) + '">빼기</button>';
      } else {
        badge = '<span class="badge mute">이번 달 아직</span>';
        acts = '<button class="mini put" data-act="fixedput" data-v="' + esc(f.id) + '">넣기</button>';
      }
      var roundTxt = p.round ? (p.round.k + '/' + p.round.n + '회차') : '';
      out.push('<div class="li frow"><span class="tc" style="width:26px;height:26px;border-radius:9px;display:grid;place-items:center;background:var(--mint);color:var(--sage-ink);flex:0 0 auto">' + ic('repeat', 14) + '</span>' +
        '<span class="lb"><span class="nm">' + esc(f.item || '(항목 없음)') + '</span>' +
        '<span class="sb">' + esc([roundTxt, f.cat, f.method, f.day ? f.day + '일' : '', f.memo].filter(Boolean).join(' · ')) + '</span></span>' +
        '<span class="rt num">' + Core.money(p.amount) + '</span>' +
        '<div class="fx">' + badge + acts + '<span class="fsp"></span>' + mvBtns +
        '<button class="fbtn" data-act="fixededit" data-v="' + esc(f.id) + '" aria-label="고정비 수정">✎</button>' +
        '<button class="fbtn del" data-act="fixeddel" data-v="' + esc(f.id) + '" aria-label="고정비 목록에서 삭제">✕</button></div></div>');
    });
    out.push('</div>');
    if (batchTx) out.push('<p class="hint">' + esc(mm) + '월 고정비 ' + batchTx.fixedIds.length + '건(' + Core.money(Math.abs(Core.num(batchTx.amount))) + '원)은 ' + esc(String(batchTx.date).slice(8, 10)) + '일 날짜의 <b>' + esc(batchTx.item || '고정비') + '</b> 거래 1건으로 묶여 있어요.</p>');
    if (dupN) out.push('<p class="hint">이번 달에 이미 들어간 ' + dupN + '건은 다시 넣지 않고, 위의 <b>' + esc(mm) + '월에서 빼기</b>나 줄별 <b>빼기</b>로 이번 달 거래내역에서만 뺄 수 있어요.</p>');
    if (offN) out.push('<p class="hint">시작 전이거나 상환 끝난 ' + offN + '건은 이 달 합계와 넣기에서 빠져 있어요.</p>');
    if (zeroNo) out.push('<p class="hint">금액이 비어 있는 고정비 ' + zeroNo + '건은 넣기·빼기 계산에서 빠져 있어요. 금액을 적으면 함께 계산돼요.</p>');
    out.push('</div>');
    return out.join('');
  }

  /* 말일 고정비 묶음 거래를 고정비 목록과 맞춰 줍니다. (v36)
     · 고정비를 고치거나 새로 넣고, 목록에서 지우면 이미 그 달 말일에 넣어 둔
       '고정비 (N건)' 거래 1건의 금액·건수·fixedIds 를 다시 계산해 바로 반영합니다.
     · 묶음 거래가 없으면 아무것도 하지 않습니다(아직 넣지 않은 달).
     · 이 달에 따로 1건으로 들어가 있는 항목은 묶음에 또 더하지 않습니다(두 번 세지 않게).
     · 담을 항목이 하나도 없으면(전부 지움·0원·기간 밖) 묶음 거래를 거래내역에서 뺍니다.
     · 돌려주는 값: 바뀐 게 있으면 {n, amount, removed}, 아니면 null */
  function syncBatchFixed(ym) {
    ym = ym || ui.ym;
    if (!S || !S.tx) return null;
    var batch = null, i, j;
    for (i = 0; i < S.tx.length; i++) {
      var t = S.tx[i];
      if (t && String(t.date || '').indexOf(ym) === 0 && t.fixedId === '__batch__') { batch = t; break; }
    }
    if (!batch) {
      for (i = 0; i < S.tx.length; i++) {
        var t2 = S.tx[i];
        if (t2 && String(t2.date || '').indexOf(ym) === 0 && t2.fixedIds && t2.fixedIds.length) { batch = t2; break; }
      }
    }
    if (!batch) return null;
    /* 이 달에 따로 1건으로 들어가 있는 고정비(fixedId 가 붙은 다른 거래)는
       묶음에 또 담지 않습니다 — 같은 돈을 두 번 세지 않게. */
    var sep = {};
    for (i = 0; i < S.tx.length; i++) {
      var t3 = S.tx[i];
      if (!t3 || t3 === batch || String(t3.date || '').indexOf(ym) !== 0) continue;
      if (t3.fixedId && t3.fixedId !== '__batch__') sep[t3.fixedId] = 1;
    }
    var plan = Core.fixedPlan(S, ym);
    var valid = plan.filter(function (p) {
      if (p.ex || p.zero || p.beforeStart || p.afterEnd || !(p.amount > 0)) return false;
      if (p.f.id && sep[p.f.id]) return false;
      return !p.dupTx || p.dupTx === batch;
    });
    if (!valid.length) {
      S.tx = S.tx.filter(function (x) { return x !== batch; });
      return { n: 0, amount: 0, removed: true };
    }
    var sum = 0;
    for (j = 0; j < valid.length; j++) sum += valid[j].amount;
    var ids = valid.map(function (p) { return p.f.id; });
    var oldIds = (batch.fixedIds || []).join(','), oldSum = Core.num(batch.amount), oldItem = batch.item || '';
    batch.amount = sum;
    batch.fixedIds = ids;
    batch.item = '고정비 (' + valid.length + '건)';
    batch.memo = '고정비 일괄 (' + valid.length + '건)';
    if (oldIds === ids.join(',') && oldSum === sum && oldItem === batch.item) return null;
    return { n: valid.length, amount: sum, removed: false };
  }
  /* 동기화 결과를 토스트에 덧붙일 짧은 문구 */
  function syncNote(r) {
    if (!r) return '';
    if (r.removed) return ' · 말일 묶음은 뺐어요';
    return ' · 말일 묶음 ' + r.n + '건 ' + Core.money(r.amount) + '원으로 맞췄어요';
  }

  /* 고정비 순서 바꾸기 — 목록은 날짜(day)순으로 정렬해 보여 주므로, 화면에 보이는 순서에서
     같은 날짜 묶음 안의 바로 위/아래 항목과 S.fixed 배열 자리를 맞바꿉니다. (날짜가 다르면 움직이지 않음)
     save() 로 저장하면 클라우드에도 이 순서가 그대로 남아요.
     save() 안의 render() 는 보통 화면을 맨 위로 올리기 때문에, 누르기 직전의 스크롤 위치를 기억했다가
     다시 그린 직후 그 자리로 되돌립니다. 옮긴 줄이 화면 밖으로 밀려났을 때만 그 줄이 보이는 만큼 살짝 따라갑니다. */
  function moveFixed(id, dir) {
    var plan = sortFixedPlan(Core.fixedPlan(S, ui.ym)), pi = -1;
    for (var k = 0; k < plan.length; k++) { if (plan[k].f.id === id) { pi = k; break; } }
    if (pi < 0) return;
    var here = plan[pi], other = plan[pi + dir];
    if (!other || fixedDayKey(other.f) !== fixedDayKey(here.f)) return;   /* 날짜 경계는 넘지 않음 */
    var i = S.fixed.indexOf(here.f), j = S.fixed.indexOf(other.f);
    if (i < 0 || j < 0 || i === j) return;
    var y = window.pageYOffset || window.scrollY || 0;
    /* 버튼에 남은 포커스 때문에 화면이 따라 움직이지 않게 포커스를 먼저 뗍니다 */
    try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (e) {}
    var tmp = S.fixed[i]; S.fixed[i] = S.fixed[j]; S.fixed[j] = tmp;
    holdScroll(y);
    save();
    window.scrollTo(0, y);
    /* 옮긴 줄이 화면 위/아래로 살짝 벗어났으면 맨 위(0)로 튀지 않고 그 줄이 보이는 만큼만 따라갑니다 */
    var btn = document.querySelector('[data-act="fixededit"][data-v="' + id + '"]');
    var row = btn && btn.closest ? btn.closest('.li') : null;
    if (row) {
      var r = row.getBoundingClientRect(), top = 62, limit = window.innerHeight - 76;
      if (r.bottom > limit) window.scrollTo(0, Math.max(0, y + (r.bottom - limit) + 8));
      else if (r.top < top) window.scrollTo(0, Math.max(0, y + r.top - top));
    }
    holdScroll(window.pageYOffset || window.scrollY || 0);
    scrollNextFrame(window.pageYOffset || window.scrollY || 0);
  }

  /* 고정비를 거래내역에 넣을 때 메모 — 회차가 있으면 "1/60회차"를 붙입니다 */
  function fixedMemo(p) {
    var base = (p && p.f && p.f.memo) || '고정비';
    return (p && p.round) ? base + ' · ' + p.round.k + '/' + p.round.n + '회차' : base;
  }

  /* ============================================================
     6-b. 카드실적 탭 (실적)
     ------------------------------------------------------------
     · 이번 달 거래(지출·할부)를 결제수단별로 자동 합산합니다.
     · 목표 실적·별칭은 S.settings.cardGoals, 직접 선결 금액은 S.settings.cardPrepay[ym][method],
       거래별 '선결 ✓'는 tx.prepaid 에 저장합니다.
     · 카드 그림은 개인 DB(ledgers/<uid>/cardImgs → S.cardImgs)에서 오고,
       그림이 없으면 cardart.js 의 그림으로 그립니다.
     ============================================================ */
  var PERF_CARDS = [
    { key: 'shinhan', label: '신한카드', match: /신한/ },
    { key: 'kb', label: '국민카드', match: /국민|KB/i },
    { key: 'samsung', label: '삼성카드', match: /삼성/ },
    { key: 'yangka', label: '양카', match: /양카|양산/ },
    { key: 'bc', label: '비씨카드', match: /비씨|BC/i }
  ];
  var PERF_NOCARD = /현금|상품권|포인트|계좌|이체/;   /* 실적 카드로 보지 않는 결제수단 */

  function perfMethods() {
    var out = (S.settings.methods || []).slice();
    (S.tx || []).forEach(function (t) { if (t.method && out.indexOf(t.method) < 0) out.push(t.method); });
    return out;
  }
  /* 카드 한 장씩 — 가계부의 결제수단 이름(신한카드·국민카드·양카…)과 이어 붙입니다 */
  function perfDefs() {
    var methods = perfMethods(), used = {}, defs = [], goals = S.settings.cardGoals || {};
    PERF_CARDS.forEach(function (d) {
      var m = null;
      for (var i = 0; i < methods.length; i++) if (!used[methods[i]] && d.match.test(methods[i])) { m = methods[i]; break; }
      if (m) used[m] = 1;
      var g = goals[d.key] || {};
      defs.push({ key: d.key, label: (g.alias && String(g.alias).trim()) || d.label, method: m, base: d.label });
    });
    methods.forEach(function (m) {
      if (used[m] || PERF_NOCARD.test(m)) return;
      var g = goals['m:' + m] || {};
      defs.push({ key: 'm:' + m, label: (g.alias && String(g.alias).trim()) || m, method: m, base: m });
    });
    return defs;
  }
  function perfShort(name) { return String(name || '').replace(/\s*카드$/, ''); }
  function perfGoalLabel(n) {
    n = Math.round(Core.num(n));
    if (n >= 10000 && n % 10000 === 0) return (n / 10000) + '만';
    return Core.money(n) + '원';
  }

  function perfData() {
    var ym = ui.ym, goals = S.settings.cardGoals || {}, prepays = S.settings.cardPrepay || {};
    var txAll = (S.tx || []).filter(function (t) {
      return Core.ymOf(t.date) === ym && (t.kind === '지출' || t.kind === '할부');
    });
    var rows = [], total = 0, freeTotal = 0, mission = 0, goalRows = 0, firstGoal = null;
    perfDefs().forEach(function (d) {
      var g = goals[d.key] || {}, goal = Core.num(g.goal);
      var my = d.method ? txAll.filter(function (t) { return (t.method || '') === d.method; }) : [];
      var spend = 0, checked = 0;
      my.forEach(function (t) { spend += Core.num(t.amount); if (t.prepaid) checked += Math.abs(Core.num(t.amount)); });
      my = my.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
      var manual = Core.num((prepays[ym] || {})[d.method || d.label]);
      var prepay = checked + manual;
      var remain = goal > 0 ? Math.max(0, goal - spend) : 0;
      var row = { key: d.key, label: d.label, base: d.base, method: d.method, goal: goal, spend: spend,
        remain: remain, checked: checked, manual: manual, prepay: prepay,
        billed: Math.max(0, spend - prepay), cnt: my.length, tx: my };
      total += spend;
      if (goal <= 0) freeTotal += spend;
      else { goalRows++; if (remain > 0) mission++; if (!firstGoal) firstGoal = row; }
      rows.push(row);
    });
    return { ym: ym, rows: rows, total: total, freeTotal: freeTotal, mission: mission, goalRows: goalRows, firstGoal: firstGoal };
  }

  /* 💳 요약 '결제 예정' — 카드마다(현금·상품권·포인트·계좌·이체 제외) 이번 달 사용액에서
     선결제(실적 탭에서 체크한 거래 + 직접 입력한 금액)를 뺀 '앞으로 결제해야 할 금액'을 모았습니다.
     · 한 카드에서 선결제가 사용액보다 커도 그 카드만 0원으로 막고 다른 카드로 넘기지 않습니다. */
  function prepayTotals() {
    var rows = [], spend = 0, prepay = 0, billed = 0;
    perfData().rows.forEach(function (r) {
      if (!(r.spend > 0 || r.prepay > 0)) return;
      rows.push(r);
      spend += r.spend; prepay += r.prepay; billed += r.billed;
    });
    return { rows: rows, spend: spend, prepay: prepay, billed: billed };
  }

  function perfImgSrc(key) { return (S.cardImgs && S.cardImgs[key]) || ''; }
  function perfArtHtml(key) {
    var src = perfImgSrc(key);
    if (src) return '<img src="' + esc(src) + '" alt="">';
    return window.CardArt ? window.CardArt.scene(key) : '';
  }
  function perfFace(key, ear) {
    var src = perfImgSrc(key);
    if (src) return '<img src="' + esc(src) + '" alt="">';
    return window.CardArt ? window.CardArt.avatar('#FDE7EC', '#FFFCF6', ear || 'round') : '';
  }

  /* 체크카드 혜택 메모 — 저장된 값이 없으면 기본 2종. 기본값은 복시해서 돌려줍니다 */
  function cardNotesList() {
    var raw = (S.settings && S.settings.cardNotes) || [];
    var src = raw.length ? raw : defaultCardNotes();
    return src.map(function (c) {
      return { name: c.name || '', reach: c.reach || '', benefits: noteBenefits(c.benefits) };
    });
  }

  function perfMemoHtml() {
    var notes = cardNotesList();
    var rows = notes.map(function (c) {
      var bens = c.benefits.length
        ? '<ul class="pf-memobens">' + c.benefits.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>'
        : '<div class="pf-memoempty">혜택을 적어 두면 여기에 보여요</div>';
      return '<div class="pf-memocard"><div class="pf-memorow">' +
        '<span class="pf-memoname">' + esc(c.name || '이름 없는 카드') + '</span>' +
        (c.reach ? '<span class="pf-memoreach">' + esc(c.reach) + '</span>' : '') +
        '</div>' + bens + '</div>';
    }).join('');
    return '<div class="box pf-memo">' +
      '<div class="pf-memohd"><h3>💳 체크카드 혜택 메모</h3>' +
      '<button class="pf-memoedit" data-act="cardnotes" aria-label="체크카드 혜택 메모 수정">✎ 수정</button></div>' +
      (rows ? '<div class="pf-memolist">' + rows + '</div>' : '<div class="pf-memoempty">메모한 카드가 아직 없어요</div>') +
      '</div>';
  }

  /* ============================================================
     💳 v63 '결제 카드 추천' — 실적 탭 맨 위 섹션
     · 카드사 공개 상품명과 공개 약관 혜택만 둡니다 (실명·카드번호·실제 금액 없음).
     · 카테고리 칩을 누르면 1~4등 추천과 혜택·주의가 바로 바뀝니다.
     · '내 카드' 줄은 기존 실적 데이터(perfData: 가계부 카드별 이번 달 사용액·목표)만 읽어서
       동적으로 계산합니다. DB에는 아무것도 쓰지 않고, 고른 칩은 화면 상태(ui.cpkCat)에만 둡니다.
     ============================================================ */
  var CPK_CARDS = {
    lotte:   { name: '롯데 국민행복 체크',   fee: '연회비 0원' },
    shinhan: { name: '코웨이 신한카드',      fee: '연회비 국내 2.7만 · Master 3만' },
    kakao:   { name: '카뱅 프렌즈 체크',     fee: '연회비 0원' },
    samsung: { name: '남편 삼성 카카오페이', fee: '연회비 1만 원' }
  };
  /* 카테고리별 1~4등 — 배열 순서가 곧 추천 순위입니다 */
  var CPK_CATS = [
    { id: 'hospital', label: '병원·약국', ranks: [
      { card: 'lotte', main: '5% 캐시백 · 월 5만 원까지', sub: '최대 2,500원 돌려받음',
        lines: ['병원·약국 업종 (산후조리원 포함)', '전월 실적 30만 원↑이면 통합한도가 열려요 — 전월 실적의 5%, 최소 15,000원'],
        warn: '할인받은 결제 건은 전부 다음 달 실적에서 빠져요' },
      { card: 'samsung', main: '무한대 1% · 카카오페이 결제 2%', sub: '실적·한도 조건 없음',
        warn: '무이자할부·4대보험·세금·공과금 등은 적립 제외' },
      { card: 'shinhan', main: '실적 30만 채우기용', tag: '실적용', sub: '병원·약국 결제도 실적에 들어가요',
        warn: '관리비·공과금·4대보험·무이자할부·후불교통·렌탈료 할인건은 실적 제외' },
      { card: 'kakao', main: '평일 0.2% · 주말·공휴일 0.4%', sub: '실적·한도 없이 기본 캐시백' }
    ] },
    { id: 'edu', label: '학원·학습지', ranks: [
      { card: 'lotte', main: '10% 캐시백 · 월 1회', sub: '월 매출 10만 원 내 · 최대 10,000원',
        lines: ['학원·학습지(교육기자재) 업종', '(주)한솔교육_자동승인 포함'],
        warn: '통합한도 안에서 지급 · 할인받은 결제 건은 다음 달 실적에서 빠져요' },
      { card: 'samsung', main: '무한대 1% · 카카오페이 결제 2%', sub: '실적·한도 조건 없음',
        warn: '교육비·학교 납입금 등은 적립 제외인지 확인해 주세요' },
      { card: 'kakao', main: '학원 20만↑ 현장 결제 10,000원', tag: '~2027-01-31', sub: '시즌 프로모션 (전월 30만↑)',
        warn: '학습지·자동승인은 제외 · 2027-01-31까지' },
      { card: 'shinhan', main: '일반 결제 혜택 없음', tag: '실적용', sub: '실적 30만 채우기용' }
    ] },
    { id: 'shop', label: '쇼핑·배달', ranks: [
      { card: 'kakao', main: '쿠팡 3,000원 · 배민 1,000원 · 다이소 1,000원', sub: '에이블리 2,000원 · 전월 30만↑', tag: '~2027-01-31',
        lines: ['쿠팡 5만 원↑ 3,000원 · 배민 2만 원↑ 1,000원', '다이소 2만 원↑ 1,000원 · 에이블리 5만 원↑ 2,000원', '혜택받은 결제도 실적에 포함!'],
        warn: '시즌 프로모션이라 2027-01-31까지 (연장 여부 확인 필요)' },
      { card: 'lotte', main: '5% 캐시백 · 월 2회, 건당 최대 5,000원',
        sub: '롯데마트/몰 · 롯데홈쇼핑 · G마켓 · 인터파크 · 옥션 · 베페몰 · 보리보리 · 아이맘 · 파스퇴르몰',
        warn: '통합한도 안에서 지급 · 할인받은 결제 건은 다음 달 실적에서 빠져요' },
      { card: 'samsung', main: '카카오페이 결제 2% · 일반 1%', sub: '한도 없이 무한대 (선물하기 3%)' },
      { card: 'shinhan', main: '실적 30만 채우기용', tag: '실적용', sub: '일반 결제는 혜택 없음' }
    ] },
    { id: 'mart', label: '마트·식당', ranks: [
      { card: 'shinhan', main: '실적 30만 채우면 정수기 13,000원 할인', sub: '30만↑ 13,000원 · 70만↑ 17,000원 · 150만↑ 30,000원',
        lines: ['전월 실적 30만 원↑이면 다음 달 결제일에 렌탈료 할인', '마트·식당·일반 생활비로 30만 원을 채우는 게 1순위!'],
        warn: '관리비·공과금·4대보험·무이자할부·후불교통·렌탈료 할인건은 실적 제외' },
      { card: 'samsung', main: '무한대 1% · 카카오페이 결제 2%', sub: '실적·한도 조건 없음' },
      { card: 'lotte', main: '롯데마트 5% · 월 2회, 건당 최대 5,000원', sub: '일반 식당은 실적 30만 채우기용' },
      { card: 'kakao', main: '평일 0.2% · 주말·공휴일 0.4%', sub: '실적·한도 없이 기본 캐시백' }
    ] },
    { id: 'bill', label: '보험·관리비', ranks: [
      { card: 'lotte', main: '민간 보험료·아파트 관리비로 실적 30만 채우기', sub: '실적을 채우면 통합한도(전월 실적의 5%)가 열려요',
        lines: ['민간 보험료·아파트 관리비·일반 결제로 실적 30만 원을 채워요', '고용·산재보험·지방세는 빼고 계산해요'],
        warn: '고용보험·산재보험·지방세는 실적에서 빠져요' },
      { card: 'shinhan', main: '관리비·4대보험은 실적 제외', tag: '제외', sub: '일반 결제로 30만을 채우고 관리비·4대보험은 다른 곳으로',
        warn: '아파트 관리비·공과금·4대보험은 실적에 안 들어가요' },
      { card: 'samsung', main: '관리비·4대보험은 적립 제외', tag: '제외', sub: '일반 결제·카카오페이 결제에만 쌓여요' },
      { card: 'kakao', main: '관리비·4대보험은 실적·혜택 제외', tag: '제외', sub: '이 결제로는 혜택이 없어요' }
    ] },
    { id: 'cafe', label: '카페·편의점', ranks: [
      { card: 'samsung', main: '카카오페이 결제 무한대 2%', sub: '일반 결제는 1% · 실적·한도 조건 없음',
        lines: ['카페·편의점에서 카카오페이로 결제하면 2% 적립', '카드로 바로 긁으면 1% 적립'],
        warn: '무이자할부·상품권/선불충전·대중교통/택시 등은 적립 제외' },
      { card: 'kakao', main: '메가·컴포즈·빽다방 2천↑ 100원 · GS25 5천↑ 100원', tag: '~2027-01-31', sub: '건당 100원 · 합산 월 10회 (최대 1,000원)',
        warn: '시즌 프로모션 · 연장 여부 확인 필요' },
      { card: 'shinhan', main: '실적 30만 채우기용', tag: '실적용', sub: '일반 결제 혜택 없음' },
      { card: 'lotte', main: '일반 결제 0%', tag: '실적용', sub: '실적 30만 채우기용' }
    ] },
    { id: 'telecom', label: '통신·구독·선물', ranks: [
      { card: 'samsung', main: '선물하기 3% 무한대 · 통신 3,000P · 스트리밍 10%', sub: '카카오톡 선물하기(카카오페이 결제) 3%',
        lines: ['카카오페이 간편결제 2% · 국내·해외 일반 1% (모바일교환권 선물하기 포함)', '전월 30만↑이면 통신 3사 정기결제 5만↑ 월 1회 3,000P', '넷플릭스·웨이브·티빙·왓챠 정기결제 10% (월 2,000P)'],
        warn: '무이자할부·4대보험·세금·공과금·상품권/선불충전·대중교통/택시 적립 제외 (삼성페이 연동 제외)' },
      { card: 'kakao', main: '통신 3사 자동결제 5만↑ 3,000원', tag: '~2027-01-31', sub: 'SKT·KT·LGU+ · 전월 30만↑',
        warn: '시즌 프로모션 · 연장 여부 확인 필요' },
      { card: 'lotte', main: '혜택 없음', tag: '실적용', sub: '실적 30만 채우기용' },
      { card: 'shinhan', main: '혜택 없음', sub: '실적 30만 채우기용' }
    ] }
  ];

  function cpkCat(id) {
    for (var i = 0; i < CPK_CATS.length; i++) if (CPK_CATS[i].id === id) return CPK_CATS[i];
    return CPK_CATS[0];
  }
  function cpkMonthWord() {
    return ui.ym === Core.ymOf(Core.todayStr()) ? '이번 달' : ui.ym.slice(5, 7).replace(/^0/, '') + '월';
  }
  function cpkRowOf(d, key) {
    var row = null;
    d.rows.forEach(function (r) { if (r.key === key) row = r; });
    return row;
  }
  /* 코웨이 신한 — 전월(이번 달 사용액)이 30만·70만·150만을 넘으면 다음 달 정수기 렌탈료 할인 */
  function cpkShinhanTier(spend, showRemain) {
    spend = Core.num(spend);
    if (spend >= 1500000) return '150만 달성 ✓ 다음 달 정수기 렌탈료 30,000원 할인';
    if (spend >= 700000) return '다음 달 정수기 렌탈료 17,000원 할인 · 150만까지 ' + Core.money(1500000 - spend) + '원';
    if (spend >= 300000) return '다음 달 정수기 렌탈료 13,000원 할인 · 70만까지 ' + Core.money(700000 - spend) + '원';
    return (showRemain ? '30만까지 ' + Core.money(300000 - spend) + '원 남음 · ' : '') + '채우면 다음 달 정수기 렌탈료 13,000원 할인';
  }
  /* 카드별 '내 카드' 한 줄 — 기존 실적 데이터(perfData)만 읽어 계산합니다.
     가계부에 따로 기록되지 않는 카드(롯데 체크·카뱅 체크)는 숫자를 지어내지 않고 안내만 보여 줍니다. */
  function cpkMine(card, d) {
    var mw = cpkMonthWord();
    if (card === 'shinhan') {
      var r = cpkRowOf(d, 'shinhan');
      if (!r || !r.method) return { guide: true, t: '가계부에 신한카드 결제수단이 없어 실적을 못 읽었어요' };
      if (r.goal > 0) {
        var done = r.spend >= r.goal;
        return {
          t: mw + ' 신한카드 ' + Core.money(r.spend) + '원 · ' + (done ? '목표 ' + perfGoalLabel(r.goal) + ' 달성 ✓' : perfGoalLabel(r.goal) + '까지 ' + Core.money(r.remain) + '원 남음'),
          pct: Math.min(100, r.spend / r.goal * 100), s: cpkShinhanTier(r.spend), done: done
        };
      }
      return { t: mw + ' 신한카드 ' + Core.money(r.spend) + '원', pct: null, s: cpkShinhanTier(r.spend, true) };
    }
    if (card === 'samsung') {
      var s = cpkRowOf(d, 'samsung');
      if (!s || !s.method) return { guide: true, t: '가계부에 삼성카드 결제수단이 없어 사용액을 못 읽었어요' };
      return { t: mw + ' 삼성카드 ' + Core.money(s.spend) + '원', pct: null, s: s.spend > 0 ? '실적·한도 조건 없음' : '아직 사용 내역이 없어요' };
    }
    if (card === 'lotte') {
      return { guide: true, t: '남은 통합한도는 롯데카드 앱에서 확인해요',
        s: '가계부에 따로 기록되지 않는 카드라 자동 계산은 안 돼요' };
    }
    if (card === 'kakao') {
      return { guide: true, t: '남은 혜택은 카카오뱅크 앱에서 확인해요',
        s: '가계부에 따로 기록되지 않는 카드라 자동 계산은 안 돼요' };
    }
    return null;
  }
  function cpkTagHtml(tag) {
    if (!tag) return '';
    var k = tag.indexOf('~') === 0 ? ' until' : (tag === '제외' ? ' no' : (tag === '실적용' ? ' fit' : ''));
    return '<span class="cpk-tag' + k + '">' + esc(tag) + '</span>';
  }
  function cpkMineHtml(card, d) {
    var m = cpkMine(card, d);
    if (!m) return '';
    var bar = (m.pct != null) ? '<div class="cpk-bar"><i style="width:' + Math.max(2, m.pct).toFixed(1) + '%"></i></div>' : '';
    return '<div class="cpk-mine' + (m.guide ? ' guide' : '') + '">' +
      '<div class="cpk-mine-t"><span class="cpk-mine-ic">' + (m.guide ? '안내' : '내 카드') + '</span><span class="cpk-mine-tx num">' + esc(m.t) + '</span></div>' +
      bar + (m.s ? '<div class="cpk-mine-s num">' + esc(m.s) + '</div>' : '') + '</div>';
  }
  function cpkHeroHtml(e, d) {
    var c = CPK_CARDS[e.card] || { name: e.card, fee: '' };
    return '<div class="cpk-hero">' +
      '<div class="cpk-htop"><span class="cpk-rank">1등 추천</span>' + cpkTagHtml(e.tag) + '</div>' +
      '<div class="cpk-hname">' + esc(c.name) + '</div>' +
      '<div class="cpk-hfee">' + esc(c.fee) + '</div>' +
      '<div class="cpk-hmain">' + esc(e.main) + '</div>' +
      (e.sub ? '<div class="cpk-hsub">' + esc(e.sub) + '</div>' : '') +
      (e.lines && e.lines.length ? '<ul class="cpk-lines">' + e.lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>' : '') +
      cpkMineHtml(e.card, d) +
      (e.warn ? '<div class="cpk-warn"><b>주의</b><span>' + esc(e.warn) + '</span></div>' : '') +
      '</div>';
  }
  function cpkRowHtml(e, n, d) {
    var c = CPK_CARDS[e.card] || { name: e.card };
    var mine = (e.card === 'shinhan' || e.card === 'samsung') ? cpkMine(e.card, d) : null;
    return '<li class="cpk-row">' +
      '<span class="cpk-no num">' + n + '</span>' +
      '<div class="cpk-rbody">' +
        '<div class="cpk-rtop"><span class="cpk-rname">' + esc(c.name) + '</span>' + cpkTagHtml(e.tag) + '</div>' +
        '<div class="cpk-rmain">' + esc(e.main) + '</div>' +
        (e.sub ? '<div class="cpk-rsub">' + esc(e.sub) + '</div>' : '') +
        (mine && !mine.guide ? '<div class="cpk-rmine num">' + esc(mine.t) + '</div>' : '') +
        (e.warn ? '<div class="cpk-rwarn"><b>주의</b>' + esc(e.warn) + '</div>' : '') +
      '</div></li>';
  }
  function cardPickerHtml(d) {
    var cat = cpkCat(ui.cpkCat || CPK_CATS[0].id);
    var chips = CPK_CATS.map(function (c) {
      var on = c.id === cat.id;
      return '<button type="button" class="cpk-chip' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" data-act="cpkcat" data-v="' + esc(c.id) + '">' + esc(c.label) + '</button>';
    }).join('');
    var hero = cpkHeroHtml(cat.ranks[0], d);
    var rows = cat.ranks.slice(1).map(function (e, i) { return cpkRowHtml(e, i + 2, d); }).join('');
    return '<section class="box cpk" id="cardPicker" aria-label="결제 카드 추천">' +
      '<div class="cpk-head"><h3 class="cpk-title">💳 결제 카드 추천</h3>' +
      '<div class="cpk-lead">쓸 곳을 고르면 유리한 카드 순서로 알려 드려요</div></div>' +
      '<div class="cpk-chips" role="tablist" aria-label="쓸 곳">' + chips + '</div>' +
      hero +
      '<div class="cpk-more">내 다른 카드 비교</div>' +
      '<ol class="cpk-list">' + rows + '</ol>' +
      '<div class="cpk-foot">카드사 공개 약관 기준 (2027-01-02 확인) · 실제 혜택은 가맹점 업종·결제 방식에 따라 달라질 수 있어요</div>' +
      '</section>';
  }

  function perfHeader() {
    return '<div class="box pf-hdr">' +
      '<div class="pf-av">' + perfFace('hdr', 'round') + '</div>' +
      '<div class="pf-hmeta"><div class="pf-ym">' +
        '<button class="pf-mbtn" data-act="mon" data-v="-1" aria-label="이전 달">‹</button>' +
        '<span class="num">' + esc(ui.ym.slice(0, 4)) + '.' + esc(ui.ym.slice(5, 7)) + '</span>' +
        '<button class="pf-mbtn" data-act="mon" data-v="1" aria-label="다음 달">›</button>' +
      '</div><div class="pf-title">은혜의 카드실적</div></div>' +
      '<button class="pf-setbtn" data-act="perfsettings">+ 설정</button></div>';
  }

  function perfCardHtml(r) {
    var goal = r.goal > 0;
    var pct = goal ? Math.min(100, r.spend / r.goal * 100) : 100;
    var desc = goal ? (r.remain > 0 ? '남은 실적 ' + Core.money(r.remain) + '원' : '실적 채웠어요 ✓') : '전월 실적 조건 없음';
    var sub = r.method ? "가계부 '" + r.method + "' 자동연동" : '가계부에 맞는 결제수단이 없어요';
    var pre = r.prepay > 0 ? '<span class="pf-cardpre num">선결 ' + Core.money(r.prepay) + '원 · 남은 청구 ' + Core.money(r.billed) + '원</span>' : '';
    return '<button class="box pf-card" data-act="perfsel" data-v="' + esc(r.key) + '" aria-label="' + esc(r.label) + ' 자세히">' +
      '<span class="pf-art">' + perfArtHtml(r.key) + '</span>' +
      '<span class="pf-ctop"><span class="pf-cname"><i class="pf-dot"></i>' + esc(r.label) + '</span>' +
      '<span class="pf-badge' + (goal ? '' : ' free') + '">' + (goal ? esc(perfGoalLabel(r.goal)) : '조건없음') + '</span></span>' +
      '<span class="pf-camt num">' + Core.money(r.spend) + '원 <small>/ ' + (goal ? esc(perfGoalLabel(r.goal)) : '자유') + '</small></span>' +
      '<span class="pf-bar"><i class="' + (goal ? '' : 'free') + '" style="width:' + pct.toFixed(1) + '%"></i></span>' +
      '<span class="pf-cdesc' + (goal ? '' : ' muted') + '">' + desc + '</span>' +
      '<span class="pf-csub">' + esc(sub) + '</span>' + pre +
      '</button>';
  }

  function viewPerf() {
    var d = perfData();
    if (ui.perfSel && ui.perfSel !== 'all') {
      var sel = null;
      d.rows.forEach(function (r) { if (r.key === ui.perfSel) sel = r; });
      if (sel) return viewPerfDetail(sel);
      ui.perfSel = 'all';
    }
    var out = ['<div class="perf">'];
    /* v63: 실적 탭 맨 위 — 결제 카드 추천 */
    out.push(cardPickerHtml(d));
    out.push(perfHeader());

    /* 이번 달 요약 */
    var first = d.firstGoal;
    var subTxt = first
      ? perfShort(first.label) + ' ' + Core.money(first.spend) + '원 · 실적없는 카드 ' + Core.money(d.freeTotal) + '원'
      : '이번 달 카드 사용 내역이 아직 없어요';
    out.push('<div class="box pf-sum"><div class="pf-sumpic">' + perfFace('sum', 'round') + '</div>' +
      '<div class="pf-suminfo"><div class="pf-sumrow">' +
      '<div class="pf-col"><div class="pf-lbl">이번 달 사용</div><div class="pf-val num">' + Core.money(d.total) + '원</div></div>' +
      '<div class="pf-col"><div class="pf-lbl">' + esc(first ? perfShort(first.label) : '신한') + ' 남은 실적</div>' +
      '<div class="pf-pill num">' + (first ? Core.money(first.remain) + '원' : '—') + '</div></div>' +
      '<div class="pf-col"><div class="pf-lbl">미션</div><div class="pf-val num">' + d.mission + '개</div></div>' +
      '</div><div class="pf-sumsub num">' + esc(subTxt) + '</div></div></div>');

    /* 카드 고르기 */
    out.push('<div class="pf-tabs">' +
      '<button class="pf-tab' + (ui.perfSel === 'all' ? ' on' : '') + '" data-act="perfsel" data-v="all">한눈에</button>');
    d.rows.forEach(function (r) {
      if (r.key.indexOf('m:') === 0 && !(r.spend || r.goal || r.prepay)) return;
      out.push('<button class="pf-tab' + (ui.perfSel === r.key ? ' on' : '') + '" data-act="perfsel" data-v="' + esc(r.key) + '">' + esc(perfShort(r.label)) + '</button>');
    });
    out.push('</div>');

    /* 목표 안내 띠 */
    var banner;
    if (first) {
      banner = first.remain > 0
        ? esc(perfShort(first.label)) + ' 목표까지 <b>' + Core.money(first.remain) + '원</b> 남음' +
          (d.goalRows > 1 ? ' (목표 있는 카드 ' + d.goalRows + '개)' : ' (나머지 조건 없음)')
        : esc(perfShort(first.label)) + ' 목표 ' + esc(perfGoalLabel(first.goal)) + ' 실적 채웠어요';
    } else {
      banner = '목표 실적이 있는 카드가 없어요 · <b>+ 설정</b>에서 정할 수 있어요';
    }
    out.push('<div class="pf-banner"><div class="pf-bav">' + perfFace('ban', 'cat') + '</div><div>' + banner + '</div></div>');

    /* 카드 두 칸씩 */
    out.push('<div class="pf-grid">');
    var shown = 0;
    d.rows.forEach(function (r) {
      if (!(r.spend > 0 || r.goal > 0 || r.prepay > 0)) return;
      shown++;
      out.push(perfCardHtml(r));
    });
    if (!shown) out.push('<div class="pf-empty">이번 달 카드 사용 내역이 아직 없어요.<br>거래 탭에서 카드로 적으면 여기에 자동으로 모여요</div>');
    out.push('</div>');
    /* 맨 아래: 체크카드 혜택 메모 (가계부 금액과는 무관한 메모) */
    out.push(perfMemoHtml());
    out.push('</div>');
    return out.join('');
  }

  function viewPerfDetail(r) {
    var goal = r.goal > 0;
    var pct = goal ? Math.min(100, r.spend / r.goal * 100) : 100;
    var desc = goal ? (r.remain > 0 ? '남은 실적 ' + Core.money(r.remain) + '원' : '실적 채웠어요 ✓') : '전월 실적 조건 없음';
    var out = ['<div class="perf">'];
    out.push('<div class="pf-dhead"><button class="pf-back" data-act="perfsel" data-v="all">‹ 한눈에</button>' +
      '<span class="pf-dym num">' + esc(ui.ym.slice(0, 4)) + '.' + esc(ui.ym.slice(5, 7)) + '</span></div>');

    out.push('<div class="box pf-dcard">' +
      '<div class="pf-dart">' + perfArtHtml(r.key) + '</div>' +
      '<div class="pf-ctop"><div class="pf-cname"><i class="pf-dot"></i>' + esc(r.label) + '</div>' +
      '<div class="pf-badge' + (goal ? '' : ' free') + '">' + (goal ? esc(perfGoalLabel(r.goal)) : '조건없음') + '</div></div>' +
      '<div class="pf-camt num">' + Core.money(r.spend) + '원 <small>/ ' + (goal ? esc(perfGoalLabel(r.goal)) : '자유') + '</small></div>' +
      '<div class="pf-bar"><i class="' + (goal ? '' : 'free') + '" style="width:' + pct.toFixed(1) + '%"></i></div>' +
      '<div class="pf-cdesc' + (goal ? '' : ' muted') + '">' + desc + '</div>' +
      '<div class="pf-csub">' + esc(r.method ? "가계부 '" + r.method + "' 자동연동" : '가계부에 맞는 결제수단이 없어요') + '</div>' +
      (r.prepay > 0 ? '<div class="pf-dpre num">선결 <b>' + Core.money(r.prepay) + '원</b> · 남은 청구 <b>' + Core.money(r.billed) + '원</b></div>' : '') +
      '<div class="pf-imgline"><button class="pf-mini ghost" data-act="perfimg" data-v="' + esc(r.key) + '">카드 그림 바꾸기</button></div>' +
      '</div>');

    out.push('<div class="box pf-panel">' +
      '<h3>선결제 관리</h3>' +
      '<p class="pf-hint">선결해 둔 금액을 적어 두면 <b>남은 청구</b>를 따로 보여 줘요. 실적에는 이번 달 사용액 전체가 그대로 인정돼요.</p>' +
      '<div class="pf-pprow"><label for="ppAmt">직접 선결 금액</label>' +
      '<div class="pf-ppin"><input id="ppAmt" type="text" inputmode="numeric" data-comma placeholder="0" value="' + amtValue(r.manual) + '"><span>원</span>' +
      '<button class="pf-mini" data-act="ppsave" data-v="' + esc(r.key) + '">저장</button></div></div>' +
      '<div class="pf-ppsum"><span class="num">체크한 거래 ' + Core.money(r.checked) + '원 · 직접 ' + Core.money(r.manual) + '원</span>' +
      '<b class="num">선결 ' + Core.money(r.prepay) + '원 · 남은 청구 ' + Core.money(r.billed) + '원</b></div>' +
      '<h4>이번 달 거래 <span class="num">' + r.cnt + '건 · ' + Core.money(r.spend) + '원</span></h4>');

    if (!r.tx.length) {
      out.push('<div class="pf-empty">이 카드로 적은 이번 달 거래가 없어요</div>');
    } else {
      out.push('<div class="pf-txlist">');
      r.tx.forEach(function (t) {
        var on = !!t.prepaid;
        out.push('<button class="pf-tx' + (on ? ' on' : '') + '" data-act="perfprev" data-v="' + esc(t.id) + '" aria-pressed="' + on + '">' +
          '<span class="pf-chk" aria-hidden="true">' + (on ? '✓' : '') + '</span>' +
          '<span class="pf-td num">' + esc(String(t.date).slice(5).replace('-', '/')) + '</span>' +
          '<span class="pf-ti">' + esc(t.item || t.cat || '(항목 없음)') + '</span>' +
          '<span class="pf-ta num">' + Core.money(t.amount) + '</span></button>');
      });
      out.push('</div>');
    }
    out.push('<p class="pf-hint" style="margin-top:10px">거래를 누르면 <b>선결 ✓</b>가 켜지고 꺼져요. 켜 둔 금액은 위 선결 합계에 더해져요.</p>');
    out.push('</div></div>');
    return out.join('');
  }

  /* 카드 그림 바꾸기 — 고른 사진을 180×180 으로 잘라 개인 DB(cardImgs)에만 올립니다 */
  function perfReadImage(file, cb) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        try {
          var side = 180, c = document.createElement('canvas');
          c.width = side; c.height = side;
          var g = c.getContext('2d');
          var r = Math.min(img.width, img.height);
          g.drawImage(img, (img.width - r) / 2, (img.height - r) / 2, r, r, 0, 0, side, side);
          cb(c.toDataURL('image/jpeg', 0.78));
        } catch (e) { cb(''); }
      };
      img.onerror = function () { cb(''); };
      img.src = fr.result;
    };
    fr.onerror = function () { cb(''); };
    fr.readAsDataURL(file);
  }

  function openPerfSettings() {
    var defs = perfDefs();
    var html = '<p class="hint" style="margin-top:0">카드마다 목표 실적과 별칭을 정해요. 0원이면 ‘조건없음’으로 보여 줘요. 목표는 실적 탭의 진행률과 남은 금액에 바로 쓰여요.</p>';
    html += defs.map(function (d) {
      var g = (S.settings.cardGoals || {})[d.key] || {};
      return '<div class="pf-setrow"><div class="pf-setname">' + esc(d.base) + '</div>' +
        '<div class="pf-set2"><div class="field"><label>별칭</label><input type="text" class="cgAlias" data-k="' + esc(d.key) + '" value="' + esc(d.label) + '"></div>' +
        '<div class="field"><label>목표 실적 (원)</label><input type="text" inputmode="numeric" data-comma class="cgGoal" data-k="' + esc(d.key) + '" value="' + amtValue(g.goal) + '" placeholder="0"></div></div></div>';
    }).join('');
    html += '<div class="btnrow"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="perfsave">저장</button></div>';
    sheet('카드실적 설정', html);
  }

  /* 체크카드 혜택 메모 수정 시트 — '저장'했을 때만 S.settings.cardNotes 에 남고, 비우면 기본 2종으로 돌아갑니다 */
  function openCardNotesSheet() {
    var w = sheet('체크카드 혜택 메모',
      '<p class="hint" style="margin-top:0">카드 이름·전월 실적 배지·혜택을 적어 두면 실적 탭 맨 아래에 보여요. 혜택은 한 줄에 하나씩 적어 주세요.</p>' +
      '<div class="cn-rows"></div>' +
      '<div class="btnrow"><button class="btn ghost sm" data-act="cnadd">＋ 카드 추가</button></div>' +
      '<div class="btnrow" style="margin-top:14px"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="cnsave">저장</button></div>');
    w.cardNotes = cardNotesList();
    drawCardNotes(w);
    return w;
  }

  function drawCardNotes(w) {
    var notes = w.cardNotes || [];
    var html = notes.length ? notes.map(function (c, i) {
      return '<div class="cn-row" data-i="' + i + '">' +
        '<div class="cn-hd"><span class="cn-no">카드 ' + (i + 1) + '</span>' +
        '<button class="cn-del" data-act="cndel" data-v="' + i + '">✕ 지우기</button></div>' +
        '<div class="field"><label>카드 이름</label><input type="text" class="cnName" value="' + esc(c.name) + '" placeholder="예: 롯데 국민행복카드 (체크)"></div>' +
        '<div class="field"><label>전월 실적 배지</label><input type="text" class="cnReach" value="' + esc(c.reach) + '" placeholder="예: 전월 30만 · 비우면 배지 없음"></div>' +
        '<div class="field"><label>혜택 (한 줄에 하나)</label><textarea class="cnBen" rows="4" placeholder="예: 학원 10만 원 이상 결제하면 1만 원 체크할인">' + esc(c.benefits.join('\n')) + '</textarea></div>' +
        '</div>';
    }).join('') : '<div class="cn-empty">카드가 없어요. 아래 <b>＋ 카드 추가</b>로 넣어 주세요.<br>저장하지 않고 닫으면 그대로예요.</div>';
    var box = $('.cn-rows', w.body);
    if (box) box.innerHTML = html;
  }

  function readCardNotes(w) {
    var list = [];
    $$('.cn-row', w.body).forEach(function (row) {
      var name = String(($('.cnName', row) || {}).value || '').trim();
      var reach = String(($('.cnReach', row) || {}).value || '').trim();
      var bens = String(($('.cnBen', row) || {}).value || '').split('\n')
        .map(function (s) { return s.replace(/^\s*[·•\-*]\s*/, '').trim(); }).filter(Boolean);
      if (!name && !bens.length) return;
      list.push({ name: name, reach: reach, benefits: bens });
    });
    return list;
  }

  /* ---------- 설정 ---------- */
  function viewSettings() {
    var out = [];
    var cloudTxt = !cloudConfigured() ? '이 기기에만 저장 중 (클라우드 미설정)' :
      ui.cloudState === 'live' ? '클라우드 동기화 중' :
        ui.cloudState === 'signed-out' ? '로그인 필요' : '연결 중…';
    out.push('<div class="card"><h2>' + ic('cloud', 15) + ' 저장·동기화</h2>' +
      '<div class="li"><span class="lb"><span class="nm">' + esc(cloudTxt) + '</span>' +
      '<span class="sb">' + (cloudConfigured() ? '실시간 DB · ' + esc(CLOUD.DB_ROOT) : '다음 단계에서 Firebase를 연결하면 폰·PC가 함께 최신이 돼요') + '</span></span>' +
      '<span class="rt"><span class="badge ' + (ui.cloudState === 'live' ? 'ok' : 'n') + '">' + (ui.cloudState === 'live' ? 'LIVE' : 'LOCAL') + '</span></span></div>' +
      '<div class="btnline"><button class="btn ghost sm" data-act="cloud">상태 자세히</button></div></div>');

    out.push('<div class="card"><h2>' + ic('tag', 15) + ' 분류·결제수단</h2>' +
      '<div class="li"><span class="lb"><span class="nm">지출 분류 ' + S.settings.expCats.length + '개</span><span class="sb">' + esc(S.settings.expCats.slice(0, 6).map(function (c) { return c.name; }).join(', ')) + (S.settings.expCats.length > 6 ? ' …' : '') + '</span></span></div>' +
      '<div class="li"><span class="lb"><span class="nm">수입 분류 ' + S.settings.incCats.length + '개</span><span class="sb">' + esc(S.settings.incCats.join(', ')) + '</span></span></div>' +
      '<div class="li"><span class="lb"><span class="nm">결제수단 ' + S.settings.methods.length + '개</span><span class="sb">' + esc(S.settings.methods.join(', ')) + '</span></span></div>' +
      '<div class="btnline" style="margin-top:8px"><button class="btn ghost sm" data-act="catsheet">분류·결제수단 관리</button>' +
      '<button class="btn ghost sm" data-act="budgetsheet">분류별 예산 설정</button></div></div>');

    /* 12-13 은혜님 "저축률은 다빼주" — '목표 저축률' 줄은 없앴습니다(저장된 settings.targetRate 값은 그대로 두되 화면에는 쓰지 않음) */
    out.push('<div class="card"><h2>' + ic('target', 15) + ' 목표</h2>' +
      '<div class="li"><span class="lb"><span class="nm">월 전체 예산</span><span class="sb">요약 맨 위 ‘오늘 남은 돈’ 카드에 쓰여요</span></span>' +
      '<span class="rt num">' + (S.settings.monthBudget ? Core.money(S.settings.monthBudget) : '—') + '</span>' +
      '<span class="mv"><button data-act="monthbudget" aria-label="수정">✎</button></span></div></div>');

    out.push('<div class="card"><h2>' + ic('lock', 15) + ' 앱 잠금</h2>' +
      '<div class="switchrow"><span class="lb"><span class="nm">4자리 PIN 잠금</span><span class="sb">' +
      (S.auth && S.auth.pinHash ? '켜짐 · 앱을 열 때 PIN을 물어요 (SHA-256 해시로만 저장)' : '꺼짐 · PIN을 정하면 앱을 열 때 물어봐요') +
      '</span></span><button class="switch ' + (S.auth && S.auth.pinHash ? 'on' : '') + '" data-act="pintoggle" aria-label="PIN 잠금"><i></i></button></div>' +
      (S.auth && S.auth.pinHash ? '<div class="btnline"><button class="btn ghost sm" data-act="pinchange">PIN 바꾸기</button></div>' : '') +
      '<p class="hint">PIN은 해시로만 저장하고, 평문은 어디에도 남기지 않아요.</p></div>');

    out.push('<div class="card"><h2>' + ic('download', 15) + ' 백업 · 내보내기</h2>' +
      '<div class="btnline"><button class="btn sm" data-act="xlsx">엑셀(.xlsx)로 내보내기</button>' +
      '<button class="btn ghost sm" data-act="jsonout">JSON 백업</button>' +
      '<button class="btn ghost sm" data-act="jsonin">JSON 가져오기</button></div>' +
      '<p class="hint">엑셀 파일은 거래내역·월간요약·설정·연간추이·자산추이·고정비 6장으로 만들어져요. 엑셀에서도 그대로 열려요.</p></div>');

    out.push('<div class="card"><h2>' + ic('sparkle', 15) + ' 데이터</h2>' +
      '<div class="li"><span class="lb"><span class="nm">거래 ' + S.tx.length + '건</span><span class="sb">' + (S.tx.length ? String(S.tx[0].date) + ' ~ ' + String(S.tx[S.tx.length - 1].date) : '기록 없음') + '</span></span></div>' +
      '<div class="btnline" style="margin-top:8px">' +
      '<button class="btn ghost sm" data-act="seedreload">엑셀 자료 다시 불러오기</button>' +
      '<button class="btn danger sm" data-act="resetall">전체 비우기</button></div>' +
      '<p class="hint">전체 비우기는 되돌릴 수 없어요. 먼저 JSON 백업을 받아 두세요.</p></div>');

    out.push('<p class="tiny muted" style="text-align:center;margin:14px 0 4px">우리집 가계부 v' + APP.version + ' · 엑셀 「1인 가계부 양식」 7시트 구조를 그대로 담았어요<br>값은 이 기기에서 계산되고, 서버로 보내지 않아요</p>');
    return out.join('');
  }

  /* ============================================================
     5-d. 🛡️ 보험 탭 (v54)
     ------------------------------------------------------------
     · 실제 보험 내역·금액·증권번호·고객센터 번호는 공개 저장소 코드에 넣지 않습니다.
       (기기 localStorage · 가계부 개인 DB의 insurance 잎 경로에만 저장)
     · 상단 3탭: 보험 홈 · 긴급·점검 · 그래프
     · 데이터 모양: S.insurance = { updatedAt, members, births, auto,
                     policies:[], checks:{}, claims:[], radar:{} }
     ============================================================ */
  /* 가족은 중립 키 p1~p4 로만 다룹니다. 화면에 보이는 이름은 로그인 뒤 개인 DB의
     insurance/members 에서 읽어 오고, 없을 때만 중립 기본값(가족1~4)을 씁니다.
     (공개 저장소 코드에는 실제 이름을 넣지 않습니다) */
  var INS = {
    MEMBERS: [
      { id: 'p1', name: '가족1', short: '아빠', tone: 'blue', color: '#5C7C9A' },
      { id: 'p2', name: '가족2', short: '엄마', tone: 'rose', color: '#C9705F' },
      { id: 'p3', name: '가족3', short: '첫째', tone: 'mint', color: '#4E7A5C' },
      { id: 'p4', name: '가족4', short: '둘째', tone: 'gold', color: '#C79A3E' }
    ],
    CATS: ['실손', '건강', '어린이', '자동차/운전자', '집/화재', '치아/간병', '연금/저축'],
    CAT_ALIAS: { '운전자': '자동차/운전자', '저축': '연금/저축' },
    CAT_ICON: { '실손': 'umbrella', '건강': 'heart', '어린이': 'child', '자동차/운전자': 'car', '집/화재': 'home', '치아/간병': 'tooth', '연금/저축': 'coin' },
    PAYMODES: [
      { k: 'monthly', label: '매월' },
      { k: 'annual', label: '연 1회' },
      { k: 'once', label: '일시납' },
      { k: 'free', label: '무료' }
    ],
    REVIEW_TAGS: ['유지', '검토', '중복주의', '해지 예정'],
    CLAIM_STATUS: ['확인필요', '청구완료', '지급', '거절'],
    CLAIM_LEGACY: { '준비 중': '확인필요', '청구 중': '청구완료', '입금 완료': '지급' },
    RENEW_TYPES: ['비갱신형', '갱신형'],
    DOCS: ['진료비 영수증', '진료비 세부내역서', '진료확인서/진단서'],
    AXES: [
      { k: 'loss', name: '실손', cats: ['실손'], kw: ['실손'] },
      { k: 'cancer', name: '암·표적', cats: [], kw: ['암', '표적', '항암'] },
      { k: 'brain', name: '뇌·심장', cats: [], kw: ['뇌출혈', '뇌혈관', '뇌경색', '뇌동맥', '심장', '심근경색'] },
      { k: 'surgery', name: '수술', cats: [], kw: ['수술'] },
      { k: 'life', name: '생활·골절', cats: ['어린이'], kw: ['골절', '상해', '후유장해', '생활'] },
      { k: 'drive', name: '운전·사망', cats: ['자동차/운전자', '운전자'], kw: ['운전자', '교통사고', '자동차', '사망'] }
    ],
    /* 상황별 필터 칩 — 사람 이름은 동적으로 붙입니다(p1 · p2 · 아이들 · 차·여행) */
    SIT_FILTERS: [
      { id: 'all', name: '전체' },
      { id: 'p1', name: '' },
      { id: 'p2', name: '' },
      { id: 'kids', name: '' },
      { id: 'trip', name: '차·여행' }
    ],
    SITUATIONS: [
      { id: 'kid-clinic', title: '아이 병원·외래', tags: ['kids'], icon: 'hospital', owners: ['p3', 'p4'], cats: ['어린이', '실손'], kw: ['어린이', '외래', '통원', '실손'] },
      { id: 'pharmacy', title: '약국 조제비', tags: ['kids', 'p1', 'p2'], icon: 'pill', owners: [], cats: ['실손', '어린이'], kw: ['약국', '조제', '처방'] },
      { id: 'mom-admit', title: '{p2} 입원·수술', tags: ['p2'], icon: 'bed', owners: ['p2'], cats: ['실손'], kw: ['입원', '수술', '실손'] },
      { id: 'dad-admit', title: '{p1} 입원·실손', tags: ['p1'], icon: 'shieldplus', owners: ['p1'], cats: ['실손'], kw: ['입원', '수술', '실손'] },
      { id: 'diagnosis', title: '독감·용종 등 진단', tags: ['p1', 'p2', 'kids'], icon: 'thermo', owners: [], cats: ['건강'], kw: ['독감', '용종', '진단'] },
      { id: 'major', title: '암·뇌·심장 진단', tags: ['p1', 'p2'], icon: 'heartpulse', owners: [], cats: [], kw: ['암', '표적', '항암', '뇌출혈', '뇌혈관', '심장', '심근경색'] },
      { id: 'traffic', title: '교통사고·운전자', tags: ['p1', 'p2', 'trip'], icon: 'car', owners: [], cats: ['자동차/운전자', '운전자'], kw: ['운전자', '교통사고', '자동차', '운전'] },
      { id: 'travel', title: '여행 중 사고·분실', tags: ['trip', 'kids', 'p1', 'p2'], icon: 'plane', owners: [], cats: [], kw: ['여행', '해외', '항공', '수하물', '분실'] }
    ],
    /* v61: 병원 서류 체크 — 상황별 필수 서류와 실전 한 줄 팁 (공개 코드에는 일반 안내만) */
    CLAIM_SITS: [
      { id: 'out', name: '통원·외래', title: '통원·외래 필수 서류', sub: '가장 흔한 실손 청구 기준이에요', docs: [
        { name: '진료비 영수증', tip: '카드 영수증 X, 병원 흰색·노란색 영수증' },
        { name: '진료비 세부내역서', tip: '급여·비급여 항목 확인용 (3만 원 이하 생략 가능)' },
        { name: '처방전(질병코드 포함) 또는 진료확인서', tip: '질병코드(예: J00) 기재 필수' },
        { name: '약국 영수증(약제비 계산서)', tip: '약봉투 인쇄 영수증도 가능' }
      ] },
      { id: 'admit', name: '입원', title: '입원 필수 서류', sub: '입원일당·실손 청구 기준이에요', docs: [
        { name: '진료비 영수증', tip: '퇴원할 때 원무과에서 꼭 받아 두세요' },
        { name: '진료비 세부내역서', tip: '입원 기간·병실료·식대 구분 확인' },
        { name: '입퇴원확인서(질병코드 포함)', tip: '입원·퇴원 날짜와 질병코드가 꼭 있어야 해요' },
        { name: '진단서(입원일당·특약 시)', tip: '입원일당 청구 때 필요해요 (병원 발급비 별도)' }
      ] },
      { id: 'surgery', name: '수술', title: '수술 필수 서류', sub: '수술 특약·질병수술비 청구 기준이에요', docs: [
        { name: '진료비 영수증', tip: '수술한 병원에서 퇴원·외래 때 받은 영수증' },
        { name: '진료비 세부내역서', tip: '수술료·마취료 항목이 들어 있어요' },
        { name: '수술확인서 또는 진단서(수술명·코드·수술일자 필수)', tip: '수술명·질병코드·수술일자 3가지가 없으면 반려될 수 있어요' },
        { name: '입퇴원확인서', tip: '입원해서 수술했다면 꼭 챙기세요 (당일 수술은 생략 가능)' }
      ] },
      { id: 'fracture', name: '골절·상해', title: '골절·상해 필수 서류', sub: '상해·골절 진단비 청구 기준이에요', docs: [
        { name: '진단서 또는 소견서(S코드·부위 기재)', tip: 'S코드(예: S82)와 부위(오른쪽 발목 등) 기재 필수' },
        { name: '진료비 영수증', tip: '깁스·물리치료 비용도 함께 챙기세요' },
        { name: '진료비 세부내역서', tip: '치료 항목과 기간 확인용' },
        { name: '초진차트(사고 경위 기재 시)', tip: '언제·어떻게 다쳤는지 적혀 있으면 유리해요' }
      ] },
      { id: 'dental', name: '치아', title: '치아 필수 서류', sub: '치과 치료는 보장되는 치료만 청구돼요', docs: [
        { name: '치과진료확인서(치아번호·치료명·날짜)', tip: '치아번호·치료명·날짜가 꼭 있어야 해요' },
        { name: '진료비 영수증', tip: '치과 병원에서 직접 받은 정식 영수증' },
        { name: '진료비 세부내역서', tip: '크라운·신경치료 등 치료 항목 확인용' },
        { name: '파노라마/엑스레이 사진(필요 시)', tip: '보험사가 요청하면 병원에서 받아 보내세요' }
      ] },
      { id: 'traffic', name: '교통사고', title: '교통사고 필수 서류', sub: '자동차보험·운전자보험 청구 기준이에요', docs: [
        { name: '교통사고사실확인원(경찰)', tip: '경찰서에서 발급 (교통사고 사실 증명)' },
        { name: '진단서', tip: '사고일·부상 부위·치료 기간이 기재돼야 해요' },
        { name: '진료비 영수증/세부내역서', tip: '자동차보험으로 안 낸 본인 부담분 챙기기' },
        { name: '자동차보험 지급결의서(비례/운전자보험 시)', tip: '상대 보험사 지급 결과가 있어야 비례·운전자보험 청구 가능' },
        { name: '합의서(형사합의금 청구 시)', tip: '형사합의금을 청구할 때 합의서 사본이 필요해요' }
      ] },
      { id: 'liab', name: '일상배상', title: '일상생활배상책임 필수 서류', sub: '남의 물건을 망가뜨렸을 때 청구 기준이에요', docs: [
        { name: '사고 현장·파손 사진', tip: '시간·장소·파손 부위가 보이게 찍어 두세요' },
        { name: '수리비 견적서/영수증', tip: '업체 견적서나 수리 영수증 (실제 지급 근거)' },
        { name: '피해자 확인서', tip: '피해자 이름·연락처·합의 내용을 적어요' },
        { name: '주민등록등본(가족 확인용)', tip: '가족이 다쳤을 때 가족관계 증명용' },
        { name: '사고 경위 메모', tip: '언제·어디서·어떻게 났는지 시간순으로 적어 두세요' }
      ] }
    ],
    /* v61: 보험사별 공식 청구 안내 링크·대표번호 — 2026-12-31 각 보험사 공식 홈페이지에서 확인한 값만.
       실제 청구 대상 목록은 로그인 뒤 개인 DB의 policies[].carrier 에서 동적으로 만듭니다. */
    CLAIM_CO: [
      { name: '현대해상', keys: ['현대해상', '현대해상화재보험'], tel: '1588-5656', url: 'https://www.hi.co.kr/serviceAction.do?view=bin%2FCL%2F01%2FHHCL01010P' },
      { name: '흥국화재', keys: ['흥국화재', '흥국화재해상보험', '흥국'], tel: '1688-1688', url: 'https://www.heungkukfire.co.kr/FRW/compensation/accidentInfo.do' },
      { name: 'DB손해보험', keys: ['DB손해보험', 'DB손보'], tel: '1588-0100', url: 'https://www.idbins.com/FWCLAV1076.do' },
      { name: '한화손해보험', keys: ['한화손해보험', '한화손보'], tel: '1566-8000', url: 'https://www.hwgeneralins.com/fplaza/compensation/charge00.do' },
      { name: '메리츠화재', keys: ['메리츠화재', '메리츠화재해상보험'], tel: '1566-7711', url: 'https://m.meritzfire.com/compensation/longterm-insurance/request.do' },
      { name: 'NH농협손해보험', keys: ['NH농협손해보험', 'NH농협손보', '농협손해보험', '농협손보'], tel: '1644-9000', url: 'https://www.nhfire.co.kr/claims/submit-claim/insurance-amount-bill' },
      { name: '예별손해보험', keys: ['예별손해보험', '예별손보', '예별'], tel: '1588-5959', url: 'https://www.yebyeol.co.kr/RW201010MM.scp?menuId=MN5105002' },
      { name: 'MG새마을금고', keys: ['MG새마을금고', 'MG새마을금고보험', '새마을금고'], tel: '1599-9010', url: 'https://insure.kfcc.co.kr/' },
      { name: '교보라이프플래닛', keys: ['교보라이프플래닛', '라이프플래닛'], tel: '1566-0999', url: 'https://www.lifeplanet.co.kr/contact/pet/HPCG01S0.dev' }
    ]
  };
  /* 예전에 쓰던 중립 키(dad·mom·kid1·kid2)가 저장돼 있으면 p1~p4 로 맞춰 줍니다 */
  function insMemberId(id) {
    var map = { dad: 'p1', mom: 'p2', kid1: 'p3', kid2: 'p4' };
    id = String(id || '');
    if (map[id]) return map[id];
    for (var i = 0; i < INS.MEMBERS.length; i++) if (INS.MEMBERS[i].id === id) return id;
    return 'p1';
  }
  function insCat(c) {
    c = String(c || '').trim();
    if (INS.CATS.indexOf(c) >= 0) return c;
    if (INS.CAT_ALIAS[c]) return INS.CAT_ALIAS[c];
    return '건강';
  }
  function insDefault() {
    return { updatedAt: 0, members: {}, births: {}, auto: { expiry: '', carrier: '', name: '' }, policies: [], checks: {}, claims: [], radar: {} };
  }
  /* 화면에 보여 줄 가족 이름 — 개인 DB의 insurance/members 에 값이 있으면 그 이름, 없으면 중립 기본값 */
  function insMember(id) {
    id = insMemberId(id);
    for (var i = 0; i < INS.MEMBERS.length; i++) {
      if (INS.MEMBERS[i].id !== id) continue;
      var m = INS.MEMBERS[i];
      var mem = (S && S.insurance && S.insurance.members) || {};
      var nm = String(mem[id] || '').trim();
      return { id: m.id, name: nm || m.name, short: nm || m.short, tone: m.tone, color: m.color };
    }
    return INS.MEMBERS[0];
  }
  function insMemberName(id) { return insMember(id).name; }
  function insFind(id) {
    var list = (S && S.insurance && S.insurance.policies) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function insYn(v) { return v === true || v === 'true' || v === 1 || v === '1'; }
  function insArr3(v) {
    var a = arrOf(v).map(function (x) { return insYn(x); });
    while (a.length < INS.DOCS.length) a.push(false);
    return a.slice(0, INS.DOCS.length);
  }
  function insClamp(n) { n = Math.round(Core.num(n)); return n < 0 ? 0 : n > 100 ? 100 : n; }
  function insDateStr(v) {
    var m = String(v == null ? '' : v).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? (m[1] + '-' + m[2] + '-' + m[3]) : '';
  }
  function insHref(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }
  function insTel(v) { return String(v || '').replace(/[^\d+]/g, ''); }
  /* 금액 표시 — 10,000,000 → 1,000만원 · 100,000,000 → 1억원 */
  function insWon(n) {
    n = Math.max(0, Math.round(Core.num(n)));
    if (!n) return '0원';
    if (n >= 100000000) {
      var eok = Math.floor(n / 100000000), man = Math.round((n % 100000000) / 10000);
      return Core.money(eok) + '억' + (man ? ' ' + Core.money(man) + '만' : '') + '원';
    }
    if (n >= 10000) {
      var mm = Math.round(n / 1000) / 10;
      if (mm % 1 === 0) return Core.money(mm) + '만원';
      var ps = String(mm).split('.');
      return Core.money(Number(ps[0])) + '.' + ps[1] + '만원';
    }
    return Core.money(n) + '원';
  }
  /* 그래프 눈금용 짧은 금액 — 7.2천만 · 8,500만 · 1.2억 */
  function insWonShort(n) {
    n = Math.round(Core.num(n));
    if (!n) return '0';
    if (n >= 100000000) { var e = Math.round(n / 10000000) / 10; return (e % 1 === 0 ? e.toFixed(0) : e.toFixed(1)) + '억'; }
    if (n >= 10000000) { var c = Math.round(n / 1000000) / 10; return (c % 1 === 0 ? c.toFixed(0) : c.toFixed(1)) + '천만'; }
    if (n >= 10000) { var wm = Math.round(n / 1000) / 10; return (wm % 1 === 0 ? wm.toFixed(0) : wm.toFixed(1)) + '만'; }
    return Core.money(n) + '원';
  }

  function normIns(raw) {
    var out = insDefault();
    if (!raw || typeof raw !== 'object') return out;
    out.updatedAt = Core.num(raw.updatedAt);
    /* 가족 표시 이름 — 개인 DB insurance/members 에서만 옵니다(없으면 빈 값 → 중립 기본 이름) */
    var mem = raw.members && typeof raw.members === 'object' ? raw.members : {};
    INS.MEMBERS.forEach(function (m) {
      var nm = String(mem[m.id] || '').trim();
      if (nm) out.members[m.id] = nm;
    });
    /* 가족 생년월일 — 나이대별 그래프의 나이 눈금용 (개인 DB에만) */
    var br = raw.births && typeof raw.births === 'object' ? raw.births : {};
    INS.MEMBERS.forEach(function (m) {
      var b = insDateStr(br[m.id]);
      if (b) out.births[m.id] = b;
    });
    /* 자동차보험 만기 메모 — 보험 홈 맨 위 '자동차보험 만기 D-day'용 */
    var au = raw.auto && typeof raw.auto === 'object' ? raw.auto : {};
    out.auto = { expiry: insDateStr(au.expiry), carrier: String(au.carrier || '').trim(), name: String(au.name || '').trim() };
    out.policies = arrOf(raw.policies).filter(function (p) { return p && typeof p === 'object'; }).map(function (p) {
      var pay = String(p.payMode || 'monthly');
      if (pay !== 'monthly' && pay !== 'annual' && pay !== 'once' && pay !== 'free') pay = 'monthly';
      var rt = String(p.renewType || '');
      if (INS.RENEW_TYPES.indexOf(rt) < 0) rt = '';
      return {
        id: String(p.id || uid()),
        carrier: String(p.carrier || '').trim(),
        name: String(p.name || '').trim(),
        owner: insMemberId(p.owner),
        cat: insCat(p.cat),
        type: p.type === '저축' ? '저축' : '보장',
        premium: Math.max(0, Core.num(p.premium)),
        payMode: pay,
        payDay: p.payDay == null ? '' : String(p.payDay).trim(),
        payTotal: Math.max(0, Math.round(Core.num(p.payTotal))),
        startAt: insDateStr(p.startAt),
        endAt: insDateStr(p.endAt),
        coverage: String(p.coverage || '').trim(),
        statusNote: String(p.statusNote || '').trim(),
        phone: String(p.phone || '').trim(),
        link: String(p.link || '').trim(),
        fixedId: String(p.fixedId || ''),
        ended: !!p.ended,
        reviewTag: String(p.reviewTag || ''),
        reviewMemo: String(p.reviewMemo || '').trim(),
        memo: String(p.memo || '').trim(),
        /* --- v54 --- */
        policyNo: String(p.policyNo || '').trim(),
        contractor: String(p.contractor || '').trim(),
        beneficiary: String(p.beneficiary || '').trim(),
        surrenderValue: Math.max(0, Core.num(p.surrenderValue)),
        totalPaid: Math.max(0, Core.num(p.totalPaid)),
        bankName: String(p.bankName || '').trim(),
        unpaid: !!p.unpaid,
        lapseRisk: !!p.lapseRisk,
        deathAmt: Math.max(0, Core.num(p.deathAmt)),
        cancerAmt: Math.max(0, Core.num(p.cancerAmt)),
        brainAmt: Math.max(0, Core.num(p.brainAmt)),
        heartAmt: Math.max(0, Core.num(p.heartAmt)),
        surgeryAmt: Math.max(0, Core.num(p.surgeryAmt)),
        hospitalAmt: Math.max(0, Core.num(p.hospitalAmt)),
        benefitAmt: Math.max(0, Core.num(p.benefitAmt)),
        lossCover: !!p.lossCover,
        lossDeductible: String(p.lossDeductible || '').trim(),
        renewType: rt,
        coverageStart: insDateStr(p.coverageStart),
        waitingNote: String(p.waitingNote || '').trim(),
        riders: arrOf(p.riders).filter(function (r) { return r && typeof r === 'object'; }).map(function (r) {
          return {
            id: String(r.id || uid()),
            name: String(r.name || '').trim(),
            amount: Math.max(0, Core.num(r.amount)),
            endAt: insDateStr(r.endAt),
            renew: !!r.renew
          };
        }).filter(function (r) { return !!r.name; }),
        pensionAge: Math.max(0, Math.round(Core.num(p.pensionAge))),
        pensionAmount: Math.max(0, Core.num(p.pensionAmount)),
        withdrawOk: !!p.withdrawOk,
        autoExpiry: insDateStr(p.autoExpiry),
        driverCoverage: String(p.driverCoverage || '').trim(),
        homeLiability: String(p.homeLiability || '').trim(),
        dentalCareNote: String(p.dentalCareNote || '').trim(),
        loanBalance: Math.max(0, Core.num(p.loanBalance)),
        loanRate: Math.max(0, Core.num(p.loanRate)),
        agentName: String(p.agentName || '').trim(),
        agentPhone: String(p.agentPhone || '').trim(),
        csPhone: String(p.csPhone || p.phone || '').trim(),
        disclosures: String(p.disclosures || '').trim()
      };
    });
    var ch = raw.checks && typeof raw.checks === 'object' ? raw.checks : {};
    Object.keys(ch).forEach(function (k) { out.checks[k] = insArr3(ch[k]); });
    out.claims = arrOf(raw.claims).filter(function (c) { return c && typeof c === 'object'; }).map(function (c) {
      var st = String(c.status || '확인필요');
      if (INS.CLAIM_LEGACY[st]) st = INS.CLAIM_LEGACY[st];
      if (INS.CLAIM_STATUS.indexOf(st) < 0) st = '확인필요';
      return {
        id: String(c.id || uid()),
        policyId: String(c.policyId || ''),
        sitId: String(c.sitId || ''),
        date: insDateStr(c.date) || Core.todayStr(),
        place: String(c.place || '').trim(),
        policy: String(c.policy || '').trim(),
        amount: Math.max(0, Core.num(c.amount)),
        status: st,
        paid: Math.max(0, Core.num(c.paid)),
        memo: String(c.memo || '').trim()
      };
    });
    var rd = raw.radar && typeof raw.radar === 'object' ? raw.radar : {};
    Object.keys(rd).forEach(function (mid) {
      mid = insMemberId(mid);
      var r = rd[mid] && typeof rd[mid] === 'object' ? rd[mid] : {};
      var scores = {}, memo = {};
      INS.AXES.forEach(function (ax) {
        if (r.scores && r.scores[ax.k] != null && r.scores[ax.k] !== '') scores[ax.k] = insClamp(r.scores[ax.k]);
        if (r.memo && r.memo[ax.k]) memo[ax.k] = String(r.memo[ax.k]);
      });
      out.radar[mid] = { scores: scores, memo: memo };
    });
    return out;
  }
  /* 보험 데이터가 바뀌면 이 기기에 먼저 저장하고, 로그인돼 있으면 insurance 잎 경로에만 올립니다.
     (가계부 본문의 updatedAt 은 건드리지 않아 거래·고정비와 서로 덮어쓰지 않아요) */
  function insSave(keepSel) {
    S.insurance.updatedAt = Date.now();
    saveLocal();
    if (Cloud.ready) Cloud.saveInsurance();
    if (typeof keepSel === 'string' && keepSel) renderKeep(keepSel);
    else render();
  }

  /* ---------- 계산 도우미 ---------- */
  function insMonthIdx(s) {
    var m = String(s || '').match(/^(\d{4})-(\d{2})/);
    return m ? (parseInt(m[1], 10) * 12 + parseInt(m[2], 10) - 1) : null;
  }
  function insIdxYm(idx) {
    var y = Math.floor(idx / 12), m = idx % 12 + 1;
    return y + '-' + (m < 10 ? '0' : '') + m;
  }
  /* 오늘로부터 며칠 남았는지 (지났으면 음수) */
  function insDays(s) {
    s = insDateStr(s);
    if (!s) return null;
    var a = s.split('-'), t = Core.todayStr().split('-');
    var target = new Date(parseInt(a[0], 10), parseInt(a[1], 10) - 1, parseInt(a[2], 10));
    var today = new Date(parseInt(t[0], 10), parseInt(t[1], 10) - 1, parseInt(t[2], 10));
    return Math.round((target - today) / 86400000);
  }
  function insDday(p) { return insDays(p.endAt); }
  function insDdayBadge(p) {
    if (p.ended) return '';
    var d = insDays(p.endAt);
    if (d == null) return '';
    if (d < 0) return '<span class="ins-dd off">만기 지남</span>';
    if (d <= 30) return '<span class="ins-dd hot">만기 D-' + d + '</span>';
    if (d <= 90) return '<span class="ins-dd cool">D-' + d + '</span>';
    return '';
  }
  /* ---------- v56: 만기 배지 — 몇 세 만기 / 몇 년 만기 ----------
     · 나이는 그래프 탭과 같은 해(year) 차이 기준: 만기연도 − 출생연도 (2088 & 1988 → 100세)
     · 가입일~만기일이 13개월 이내면 '1년 만기' (갱신형이면 '1년 갱신')
     · 자동차/운전자 계약이 15~25년이고 80세 미만이면 '20년 만기'처럼 년 수로
     · 그 밖에 50세 이상이면 '90세 만기'처럼 나이로. endAt·생년월일이 없으면 배지를 만들지 않습니다. */
  function insSpanMonths(a, b) {
    a = insDateStr(a); b = insDateStr(b);
    if (!a || !b) return null;
    var x = a.split('-'), y = b.split('-');
    var d = (parseInt(y[0], 10) - parseInt(x[0], 10)) * 12 + (parseInt(y[1], 10) - parseInt(x[1], 10));
    if (parseInt(y[2], 10) < parseInt(x[2], 10)) d -= 1;
    return d;
  }
  /* v61: 만기 배지 — 주계약 만기 + 주계약과 만기가 다른 특약을 모두 간결하게
     · 이름에 '납입면제'가 든 특약은 20년납 기간 같은 정상 특약이라 제외
     · 특약 만기가 주계약과 같은 해면 표시하지 않음
     · 갱신형 특약은 'YYYY갱신(n)', 그 밖에는 'N세(n)' (출생연도 기준, 그래프 탭과 같은 나이)
     · 특약은 많은 것부터, 같으면 만기 해가 늦은 것부터 → '주 100세 · 특약 30세(55) · 20세(1)' */
  function insMaturityOne(p, endAt, renewType) {
    if (!p || !endAt) return '';
    var by = insBirthYear(p.owner);
    if (!by) return '';
    var ey = parseInt(String(endAt).slice(0, 4), 10);
    if (!ey) return '';
    var endAge = ey - by;
    var mo = insSpanMonths(p.startAt, endAt);
    if (mo != null && mo > 0 && mo <= 13) return renewType === '갱신형' ? '1년 갱신' : '1년 만기';
    if (p.cat === '자동차/운전자' && endAge < 80 && mo != null && mo >= 180 && mo <= 301) {
      return Math.round(mo / 12) + '년 만기';
    }
    if (endAge >= 50) return endAge + '세 만기';
    return '';
  }
  function insMaturityExtra(p) {
    var by = insBirthYear(p.owner);
    var ey = parseInt(String(p.endAt || '').slice(0, 4), 10);
    if (!by || !ey) return [];
    var groups = {}, order = [];
    insRiders(p).forEach(function (r) {
      if (!r || !r.endAt) return;
      var nm = String(r.name || '');
      if (nm.indexOf('납입면제') >= 0) return;   /* 보험료납입면제 특약은 20년납 기간이라 제외 */
      var ry = parseInt(String(r.endAt).slice(0, 4), 10);
      if (!ry || ry === ey) return;               /* 주계약과 같은 해 만기면 표시 안 함 */
      var txt = r.renew ? (ry + '갱신') : ((ry - by) + '세');
      if (!groups[txt]) { groups[txt] = { txt: txt, n: 0, ry: ry }; order.push(txt); }
      groups[txt].n++;
    });
    order.sort(function (a, b) { return (groups[b].n - groups[a].n) || (groups[b].ry - groups[a].ry); });
    return order.map(function (k) { return groups[k]; });
  }
  function insMaturityLabel(p) {
    if (!p || !p.endAt) return '';
    var main = insMaturityOne(p, p.endAt, p.renewType);
    if (!main) return '';
    var extra = insMaturityExtra(p);
    if (!extra.length) return main;
    return '주 ' + main.replace(/ 만기$/, '') + ' · 특약 ' + extra.map(function (g) { return g.txt + '(' + g.n + ')'; }).join(' · ');
  }
  function insMaturityBadge(p) {
    var t = insMaturityLabel(p);
    var long = t.indexOf('특약 ') >= 0;
    return t ? '<span class="ins-b mat' + (long ? ' long' : '') + '">' + esc(t) + '</span>' : '';
  }
  function insDayChip(d, prefix, dateStr) {
    if (d == null) return '';
    prefix = prefix || '';
    if (d < 0) return '<span class="ins-dd off">' + (prefix ? prefix + '지남' : '지남') + '</span>';
    if (d <= 30) return '<span class="ins-dd hot">' + prefix + 'D-' + d + '</span>';
    if (d <= 90) return '<span class="ins-dd cool">' + prefix + 'D-' + d + '</span>';
    if (d <= 365) return '<span class="ins-dd plain">' + prefix + 'D-' + d + '</span>';
    /* 1년 넘게 남으면 날짜로 보여 줍니다 */
    return '<span class="ins-dd plain">' + esc(dateStr || (prefix + 'D-' + Core.money(d))) + '</span>';
  }
  function insRiderBadge(r) {
    var d = insDays(r.endAt);
    if (d == null) return '';
    if (d < 0) return '<span class="ins-dd off">지남</span>';
    if (d <= 30) return '<span class="ins-dd hot">D-' + d + '</span>';
    if (d <= 90) return '<span class="ins-dd cool">D-' + d + '</span>';
    if (d <= 365) return '<span class="ins-dd plain">D-' + d + '</span>';
    return '';
  }
  function insPayLabel(k) {
    for (var i = 0; i < INS.PAYMODES.length; i++) if (INS.PAYMODES[i].k === k) return INS.PAYMODES[i].label;
    return '매월';
  }
  function insProgress(p) {
    if (p.payMode !== 'monthly') return null;
    var s = insMonthIdx(p.startAt);
    if (s == null) return null;
    var total = p.payTotal > 0 ? p.payTotal : null;
    var e = insMonthIdx(p.endAt);
    if (!total) {
      if (e == null || e <= s) return null;
      total = e - s;
    }
    var now = insMonthIdx(Core.todayStr());
    var elapsed = now - s;
    /* 이번 달 결제일이 지났으면 이번 회차까지 납입한 것으로 셉니다 */
    var pd = parseInt(p.payDay, 10) || parseInt(String(p.startAt).slice(8, 10), 10) || 1;
    var todayD = parseInt(Core.todayStr().slice(8, 10), 10);
    var cur = elapsed < 0 ? 0 : elapsed + (todayD >= pd ? 1 : 0);
    cur = Math.max(0, Math.min(total, cur));
    return { cur: cur, total: total, pct: Math.round(cur / total * 100) };
  }
  function insPremTxt(p) {
    if (p.payMode === 'free') return '무료';
    if (p.payMode === 'annual') return Core.money(p.premium) + '원 · 연 1회';
    if (p.payMode === 'once') return Core.money(p.premium) + '원 · 일시납';
    return '월 ' + Core.money(p.premium) + '원';
  }
  /* 총 납입액 — 직접 넣은 값(totalPaid)이 있으면 그것, 없으면 지금까지 낸 횟수 × 보험료로 자동 계산 */
  function insTotalPaid(p) {
    if (p.totalPaid > 0) return { amt: p.totalPaid, auto: false };
    var amt = 0;
    if (p.payMode === 'monthly') {
      var pr = insProgress(p);
      if (pr) amt = p.premium * pr.cur;
    } else if (p.payMode === 'annual') {
      var s = insMonthIdx(p.startAt), now = insMonthIdx(Core.todayStr());
      var yrs = (s != null && now != null) ? Math.max(0, Math.floor((now - s) / 12) + 1) : 0;
      amt = p.premium * yrs;
    } else if (p.payMode === 'once') amt = p.premium;
    return { amt: Math.max(0, Math.round(amt)), auto: true };
  }
  function insFixedOf(p) {
    if (!p.fixedId) return null;
    var list = (S && S.fixed) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === p.fixedId) return list[i];
    return null;
  }
  function insNeedle(p) {
    var rs = (p.riders || []).map(function (r) { return r.name; }).join(' ');
    return [p.name, p.carrier, p.cat, p.coverage, p.memo, p.reviewMemo, p.waitingNote, p.homeLiability, p.driverCoverage, p.dentalCareNote, p.disclosures, rs].join(' ').toLowerCase();
  }
  /* ---------- v54: 특약·보장 금액·청구 기한 ---------- */
  function insRiders(p) { return p.riders || []; }
  /* 특약 이름으로 보장 갈래 분류 (그래프·진단비 비교용). 실손·배상책임은 정액 보장 합계에서 뺍니다 */
  function insRiderCat(r) {
    var n = String(r && r.name || '');
    if (!n) return '';
    if (/실손|배상|책임/.test(n)) return '';
    if (/암/.test(n)) return 'cancer';
    if (/뇌/.test(n)) return 'brain';
    if (/심장|심혈관|심근/.test(n)) return 'heart';
    if (/수술/.test(n)) return 'surgery';
    if (/입원일당|입원비|입원/.test(n)) return 'hospital';
    return 'other';
  }
  /* 그 해에 살아 있는 보장 갈래별 '최대 금액' — 주계약 대표 금액과 특약 금액 중 큰 값.
     특약이 먼저 끝나면 그 갈래 금액이 뚝 떨어집니다(나이대별 그래프). */
  function insPolicyCatsAt(p, year) {
    var keys = ['death', 'cancer', 'brain', 'heart', 'surgery', 'hospital', 'other'];
    var cats = {};
    var pe = p.endAt ? parseInt(p.endAt.slice(0, 4), 10) : null;
    /* endAt 이 속한 해부터는 보장이 끝난 것으로 셉니다 (2088 만기 → 100세에 0) */
    if (pe != null && year >= pe) return cats;
    keys.forEach(function (k) {
      var base = (k === 'other') ? Core.num(p.benefitAmt) : Core.num(p[k + 'Amt']);
      if (base > 0) cats[k] = base;
    });
    insRiders(p).forEach(function (r) {
      var c = insRiderCat(r);
      if (!c) return;
      var amt = Core.num(r.amount);
      if (amt <= 0) return;
      var ey = r.endAt ? parseInt(r.endAt.slice(0, 4), 10) : (pe != null ? pe : 9999);
      if (year >= ey) return;
      if (amt > (cats[c] || 0)) cats[c] = amt;
    });
    return cats;
  }
  function insPolicyAmtAt(p, year) {
    var c = insPolicyCatsAt(p, year), s = 0, k;
    for (k in c) s += c[k];
    return s;
  }
  function insTodayYear() { return parseInt(Core.todayStr().slice(0, 4), 10); }
  function insDiagAmt(p, kind) {
    var c = insPolicyCatsAt(p, insTodayYear());
    return c[kind] || 0;
  }
  /* 다가오는 특약 만기·갱신 — 가까운 순 */
  function insUpcomingRiders() {
    var list = [];
    ((S.insurance && S.insurance.policies) || []).forEach(function (p) {
      if (p.ended) return;
      insRiders(p).forEach(function (r) {
        var d = insDays(r.endAt);
        if (d == null || d < 0) return;
        list.push({ p: p, r: r, d: d });
      });
    });
    list.sort(function (a, b) { return a.d - b.d; });
    return list;
  }
  function insNearestRider(p) {
    var best = null;
    insRiders(p).forEach(function (r) {
      var d = insDays(r.endAt);
      if (d == null || d < 0) return;
      if (!best || d < best.d) best = { r: r, d: d };
    });
    return best;
  }
  /* 자동차보험 만기 — 운전자보험은 '자동차보험'이 아니므로 그 계약 만기(endAt)를 자동차보험 만기로 쓰지 않습니다.
     자동차보험 만기로 보는 것: ① 계약의 '자동차보험 만기일'(autoExpiry) 칸에 날짜를 넣은 계약
     ② 상품명에 '자동차'가 들어간 순수 자동차보험(운전자보험 제외)의 계약 만기(endAt)
     ③ 보험 홈 '만기일 입력'으로 저장한 insurance.auto.expiry */
  function insAutoInfo() {
    var list = [];
    ((S.insurance && S.insurance.policies) || []).forEach(function (p) {
      if (p.ended) return;
      var nm = String(p.name || '');
      var pureCar = p.cat === '자동차/운전자' && /자동차/.test(nm) && !/운전자/.test(nm);
      var dt = p.autoExpiry || (pureCar ? p.endAt : '');
      if (!dt) return;
      list.push({ date: dt, d: insDays(dt), label: ((p.carrier ? p.carrier + ' ' : '') + (p.name || '자동차보험')).trim(), pid: p.id });
    });
    var a = (S.insurance && S.insurance.auto) || {};
    if (a.expiry) list.push({ date: a.expiry, d: insDays(a.expiry), label: ((a.carrier ? a.carrier + ' ' : '') + (a.name || '자동차보험')).trim() });
    if (!list.length) return null;
    list.sort(function (x, y) { return x.d - y.d; });
    var up = list.filter(function (x) { return x.d >= 0; });
    return up.length ? up[0] : list[list.length - 1];
  }
  /* 청구 기한 3년 — 진료일 + 3년 */
  function insClaimDeadline(c) {
    var s = insDateStr(c && c.date);
    if (!s) return null;
    var y = parseInt(s.slice(0, 4), 10) + 3;
    var dl = y + s.slice(4);
    return { date: dl, d: insDays(dl) };
  }
  function insBirthYear(mid) {
    var b = ((S && S.insurance && S.insurance.births) || {})[mid];
    var m = String(b || '').match(/^(\d{4})/);
    return m ? parseInt(m[1], 10) : null;
  }
  function insCopyText(txt) {
    txt = String(txt || '');
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = txt; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { ta.setSelectionRange(0, txt.length); } catch (e0) {}
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        toast(ok ? '복사했어요' : '복사가 안 돼요 — 길게 눌러 복사해 주세요');
      } catch (e) { toast('복사가 안 돼요 — 길게 눌러 복사해 주세요'); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('복사했어요'); }, fallback);
    } else fallback();
  }
  /* 긴급용 요약 1장의 글 (복사·인쇄·공유용) — 지금 보고 있는 데이터로 만듭니다 */
  function insEmgList() {
    var active = ((S.insurance && S.insurance.policies) || []).filter(function (p) { return !p.ended; });
    active.sort(function (a, b) { return String(a.carrier || '').localeCompare(String(b.carrier || '')) || String(a.name || '').localeCompare(String(b.name || '')); });
    return active;
  }
  function insEmgText() {
    var out = ['[우리집 보험 긴급 요약]', ''];
    insEmgList().forEach(function (p, i) {
      var ph = p.csPhone || p.phone || '';
      out.push((i + 1) + ') ' + insMemberName(p.owner) + ' · ' + (p.carrier || '보험사 미입력') + ' ' + p.name);
      out.push('   증권번호: ' + (p.policyNo || '—'));
      out.push('   고객센터: ' + (ph || '미입력'));
      if (p.agentName || p.agentPhone) out.push('   설계사: ' + [p.agentName, p.agentPhone].filter(Boolean).join(' · '));
      out.push('');
    });
    return out.join('\n').trim();
  }

  /* 상황 → 우리 집 보험 자동 매칭: 대상(가입자)·카테고리·키워드로 찾습니다 */
  function insMatch(sit, p) {
    if (p.ended) return false;
    var hay = insNeedle(p);
    var byKw = false, kw = sit.kw || [], i;
    for (i = 0; i < kw.length; i++) if (kw[i] && hay.indexOf(String(kw[i]).toLowerCase()) >= 0) { byKw = true; break; }
    var byCat = !!(sit.cats && sit.cats.indexOf(p.cat) >= 0);
    var byOwner = !!(sit.owners && sit.owners.indexOf(p.owner) >= 0);
    if (sit.owners && sit.owners.length) return byOwner && (byCat || byKw);
    return byCat || byKw;
  }
  function insChecksOf(sitId) {
    var c = ((S.insurance && S.insurance.checks) || {})[sitId];
    return insArr3(c);
  }
  function insAutoScore(mid, ax) {
    var list = ((S.insurance && S.insurance.policies) || []).filter(function (p) { return !p.ended && p.owner === mid; });
    var score = 0;
    list.forEach(function (p) {
      var hay = insNeedle(p), hit = false, i;
      if (ax.cats && ax.cats.indexOf(p.cat) >= 0) hit = true;
      if (!hit && ax.kw) {
        for (i = 0; i < ax.kw.length; i++) if (hay.indexOf(String(ax.kw[i]).toLowerCase()) >= 0) { hit = true; break; }
      }
      if (hit) score += 50;
    });
    return insClamp(score);
  }
  function insScore(mid, ax) {
    var r = ((S.insurance && S.insurance.radar) || {})[mid] || null;
    if (r && r.scores && r.scores[ax.k] != null) return insClamp(r.scores[ax.k]);
    return insAutoScore(mid, ax);
  }
  function insAvg(ax) {
    var sum = 0;
    INS.MEMBERS.forEach(function (m) { sum += insScore(m.id, ax); });
    return Math.round(sum / INS.MEMBERS.length);
  }
  function insRadarScores(who) {
    if (who === 'avg') return INS.AXES.map(function (ax) { return insAvg(ax); });
    return INS.AXES.map(function (ax) { return insScore(who, ax); });
  }

  /* ---------- 보장 그래프 (6각 레이더 · SVG) ---------- */
  function insRadarSvg(vals, avgVals, showAvg) {
    var W = 280, H = 228, cx = 140, cy = 108, R = 74;
    var n = INS.AXES.length, i;
    function pt(idx, v) {
      var ang = (-90 + idx * 60) * Math.PI / 180;
      var r = R * (v / 100);
      return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
    }
    function poly(arr) {
      var pts = [];
      for (var j = 0; j < n; j++) { var q = pt(j, arr[j]); pts.push(q[0].toFixed(1) + ',' + q[1].toFixed(1)); }
      return pts.join(' ');
    }
    var out = ['<svg class="ins-radar-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="보장 항목 6각 그래프">'];
    [25, 50, 75, 100].forEach(function (p) {
      out.push('<polygon points="' + poly([p, p, p, p, p, p]) + '" fill="' + (p === 100 ? '#FBFBF6' : 'none') + '" stroke="#E4E0D2" stroke-width="1"/>');
    });
    for (i = 0; i < n; i++) {
      var e = pt(i, 100);
      out.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + e[0].toFixed(1) + '" y2="' + e[1].toFixed(1) + '" stroke="#EAE6D9" stroke-width="1"/>');
    }
    if (showAvg && avgVals) out.push('<polygon points="' + poly(avgVals) + '" fill="none" stroke="#9AA8A0" stroke-width="1.4" stroke-dasharray="4 3"/>');
    out.push('<polygon points="' + poly(vals) + '" fill="rgba(78,122,92,.22)" stroke="#4E7A5C" stroke-width="2" stroke-linejoin="round"/>');
    for (i = 0; i < n; i++) {
      var d = pt(i, vals[i]);
      out.push('<circle cx="' + d[0].toFixed(1) + '" cy="' + d[1].toFixed(1) + '" r="2.6" fill="#4E7A5C"/>');
    }
    for (i = 0; i < n; i++) {
      var lp = pt(i, 126), anchor = 'middle', yy = lp[1] + 3;
      if (i === 0) { anchor = 'middle'; yy = lp[1] - 1; }
      else if (i === 3) { anchor = 'middle'; yy = lp[1] + 10; }
      else if (lp[0] > cx) { anchor = 'start'; }
      else { anchor = 'end'; }
      out.push('<text x="' + lp[0].toFixed(1) + '" y="' + yy.toFixed(1) + '" text-anchor="' + anchor + '">' + esc(INS.AXES[i].name) + '</text>');
    }
    out.push('</svg>');
    return out.join('');
  }

  /* ---------- 화면 1: 보험 홈 ---------- */
  function insPolBadges(p) {
    var m = insMember(p.owner);
    var fx = insFixedOf(p);
    var nr = insNearestRider(p);
    return '<span class="ins-b owner">' + esc(m.name) + '</span>' +
      '<span class="ins-b cat">' + esc(p.cat) + '</span>' +
      insMaturityBadge(p) +
      (p.type === '저축' && p.cat !== '연금/저축' ? '<span class="ins-b save">저축</span>' : '') +
      insDdayBadge(p) +
      (nr && nr.d <= 365 ? '<span class="ins-dd ' + (nr.d <= 30 ? 'hot' : nr.d <= 90 ? 'cool' : 'plain') + '">특약 D-' + nr.d + '</span>' : '') +
      (p.payDay ? '<span class="ins-b pay">매월 ' + esc(p.payDay) + '일</span>' : '') +
      (fx ? '<span class="ins-b fixed">고정비 연동</span>' : '') +
      (p.unpaid ? '<span class="ins-b warnb">미납</span>' : '') +
      (p.lapseRisk ? '<span class="ins-b warnb">실효 위험</span>' : '') +
      (p.statusNote ? '<span class="ins-b note">' + esc(p.statusNote) + '</span>' : '') +
      (p.ended ? '<span class="ins-b off">종료(보관)</span>' : '') +
      (p.reviewTag && p.reviewTag !== '유지' ? '<span class="ins-b rv' + (p.reviewTag === '중복주의' || p.reviewTag === '해지 예정' ? ' warn' : '') + '">' + esc(p.reviewTag) + '</span>' : '');
  }
  function insPolCard(p) {
    var open = !!ui.insOpen[p.id];
    var pr = insProgress(p);
    var badges = insPolBadges(p);
    var h = '<div class="ins-pol' + (open ? ' open' : '') + '" id="insPol-' + esc(p.id) + '">' +
      '<button type="button" class="ins-pol-h" data-act="insopen" data-v="' + esc(p.id) + '" aria-expanded="' + open + '">' +
      '<span class="ins-pol-main">' +
      (p.carrier ? '<span class="ins-pol-car">' + esc(p.carrier) + '</span>' : '') +
      '<span class="ins-pol-nm">' + esc(p.name || '이름 없는 보험') + '</span>' +
      '<span class="ins-pol-badges">' + badges + '</span>' +
      (pr ? '<span class="ins-prog"><span class="bar"><i style="width:' + pr.pct + '%"></i></span><span class="lb num">' + pr.cur + '/' + pr.total + '회 납입</span></span>' : '') +
      '</span>' +
      '<span class="ins-pol-right"><span class="ins-prem num">' + esc(insPremTxt(p)) + '</span><span class="ins-chev">' + ic('chev', 16) + '</span></span>' +
      '</button>';
    if (open) h += insPolBodyHtml(p, false);
    h += '</div>';
    return h;
  }
  /* v60: 계약 상세 내용 — 보험 홈 펼침 카드와 그래프 타임라인 상세 시트가 함께 씁니다.
     sheetMode=true 이면 편집 버튼 없이 읽기 전용(검토 메모·청구 기록 버튼 없음)으로 그립니다 */
  function insPolBodyHtml(p, sheetMode) {
    var m = insMember(p.owner);
    var fx = insFixedOf(p);
    var pr = insProgress(p);
    var ph = p.csPhone || p.phone || '';
    var kv = [];
    var tp = insTotalPaid(p);
    kv.push(['보험사', esc(p.carrier || '—')]);
    if (p.policyNo) kv.push(['증권번호', esc(p.policyNo)]);
    if (p.startAt || p.endAt) kv.push(['가입·만기', (p.startAt ? esc(p.startAt) : '—') + ' ~ ' + (p.endAt ? esc(p.endAt) : '계속')]);
    if (p.endAt) {
      var dd = insDday(p);
      kv.push(['만기·갱신', esc(p.endAt) + (dd == null ? '' : (dd < 0 ? ' · 지남' : (dd <= 90 ? ' · D-' + dd : '')))]);
    }
    kv.push(['피보험자', esc(m.name)]);
    if (p.contractor) kv.push(['계약자', esc(p.contractor)]);
    if (p.beneficiary) {
      var benChk = /확인/.test(p.beneficiary);
      var benTxt = p.beneficiary.replace(/확인\s*필요/g, '').trim();
      kv.push(['수익자', (benTxt ? esc(benTxt) + ' ' : '') + (benChk ? '<span class="ins-mini-warn">확인 필요</span>' : '')]);
    }
    if (p.payTotal > 0) kv.push(['납입기간', p.payTotal + '회' + (p.payTotal >= 12 && p.payTotal % 12 === 0 ? ' (' + (p.payTotal / 12) + '년납)' : '')]);
    if (pr) kv.push(['남은 납입', (pr.cur >= pr.total ? '납입 완료' : '남은 ' + (pr.total - pr.cur) + '회')]);
    kv.push(['월 보험료', esc(insPremTxt(p))]);
    kv.push(['총 납입액', '<span class="num">' + Core.money(tp.amt) + '원</span> <span class="tiny muted">' + (tp.auto ? '자동 계산' : '직접 입력') + '</span>']);
    kv.push(['해지환급금', p.surrenderValue > 0 ? '<span class="num">' + Core.money(p.surrenderValue) + '원</span>' : '0원' + (/미지급/.test(insNeedle(p)) ? ' <span class="tiny muted">(해약환급금 미지급형)</span>' : '')]);
    if (p.payDay) kv.push(['자동이체일', '매월 ' + esc(p.payDay) + '일' + (p.payMode === 'monthly' ? '' : ' (' + esc(insPayLabel(p.payMode)) + ')')]);
    if (p.bankName) kv.push(['납입 계좌', esc(p.bankName)]);
    kv.push(['미납 여부', p.unpaid ? '<b class="ins-warn-t">미납 있음</b>' : '없음']);
    kv.push(['실효 위험', p.lapseRisk ? '<b class="ins-warn-t">주의 — 실효 위험</b>' : '없음']);
    if (fx) kv.push(['고정비 연동', esc(fx.item || '고정비') + (fx.day ? ' · 매월 ' + esc(fx.day) + '일' : ' · 결제일 미입력') + ' · ' + Core.money(fx.amount) + '원']);
    else kv.push(['고정비 연동', '연결 안 됨']);

    /* 보장 내용 */
    /* 주계약 대표 금액과 특약 중 그 갈래의 최대 금액(오늘 기준) */
    var cc = insPolicyCatsAt(p, insTodayYear());
    var covRows = [
      ['사망', cc.death ? insWon(cc.death) : '—'],
      ['암 진단비', cc.cancer ? insWon(cc.cancer) : '—'],
      ['뇌 진단비', cc.brain ? insWon(cc.brain) : '—'],
      ['심장 진단비', cc.heart ? insWon(cc.heart) : '—'],
      ['수술비', cc.surgery ? insWon(cc.surgery) : '—'],
      ['입원일당', cc.hospital ? insWon(cc.hospital) + ' /일' : '—'],
      ['기타 정액', cc.other ? insWon(cc.other) : '—']
    ];
    var covKv = covRows.map(function (r) { return '<dt>' + r[0] + '</dt><dd class="num">' + r[1] + '</dd>'; }).join('');
    covKv += '<dt>실손</dt><dd>' + (p.lossCover || p.cat === '실손' ? '가입' + (p.lossDeductible ? ' · ' + esc(p.lossDeductible) : '') : '해당 없음') + '</dd>';
    covKv += '<dt>갱신형 여부</dt><dd>' + (p.renewType === '갱신형' ? '갱신형 (갱신 때 보험료 인상 가능)' : p.renewType === '비갱신형' ? '비갱신형' : '—') + '</dd>';
    if (p.coverageStart) covKv += '<dt>보장 시작일</dt><dd>' + esc(p.coverageStart) + '</dd>';
    if (p.waitingNote) covKv += '<dt>면책·감액</dt><dd>' + esc(p.waitingNote) + '</dd>';
    if (p.coverage) covKv += '<dt>핵심 보장</dt><dd>' + esc(p.coverage) + '</dd>';

    /* 특약 목록 */
    var riders = insRiders(p);
    var riderHtml = '';
    if (riders.length) {
      riderHtml = '<div class="ins-sub-ttl" style="margin-top:12px">' + ic('shield', 13) + ' 특약 목록 <span class="sub">' + riders.length + '개</span></div>' +
        '<div class="ins-riders">' + riders.map(function (r) {
          return '<div class="ins-rider" id="insRider-' + esc(p.id) + '-' + esc(r.id) + '">' +
            '<div class="ins-rider-l1"><span class="nm">' + esc(r.name) + '</span><span class="amt num">' + (r.amount > 0 ? insWon(r.amount) : '—') + '</span></div>' +
            '<div class="ins-rider-l2">' + (r.endAt ? '<span class="dt num">만기·갱신 ' + esc(r.endAt) + '</span>' : '') +
            (r.renew ? '<span class="ins-b rv">갱신형</span>' : '') + insRiderBadge(r) + '</div></div>';
        }).join('') + '</div>';
    }

    /* 유형별 특화 */
    var spec = [];
    if (p.cat === '연금/저축' || p.pensionAge || p.pensionAmount || p.withdrawOk) {
      if (p.pensionAge) spec.push(['연금 개시 나이', p.pensionAge + '세']);
      if (p.pensionAmount) spec.push(['예상 연금액', insWon(p.pensionAmount) + (p.pensionAmount >= 10000 ? '' : '')]);
      if (p.pensionAge || p.pensionAmount || p.withdrawOk) spec.push(['중도인출', p.withdrawOk ? '가능' : '불가']);
    }
    if (p.cat === '자동차/운전자' || p.autoExpiry || p.driverCoverage) {
      if (p.autoExpiry) spec.push(['자동차보험 만기일', esc(p.autoExpiry) + (insDays(p.autoExpiry) != null ? ' · ' + insDayChip(insDays(p.autoExpiry), '') : '')]);
      if (p.driverCoverage) spec.push(['운전자보장', esc(p.driverCoverage)]);
    }
    if (p.cat === '집/화재' || p.homeLiability) {
      if (p.homeLiability) spec.push(['화재·주택·배상책임', esc(p.homeLiability)]);
    }
    if (p.cat === '치아/간병' || p.dentalCareNote) {
      if (p.dentalCareNote) spec.push(['치아·간병·치매', esc(p.dentalCareNote)]);
    }
    var specHtml = spec.length ? '<div class="ins-sub-ttl" style="margin-top:12px">' + ic('tag', 13) + ' 유형별 특화</div>' +
      '<dl class="ins-kv ins-kv-tight">' + spec.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>' : '';

    /* 보험계약대출 */
    var loanHtml = '';
    if (p.loanBalance > 0 || p.loanRate > 0) {
      loanHtml = '<div class="ins-sub-ttl" style="margin-top:12px">' + ic('coin', 13) + ' 보험계약대출</div>' +
        '<dl class="ins-kv ins-kv-tight">' +
        (p.loanBalance > 0 ? '<dt>대출 잔액</dt><dd class="num">' + Core.money(p.loanBalance) + '원</dd>' : '') +
        (p.loanRate > 0 ? '<dt>이자율</dt><dd class="num">연 ' + p.loanRate + '%</dd>' : '') + '</dl>';
    }

    /* 담당 설계사 / 고객센터 */
    var personHtml = '';
    if (p.agentName || p.agentPhone || ph) {
      personHtml = '<div class="ins-sub-ttl" style="margin-top:12px">' + ic('phone', 13) + ' 담당 설계사 · 고객센터</div><div class="ins-links">';
      if (ph) personHtml += '<a class="ins-link" href="tel:' + esc(insTel(ph)) + '">' + ic('phone', 13) + '고객센터 ' + esc(ph) + '</a>' +
        '<button type="button" class="ins-link alt" data-act="inscopy" data-copy="' + esc(ph) + '">복사</button>';
      if (p.agentPhone) personHtml += '<a class="ins-link alt" href="tel:' + esc(insTel(p.agentPhone)) + '">' + ic('phone', 13) + '설계사 ' + esc(p.agentName || '') + ' ' + esc(p.agentPhone) + '</a>';
      if (p.link) personHtml += '<a class="ins-link alt" href="' + esc(insHref(p.link)) + '" target="_blank" rel="noopener noreferrer">' + ic('ext', 13) + '청구 앱/웹 바로가기</a>';
      personHtml += '</div>';
    } else if (p.link) {
      personHtml = '<div class="ins-links"><a class="ins-link alt" href="' + esc(insHref(p.link)) + '" target="_blank" rel="noopener noreferrer">' + ic('ext', 13) + '청구 앱/웹 바로가기</a></div>';
    }

    /* 청구 기록 (계약별) + 청구 기한 3년 안내 */
    var myClaims = (S.insurance.claims || []).filter(function (c) { return c.policyId === p.id; });
    var claimHtml = '<div class="ins-sub-ttl" style="margin-top:12px">' + ic('receipt', 13) + ' 청구 기록 <span class="sub">' + myClaims.length + '건</span></div>' +
      '<p class="hint" style="margin:0 0 6px">실손·입원비 청구 기한은 진료일부터 <b>3년</b>이에요. 기록을 남기면 기한을 세어 드려요.</p>';
    if (!myClaims.length) claimHtml += '<p class="hint" style="margin:2px 0 6px">아직 청구 기록이 없어요.</p>';
    myClaims.forEach(function (c) {
      claimHtml += insClaimRow(c, sheetMode);
    });
    if (!sheetMode) claimHtml += '<button type="button" class="btn ghost sm" data-act="insclaimaddp" data-v="' + esc(p.id) + '" style="margin-top:6px">＋ 청구 기록 추가</button>';

    /* 고지 사항 */
    var discHtml = p.disclosures ? '<div class="ins-sub-ttl" style="margin-top:12px">' + ic('lock', 13) + ' 고지 사항 <span class="sub">비공개 저장</span></div>' +
      '<div class="ins-disc">' + esc(p.disclosures) + '</div>' : '';

    /* 검토 메모 — 시트에서는 읽기 전용으로 보여 주고 고치기는 보험 홈에서 */
    var rv;
    if (sheetMode) {
      var rvTag = p.reviewTag || '';
      rv = '<div class="ins-rev" style="margin-top:12px"><div class="ttl">검토 메모</div>' +
        (rvTag ? '<div class="ins-dt-tags"><span class="ins-b rv' + (rvTag === '중복주의' || rvTag === '해지 예정' ? ' warn' : '') + '">' + esc(rvTag) + '</span></div>' : '') +
        (p.reviewMemo ? '<div class="ins-dt-memo">' + esc(p.reviewMemo) + '</div>' : '') +
        (!rvTag && !p.reviewMemo ? '<div class="tiny muted">아직 검토 태그나 메모가 없어요.</div>' : '') +
        '</div>';
    } else {
      rv = '<div class="ins-rev" style="margin-top:12px"><div class="ttl">검토 메모</div><div class="chips">' +
        INS.REVIEW_TAGS.map(function (t) {
          var warn = (t === '중복주의' || t === '해지 예정');
          return '<button type="button" class="chip mini' + (p.reviewTag === t ? ' on' : '') + (warn ? ' warn' : '') + '" data-act="insrtag" data-v="' + esc(p.id + '|' + t) + '" aria-pressed="' + (p.reviewTag === t) + '">' + esc(t) + '</button>';
        }).join('') + '</div>' +
        '<textarea id="insMemo-' + esc(p.id) + '" rows="3" placeholder="예: 유사 보장 겹침 · 갱신 때 비교">' + esc(p.reviewMemo || '') + '</textarea>' +
        '<div class="ins-rev-save"><button type="button" class="mini" data-act="insrsave" data-v="' + esc(p.id) + '">메모 저장</button></div></div>';
    }
    var acts = sheetMode ? '' : '<div class="ins-acts">' +
      '<button type="button" class="ins-act" data-act="insedit" data-v="' + esc(p.id) + '">편집</button>' +
      '<button type="button" class="ins-act" data-act="insend" data-v="' + esc(p.id) + '">' + (p.ended ? '되돌리기' : '종료(보관)') + '</button>' +
      '<button type="button" class="ins-act del" data-act="insdel" data-v="' + esc(p.id) + '">삭제</button></div>';
    return '<div class="ins-body">' +
      (p.memo ? '<p class="ins-memo">' + esc(p.memo) + '</p>' : '') +
      '<div class="ins-sec">기본 정보</div>' +
      '<dl class="ins-kv">' + kv.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>' +
      '<div class="ins-sec">보장 내용</div>' +
      '<dl class="ins-kv ins-kv-tight">' + covKv + '</dl>' +
      riderHtml + specHtml + loanHtml + personHtml + claimHtml + discHtml + rv + acts + '</div>';
  }
  /* 계약 카드 안의 청구 기록 한 줄 — ro=true(시트 읽기 전용)이면 수정·지우기 버튼을 뺍니다 */
  function insClaimRow(c, ro) {
    var cls = c.status === '지급' ? 'done' : (c.status === '청구완료' ? 'ing' : (c.status === '거절' ? 'rej' : 'ready'));
    var dl = insClaimDeadline(c);
    var dlTxt = '';
    if (dl) {
      if (dl.d < 0) dlTxt = '<span class="ins-dd off">청구 기한 지남</span>';
      else if (dl.d <= 180) dlTxt = '<span class="ins-dd hot">청구 기한 D-' + dl.d + '</span>';
      else dlTxt = '<span class="tiny muted">청구 기한 ' + dl.date + ' (D-' + Core.money(dl.d) + ')</span>';
    }
    return '<div class="ins-claim"><div class="ins-claim-l1"><span class="ins-claim-date num">' + esc(c.date) + '</span>' +
      '<span class="ins-claim-st ' + cls + '">' + esc(c.status) + '</span><span class="ins-claim-amt num">' + Core.money(c.amount) + '원</span></div>' +
      '<div class="ins-claim-l2">' + esc(c.place || '사유 없음') + (c.policy ? ' · ' + esc(c.policy) : '') + '</div>' +
      ((c.paid || c.memo) ? '<div class="ins-claim-l3">' + (c.paid ? '입금 ' + Core.money(c.paid) + '원 ' : '') + esc(c.memo || '') + '</div>' : '') +
      (dlTxt ? '<div class="ins-claim-dl">' + dlTxt + '</div>' : '') +
      (ro ? '' : '<div class="ins-claim-acts"><button type="button" class="mini" data-act="insclaimedit" data-v="' + esc(c.id) + '">수정</button>' +
      '<button type="button" class="mini del" data-act="insclaimdel" data-v="' + esc(c.id) + '">지우기</button></div>') + '</div>';
  }
  /* 3대 핵심 강조 — 자동차 만기 D-day · 특약 만기 예정 · 긴급용 요약 보기 */
  function insHighlightHtml() {
    var out = ['<div class="card ins-hl" id="insHl">'];
    /* 1. 자동차보험 만기 */
    var au = insAutoInfo();
    out.push('<div class="ins-hl-row">' +
      '<span class="ins-hl-ic">🚗</span>' +
      '<span class="ins-hl-tx"><span class="ins-hl-k">자동차보험 만기</span>' +
      (au ? '<span class="ins-hl-v">' + esc(au.label) + ' · ' + esc(au.date) + '</span>' : '<span class="ins-hl-v muted">등록된 만기일이 없어요</span>') +
      '</span>' +
      (au ? insDayChip(au.d, '만기 ') + '<button type="button" class="mini ins-hl-b" data-act="insautoedit">변경</button>'
        : '<button type="button" class="mini ins-hl-b dark" data-act="insautoedit">만기일 입력</button>') +
      '</div>');
    /* 2. 특약 만기 예정 */
    var up = insUpcomingRiders();
    var soon = up.filter(function (x) { return x.d <= 365; });
    out.push('<div class="ins-hl-row ins-hl-row-top">' +
      '<span class="ins-hl-ic">📅</span>' +
      '<span class="ins-hl-tx"><span class="ins-hl-k">특약 만기 예정 <b>' + (soon.length || up.length) + '건</b>' + (soon.length ? ' <i class="ins-hl-hot">1년 내</i>' + (up.length > soon.length ? ' <span class="tiny muted">· 전체 ' + up.length + '건</span>' : '') : '') + '</span></span>' +
      (up.length ? '' : '<span class="ins-hl-v muted">특약 만기일을 넣어 두면 여기에 모아 보여요</span>') +
      '</div>');
    /* 1년 안에 끝나는 특약을 먼저, 없으면 가장 가까운 1건만 날짜와 함께 보여 줍니다 */
    var showR = soon.length ? soon.slice(0, 3) : up.slice(0, 1);
    if (showR.length) {
      out.push('<div class="ins-hl-riders">' + showR.map(function (x) {
        return '<button type="button" class="ins-hl-r" data-act="insrideropen" data-v="' + esc(x.p.id + '|' + x.r.id) + '">' +
          '<span class="ins-hl-rn"><b>' + esc(x.r.name) + '</b><span>' + esc(x.p.carrier) + ' · ' + esc(x.p.name) + '</span></span>' +
          insDayChip(x.d, '', x.r.endAt) + '</button>';
      }).join('') + (soon.length > 3 ? '<div class="tiny muted" style="margin-top:4px">1년 내 ' + (soon.length - 3) + '건 더 있어요</div>' : '') + '</div>');
    }
    /* 3. 긴급용 요약 보기 */
    /* v61: 긴급·점검 맨 위에 생긴 '보험사 청구 / 병원 서류 체크' 아래에 긴급용 요약이 있어도
       이 버튼은 바로 긴급용 요약 1장으로 데려갑니다 (insemg) */
    out.push('<button type="button" class="ins-hl-btn" data-act="insemg">🚨 긴급용 요약 보기</button>');
    out.push('</div>');
    return out.join('');
  }
  function insHomeHtml() {
    var I = S.insurance, out = [];
    var all = I.policies || [];
    var active = all.filter(function (p) { return !p.ended; });
    var mTot = 0, mLife = 0, mSave = 0, oneTot = 0, oneN = 0, freeN = 0;
    active.forEach(function (p) {
      if (p.payMode === 'monthly') {
        mTot += p.premium;
        if (p.type === '저축') mSave += p.premium; else mLife += p.premium;
      } else if (p.payMode === 'free') freeN++;
      else { oneTot += p.premium; oneN++; }
    });
    out.push('<div class="card ins-sum">' +
      '<div class="ins-sum-top"><span class="ins-sum-title">우리집 보험</span><span class="ins-sum-count">가족 4명 · ' + all.length + '건</span></div>' +
      '<div class="ins-sum-lbl">월 보험료</div>' +
      '<div class="ins-sum-val num">' + Core.money(mTot) + '원</div>' +
      '<div class="ins-split">' +
      '<span class="pill"><i class="ins-dot"></i>보장 <b class="num">' + Core.money(mLife) + '원</b></span>' +
      '<span class="pill"><i class="ins-dot gold"></i>저축 <b class="num">' + Core.money(mSave) + '원</b></span></div>' +
      ((oneN || freeN) ? '<div class="ins-sum-note">' +
        (oneN ? '일시납·연납 ' + oneN + '건 ' + Core.money(oneTot) + '원' : '') +
        (oneN && freeN ? ' · ' : '') + (freeN ? '무료 ' + freeN + '건' : '') +
        (oneN || freeN ? '은 월 합계에서 뺐어요' : '') + '</div>' : '') +
      '</div>');
    out.push(insHighlightHtml());
    out.push('<div class="ins-mem-grid">' + INS.MEMBERS.map(function (m) {
      var mine = active.filter(function (p) { return p.owner === m.id; });
      var sum = 0; mine.forEach(function (p) { if (p.payMode === 'monthly') sum += p.premium; });
      var on = ui.insWho === m.id;
      return '<button type="button" class="ins-mem' + (on ? ' on' : '') + '" data-act="inswho" data-v="' + m.id + '" aria-pressed="' + on + '">' +
        '<span class="ins-ava ' + m.tone + '">' + ic('person', 17) + '</span>' +
        '<span class="ins-mem-tx"><span class="nm">' + esc(insMember(m.id).name) + '</span><span class="ct num">' + mine.length + '건' + (sum ? ' · ' + Core.money(sum) + '원' : '') + '</span></span></button>';
    }).join('') + '</div>');
    out.push('<div class="ins-chips">' + INS.CATS.map(function (c) {
      var on = ui.insCat === c;
      return '<button type="button" class="ins-chip' + (on ? ' on' : '') + '" data-act="inscat" data-v="' + esc(c) + '" aria-pressed="' + on + '">' + ic(INS.CAT_ICON[c] || 'shield', 13) + esc(c) + '</button>';
    }).join('') +
      '<button type="button" class="ins-chip' + (ui.insCat === '종료' ? ' on' : '') + '" data-act="inscat" data-v="종료" aria-pressed="' + (ui.insCat === '종료') + '">' + ic('lock', 13) + '종료</button>' +
      '</div>');
    var whoChips = [{ id: 'all', name: '전체' }].concat(INS.MEMBERS.map(function (m) { return { id: m.id, name: insMember(m.id).name }; }));
    out.push('<div class="ins-chips ins-who">' + whoChips.map(function (w) {
      var on = (ui.insWho || 'all') === w.id;
      return '<button type="button" class="chip mini' + (on ? ' on' : '') + '" data-act="inswho" data-v="' + w.id + '" aria-pressed="' + on + '">' + esc(w.name) + '</button>';
    }).join('') + '</div>');

    var list = all.filter(function (p) {
      if (ui.insCat === '종료') { if (!p.ended) return false; }
      else if (p.ended) return false;
      if (ui.insCat && ui.insCat !== '종료' && p.cat !== ui.insCat) return false;
      if (ui.insWho && ui.insWho !== 'all' && p.owner !== ui.insWho) return false;
      return true;
    });
    list.sort(function (a, b) {
      if (a.ended !== b.ended) return a.ended ? 1 : -1;
      var ea = a.endAt || '9999-99-99', eb = b.endAt || '9999-99-99';
      if (ea !== eb) return ea < eb ? -1 : 1;
      return 0;
    });
    if (!list.length) {
      out.push('<div class="card"><div class="empty">' + (all.length ? '이 조건에 맞는 보험이 없어요.' : '아직 등록한 보험이 없어요.<br>가족 보험을 하나씩 넣어 두면 청구할 때 바로 찾아 줘요.') + '</div></div>');
    } else {
      out.push(list.map(insPolCard).join(''));
    }
    out.push('<button type="button" class="ins-add" data-act="insadd">' + ic('plus', 15) + ' 보험 추가</button>');
    return out.join('');
  }

  /* ---------- 화면 2: 긴급·점검 ---------- */
  function insEmgHtml() {
    var active = insEmgList();
    var out = ['<div class="card ins-emg" id="insEmg">'];
    out.push('<div class="ins-emg-h"><span class="ins-emg-t">🚨 긴급용 요약 1장</span>' +
      '<span class="ins-emg-btns"><button type="button" class="mini" data-act="insemgcopy">복사</button>' +
      '<button type="button" class="mini alt" data-act="insemgprint">인쇄·공유용 보기</button></span></div>');
    out.push('<p class="hint ins-emg-sub">사고·입원 때 이 한 장만 보여 주세요. 보험사 · 증권번호 · 고객센터 · 설계사만 모았어요.</p>');
    if (!active.length) out.push('<p class="hint">등록된 보험이 없어요.</p>');
    active.forEach(function (p) {
      var ph = p.csPhone || p.phone || '';
      out.push('<div class="ins-emg-row">' +
        '<div class="ins-emg-l1"><span class="ins-b owner">' + esc(insMemberName(p.owner)) + '</span><b class="ins-emg-co">' + esc(p.carrier || '보험사 미입력') + '</b><span class="ins-emg-nm">' + esc(p.name) + '</span></div>' +
        '<div class="ins-emg-l2">' + (p.policyNo ? '<span>증권번호 <b class="num">' + esc(p.policyNo) + '</b></span>' : '') +
        (ph ? '<span class="ins-emg-cs"><a class="ins-emg-tel" href="tel:' + esc(insTel(ph)) + '">☎ ' + esc(ph) + '</a><button type="button" class="mini cp" data-act="inscopy" data-copy="' + esc(ph) + '">복사</button></span>' : '<span class="ins-emg-cs">고객센터 미입력</span>') +
        '</div>' +
        ((p.agentName || p.agentPhone) ? '<div class="ins-emg-l3"><span>설계사 ' + esc(p.agentName || '') + '</span>' + (p.agentPhone ? '<a class="ins-emg-tel" href="tel:' + esc(insTel(p.agentPhone)) + '">' + esc(p.agentPhone) + '</a>' : '') + '</div>' : '') +
        '</div>');
    });
    out.push('</div>');
    return out.join('');
  }
  function insCkRow(o) {
    return '<div class="ins-ck">' +
      '<div class="ins-ck-h"><span class="ins-ck-dot ' + (o.cls || 'ok') + '"></span><span class="ins-ck-t">' + esc(o.label) + '</span>' +
      (o.chip ? '<span class="ins-ck-chip ' + (o.chipCls || 'ok') + '">' + esc(o.chip) + '</span>' : '') + '</div>' +
      (o.sub ? '<div class="ins-ck-sub">' + o.sub + '</div>' : '') + '</div>';
  }
  /* 중복 보장 체크 — 같은 피보험자(owner)에게 2건 이상일 때만 겹침으로 봅니다.
     가족이 한 명씩 하나의 실손·진단비를 가진 건 중복이 아니에요. (가족 건수로 보여 줍니다) */
  function insDupPersonRow(label, list) {
    var by = {}, order = [];
    INS.MEMBERS.forEach(function (m) { by[m.id] = []; order.push(m.id); });
    list.forEach(function (p) {
      var id = insMemberId(p.owner);
      if (!by[id]) { by[id] = []; order.push(id); }
      by[id].push(p);
    });
    var who = order.filter(function (id) { return by[id].length > 0; });
    if (!who.length) return insCkRow({ label: '중복 · ' + label, cls: 'mute', chip: '없음', chipCls: 'mute' });
    var counts = who.map(function (id) { return esc(insMemberName(id)) + ' ' + by[id].length; }).join(' · ');
    var dup = who.filter(function (id) { return by[id].length >= 2; });
    if (!dup.length) {
      return insCkRow({ label: '중복 · ' + label, cls: 'ok', chip: '중복 없음', chipCls: 'ok', sub: counts + ' — 중복 없음' });
    }
    var names = dup.map(function (id) { return insMemberName(id); });
    var chip = names.length === 1 ? (names[0] + ' ' + by[dup[0]].length + '건 겹침') : (names.join('·') + ' 겹침');
    var ownerLines = dup.map(function (id) {
      return '<b>' + esc(insMemberName(id)) + ' ' + by[id].length + '건</b><br>' +
        by[id].map(function (p) { return esc(((p.carrier ? p.carrier + ' ' : '') + p.name).trim()); }).join('<br>');
    }).join('<br>');
    return insCkRow({ label: '중복 · ' + label, cls: 'warn', chip: chip, chipCls: 'warn', sub: counts + ' — 사람별 기준<br>' + ownerLines });
  }
  function insChecksHtml() {
    var I = S.insurance, active = (I.policies || []).filter(function (p) { return !p.ended; });
    var yr = insTodayYear();
    var out = [];
    function nmList(list) { return list.map(function (p) { return esc(insMemberName(p.owner) + ' · ' + (p.carrier ? p.carrier + ' ' : '') + p.name); }).join('<br>'); }
    /* 1. 중복 보장 체크 — 실손·암·뇌·심장 진단비는 같은 사람(피보험자) 기준 2건 이상일 때만 겹침.
       일상생활배상책임은 가족 단위 보장이라 가족 합산 2건 이상이면 겹침 검토로 안내합니다. */
    var lossList = active.filter(function (p) { return p.cat === '실손' || p.lossCover; });
    var caList = active.filter(function (p) { return insDiagAmt(p, 'cancer') > 0; });
    var brList = active.filter(function (p) { return insDiagAmt(p, 'brain') > 0; });
    var heList = active.filter(function (p) { return insDiagAmt(p, 'heart') > 0; });
    var liabList = active.filter(function (p) { return !!p.homeLiability || /배상책임/.test(insNeedle(p)); });
    var dupRows = [['실손', lossList], ['암 진단비', caList], ['뇌 진단비', brList], ['심장 진단비', heList]].map(function (r) {
      return insDupPersonRow(r[0], r[1]);
    });
    (function () {
      var label = '일상생활배상책임', list = liabList, n = list.length;
      if (n >= 2) dupRows.push(insCkRow({ label: '중복 · ' + label, cls: 'warn', chip: n + '개 겹침 — 정리 검토', chipCls: 'warn', sub: nmList(list) }));
      else if (n === 1) dupRows.push(insCkRow({ label: '중복 · ' + label, cls: 'ok', chip: '1개 (유지)', chipCls: 'ok', sub: nmList(list) }));
      else dupRows.push(insCkRow({ label: '중복 · ' + label, cls: 'mute', chip: '없음', chipCls: 'mute' }));
    })();

    /* 2. 부족한 보장 체크 — 자녀 있는 가정 기준 사망·후유장해 확인 */
    var adults = ['p1', 'p2'];
    var kidNames = insMemberName('p3') + '·' + insMemberName('p4');
    var lack = 0;
    var adultLines = adults.map(function (mid) {
      var ps = active.filter(function (p) { return p.owner === mid; });
      if (!ps.length) { lack++; return '<b>' + esc(insMemberName(mid)) + '</b> — 등록된 계약이 없어 확인 필요'; }
      var dc = ps.filter(function (p) { return (p.deathAmt || 0) > 0 || /사망|후유장해/.test(insNeedle(p)); });
      if (!dc.length) lack++;
      return '<b>' + esc(insMemberName(mid)) + '</b> — ' + (dc.length ? '사망·후유장해 담보 ' + dc.length + '건 (최대 ' + insWon(Math.max.apply(null, dc.map(function (p) { return p.deathAmt || 0; }))) + ')' : '사망·후유장해 담보가 없어 확인 필요');
    });
    var shortRow = insCkRow({
      label: '부족 · 사망·후유장해', cls: lack ? 'warn' : 'ok',
      chip: lack ? '확인 필요' : '확인됨', chipCls: lack ? 'warn' : 'ok',
      sub: '<b>' + esc(kidNames) + '</b> 자녀가 있는 가정이에요. 가장의 사망·후유장해 보장을 한 번 더 확인해 보세요.<br>' + adultLines.join('<br>')
    });

    /* 3. 갱신형 보험료 인상 예정 */
    var renewItems = [];
    active.forEach(function (p) {
      if (p.renewType === '갱신형' && p.endAt) renewItems.push({ p: p, name: '주계약', date: p.endAt, d: insDays(p.endAt) });
      insRiders(p).forEach(function (r) {
        if (r.renew && r.endAt) renewItems.push({ p: p, name: r.name, date: r.endAt, d: insDays(r.endAt) });
      });
    });
    renewItems = renewItems.filter(function (x) { return x.d != null && x.d >= 0; }).sort(function (a, b) { return a.d - b.d; });
    var soonR = renewItems.filter(function (x) { return x.d <= 365; });
    var renewRow;
    if (soonR.length) {
      renewRow = insCkRow({
        label: '갱신형 보험료 인상 예정', cls: 'warn', chip: soonR.length + '건 임박', chipCls: 'warn',
        sub: soonR.map(function (x) { return 'D-' + x.d + ' · ' + esc(x.p.carrier) + ' · ' + esc(x.name) + ' (' + esc(x.date) + ') — 갱신 때 보험료가 오를 수 있어요'; }).join('<br>')
      });
    } else if (renewItems.length) {
      renewRow = insCkRow({ label: '갱신형 보험료 인상 예정', cls: 'ok', chip: '1년 내 없음', chipCls: 'ok', sub: '갱신형 ' + renewItems.length + '건 · 가장 가까운 갱신 D-' + Core.money(renewItems[0].d) });
    } else {
      renewRow = insCkRow({ label: '갱신형 보험료 인상 예정', cls: 'mute', chip: '갱신형 없음', chipCls: 'mute', sub: '갱신형 계약·특약이 없거나 갱신일이 입력되지 않았어요.' });
    }

    /* 4. 청구 안 한 실손·입원비 + 청구 기한(3년) */
    var claims = I.claims || [];
    var pending = claims.filter(function (c) { return c.status === '확인필요'; }).map(function (c) { return { c: c, dl: insClaimDeadline(c) }; });
    var over = pending.filter(function (x) { return x.dl && x.dl.d < 0; });
    var near = pending.filter(function (x) { return x.dl && x.dl.d >= 0 && x.dl.d <= 180; });
    var claimRow;
    if (!claims.length) {
      claimRow = insCkRow({ label: '청구 안 한 실손·입원비 (기한 3년)', cls: 'mute', chip: '청구 기록 없음', chipCls: 'mute', sub: '병원비가 있다면 계약을 펼쳐 <b>청구 기록</b>을 남겨 보세요. 진료일부터 3년이 지나면 청구할 수 없어요.' });
    } else {
      var pSub = pending.slice(0, 6).map(function (x) {
        var c = x.c, dd = x.dl;
        var tag = dd ? (dd.d < 0 ? '기한 경과' : (dd.d <= 180 ? '임박 D-' + dd.d : 'D-' + Core.money(dd.d))) : '';
        return esc(c.date) + ' · ' + esc(c.place || '사유 없음') + ' · ' + Core.money(c.amount) + '원' + (dd ? ' — 청구 기한 ' + dd.date + ' (' + tag + ')' : '');
      }).join('<br>');
      var more = pending.length > 6 ? '<br>외 ' + (pending.length - 6) + '건' : '';
      if (over.length) claimRow = insCkRow({ label: '청구 안 한 실손·입원비 (기한 3년)', cls: 'warn', chip: '기한 경과 ' + over.length + '건', chipCls: 'warn', sub: pSub + more });
      else if (near.length) claimRow = insCkRow({ label: '청구 안 한 실손·입원비 (기한 3년)', cls: 'warn', chip: '기한 임박 ' + near.length + '건', chipCls: 'warn', sub: pSub + more });
      else if (pending.length) claimRow = insCkRow({ label: '청구 안 한 실손·입원비 (기한 3년)', cls: 'ok', chip: '확인 필요 ' + pending.length + '건', chipCls: 'ok', sub: pSub + more });
      else claimRow = insCkRow({ label: '청구 안 한 실손·입원비 (기한 3년)', cls: 'ok', chip: '기한 안 지난 청구 없음', chipCls: 'ok', sub: '청구 ' + claims.length + '건 모두 처리됐어요.' });
    }

    /* 5. 수익자·연락처 최신 여부 */
    var benBad = active.filter(function (p) { return !p.beneficiary || /확인/.test(p.beneficiary); });
    var oldP = active.filter(function (p) { var y = parseInt((p.startAt || '').slice(0, 4), 10); return y && (yr - y) >= 10; });
    var bSub = [];
    benBad.forEach(function (p) { bSub.push(esc(p.carrier + ' ' + p.name) + ' — ' + (p.beneficiary ? '수익자 <b>' + esc(p.beneficiary) + '</b>' : '수익자 미입력')); });
    oldP.forEach(function (p) { bSub.push(esc(p.carrier + ' ' + p.name) + ' — ' + p.startAt.slice(0, 4) + '년 가입 (' + (yr - parseInt(p.startAt.slice(0, 4), 10)) + '년 차) · 수익자·주소·연락처 최신 확인'); });
    var benRow = insCkRow({
      label: '수익자·연락처 최신 여부', cls: (benBad.length || oldP.length) ? 'warn' : 'ok',
      chip: (benBad.length || oldP.length) ? '확인 필요 ' + (benBad.length + oldP.length) + '건' : '최신', chipCls: (benBad.length || oldP.length) ? 'warn' : 'ok',
      sub: bSub.length ? bSub.join('<br>') : '수익자가 비어 있거나 오래된 계약이 없어요.'
    });

    /* 6. 미납·실효 위험 / 보험계약대출 */
    var bad = active.filter(function (p) { return p.unpaid || p.lapseRisk; });
    var unpaidRow = insCkRow({
      label: '미납·실효 위험', cls: bad.length ? 'warn' : 'ok',
      chip: bad.length ? bad.length + '건 확인' : '없음', chipCls: bad.length ? 'warn' : 'ok',
      sub: bad.length ? bad.map(function (p) { return esc(p.carrier + ' ' + p.name) + ' — ' + [p.unpaid ? '미납' : '', p.lapseRisk ? '실효 위험' : ''].filter(Boolean).join(' · '); }).join('<br>') : '미납이나 실효 위험으로 표시된 계약이 없어요.'
    });
    var loans = active.filter(function (p) { return (p.loanBalance || 0) > 0; });
    var loanRow = insCkRow({
      label: '보험계약대출 현황', cls: loans.length ? 'warn' : 'mute',
      chip: loans.length ? loans.length + '건' : '대출 없음', chipCls: loans.length ? 'warn' : 'mute',
      sub: loans.length ? loans.map(function (p) { return esc(p.carrier + ' ' + p.name) + ' — 잔액 ' + Core.money(p.loanBalance) + '원' + (p.loanRate ? ' · 연 ' + p.loanRate + '%' : ''); }).join('<br>') : '보험계약대출이 있는 계약이 없어요.'
    });

    /* + 고정비에 있는데 보험 탭에 아직 등록 안 된 보험 */
    var fixedIns = ((S && S.fixed) || []).filter(function (f) { return f.cat === '보험' && !f.ex && f.id !== '__batch__'; });
    var linkedIds = {};
    (I.policies || []).forEach(function (p) { if (p.fixedId) linkedIds[p.fixedId] = true; });
    var unlinked = fixedIns.filter(function (f) { return !linkedIds[f.id]; });
    var unSum = 0;
    unlinked.forEach(function (f) { unSum += Core.num(f.amount); });
    var extraRow;
    if (unlinked.length) {
      extraRow = insCkRow({
        label: '놓친 것 · 고정비 보험 미등록', cls: 'info',
        chip: unlinked.length + '건 · 월 ' + Core.money(unSum) + '원', chipCls: 'info',
        sub: '고정비에 보험 ' + fixedIns.length + '건이 있는데 보험 탭엔 ' + (fixedIns.length - unlinked.length) + '건만 등록됐어요.<br>' +
          unlinked.slice(0, 8).map(function (f) { return esc(f.item) + ' · ' + Core.money(f.amount) + '원' + (f.day ? ' · 매월 ' + esc(f.day) + '일' : ''); }).join('<br>') +
          (unlinked.length > 8 ? '<br>외 ' + (unlinked.length - 8) + '건' : '')
      });
    } else {
      extraRow = insCkRow({ label: '놓친 것 · 고정비 보험 미등록', cls: 'ok', chip: '모두 연결', chipCls: 'ok' });
    }

    out.push('<div class="card ins-chk" id="insChk"><h2>' + ic('shield', 15) + ' 자동 점검 · 놓친 거 체크</h2>' +
      '<p class="hint" style="margin:0 0 4px">등록해 둔 계약·특약·고정비를 보고 자동으로 찾아 드려요.</p>' +
      dupRows.join('') + shortRow + renewRow + claimRow + benRow + unpaidRow + loanRow + extraRow + '</div>');
    return out.join('');
  }
  /* ---------- v61: 긴급·점검 맨 위 청구 도우미 — '병원 서류 체크' ↔ '보험사 청구' ----------
     · 서류 체크 상태는 기기 localStorage(mybudget_claimdocs_v1)에만 저장합니다 (개인 DB·Firebase 쓰기 없음)
     · 보험사 목록은 로그인 뒤 로드된 실제 S.insurance.policies 의 carrier 를 중복 제거해 동적으로 만들고,
       공개 코드에는 보험사별 공식 청구 링크·대표번호 사전(INS.CLAIM_CO)만 둡니다. */
  var CLAIM_DOC_LS = 'mybudget_claimdocs_v1';
  function insClaimSitOf(id) {
    for (var i = 0; i < INS.CLAIM_SITS.length; i++) if (INS.CLAIM_SITS[i].id === id) return INS.CLAIM_SITS[i];
    return null;
  }
  function insClaimDocStore() {
    try {
      var o = JSON.parse(localStorage.getItem(CLAIM_DOC_LS) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function insClaimDocArr(sit) {
    var st = insClaimDocStore()[sit.id];
    var arr = [];
    for (var i = 0; i < sit.docs.length; i++) arr.push(!!(st && st[i]));
    return arr;
  }
  function insClaimDocSave(sitId, arr) {
    try { var st = insClaimDocStore(); st[sitId] = arr; localStorage.setItem(CLAIM_DOC_LS, JSON.stringify(st)); } catch (e) {}
  }
  function insClaimCoOf(carrier) {
    var c = String(carrier || '').replace(/\s+/g, '');
    if (!c) return null;
    var best = null, bestLen = 0;
    for (var i = 0; i < INS.CLAIM_CO.length; i++) {
      var co = INS.CLAIM_CO[i];
      for (var j = 0; j < co.keys.length; j++) {
        var k = co.keys[j].replace(/\s+/g, '');
        if (c === k) return co;
        if (c.indexOf(k) >= 0 && k.length > bestLen) { best = co; bestLen = k.length; }
      }
    }
    return best;
  }
  function insClaimSegHtml() {
    var cur = ui.insClaimSeg === 'insurers' ? 'insurers' : 'docs';
    var segs = [['insurers', '보험사 청구'], ['docs', '병원 서류 체크']];
    return '<div class="ins-seg" role="tablist" aria-label="청구 도우미">' + segs.map(function (s) {
      var on = cur === s[0];
      return '<button type="button" role="tab" class="ins-seg-b' + (on ? ' on' : '') + '" data-act="insclaimseg" data-v="' + s[0] + '" aria-selected="' + on + '">' + esc(s[1]) + '</button>';
    }).join('') + '</div>';
  }
  function insClaimDocsHtml() {
    var sit = insClaimSitOf(ui.insClaimSit) || INS.CLAIM_SITS[0];
    var arr = insClaimDocArr(sit);
    var done = 0; arr.forEach(function (x) { if (x) done++; });
    var total = arr.length, pct = total ? Math.round(done / total * 100) : 0;
    var out = [];
    out.push('<div class="chips scroll ins-csit-chips" role="tablist" aria-label="상황 고르기">' + INS.CLAIM_SITS.map(function (s) {
      var on = s.id === sit.id;
      return '<button type="button" class="chip mini' + (on ? ' on' : '') + '" data-act="insclaimsit" data-v="' + esc(s.id) + '" aria-pressed="' + on + '">' + esc(s.name) + '</button>';
    }).join('') + '</div>');
    out.push('<div class="card ins-cdocs" id="insCDocs">' +
      '<div class="ins-cdocs-h"><div class="ins-cdocs-ttl"><h2>' + esc(sit.title) + '</h2><p class="ins-cdocs-sub">' + esc(sit.sub) + '</p></div>' +
      '<button type="button" class="ins-creset" data-act="insclaimreset">' + ic('repeat', 13) + ' 체크 초기화</button></div>' +
      '<div class="ins-cprog"><span class="bar"><i style="width:' + pct + '%"></i></span><span class="lb num">' + done + ' / ' + total + ' 준비</span></div>' +
      '<div class="ins-cdoclist">' + sit.docs.map(function (d, i) {
        var on = !!arr[i];
        return '<button type="button" class="ins-cdoc' + (on ? ' on' : '') + '" data-act="insclaimchk" data-v="' + esc(sit.id + '|' + i) + '" aria-pressed="' + on + '">' +
          '<span class="box">' + (on ? '✓' : '') + '</span>' +
          '<span class="tx"><b>' + esc(d.name) + '</b><span class="tip">' + esc(d.tip) + '</span></span></button>';
      }).join('') + '</div></div>');
    out.push('<div class="ins-ctip">💡 <b>청구 꿀팁</b> 청구 기한은 진료일부터 3년 · 카드 영수증은 불가(병원 정식 영수증만) · 10만 원 이하 소액은 간편 청구가 되는 보험사가 많아요.</div>');
    return out.join('');
  }
  function insInsurersHtml() {
    var all = ((S.insurance && S.insurance.policies) || []).filter(function (p) { return p && p.carrier; });
    var pols = all.filter(function (p) { return !p.ended; });
    if (!pols.length) pols = all;
    var cnt = {}, order = [];
    pols.forEach(function (p) {
      var c = String(p.carrier || '').trim();
      if (!c) return;
      if (!cnt[c]) { cnt[c] = 0; order.push(c); }
      cnt[c]++;
    });
    order.sort(function (a, b) { return (cnt[b] - cnt[a]) || a.localeCompare(b, 'ko'); });
    var out = [];
    out.push('<div class="card ins-cins-card" id="insCIns">' +
      '<h2>' + ic('receipt', 15) + ' 우리집 가입 보험사 바로 청구 <span class="sub">' + order.length + '곳</span></h2>' +
      '<p class="hint ins-cins-hint">가입한 보험사만 모았어요. <b>청구하기</b>는 보험사 공식 청구 화면으로 새 창이 열려요.</p>');
    if (!order.length) {
      out.push('<p class="hint">등록된 보험이 없어요. 보험 홈에서 계약을 먼저 넣어 주세요.</p>');
    } else {
      order.forEach(function (c) {
        var co = insClaimCoOf(c), n = cnt[c];
        out.push('<div class="ins-cins"><div class="ins-cins-tx"><b class="nm">' + esc(c) + '</b><span class="sub num">' + n + '건' + (co ? ' · ' + esc(co.tel) : '') + '</span></div>' +
          (co ? '<div class="ins-cins-btns">' +
            '<a class="ins-cbtn claim" href="' + esc(co.url) + '" target="_blank" rel="noopener noreferrer">청구하기</a>' +
            '<a class="ins-cbtn tel" href="tel:' + esc(insTel(co.tel)) + '">전화</a>' +
            '<button type="button" class="ins-cbtn cp" data-act="inscopy" data-copy="' + esc(co.tel) + '">복사</button></div>'
            : '<div class="ins-cins-btns"><span class="ins-cins-unk">청구 링크·번호 미확인</span></div>') +
          '</div>');
      });
    }
    out.push('</div>');
    out.push('<div class="card ins-cnote"><h2>' + ic('check', 15) + ' 공통 확인 사항</h2><ul>' +
      '<li>모바일 청구는 보험사 앱·홈페이지에서 <b>본인인증</b>(공동인증서·휴대폰 인증 등) 뒤 진행돼요.</li>' +
      '<li>실손은 병원 서류를 사진으로 찍어 올리면 돼요. (진료비 영수증·세부내역서·처방전)</li>' +
      '<li>청구 기한은 진료일·사고일부터 <b>3년</b>이에요.</li>' +
      '<li>10만 원 이하 소액은 서류 없이 <b>간편 청구</b>가 되는 보험사가 있어요. (실손24 등)</li>' +
      '<li>모바일 청구가 어렵거나 금액이 크면 고객센터(전화)나 우편·방문으로 접수해요.</li>' +
      '</ul></div>');
    return out.join('');
  }
  function insCheckHtml() {
    var out = [];
    out.push(insClaimSegHtml());
    if (ui.insClaimSeg === 'insurers') out.push(insInsurersHtml());
    else out.push(insClaimDocsHtml());
    out.push(insEmgHtml());
    out.push(insChecksHtml());
    out.push('<div class="ins-where-h">' + ic('target', 15) + ' 이럴 땐 어디서? <span class="sub">상황별 보험 찾기</span></div>');
    out.push(insWhereHtml());
    return out.join('');
  }
  /* ---------- 긴급·점검 하단: 이럴 땐 어디서? (상황 분류) ---------- */
  function insWhereHtml() {
    var I = S.insurance, out = [];
    var f = ui.insSitF || 'all';
    if (!INS.SIT_FILTERS.some(function (t) { return t.id === f; })) f = 'all';
    out.push('<div class="ins-chips">' + INS.SIT_FILTERS.map(function (t) {
      var on = f === t.id;
      var label = t.id === 'kids' ? (insMember('p3').name + '·' + insMember('p4').name)
        : (t.id === 'p1' || t.id === 'p2' ? insMember(t.id).name : t.name);
      return '<button type="button" class="chip mini' + (on ? ' on' : '') + '" data-act="inssitf" data-v="' + esc(t.id) + '" aria-pressed="' + on + '">' + esc(label) + '</button>';
    }).join('') + '</div>');
    var sits = INS.SITUATIONS.filter(function (s) { return f === 'all' || s.tags.indexOf(f) >= 0; });
    function insSitTitle(sit) {
      return String(sit.title || '').replace(/\{p([1-4])\}/g, function (m0, n) { return insMember('p' + n).name; });
    }
    sits.forEach(function (sit) {
      var open = ui.insSitOpen === sit.id;
      var matched = (I.policies || []).filter(function (p) { return insMatch(sit, p); });
      out.push('<div class="ins-sit' + (open ? ' open' : '') + '" id="insSit-' + esc(sit.id) + '">' +
        '<button type="button" class="ins-sit-h" data-act="inssitopen" data-v="' + esc(sit.id) + '" aria-expanded="' + open + '">' +
        '<span class="ins-sit-ic">' + ic(sit.icon, 17) + '</span>' +
        '<span class="ins-sit-t">' + esc(insSitTitle(sit)) + '</span>' +
        '<span class="ins-sit-n' + (matched.length ? '' : ' zero') + '">' + (matched.length ? matched.length + '건' : '없음') + '</span>' +
        '<span class="ins-chev">' + ic('chev', 16) + '</span></button>');
      if (!open) { out.push('</div>'); return; }
      var body = '<div class="ins-body ins-sit-b">';
      body += '<div class="ins-sub-ttl">' + ic('shield', 13) + ' 해당하는 우리 집 보험 <span class="sub">' + matched.length + '건</span></div>';
      if (!matched.length) body += '<p class="hint" style="margin:2px 0 6px">아직 해당하는 보험이 없어요. 추가해 두면 이 상황에서 바로 찾아 줘요.</p>';
      matched.forEach(function (p) {
        body += '<div class="ins-hit"><div class="ins-hit-t"><span class="ins-b owner">' + esc(insMemberName(p.owner)) + '</span>' +
          '<span class="ins-hit-nm">' + esc(p.name) + '</span>' + insDdayBadge(p) +
          ((p.csPhone || p.phone) ? '<button type="button" class="mini cp" data-act="inscopy" data-copy="' + esc(p.csPhone || p.phone) + '">복사</button>' : '') + '</div>' +
          (p.coverage ? '<div class="ins-hit-c">' + esc(p.coverage) + '</div>' : '') +
          '<div class="ins-hit-f"><span class="ins-hit-p num">' + esc(insPremTxt(p)) + '</span>' +
          (p.csPhone || p.phone ? '<a class="ins-mini" href="tel:' + esc(insTel(p.csPhone || p.phone)) + '">' + ic('phone', 12) + esc(p.csPhone || p.phone) + '</a>' : '') +
          (p.link ? '<a class="ins-mini alt" href="' + esc(insHref(p.link)) + '" target="_blank" rel="noopener noreferrer">청구 ›</a>' : '') +
          '</div></div>';
      });
      body += '<button type="button" class="btn ghost sm" data-act="insadd" data-v="' + esc(sit.id) + '" style="margin-top:6px">＋ 이 상황에 맞는 보험 추가</button>';

      var ck = insChecksOf(sit.id);
      body += '<div class="ins-sub-ttl" style="margin-top:14px">' + ic('check', 13) + ' 청구 서류 체크</div><div class="ins-docs">';
      INS.DOCS.forEach(function (doc, i) {
        var on = !!ck[i];
        body += '<button type="button" class="ins-doc' + (on ? ' on' : '') + '" data-act="inscheck" data-v="' + esc(sit.id + '|' + i) + '" aria-pressed="' + on + '"><span class="box">' + (on ? '✓' : '') + '</span>' + esc(doc) + '</button>';
      });
      body += '</div>';

      var claims = (I.claims || []).filter(function (c) { return c.sitId === sit.id; });
      body += '<div class="ins-sub-ttl" style="margin-top:14px">' + ic('receipt', 13) + ' 청구 기록 <span class="sub">' + claims.length + '건</span></div>';
      if (!claims.length) body += '<p class="hint" style="margin:2px 0 6px">아직 청구 기록이 없어요.</p>';
      claims.forEach(function (c) { body += insClaimRow(c); });
      body += '<button type="button" class="btn ghost sm" data-act="insclaimadd" data-v="' + esc(sit.id) + '" style="margin-top:6px">＋ 청구 기록 추가</button>';
      body += '</div>';
      out.push(body);
      out.push('</div>');
    });
    return out.join('');
  }

  /* ---------- 화면 3: 그래프 ---------- */
  function insDonutHtml() {
    var pols = (S.insurance.policies || []).filter(function (p) { return !p.ended && p.payMode === 'monthly' && p.premium > 0; });
    var segs = [], total = 0;
    INS.MEMBERS.forEach(function (m) {
      var v = 0;
      pols.forEach(function (p) { if (p.owner === m.id) v += p.premium; });
      if (v > 0) { segs.push({ id: m.id, name: insMemberName(m.id), v: v, color: m.color || '#4E7A5C' }); total += v; }
    });
    var out = ['<div class="card ins-gcard"><h2>' + ic('pie', 15) + ' 가족별 월 보험료 비중 <span class="sub">' + (total ? Core.money(total) + '원' : '') + '</span></h2>'];
    if (!total) { out.push('<p class="hint">월 납입 보험료가 입력된 계약이 없어요.</p></div>'); return out.join(''); }
    var r = 40, C = 2 * Math.PI * r;
    out.push('<div class="ins-donut-wrap"><svg class="ins-donut" viewBox="0 0 120 120" role="img" aria-label="가족별 월 보험료 비중">');
    out.push('<circle cx="60" cy="60" r="' + r + '" fill="none" stroke="#F1ECE0" stroke-width="15"/>');
    var off = 0;
    segs.forEach(function (s) {
      var len = C * s.v / total;
      out.push('<circle cx="60" cy="60" r="' + r + '" fill="none" stroke="' + s.color + '" stroke-width="15" stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '" transform="rotate(-90 60 60)"/>');
      off += len;
    });
    out.push('<text x="60" y="56" text-anchor="middle" class="ins-dn-lb">월 보험료</text>');
    out.push('<text x="60" y="71" text-anchor="middle" class="ins-dn-val">' + esc(insWonShort(total)) + '</text>');
    out.push('</svg>');
    out.push('<div class="ins-dleg">' + segs.map(function (s) {
      return '<div class="ins-dleg-row"><i style="background:' + s.color + '"></i><span class="nm">' + esc(s.name) + '</span>' +
        '<span class="amt num">' + Core.money(s.v) + '원</span><span class="pct num">' + Math.round(s.v / total * 100) + '%</span></div>';
    }).join('') + '</div></div></div>');
    return out.join('');
  }
  function insNiceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var n = v / p;
    var steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (n <= steps[i]) return steps[i] * p;
    return 10 * p;
  }
  /* v57: 나이대별 보장 금액 변화 — 사람별 선택형.
     · 카드 안 가족 칩(p1~p4 표시 이름)으로 고른 사람의 활성 계약·특약만 합산합니다 (가족 4명 합산 금지).
     · 나이 축은 그 사람의 출생연도(insurance/births[owner]) 기준 — 현재 나이 ~ 마지막 보장 해(최대 100세).
     · x축 눈금은 10·20·25·50세 중 라벨끼리 겹치지 않는 간격(최소 36px)을 골라 그립니다. */
  function insStepWhoDefault() {
    var pols = ((S && S.insurance && S.insurance.policies) || []).filter(function (p) { return !p.ended; });
    if (pols.some(function (p) { return p.owner === 'p2'; }) || insBirthYear('p2')) return 'p2';
    for (var i = 0; i < INS.MEMBERS.length; i++) {
      var id = INS.MEMBERS[i].id;
      if (pols.some(function (p) { return p.owner === id; })) return id;
    }
    return 'p2';
  }
  function insStepWho() {
    var id = ui.insStepWho;
    if (id && INS.MEMBERS.some(function (m) { return m.id === id; })) return id;
    return insStepWhoDefault();
  }
  function insStepHtml() {
    var sel = insStepWho();
    var selName = insMemberName(sel);
    var active = (S.insurance.policies || []).filter(function (p) { return !p.ended && p.owner === sel; });
    var nowY = insTodayYear();
    var by = insBirthYear(sel);
    /* 최대 100세(출생연도를 모르면 올해+90년)까지 계산 → 마지막으로 보장이 남은 해의 다음 해(0이 되는 해)에서 자릅니다 */
    var capY = by ? by + 100 : nowY + 90;
    var vals = [], maxV = 0, i, y;
    for (y = nowY; y <= capY; y++) {
      var v = 0;
      active.forEach(function (p) { v += insPolicyAmtAt(p, y); });
      vals.push(v);
      if (v > maxV) maxV = v;
    }
    var lastPos = -1;
    for (i = 0; i < vals.length; i++) if (vals[i] > 0) lastPos = i;
    if (lastPos >= 0 && lastPos + 1 < vals.length) vals = vals.slice(0, lastPos + 2);
    var from = nowY, to = from + vals.length - 1;
    var out = ['<div class="card ins-gcard" id="insStepCard"><h2>' + ic('chart', 15) + ' 나이대별 보장 금액 변화 <span class="sub">' + (by ? esc(selName) + ' 나이 기준' : '올해 기준') + '</span></h2>'];
    out.push('<div class="ins-chips ins-stepwho">' + INS.MEMBERS.map(function (m) {
      var on = sel === m.id;
      return '<button type="button" class="chip mini' + (on ? ' on' : '') + '" data-act="insstepwho" data-v="' + m.id + '" aria-pressed="' + on + '">' + esc(insMember(m.id).name) + '</button>';
    }).join('') + '</div>');
    if (!maxV) {
      out.push('<p class="hint">' + esc(selName) + '에게 보장 금액이 입력된 계약이 없어요. 계약 편집에서 사망·진단비·수술비 금액을 넣어 주면 여기에 보여요.</p></div>');
      return out.join('');
    }
    var W = 330, H = 176, L = 44, R = 10, T = 14, B = 28;
    var pw = W - L - R, ph = H - T - B;
    var nM = insNiceMax(maxV);
    var span = vals.length - 1;
    function X(idx) { return L + (span > 0 ? idx / span : 0) * pw; }
    function Y(val) { return T + ph * (1 - val / nM); }
    out.push('<svg class="ins-step" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="나이대별 보장 금액 변화">');
    [0, 0.5, 1].forEach(function (t) {
      var gy = Y(nM * t);
      out.push('<line x1="' + L + '" y1="' + gy.toFixed(1) + '" x2="' + (W - R) + '" y2="' + gy.toFixed(1) + '" stroke="#E9E3D5" stroke-width="1" stroke-dasharray="' + (t === 0 ? '0' : '3 3') + '"/>');
      out.push('<text x="' + (L - 5) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" class="ins-step-ax">' + esc(insWonShort(nM * t)) + '</text>');
    });
    var d = 'M' + X(0).toFixed(1) + ',' + Y(vals[0]).toFixed(1);
    for (i = 1; i < vals.length; i++) d += ' H' + X(i).toFixed(1) + ' V' + Y(vals[i]).toFixed(1);
    var area = d + ' L' + X(vals.length - 1).toFixed(1) + ',' + Y(0).toFixed(1) + ' L' + X(0).toFixed(1) + ',' + Y(0).toFixed(1) + ' Z';
    out.push('<path d="' + area + '" fill="rgba(78,122,92,.13)" stroke="none"/>');
    out.push('<path d="' + d + '" fill="none" stroke="#2F5741" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');
    /* x축 눈금 — 선택한 사람의 나이 기준. 간격이 좁으면 20·25·50세로 넓혀 라벨이 겹치지 않게 (최소 36px) */
    var ticks = [];
    var MIN_TICK_PX = 36;
    var pxYr = span > 0 ? pw / span : 0;
    var stepChoices = [10, 20, 25, 50], step = stepChoices[0], si;
    for (si = 0; si < stepChoices.length; si++) { step = stepChoices[si]; if (pxYr * step >= MIN_TICK_PX) break; }
    var fromAge = by ? from - by : from, toAge = by ? to - by : to;
    var firstTick = Math.ceil(fromAge / step) * step;
    for (var tv = firstTick; tv <= toAge + 0.001; tv += step) {
      ticks.push({ i: Math.round(tv - fromAge), t: by ? (Math.round(tv) + '세') : String(Math.round(tv)) });
    }
    if (!ticks.length || ticks[ticks.length - 1].i !== span) {
      if (ticks.length && (span - ticks[ticks.length - 1].i) * pxYr < MIN_TICK_PX) ticks.pop();
      ticks.push({ i: span, t: by ? (toAge + '세') : String(to) });
    }
    ticks.forEach(function (tk) {
      var tx = X(tk.i);
      var anchor = 'middle';
      if (tx < L + 14) anchor = 'start';
      else if (tx > W - R - 14) anchor = 'end';
      out.push('<text x="' + tx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="' + anchor + '" class="ins-step-ax">' + esc(tk.t) + '</text>');
    });
    out.push('<text x="' + (L + 2) + '" y="' + (T + 9) + '" class="ins-step-now">지금 ' + esc(insWonShort(vals[0])) + '</text>');
    out.push('</svg>');
    /* 보장이 줄어드는 해 — 선택한 사람의 계약·특약 만기 기준 */
    var drops = [];
    for (i = 1; i < vals.length; i++) if (vals[i] < vals[i - 1]) drops.push({ y: from + i, from: vals[i - 1], to: vals[i] });
    if (drops.length) {
      out.push('<div class="ins-drops"><div class="ins-drops-t">보장이 줄어드는 구간</div>' + drops.slice(0, 4).map(function (dr) {
        return '<div class="ins-drop"><span class="yr num">' + dr.y + '년' + (by ? ' (' + (dr.y - by) + '세)' : '') + '</span>' +
          '<span class="ch">' + esc(insWonShort(dr.from)) + ' → ' + esc(insWonShort(dr.to)) + '</span>' +
          '<b class="minus num">−' + esc(insWonShort(dr.from - dr.to)) + '</b></div>';
      }).join('') + (drops.length > 4 ? '<div class="tiny muted">외 ' + (drops.length - 4) + '구간</div>' : '') + '</div>');
    } else {
      out.push('<div class="ins-drops"><div class="ins-drops-t">보장이 줄어드는 구간</div><div class="tiny muted">계약·특약 만기로 줄어드는 구간이 없어요.</div></div>');
    }
    out.push('<p class="hint" style="margin:6px 0 0">' + esc(selName) + ' 계약의 정액 보장(사망·진단·수술·입원일당) 갈래별 최대 금액 합계예요. 실손·배상책임은 뺐어요. 계약이나 특약이 끝나는 해에 뚝 떨어져요.</p>');
    out.push('</div>');
    return out.join('');
  }
  function insDiagCompareHtml() {
    var active = (S.insurance.policies || []).filter(function (p) { return !p.ended; });
    var who = ui.insGraphWho || 'all';
    if (who !== 'all' && !INS.MEMBERS.some(function (m) { return m.id === who; })) who = 'all';
    var list = who === 'all' ? active : active.filter(function (p) { return p.owner === who; });
    var kinds = [['cancer', '암'], ['brain', '뇌'], ['heart', '심장']];
    var vals = kinds.map(function (k) { var s = 0; list.forEach(function (p) { s += insDiagAmt(p, k[0]); }); return s; });
    var maxV = Math.max.apply(null, vals.concat([1]));
    var out = ['<div class="card ins-gcard"><h2>' + ic('heartpulse', 15) + ' 진단비 보장 비교 <span class="sub">암 · 뇌 · 심장</span></h2>'];
    out.push('<div class="ins-chips">' + [{ id: 'all', name: '전체' }].concat(INS.MEMBERS.map(function (m) { return { id: m.id, name: insMember(m.id).name }; })).map(function (w) {
      var on = who === w.id;
      return '<button type="button" class="chip mini' + (on ? ' on' : '') + '" data-act="insgraphwho" data-v="' + w.id + '" aria-pressed="' + on + '">' + esc(w.name) + '</button>';
    }).join('') + '</div>');
    if (!Math.max.apply(null, vals)) {
      out.push('<p class="hint">' + (who === 'all' ? '등록된 계약에' : esc(insMemberName(who)) + '에게 등록된 계약에') + ' 진단비 보장(암·뇌·심장)이 없어요.</p></div>');
      return out.join('');
    }
    out.push('<div class="ins-bars">');
    kinds.forEach(function (k, i) {
      var pct = Math.round(vals[i] / maxV * 100);
      out.push('<div class="ins-bar-row"><span class="ins-bar-lb">' + k[1] + '</span>' +
        '<span class="ins-bar-track"><i class="ins-bar-fill k' + i + '" style="width:' + (vals[i] ? Math.max(pct, 4) : 0) + '%"></i></span>' +
        '<span class="ins-bar-val num">' + (vals[i] ? insWon(vals[i]) : '0원') + '</span></div>');
    });
    out.push('</div>');
    out.push('<p class="hint" style="margin:6px 0 0">계약마다 진단비를 더한 금액이에요. 같은 진단비가 여러 계약에 있으면 겹침으로 볼 수 있어요.</p></div>');
    return out.join('');
  }
  function insTimelineHtml() {
    var active = (S.insurance.policies || []).filter(function (p) { return !p.ended && p.payMode === 'monthly'; });
    var rows = [];
    active.forEach(function (p) {
      var pr = insProgress(p);
      if (!pr) return;
      var s = insMonthIdx(p.startAt);
      if (s == null) return;
      /* 완납 시점 = 시작 달 + 총 납입 횟수 (20년납 2007-05 시작 → 2027-05 완납) */
      rows.push({ p: p, pr: pr, s: s, e: s + pr.total });
    });
    var out = ['<div class="card ins-gcard"><h2>' + ic('clock', 15) + ' 납입 완료 시점 타임라인 <span class="sub">월납 계약</span></h2>'];
    if (!rows.length) { out.push('<p class="hint">월납 계약이 없어요.</p></div>'); return out.join(''); }
    rows.sort(function (a, b) { return a.e - b.e; });
    var minS = rows[0].s, maxE = rows[0].e;
    rows.forEach(function (r) { if (r.s < minS) minS = r.s; if (r.e > maxE) maxE = r.e; });
    var span = Math.max(1, maxE - minS);
    out.push('<div class="ins-tls">');
    rows.forEach(function (r) {
      var left = (r.s - minS) / span * 100, width = Math.max(r.pr.total / span * 100, 5);
      var done = r.pr.cur >= r.pr.total;
      /* v60: 행을 누르면 그래프 탭·스크롤은 그대로 둔 채 그 계약 상세 시트를 엽니다 · 제목 앞에 가족 이름표(개인 DB 이름) */
      var ownNm = insMember(r.p.owner).name;
      out.push('<button type="button" class="ins-tl-row" data-act="insdetail" data-v="' + esc(r.p.id) + '" aria-label="' + esc(ownNm + ' ' + (r.p.carrier || '') + ' ' + (r.p.name || '') + ' 상세 보기') + '">' +
        '<span class="ins-tl-body">' +
        '<span class="ins-tl-top"><span class="nm"><span class="ins-b owner ow">' + esc(ownNm) + '</span>' + esc(r.p.carrier) + ' ' + esc(r.p.name) + '</span>' +
        '<span class="st num">' + (done ? '납입 완료' : '남은 ' + Core.money(r.pr.total - r.pr.cur) + '회') + '</span></span>' +
        '<span class="ins-tl-track"><span class="ins-tl-bar" style="left:' + left.toFixed(1) + '%;width:' + width.toFixed(1) + '%"><i style="width:' + r.pr.pct + '%"></i></span></span>' +
        '<span class="ins-tl-sub"><span>' + r.pr.total + '회 중 ' + r.pr.cur + '회 납입</span><span>완납 ' + insIdxYm(r.e) + '</span></span>' +
        '</span>' +
        '<span class="ins-tl-chev" aria-hidden="true">›</span></button>');
    });
    out.push('</div>');
    out.push('<div class="ins-tl-axis"><span>' + insIdxYm(minS) + '</span><span>' + insIdxYm(maxE) + '</span></div>');
    out.push('<p class="hint" style="margin:6px 0 0">막대 전체가 납입 기간, 진한 부분이 지금까지 낸 기간이에요. 막대가 끝나면 완납!</p></div>');
    return out.join('');
  }
  function insRadarHtml() {
    var I = S.insurance, out = [];
    var who = ui.insRadarWho || 'avg';
    if (who !== 'avg' && !INS.MEMBERS.some(function (m) { return m.id === who; })) who = 'avg';
    var vals = insRadarScores(who);
    var avgVals = INS.AXES.map(function (ax) { return insAvg(ax); });
    var whoName = who === 'avg' ? '우리집 평균' : insMemberName(who);
    out.push('<div class="card ins-radarc"><h2>' + ic('shield', 15) + ' 우리집 보장 진단 <span class="sub">' + esc(who === 'avg' ? '가족 4명 평균' : whoName) + '</span></h2>' +
      '<p class="hint" style="margin:0 0 8px">부족한 보장은 채우고 중복은 줄여요. 점수는 계약·보장 내용을 보고 직접 조절할 수 있어요.</p>' +
      '<div class="ins-chips">' + [{ id: 'avg', name: '우리집 평균' }].concat(INS.MEMBERS.map(function (m) { return { id: m.id, name: insMember(m.id).name }; })).map(function (w) {
        var on = who === w.id;
        return '<button type="button" class="chip mini' + (on ? ' on' : '') + '" data-act="insradarwho" data-v="' + w.id + '" aria-pressed="' + on + '">' + esc(w.name) + '</button>';
      }).join('') + '</div>' +
      insRadarSvg(vals, avgVals, who !== 'avg') +
      '<div class="ins-legend">' +
      '<span><i class="ins-lg solid"></i>' + esc(whoName) + '</span>' +
      (who !== 'avg' ? '<span><i class="ins-lg dashed"></i>우리집 평균</span>' : '') +
      '</div></div>');
    out.push('<div class="card ins-radarrows"><h2>' + ic('target', 15) + ' 항목별 점수 <span class="sub">0~100점</span></h2>');
    INS.AXES.forEach(function (ax, i) {
      var v = vals[i];
      var memo = who === 'avg' ? '' : ((((I.radar || {})[who] || {}).memo || {})[ax.k] || '');
      out.push('<div class="ins-rrow"><div class="ins-rrow-l1"><span class="nm">' + esc(ax.name) + '</span><span class="sc num">' + v + '점</span></div>' +
        '<div class="bar sm"><i style="width:' + v + '%"></i></div>' +
        (memo ? '<div class="ins-rrow-memo">' + esc(memo) + '</div>' : '') + '</div>');
    });
    if (who === 'avg') out.push('<p class="hint">가족을 고르면 점수와 항목별 메모를 직접 고칠 수 있어요.</p>');
    else out.push('<button type="button" class="btn ghost sm" data-act="insradaredit" style="margin-top:10px">' + ic('pencil', 13) + ' 점수·메모 편집</button>');
    out.push('</div>');
    return out.join('');
  }
  function insGraphHtml() {
    /* v60: 그래프 탭은 실제 데이터 기반 4종만 (가족별 월 보험료 비중·나이대별 보장 금액 변화·진단비 보장 비교·납입 완료 시점 타임라인).
       '우리집 보장 진단'(6각 레이더)·'항목별 점수' 카드는 은혜님 요청(12-31)으로 화면에서 빼 둡니다.
       insurance/radar 데이터는 그대로 두고 insRadarHtml() 함수도 남겨 두어 나중에 다시 쓸 수 있게 합니다. */
    var out = [];
    out.push(insDonutHtml());
    out.push(insStepHtml());
    out.push(insDiagCompareHtml());
    out.push(insTimelineHtml());
    return out.join('');
  }

  /* v60: 그래프 '납입 완료 시점 타임라인' 행 → 계약 상세 시트(모달)
     · 그래프 탭과 스크롤 위치는 그대로 두고 시트만 띄웁니다(보험 홈으로 옮기지 않음)
     · history 칸을 하나 쌓아 두어 폰 뒤로가기(popstate)로 이 시트만 닫히고 그래프 그 자리로 돌아옵니다
     · 닫기 버튼으로 닫아도 쌓은 칸을 되돌려(history.back) 기록이 남지 않게 합니다 */
  var insSheetPopping = false;   /* popstate가 시트를 닫는 중인지(닫기 버튼으로 닫는 것과 구분) */
  function insDetailSheet(p) {
    if (!p) return null;
    var pr = insProgress(p);
    var body = '<div class="ins ins-dsheet">' +
      '<div class="ins-dsheet-top"><div class="ins-dsheet-badges">' + insPolBadges(p) + '</div>' +
      (pr ? '<div class="ins-prog"><span class="bar"><i style="width:' + pr.pct + '%"></i></span><span class="lb num">' + pr.cur + '/' + pr.total + '회 납입</span></div>' : '') +
      '</div>' +
      insPolBodyHtml(p, true) +
      '<div class="ins-dsheet-foot"><div class="btnrow">' +
      '<button type="button" class="btn ghost" data-close="1">닫기</button>' +
      '<button type="button" class="btn" data-act="insdhome" data-v="' + esc(p.id) + '">보험 홈에서 편집</button>' +
      '</div></div></div>';
    var w = sheet(((p.carrier ? p.carrier + ' ' : '') + (p.name || '보험 상세')).trim(), body);
    w.insSheetId = p.id;
    var pushed = false;
    if (HIST_ON && window.history && history.pushState) {
      try {
        var st = histSnap();
        st.insSheet = p.id;
        history.pushState(st, '');
        pushed = true;
      } catch (e) {}
    }
    var rawClose = w.close;
    var backPending = false;
    w.close = function () {
      if (w._insClosed) return;
      if (insSheetPopping) { w._insClosed = true; rawClose(); return; }
      if (backPending) return;
      /* 닫기 버튼·배경 탭: 쌓아 둔 칸이 아직 맨 위면 back()으로 되돌리고 popstate가 닫게 합니다 */
      if (pushed && histState() && histState().insSheet === p.id) {
        backPending = true;
        try { history.back(); } catch (e) { backPending = false; w._insClosed = true; rawClose(); }
        setTimeout(function () { if (!w._insClosed) { w._insClosed = true; rawClose(); } }, 400);
        return;
      }
      w._insClosed = true;
      rawClose();
    };
    return w;
  }

  function viewInsurance() {
    var sub = ui.insSub || 'home';
    if (['home', 'check', 'graph'].indexOf(sub) < 0) sub = 'home';
    var tabs = [['home', '보험 홈'], ['check', '긴급·점검'], ['graph', '그래프']];
    var out = ['<div class="ins">'];
    out.push('<div class="ins-tabs" role="tablist">' + tabs.map(function (t) {
      var on = sub === t[0];
      return '<button type="button" role="tab" class="ins-tab' + (on ? ' on' : '') + '" data-act="inssub" data-v="' + t[0] + '" aria-selected="' + on + '">' + esc(t[1]) + '</button>';
    }).join('') + '</div>');
    if (sub === 'check') out.push(insCheckHtml());
    else if (sub === 'graph') out.push(insGraphHtml());
    else out.push(insHomeHtml());
    out.push('</div>');
    return out.join('');
  }

  /* ---------- 보험 추가·수정 시트 (v54 — 모든 항목 입력·편집) ---------- */
  function insSheetPick(el, key, multi) {
    var w = el && el.closest ? el.closest('.sheetwrap') : null;
    if (!w || !w.insD) return;
    var v = el.getAttribute('data-v');
    if (multi) w.insD[key] = (w.insD[key] === v) ? '' : v;
    else w.insD[key] = v;
    var group = el.parentNode;
    Array.prototype.forEach.call(group.querySelectorAll('.chip'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-v') === w.insD[key]);
    });
  }
  /* 켜고 끄는 칩(미납·실효 위험·실손·중도인출) */
  function insSheetBool(el, key) {
    var w = el && el.closest ? el.closest('.sheetwrap') : null;
    if (!w || !w.insD) return;
    w.insD[key] = !w.insD[key];
    el.classList.toggle('on', !!w.insD[key]);
    el.setAttribute('aria-pressed', String(!!w.insD[key]));
  }
  /* 갱신형/비갱신형 — 하나만 켜지고, 다시 누르면 꺼짐 */
  function insSheetRenew(el, val) {
    var w = el && el.closest ? el.closest('.sheetwrap') : null;
    if (!w || !w.insD) return;
    w.insD.renewType = (w.insD.renewType === val) ? '' : val;
    var group = el.parentNode;
    Array.prototype.forEach.call(group.querySelectorAll('.chip'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-v') === w.insD.renewType);
    });
  }
  function insRiderEditRow(r) {
    r = r || {};
    return '<div class="ins-rr" data-rid="' + esc(r.id || '') + '">' +
      '<input type="text" class="rr-name" placeholder="특약명 (예: 뇌혈관질환 진단)" value="' + esc(r.name || '') + '">' +
      '<div class="rr-l2"><input type="text" inputmode="numeric" data-comma class="rr-amt" placeholder="보장금액(원)" value="' + amtValue(r.amount) + '">' +
      '<input type="date" class="rr-end" value="' + esc(r.endAt || '') + '" aria-label="특약 만기·갱신일"></div>' +
      '<div class="rr-l3"><button type="button" class="chip mini rr-renew' + (r.renew ? ' on' : '') + '" data-act="insfrbit" aria-pressed="' + (!!r.renew) + '">갱신형</button>' +
      '<button type="button" class="mini del" data-act="insrdel">삭제</button></div></div>';
  }
  function openInsSheet(p, prefill) {
    var editing = !!p;
    var d = p ? Object.assign({}, p) : Object.assign({
      id: '', carrier: '', name: '', owner: 'p1', cat: '실손', type: '보장', premium: 0,
      payMode: 'monthly', payDay: '', payTotal: 0, startAt: '', endAt: '', coverage: '',
      statusNote: '', phone: '', link: '', fixedId: '', reviewTag: '', reviewMemo: '', memo: '',
      policyNo: '', contractor: '', beneficiary: '', surrenderValue: 0, totalPaid: 0,
      bankName: '', unpaid: false, lapseRisk: false,
      deathAmt: 0, cancerAmt: 0, brainAmt: 0, heartAmt: 0, surgeryAmt: 0, hospitalAmt: 0, benefitAmt: 0,
      lossCover: false, lossDeductible: '', renewType: '', coverageStart: '', waitingNote: '',
      riders: [], pensionAge: 0, pensionAmount: 0, withdrawOk: false, autoExpiry: '', driverCoverage: '',
      homeLiability: '', dentalCareNote: '', loanBalance: 0, loanRate: 0,
      agentName: '', agentPhone: '', csPhone: '', disclosures: '', ended: false
    }, prefill || {});
    if (INS.CATS.indexOf(d.cat) < 0) d.cat = insCat(d.cat);
    var dayOpts = '<option value="">없음</option>';
    for (var i = 1; i <= 31; i++) dayOpts += '<option value="' + i + '"' + (String(d.payDay) === String(i) ? ' selected' : '') + '>매월 ' + i + '일</option>';
    var fxOpts = '<option value="">연결 안 함</option>' + ((S.fixed || []).filter(function (f) { return !f.ex; }).map(function (f) {
      return '<option value="' + esc(f.id) + '"' + (d.fixedId === f.id ? ' selected' : '') + '>' +
        esc(f.item || '이름 없음') + (f.day ? ' · 매월 ' + esc(f.day) + '일' : ' · 결제일 미입력') + ' · ' + Core.money(f.amount) + '원</option>';
    }).join(''));
    function tf(id, label, val, ph, mode) {
      return '<div class="field"><label>' + label + '</label><input type="' + (mode === 'date' ? 'date' : 'text') + '"' +
        (mode === 'num' ? ' inputmode="numeric" data-comma' : '') + (mode === 'tel' ? ' inputmode="tel"' : '') +
        ' id="' + id + '" value="' + (mode === 'num' ? amtValue(val) : esc(val || '')) + '" placeholder="' + esc(ph || '') + '"></div>';
    }
    function ta(id, label, val, ph, rows) {
      return '<div class="field"><label>' + label + '</label><textarea id="' + id + '" rows="' + (rows || 2) + '" placeholder="' + esc(ph || '') + '">' + esc(val || '') + '</textarea></div>';
    }
    var typeOpen = (d.cat === '연금/저축' || d.cat === '자동차/운전자' || d.cat === '집/화재' || d.cat === '치아/간병' ||
      d.pensionAge || d.pensionAmount || d.withdrawOk || d.autoExpiry || d.driverCoverage || d.homeLiability || d.dentalCareNote) ? ' open' : '';
    var html =
      '<div class="ins-fsec">기본 정보</div>' +
      tf('insCarrier', '보험사', d.carrier, '예: ○○화재') +
      tf('insName', '상품명', d.name, '예: 무배당 실손의료비보험') +
      '<div class="field"><label>피보험자 (가족)</label><div class="chips">' + INS.MEMBERS.map(function (m) {
        return '<button type="button" class="chip' + (d.owner === m.id ? ' on' : '') + '" data-act="insfowner" data-v="' + m.id + '">' + esc(insMember(m.id).name) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label>카테고리</label><div class="chips">' + INS.CATS.map(function (c) {
        return '<button type="button" class="chip' + (d.cat === c ? ' on' : '') + '" data-act="insfcat" data-v="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label>유형</label><div class="chips">' + ['보장', '저축'].map(function (t) {
        return '<button type="button" class="chip' + (d.type === t ? ' on' : '') + '" data-act="insftype" data-v="' + t + '">' + t + '</button>';
      }).join('') + '</div></div>' +
      tf('insPolicyNo', '증권번호', d.policyNo, '증권에 적힌 번호') +
      '<div class="field ins-2col"><div><label>계약자</label><input type="text" id="insContractor" value="' + esc(d.contractor) + '" placeholder="예: 본인"></div>' +
      '<div><label>수익자</label><input type="text" id="insBeneficiary" value="' + esc(d.beneficiary) + '" placeholder="예: 법정상속인"></div></div>' +
      '<div class="field ins-2col"><div><label>가입일</label><input type="date" id="insStart" value="' + esc(d.startAt) + '"></div><div><label>만기일</label><input type="date" id="insEnd" value="' + esc(d.endAt) + '"></div></div>' +
      '<div class="field ins-2col"><div><label>월 보험료 (원)</label><input type="text" inputmode="numeric" data-comma id="insPremium" value="' + amtValue(d.premium) + '" placeholder="0"></div>' +
      '<div><label>총 납입 횟수</label><input type="number" inputmode="numeric" id="insPayTotal" value="' + (d.payTotal > 0 ? d.payTotal : '') + '" placeholder="20년납=240"></div></div>' +
      '<div class="field ins-2col"><div><label>총 납입액 (원) <span class="tiny muted">비우면 자동</span></label><input type="text" inputmode="numeric" data-comma id="insTotalPaid" value="' + amtValue(d.totalPaid) + '" placeholder="자동 계산"></div>' +
      '<div><label>해지환급금 (원)</label><input type="text" inputmode="numeric" data-comma id="insSurrender" value="' + amtValue(d.surrenderValue) + '" placeholder="0"></div></div>' +

      '<div class="ins-fsec">납입 정보</div>' +
      '<div class="field"><label>납입 방식</label><div class="chips">' + INS.PAYMODES.map(function (pm) {
        return '<button type="button" class="chip' + (d.payMode === pm.k ? ' on' : '') + '" data-act="insfpay" data-v="' + pm.k + '">' + esc(pm.label) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label>자동이체일</label><select id="insPayDay">' + dayOpts + '</select></div>' +
      tf('insBank', '납입 계좌 은행명만', d.bankName, '예: ○○은행 (계좌번호는 적지 마세요)') +
      '<div class="field"><label>미납 · 실효 위험 <span class="tiny muted">(해당되면 눌러 주세요)</span></label><div class="chips">' +
      '<button type="button" class="chip ins-flag' + (d.unpaid ? ' on' : '') + '" data-act="insfbool" data-v="unpaid" aria-pressed="' + (!!d.unpaid) + '">미납 있음</button>' +
      '<button type="button" class="chip ins-flag' + (d.lapseRisk ? ' on' : '') + '" data-act="insfbool" data-v="lapseRisk" aria-pressed="' + (!!d.lapseRisk) + '">실효 위험</button>' +
      '</div></div>' +
      '<div class="field"><label>고정비 연결 <span class="tiny muted">· 가계부 고정비와 겹쳐도 두 번 더해지지 않아요</span></label><select id="insFixed">' + fxOpts + '</select></div>' +

      '<div class="ins-fsec">보장 내용</div>' +
      '<div class="field ins-2col"><div><label>사망 (원)</label><input type="text" inputmode="numeric" data-comma id="insDeath" value="' + amtValue(d.deathAmt) + '" placeholder="0"></div>' +
      '<div><label>암 진단비 (원)</label><input type="text" inputmode="numeric" data-comma id="insCancer" value="' + amtValue(d.cancerAmt) + '" placeholder="0"></div></div>' +
      '<div class="field ins-2col"><div><label>뇌 진단비 (원)</label><input type="text" inputmode="numeric" data-comma id="insBrain" value="' + amtValue(d.brainAmt) + '" placeholder="0"></div>' +
      '<div><label>심장 진단비 (원)</label><input type="text" inputmode="numeric" data-comma id="insHeart" value="' + amtValue(d.heartAmt) + '" placeholder="0"></div></div>' +
      '<div class="field ins-2col"><div><label>수술비 (원)</label><input type="text" inputmode="numeric" data-comma id="insSurgery" value="' + amtValue(d.surgeryAmt) + '" placeholder="0"></div>' +
      '<div><label>입원일당 (원)</label><input type="text" inputmode="numeric" data-comma id="insHospital" value="' + amtValue(d.hospitalAmt) + '" placeholder="0"></div></div>' +
      tf('insBenefit', '기타 정액 (원)', d.benefitAmt, '독감·용종 같은 정액 진단 (숫자만)', 'num') +
      '<div class="field"><label>실손 여부</label><div class="chips">' +
      '<button type="button" class="chip ins-flag' + (d.lossCover ? ' on' : '') + '" data-act="insfbool" data-v="lossCover" aria-pressed="' + (!!d.lossCover) + '">실손 가입</button></div></div>' +
      tf('insLossDeduct', '실손 자기부담금', d.lossDeductible, '예: 통원 10만 공제 5천원') +
      '<div class="field"><label>갱신형 여부</label><div class="chips">' + INS.RENEW_TYPES.map(function (t) {
        return '<button type="button" class="chip' + (d.renewType === t ? ' on' : '') + '" data-act="insfrenew" data-v="' + t + '">' + t + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field ins-2col"><div><label>보장 시작일</label><input type="date" id="insCoverStart" value="' + esc(d.coverageStart) + '"></div>' +
      '<div><label>고객센터 번호</label><input type="text" inputmode="tel" id="insCsPhone" value="' + esc(d.csPhone) + '" placeholder="예: 1600-0000"></div></div>' +
      ta('insWaiting', '면책·감액 기간', d.waitingNote, '예: 뇌·심장 90일 이내 10%·1년 미만 50% / 질병수술 1년 미만 50%', 2) +
      ta('insCoverage', '핵심 보장 (한 줄 요약)', d.coverage, '예: ○○ 진단 정액 100,000원', 3) +

      '<div class="ins-fsec">특약 목록 <span class="tiny muted">· 이름·보장금액·만기·갱신형</span></div>' +
      '<div id="insRiders" class="ins-rrbox">' + (d.riders || []).map(insRiderEditRow).join('') + '</div>' +
      '<button type="button" class="btn ghost sm" data-act="insradd" style="margin-top:4px">＋ 특약 추가</button>' +

      '<details class="ins-fold"' + typeOpen + '><summary>유형별 특화 정보 — 연금 · 자동차 · 집 · 치아/간병</summary>' +
      '<div class="ins-fsub">연금·저축</div>' +
      '<div class="field ins-2col"><div><label>연금 개시 나이 (세)</label><input type="number" inputmode="numeric" id="insPensionAge" value="' + (d.pensionAge > 0 ? d.pensionAge : '') + '" placeholder="예: 60"></div>' +
      '<div><label>예상 연금액 (원)</label><input type="text" inputmode="numeric" data-comma id="insPensionAmt" value="' + amtValue(d.pensionAmount) + '" placeholder="0"></div></div>' +
      '<div class="field"><label>중도인출</label><div class="chips"><button type="button" class="chip ins-flag' + (d.withdrawOk ? ' on' : '') + '" data-act="insfbool" data-v="withdrawOk" aria-pressed="' + (!!d.withdrawOk) + '">중도인출 가능</button></div></div>' +
      '<div class="ins-fsub">자동차·운전자</div>' +
      '<div class="field"><label>자동차보험 만기일</label><input type="date" id="insAutoExpiry" value="' + esc(d.autoExpiry) + '"></div>' +
      ta('insDriverCov', '운전자보험 보장 (벌금·합의금)', d.driverCoverage, '예: 벌금 3천만 · 합의금 1억', 2) +
      '<div class="ins-fsub">집·화재 · 치아·간병</div>' +
      ta('insHomeLiab', '화재·주택종합·일상생활배상책임', d.homeLiability, '예: 일상생활배상책임 1억원 (자기부담 2만원)', 2) +
      ta('insDental', '치아·간병·치매 관련 보장 메모', d.dentalCareNote, '예: 임플란트 1개당 100만원 · 간병인 1일 8만원', 2) +
      '</details>' +

      '<div class="ins-fsec">보험계약대출 · 담당 설계사</div>' +
      '<div class="field ins-2col"><div><label>대출 잔액 (원)</label><input type="text" inputmode="numeric" data-comma id="insLoanBal" value="' + amtValue(d.loanBalance) + '" placeholder="0"></div>' +
      '<div><label>대출 이자율 (%)</label><input type="text" inputmode="decimal" id="insLoanRate" value="' + (d.loanRate > 0 ? d.loanRate : '') + '" placeholder="예: 6.5"></div></div>' +
      '<div class="field ins-2col"><div><label>설계사 이름</label><input type="text" id="insAgentName" value="' + esc(d.agentName) + '" placeholder="예: ○○○ (△△지점)"></div>' +
      '<div><label>설계사 연락처</label><input type="text" inputmode="tel" id="insAgentPhone" value="' + esc(d.agentPhone) + '" placeholder="예: 010-0000-0000"></div></div>' +

      '<div class="ins-fsec">기타 · 고지 사항</div>' +
      tf('insStatus', '상태 메모', d.statusNote, '예: 청구 확인 필요') +
      tf('insLink', '청구 앱/웹 주소', d.link, 'https://…') +
      ta('insDisclosures', '고지 사항 (가입 시 알린 병력·분쟁 방지 메모)', d.disclosures, '예: 가입 당시 직업 고지 내용 · 추후 청구 분쟁 방지용 (비공개 저장)', 2) +
      '<div class="field"><label>검토 태그</label><div class="chips">' + INS.REVIEW_TAGS.map(function (t) {
        return '<button type="button" class="chip' + (d.reviewTag === t ? ' on' : '') + '" data-act="insfrtag" data-v="' + esc(t) + '">' + esc(t) + '</button>';
      }).join('') + '</div></div>' +
      ta('insMemo', '검토 메모', d.reviewMemo, '예: 유사 보장 겹침 · 갱신 때 비교', 2) +
      (d.memo ? '<p class="hint">메모: ' + esc(d.memo) + '</p>' : '') +
      '<div class="btnrow">' + (editing ? '<button type="button" class="btn danger" data-act="insdel">삭제</button>' : '') +
      '<button type="button" class="btn ghost" data-close="1">취소</button><button type="button" class="btn" data-act="inssave">저장</button></div>';
    var w = sheet(editing ? '보험 수정' : '보험 추가', html);
    w.insD = d;
  }

  /* ---------- 청구 기록 시트 ---------- */
  function openClaimSheet(sitId, c, opts) {
    var editing = !!c;
    opts = opts || {};
    var d = c ? Object.assign({}, c) : { id: '', sitId: sitId || '', policyId: opts.policyId || '', date: Core.todayStr(), place: '', policy: opts.policyName || '', amount: 0, status: '확인필요', paid: 0, memo: '' };
    if (!d.status || INS.CLAIM_STATUS.indexOf(d.status) < 0) d.status = '확인필요';
    var pols = (S.insurance.policies || []).filter(function (p) { return !p.ended; }).map(function (p) { return p.name; }).filter(Boolean);
    var html =
      '<div class="field"><label>날짜 (진료일)</label><input type="date" id="clmDate" value="' + esc(d.date) + '"></div>' +
      '<div class="field"><label>병원·사유</label><input type="text" id="clmPlace" value="' + esc(d.place) + '" placeholder="예: ○○소아과 외래"></div>' +
      '<div class="field"><label>보험명</label><input type="text" id="clmPolicy" list="clmPols" value="' + esc(d.policy) + '" placeholder="청구할 보험"><datalist id="clmPols">' + pols.map(function (n) { return '<option value="' + esc(n) + '"></option>'; }).join('') + '</datalist></div>' +
      '<div class="field"><label>청구금액 (원)</label><input type="text" inputmode="numeric" data-comma id="clmAmt" value="' + amtValue(d.amount) + '" placeholder="0"></div>' +
      '<div class="field"><label>상태</label><div class="chips">' + INS.CLAIM_STATUS.map(function (st) {
        return '<button type="button" class="chip' + (d.status === st ? ' on' : '') + '" data-act="insfstat" data-v="' + esc(st) + '">' + esc(st) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label>입금액 (원)</label><input type="text" inputmode="numeric" data-comma id="clmPaid" value="' + amtValue(d.paid) + '" placeholder="0"></div>' +
      '<div class="field"><label>메모</label><input type="text" id="clmMemo" value="' + esc(d.memo) + '" placeholder="선택 사항"></div>' +
      '<p class="hint">청구 기한은 진료일부터 3년이에요.</p>' +
      '<div class="btnrow">' + (editing ? '<button type="button" class="btn danger" data-act="insclaimdel" data-v="' + esc(d.id) + '">삭제</button>' : '') +
      '<button type="button" class="btn ghost" data-close="1">취소</button><button type="button" class="btn" data-act="insclaimsave" data-v="' + esc(d.sitId || '') + '">저장</button></div>';
    var w = sheet(editing ? '청구 기록 수정' : '청구 기록 추가', html);
    w.insD = d;
  }
  /* 자동차보험 만기일 시트 */
  function openAutoSheet() {
    var a = (S.insurance && S.insurance.auto) || {};
    var html =
      '<p class="hint" style="margin-top:0">자동차보험 만기일을 넣어 두면 보험 홈 맨 위에 D-day를 세어 드려요.</p>' +
      '<div class="field"><label>만기일</label><input type="date" id="insAutoExp" value="' + esc(a.expiry || '') + '"></div>' +
      '<div class="field"><label>보험사 <span class="tiny muted">(선택)</span></label><input type="text" id="insAutoCar" value="' + esc(a.carrier || '') + '" placeholder="예: ○○화재"></div>' +
      '<div class="field"><label>상품명 <span class="tiny muted">(선택)</span></label><input type="text" id="insAutoName" value="' + esc(a.name || '') + '" placeholder="자동차보험"></div>' +
      '<div class="btnrow">' + (a.expiry ? '<button type="button" class="btn danger" data-act="insautoclear">지우기</button>' : '') +
      '<button type="button" class="btn ghost" data-close="1">취소</button><button type="button" class="btn" data-act="insautosave">저장</button></div>';
    var w = sheet('자동차보험 만기일', html);
    w.insD = {};
  }
  /* 인쇄·공유용 긴급 요약 시트 */
  function openInsPrintSheet() {
    var txt = insEmgText();
    var html = '<pre class="ins-pre" id="insPre">' + esc(txt) + '</pre>' +
      '<p class="hint">인쇄 창이 안 뜨면 복사해서 메모·카톡에 붙여 넣어 주세요.</p>' +
      '<div class="btnrow"><button type="button" class="btn ghost" data-act="insemgcopy">복사</button><button type="button" class="btn" data-act="insprint">인쇄하기</button></div>';
    var w = sheet('인쇄·공유용 긴급 요약', html);
    document.body.classList.add('printing-ins');
    var orig = w.close;
    w.close = function () { document.body.classList.remove('printing-ins'); orig(); };
    w.insD = {};
  }

  /* ---------- 보장 점수·메모 시트 ---------- */
  function openInsRadarSheet(mid) {
    var m = insMember(mid);
    var r = ((S.insurance.radar || {})[mid]) || {};
    var html = '<p class="hint" style="margin-top:0">' + esc(m.name) + '의 항목별 보장 점수(0~100)와 메모를 정해요.</p>';
    INS.AXES.forEach(function (ax) {
      var v = insScore(mid, ax);
      var memo = (r.memo || {})[ax.k] || '';
      html += '<div class="field ins-rng"><label>' + esc(ax.name) + ' <b id="rngv-' + ax.k + '" class="num">' + v + '</b>점</label>' +
        '<input type="range" min="0" max="100" step="5" id="rng-' + ax.k + '" value="' + v + '" oninput="var b=document.getElementById(\'rngv-' + ax.k + '\');if(b)b.textContent=this.value">' +
        '<input type="text" id="rm-' + ax.k + '" value="' + esc(memo) + '" placeholder="메모 (선택)"></div>';
    });
    html += '<div class="btnrow"><button type="button" class="btn ghost" data-close="1">취소</button><button type="button" class="btn" data-act="insradarsave" data-v="' + esc(mid) + '">저장</button></div>';
    sheet(m.name + ' 보장 점수', html);
  }
  /* ============================================================
     6. 시트(모달)
     ============================================================ */
  var sheetStack = [];
  function sheet(title, bodyHTML, opts) {
    opts = opts || {};
    var wrap = document.createElement('div');
    wrap.className = 'sheetwrap';
    wrap.innerHTML = '<div class="sheet"><div class="sheethead"><h3>' + esc(title) + '</h3>' +
      '<button class="x" data-close="1" aria-label="닫기">✕</button></div><div class="sheetbody">' + bodyHTML + '</div></div>';
    $('#sheetroot').appendChild(wrap);
    sheetStack.push(wrap);
    avTell();   /* 시트가 열렸으니 비서실 안에서도 뒤로가기로 닫을 수 있게 */
    requestAnimationFrame(function () { wrap.classList.add('on'); });
    wrap.close = function () {
      wrap.classList.remove('on');
      setTimeout(function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }, 200);
      sheetStack = sheetStack.filter(function (w) { return w !== wrap; });
      avTell();
    };
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap || e.target.getAttribute('data-close')) wrap.close();
    });
    wrap.body = wrap.querySelector('.sheetbody');
    return wrap;
  }

  function st_signVisible(kind) { return kind === '카드할인' || kind === '수입' || kind === '이체'; }

  /* 자주 쓰는 분류를 앞으로 — 한 손 입력에서 찾는 시간을 줄인다 */
  function recentFirst(names) {
    var cnt = {}, i;
    for (i = 0; i < names.length; i++) cnt[names[i]] = 0;
    var since = Core.addMonths(Core.ymOf(Core.todayStr()), -2);
    (S.tx || []).forEach(function (t) {
      if (cnt[t.cat] !== undefined && Core.ymOf(t.date) >= since) cnt[t.cat]++;
    });
    return names.map(function (n, idx) { return { n: n, c: cnt[n], i: idx }; })
      .sort(function (a, b) { return b.c - a.c || a.i - b.i; })
      .map(function (o) { return o.n; });
  }

  /* 다시 그릴 때 화면 위치를 지키고, 새로 펼친 카드가 화면 밖이면 살짝 움직여 줍니다.
     카드가 화면보다 길면(거래가 많은 날) 카드 제목부터 보이게 합니다. */
  function renderKeep(focusSel) {
    var y = window.pageYOffset || window.scrollY || 0;
    render();
    window.scrollTo(0, y);
    if (!focusSel) return;
    var box = $(focusSel);
    if (!box) return;
    var r = box.getBoundingClientRect(), limit = window.innerHeight - 76, top = 62;
    if (r.height > limit - top) {
      if (r.top < top || r.top > limit) window.scrollTo(0, Math.max(0, y + r.top - top));
      return;
    }
    if (r.bottom > limit) window.scrollTo(0, Math.max(0, y + (r.bottom - limit) + 10));
    else if (r.top < top) window.scrollTo(0, Math.max(0, y + r.top - top));
  }

  /* 필터(가족·카테고리·그래프 가족·상황)만 바꿔 다시 그릴 때는 보던 스크롤 자리를 그대로 지킵니다.
     (상단 서브탭 전환은 기존처럼 render()가 맨 위로 올립니다) */
  function renderKeepScroll() {
    var y = window.pageYOffset || window.scrollY || 0;
    render();
    window.scrollTo(0, y);
    scrollNextFrame(y);
  }

  /* ---------- 거래 입력 ---------- */
  function openTxSheet(tx, dateStr) {
    var editing = !!tx;
    var d = tx ? Object.assign({}, tx) : {
      date: dateStr || Core.todayStr(), kind: '지출', cat: '', item: '', amount: 0,
      method: (S.settings.methods[0] || ''), memo: ''
    };
    var amtStr = String(Math.abs(Core.num(d.amount)) || '');
    var neg = Core.num(d.amount) < 0;

    var html = '' +
      '<div class="field"><label>날짜</label><input type="date" id="fDate" value="' + esc(d.date) + '"></div>' +
      '<div class="field"><label>구분</label><div class="chips" id="fKind">' +
      Core.KINDS.map(function (k) {
        return '<button class="chip' + (d.kind === k ? ' on' : '') + '" data-act="kindpick" data-v="' + k + '">' + kindIcon(k, 13) + ' ' + k + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label id="catLabel">분류</label><div class="chips" id="fCat"></div>' +
      '<p class="hint" id="catHint"></p></div>' +
      '<div class="amountbox"><div class="top"><span>금액</span>' +
      '<button class="chip mini" data-act="signflip" id="signBtn" style="margin-left:auto;' + (st_signVisible(d.kind) ? '' : 'display:none') + '">' + (neg ? '− 마이너스' : '+ 플러스') + '</button></div>' +
      '<div class="expr num" id="amtExpr" aria-live="polite"></div>' +
      '<div class="val num" id="amtDisp">0<small>원</small></div>' +
      '<div class="quick"><button data-act="quick" data-v="10000">+1만</button><button data-act="quick" data-v="5000">+5천</button>' +
      '<button data-act="quick" data-v="1000">+1천</button><button data-act="quick" data-v="0">지움</button></div>' +
      '<div class="keypad">' +
      [['1', ''], ['2', ''], ['3', ''], ['←', 'del'],
       ['4', ''], ['5', ''], ['6', ''], ['+', 'op'],
       ['7', ''], ['8', ''], ['9', ''], ['−', 'op'],
       ['0', ''], ['00', ''], ['=', 'eq'], ['C', 'del']].map(function (k) {
        return '<button class="' + k[1] + '" data-act="key" data-v="' + k[0] + '">' + k[0] + '</button>';
      }).join('') + '<button data-act="txsave" class="wide4">저장</button>' +
      '</div></div>' +
      '<div class="field"><label>항목</label><input type="text" id="fItem" value="' + esc(d.item) + '" placeholder="예: 장보기, 주유비"></div>' +
      '<div class="field" id="fMethodField"><label>결제수단</label><div class="chips" id="fMethod"></div></div>' +
      '<div class="field"><label>메모</label><input type="text" id="fMemo" value="' + esc(d.memo) + '" placeholder="선택 사항"></div>' +
      '<div class="btnrow">' +
      (editing ? '<button class="btn danger" data-act="txdel">삭제</button>' : '') +
      '<button class="btn ghost" data-act="txclose">취소</button>' +
      '<button class="btn" data-act="txsave">저장</button></div>';

    var w = sheet(editing ? '거래 수정' : '빠른 입력', html);
    /* amtStr = 지금 입력 중인 숫자, acc·op = 그 앞의 계산식(예: 12000 + …) */
    var st = { d: d, amtStr: amtStr, neg: neg, acc: null, op: null };
    w.state = st;

    function drawCats() {
      var box = $('#fCat', w), hint = $('#catHint', w), label = $('#catLabel', w);
      var kind = st.d.kind;
      var list = [];
      if (kind === '수입') list = S.settings.incCats.slice();
      else if (kind === '이체' || kind === '카드할인') list = [];
      else list = recentFirst(S.settings.expCats.map(function (c) { return c.name; }));
      label.textContent = kind === '수입' ? '수입 분류' : '분류';
      if (!list.length) {
        box.innerHTML = '<span class="tiny muted">' + (kind === '이체' ? '이체는 내 계좌끼리 옮긴 돈이라 분류가 없어요.' : '카드할인은 분류를 비워 두세요. 음수로 넣으면 청구액에서 빠져요.') + '</span>';
        hint.textContent = '';
        return;
      }
      if (kind === '지출' || kind === '할부') {
        if (st.d.cat && list.indexOf(st.d.cat) < 0) list = list.concat([st.d.cat]);
      }
      box.innerHTML = list.map(function (c) {
        return '<button class="chip' + (st.d.cat === c ? ' on' : '') + '" data-act="catpick" data-v="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('');
      hint.textContent = kind === '수입' ? '수입 분류는 설정에서 관리해요' : '';
    }
    function drawMethods() {
      var box = $('#fMethodField', w);
      if (box) box.style.display = st.d.kind === '수입' ? 'none' : '';
      $('#fMethod', w).innerHTML = S.settings.methods.map(function (m) {
        return '<button class="chip' + (st.d.method === m ? ' on' : '') + '" data-act="methodpick" data-v="' + esc(m) + '">' + esc(m) + '</button>';
      }).join('');
    }
    /* ---------- 금액 계산기 (+ · − · =) ---------- */
    function curNum() { return st.amtStr ? Core.num(st.amtStr) : 0; }
    /* 지금 식 전체의 값 — 12000 + 3500 이면 15,500 */
    function liveTotal() {
      if (st.op !== null && st.acc !== null) return st.op === '+' ? st.acc + curNum() : st.acc - curNum();
      return curNum();
    }
    function exprText() {
      if (st.op === null || st.acc === null) return '';
      return (st.acc < 0 ? '−' : '') + Core.money(Math.abs(st.acc)) + ' ' + st.op +
        (st.amtStr ? ' ' + Core.money(curNum()) : '');
    }
    function clearAll() { st.amtStr = ''; st.acc = null; st.op = null; }
    function drawAmount() {
      /* 연산자를 막 누른 상태에서는 그 앞의 값(합계)을, 숫자를 치는 중에는 그 숫자를 보여 줍니다 */
      var base = st.amtStr ? curNum() : (st.op !== null && st.acc !== null ? st.acc : 0);
      $('#amtDisp', w).innerHTML = ((st.neg || base < 0) ? '−' : '') + Core.money(Math.abs(base)) + '<small>원</small>';
      var ex = $('#amtExpr', w);
      if (ex) ex.textContent = exprText();
      var sb = $('#signBtn', w);
      if (sb) { sb.textContent = st.neg ? '− 마이너스' : '+ 플러스'; sb.style.display = st_signVisible(st.d.kind) ? '' : 'none'; }
    }
    drawCats(); drawMethods(); drawAmount();

    w.handlers = {
      kind: function (v) {
        st.d.kind = v;
        if (v === '카드할인') { st.neg = true; if (!st.d.method) st.d.method = S.settings.methods[0] || ''; }
        else if (v === '수입') { st.neg = false; st.d.method = ''; }
        else if (!st.d.method) st.d.method = S.settings.methods[0] || '';
        if (v === '이체' || v === '카드할인') st.d.cat = '';
        else if (S.settings.expCats.map(function (c) { return c.name; }).indexOf(st.d.cat) < 0 && S.settings.incCats.indexOf(st.d.cat) < 0) st.d.cat = '';
        $$('#fKind .chip', w).forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-v') === v); });
        drawCats(); drawMethods(); drawAmount();
      },
      cat: function (v) { st.d.cat = (st.d.cat === v ? '' : v); drawCats(); },
      method: function (v) { st.d.method = v; drawMethods(); },
      sign: function () { st.neg = !st.neg; drawAmount(); },
      key: function (k) {
        if (k === 'C') { clearAll(); drawAmount(); return; }
        if (k === '←') {
          if (st.amtStr) st.amtStr = st.amtStr.slice(0, -1);          // 지금 숫자 끝자리 지우기
          else if (st.op !== null) {                                   // 연산자 되돌리기 → 앞의 숫자로 복귀
            st.amtStr = (st.acc === null ? '' : String(Math.abs(st.acc)));
            st.acc = null; st.op = null;
          }
          drawAmount(); return;
        }
        if (k === '+' || k === '−') {
          if (st.op !== null && st.acc !== null) { st.acc = liveTotal(); st.op = k; st.amtStr = ''; }
          else if (st.amtStr) { st.acc = Core.num(st.amtStr); st.op = k; st.amtStr = ''; }
          else if (st.acc !== null) { st.op = k; }                     // 연산자만 바꿔 누름
          else { st.acc = 0; st.op = k; st.amtStr = ''; }
          drawAmount(); return;
        }
        if (k === '=') {
          var r = Math.round(liveTotal());
          st.acc = null; st.op = null;
          if (r < 0) {
            if (st_signVisible(st.d.kind)) { st.neg = true; r = -r; }
            else { r = 0; toast('0원보다 작아질 수 없어요 · 빼는 금액을 줄여 주세요'); }
          }
          st.amtStr = r ? String(r) : '';
          drawAmount(); return;
        }
        if (k === '00') { if (st.amtStr) st.amtStr += '00'; }
        else { if (st.amtStr.length < 10) st.amtStr = (st.amtStr === '0' ? '' : st.amtStr) + k; }
        drawAmount();
      },
      quick: function (v) {
        if (v === '0') { clearAll(); drawAmount(); return; }
        st.amtStr = String(curNum() + Core.num(v));   // 지금 입력 중인 숫자에 더함
        drawAmount();
      },
      save: function () {
        var date = $('#fDate', w).value || Core.todayStr();
        var item = $('#fItem', w).value.trim();
        var memo = $('#fMemo', w).value.trim();
        /* '='를 누르지 않았어도 지금 식을 계산해서 저장 */
        var raw = Math.round(liveTotal());
        var amt = Math.abs(raw);
        if (raw < 0) {
          if (st_signVisible(st.d.kind)) st.neg = true;
          else { toast('0원보다 작게는 저장할 수 없어요 · 빼는 금액을 줄여 주세요'); return; }
        }
        if (!amt) { toast('금액을 입력해 주세요'); return; }
        var amount = st.neg ? -amt : amt;
        var method = (st.d.kind === '수입') ? '' : st.d.method;
        if (editing) {
          var i = S.tx.findIndex(function (t) { return t.id === d.id; });
          if (i >= 0) {
            var rec = { id: d.id, date: date, kind: st.d.kind, cat: st.d.cat, item: item, amount: amount, method: method, memo: memo };
            /* 실적 탭의 선결 체크·고정비 연결은 거래를 고쳐도 그대로 둡니다 */
            if (d.prepaid) rec.prepaid = true;
            if (d.fixedId) rec.fixedId = d.fixedId;
            if (Core.num(d.createdAt) > 0) rec.createdAt = Core.num(d.createdAt);
            S.tx[i] = rec;
          }
        } else {
          var newId = uid();
          S.tx.push({ id: newId, date: date, kind: st.d.kind, cat: st.d.cat, item: item, amount: amount, method: method, memo: memo, createdAt: Date.now() });
          noteOwnTxSeen(newId);   /* 내가 이 기기에서 넣은 거래는 새 내역 알림 X */
          ui.ym = Core.ymOf(date);
          ui.selDate = date; ui.selWeek = null;   // 달력에서 방금 적은 날을 바로 보여 줌
        }
        save();
        w.close();
        haptic(12);
        toast(editing ? '고쳤어요' : '저장했어요 · ' + Core.signedWon(amount));
      },
      del: function () {
        if (!window.confirm('이 거래를 지울까요?\n' + (d.item || '') + ' ' + Core.money(d.amount) + '원')) return;
        S.tx = S.tx.filter(function (t) { return t.id !== d.id; });
        save(); w.close(); toast('지웠어요');
      },
      close: function () { w.close(); }
    };
  }

  /* ---------- 분류·결제수단 관리 ---------- */
  function openCatSheet() {
    function draw(w) {
      var st = w.catState;
      var html = '<div class="seg" style="margin-bottom:10px">' +
        [['exp', '지출 ' + S.settings.expCats.length], ['inc', '수입 ' + S.settings.incCats.length], ['meth', '결제수단 ' + S.settings.methods.length]].map(function (x) {
          return '<button class="' + (st.seg === x[0] ? 'on' : '') + '" data-act="catseg" data-v="' + x[0] + '">' + x[1] + '</button>';
        }).join('') + '</div>';
      html += '<div class="rows">';
      var list = st.seg === 'exp' ? S.settings.expCats.map(function (c) { return c.name; }) : st.seg === 'inc' ? S.settings.incCats : S.settings.methods;
      if (!list.length) html += '<div class="empty">아직 없어요. 아래에서 추가해 보세요</div>';
      list.forEach(function (n, i) {
        html += '<div class="li"><span class="lb"><span class="nm">' + esc(n) + '</span>' +
          (st.seg === 'exp' ? '<span class="sb">예산 ' + (Core.num(S.settings.expCats[i].budget) ? Core.money(S.settings.expCats[i].budget) + '원' : '미설정') + '</span>' : '') +
          '</span><span class="mv">' +
          '<button data-act="catedit" data-v="' + esc(n) + '" aria-label="이름 바꾸기">✏️</button>' +
          '<button data-act="catup" data-v="' + esc(n) + '" aria-label="위로">↑</button>' +
          '<button data-act="catdown" data-v="' + esc(n) + '" aria-label="아래로">↓</button>' +
          '<button data-act="catdel" data-v="' + esc(n) + '" aria-label="삭제">🗑️</button></span></div>';
      });
      html += '</div>';
      html += '<div class="field" style="margin-top:12px"><label>새 ' + (st.seg === 'meth' ? '결제수단' : '분류') + ' 추가</label>' +
        '<div style="display:flex;gap:6px"><input type="text" id="catNew" placeholder="이름" style="flex:1">' +
        '<button class="btn sm" data-act="catadd" style="flex:0 0 auto">추가</button></div></div>';
      html += '<p class="hint">' + (st.seg === 'exp' ? '지출 분류는 25개 이상도 괜찮아요. 위에서부터 순서대로 입력·선택 목록에 나와요.' : '이름을 바꾸면 이미 적은 거래의 이름은 그대로예요.') + '</p>';
      return html;
    }
    var w = sheet('분류 · 결제수단', '', {});
    w.catState = { seg: 'exp' };
    w.redraw = function () { w.body.innerHTML = draw(w); };
    w.redraw();
  }

  /* ---------- 예산 ---------- */
  function openBudgetSheet() {
    var html = '<p class="hint" style="margin-top:0">분류마다 월 예산을 넣으면 월간요약에 사용률 막대가 그려져요. 0이면 표시하지 않아요.</p><div class="rows">';
    html += S.settings.expCats.map(function (c, i) {
      return '<div class="li"><span class="lb"><span class="nm">' + esc(c.name) + '</span></span>' +
        '<input type="text" inputmode="numeric" data-comma class="budin" data-i="' + i + '" value="' + amtValue(c.budget) + '" placeholder="0" style="width:104px;text-align:right;border:1px solid var(--line);border-radius:10px;padding:7px 9px;font-size:14px;font-variant-numeric:tabular-nums"></div>';
    }).join('') + '</div>' +
      '<button class="btn" data-act="budsave" style="margin-top:12px">예산 저장</button>';
    sheet('분류별 월 예산', html);
  }

  /* ---------- 이번 달 예산 (오늘 남은 돈 카드가 쓰는 값) ---------- */
  function openMonthBudgetSheet() {
    var cur = Core.num(S.settings.monthBudget);
    var prev = Core.stats(S, Core.addMonths(Core.ymOf(Core.todayStr()), -1)).real;
    var html = '<div class="field"><label>이번 달 예산 (원)</label>' +
      '<input type="text" inputmode="numeric" data-comma id="mbVal" value="' + amtValue(cur) + '" placeholder="예: 1,300,000"></div>' +
      (prev > 0 ? '<div class="chips" style="margin:-4px 0 12px"><button class="chip mini" data-act="mbfill" data-v="' + Math.round(prev) + '">지난달 지출 ' + Core.money(prev) + '원으로</button></div>' : '') +
      '<div class="btnrow"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="mbsave">저장</button></div>' +
      '<p class="hint">이 예산으로 <b>오늘 하루 얼마 쓸 수 있는지</b>를 요약 맨 위 카드에서 계산해요. ' +
        '고정비를 빼고 볼지 포함할지는 카드의 ‘' + (S.settings.budgetBasis === 'all' ? '고정비 포함' : '고정비 빼고') + '’ 단추로 바꿔요.</p>' +
      (cur ? '<div style="margin-top:10px"><button class="btn danger-ghost sm" data-act="mbclear">예산 비우기</button></div>' : '');
    sheet('이번 달 예산', html);
  }

  /* ---------- 자산 입력 ---------- */
  function openAssetSheet(ym) {
    ym = ym || ui.ym;
    var cols = S.settings.assetCols || [], a = S.assets[ym] || { v: [], debt: 0 };
    var html = '<div class="field"><label>연월</label><input type="text" id="aYm" value="' + esc(ym) + '" placeholder="2026-11" inputmode="numeric"></div>';
    html += cols.map(function (c, i) {
      return '<div class="field"><label>' + esc(c) + '</label><input type="text" inputmode="numeric" data-comma class="av" data-i="' + i + '" value="' + amtValue((a.v || [])[i]) + '" placeholder="0"></div>';
    }).join('');
    html += '<div class="field"><label>대출·부채</label><input type="text" inputmode="numeric" data-comma id="aDebt" value="' + amtValue(a.debt) + '" placeholder="0"></div>';
    html += '<div class="btnrow"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="assetsave" data-v="' + esc(ym) + '">저장</button></div>';
    html += '<p class="hint">총자산·순자산·전월 대비·그 달 수지는 자동으로 계산돼요.</p>';
    sheet('자산 적기 · ' + ym, html);
  }

  /* ---------- 자산 항목명 ---------- */
  function openAssetColsSheet() {
    var cols = S.settings.assetCols || [];
    var html = cols.map(function (c, i) {
      return '<div class="field"><label>항목 ' + (i + 1) + '</label><input type="text" class="colin" data-i="' + i + '" value="' + esc(c) + '"></div>';
    }).join('');
    html += '<div class="field"><label>시작 연월</label><input type="text" id="aStart" value="' + esc(S.settings.assetStart || '') + '" placeholder="2026-04"></div>';
    html += '<div class="btnrow"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="colsave">저장</button></div>';
    sheet('자산 항목명 편집', html);
  }

  /* ---------- 고정비 입력 ---------- */
  function openFixedSheet(f) {
    var editing = !!f;
    var d = f ? Object.assign({}, f) : { item: '', cat: (S.settings.expCats[0] || {}).name || '', amount: 0, method: S.settings.methods[0] || '', day: '', memo: '' };
    var html = '<div class="field"><label>항목</label><input type="text" id="xItem" value="' + esc(d.item) + '" placeholder="예: 월세, 넷플릭스"></div>' +
      '<div class="field"><label>분류</label><div class="chips">' + S.settings.expCats.map(function (c) {
        return '<button class="chip' + (d.cat === c.name ? ' on' : '') + '" data-act="xcat" data-v="' + esc(c.name) + '">' + esc(c.name) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label>금액</label><input type="text" inputmode="numeric" data-comma id="xAmount" value="' + amtValue(d.amount) + '" placeholder="0"></div>' +
      '<div class="field"><label>결제수단</label><div class="chips">' + S.settings.methods.map(function (m) {
        return '<button class="chip' + (d.method === m ? ' on' : '') + '" data-act="xmethod" data-v="' + esc(m) + '">' + esc(m) + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field"><label>결제일</label><input type="number" inputmode="numeric" id="xDay" value="' + esc(d.day || '') + '" placeholder="예: 25"></div>' +
      '<div class="field"><label>메모</label><input type="text" id="xMemo" value="' + esc(d.memo) + '" placeholder="선택 사항"></div>' +
      '<div class="btnrow">' + (editing ? '<button class="btn danger" data-act="xdel">삭제</button>' : '') +
      '<button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="xsave">저장</button></div>';
    var w = sheet(editing ? '고정비 수정' : '고정비 추가', html);
    w.state = { d: d };
  }

  /* ---------- PIN ---------- */
  function openPinSheet(mode) {
    var html = '<p class="hint" style="margin-top:0">' + (mode === 'change' ? '지금 쓰는 PIN을 확인한 뒤 새 PIN을 정해요.' : '4자리 숫자를 정하면 앱을 열 때 물어봐요.') + '</p>' +
      (mode === 'change' ? '<div class="field"><label>지금 PIN</label><input type="password" inputmode="numeric" maxlength="4" id="pinOld" placeholder="••••"></div>' : '') +
      '<div class="field"><label>새 PIN</label><input type="password" inputmode="numeric" maxlength="4" id="pinNew" placeholder="••••"></div>' +
      '<div class="field"><label>새 PIN 확인</label><input type="password" inputmode="numeric" maxlength="4" id="pinNew2" placeholder="••••"></div>' +
      '<div class="btnrow"><button class="btn ghost" data-close="1">취소</button><button class="btn" data-act="pinsave" data-v="' + (mode || 'set') + '">저장</button></div>' +
      '<p class="hint">PIN은 SHA-256 해시로만 저장해요. 잊어버리면 이 기기의 데이터는 그대로 두고 PIN만 새로 정할 수 있어요.</p>';
    sheet(mode === 'change' ? 'PIN 바꾸기' : 'PIN 정하기', html);
  }

  /* ---------- 클라우드 상태 ---------- */
  function openCloudSheet() {
    var html;
    if (!cloudConfigured()) {
      html = '<p class="hint" style="margin-top:0">지금은 <b>이 기기에만</b> 저장하고 있어요. 데이터는 폰의 localStorage에 있고, 밖으로 나가지 않아요.</p>' +
        '<div class="li"><span class="lb"><span class="nm">클라우드 동기화</span><span class="sb">아직 설정하지 않았어요</span></span><span class="rt"><span class="badge n">LOCAL</span></span></div>' +
        '<p class="hint">다음 단계에서 Firebase 설정을 넣으면 폰·PC가 같은 가계부를 보고, 앱을 지웠다 깔아도 그대로 남아요. 그때 주소와 규칙은 index.html 맨 위 <b>CLOUD</b> 한 곳만 채우면 돼요.</p>';
    } else if (ui.cloudState === 'signed-out') {
      html = '<p class="hint" style="margin-top:0">가계부 전용 계정으로 로그인하면 다른 기기와 맞춰져요.</p>' +
        '<div class="field"><label>이메일</label><input type="text" id="cEmail" value="' + esc(CLOUD.ACCOUNT) + '" placeholder="you@example.com" autocomplete="username"></div>' +
        '<div class="field"><label>비밀번호</label><input type="password" id="cPw" placeholder="••••••••" autocomplete="current-password"></div>' +
        '<button class="btn" data-act="cloudlogin">로그인</button>';
    } else {
      html = '<div class="li"><span class="lb"><span class="nm">' + (ui.cloudState === 'live' ? '연결됨' : '연결 중…') + '</span>' +
        '<span class="sb">' + esc(CLOUD.DB_ROOT) + ' · ' + esc(CLOUD.firebaseConfig.projectId || '') + '</span></span>' +
        '<span class="rt"><span class="badge ' + (ui.cloudState === 'live' ? 'ok' : 'n') + '">' + ui.cloudState.toUpperCase() + '</span></span></div>' +
        '<p class="hint">바꾼 내용은 자동으로 저장되고, 다른 기기의 변경도 바로 들어와요.</p>' +
        '<div class="btnline"><button class="btn ghost sm" data-act="cloudsignout">다른 계정으로 로그인</button></div>';
    }
    sheet('저장 · 동기화', html);
  }

  /* ============================================================
     7. 엑셀 / JSON
     ============================================================ */
  function loadScriptOnce(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.async = true; s.onload = function () { res(); }; s.onerror = function () { rej(new Error(src)); };
      document.head.appendChild(s);
    });
  }
  var XLSX_CDNS = [
    'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
  ];
  function ensureXLSX() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return XLSX_CDNS.reduce(function (p, url) {
      return p.catch(function () { return loadScriptOnce(url); });
    }, Promise.reject(new Error('start'))).then(function () {
      if (!window.XLSX) throw new Error('no-xlsx');
      return window.XLSX;
    });
  }
  function exportXlsx() {
    toast('엑셀 파일을 만드는 중…');
    ensureXLSX().then(function (XLSX) {
      var wb = XLSX.utils.book_new();
      var ym = ui.ym, st = Core.stats(S, ym);

      /* 거래내역 */
      var aoa = [['날짜', '연월', '구분', '분류', '항목', '금액', '결제수단', '메모']];
      S.tx.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }).forEach(function (t) {
        aoa.push([t.date, Core.ymOf(t.date), t.kind, t.cat, t.item, Core.num(t.amount), t.kind === '수입' ? '' : t.method, t.memo]);
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '거래내역');

      /* 월간요약 */
      var cats = Core.catSummary(S, ym, { all: true }), ms = Core.methodSummary(S, ym);
      var sum = [['월간요약', ym], [],
        ['이번 달 수입', st.income], ['실질 지출 (지출+할부+카드할인)', st.real], ['이번 달 수지', st.balance],
        ['이체 (합계 제외)', st.transfer],
        ['순자산 (자산추이)', (Core.latestNetWorth(S, ym) || {}).net || ''], [],
        ['지출 분류', '이번 달', '전월', '증감', '월 예산', '사용률']];
      cats.forEach(function (r) { sum.push([r.name, r.now, r.prev, r.diff, r.budget || '', r.useRate === null ? '' : r.useRate]); });
      sum.push([], ['결제수단', '사용액', '카드할인', '청구액']);
      ms.rows.forEach(function (r) { sum.push([r.name, r.used, r.discount, r.billed]); });
      sum.push(['합계', ms.total.used, ms.total.discount, ms.total.billed]);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), '월간요약');

      /* 설정 */
      var set = [['설정'], ['지출 분류', '월 예산', '', '수입 분류', '', '결제수단']];
      var maxN = Math.max(S.settings.expCats.length, S.settings.incCats.length, S.settings.methods.length);
      for (var i = 0; i < maxN; i++) {
        var e = S.settings.expCats[i], inc = S.settings.incCats[i], me = S.settings.methods[i];
        set.push([e ? e.name : '', e ? Core.num(e.budget) || '' : '', '', inc || '', '', me || '']);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(set), '설정');

      /* 연간추이 */
      var yrs = Core.yearsInData(S), yr = [['연도', ui.year], [], ['월', '수입', '실질 지출', '수지']];
      var yt = Core.yearTable(S, ui.year);
      yt.rows.forEach(function (r) { yr.push([r.label, r.income, r.real, r.balance]); });
      yr.push(['합계', yt.total.income, yt.total.real, yt.total.balance], []);
      yr.push(['분류별 연간 지출']);
      Core.yearCatTotals(S, ui.year).forEach(function (r) { yr.push([r.name, r.total]); });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(yr), '연간추이');

      /* 자산추이 */
      var cols = S.settings.assetCols || [];
      var aa = [['자산추이', '시작 ' + (S.settings.assetStart || '')], [],
        ['연월'].concat(cols).concat(['총자산', '대출·부채', '순자산', '전월 대비', '그 달 수지'])];
      Core.assetSeries(S).forEach(function (r) {
        aa.push([r.ym].concat(r.parts.map(function (p) { return p.value; })).concat([r.total, r.debt, r.net, r.delta === null ? '' : r.delta, r.monthBalance]));
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aa), '자산추이');

      /* 고정비 */
      var fx = [['고정비'], ['항목', '분류', '금액', '결제수단', '결제일', '메모']];
      S.fixed.forEach(function (f) { fx.push([f.item, f.cat, Core.num(f.amount), f.method, f.day || '', f.memo]); });
      fx.push(['합계', '', S.fixed.reduce(function (s, f) { return s + (f.ex ? 0 : Core.num(f.amount)); }, 0)]);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(fx), '고정비');

      var name = '가계부_' + Core.todayStr().replace(/-/g, '') + '.xlsx';
      XLSX.writeFile(wb, name);
      toast('엑셀 파일을 내려받았어요');
    }).catch(function () {
      toast('엑셀 도구를 불러오지 못했어요 (인터넷 확인)');
    });
  }
  function download(name, text, type) {
    try {
      var blob = new Blob([text], { type: type || 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    } catch (e) { toast('내려받기를 지원하지 않는 화면이에요'); }
  }

  /* ============================================================
     8. 잠금 화면
     ============================================================ */
  var lockPin = '';
  function showLock() {
    var el = $('#lock'); el.classList.add('on'); lockPin = '';
    drawLock();
  }
  function drawLock() {
    var el = $('#lock');
    el.innerHTML = '<div class="lk-ic">' + ic('lock', 34) + '</div><h2>우리집 가계부</h2><p>4자리 PIN을 눌러 주세요</p>' +
      '<div class="dots">' + [0, 1, 2, 3].map(function (i) { return '<i class="' + (i < lockPin.length ? 'f' : '') + '"></i>'; }).join('') + '</div>' +
      '<div class="err" id="lockErr"></div>' +
      '<div class="keypad">' + ['1', '2', '3', '4', '5', '6', '7', '8', '9', '←', '0', 'C'].map(function (k) {
        return '<button data-act="lockkey" data-v="' + k + '">' + k + '</button>';
      }).join('') + '</div>';
  }
  function lockKey(k) {
    if (Date.now() < ui.lockUntil) {
      $('#lockErr').textContent = '조금 뒤에 다시 시도해 주세요';
      return;
    }
    if (k === 'C') { lockPin = ''; drawLock(); return; }
    if (k === '←') { lockPin = lockPin.slice(0, -1); drawLock(); return; }
    if (lockPin.length >= APP.PIN_LEN) return;
    lockPin += k;
    drawLock();
    if (lockPin.length === APP.PIN_LEN) checkLock();
  }
  async function checkLock() {
    var rec = S.auth || {};
    var digest = await pinDigest(lockPin, rec.salt || '');
    if (digest === rec.pinHash) {
      ui.lockFail = 0;
      ui.pinPassed = true;
      $('#lock').classList.remove('on');
      $('#lock').innerHTML = '';
      lockPin = '';
      toast('반가워요 👋');
    } else {
      ui.lockFail++;
      lockPin = '';
      drawLock();
      if (ui.lockFail >= APP.PIN_MAX_FAIL) {
        ui.lockUntil = Date.now() + APP.PIN_COOL_MS; ui.lockFail = 0;
        $('#lockErr').textContent = '5번 틀렸어요 · 15초 뒤에 다시';
        setTimeout(function () { $('#lockErr').textContent = ''; }, APP.PIN_COOL_MS);
      } else {
        $('#lockErr').textContent = 'PIN이 맞지 않아요 (' + ui.lockFail + '/' + APP.PIN_MAX_FAIL + ')';
      }
      haptic(30);
    }
  }

  /* ============================================================
     8-b. 기기 뒤로가기 (안드로이드 스와이프·버튼)
     · 화면 안 단계마다 history 에 한 칸씩 쌓아 두고, 뒤로가기가 오면
       앱을 나가지 않고 그 앞 화면으로 되돌립니다.
       (전에는 칸이 없어서 카드 상세에서 뒤로가기를 누르면 앱이 꺼졌어요)
     · 비서실처럼 다른 앱 안의 iframe 으로 떠 있을 때는 건드리지 않습니다.
     ============================================================ */
  var HIST_ON = (function () { try { return window.top === window.self; } catch (e) { return false; } })();
  var HIST_TABS = ['summary', 'list', 'trend', 'fixed', 'perf', 'insurance', 'settings'];

  /* 지금 보이는 화면을 그대로 history 칸에 적습니다 */
  function histSnap() {
    return { mb: 1, tab: ui.tab, perf: (ui.tab === 'perf' ? (ui.perfSel || 'all') : 'all') };
  }
  function histState() { try { return history.state || null; } catch (e) { return null; } }
  function histReplace() {
    if (!HIST_ON || !window.history || !history.replaceState) return;
    try { history.replaceState(histSnap(), ''); } catch (e) {}
  }
  function histPush() {
    if (!HIST_ON || !window.history || !history.pushState) return false;
    try { history.pushState(histSnap(), ''); return true; } catch (e) { return false; }
  }
  /* 지금 칸이 '카드 상세' 칸이면 그 칸만 되돌립니다 — popstate 가 한눈에를 다시 그려요 */
  function histBackPerf() {
    var s = histState();
    if (!HIST_ON || !s || !s.mb || !s.perf || s.perf === 'all') return false;
    try { history.back(); return true; } catch (e) { return false; }
  }
  /* 앱을 열 때: 새로 고침해도 보던 화면(탭·카드 상세)에서 이어 보게 하고, 첫 칸을 적어 둡니다 */
  function histBoot() {
    if (!HIST_ON) return;
    var s = histState();
    if (s && s.mb) {
      if (s.tab && HIST_TABS.indexOf(s.tab) >= 0) ui.tab = s.tab;
      ui.perfSel = (ui.tab === 'perf' && s.perf) ? s.perf : 'all';
    }
    histReplace();
  }
  function histPop(e) {
    /* 열려 있는 시트가 있으면 뒤로가기는 그 시트부터 닫습니다 (앱을 나가지 않게) */
    if (sheetStack.length) {
      var top = sheetStack[sheetStack.length - 1];
      insSheetPopping = true;
      try { if (top && top.close) top.close(); } finally { insSheetPopping = false; }
      histReplace();   /* 방금 지나온 칸을 지금 화면으로 다시 적어 단계가 어긋나지 않게 */
      return;
    }
    var s = e && e.state, tab = 'summary', perf = 'all';
    if (s && s.mb) { tab = s.tab || 'summary'; perf = s.perf || 'all'; }
    if (HIST_TABS.indexOf(tab) < 0) tab = 'summary';
    if (tab === ui.tab && perf === ui.perfSel) return;   /* 이미 그 화면이면 그대로 */
    ui.tab = tab;
    ui.perfSel = (tab === 'perf') ? (perf || 'all') : 'all';
    if (tab === 'trend') ui.year = parseInt(ui.ym.slice(0, 4), 10);
    render();
  }

  /* ============================================================
     8-c. 비서실(인앱 뷰어 iframe) 안에서의 뒤로가기
     · 비서실 안에서는 위의 기기 히스토리를 쓸 수 없어서(바깥 앱 것과 섞임),
       비서실이 대신 히스토리 칸을 쌓고 뒤로가기를 우리에게 넘겨 줍니다.
     · 지금 뒤로 갈 곳이 있는지(시트·카드 상세·다른 탭)를 비서실에 알리고,
       { type:'av_back' } 을 받으면 그 한 단계를 되돌립니다.
     ============================================================ */
  function canGoBackInIframe() {
    if (sheetStack && sheetStack.length) return true;
    if (ui.tab === 'perf' && ui.perfSel && ui.perfSel !== 'all') return true;
    return ui.tab !== 'summary';
  }
  function avTell() {
    if (HIST_ON) return;
    try { window.parent.postMessage({ type: 'av_sub', active: canGoBackInIframe() }, '*'); } catch (e) {}
  }
  function avBack() {
    if (!canGoBackInIframe()) { avTell(); return; }
    if (sheetStack && sheetStack.length) {
      var top = sheetStack[sheetStack.length - 1];
      if (top && top.close) top.close();   /* 닫히면서 avTell 이 다시 나갑니다 */
      return;
    }
    if (ui.tab === 'perf' && ui.perfSel && ui.perfSel !== 'all') { ui.perfSel = 'all'; render(); return; }
    if (ui.tab !== 'summary') { ui.tab = 'summary'; render(); return; }
    avTell();
  }
  if (!HIST_ON) {
    window.addEventListener('message', function (e) {
      if (e.source && window.parent && e.source !== window.parent) return;
      var d = e && e.data;
      if (d && d.type === 'av_back') avBack();
    });
  }

  /* ============================================================
     9. 이벤트
     ============================================================ */
  function bindEvents() {
    histBoot();
    if (HIST_ON) window.addEventListener('popstate', histPop);
    document.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!el) return;
      var act = el.getAttribute('data-act'), v = el.getAttribute('data-v');
      /* 순서 바꾸기 말고 다른 것을 누르면, 지켜 두었던 스크롤 위치는 바로 놓아 줍니다 */
      if (act !== 'fixedup' && act !== 'fixeddown') releaseScroll();
      var w = el.closest('.sheetwrap');
      if (w && w.handlers && ['kindpick', 'catpick', 'methodpick', 'signflip', 'key', 'quick', 'txsave', 'txdel', 'txclose'].indexOf(act) >= 0) {
        var h = w.handlers;
        if (act === 'kindpick') h.kind(v);
        else if (act === 'catpick') h.cat(v);
        else if (act === 'methodpick') h.method(v);
        else if (act === 'signflip') h.sign();
        else if (act === 'key') h.key(v);
        else if (act === 'quick') h.quick(v);
        else if (act === 'txsave') h.save();
        else if (act === 'txdel') h.del();
        else if (act === 'txclose') h.close();
        return;
      }
      ACT[act] && ACT[act](v, el, e);
    });

    document.addEventListener('change', function (e) {
      var t = e.target;
      if (t.id === 'q') { /* handled on input */ }
      if (t.getAttribute && t.getAttribute('data-act') === 'fcat') { ui.fCat = t.value; render(); }
      if (t.getAttribute && t.getAttribute('data-act') === 'fmethod') { ui.fMethod = t.value; render(); }
    });
    document.addEventListener('input', function (e) {
      var t = e.target;
      if (t.hasAttribute && t.hasAttribute('data-comma')) { commaInput(t); return; }
      if (t.id === 'q') {
        ui.q = t.value;
        var pos = t.selectionStart;
        render();
        var q = $('#q'); if (q) { q.focus(); try { q.setSelectionRange(pos, pos); } catch (err) {} }
      }
    });
    try {
      if (window.BroadcastChannel) {
        var ch = new BroadcastChannel(APP.BCAST);
        ch.onmessage = function (m) {
          if (m.data && m.data.t === 'patch') {
            var fresh = loadLocal();
            if (fresh) { S = fresh; render(); }
          }
        };
      }
    } catch (e) {}
    /* 다른 앱을 보다 돌아오면 그 사이 들어온 새 내역을 다시 확인 (배너·숫자 뱃지만 갱신) */
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && S) { syncNewTx(); updateNewTxUI(); }
    });
    window.addEventListener('focus', function () {
      if (S) { syncNewTx(); updateNewTxUI(); }
    });
    /* 첫 접속 로그인 화면 */
    var gb = $('#gateBtn');
    if (gb) gb.addEventListener('click', function (e) { e.preventDefault(); gateSubmit(); });
    ['#gateEmail', '#gatePw'].forEach(function (sel) {
      var i = $(sel);
      if (i) i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); gateSubmit(); } });
    });
  }

  var ACT = {
    tab: function (v) {
      if (v === ui.tab) { render(); return; }
      var wasPerf = ui.tab === 'perf';
      ui.tab = v;
      if (wasPerf) ui.perfSel = 'all';   /* 실적 탭을 떠나면 카드 상세는 접어 둡니다 */
      if (v === 'trend') ui.year = parseInt(ui.ym.slice(0, 4), 10);
      histPush();                        /* 뒤로가기로 앞 탭에 돌아올 수 있게 한 칸 쌓기 */
      render();
    },
    /* ---------- 🛡️ 보험 탭 ---------- */
    inssub: function (v) { if (v !== 'home' && v !== 'check' && v !== 'graph') return; ui.insSub = v; render(); },
    /* v61: 긴급·점검 맨 위 청구 도우미 — 보험사 청구 ↔ 병원 서류 체크 · 상황 칩 · 서류 체크 · 초기화 */
    insclaimseg: function (v) {
      if (v !== 'docs' && v !== 'insurers') return;
      ui.insClaimSeg = v;
      renderKeepScroll();
    },
    insclaimsit: function (v) {
      var sit = insClaimSitOf(v);
      if (!sit) return;
      var row = document.querySelector('.ins-csit-chips');
      var sl = row ? row.scrollLeft : 0;
      ui.insClaimSit = sit.id;
      renderKeepScroll();
      var row2 = document.querySelector('.ins-csit-chips');
      if (row2) row2.scrollLeft = sl;
    },
    insclaimchk: function (v) {
      var parts = String(v || '').split('|');
      var sit = insClaimSitOf(parts[0]);
      var idx = parseInt(parts[1], 10);
      if (!sit || !(idx >= 0 && idx < sit.docs.length)) return;
      var arr = insClaimDocArr(sit);
      arr[idx] = !arr[idx];
      insClaimDocSave(sit.id, arr);
      renderKeepScroll();
    },
    insclaimreset: function () {
      var sit = insClaimSitOf(ui.insClaimSit);
      if (!sit) return;
      insClaimDocSave(sit.id, []);
      renderKeepScroll();
      toast(sit.name + ' 체크를 초기화했어요');
    },
    /* 보험 홈 '긴급용 요약 보기' — 긴급·점검 맨 위 청구 도우미를 건너뛰고 바로 긴급용 요약 1장으로 */
    insemg: function () {
      ui.insSub = 'check';
      render();
      var el = $('#insEmg');
      if (el) window.scrollTo(0, Math.max(0, (window.pageYOffset || window.scrollY || 0) + el.getBoundingClientRect().top - 62));
    },
    inscat: function (v) { ui.insCat = (ui.insCat === v ? '' : v); renderKeepScroll(); },
    inswho: function (v) {
      v = v || 'all';
      ui.insWho = (ui.insWho === v && v !== 'all') ? 'all' : v;
      renderKeepScroll();
    },
    insopen: function (v) {
      ui.insOpen[v] = !ui.insOpen[v];
      renderKeep('#insPol-' + v);
    },
    /* 보험 홈 '특약 만기 예정'에서 누르면 그 계약을 펼쳐 특약 줄로 데려갑니다 */
    insrideropen: function (v) {
      var parts = String(v || '').split('|');
      var pid = parts[0], rid = parts[1];
      if (!insFind(pid)) return;
      ui.insSub = 'home';
      ui.insOpen[pid] = true;
      insSave('#insRider-' + pid + '-' + rid);
    },
    /* v60: 그래프 '납입 완료 시점 타임라인' 행 → 상세 시트 (그래프 탭·스크롤 유지 · 데이터 변경 없음) */
    insdetail: function (v) {
      var p = insFind(v);
      if (!p) return;
      insDetailSheet(p);
    },
    /* v60: 상세 시트의 '보험 홈에서 편집' — 시트를 닫고 보험 홈 그 계약 카드를 펼쳐 이동 */
    insdhome: function (v) {
      var p = insFind(v);
      if (!p) return;
      ACT.insjump(v);
      var w = null;
      sheetStack.forEach(function (x) { if (x.insSheetId === p.id) w = x; });
      if (w && w.close) w.close();
    },
    /* v59: 그래프 '납입 완료 시점 타임라인' 행 → 보험 홈 그 계약 카드 펼쳐 이동 (데이터 변경 없음 · 저장 안 함)
       (v60부터 타임라인 행은 insdetail 을 씁니다 · 이 동작은 그대로 유지) */
    insjump: function (v) {
      var p = insFind(v);
      if (!p) return;
      ui.insSub = 'home';
      ui.insWho = 'all';
      ui.insCat = '';
      ui.insOpen[p.id] = true;
      render();
      /* 카드 제목이 화면 맨 위(헤더 바로 아래)에 오게 이동 — 긴 카드도 어느 계약을 폈는지 바로 보임 */
      var el = $('#insPol-' + p.id);
      if (el) window.scrollTo(0, Math.max(0, (window.pageYOffset || window.scrollY || 0) + el.getBoundingClientRect().top - 62));
    },
    insadd: function (v) {
      var pre = {};
      if (v) {
        var sit = null;
        INS.SITUATIONS.forEach(function (s) { if (s.id === v) sit = s; });
        if (sit && sit.owners && sit.owners.length) pre.owner = sit.owners[0];
      }
      openInsSheet(null, pre);
    },
    insedit: function (v) {
      var p = insFind(v);
      if (p) openInsSheet(p);
    },
    insend: function (v) {
      var p = insFind(v);
      if (!p) return;
      p.ended = !p.ended;
      var pos = '#insPol-' + v;
      insSave(pos);
      toast(p.ended ? '종료(보관)로 옮겼어요' : '다시 진행 중으로 되돌렸어요');
    },
    insdel: function (v, el) {
      var w = el && el.closest ? el.closest('.sheetwrap') : null;
      var id = v || (w && w.insD && w.insD.id) || '';
      var p = insFind(id);
      if (!p) return;
      if (!window.confirm('‘' + (p.name || '이 보험') + '’을(를) 지울까요?\n되돌릴 수 없어요.')) return;
      S.insurance.policies = S.insurance.policies.filter(function (x) { return x.id !== id; });
      S.insurance.claims = (S.insurance.claims || []).filter(function (c) { return c.policyId !== id; });
      delete ui.insOpen[id];
      if (w && w.close) w.close();
      insSave();
      toast('보험을 지웠어요');
    },
    insfowner: function (v, el) { insSheetPick(el, 'owner', false); },
    insfcat: function (v, el) { insSheetPick(el, 'cat', false); },
    insftype: function (v, el) { insSheetPick(el, 'type', false); },
    insfpay: function (v, el) { insSheetPick(el, 'payMode', false); },
    insfrtag: function (v, el) { insSheetPick(el, 'reviewTag', true); },
    insfstat: function (v, el) { insSheetPick(el, 'status', false); },
    insfbool: function (v, el) { insSheetBool(el, v); },
    insfrenew: function (v, el) { insSheetRenew(el, v); },
    insfrbit: function (v, el) {
      var on = !el.classList.contains('on');
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', String(on));
    },
    insradd: function (v, el) {
      var w = el.closest ? el.closest('.sheetwrap') : null; if (!w) return;
      var box = w.querySelector('#insRiders'); if (!box) return;
      box.insertAdjacentHTML('beforeend', insRiderEditRow({}));
      var last = box.lastElementChild;
      if (last && last.scrollIntoView) { try { last.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    },
    insrdel: function (v, el) {
      var row = el.closest ? el.closest('.ins-rr') : null;
      if (row && row.parentNode) row.parentNode.removeChild(row);
    },
    inssave: function (v, el) {
      var w = el.closest('.sheetwrap'); if (!w || !w.insD) return;
      var d = w.insD;
      function fv(id) { var e = $('#ins' + id, w); return e ? String(e.value || '').trim() : ''; }
      function fn(id) { return Math.max(0, Core.num(fv(id))); }
      function dv(id) { var e = $('#ins' + id, w); return insDateStr(e ? e.value : ''); }
      var name = fv('Name');
      if (!name) { toast('상품명을 적어 주세요'); return; }
      var riders = [];
      $$('.ins-rr', w).forEach(function (row) {
        var nm = (row.querySelector('.rr-name').value || '').trim();
        if (!nm) return;
        var amt = Math.max(0, Core.num(row.querySelector('.rr-amt').value));
        var end = insDateStr(row.querySelector('.rr-end').value);
        var rb = row.querySelector('.rr-renew');
        riders.push({ id: row.getAttribute('data-rid') || uid(), name: nm, amount: amt, endAt: end, renew: !!(rb && rb.classList.contains('on')) });
      });
      var cs = fv('CsPhone');
      var rec = {
        id: d.id || uid(),
        carrier: fv('Carrier'),
        name: name,
        owner: insMemberId(d.owner || 'p1'),
        cat: insCat(d.cat || '실손'),
        type: d.type === '저축' ? '저축' : '보장',
        premium: fn('Premium'),
        payMode: d.payMode || 'monthly',
        payDay: ($('#insPayDay', w) && $('#insPayDay', w).value ? $('#insPayDay', w).value : '').trim(),
        payTotal: Math.max(0, Math.round(Core.num($('#insPayTotal', w) ? $('#insPayTotal', w).value : 0))),
        startAt: dv('Start'),
        endAt: dv('End'),
        coverage: fv('Coverage'),
        statusNote: fv('Status'),
        phone: cs,
        link: fv('Link'),
        fixedId: ($('#insFixed', w) ? $('#insFixed', w).value : ''),
        ended: !!d.ended,
        reviewTag: d.reviewTag || '',
        reviewMemo: fv('Memo'),
        memo: d.memo || '',
        policyNo: fv('PolicyNo'),
        contractor: fv('Contractor'),
        beneficiary: fv('Beneficiary'),
        surrenderValue: fn('Surrender'),
        totalPaid: fn('TotalPaid'),
        bankName: fv('Bank'),
        unpaid: !!d.unpaid,
        lapseRisk: !!d.lapseRisk,
        deathAmt: fn('Death'),
        cancerAmt: fn('Cancer'),
        brainAmt: fn('Brain'),
        heartAmt: fn('Heart'),
        surgeryAmt: fn('Surgery'),
        hospitalAmt: fn('Hospital'),
        benefitAmt: fn('Benefit'),
        lossCover: !!d.lossCover,
        lossDeductible: fv('LossDeduct'),
        renewType: d.renewType || '',
        coverageStart: dv('CoverStart'),
        waitingNote: fv('Waiting'),
        riders: riders,
        pensionAge: Math.max(0, Math.round(Core.num($('#insPensionAge', w) ? $('#insPensionAge', w).value : 0))),
        pensionAmount: fn('PensionAmt'),
        withdrawOk: !!d.withdrawOk,
        autoExpiry: dv('AutoExpiry'),
        driverCoverage: fv('DriverCov'),
        homeLiability: fv('HomeLiab'),
        dentalCareNote: fv('Dental'),
        loanBalance: fn('LoanBal'),
        loanRate: Math.max(0, Core.num($('#insLoanRate', w) ? $('#insLoanRate', w).value : 0)),
        agentName: fv('AgentName'),
        agentPhone: fv('AgentPhone'),
        csPhone: cs,
        disclosures: fv('Disclosures')
      };
      if (rec.payMode === 'free') rec.premium = 0;
      var i = S.insurance.policies.findIndex(function (x) { return x.id === rec.id; });
      if (i >= 0) S.insurance.policies[i] = rec; else S.insurance.policies.push(rec);
      w.close();
      insSave();
      toast(i >= 0 ? '보험을 고쳤어요' : '보험을 추가했어요');
    },
    insrtag: function (v) {
      var parts = String(v || '').split('|');
      var id = parts[0], tag = parts[1];
      var p = insFind(id); if (!p) return;
      p.reviewTag = (p.reviewTag === tag) ? '' : tag;
      insSave('#insPol-' + id);
    },
    insrsave: function (v) {
      var p = insFind(v); if (!p) return;
      var ta = $('#insMemo-' + v);
      p.reviewMemo = ta ? String(ta.value || '').trim() : '';
      insSave('#insPol-' + v);
      toast('검토 메모를 저장했어요');
    },
    inssitf: function (v) { ui.insSitF = INS.SIT_FILTERS.some(function (t) { return t.id === v; }) ? v : 'all'; renderKeepScroll(); },
    inssitopen: function (v) {
      ui.insSitOpen = (ui.insSitOpen === v ? '' : v);
      renderKeep('#insSit-' + v);
    },
    inscheck: function (v) {
      var parts = String(v || '').split('|');
      var sitId = parts[0], idx = parseInt(parts[1], 10);
      if (!sitId || !(idx >= 0 && idx < INS.DOCS.length)) return;
      var cur = insChecksOf(sitId).slice();
      cur[idx] = !cur[idx];
      S.insurance.checks[sitId] = cur;
      insSave('#insSit-' + sitId);
    },
    /* 번호·내용 복사 */
    inscopy: function (v, el) {
      var t = (el && el.getAttribute('data-copy')) || v || '';
      if (t) insCopyText(t);
    },
    insemgcopy: function () { insCopyText(insEmgText()); },
    insemgprint: function () { openInsPrintSheet(); },
    insprint: function () { try { window.print(); } catch (e) {} },
    insautoedit: function () { openAutoSheet(); },
    insautosave: function (v, el) {
      var w = el.closest('.sheetwrap'); if (!w) return;
      var exp = insDateStr(($('#insAutoExp', w) || {}).value || '');
      if (!exp) { toast('만기일을 골라 주세요'); return; }
      S.insurance.auto = { expiry: exp, carrier: String(($('#insAutoCar', w) || {}).value || '').trim(), name: String(($('#insAutoName', w) || {}).value || '').trim() };
      w.close();
      insSave('#insHl');
      toast('자동차보험 만기일을 저장했어요');
    },
    insautoclear: function (v, el) {
      var w = el && el.closest ? el.closest('.sheetwrap') : null;
      S.insurance.auto = { expiry: '', carrier: '', name: '' };
      if (w && w.close) w.close();
      insSave('#insHl');
      toast('자동차보험 만기일을 지웠어요');
    },
    insgraphwho: function (v) {
      ui.insGraphWho = (v === 'all' || INS.MEMBERS.some(function (m) { return m.id === v; })) ? v : 'all';
      renderKeepScroll();
    },
    /* v57: 나이대별 보장 금액 변화 카드의 사람 칩 — 고른 사람 기준으로 다시 그리고 보던 스크롤 위치 유지 */
    insstepwho: function (v) {
      ui.insStepWho = INS.MEMBERS.some(function (m) { return m.id === v; }) ? v : '';
      renderKeepScroll();
    },
    insclaimadd: function (v) { openClaimSheet(v, null); },
    insclaimaddp: function (v) {
      var p = insFind(v); if (!p) return;
      openClaimSheet('', null, { policyId: p.id, policyName: p.name });
    },
    insclaimedit: function (v) {
      var c = null;
      (S.insurance.claims || []).forEach(function (x) { if (x.id === v) c = x; });
      if (c) openClaimSheet(c.sitId, c);
    },
    insclaimdel: function (v, el) {
      var w = el && el.closest ? el.closest('.sheetwrap') : null;
      var id = v || (w && w.insD && w.insD.id) || '';
      var c = null;
      (S.insurance.claims || []).forEach(function (x) { if (x.id === id) c = x; });
      if (!c) return;
      if (!window.confirm('이 청구 기록을 지울까요?')) return;
      S.insurance.claims = S.insurance.claims.filter(function (x) { return x.id !== id; });
      var focus = c.policyId ? '#insPol-' + c.policyId : (c.sitId ? '#insSit-' + c.sitId : '');
      if (w && w.close) w.close();
      insSave(focus);
      toast('청구 기록을 지웠어요');
    },
    insclaimsave: function (v, el) {
      var w = el.closest('.sheetwrap'); if (!w || !w.insD) return;
      var d = w.insD;
      var sitId = v || d.sitId || '';
      var policyId = d.policyId || '';
      var place = ($('#clmPlace', w).value || '').trim();
      var policyName = ($('#clmPolicy', w).value || '').trim();
      if (!policyId && policyName) {
        (S.insurance.policies || []).forEach(function (p) { if (!policyId && p.name === policyName) policyId = p.id; });
      }
      var rec = {
        id: d.id || uid(),
        policyId: policyId,
        sitId: sitId,
        date: insDateStr($('#clmDate', w).value) || Core.todayStr(),
        place: place,
        policy: policyName,
        amount: Math.max(0, Core.num($('#clmAmt', w).value)),
        status: d.status || '확인필요',
        paid: Math.max(0, Core.num($('#clmPaid', w).value)),
        memo: ($('#clmMemo', w).value || '').trim()
      };
      if (!place && !rec.policy && !rec.amount) { toast('병원·사유나 금액을 적어 주세요'); return; }
      var i = S.insurance.claims.findIndex(function (x) { return x.id === rec.id; });
      if (i >= 0) S.insurance.claims[i] = rec; else S.insurance.claims.push(rec);
      var focus = policyId ? '#insPol-' + policyId : (sitId ? '#insSit-' + sitId : '');
      w.close();
      insSave(focus);
      toast(i >= 0 ? '청구 기록을 고쳤어요' : '청구 기록을 추가했어요');
    },
    insradarwho: function (v) {
      ui.insRadarWho = (v === 'avg' || INS.MEMBERS.some(function (m) { return m.id === v; })) ? v : 'avg';
      renderKeepScroll();
    },
    insradaredit: function () {
      var who = ui.insRadarWho || 'avg';
      if (who === 'avg') { toast('가족을 고르면 점수를 고칠 수 있어요'); return; }
      openInsRadarSheet(who);
    },
    insradarsave: function (v, el) {
      var w = el.closest('.sheetwrap'); if (!w) return;
      v = insMemberId(v);
      if (['p1', 'p2', 'p3', 'p4'].indexOf(v) < 0) return;
      var scores = {}, memo = {};
      INS.AXES.forEach(function (ax) {
        var rg = $('#rng-' + ax.k, w), mm = $('#rm-' + ax.k, w);
        scores[ax.k] = insClamp(rg ? rg.value : 0);
        var t = mm ? String(mm.value || '').trim() : '';
        if (t) memo[ax.k] = t;
      });
      S.insurance.radar[v] = { scores: scores, memo: memo };
      w.close();
      insSave();
      toast('보장 점수를 저장했어요');
    },
    mon: function (v) { ui.ym = Core.addMonths(ui.ym, parseInt(v, 10)); ui.openCats = {}; ui.openMethods = {}; ui.openLimits = {}; ui.selDate = ''; ui.selWeek = null; ui.fixedDay = ''; ui.flowHidden = {}; ui.flowSel = ''; render(); },
    today: function () { ui.ym = Core.ymOf(Core.todayStr()); ui.openCats = {}; ui.openMethods = {}; ui.openLimits = {}; ui.selDate = ''; ui.selWeek = null; ui.fixedDay = ''; ui.flowHidden = {}; ui.flowSel = ''; render(); },
    /* 납부 달력에서 날짜를 누르면 그날 납부 항목을 달력 바로 아래에 보여 줍니다(다시 누르면 접힘) */
    fxcalday: function (v) {
      var d = String(v || '');
      ui.fixedDay = (ui.fixedDay === d ? '' : d);
      renderKeep('#fxDaySel');
    },
    /* 거래 탭: 한달 달력 ↔ 내역 목록 */
    listseg: function (v) { ui.listView = v; render(); },
    /* 요약 '이번 달 수입' 카드를 누르면 그 달 수입 내역을 한 번에 (거래 탭 · 내역 목록 · 수입만) */
    'sum-income': function () {
      ui.tab = 'list'; ui.listView = 'list';
      ui.fKind = '수입'; ui.fCat = ''; ui.fMethod = ''; ui.q = '';
      ui.selDate = ''; ui.selWeek = null;
      histPush();                        /* 뒤로가기로 요약에 돌아올 수 있게 한 칸 쌓기 */
      render();
    },
    /* 요약 '실질 지출' 카드 → 거래 탭 · 내역 목록 · 지출+할부+카드할인 */
    'sum-real': function () {
      ui.tab = 'list'; ui.listView = 'list';
      ui.fKind = '실질'; ui.fCat = ''; ui.fMethod = ''; ui.q = '';
      ui.selDate = ''; ui.selWeek = null;
      histPush();
      render();
    },
    /* 요약 '현금 지출' 카드 → 거래 탭 · 내역 목록 · 현금으로 쓴 지출만.
       '실질'(지출+할부+카드할인) + 결제수단 '현금' 이라 카드 숫자와 1원까지 같습니다. */
    'sum-cash': function () {
      histPush();                        /* 뒤로가기로 요약에 돌아올 수 있게 한 칸 쌓기 */
      ui.tab = 'list'; ui.listView = 'list';
      ui.fKind = '실질'; ui.fCat = ''; ui.fMethod = '현금'; ui.q = '';
      ui.selDate = ''; ui.selWeek = null;
      render();
    },
    /* 요약 '이번 달 수지' 카드 → 거래 탭 · 내역 목록 · 이체만 뺀 전부(카드는 없앴지만 필터는 남겨 둡니다) */
    'sum-balance': function () {
      ui.tab = 'list'; ui.listView = 'list';
      ui.fKind = '수지'; ui.fCat = ''; ui.fMethod = ''; ui.q = '';
      ui.selDate = ''; ui.selWeek = null;
      histPush();
      render();
    },
    /* 요약 '결제 예정' 카드 → 거래 탭 · 내역 목록 · 선결제 안 된 카드 거래만 */
    'sum-prepay': function () {
      ui.tab = 'list'; ui.listView = 'list';
      ui.fKind = '결제예정'; ui.fCat = ''; ui.fMethod = ''; ui.q = '';
      ui.selDate = ''; ui.selWeek = null;
      histPush();
      render();
    },
    /* 💳 카드별 결제 예정 — 카드 행을 누르면 그 카드로 쓴 내역만, 다시 누르면 전체 카드 내역으로.
       '결제수단' 드롭다운도 같은 ui.fMethod를 쓰므로 자동으로 그 카드에 맞춰집니다. */
    ppcard: function (v) {
      if (!v) return;
      ui.fMethod = (ui.fMethod === v ? '' : v);
      renderKeep('.ppbox');
    },
    gocal: function () { ui.tab = 'list'; ui.listView = 'cal'; ui.selDate = ''; ui.selWeek = null; render(); },
    calsel: function (v) {
      ui.selWeek = null;
      ui.selDate = (ui.selDate === v ? '' : v);
      renderKeep(ui.selDate ? '.daycard' : '');
    },
    calweek: function (v) {
      var n = parseInt(v, 10);
      ui.selDate = '';
      ui.selWeek = (ui.selWeek === n ? null : n);
      renderKeep(ui.selWeek ? '.daycard' : '');
    },
    caladd: function (v) { openTxSheet(null, v); },
    catall: function () { ui.catAll = !ui.catAll; render(); },
    /* '지출 분류별' 헤더 — 깜짝지출 포함 ⇄ 빼고. 누른 자리에 그대로 머물며 도넛·합계·%를 다시 그립니다. */
    catsv: function () { ui.catNoSurprise = !ui.catNoSurprise; renderKeep('.catcard'); },
    /* 💸 돈의 흐름 — 금액/비율 · 깜짝지출 · 표시할 항목 · 넓게 보기 · 이미지 저장 · 공유 */
    flowmode: function (v) { ui.flowMode = (v === 'amt' ? 'amt' : 'pct'); renderKeep('.xflow'); },
    flowsurp: function () { ui.flowNoSurprise = !ui.flowNoSurprise; renderKeep('.xflow'); },
    flowhide: function (v) {
      if (!v) return;
      if (ui.flowHidden[v]) delete ui.flowHidden[v]; else ui.flowHidden[v] = 1;
      renderKeep('.xflow');
    },
    flowall: function () {
      var all = Core.moneyFlow(S, ui.ym, { noSurprise: !!ui.flowNoSurprise }).leaves;
      var every = all.length && all.every(function (L) { return !!ui.flowHidden[L.key]; });
      ui.flowHidden = {};
      if (!every) all.forEach(function (L) { ui.flowHidden[L.key] = 1; });
      renderKeep('.xflow');
    },
    flowwide: function () { openFlowWide(); },
    /* 💸 그래프에서 막대·이름을 누를 때 — 그 항목만 또렷하게 + 바로 아래에 금액·건수·내역 연결 */
    flowpick: function (v, el) {
      ui.flowSel = (v && ui.flowSel === v) ? '' : (v || '');
      var card = el && el.closest ? el.closest('.xflow') : null;
      if (card) {
        card.innerHTML = flowCardBody(ui.ym);
        var p = document.getElementById('xfSel');
        if (p) {
          var r = p.getBoundingClientRect(), lim = window.innerHeight - 90;
          if (r.bottom > lim || r.top < 56) p.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
        return;
      }
      redrawFlowWide(el);
    },
    flowclear: function (v, el) {
      ui.flowSel = '';
      var card = el && el.closest ? el.closest('.xflow') : null;
      if (card) { card.innerHTML = flowCardBody(ui.ym); return; }
      redrawFlowWide(el);
    },
    /* '내역 보기 ›' — 그림에서 고른 항목의 그 달 거래 내역을 거래 탭에 바로 이어 줍니다 */
    flowgo: function () {
      var f = flowData(ui.ym), s = flowSelInfo(f, ui.flowSel);
      if (!s || !s.go) return;
      ui.tab = 'list'; ui.listView = 'list';
      ui.fKind = s.go.kind || ''; ui.fCat = s.go.cat || ''; ui.fMethod = ''; ui.q = s.go.q || '';
      ui.selDate = ''; ui.selWeek = null;
      histPush();
      render();
    },
    flowmon: function (v, el) {
      var d = parseInt(v, 10) || 0;
      if (!d) return;
      ui.ym = Core.addMonths(ui.ym, d);
      ui.flowHidden = {};
      ui.flowSel = '';
      render();
      redrawFlowWide(el);
    },
    flowsave: function () { flowSaveImage(false); },
    flowshare: function () { flowSaveImage(true); },
    'sum-cat': function (v, el) { toggleSumRow('openCats', el.getAttribute('data-cat'), 'sum-cat', 'data-cat'); },
    /* 🎯 핵심 루틴 한도 체크 — 분류 줄을 누르면 그 달 내역 펼침, '한도 설정 ✎'은 설정 시트 */
    rlimcat: function (v, el) { toggleSumRow('openLimits', el.getAttribute('data-cat'), 'rlimcat', 'data-cat'); },
    rlimset: function () { openRoutineLimitSheet(); },
    rladd: function (v, el) {
      var w = el.closest('.sheetwrap'), rows = readRoutineRows(w);
      var names = (S.settings.expCats || []).map(function (c) { return c.name; });
      var used = {}; rows.forEach(function (x) { if (x.cat) used[x.cat] = 1; });
      var pick = names.filter(function (n) { return !used[n]; })[0] || names[0] || '';
      w.rlim = rows.concat([{ cat: pick, limit: 0 }]);
      drawRoutineLimits(w);
      var lims = $$('.rlLimit', w.body);
      if (lims.length) lims[lims.length - 1].focus();
    },
    rldel: function (v, el) {
      var w = el.closest('.sheetwrap'), rows = readRoutineRows(w);
      rows.splice(parseInt(v, 10) || 0, 1);
      w.rlim = rows;
      drawRoutineLimits(w);
    },
    rlsave: function (v, el) {
      var w = el.closest('.sheetwrap'), cur = readRoutineLimits(w);
      if (cur.err) { toast(cur.err); return; }
      if (cur.list.length) S.settings.routineLimits = cur.list;
      else delete S.settings.routineLimits;
      save({ render: false });
      w.close();
      renderKeep('.rlim');
      toast(cur.list.length ? '핵심 루틴 한도를 저장했어요' : '핵심 루틴을 비웠어요');
    },
    rlreset: function (v, el) {
      var w = el.closest('.sheetwrap');
      w.rlim = routineLimitsDefault(ui.ym);
      drawRoutineLimits(w);
      toast('기본 추천 항목으로 채웠어요 · 저장을 누르면 이대로 남아요');
    },
    /* '지출 분류별' 목록의 '식비 전체' — 세부 식비를 펼치고 접기 (누른 줄이 화면 밖으로 밀리지 않게) */
    'sum-food': function (v, el) { toggleSumRow('openCats', el.getAttribute('data-cat'), 'sum-food', 'data-cat'); },
    /* 설정에 없는 분류 정리 */
    catclean: function (v, el) { openCatCleanSheet(el.getAttribute('data-cat')); },
    catcleanback: function (v, el) { drawCatClean(el.closest('.sheetwrap'), el.getAttribute('data-cat')); },
    catmerge: function (v, el) { doCatMerge(el.getAttribute('data-cat'), el.getAttribute('data-to'), el); },
    catmergepick: function (v, el) {
      var sel = $('#cleanTo', el.closest('.sheetwrap'));
      if (sel) doCatMerge(el.getAttribute('data-cat'), sel.value, el);
    },
    cathide: function (v, el) {
      var name = el.getAttribute('data-cat');
      var hid = S.settings.hiddenCats || (S.settings.hiddenCats = []);
      if (hid.indexOf(name) < 0) hid.push(name);
      save({ render: false });
      closeSheet(el);
      render();
      toast('목록에서 숨겼어요 · 거래는 그대로예요');
    },
    catwipeask: function (v, el) { drawCatWipe(el.closest('.sheetwrap'), el.getAttribute('data-cat')); },
    /* 정리 화면의 거래 줄 → 그 거래만 고치기(분류 바꾸기) */
    catfix: function (v, el) {
      var t = (S.tx || []).find(function (x) { return x.id === v; });
      closeSheet(el);
      if (t) openTxSheet(t);
    },
    catwipego: function (v, el) {
      var name = el.getAttribute('data-cat');
      var before = (S.tx || []).length;
      S.tx = (S.tx || []).filter(function (t) { return (t.cat || '(분류 없음)') !== name; });
      var n = before - S.tx.length;
      S.settings.hiddenCats = (S.settings.hiddenCats || []).filter(function (x) { return x !== name; });
      save({ render: false });
      closeSheet(el);
      render();
      toast(n + '건을 지웠어요');
    },
    cathidden: function () { openHiddenCatsSheet(); },
    catunhide: function (v, el) {
      var name = el.getAttribute('data-cat');
      S.settings.hiddenCats = (S.settings.hiddenCats || []).filter(function (x) { return x !== name; });
      save({ render: false });
      closeSheet(el);
      render();
      toast('‘' + name + '’을(를) 다시 보여요');
    },
    'sum-method': function (v, el) { toggleSumRow('openMethods', el.getAttribute('data-method'), 'sum-method', 'data-method'); },
    year: function (v) { ui.year += parseInt(v, 10); render(); },
    yearnow: function () { ui.year = new Date().getFullYear(); render(); },
    tseg: function (v) { ui.trendSeg = v; render(); },
    txnew: function () { openTxSheet(null); },
    txopen: function (id) { var t = S.tx.find(function (x) { return x.id === id; }); if (t) openTxSheet(t); },
    /* 🔔 새로 추가된 내역 배너 — '확인'은 닫기, '내역 보기'는 거래 탭에서 그 줄을 강조해 보여 주고 본 것으로 표시 */
    'newtx-ack': function () {
      markTxSeen(unseenTxList().map(txIdOf));
      haptic(8);
      updateNewTxUI();
    },
    'newtx-view': function () {
      var list = unseenTxList();
      if (!list.length) { updateNewTxUI(); return; }
      var hl = {};
      list.forEach(function (t) { var id = txIdOf(t); if (id) hl[id] = 1; });
      var ymHas = list.some(function (t) { return Core.ymOf(t.date) === ui.ym; });
      markTxSeen(Object.keys(hl));
      ui.tab = 'list'; ui.listView = 'list';
      if (!ymHas) ui.ym = Core.ymOf(list[0].date) || ui.ym;
      ui.fKind = ''; ui.fCat = ''; ui.fMethod = ''; ui.q = '';
      ui.selDate = ''; ui.selWeek = null;
      newTxHL = hl;
      histPush();
      render();
      try {
        var el = document.querySelector('.tx.newtx');
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
      } catch (e) {}
      haptic(8);
    },
    fkind: function (v) { ui.fKind = v; render(); },
    fclear: function () { ui.q = ''; ui.fKind = ''; ui.fCat = ''; ui.fMethod = ''; render(); },

    /* 카드실적 탭 */
    perfsel: function (v) {
      v = v || 'all';
      if (v === ui.perfSel) { render(); return; }
      /* 카드 상세의 '< 한눈에' — 쌓아 둔 상세 칸을 되돌려 히스토리가 쌓이지 않게 */
      if (v === 'all' && histBackPerf()) return;
      ui.perfSel = v;
      if (v !== 'all') histPush();       /* 카드 상세도 한 칸 — 뒤로가기로 한눈에 */
      render();
    },
    perfsettings: function () { openPerfSettings(); },
    /* 💳 v63 결제 카드 추천 — 카테고리 칩 (화면 상태만 바꾸고 DB·기기 저장은 하지 않습니다) */
    cpkcat: function (v) {
      if (!v || v === ui.cpkCat) { renderKeep(); return; }
      ui.cpkCat = v;
      haptic(8);
      renderKeep();
    },
    /* 체크카드 혜택 메모 */
    cardnotes: function () { openCardNotesSheet(); },
    cnadd: function (v, el) {
      var w = el.closest('.sheetwrap'), list = readCardNotes(w);
      list.push({ name: '', reach: '', benefits: [] });
      w.cardNotes = list;
      drawCardNotes(w);
      var ins = $$('.cnName', w.body);
      if (ins.length) ins[ins.length - 1].focus();
    },
    cndel: function (v, el) {
      var w = el.closest('.sheetwrap'), list = readCardNotes(w);
      list.splice(parseInt(v, 10) || 0, 1);
      w.cardNotes = list;
      drawCardNotes(w);
    },
    cnsave: function (v, el) {
      var w = el.closest('.sheetwrap'), list = readCardNotes(w);
      if (list.length) S.settings.cardNotes = list;
      else delete S.settings.cardNotes;
      save({ render: false });
      w.close();
      renderKeep();
      toast(list.length ? '체크카드 혜택 메모를 저장했어요' : '카드가 없어 기본 메모로 돌아갔어요');
    },
    perfsave: function (v, el) {
      var w = el.closest('.sheetwrap'), goals = {};
      $$('.cgGoal', w).forEach(function (inp) {
        var k = inp.getAttribute('data-k');
        var al = $('.cgAlias[data-k="' + k + '"]', w);
        var cur = (S.settings.cardGoals || {})[k] || {};
        goals[k] = {
          goal: Math.max(0, Math.round(Core.num(inp.value))),
          alias: (al && al.value.trim()) || cur.alias || k
        };
      });
      S.settings.cardGoals = goals;
      save({ render: false });
      w.close();
      ui.perfSel = 'all';
      render();
      toast('카드실적 설정을 저장했어요');
    },
    perfprev: function (id) {
      var t = (S.tx || []).filter(function (x) { return x.id === id; })[0];
      if (!t) return;
      t.prepaid = !t.prepaid;
      save({ render: false });
      renderKeep();
      haptic(8);
      toast(t.prepaid ? '선결로 표시했어요' : '선결 표시를 풀었어요');
    },
    ppsave: function (v, el) {
      var inp = $('#ppAmt');
      var n = Math.max(0, Math.round(Core.num(inp && inp.value)));
      var row = null, key = el.getAttribute('data-v');
      perfData().rows.forEach(function (r) { if (r.key === key) row = r; });
      var mk = row ? (row.method || row.label) : key;
      var pre = S.settings.cardPrepay || (S.settings.cardPrepay = {});
      if (!pre[ui.ym]) pre[ui.ym] = {};
      if (n) pre[ui.ym][mk] = n; else delete pre[ui.ym][mk];
      if (!Object.keys(pre[ui.ym]).length) delete pre[ui.ym];
      save({ render: false });
      renderKeep();
      toast(n ? '직접 선결 금액을 ' + Core.money(n) + '원으로 했어요' : '직접 선결 금액을 비웠어요');
    },
    perfimg: function (key) {
      var inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*';
      inp.onchange = function () {
        var f = inp.files && inp.files[0]; if (!f) return;
        perfReadImage(f, function (url) {
          if (!url) { toast('그림을 읽지 못했어요'); return; }
          if (!S.cardImgs) S.cardImgs = {};
          S.cardImgs[key] = url;
          save({ render: false });
          if (Cloud.ready) {
            Cloud.setCardImg(key, url).then(function (ok) {
              toast(ok ? '카드 그림을 바꿨어요' : '이 기기에만 바뀌었어요 · 연결을 확인해 주세요');
            });
          } else toast('이 기기에만 바뀌었어요');
          renderKeep();
        });
      };
      inp.click();
    },

    /* 분류·결제수단 관리 */
    catsheet: function () { openCatSheet(); },
    catseg: function (v, el) { var w = el.closest('.sheetwrap'); w.catState.seg = v; w.redraw(); },
    catadd: function (v, el) {
      var w = el.closest('.sheetwrap'), inp = $('#catNew', w), name = (inp.value || '').trim();
      if (!name) { toast('이름을 적어 주세요'); return; }
      var seg = w.catState.seg;
      if (seg === 'exp') { if (S.settings.expCats.some(function (c) { return c.name === name; })) return toast('이미 있어요'); S.settings.expCats.push({ name: name, budget: 0 });
        S.settings.hiddenCats = (S.settings.hiddenCats || []).filter(function (n) { return n !== name; }); }
      else if (seg === 'inc') { if (S.settings.incCats.indexOf(name) >= 0) return toast('이미 있어요'); S.settings.incCats.push(name); }
      else { if (S.settings.methods.indexOf(name) >= 0) return toast('이미 있어요'); S.settings.methods.push(name); }
      save({ render: false }); w.redraw(); toast('추가했어요');
    },
    catedit: function (v, el) {
      var w = el.closest('.sheetwrap'), seg = w.catState.seg;
      var name = window.prompt('새 이름', v);
      if (name === null) return;
      name = name.trim(); if (!name || name === v) return;
      if (seg === 'exp') { var c = S.settings.expCats.find(function (x) { return x.name === v; }); if (c) c.name = name; }
      else if (seg === 'inc') { var i = S.settings.incCats.indexOf(v); if (i >= 0) S.settings.incCats[i] = name; }
      else { var j = S.settings.methods.indexOf(v); if (j >= 0) S.settings.methods[j] = name; }
      save({ render: false }); w.redraw();
    },
    catdel: function (v, el) {
      var w = el.closest('.sheetwrap'), seg = w.catState.seg;
      if (!window.confirm('"' + v + '" 을(를) 목록에서 지울까요?\n이미 적은 거래의 이름은 그대로 남아요.')) return;
      if (seg === 'exp') S.settings.expCats = S.settings.expCats.filter(function (c) { return c.name !== v; });
      else if (seg === 'inc') S.settings.incCats = S.settings.incCats.filter(function (x) { return x !== v; });
      else S.settings.methods = S.settings.methods.filter(function (x) { return x !== v; });
      save({ render: false }); w.redraw();
    },
    catup: function (v, el) { moveItem(el.closest('.sheetwrap').catState.seg, v, -1, el); },
    catdown: function (v, el) { moveItem(el.closest('.sheetwrap').catState.seg, v, 1, el); },

    /* 예산 */
    budgetsheet: function () { openBudgetSheet(); },
    budsave: function (v, el) {
      var w = el.closest('.sheetwrap');
      $$('.budin', w).forEach(function (inp) {
        var i = parseInt(inp.getAttribute('data-i'), 10);
        if (S.settings.expCats[i]) S.settings.expCats[i].budget = Core.num(inp.value);
      });
      save(); w.close(); toast('예산을 저장했어요'); render();
    },
    monthbudget: function () { openMonthBudgetSheet(); },
    mbfill: function (v, el) {
      var inp = $('#mbVal', el.closest('.sheetwrap'));
      if (inp) { inp.value = amtValue(v); try { inp.focus(); } catch (e) {} }
    },
    mbsave: function (v, el) {
      var w = el.closest('.sheetwrap'), inp = $('#mbVal', w);
      var n = Math.round(Core.num(inp && inp.value));
      if (!isFinite(n) || n < 0) n = 0;
      S.settings.monthBudget = n;
      save();
      if (w && w.close) w.close();
      toast(n ? '이번 달 예산을 ' + Core.money(n) + '원으로 했어요' : '예산을 비웠어요');
    },
    mbclear: function (v, el) {
      var w = el.closest('.sheetwrap');
      S.settings.monthBudget = 0;
      save();
      if (w && w.close) w.close();
      toast('예산을 비웠어요');
    },
    harubasis: function () {
      S.settings.budgetBasis = (S.settings.budgetBasis === 'all' ? 'var' : 'all');
      save({ render: false });
      renderKeep();
      toast(S.settings.budgetBasis === 'all' ? '고정비까지 넣어 계산해요' : '고정비를 빼고 계산해요');
    },

    /* 자산 */
    assetmon: function () { openAssetSheet(ui.ym); },
    assetopen: function (ym) { openAssetSheet(ym); },
    assetsave: function (v, el) {
      var w = el.closest('.sheetwrap');
      var ym = ($('#aYm', w).value || '').trim();
      if (!/^\d{4}-\d{2}$/.test(ym)) { toast('연월을 2026-11 처럼 적어 주세요'); return; }
      var vals = $$('.av', w).map(function (i) { return Core.num(i.value); });
      S.assets[ym] = { v: vals, debt: Core.num($('#aDebt', w).value) };
      var start = S.settings.assetStart;
      if (!start || ym < start) S.settings.assetStart = ym;
      save(); w.close(); toast(ym + ' 자산을 저장했어요');
    },
    assetcols: function () { openAssetColsSheet(); },
    colsave: function (v, el) {
      var w = el.closest('.sheetwrap');
      S.settings.assetCols = $$('.colin', w).map(function (i) { return i.value.trim() || '항목'; });
      var st = ($('#aStart', w).value || '').trim();
      if (/^\d{4}-\d{2}$/.test(st)) S.settings.assetStart = st;
      save(); w.close(); toast('항목명을 저장했어요');
    },
    assetclear: function () {
      if (!window.confirm('엑셀에 있던 예시 자산 숫자를 지울까요?\n(직접 적은 숫자도 함께 지워져요)')) return;
      Object.keys(S.assets).forEach(function (k) { if (S.assets[k].ex) delete S.assets[k]; });
      save(); toast('예시 자산을 지웠어요');
    },

    /* 고정비 */
    fixednew: function () { openFixedSheet(null); },
    fixededit: function (id) { var f = S.fixed.find(function (x) { return x.id === id; }); if (f) openFixedSheet(f); },
    fixeddel: function (id) {
      var f = S.fixed.find(function (x) { return x.id === id; });
      if (!f || !window.confirm('"' + f.item + '"을(를) 고정비 목록에서 완전히 지울까요?\n(이번 달 말일 고정비 묶음에 들어 있으면 그 묶음 금액에서도 빠져요)')) return;
      S.fixed = S.fixed.filter(function (x) { return x.id !== id; });
      var r = syncBatchFixed(ui.ym);
      save(); toast('고정비 목록에서 지웠어요' + syncNote(r));
    },
    fixedclear: function () {
      S.fixed = S.fixed.filter(function (f) { return !f.ex; });
      var r = syncBatchFixed(ui.ym);
      save(); toast('예시 고정비를 지웠어요' + syncNote(r));
    },
    /* 고정비 순서 바꾸기 — S.fixed 배열에서 바로 위/아래 항목과 자리를 맞바꿔 저장(클라우드에도 순서가 남습니다) */
    fixedup: function (id) { moveFixed(id, -1); },
    fixeddown: function (id) { moveFixed(id, 1); },
    fixedput: function (id) {
      var f = S.fixed.find(function (x) { return x.id === id; });
      if (!f) return;
      var mm = ui.ym.slice(5, 7), p = null;
      Core.fixedPlan(S, ui.ym).forEach(function (x) { if (x.f.id === id) p = x; });
      var amount = p ? p.amount : Core.num(f.amount);
      if (!(amount > 0)) { toast('금액을 먼저 적어 주세요'); return; }
      if (p && (p.beforeStart || p.afterEnd)) { toast('이 달에는 나가지 않는 고정비예요'); return; }
      if (p && p.dup) { toast('이번 달엔 이미 들어가 있어요'); return; }
      var dim = Core.daysInMonth(ui.ym), day = Math.min(dim, Math.max(1, parseInt(f.day, 10) || 1));
      var newId = uid();
      S.tx.push({ id: newId, fixedId: f.id, date: ui.ym + '-' + (day < 10 ? '0' + day : day), kind: '지출', cat: f.cat,
        item: f.item, amount: amount, method: f.method, memo: fixedMemo(p), createdAt: Date.now() });
      noteOwnTxSeen(newId);
      save(); toast((f.item || '고정비') + ' ' + Core.money(amount) + '원을 ' + mm + '월에 넣었어요');
    },
    fixedtake: function (id) {
      var mm = ui.ym.slice(5, 7), p = null;
      Core.fixedPlan(S, ui.ym).forEach(function (x) { if (x.f.id === id) p = x; });
      if (!p || !p.dupTx) { toast('이번 달에 들어간 항목이 아니에요'); return; }
      var t = p.dupTx, msg;
      if (t.fixedIds && t.fixedIds.length) {
        /* 일괄 묶음 1건에 들어 있는 항목 — 줄에서 빼면 묶음 전체가 빠지므로 미리 알립니다 */
        msg = '이 항목은 ' + mm + '월 고정비 묶음 거래에 들어 있어요.\n묶음 1건(' + t.fixedIds.length + '항목, ' + Core.money(Math.abs(Core.num(t.amount))) + '원)을 ' + mm + '월 거래내역에서 뺄까요?\n(묶인 고정비 ' + t.fixedIds.length + '건이 모두 이번 달 아직으로 돌아가요)';
      } else if (p.zero) {
        msg = '"' + p.f.item + '"의 0원 거래를 ' + mm + '월 거래내역에서 뺄까요?';
      } else {
        msg = '"' + p.f.item + '"을(를) ' + mm + '월 거래내역에서 뺄까요?\n(고정비 목록에는 그대로 남아요)';
      }
      if (!window.confirm(msg)) return;
      S.tx = S.tx.filter(function (x) { return x !== t; });
      save(); toast('1건을 ' + mm + '월에서 뺐어요');
    },
    fixedapply: function () {
      var plan = Core.fixedPlan(S, ui.ym);
      var adds = plan.filter(function (p) { return !p.ex && !p.zero && !p.dup && !p.beforeStart && !p.afterEnd; });
      var dups = plan.filter(function (p) { return !p.ex && p.dup; }).length;
      var zeros = plan.filter(function (p) { return !p.ex && p.zero; }).length;
      if (!adds.length) { toast(dups ? '이번 달엔 이미 다 넣었어요' : '넣을 고정비가 없어요'); return; }
      var sum = adds.reduce(function (s, p) { return s + p.amount; }, 0);
      var dim = Core.daysInMonth(ui.ym);
      if (!window.confirm(ui.ym + ' 말일(' + dim + '일)에 고정비 ' + adds.length + '건(총 ' + Core.money(sum) + '원)을 1건으로 묶어 넣을까요?' +
        (dups ? '\n이미 넣은 ' + dups + '건은 건너뜁니다.' : '') +
        (zeros ? '\n금액이 비어 있는 ' + zeros + '건은 빼고 넣어요.' : ''))) return;
      /* 말일 1건으로 묶기 — fixedId 는 truthy('__batch__')로 두어 고정비 제외 판정(하루치·무지출)이 그대로 돌고,
         어떤 항목들이 묶였는지는 fixedIds 로 남깁니다. 결제수단은 '현금'이라 카드 청구액에 섞이지 않아요. */
      var batchId = uid();
      S.tx.push({
        id: batchId, fixedId: '__batch__', fixedIds: adds.map(function (p) { return p.f.id; }),
        date: ui.ym + '-' + (dim < 10 ? '0' + dim : dim),
        kind: '지출', cat: '고정비', item: '고정비 (' + adds.length + '건)', amount: sum,
        method: '현금', memo: '고정비 일괄 (' + adds.length + '건)', createdAt: Date.now()
      });
      noteOwnTxSeen(batchId);
      save(); toast('고정비 ' + adds.length + '건(' + Core.money(sum) + '원)을 ' + dim + '일 1건으로 넣었어요');
    },
    fixedunapply: function () {
      var plan = Core.fixedPlan(S, ui.ym), mm = ui.ym.slice(5, 7);
      var dups = plan.filter(function (p) { return !p.ex && p.dupTx; });
      if (!dups.length) { toast('이번 달에서 뺄 고정비가 없어요'); return; }
      /* 여러 항목이 같은 묶음 1건을 가리키므로 거래는 한 번만 담습니다 */
      var set = [], batchItems = 0, nBatch = 0;
      dups.forEach(function (p) {
        if (set.indexOf(p.dupTx) >= 0) return;
        set.push(p.dupTx);
        if (p.dupTx.fixedIds && p.dupTx.fixedIds.length) { batchItems += p.dupTx.fixedIds.length; nBatch++; }
      });
      var sum = set.reduce(function (s, t) { return s + Math.abs(Core.num(t.amount)); }, 0);
      var what = (nBatch && !(set.length - nBatch)) ? '고정비 묶음 ' + nBatch + '건(' + batchItems + '항목, ' + Core.money(sum) + '원)'
        : '이번 달에 들어간 고정비 ' + set.length + '건(' + Core.money(sum) + '원)';
      if (!window.confirm(ui.ym + ' 거래내역에서 ' + what + '을 뺄까요?\n(고정비 목록은 남고 이번 달 거래내역에서만 빠져요)')) return;
      var before = S.tx.length;
      S.tx = S.tx.filter(function (t) { return set.indexOf(t) < 0; });
      save(); toast((before - S.tx.length) + '건을 ' + mm + '월에서 뺐어요');
    },
    xcat: function (v, el) { var w = el.closest('.sheetwrap'); w.state.d.cat = v; w.state.d.cat = v; el.parentNode.querySelectorAll('.chip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-v') === v); }); },
    xmethod: function (v, el) { var w = el.closest('.sheetwrap'); w.state.d.method = v; el.parentNode.querySelectorAll('.chip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-v') === v); }); },
    xsave: function (v, el) {
      var w = el.closest('.sheetwrap'), d = w.state.d;
      var item = $('#xItem', w).value.trim(), amount = Core.num($('#xAmount', w).value);
      if (!item) { toast('항목을 적어 주세요'); return; }
      if (!amount) { toast('금액을 적어 주세요'); return; }
      var rec = { id: d.id || uid(), item: item, cat: d.cat, amount: amount, method: d.method,
        day: $('#xDay', w).value.trim(), memo: $('#xMemo', w).value.trim() };
      if (d.startYm) rec.startYm = d.startYm;
      if (d.endYm) rec.endYm = d.endYm;
      if (d.amort) rec.amort = d.amort;
      if (d.id) { var i = S.fixed.findIndex(function (x) { return x.id === d.id; }); if (i >= 0) S.fixed[i] = rec; }
      else S.fixed.push(rec);
      /* 고정비를 고치거나 더하면 그 달 말일 묶음 거래 금액도 함께 맞춥니다 (v36) */
      var sr = syncBatchFixed(ui.ym);
      save(); w.close(); toast('저장했어요' + syncNote(sr));
    },
    xdel: function (v, el) {
      var w = el.closest('.sheetwrap'), d = w.state.d;
      if (!window.confirm('이 고정비를 지울까요?\n(이번 달 말일 고정비 묶음에 들어 있으면 그 묶음 금액에서도 빠져요)')) return;
      S.fixed = S.fixed.filter(function (x) { return x.id !== d.id; });
      var sr = syncBatchFixed(ui.ym);
      save(); w.close(); toast('지웠어요' + syncNote(sr));
    },

    /* PIN */
    pintoggle: function () {
      if (S.auth && S.auth.pinHash) {
        if (!window.confirm('PIN 잠금을 끌까요?\n(다음부터 앱을 열 때 PIN을 묻지 않아요)')) return;
        S.auth = null; save(); toast('PIN 잠금을 껐어요');
      } else openPinSheet('set');
    },
    pinchange: function () { openPinSheet('change'); },
    pinsave: function (mode, el) {
      var w = el.closest('.sheetwrap');
      var oldV = mode === 'change' ? $('#pinOld', w).value : null;
      var a = $('#pinNew', w).value, b = $('#pinNew2', w).value;
      if (!/^\d{4}$/.test(a)) { toast('4자리 숫자로 정해 주세요'); return; }
      if (a !== b) { toast('두 번 적은 PIN이 달라요'); return; }
      var go = function () {
        var salt = Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 10);
        pinDigest(a, salt).then(function (hash) {
          S.auth = { salt: salt, pinHash: hash, updatedAt: Date.now() };
          save(); w.close(); toast('PIN을 저장했어요');
        });
      };
      if (mode === 'change') {
        pinDigest(oldV || '', (S.auth || {}).salt || '').then(function (h) {
          if (h !== (S.auth || {}).pinHash) { toast('지금 PIN이 맞지 않아요'); return; }
          go();
        });
      } else go();
    },
    lockkey: function (v) { lockKey(v); },

    /* 엑셀·백업 */
    xlsx: function () { exportXlsx(); },
    jsonout: function () { download('가계부_백업_' + Core.todayStr() + '.json', JSON.stringify(S, null, 1)); toast('백업 파일을 내려받았어요'); },
    jsonin: function () {
      var inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json,application/json';
      inp.onchange = function () {
        var f = inp.files && inp.files[0]; if (!f) return;
        f.text().then(function (txt) {
          try {
            var d = JSON.parse(txt);
            if (!d.tx && !d.settings) throw new Error('bad');
            if (!window.confirm('지금 가계부를 이 파일로 바꿀까요? (' + ((d.tx || []).length) + '건)')) return;
            S = normalize(d); save(); toast('가져왔어요');
          } catch (e) { toast('가계부 파일이 아니에요'); }
        });
      };
      inp.click();
    },
    seedreload: function () {
      fetchSeed().then(function (seed) {
        if (!seed) { toast('seed-ledger.json 을 찾지 못했어요 (공개 저장소에는 없어요)'); return; }
        if (!window.confirm('엑셀 원본 ' + (seed.tx || []).length + '건으로 다시 채울까요?\n지금 적은 내용은 사라져요.')) return;
        S = fromSeed(seed); save(); toast('엑셀 자료를 다시 불러왔어요');
      });
    },
    resetall: function () {
      if (!window.confirm('모든 기록을 지울까요? 되돌릴 수 없어요.')) return;
      if (!window.confirm('정말 지울까요? 먼저 JSON 백업을 받아 두셨나요?')) return;
      S = emptyState(); save(); toast('비웠어요');
    },

    /* 클라우드 */
    cloud: function () { openCloudSheet(); },
    cloudlogin: function (v, el) {
      var w = el.closest('.sheetwrap');
      var email = $('#cEmail', w).value.trim(), pw = $('#cPw', w).value;
      ui.skipPin = true;
      Cloud.signIn(email, pw).then(function () { if (w && w.close) w.close(); hideGate(); toast('연결됐어요'); })
        .catch(function (e) { ui.skipPin = false; toast('로그인하지 못했어요'); });
    },
    cloudsignout: function (v, el) {
      var w = el.closest('.sheetwrap');
      if (w && w.close) w.close();
      /* 로그아웃하면 onUser 가 이어받아 로그인 화면을 다시 보여 줍니다 */
      firebase.app('budget').auth().signOut().catch(function () { toast('로그아웃하지 못했어요'); });
    }
  };

  function moveItem(seg, name, dir, el) {
    var arr = seg === 'exp' ? S.settings.expCats.map(function (c) { return c.name; }) : seg === 'inc' ? S.settings.incCats : S.settings.methods;
    var i = arr.indexOf(name), j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    if (seg === 'exp') { var tmp = S.settings.expCats[i]; S.settings.expCats[i] = S.settings.expCats[j]; S.settings.expCats[j] = tmp; }
    else if (seg === 'inc') { var t2 = S.settings.incCats[i]; S.settings.incCats[i] = S.settings.incCats[j]; S.settings.incCats[j] = t2; }
    else { var t3 = S.settings.methods[i]; S.settings.methods[i] = S.settings.methods[j]; S.settings.methods[j] = t3; }
    save({ render: false });
    var w = el.closest('.sheetwrap'); w.redraw();
  }

  /* 서비스 워커 (https 에서만) */
  try {
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
    }
  } catch (e) {}

  /* 시작 */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* 검산·확인용(테스트)에서 쓸 수 있게 */
  window.__budget = { get S() { return S; }, get ui() { return ui; }, act: ACT, Core: Core, sha256Hex: sha256Hex,
    render: render, normalize: normalize, fromSeed: fromSeed, pinDigest: pinDigest, Cloud: Cloud, syncBatchFixed: syncBatchFixed,
    unseenTxList: unseenTxList, syncNewTx: syncNewTx,
    showGate: showGate, hideGate: hideGate, showSplash: showSplash, hideSplash: hideSplash, emptyState: emptyState,
    views: { summary: viewSummary, list: viewList, trend: viewTrend, fixed: viewFixed, perf: viewPerf, insurance: viewInsurance, settings: viewSettings, bars: svgBars,
      calendar: viewCalendar, txlist: viewTxList, weekBars: weekBars, calAmt: calAmt, haru: haruchiCard } };
})();
