/* ============================================================
   core.js — 가계부 계산 엔진 (화면과 무관한 순수 계산)
   ------------------------------------------------------------
   · 엑셀 「월간요약·연간추이·자산추이」의 수식과 같은 규칙을 씁니다.
   · 규칙
       구분 = 지출 / 수입 / 이체 / 카드할인 / 할부
       실질 지출 = 지출 + 할부 + 카드할인      (카드할인은 음수로 넣어 차감)
       수지     = 수입 − 실질 지출
       저축률   = 수지 ÷ 수입                  (수입이 0이면 계산 안 함)
       이체     = 내 계좌끼리 옮긴 돈 → 합계에서 제외
   · 이 파일은 브라우저(app.js)와 검산 스크립트가 함께 씁니다.
   ============================================================ */
var Core = (function () {
  'use strict';

  var OUTGOING = { '지출': 1, '할부': 1 };   // 실제로 나간 돈
  var KINDS = ['지출', '수입', '이체', '카드할인', '할부'];

  /* ---------- 날짜 ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymOf(dateStr) { return String(dateStr || '').slice(0, 7); }
  function todayStr(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function addMonths(ym, n) {
    var y = parseInt(ym.slice(0, 4), 10), m = parseInt(ym.slice(5, 7), 10) - 1 + n;
    var d = new Date(y, m, 1);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1);
  }
  function monthLabel(ym) { return parseInt(ym.slice(5, 7), 10) + '월'; }
  function dayLabel(dateStr) {
    var w = ['일', '월', '화', '수', '목', '금', '토'][new Date(dateStr + 'T00:00:00').getDay()];
    return parseInt(dateStr.slice(5, 7), 10) + '/' + parseInt(dateStr.slice(8, 10), 10) + ' (' + w + ')';
  }
  function daysInMonth(ym) {
    return new Date(parseInt(ym.slice(0, 4), 10), parseInt(ym.slice(5, 7), 10), 0).getDate();
  }

  /* ---------- 숫자 ---------- */
  /* 쉼표가 찍힌 입력값("1,500,000")도 그대로 숫자로 읽습니다 — 금액 입력칸 자동 쉼표용 */
  function num(v) {
    if (typeof v === 'string') v = v.replace(/[\s,]/g, '');
    v = Number(v);
    return isFinite(v) ? v : 0;
  }
  function money(v) { return String(Math.round(num(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function signed(v) {
    var n = Math.round(num(v));
    return (n > 0 ? '+' : n < 0 ? '−' : '') + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function won(v) { return money(v) + '원'; }
  function signedWon(v) { return signed(v) + '원'; }
  function pct(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v * 100).toFixed(digits === undefined ? 0 : digits) + '%';
  }
  function absSum(list, f) { var s = 0; for (var i = 0; i < list.length; i++) s += num(f ? f(list[i]) : list[i]); return s; }

  /* ---------- 목록 ---------- */
  function txOf(S, ym) {
    var out = [];
    var list = (S && S.tx) || [];
    for (var i = 0; i < list.length; i++) if (ymOf(list[i].date) === ym) out.push(list[i]);
    return out;
  }

  /* ---------- 한 달 요약 ---------- */
  function stats(S, ym) {
    var list = txOf(S, ym), r = {
      ym: ym, income: 0, expense: 0, installment: 0, discount: 0, transfer: 0,
      real: 0, balance: 0, saveRate: null, count: list.length,
      byKind: { '지출': 0, '수입': 0, '이체': 0, '카드할인': 0, '할부': 0 }
    };
    for (var i = 0; i < list.length; i++) {
      var t = list[i], a = num(t.amount);
      if (r.byKind[t.kind] === undefined) r.byKind[t.kind] = 0;
      r.byKind[t.kind] += a;
      if (t.kind === '수입') r.income += a;
      else if (t.kind === '지출') r.expense += a;
      else if (t.kind === '할부') r.installment += a;
      else if (t.kind === '카드할인') r.discount += a;
      else if (t.kind === '이체') r.transfer += a;
    }
    r.real = r.expense + r.installment + r.discount;         // 지출 + 할부 + 카드할인
    r.balance = r.income - r.real;                            // 수지
    r.saveRate = r.income ? r.balance / r.income : null;      // 저축률
    return r;
  }

  /* ---------- 지출 분류별 (이번 달 · 전월 · 예산) ---------- */
  function catSummary(S, ym, opts) {
    opts = opts || {};
    var cats = (S.settings.expCats || []).slice();
    var hidden = S.settings.hiddenCats || [];
    var names = {}, rows = [], i;
    for (i = 0; i < cats.length; i++) { names[cats[i].name] = 1; rows.push({ name: cats[i].name, budget: num(cats[i].budget) }); }
    /* '고정비' 는 고정비 일괄 넣기가 만드는 분류라 설정(expCats)에 없어도 '설정에 없음'으로 보지 않습니다.
       정상 분류처럼 집계하고(예산 0), 목록에서 숨긴 이름일 때만 올리지 않아요. */
    if (!names['고정비'] && hidden.indexOf('고정비') < 0) { names['고정비'] = 1; rows.push({ name: '고정비', budget: 0 }); }
    var cur = txOf(S, ym), prev = txOf(S, addMonths(ym, -1));
    var extra = {};
    function addTo(list, field) {
      for (var k = 0; k < list.length; k++) {
        var t = list[k];
        if (!OUTGOING[t.kind]) continue;
        var nm = t.cat || '(분류 없음)';
        if (!names[nm]) { extra[nm] = 1; continue; }
        for (var j = 0; j < rows.length; j++) if (rows[j].name === nm) { rows[j][field] += num(t.amount); break; }
      }
    }
    for (i = 0; i < rows.length; i++) { rows[i].now = 0; rows[i].prev = 0; }
    addTo(cur, 'now'); addTo(prev, 'prev');
    var extraNames = Object.keys(extra);
    /* 목록에서 숨긴 이름은 표에 올리지 않습니다(거래·합계는 그대로) */
    for (i = 0; i < extraNames.length; i++) {
      if (hidden.indexOf(extraNames[i]) >= 0) continue;
      rows.push({ name: extraNames[i], budget: 0, now: 0, prev: 0, unknown: true });
    }
    if (extraNames.length) {
      // 설정에 없는 분류의 금액도 빠지지 않게 다시 담는다
      var fill = function (list, field) {
        for (var k = 0; k < list.length; k++) {
          var t = list[k]; if (!OUTGOING[t.kind]) continue;
          var nm = t.cat || '(분류 없음)';
          if (names[nm]) continue;
          for (var j = 0; j < rows.length; j++) if (rows[j].name === nm) { rows[j][field] += num(t.amount); break; }
        }
      };
      for (i = 0; i < rows.length; i++) { rows[i].now = 0; rows[i].prev = 0; }
      addTo(cur, 'now'); addTo(prev, 'prev'); fill(cur, 'now'); fill(prev, 'prev');
    }
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      r.diff = r.now - r.prev;
      r.diffRate = r.prev ? r.diff / Math.abs(r.prev) : null;
      r.useRate = r.budget ? r.now / r.budget : null;
    }
    rows = rows.filter(function (r) { return opts.all || r.now || r.prev || r.budget; });
    rows.sort(function (a, b) { return b.now - a.now || b.prev - a.prev; });
    return rows;
  }

  /* ---------- 결제수단별 (사용액 · 카드할인 · 실제 청구액) ---------- */
  function methodSummary(S, ym) {
    var list = (S.settings.methods || []).slice(), rows = [], i;
    for (i = 0; i < list.length; i++) rows.push({ name: list[i], used: 0, discount: 0, billed: 0 });
    var cur = txOf(S, ym);
    var seen = {};
    for (i = 0; i < cur.length; i++) {
      var t = cur[i];
      if (!(OUTGOING[t.kind] || t.kind === '카드할인')) continue;
      var nm = t.method || '(결제수단 없음)';
      var row = null;
      for (var j = 0; j < rows.length; j++) if (rows[j].name === nm) { row = rows[j]; break; }
      if (!row) { row = { name: nm, used: 0, discount: 0, billed: 0, unknown: true }; rows.push(row); }
      if (OUTGOING[t.kind]) row.used += num(t.amount); else row.discount += num(t.amount);
    }
    var total = { name: '합계', used: 0, discount: 0, billed: 0 };
    for (i = 0; i < rows.length; i++) { rows[i].billed = rows[i].used + rows[i].discount; total.used += rows[i].used; total.discount += rows[i].discount; total.billed += rows[i].billed; }
    return { rows: rows, total: total };
  }

  /* ---------- 요약 행을 눌렀을 때 펼칠 내역 (합계 함수와 똑같은 기준) ----------
     catSummary 는 지출·할부만 합산하므로(catSummary 안의 OUTGOING), 펼친 목록도
     지출·할부만 담아야 행 금액과 1원까지 맞아떨어집니다. 카드할인은 분류 없이
     결제수단 쪽(methodSummary)에서 청구액에 반영되므로 여기 넣지 않아요. */
  function byDateId(a, b) {
    return (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
  }
  function catTx(S, ym, name) {
    var list = txOf(S, ym), out = [], i;
    for (i = 0; i < list.length; i++) {
      var t = list[i];
      if (!OUTGOING[t.kind]) continue;                       // 지출 · 할부만
      if ((t.cat || '(분류 없음)') !== name) continue;
      out.push(t);
    }
    out.sort(byDateId);
    return out;
  }
  function methodTx(S, ym, name) {
    var list = txOf(S, ym), out = [], i;
    for (i = 0; i < list.length; i++) {
      var t = list[i];
      if (!(OUTGOING[t.kind] || t.kind === '카드할인')) continue;   // 사용액 + 할인 = 청구액
      if ((t.method || '(결제수단 없음)') !== name) continue;
      out.push(t);
    }
    out.sort(byDateId);
    return out;
  }

  /* ---------- 설정에 없는 분류 정리용 — 그 이름으로 적힌 거래 현황 ----------
     이름을 바꿀 때 몇 건·얼마인지, 어느 달에 있는지 먼저 보여 주려고 씁니다. */
  function catUsage(S, name) {
    var list = S.tx || [], out = { count: 0, sum: 0, months: [], ids: [] }, seen = {}, i;
    for (i = 0; i < list.length; i++) {
      var t = list[i];
      if ((t.cat || '(분류 없음)') !== name) continue;
      out.count++;
      if (OUTGOING[t.kind]) out.sum += num(t.amount);
      var ym = String(t.date || '').slice(0, 7);
      if (ym) seen[ym] = 1;
      if (t.id) out.ids.push(t.id);
    }
    out.months = Object.keys(seen).sort();
    return out;
  }

  /* ---------- 최근 6개월 추이 ---------- */
  function trend(S, ym, n) {
    n = n || 6;
    var out = [];
    for (var i = n - 1; i >= 0; i--) {
      var m = addMonths(ym, -i), st = stats(S, m);
      out.push({ ym: m, label: monthLabel(m), income: st.income, real: st.real, balance: st.balance });
    }
    return out;
  }

  /* ---------- 연간 ---------- */
  function yearTable(S, year) {
    var rows = [], tot = { income: 0, expense: 0, installment: 0, discount: 0, real: 0, balance: 0, transfer: 0 };
    for (var m = 1; m <= 12; m++) {
      var ym = year + '-' + pad(m), st = stats(S, ym);
      rows.push({ ym: ym, month: m, label: m + '월', income: st.income, real: st.real, balance: st.balance,
        saveRate: st.saveRate, real0: st.expense + st.installment, discount: st.discount, transfer: st.transfer, count: st.count });
      tot.income += st.income; tot.real += st.real; tot.balance += st.balance;
      tot.expense += st.expense; tot.installment += st.installment; tot.discount += st.discount; tot.transfer += st.transfer;
    }
    tot.saveRate = tot.income ? tot.balance / tot.income : null;
    var active = rows.filter(function (r) { return r.count > 0; });
    tot.months = active.length;
    tot.avgIncome = active.length ? tot.income / active.length : 0;
    tot.avgReal = active.length ? tot.real / active.length : 0;
    return { year: year, rows: rows, total: tot };
  }

  function yearCatTotals(S, year) {
    var map = {}, cats = (S.settings.expCats || []).slice(), i;
    for (i = 0; i < cats.length; i++) map[cats[i].name] = 0;
    var list = (S.tx || []);
    for (i = 0; i < list.length; i++) {
      var t = list[i];
      if (!OUTGOING[t.kind] || String(t.date).slice(0, 4) !== String(year)) continue;
      var nm = t.cat || '(분류 없음)';
      map[nm] = (map[nm] || 0) + num(t.amount);
    }
    var rows = [];
    for (var k in map) if (map[k]) rows.push({ name: k, total: map[k] });
    rows.sort(function (a, b) { return b.total - a.total; });
    return rows;
  }

  function yearsInData(S) {
    var set = {}, list = (S.tx || []);
    for (var i = 0; i < list.length; i++) set[String(list[i].date).slice(0, 4)] = 1;
    var ys = Object.keys(set).map(Number).sort();
    if (!ys.length) ys.push(new Date().getFullYear());
    return ys;
  }

  /* ---------- 자산 ---------- */
  function assetMonths(S) {
    return Object.keys((S && S.assets) || {}).filter(function (k) { return /^\d{4}-\d{2}$/.test(k); }).sort();
  }
  function assetRow(S, ym) {
    var cols = (S.settings.assetCols || []);
    var a = (S.assets || {})[ym];
    if (!a) return null;
    var v = (a.v || []), total = 0, parts = [];
    for (var i = 0; i < cols.length; i++) { var x = num(v[i]); total += x; parts.push({ name: cols[i], value: x }); }
    var debt = num(a.debt), net = total - debt;
    var prevYm = addMonths(ym, -1), prev = (S.assets || {})[prevYm];
    var prevNet = null;
    if (prev) {
      var pv = 0, pc = (prev.v || []);
      for (var j = 0; j < cols.length; j++) pv += num(pc[j]);
      prevNet = pv - num(prev.debt);
    }
    var delta = prevNet === null ? null : net - prevNet;
    return {
      ym: ym, parts: parts, total: total, debt: debt, net: net,
      prevNet: prevNet, delta: delta, deltaRate: (prevNet ? delta / Math.abs(prevNet) : null),
      monthBalance: stats(S, ym).balance, ex: !!a.ex
    };
  }
  function assetSeries(S) {
    var ms = assetMonths(S), out = [];
    for (var i = 0; i < ms.length; i++) { var r = assetRow(S, ms[i]); if (r) out.push(r); }
    return out;
  }
  function latestNetWorth(S, ym) {
    // 그 달 또는 그 이전 달 중 가장 최근에 적어 둔 순자산 (엑셀의 INDEX/MATCH와 같은 취지)
    var ms = assetMonths(S), best = null;
    for (var i = 0; i < ms.length; i++) if (ms[i] <= ym) best = ms[i];
    if (!best) return null;
    var r = assetRow(S, best);
    return r ? { ym: best, net: r.net, delta: r.delta, exact: best === ym } : null;
  }

  /* ---------- 점검: 구분과 분류가 어긋난 줄 / 설정에 없는 결제수단 ---------- */
  function issues(S, ym) {
    var expNames = {}, incNames = {}, methods = {}, i;
    var ec = S.settings.expCats || [], ic = S.settings.incCats || [], mt = S.settings.methods || [];
    for (i = 0; i < ec.length; i++) expNames[ec[i].name] = 1;
    for (i = 0; i < ic.length; i++) incNames[ic[i]] = 1;
    for (i = 0; i < mt.length; i++) methods[mt[i]] = 1;
    var list = ym ? txOf(S, ym) : (S.tx || []), out = [];
    for (i = 0; i < list.length; i++) {
      var t = list[i], reasons = [];
      /* '고정비' 는 앱이 일괄 넣기로 만드는 분류라 설정에 없어도 확인 대상이 아닙니다 */
      if ((t.kind === '지출' || t.kind === '할부') && t.cat && t.cat !== '고정비' && !expNames[t.cat]) reasons.push('분류 확인');
      if (t.kind === '수입' && t.cat && !incNames[t.cat]) reasons.push('분류 확인');
      if (!t.cat && (t.kind === '지출' || t.kind === '수입' || t.kind === '할부')) reasons.push('분류 없음');
      if (t.method && !methods[t.method]) reasons.push('결제수단 확인');
      if (reasons.length) out.push({ id: t.id, tx: t, reasons: reasons });
    }
    return out;
  }

  /* ---------- 고정비 → 그 달의 금액 (회차마다 줄어드는 대출) ---------- */
  /* 원금균등 상환 회차 k (0부터). 조건이 없거나 기간 밖이면 -1.
     · k = (그 달 연-시작 연)*12 + (그 달 월-시작 월) */
  function amortK(f, ym) {
    var am = f && f.amort;
    if (!am || !f.startYm || !ym) return -1;
    var P = num(am.principal), n = Math.round(num(am.months));
    if (!(P > 0) || !(n > 0)) return -1;
    var s = String(f.startYm), t = String(ym);
    var k = (parseInt(t.slice(0, 4), 10) - parseInt(s.slice(0, 4), 10)) * 12 +
            (parseInt(t.slice(5, 7), 10) - parseInt(s.slice(5, 7), 10));
    return (k >= 0 && k < n) ? k : -1;
  }

  /* 그 달에 실제로 나가는 고정비 금액
     · amort(원금균등)가 있으면 = round(P/n + (P - (P/n)*k) * rate/100/12)
       (1원 단위 반올림 — 네이버 대출계산기와 1원까지 같게 확인)
     · 그 밖에는 적어 둔 금액 그대로 */
  function fixedAmountForYm(f, ym) {
    if (!f) return 0;
    var k = amortK(f, ym);
    if (k < 0) return num(f.amount);
    var am = f.amort, P = num(am.principal), n = Math.round(num(am.months)), rate = num(am.rate);
    var per = P / n;
    return Math.round(per + (P - per * k) * (rate / 100 / 12));
  }

  /* ---------- 고정비 → 이번 달 반영 대상 ---------- */
  /* 고정비 넣기·빼기 판정
     · dup   : 이번 달 거래내역에 이미 들어가 있음 (한 건이 두 고정비에 겹쳐 잡히지 않게 used 로 표시)
     · zero  : 금액이 0원 이하인 고정비 — 새로 넣지 않고, 넣기/빼기 건수에도 세지 않습니다.
               (예전에 0원으로 들어간 거래가 남아 있으면 dupTx 로 잡아 개별 빼기·전체 빼기에서 지울 수 있게 합니다)
     · fixedId 로 넣은 거래를 가장 먼저 찾고, 없으면 예전처럼 항목명+금액으로 찾습니다.
     · 고정비 일괄 넣기는 말일 날짜의 '고정비 (N건)' 거래 1건이 여러 고정비를 담으므로,
       fixedId 뿐 아니라 fixedIds 배열 안의 각 id 도 같은 거래(dupTx)로 이어 줍니다.
       (한 거래가 여러 항목을 가리키는 것은 정상이라 used 로 막지 않습니다) */
  function fixedPlan(S, ym) {
    var fixed = S.fixed || [], tx = txOf(S, ym), out = [], used = {}, byFix = {}, i, j;
    for (i = 0; i < tx.length; i++) {
      var t0 = tx[i];
      if (!t0) continue;
      if (Array.isArray(t0.fixedIds)) {
        for (j = 0; j < t0.fixedIds.length; j++) {
          var fid0 = t0.fixedIds[j];
          if (fid0 && !byFix[fid0]) byFix[fid0] = t0;
        }
      }
      if (t0.fixedId && !byFix[t0.fixedId]) byFix[t0.fixedId] = t0;
    }
    for (i = 0; i < fixed.length; i++) {
      var f = fixed[i], dup = null;
      var amount = fixedAmountForYm(f, ym);
      var k = amortK(f, ym);
      var zero = num(amount) <= 0;
      /* 기간 밖: 시작 전(beforeStart) / 상환 끝난 뒤(afterEnd) — 그 달 합계·넣기에서 빠집니다 */
      var beforeStart = !!(f.startYm && String(ym) < String(f.startYm));
      var afterEnd = !!(f.endYm && String(ym) > String(f.endYm));
      if (f.id && byFix[f.id]) dup = byFix[f.id];
      if (!dup) {
        for (j = 0; j < tx.length; j++) {
          var t2 = tx[j], tk2 = t2.id || ('#' + j);
          if (used[tk2] || (Array.isArray(t2.fixedIds) && t2.fixedIds.length)) continue;
          if (t2.item && f.item && t2.item === f.item && num(t2.amount) === num(amount) && t2.kind !== '이체') { dup = t2; break; }
        }
      }
      if (dup && !(Array.isArray(dup.fixedIds) && dup.fixedIds.length)) used[dup.id || ('#' + tx.indexOf(dup))] = 1;
      out.push({
        f: f, amount: amount, dup: !!dup && !zero, dupTx: dup, ex: !!f.ex, zero: zero,
        beforeStart: beforeStart, afterEnd: afterEnd,
        round: k >= 0 ? { k: k + 1, n: Math.round(num(f.amort.months)) } : null
      });
    }
    return out;
  }

  /* ---------- 한 달 달력 · 주간 집계 (월~일 7열) ----------
     · 그 달(1일~말일)의 날짜만 담고, 앞뒤 빈 칸은 null 로 둡니다.
     · 주간 합계는 그 주에 속한 '그 달 날짜'만 더하므로
       모든 주간 합계의 합 = 그 달 실질 지출 stats().real 과 1원까지 같습니다.
     · 하루 금액도 월간 요약과 같은 규칙: 지출 + 할부 + 카드할인(음수).
       이체는 합계에서 빼고, 수입은 따로 셉니다. */
  function monthCalendar(S, ym) {
    var y = parseInt(ym.slice(0, 4), 10), m = parseInt(ym.slice(5, 7), 10);
    var dim = daysInMonth(ym);
    var lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;   // 월요일 시작 → 0
    var list = txOf(S, ym), byDate = {}, i, k;
    for (i = 0; i < list.length; i++) {
      var t = list[i], dt = String(t.date);
      if (!byDate[dt]) byDate[dt] = [];
      byDate[dt].push(t);
    }

    var cells = [];
    for (i = 0; i < lead; i++) cells.push(null);
    for (var d = 1; d <= dim; d++) {
      var date = ym + '-' + pad(d), txs = byDate[date] || [];
      var day = {
        date: date, day: d, dow: new Date(y, m - 1, d).getDay(),
        expense: 0, income: 0, count: txs.length, items: [], top: '', topCat: '', tx: txs
      };
      for (k = 0; k < txs.length; k++) {
        var a = num(txs[k].amount), kd = txs[k].kind;
        if (kd === '수입') day.income += a;
        else if (OUTGOING[kd] || kd === '카드할인') day.expense += a;
      }
      var outs = [];
      for (k = 0; k < txs.length; k++) if (OUTGOING[txs[k].kind]) outs.push(txs[k]);
      outs.sort(function (p, q) { return Math.abs(num(q.amount)) - Math.abs(num(p.amount)); });
      for (k = 0; k < outs.length && k < 3; k++) {
        day.items.push({
          item: outs[k].item || outs[k].cat || '', amount: num(outs[k].amount),
          cat: outs[k].cat || '', method: outs[k].method || '', id: outs[k].id
        });
      }
      if (day.items.length) { day.top = day.items[0].item; day.topCat = day.items[0].cat; }
      cells.push(day);
    }
    while (cells.length % 7) cells.push(null);

    var weeks = [], totalExpense = 0, totalIncome = 0, totalCount = 0, maxDay = 0, maxDayDate = '';
    for (var w = 0; w < cells.length / 7; w++) {
      var row = cells.slice(w * 7, w * 7 + 7), wExp = 0, wInc = 0, wCnt = 0, first = null, last = null;
      for (i = 0; i < 7; i++) {
        var c = row[i];
        if (!c) continue;
        if (first === null) first = c.day;
        last = c.day;
        wExp += c.expense; wInc += c.income; wCnt += c.count;
      }
      totalExpense += wExp; totalIncome += wInc; totalCount += wCnt;
      weeks.push({
        idx: w + 1, days: row, expense: wExp, income: wInc, count: wCnt,
        startDay: first, endDay: last, startDate: first === null ? '' : ym + '-' + pad(first),
        endDate: last === null ? '' : ym + '-' + pad(last),
        label: (w + 1) + '주',
        range: first === null ? '' : (first === last ? (m + '/' + first) : (m + '/' + first + '~' + last))
      });
    }
    for (i = 0; i < cells.length; i++) {
      var cc = cells[i];
      if (cc && cc.expense > maxDay) { maxDay = cc.expense; maxDayDate = cc.date; }
    }

    var maxWeek = 0, maxWeekIdx = 0, topWeek = null;
    for (i = 0; i < weeks.length; i++) {
      if (weeks[i].expense > maxWeek) { maxWeek = weeks[i].expense; maxWeekIdx = weeks[i].idx; topWeek = weeks[i]; }
    }
    var activeWeeks = weeks.filter(function (x) { return x.startDay !== null; });
    var spentDays = cells.filter(function (x) { return x && x.expense; }).length;

    return {
      ym: ym, month: m, days: dim, lead: lead, cells: cells, weeks: weeks,
      totalExpense: totalExpense, totalIncome: totalIncome, count: totalCount,
      maxWeek: maxWeek, maxWeekIdx: maxWeekIdx, topWeek: topWeek,
      avgWeek: activeWeeks.length ? totalExpense / activeWeeks.length : 0,
      avgDay: dim ? totalExpense / dim : 0,
      spentDays: spentDays,
      maxDay: maxDay, maxDayDate: maxDayDate
    };
  }

  /* ---------- 무지출 날 (2026-12-11 은혜님 기준) ----------
     · '고정비를 빼고 직접 쓴 돈'(변동 지출 = 지출·할부·카드할인 합계)이 0원 이하인 날을 무지출로 봅니다.
     · 고정비 거래 = fixedId 가 붙은 거래, 또는 이번 달 고정비 반영(fixedPlan 의 dupTx)으로 잡힌 거래.
     · 오늘 이후 날짜는 세지 않습니다. (오늘은 아직 안 끝났지만 지금까지 0원이면 무지출로 셉니다)
     반환 { count, fixedOnly, dates, map: {date: {fixed, variable, onlyFixed}} } */
  function noSpend(S, ym, today) {
    var plan = fixedPlan(S, ym), isFixed = {}, fixedTx = [], i;
    for (i = 0; i < plan.length; i++) {
      var p = plan[i];
      if (p && p.dupTx) { fixedTx.push(p.dupTx); if (p.dupTx.id) isFixed[p.dupTx.id] = 1; }
    }
    var cal = monthCalendar(S, ym), map = {}, dates = [], fixedOnly = 0;
    /* 기록이 하나도 없는 달(가계부를 쓰기 전 달)은 무지출로 세지 않습니다 */
    if (!cal.count) return { count: 0, fixedOnly: 0, dates: [], map: {} };
    for (i = 0; i < cal.cells.length; i++) {
      var c = cal.cells[i];
      if (!c) continue;
      if (today && String(c.date) > String(today)) continue;
      var fixed = 0, variable = 0, txs = c.tx || [];
      for (var j = 0; j < txs.length; j++) {
        var t = txs[j];
        if (!(OUTGOING[t.kind] || t.kind === '카드할인')) continue;
        var a = num(t.amount);
        if (t.fixedId || isFixed[t.id] || fixedTx.indexOf(t) >= 0) fixed += a; else variable += a;
      }
      if (variable > 0) continue;
      map[c.date] = { fixed: fixed, variable: variable, onlyFixed: fixed > 0 };
      dates.push(c.date);
      if (fixed > 0) fixedOnly++;
    }
    return { count: dates.length, fixedOnly: fixedOnly, dates: dates, map: map };
  }

  /* ---------- 오늘 남은 돈 (하루치) ----------
     이번 달 예산에서 지금까지 쓴 돈을 빼고, 남은 날짜로 나눠 '오늘 하루 쓸 수 있는 돈'을 냅니다.
       · 오늘 하루치   = (예산 − 어제까지 쓴 돈) ÷ 남은 날짜(오늘 포함)
       · 오늘 남은 돈  = 오늘 하루치 − 오늘 쓴 돈
     · 기본은 고정비를 빼고(변동지출) 계산합니다 — 이미 나가는 고정비까지 하루치에 섞이지 않게.
       settings.budgetBasis 가 'all' 이면 고정비까지 넣어 계산합니다.
     · 고정비인지 아닌지는 '이번 달 거래에 이미 들어간 고정비'(fixedPlan 의 dup)로 판정합니다.
     · 이번 달이 아닌 달은 '오늘'을 셀 수 없어 isCurrent=false 로 돌려줍니다. */
  function haruchi(S, ym, today) {
    today = today || todayStr();
    var set = (S && S.settings) || {};
    var st = stats(S, ym), B = num(set.monthBudget);
    var basis = set.budgetBasis === 'all' ? 'all' : 'var';
    var dim = daysInMonth(ym), isCur = ymOf(today) === ym;
    var day = isCur ? parseInt(today.slice(8, 10), 10) : 0;
    var plan = fixedPlan(S, ym), fixedIds = {}, fixedAmt = 0, fixedSeen = [], i;
    for (i = 0; i < plan.length; i++) {
      var p = plan[i];
      /* 일괄 넣기 1건이 여러 고정비를 가리키므로 같은 거래 금액은 한 번만 셉니다 */
      if (p.dup && p.dupTx && fixedSeen.indexOf(p.dupTx) < 0) {
        fixedSeen.push(p.dupTx);
        if (p.dupTx.id) fixedIds[p.dupTx.id] = 1;
        fixedAmt += Math.abs(num(p.dupTx.amount));
      }
    }
    var spentAll = st.real, spentVar = st.real - fixedAmt;
    var todayAll = 0, todayVar = 0, list = isCur ? txOf(S, ym) : [];
    for (i = 0; i < list.length; i++) {
      var t = list[i];
      if (String(t.date) !== today) continue;
      if (!(OUTGOING[t.kind] || t.kind === '카드할인')) continue;
      todayAll += num(t.amount);
      if (!fixedIds[t.id]) todayVar += num(t.amount);
    }
    var spent = basis === 'all' ? spentAll : spentVar;
    var todaySpent = basis === 'all' ? todayAll : todayVar;
    var daysLeft = isCur ? (dim - day + 1) : dim;
    var before = spent - todaySpent;
    var allowance = (B > 0 && daysLeft > 0) ? (B - before) / daysLeft : 0;
    var left = allowance - todaySpent;
    var state = 'none';
    if (B > 0) {
      if (B - spent < 0 || left < 0) state = 'over';
      else if (allowance <= 0) state = 'tight';
      else if (left / allowance < 0.3) state = 'tight';
      else state = 'free';
    }
    return {
      ym: ym, today: today, isCurrent: isCur, days: dim, day: day, daysLeft: daysLeft,
      budget: B, basis: basis, spent: spent, spentAll: spentAll, spentVar: spentVar, fixedAmt: fixedAmt,
      todaySpent: todaySpent, todayAllowance: allowance, todayLeft: left, monthLeft: B - spent,
      pct: B > 0 ? spent / B : 0, state: state
    };
  }

  /* ---------- 💸 돈의 흐름 (생키 다이어그램) ----------
     그 달 장부에 적힌 '실제 거래'만으로  유입 → 지출 → 고정/변동 → 분류  흐름을 만듭니다.
       · 유입  = 수입 거래 합계 (이체는 빼요 — 내 계좌끼리 옮긴 돈)
       · 지출  = 분류별 합계 (catSummary 와 같은 기준: 지출 + 할부)
       · 고정/변동 = 그 달 거래에 실제로 들어간 고정비(fixedPlan 의 dup)를 고정,
                     나머지를 변동으로 나눕니다 (요약 '오늘 남은 돈'의 고정비 빼고와 같은 판정).
                     고정비를 아직 장부에 넣지 않은 달은 고정 0원 → 변동 지출 하나로 보입니다.
       · 수입 < 지출 이면 '부족'(적자), 수입 > 지출 이면 '잔액'(흑자)이 흐름에 붙습니다.
     opts.hidden     : 숨길 잎 키 {key:1} — 화면의 '표시할 항목' 칩
     opts.noSurprise : true 면 '깜짝지출' 분류를 빼고 계산 */
  function moneyFlow(S, ym, opts) {
    opts = opts || {};
    var st = stats(S, ym), i;
    var income = num(st.income);

    /* 고정비 → 그 달 거래에 실제로 들어간 금액을 분류별로 (일괄 묶음 1건은 항목별로 나눠 담기) */
    var plan = fixedPlan(S, ym);
    var fixByCat = {}, fixSeen = {}, batchUsed = {}, planTotal = 0;
    for (i = 0; i < plan.length; i++) {
      var p = plan[i];
      planTotal += Math.max(0, num(p.amount));
      if (!p.dup || !p.dupTx) continue;
      var tt = p.dupTx, ta = Math.abs(num(tt.amount));
      if (!(ta > 0)) continue;
      var cat = (p.f && p.f.cat) ? String(p.f.cat) : String(tt.cat || '');
      if (tt.fixedIds && tt.fixedIds.length > 1) {
        /* '고정비 (N건)' 묶음 1건 — 항목 금액만큼만 나눠 담아 거래 금액을 넘지 않게 */
        var bk = tt.id || 'batch', bu = num(batchUsed[bk]);
        var give = Math.min(num(p.amount), Math.max(0, ta - bu));
        batchUsed[bk] = bu + give;
        if (give > 0) fixByCat[cat] = num(fixByCat[cat]) + give;
      } else {
        var tk = tt.id || ('#' + i);
        if (fixSeen[tk]) continue;
        fixSeen[tk] = 1;
        fixByCat[cat] = num(fixByCat[cat]) + ta;
      }
    }

    /* 분류별 잎 — 설정에 없는 분류도 그대로, '식비'로 시작하는 분류가 2개 이상이면 '식비' 한 칸으로 묶기 */
    var rows = catSummary(S, ym, { all: true }).filter(function (r) { return num(r.now) > 0; });
    var hasSurprise = rows.some(function (r) { return r.name === '깜짝지출' && num(r.now) > 0; });
    if (opts.noSurprise) rows = rows.filter(function (r) { return r.name !== '깜짝지출'; });
    var isFood = function (r) { return r.name.indexOf('식비') === 0 && !r.unknown; };
    var food = rows.filter(isFood), list = [];
    if (food.length >= 2) {
      var fsum = 0, fnames = [];
      food.forEach(function (r) { fsum += num(r.now); fnames.push(r.name); });
      list.push({ key: '__food__', name: '식비', now: fsum, members: fnames });
    } else {
      food.forEach(function (r) { list.push({ key: r.name, name: r.name, now: num(r.now), members: [r.name] }); });
    }
    rows.forEach(function (r) {
      if (food.length >= 2 && isFood(r)) return;
      list.push({ key: r.name, name: r.name, now: num(r.now), members: [r.name] });
    });
    list.forEach(function (L) {
      var fv = 0;
      L.members.forEach(function (m) { fv += num(fixByCat[m]); });
      L.fixed = Math.min(L.now, fv);          /* 거래 금액보다 큰 고정비가 잡히지 않게 */
    });
    list.sort(function (a, b) { return b.now - a.now || (a.name < b.name ? -1 : 1); });

    var expenseAll = 0;
    list.forEach(function (L) { expenseAll += L.now; });
    /* 주요 분류만 잎으로 (3% 이상 · 9칸까지) — 나머지 소액은 '기타' 한 칸에 모읍니다 */
    var keep = [], small = [];
    list.forEach(function (L) {
      if (expenseAll > 0 && L.now / expenseAll >= 0.03 && keep.length < 9) keep.push(L);
      else small.push(L);
    });
    if (small.length === 1) keep.push(small.pop());
    if (small.length >= 2) {
      var etcName = list.some(function (L) { return L.name === '기타'; }) ? '그 밖' : '기타';
      var eg = { key: '__etc__', name: etcName, now: 0, fixed: 0, members: [] };
      small.forEach(function (L) {
        eg.now += L.now; eg.fixed += L.fixed;
        L.members.forEach(function (m) { if (eg.members.indexOf(m) < 0) eg.members.push(m); });
      });
      keep.push(eg);
    }

    var hid = opts.hidden || {};
    var leaves = keep.filter(function (L) { return !hid[L.key]; });
    var expense = 0, fixed = 0;
    leaves.forEach(function (L) { expense += L.now; fixed += L.fixed; });
    var variable = Math.max(0, expense - fixed);

    /* 수입원 — 금액 큰 둘 + 나머지는 '기타 수입' 한 칸 */
    var src = [], byName = {};
    txOf(S, ym).forEach(function (t) {
      if (t.kind !== '수입') return;
      var nm = String(t.cat || t.item || '수입');
      if (!byName[nm]) { byName[nm] = { key: 'in:' + nm, name: nm, v: 0 }; src.push(byName[nm]); }
      byName[nm].v += num(t.amount);
    });
    src = src.filter(function (s) { return s.v > 0; }).sort(function (a, b) { return b.v - a.v; });
    if (src.length > 3) {
      var gs = { key: 'in:__etc__', name: '기타 수입', v: 0 };
      src.slice(2).forEach(function (s) { gs.v += s.v; });
      src = src.slice(0, 2).concat([gs]);
    }

    var kind = expense > income ? 'deficit' : (expense < income ? 'surplus' : 'even');
    return {
      ym: ym, income: income, expense: expense, fixed: fixed, variable: variable,
      total: Math.max(income, expense), kind: kind, gap: Math.abs(income - expense),
      sources: src, leaves: leaves, hasSurprise: hasSurprise,
      planTotal: planTotal, fixedEntered: fixed > 0
    };
  }

  /* ---------- 표 내보내기용 ---------- */
  function monthRows(S, ym) {
    var list = txOf(S, ym).slice();
    list.sort(function (a, b) { return (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || (a.id > b.id ? 1 : -1); });
    return list;
  }

  return {
    KINDS: KINDS, OUTGOING: OUTGOING,
    ymOf: ymOf, todayStr: todayStr, addMonths: addMonths, monthLabel: monthLabel, dayLabel: dayLabel, daysInMonth: daysInMonth,
    money: money, signed: signed, won: won, signedWon: signedWon, pct: pct, num: num, absSum: absSum,
    txOf: txOf, stats: stats, catSummary: catSummary, methodSummary: methodSummary,
    catTx: catTx, methodTx: methodTx, catUsage: catUsage, trend: trend,
    yearTable: yearTable, yearCatTotals: yearCatTotals, yearsInData: yearsInData,
    assetMonths: assetMonths, assetRow: assetRow, assetSeries: assetSeries, latestNetWorth: latestNetWorth,
    issues: issues, fixedPlan: fixedPlan, fixedAmountForYm: fixedAmountForYm, amortK: amortK,
    monthRows: monthRows, monthCalendar: monthCalendar, noSpend: noSpend,
    haruchi: haruchi, moneyFlow: moneyFlow
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Core;
