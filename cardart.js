/* ============================================================
   cardart.js — '카드실적' 탭 그림칸
   ------------------------------------------------------------
   · 전부 이 파일에서 직접 그린 SVG 입니다. 외부 이미지·저작권 그림을 쓰지 않아요.
   · 짙은 갈색(#2E2422) 외곽선 + 파스텔 채색의 손그림풍 만화 컷.
   · CardArt.scene(key)  → 240x130 컷 (카드 위쪽 그림칸)
   · CardArt.avatar(bg, fur, ear) → 동그란 얼굴 아이콘 (머리·배너)
   · CardArt.thumb(key)  → 설정 시트용 작은 미리보기
   ============================================================ */
(function () {
  'use strict';

  var INK = '#2E2422';
  var FUR_W = '#FFFCF6';
  var FUR_B = '#FFE9A8';
  var FUR_C = '#DCECF9';
  var BLUSH = '#FFB4C4';
  var PINK = '#F7C6D4';

  /* ---------- 공통 캐릭터 한 마리 ----------
     o = { fur, ear:'round'|'cat'|'bunny'|'bear', eyes:'dot'|'happy'|'wink'|'sleep',
           mouth:'smile'|'w'|'o'|'flat', arms:'down'|'up'|'out'|'front',
           hat:'helmet'|'cap'|'', x, y, s, flip } */
  function crit(o) {
    o = o || {};
    var fur = o.fur || FUR_W;
    var ear = o.ear || 'round';
    var eyes = o.eyes || 'dot';
    var mouth = o.mouth || 'smile';
    var arms = o.arms || 'down';
    var x = o.x == null ? 0 : o.x, y = o.y == null ? 0 : o.y, s = o.s == null ? 1 : o.s;
    var out = [];
    var stro = ' stroke="' + INK + '" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"';

    /* 꼬리 (몸 뒤) */
    out.push('<circle cx="-19" cy="42" r="6" fill="' + fur + '"' + stro + '/>');

    /* 몸통 */
    out.push('<path d="M-17 15 C-22 33 -16 50 0 50 C16 50 22 33 17 15 Z" fill="' + fur + '"' + stro + '/>');

    /* 발 */
    out.push('<ellipse cx="-8.5" cy="52" rx="7.5" ry="4.6" fill="' + fur + '"' + stro + '/>');
    out.push('<ellipse cx="8.5" cy="52" rx="7.5" ry="4.6" fill="' + fur + '"' + stro + '/>');

    /* 팔 — 캡슐을 회전시켜 붙입니다 */
    function arm(side) {
      var cx = side * 22, cy = 33, rot = 0;
      if (arms === 'up') rot = side * 150;
      else if (arms === 'out') rot = side * 80;
      else if (arms === 'front') rot = side * 118;
      else rot = side * 10;
      return '<g transform="rotate(' + rot + ' ' + cx + ' ' + cy + ')">' +
        '<rect x="' + (cx - 4.5) + '" y="' + (cy - 4) + '" width="9" height="22" rx="4.5" fill="' + fur + '"' + stro + '/></g>';
    }
    out.push(arm(-1));
    out.push(arm(1));

    /* 귀 (머리 뒤) */
    if (ear === 'bunny') {
      out.push('<g transform="rotate(-13 -8 -24)"><ellipse cx="-8" cy="-30" rx="6" ry="16" fill="' + fur + '"' + stro + '/>' +
        '<ellipse cx="-8" cy="-30" rx="2.6" ry="10" fill="' + BLUSH + '" opacity=".75"/></g>');
      out.push('<g transform="rotate(13 8 -24)"><ellipse cx="8" cy="-30" rx="6" ry="16" fill="' + fur + '"' + stro + '/>' +
        '<ellipse cx="8" cy="-30" rx="2.6" ry="10" fill="' + BLUSH + '" opacity=".75"/></g>');
    } else if (ear === 'cat') {
      out.push('<path d="M-23 -13 L-25 -33 L-5 -19 Z" fill="' + fur + '"' + stro + '/>');
      out.push('<path d="M23 -13 L25 -33 L5 -19 Z" fill="' + fur + '"' + stro + '/>');
      out.push('<path d="M-20 -17 L-21 -27 L-12 -20 Z" fill="' + BLUSH + '" opacity=".6"/>');
      out.push('<path d="M20 -17 L21 -27 L12 -20 Z" fill="' + BLUSH + '" opacity=".6"/>');
    } else {
      out.push('<circle cx="-16.5" cy="-19" r="7.4" fill="' + fur + '"' + stro + '/>');
      out.push('<circle cx="16.5" cy="-19" r="7.4" fill="' + fur + '"' + stro + '/>');
      out.push('<circle cx="-16.5" cy="-19" r="3.2" fill="' + BLUSH + '" opacity=".55"/>');
      out.push('<circle cx="16.5" cy="-19" r="3.2" fill="' + BLUSH + '" opacity=".55"/>');
    }

    /* 머리 */
    out.push('<ellipse cx="0" cy="0" rx="26" ry="23.5" fill="' + fur + '"' + stro + '/>');

    /* 볼 */
    out.push('<ellipse cx="-16.5" cy="5.5" rx="5.8" ry="3.5" fill="' + BLUSH + '" opacity=".78"/>');
    out.push('<ellipse cx="16.5" cy="5.5" rx="5.8" ry="3.5" fill="' + BLUSH + '" opacity=".78"/>');

    /* 눈 */
    if (eyes === 'happy') {
      out.push('<path d="M-13 2 q4 -6.5 8 0" fill="none" stroke="' + INK + '" stroke-width="2.4" stroke-linecap="round"/>');
      out.push('<path d="M5 2 q4 -6.5 8 0" fill="none" stroke="' + INK + '" stroke-width="2.4" stroke-linecap="round"/>');
    } else if (eyes === 'wink') {
      out.push('<circle cx="-9" cy="0" r="2.7" fill="' + INK + '"/>');
      out.push('<path d="M4.5 1 q4 -5.5 9 0" fill="none" stroke="' + INK + '" stroke-width="2.4" stroke-linecap="round"/>');
    } else if (eyes === 'sleep') {
      out.push('<path d="M-13 0 q4 4 8 0" fill="none" stroke="' + INK + '" stroke-width="2.3" stroke-linecap="round"/>');
      out.push('<path d="M5 0 q4 4 8 0" fill="none" stroke="' + INK + '" stroke-width="2.3" stroke-linecap="round"/>');
    } else {
      out.push('<circle cx="-9" cy="0" r="2.8" fill="' + INK + '"/>');
      out.push('<circle cx="9" cy="0" r="2.8" fill="' + INK + '"/>');
    }

    /* 입 */
    if (mouth === 'o') out.push('<ellipse cx="0" cy="9.5" rx="2.6" ry="3.2" fill="' + INK + '"/>');
    else if (mouth === 'flat') out.push('<path d="M-3.5 8.5 h7" fill="none" stroke="' + INK + '" stroke-width="2.2" stroke-linecap="round"/>');
    else if (mouth === 'w') out.push('<path d="M-5.5 7.5 q2.7 3.4 5.5 0 q2.7 3.4 5.5 0" fill="none" stroke="' + INK + '" stroke-width="2.1" stroke-linecap="round"/>');
    else out.push('<path d="M-3.6 8 q3.6 3.8 7.2 0" fill="none" stroke="' + INK + '" stroke-width="2.2" stroke-linecap="round"/>');

    /* 모자 */
    if (o.hat === 'helmet') {
      out.push('<path d="M-25 -4 A25 25 0 0 1 25 -4 Z" fill="#F3DCA8"' + stro + '/>');
      out.push('<path d="M-27 -4 h54" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>');
      out.push('<circle cx="0" cy="-15" r="2.4" fill="' + INK + '"/>');
    } else if (o.hat === 'cap') {
      out.push('<path d="M-24 -6 A24 22 0 0 1 24 -6 Z" fill="#CBE3F6"' + stro + '/>');
      out.push('<path d="M-24 -6 q26 6 46 2" fill="#AFD2EE"' + stro + '/>');
    } else if (o.hat === 'bow') {
      out.push('<g transform="translate(-15 -20) rotate(-16)"><path d="M0 0 l-9 -6 v12 z" fill="' + PINK + '"' + stro + '/>' +
        '<path d="M0 0 l9 -6 v12 z" fill="' + PINK + '"' + stro + '/><circle cx="0" cy="0" r="2.6" fill="#F291AF"' + stro + '/></g>');
    }

    return (o.flip ? '<g transform="translate(' + x + ' ' + y + ') scale(' + (-s) + ' ' + s + ')">' : '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')">') +
      out.join('') + '</g>';
  }

  /* ---------- 배경 도구 ---------- */
  function sky(c) { return '<rect x="0" y="0" width="240" height="130" fill="' + c + '"/>'; }
  function cloud(x, y, s, op) {
    s = s || 1; op = op == null ? 1 : op;
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')" opacity="' + op + '">' +
      '<path d="M-20 4 a9 9 0 0 1 3 -17 a13 13 0 0 1 24 -3 a10 10 0 0 1 12 12 a7 7 0 0 1 -3 8 z" fill="#FFFFFF" stroke="' + INK + '" stroke-width="2.2" stroke-linejoin="round"/></g>';
  }
  function hills(c1, c2) {
    return '<path d="M0 96 q34 -26 72 -8 q34 16 62 -2 q40 -22 106 8 V130 H0 Z" fill="' + c1 + '"/>' +
      '<path d="M0 112 q60 -14 120 0 q60 14 120 0 V130 H0 Z" fill="' + c2 + '"/>';
  }
  function sparkle(x, y, s, c) {
    return '<path transform="translate(' + x + ' ' + y + ') scale(' + (s || 1) + ')" d="M0 -7 L2 -2 L7 0 L2 2 L0 7 L-2 2 L-7 0 L-2 -2 Z" fill="' + (c || '#FFFFFF') + '" stroke="' + INK + '" stroke-width="1.6" stroke-linejoin="round"/>';
  }

  /* ---------- 다섯 가지 컷 ---------- */

  /* 신한 — 자전거와 채소 바구니 */
  function sceneBike() {
    var g = [];
    g.push(sky('#E3F1FB'));
    g.push(cloud(52, 26, 1, .95));
    g.push(cloud(196, 20, .8, .9));
    g.push(sparkle(28, 52, .8, '#FFFFFF'));
    g.push(hills('#D8EDC8', '#E9F5DA'));
    /* 길 */
    g.push('<path d="M0 116 h240" stroke="#F6EEDF" stroke-width="9"/>');
    /* 자전거 바퀴 */
    [86, 156].forEach(function (cx) {
      g.push('<circle cx="' + cx + '" cy="104" r="17" fill="#FFFDF8" stroke="' + INK + '" stroke-width="3.2"/>');
      g.push('<circle cx="' + cx + '" cy="104" r="4" fill="' + INK + '"/>');
      for (var a = 0; a < 8; a++) {
        var rad = a * Math.PI / 4;
        g.push('<line x1="' + (cx + Math.cos(rad) * 4).toFixed(1) + '" y1="' + (104 + Math.sin(rad) * 4).toFixed(1) +
          '" x2="' + (cx + Math.cos(rad) * 15).toFixed(1) + '" y2="' + (104 + Math.sin(rad) * 15).toFixed(1) +
          '" stroke="' + INK + '" stroke-width="1.4"/>');
      }
    });
    /* 프레임 */
    g.push('<path d="M86 104 L118 104 L112 72 L142 70 L156 104 M112 72 L118 104 M142 70 L118 104" fill="none" stroke="' + INK + '" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>');
    g.push('<path d="M104 68 h16" stroke="' + INK + '" stroke-width="5" stroke-linecap="round"/>');
    g.push('<path d="M142 70 L148 58 q8 -5 13 2" fill="none" stroke="' + INK + '" stroke-width="3.4" stroke-linecap="round"/>');
    /* 캐릭터 */
    g.push(crit({ fur: FUR_W, ear: 'round', eyes: 'dot', mouth: 'w', arms: 'front', x: 112, y: 46, s: .82 }));
    /* 발판 쪽 다리 */
    g.push('<path d="M104 66 q10 10 14 22" fill="none" stroke="' + INK + '" stroke-width="2.6" stroke-linecap="round"/>');
    g.push('<circle cx="120" cy="92" r="3" fill="' + INK + '"/>');
    /* 바구니와 채소 친구들 */
    g.push('<path d="M158 74 h34 l-5 20 h-24 z" fill="#EBC98D" stroke="' + INK + '" stroke-width="2.8" stroke-linejoin="round"/>');
    g.push('<path d="M158 79 h34" stroke="' + INK + '" stroke-width="2"/>');
    g.push('<path d="M162 84 l3 8 M170 84 l0 8 M178 84 l-2 8 M186 84 l-3 8" stroke="#B98F4F" stroke-width="1.8" stroke-linecap="round"/>');
    /* 바구니 속 잎 캐릭터 3 */
    [[164, 70, '#BFE3A6'], [175, 66, '#D6EFC0'], [186, 70, '#A9D890']].forEach(function (c) {
      g.push('<path d="M' + c[1] + ' 74 q-6 -10 0 -16 q6 6 0 16" fill="' + c[2] + '" stroke="' + INK + '" stroke-width="2"/>');
      g.push('<ellipse cx="' + c[0] + '" cy="' + (c[1] - 6) + '" rx="6.5" ry="6" fill="' + c[2] + '" stroke="' + INK + '" stroke-width="2.2"/>');
      g.push('<circle cx="' + (c[0] - 2) + '" cy="' + (c[1] - 7) + '" r="1" fill="' + INK + '"/>');
      g.push('<circle cx="' + (c[0] + 2) + '" cy="' + (c[1] - 7) + '" r="1" fill="' + INK + '"/>');
    });
    /* 달리는 표시 */
    g.push('<path d="M30 96 h14 M22 104 h10 M34 112 h12" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" opacity=".9"/>');
    return g.join('');
  }

  /* 국민 — 카페 테이블의 두 친구 */
  function sceneCafe() {
    var g = [];
    g.push(sky('#FDF2DE'));
    g.push('<circle cx="196" cy="30" r="22" fill="#FBE7C8"/>');
    g.push('<path d="M28 16 q40 22 0 44" fill="none" stroke="#F3DCBC" stroke-width="3"/>');
    g.push('<path d="M212 16 q-40 22 0 44" fill="none" stroke="#F3DCBC" stroke-width="3"/>');
    g.push(sparkle(44, 30, .9, '#FFFFFF'));
    g.push(sparkle(168, 66, .7, '#FFFFFF'));
    /* 테이블 */
    g.push('<path d="M26 100 h188" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>');
    g.push('<rect x="26" y="100" width="188" height="12" rx="6" fill="#EFCFA6" stroke="' + INK + '" stroke-width="2.8"/>');
    g.push('<path d="M44 112 v14 M196 112 v14" stroke="' + INK + '" stroke-width="3" stroke-linecap="round"/>');
    /* 친구들 */
    g.push(crit({ fur: FUR_W, ear: 'round', eyes: 'happy', mouth: 'w', arms: 'front', x: 74, y: 62, s: .84 }));
    g.push(crit({ fur: FUR_B, ear: 'bunny', eyes: 'wink', mouth: 'smile', arms: 'front', x: 158, y: 58, s: .78, flip: true }));
    /* 컵 두 개 */
    function cup(cx, cy, c) {
      return '<path d="M' + (cx - 11) + ' ' + cy + ' h22 l-3 14 h-16 z" fill="#FFFFFF" stroke="' + INK + '" stroke-width="2.6" stroke-linejoin="round"/>' +
        '<path d="M' + (cx - 11) + ' ' + (cy + 4) + ' h22" stroke="' + INK + '" stroke-width="2"/>' +
        '<path d="M' + cx + ' ' + (cy + 6) + ' l-3 5 h6 z" fill="' + c + '"/>';
    }
    g.push(cup(104, 86, '#F29CB4'));
    g.push(cup(134, 88, '#F7C0D0'));
    g.push('<path d="M104 82 q3 -6 0 -10 M112 82 q3 -6 0 -10" fill="none" stroke="#D9C0A4" stroke-width="1.8" stroke-linecap="round"/>');
    /* 작은 화분 */
    g.push('<path d="M186 88 h16 l-2 12 h-12 z" fill="#E7A98F" stroke="' + INK + '" stroke-width="2.4"/>');
    g.push('<path d="M194 88 q-8 -12 -2 -16 q6 4 2 16" fill="#BFE3A6" stroke="' + INK + '" stroke-width="2"/>');
    g.push('<path d="M194 88 q8 -10 2 -14 q-6 4 -2 14" fill="#A9D890" stroke="' + INK + '" stroke-width="2"/>');
    return g.join('');
  }

  /* 삼성 — 가게 앞 결제 */
  function sceneShop() {
    var g = [];
    g.push(sky('#ECE7FA'));
    g.push(cloud(40, 24, .9, .95));
    g.push(sparkle(206, 34, .9, '#FFFFFF'));
    /* 차양 */
    g.push('<path d="M8 14 h224 v20 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 a10 10 0 0 1 -20 0 z" fill="#FFFFFF" stroke="' + INK + '" stroke-width="2.8"/>');
    for (var i = 0; i < 8; i++) {
      g.push('<path d="M' + (8 + i * 28) + ' 14 v20" stroke="#B9A7E0" stroke-width="10" opacity=".8"/>');
    }
    g.push('<path d="M8 14 h224" stroke="' + INK + '" stroke-width="2.8" stroke-linecap="round"/>');
    /* 진열대 */
    g.push('<rect x="170" y="76" width="44" height="40" rx="6" fill="#F7F1E3" stroke="' + INK + '" stroke-width="2.6"/>');
    g.push('<path d="M170 92 h44 M170 106 h44" stroke="' + INK + '" stroke-width="2"/>');
    g.push('<rect x="178" y="82" width="9" height="8" rx="2" fill="#F2A7BE"/>');
    g.push('<rect x="192" y="82" width="9" height="8" rx="2" fill="#A9D890"/>');
    g.push('<rect x="182" y="96" width="9" height="8" rx="2" fill="#9CC7E8"/>');
    /* 캐릭터 (파란 귀 고양이) */
    g.push(crit({ fur: FUR_C, ear: 'cat', eyes: 'dot', mouth: 'smile', arms: 'front', x: 96, y: 66, s: .9 }));
    /* 카드 단말기 */
    g.push('<rect x="128" y="88" width="26" height="32" rx="5" fill="#FFFFFF" stroke="' + INK + '" stroke-width="2.6"/>');
    g.push('<rect x="133" y="93" width="16" height="9" rx="2" fill="#CFE3F6" stroke="' + INK + '" stroke-width="1.8"/>');
    g.push('<circle cx="136" cy="110" r="2" fill="' + INK + '"/><circle cx="141" cy="110" r="2" fill="' + INK + '"/><circle cx="146" cy="110" r="2" fill="' + INK + '"/>');
    /* 손에 든 카드 */
    g.push('<g transform="rotate(-16 122 84)"><rect x="112" y="78" width="24" height="16" rx="3" fill="' + PINK + '" stroke="' + INK + '" stroke-width="2.4"/>' +
      '<path d="M112 83 h24" stroke="' + INK + '" stroke-width="2"/></g>');
    /* 땅 */
    g.push('<path d="M0 118 h240 v12 H0 Z" fill="#E4DEF6"/>');
    g.push('<path d="M0 118 h240" stroke="' + INK + '" stroke-width="2.4"/>');
    return g.join('');
  }

  /* 양카 — 자동차를 모는 토끼 */
  function sceneCar() {
    var g = [];
    g.push(sky('#FDE7EC'));
    g.push(cloud(30, 26, .9, .95));
    g.push(cloud(206, 34, .7, .85));
    g.push(hills('#F8D2DD', '#FCE3EA'));
    g.push('<path d="M0 114 h240" stroke="#F6EEDF" stroke-width="10"/>');
    g.push('<path d="M20 120 h20 M52 120 h14 M180 120 h22" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round"/>');
    /* 차체 */
    g.push('<path d="M58 100 q-6 -22 18 -24 h12 l8 -14 h40 l10 14 h14 q22 2 18 24 z" fill="#BEE3C8" stroke="' + INK + '" stroke-width="3" stroke-linejoin="round"/>');
    g.push('<path d="M96 76 h20 l7 12 h-34 z" fill="#DCECF9" stroke="' + INK + '" stroke-width="2.4"/>');
    g.push('<path d="M126 76 h16 l8 12 h-30 z" fill="#DCECF9" stroke="' + INK + '" stroke-width="2.4"/>');
    /* 토끼가 지붕 위로 */
    g.push(crit({ fur: FUR_B, ear: 'bunny', eyes: 'happy', mouth: 'w', arms: 'out', x: 118, y: 58, s: .7 }));
    /* 바퀴 */
    [[86, 102], [166, 102]].forEach(function (w) {
      g.push('<circle cx="' + w[0] + '" cy="' + w[1] + '" r="13" fill="' + INK + '"/>');
      g.push('<circle cx="' + w[0] + '" cy="' + w[1] + '" r="5.5" fill="#FFFDF8" stroke="' + INK + '" stroke-width="2"/>');
    });
    g.push('<circle cx="188" cy="92" r="4" fill="#FFE9A8" stroke="' + INK + '" stroke-width="2"/>');
    /* 헤드라이트 빛 */
    g.push('<path d="M196 86 l16 -6 M196 94 l16 2" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round"/>');
    return g.join('');
  }

  /* 비씨 — 셋이서 행진 */
  function sceneMarch() {
    var g = [];
    g.push(sky('#E4F2FC'));
    g.push(cloud(46, 22, .95, .95));
    g.push(cloud(206, 28, .7, .85));
    g.push(hills('#CDE7BC', '#E7F4D8'));
    /* 깃발 */
    g.push('<path d="M218 40 v52" stroke="' + INK + '" stroke-width="2.6" stroke-linecap="round"/>');
    g.push('<path d="M218 42 l-24 8 l24 8 z" fill="#F7C6D4" stroke="' + INK + '" stroke-width="2.4" stroke-linejoin="round"/>');
    /* 세 친구 */
    g.push(crit({ fur: FUR_W, ear: 'round', eyes: 'dot', mouth: 'w', arms: 'front', hat: 'helmet', x: 60, y: 74, s: .74 }));
    g.push(crit({ fur: FUR_C, ear: 'round', eyes: 'happy', mouth: 'smile', arms: 'front', hat: 'helmet', x: 112, y: 70, s: .8 }));
    g.push(crit({ fur: FUR_B, ear: 'bunny', eyes: 'wink', mouth: 'w', arms: 'front', hat: 'helmet', x: 166, y: 74, s: .74 }));
    /* 막대 */
    g.push('<path d="M40 58 l16 34" stroke="' + INK + '" stroke-width="3.4" stroke-linecap="round"/>');
    g.push('<path d="M92 54 l16 34" stroke="' + INK + '" stroke-width="3.4" stroke-linecap="round"/>');
    g.push('<path d="M146 58 l16 34" stroke="' + INK + '" stroke-width="3.4" stroke-linecap="round"/>');
    /* 발밑 풀 */
    [[24, 104], [132, 108], [196, 102]].forEach(function (p) {
      g.push('<path d="M' + p[0] + ' ' + p[1] + ' q-4 -8 0 -10 q4 2 0 10 M' + (p[0] + 5) + ' ' + (p[1] + 2) + ' q-4 -7 0 -9 q4 2 0 9" fill="#A9D890" stroke="' + INK + '" stroke-width="1.6"/>');
    });
    return g.join('');
  }

  /* 기본 — 구름 아래 한 마리 */
  function sceneHello() {
    var g = [];
    g.push(sky('#FCF1F4'));
    g.push(cloud(52, 28, .95, .95));
    g.push(sparkle(196, 36, .9, '#FFFFFF'));
    g.push(hills('#F8D8E2', '#FCEBF0'));
    g.push(crit({ fur: FUR_W, ear: 'round', eyes: 'happy', mouth: 'w', arms: 'up', x: 120, y: 68, s: .95 }));
    g.push('<path d="M60 104 q-6 -12 0 -16 q6 4 0 16" fill="#BFE3A6" stroke="' + INK + '" stroke-width="2"/>');
    g.push('<path d="M180 104 q-6 -12 0 -16 q6 4 0 16" fill="#A9D890" stroke="' + INK + '" stroke-width="2"/>');
    return g.join('');
  }

  var SCENES = {
    shinhan: sceneBike,
    kb: sceneCafe,
    samsung: sceneShop,
    yangka: sceneCar,
    bc: sceneMarch,
    hello: sceneHello
  };

  function sceneKey(name) {
    var n = String(name || '');
    if (/신한/.test(n)) return 'shinhan';
    if (/국민|KB/i.test(n)) return 'kb';
    if (/삼성/.test(n)) return 'samsung';
    if (/양카|양산/.test(n)) return 'yangka';
    if (/비씨|BC/i.test(n)) return 'bc';
    if (/현대|우리/.test(n)) return 'yangka';
    return 'hello';
  }

  function scene(key) {
    var fn = SCENES[key] || SCENES[sceneKey(key)] || SCENES.hello;
    return '<svg viewBox="0 0 240 130" preserveAspectRatio="xMidYMid slice" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' +
      fn() + '</svg>';
  }

  /* 동그란 얼굴 아이콘 — 머리·배너에 */
  function avatar(bg, fur, ear) {
    bg = bg || '#DCECF9'; fur = fur || '#FFFCF6'; ear = ear || 'round';
    return '<svg viewBox="0 0 60 60" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' +
      '<rect x="0" y="0" width="60" height="60" rx="30" fill="' + bg + '"/>' +
      '<g transform="translate(30 30) scale(.92)">' + crit({ fur: fur, ear: ear, eyes: 'dot', mouth: 'w', x: 0, y: 4, s: 1 }) + '</g>' +
      '</svg>';
  }

  window.CardArt = { scene: scene, sceneKey: sceneKey, avatar: avatar, INK: INK };
})();
