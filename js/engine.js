/* 필체 엔진 v0
 *
 * 두 가지를 한다.
 *  1) 타이핑한 글을 손글씨처럼 그린다 (renderText). 글자마다 높이, 기울기, 크기, 간격을
 *     조금씩 흔들고, 줄마다 기울기와 들여쓰기를 달리한다. 같은 seed 는 언제나 같은 모양이다.
 *  2) 손으로 쓴 획을 받아 적고(InkPad) 다시 그린다 (drawStrokes, paintSheet).
 *
 * 필체는 두 가지다.
 *  - 임시 필체(HANDS): 공개 손글씨 폰트.
 *  - 진짜 글씨('own'): 옛 롤링페이퍼에서 떼어 낸 글자 묶음(hands/<친구 id>.png 와 .js). 묶음에 있는 글자는 그 조각으로 그리고,
 *    없는 글자만 그 친구의 임시 필체로 채운다. 아직 묶음이 있는 친구만 쓸 수 있다.
 */
(function () {
  'use strict';
  var RP = (window.RP = window.RP || {});

  RP.BASE = 22;   // 글씨 기본 크기 (px). renderText 에 size 를 주면 그 값을 쓴다.
  RP.FALLBACK = '"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif';

  // 임시 필체. size 는 폰트마다 다른 겉보기 크기를 맞추는 배율, lh 는 줄 높이.
  RP.HANDS = [
    { id: 'pen',    label: '펜글씨',   family: 'Nanum Pen Script', weight: 400, size: 1.3,  lh: 1.0 },
    { id: 'gaegu',  label: '동글동글', family: 'Gaegu',            weight: 400, size: 1.0,  lh: 1.22 },
    { id: 'melody', label: '또박또박', family: 'Hi Melody',        weight: 400, size: 1.06, lh: 1.2 },
    { id: 'gamja',  label: '삐뚤빼뚤', family: 'Gamja Flower',     weight: 400, size: 1.0,  lh: 1.22 },
    { id: 'dokdo',  label: '휘갈김',   family: 'East Sea Dokdo',   weight: 400, size: 1.42, lh: 0.94 }
  ];
  RP.INKS = [
    { id: 'black',  label: '검정', c: '#22242b' },
    { id: 'blue',   label: '파랑', c: '#1f3fa8' },
    { id: 'red',    label: '빨강', c: '#c8323c' },
    { id: 'green',  label: '초록', c: '#1f7a4d' },
    { id: 'purple', label: '보라', c: '#6b3fa0' },
    { id: 'brown',  label: '갈색', c: '#7a4a21' }
  ];
  // 해마다 색지 색이 돌아가며 바뀐다.
  RP.PAPERS = ['#fbf0b8', '#f9d9de', '#d5eede', '#d4e6f6', '#e6ddf3', '#fbfaf6'];
  RP.yearColor = function (year) {
    var n = RP.PAPERS.length;
    return RP.PAPERS[(((2026 - year) % n) + n) % n];
  };

  function byId(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0];
  }
  RP.hand = function (id) { return byId(RP.HANDS, id); };
  RP.inkColor = function (id) { return byId(RP.INKS, id).c; };
  RP.clamp = function (v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; };

  // 씨앗이 같으면 같은 난수열 (mulberry32)
  RP.rng = function (seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  RP.newSeed = function () { return (Math.random() * 0x7fffffff) | 0 || 1; };

  // 이모지처럼 여러 코드포인트로 된 글자를 쪼개지 않고 나눈다.
  var segmenter = null;
  try { segmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' }); } catch (e) { segmenter = null; }
  RP.graphemes = function (str) {
    if (!segmenter) return Array.from(str);
    var out = [], it = segmenter.segment(str)[Symbol.iterator](), s;
    while (!(s = it.next()).done) out.push(s.value.segment);
    return out;
  };

  /* ---------- 진짜 글씨: 옛 글에서 떼어 낸 글자 묶음 ---------- */

  // 자리표는 hands/<id>.js 가 RP.OWN_DATA[id] 에 실어 온다. 그림 한 장에 칸마다 글자 하나가 들어 있고(같은 글자가 여러 칸일 수 있다),
  // 줄의 가운데 높이가 칸의 가운데에 오도록 놓여 있다. 그림은 처음 쓸 때 한 번 받아, 펜 색마다 물들여 둔다.
  //   size: 글씨 크기 배율, lh: 줄 높이, space: 띄어쓰기 폭, gap: 글자 사이, fb: 묶음에 없는 글자(임시 필체)의 크기
  RP.OWN = { size: 1.16, lh: 1.34, space: 0.46, gap: 0.066, fb: 0.8 };
  var own = {};                        // 친구 id -> { state, p, d, img, tint: { '#색': 'url("blob:…")' }, jobs }
  // v1: 글자 그림 한 장(hands/<id>.png)과 칸 자리표. g: 글자 -> [칸, 폭, 칸, 폭, …]
  // v2: 글자마다 윤곽을 다듬어 벡터로 바꾼 글꼴(hands/<id>.font.js 에 woff2 로 실림). g: 글자 -> [폭, 폭, …]
  //     같은 글자의 둘째·셋째 조각은 글꼴의 ss01·ss02 로 고른다. 펜 색은 글자색이라 물들일 필요가 없다.
  function ownData(id) {
    var all = RP.OWN_DATA, d = all && Object.prototype.hasOwnProperty.call(all, id) ? all[id] : null;
    if (!d || !d.g || !(d.unit > 0) || !(d.ch > 0) || !(d.pad >= 0)) return null;
    if (d.v === 2) return /^[\w.-]+\.(js|woff2)$/.test(d.font) ? d : null;   // 웹앱은 비공개 저장 공간의 .woff2 를 받는다
    return d.v === 1 && d.cw > 0 && d.cols > 0 && d.w > 0 && d.h > 0 && /^[\w.-]+\.png$/.test(d.img) ? d : null;
  }
  // 이 친구의 글자 묶음을 쓸 수 있는가 (그림이나 글꼴을 못 받았으면 그 뒤로는 쓰지 않는다)
  RP.hasOwn = function (id) { id = String(id); return !!ownData(id) && !(own[id] && own[id].state === 'failed'); };
  function loadFont(id, o) {           // v2: 글꼴 스크립트를 한 번 받아 FontFace 로 등록한다
    return new Promise(function (res) {
      var fail = function () { o.state = 'failed'; res(null); };
      var use = function () {
        var b64 = RP.OWN_FONT && RP.OWN_FONT[id];
        if (!b64 || !window.FontFace || !document.fonts) return fail();
        try {
          var bin = atob(b64), buf = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
          RP.OWN_FONT[id] = null;                                  // 글자열은 다 썼으니 놓아 준다
          var face = new FontFace(o.family, buf.buffer);
          face.load().then(function (f) { document.fonts.add(f); o.state = 'ready'; res(o); }, fail);
        } catch (e) { fail(); }
      };
      if (RP.OWN_FONT && RP.OWN_FONT[id]) { use(); return; }
      if (RP.fetchOwnFont) {                                       // 웹앱: 저장 공간에서 글꼴 파일을 그대로 받는다
        RP.fetchOwnFont(id, o.d.font).then(function (buf) {
          if (!buf || !window.FontFace || !document.fonts) return fail();
          var face = new FontFace(o.family, buf);
          face.load().then(function (f) { document.fonts.add(f); o.state = 'ready'; res(o); }, fail);
        }, fail);
        return;
      }
      var s = document.createElement('script');
      s.src = 'hands/' + o.d.font;
      s.onload = use;
      s.onerror = fail;
      document.head.appendChild(s);
    });
  }
  function loadOwn(id) {
    var d = ownData(id);
    if (!d) return Promise.resolve(null);
    if (own[id]) return own[id].p;
    var o = (own[id] = { state: 'loading', d: d, tint: {}, jobs: {} });
    if (d.v === 2) { o.family = 'rp-own-' + id; o.p = loadFont(id, o); return o.p; }
    o.p = new Promise(function (res) {
      var im = new Image();
      im.onload = function () { o.img = im; o.state = 'ready'; res(o); };
      im.onerror = function () { o.state = 'failed'; res(null); };
      im.src = 'hands/' + d.img;
    });
    return o.p;
  }
  function tintOwn(o, color) {         // 글자 그림을 펜 색으로 물들인다 (잉크 자리에만 색이 남는다)
    if (o.tint[color]) return Promise.resolve(true);
    if (o.jobs[color]) return o.jobs[color];
    o.jobs[color] = new Promise(function (res) {
      try {
        var cv = document.createElement('canvas');
        cv.width = o.d.w; cv.height = o.d.h;
        var c = cv.getContext('2d');
        c.drawImage(o.img, 0, 0, o.d.w, o.d.h);
        c.globalCompositeOperation = 'source-in';
        c.fillStyle = color;
        c.fillRect(0, 0, cv.width, cv.height);
        cv.toBlob(function (b) {
          if (!b) { o.plain = true; res(false); return; }
          o.tint[color] = 'url("' + URL.createObjectURL(b) + '")';
          res(true);
        }, 'image/png');
      } catch (e) { o.plain = true; res(false); }     // 물들인 그림을 꺼낼 수 없는 브라우저: 원래 그림을 가림막(mask)으로 쓴다
    });
    return o.jobs[color];
  }
  // 묶음에 없는 글자를 쓸 임시 필체의 크기: 그 폰트의 실제 글자 높이를 재서, 떼어 낸 글자의 높이(mh)와 같아 보이게 한다.
  // 잴 수 없으면 정해 둔 비율을 쓴다.
  function fallbackEm(d, fb) {
    var em = RP.OWN.fb * fb.size / RP.OWN.size;
    if (!(d.mh > 0)) return em;
    try {
      meas.font = (fb.weight || 400) + ' 100px "' + fb.family + '",' + RP.FALLBACK;
      var hs = ['가', '한', '을', '다', '는'].map(function (ch) {
        var m = meas.measureText(ch);
        return (m.actualBoundingBoxAscent || 0) + (m.actualBoundingBoxDescent || 0);
      }).sort(function (a, b) { return a - b; });
      if (hs[2] > 20) em = RP.clamp((d.mh / d.unit) / (hs[2] / 100), 0.5, 1.6);
    } catch (e) {}
    return em;
  }
  // 글을 그릴 필체를 고른다. 'own' 인데 글자 묶음이 아직 준비되지 않았으면 그 친구의 임시 필체(fallbackId)가 된다.
  RP.handOf = function (handId, memberId, fallbackId, ink) {
    if (handId !== 'own') return RP.hand(handId);
    var fb = RP.hand(fallbackId), o = own[String(memberId)];
    if (o && o.state === 'ready' && o.d.v === 2)
      return { id: 'own', own: o.d, font: o.family, family: fb.family, weight: fb.weight, size: RP.OWN.size, lh: RP.OWN.lh, fb: fb, fbEm: fallbackEm(o.d, fb) };
    var img = o && o.state === 'ready' ? o.tint[RP.inkColor(ink)] : null, mask = false;
    if (!img && o && o.state === 'ready' && o.plain) { img = 'url("' + o.img.src + '")'; mask = true; }
    if (!img) return fb;
    return { id: 'own', own: o.d, img: img, mask: mask, family: fb.family, weight: fb.weight, size: RP.OWN.size, lh: RP.OWN.lh, fb: fb, fbEm: fallbackEm(o.d, fb) };
  };

  /* ---------- 글자 폭 재기와 줄 나누기 ---------- */

  var meas = document.createElement('canvas').getContext('2d');
  function fontEm(hand, str) {
    meas.font = (hand.weight || 400) + ' 100px "' + hand.family + '",' + RP.FALLBACK;
    return meas.measureText(str).width / 100;
  }
  RP.measureEm = function (hand, str) {
    if (!hand.own) return fontEm(hand, str);
    var d = hand.own, w = 0, rest = '';
    RP.graphemes(String(str)).forEach(function (ch) {
      var g = d.g[ch];
      if (ch === ' ') w += RP.OWN.space;
      else if (g) w += (d.v === 2 ? g[0] : g[1]) / d.unit + RP.OWN.gap;
      else rest += ch;
    });
    return rest ? w + fontEm(hand.fb, rest) * hand.fbEm : w;
  };

  // 필체가 준비될 때까지 기다린다(폰트, 그리고 'own' 이면 글자 그림과 그 펜 색). 늦어지면 기다리지 않고 진행한다.
  RP.loadHand = function (handId, text, memberId, fallbackId, ink) {
    var jobs = [];
    var wait = function (ms) { return new Promise(function (res) { setTimeout(res, ms); }); };
    if (handId === 'own') {
      jobs.push(Promise.race([loadOwn(String(memberId)).then(function (o) {
        return o ? (o.d.v === 2 ? true : tintOwn(o, RP.inkColor(ink))) : false;
      }), wait(8000)]));
      handId = fallbackId;               // 묶음에 없는 글자는 임시 필체로 쓰니 그 폰트도 받아 둔다
    }
    var hand = RP.hand(handId);
    if (document.fonts && document.fonts.load) {
      var spec = (hand.weight || 400) + ' 40px "' + hand.family + '"';
      jobs.push(Promise.race([document.fonts.load(spec, text || '가'), wait(3500)]).catch(function () {}));
    }
    return Promise.all(jobs).catch(function () {});
  };

  // 글을 maxEm 폭(글자 크기의 배수)에 맞춰 줄로 나눈다. 띄어쓰기에서 끊고, 너무 긴 낱말만 중간에서 끊는다.
  // 빈 줄(문단 사이)은 그대로 둔다. maxEm 을 주지 않으면 짧은 쪽지처럼 보이는 폭을 고른다.
  RP.wrapText = function (text, handId, maxEm, limit) {
    var hand = handId && typeof handId === 'object' ? handId : RP.hand(handId);
    var paras = String(text).replace(/\r/g, '').split('\n').map(function (p) { return p.replace(/\s+/g, ' ').trim(); });
    while (paras.length && !paras[paras.length - 1]) paras.pop();
    if (!maxEm) {
      var total = 0;
      paras.forEach(function (p) { total += RP.measureEm(hand, p); });
      maxEm = RP.clamp(total / Math.max(1, Math.sqrt(total / (1.75 * hand.lh))), 6.5, 13);
    }
    maxEm = Math.max(3, maxEm);
    var lines = [];
    paras.forEach(function (p) {
      if (!p) { if (lines.length && lines[lines.length - 1] !== '') lines.push(''); return; }
      var cur = '';
      p.split(' ').forEach(function (word) {
        var tryLine = cur ? cur + ' ' + word : word;
        if (RP.measureEm(hand, tryLine) <= maxEm) { cur = tryLine; return; }
        if (cur) lines.push(cur);
        cur = word;
        if (RP.measureEm(hand, cur) > maxEm) {          // 낱말 하나가 줄보다 길다
          var piece = '';
          RP.graphemes(cur).forEach(function (ch) {
            if (piece && RP.measureEm(hand, piece + ch) > maxEm) { lines.push(piece); piece = ch; }
            else piece += ch;
          });
          cur = piece;
        }
      });
      if (cur) lines.push(cur);
    });
    return lines.slice(0, limit || 600);
  };

  /* ---------- 타이핑한 글을 손글씨처럼 그리기 ---------- */

  function advanceEm(ch) {             // 기울기 계산에만 쓰는 대략의 글자 폭
    if (ch === ' ') return 0.3;
    return ch.codePointAt(0) < 0x2e80 ? 0.5 : 0.92;
  }

  // 한 줄을 그린다. A 는 흔들림 세기, r 은 그 줄의 난수열.
  function buildLine(text, A, r, slope, slant, counter, hand) {
    var row = document.createElement('div');
    row.className = 'hw-line';
    var tan = Math.tan((slope * Math.PI) / 180);
    var x = 0, drift = 0, sizeDrift = 0;
    var own = hand && hand.own ? hand.own : null, last = {};
    var chars = RP.graphemes(text);
    if (!chars.length) { row.textContent = '\u00a0'; row.classList.add('hw-gap'); return row; }
    chars.forEach(function (ch) {
      if (ch === ' ') {
        var sp = document.createElement('span');
        sp.className = 'hw-sp';
        sp.style.width = ((own ? RP.OWN.space - 0.07 : 0.26) + r() * 0.16 * A).toFixed(3) + 'em';
        sp.textContent = ' ';
        row.appendChild(sp);
        x += own ? RP.OWN.space : 0.3;
        return;
      }
      drift = drift * 0.86 + (r() - 0.5) * 0.06 * A;            // 천천히 오르내리는 높이
      sizeDrift = sizeDrift * 0.9 + (r() - 0.5) * 0.035 * A;    // 천천히 커졌다 작아지는 크기
      var g = own ? own.g[ch] : null;
      if (g) {                                                  // 떼어 낸 글자 조각으로 그린다. 이미 손으로 쓴 모양이라 조금만 흔든다
        var two = own.v === 2;
        var n = two ? g.length : g.length >> 1, k = n > 1 ? Math.min(n - 1, Math.floor(r() * n)) : 0;
        if (n > 1 && last[ch] === k) k = (k + 1) % n;           // 같은 글자가 이어 나오면 다른 조각을 쓴다
        last[ch] = k;
        var cell = two ? 0 : g[k * 2], gw = two ? g[k] : g[k * 2 + 1], u = own.unit;
        var gy = -tan * x + drift * 0.5 + (r() - 0.5) * 0.03 * A;
        var grot = -slope + (r() - 0.5) * 2 * 1.2 * A;
        var gsc = 1 + sizeDrift * 0.6 + (r() - 0.5) * 0.04 * A;
        var gk = (r() - 0.5) * 0.04 * A;
        var gs = document.createElement('span');
        gs.className = 'hw-c hw-g';
        gs.style.width = ((gw + 2 * own.pad) / u).toFixed(3) + 'em';
        if (two) {                                              // 벡터 글꼴의 글자 (둘째·셋째 조각은 ss01·ss02)
          gs.textContent = ch;
          if (k) gs.style.fontFeatureSettings = '"ss0' + k + '"';
        } else {
          var at = (-((cell % own.cols) * own.cw) / u).toFixed(4) + 'em ' + (-(Math.floor(cell / own.cols) * own.ch) / u).toFixed(4) + 'em';
          if (hand.mask) { gs.style.webkitMaskPosition = at; gs.style.maskPosition = at; }
          else gs.style.backgroundPosition = at;
        }
        gs.style.transform = 'translateY(' + gy.toFixed(3) + 'em) rotate(' + grot.toFixed(2) + 'deg) scale(' + gsc.toFixed(3) + ')';
        gs.style.marginLeft = (-own.pad / u).toFixed(3) + 'em';
        gs.style.marginRight = (RP.OWN.gap - own.pad / u + gk).toFixed(3) + 'em';
        gs.style.setProperty('--o', (0.9 + r() * 0.1).toFixed(2));
        gs.style.setProperty('--i', counter.n++);
        row.appendChild(gs);
        x += gw / u + RP.OWN.gap + gk;
        return;
      }
      var dy = -tan * x + drift + (r() - 0.5) * 0.06 * A;
      var rot = -slope + (r() - 0.5) * 2 * 2.6 * A;
      var sc = 1 + sizeDrift + (r() - 0.5) * 0.08 * A;
      var kern = (r() - 0.5) * 0.06 * A;
      var span = document.createElement('span');
      span.className = own ? 'hw-c hw-f' : 'hw-c';              // hw-f: 글자 묶음에 없어 임시 필체로 채운 글자
      span.textContent = ch;
      span.style.transform = 'translateY(' + dy.toFixed(3) + 'em) rotate(' + rot.toFixed(2) + 'deg) skewX(' +
        slant.toFixed(2) + 'deg) scale(' + sc.toFixed(3) + ')';
      span.style.marginRight = kern.toFixed(3) + 'em';
      span.style.setProperty('--o', (0.84 + r() * 0.16).toFixed(2));   // 잉크 진하기
      span.style.setProperty('--i', counter.n++);                      // 써지는 순서
      row.appendChild(span);
      x += advanceEm(ch) * (own ? 0.8 : 1) + kern;
    });
    return row;
  }

  // note: { lines[], hand, ink, neat(0 또박또박 ~ 1 자유롭게), seed, size(px, 선택) }
  // 줄 기울기는 줄이 길수록 끝이 많이 벗어나므로, 줄 길이에 맞춰 줄인다.
  RP.renderText = function (note) {
    var hand = note.hand && typeof note.hand === 'object' ? note.hand : RP.hand(note.hand);
    var el = document.createElement('div');
    el.className = 'hw';
    el.style.fontFamily = '"' + hand.family + '",' + RP.FALLBACK;
    el.style.fontWeight = hand.weight || 400;
    el.style.fontSize = (note.size || RP.BASE) * hand.size + 'px';
    el.style.lineHeight = hand.lh;
    el.style.color = RP.inkColor(note.ink);
    if (hand.own) {                                       // 떼어 낸 글자 그림(펜 색으로 물들인 것)과 그 크기를 알려 준다
      var d = hand.own;
      el.classList.add('own');
      if (d.v === 2) {                                    // 벡터 글꼴: 글자색이 곧 펜 색
        el.classList.add('own2');
        el.style.setProperty('--own-font', '"' + hand.font + '"');
      } else {
        if (hand.mask) el.classList.add('mask');
        el.style.setProperty('--own', hand.img);
        el.style.setProperty('--own-size', (d.w / d.unit).toFixed(4) + 'em ' + (d.h / d.unit).toFixed(4) + 'em');
      }
      el.style.setProperty('--own-h', (d.ch / d.unit).toFixed(4) + 'em');
      el.style.setProperty('--own-lh', hand.lh + 'em');
      el.style.setProperty('--own-fb', hand.fbEm.toFixed(3) + 'em');
    }

    var neat = typeof note.neat === 'number' ? RP.clamp(note.neat, 0, 1) : 0.5;
    var A = 0.3 + neat;                                   // 또박또박해도 조금은 흔들린다
    var seed = note.seed || 1;
    var noteRng = RP.rng(seed);
    var bias = (noteRng() - 0.5) * 2 * 1.0 * A;           // 이 글 전체의 줄 기울기 버릇 (도)
    var slant = (noteRng() - 0.5) * 2 * 2.5 * A;          // 이 글 전체의 글자 기울임 (도)
    var counter = { n: 0 };

    var lines = note.lines && note.lines.length ? note.lines : String(note.text || '').split('\n');
    lines.forEach(function (line, li) {
      var r = RP.rng(seed * 7919 + li * 104729 + 13);
      var calm = Math.min(1, 9 / Math.max(1, String(line).length));
      var slope = (bias + (r() - 0.5) * 2 * 0.9 * A) * (0.35 + 0.65 * calm);
      var row = buildLine(String(line), A, r, slope, slant, counter, hand);
      row.style.marginLeft = ((r() - 0.3) * 0.4 * A).toFixed(3) + 'em';
      if (li) row.style.marginTop = ((r() - 0.5) * 0.14 * A).toFixed(3) + 'em';
      el.appendChild(row);
    });
    // 글자 수에 맞춰 "써지는" 속도를 정한다. 긴 글도 span(ms) 안에 끝난다.
    el.style.setProperty('--step', Math.min(24, (note.span || 2200) / Math.max(1, counter.n)).toFixed(2) + 'ms');
    return el;
  };

  /* ---------- 손으로 쓴 획 ---------- */

  // 획 하나: { c: '#rrggbb', b: 기본 반지름, p: [x, y, 압력, x, y, 압력, ...] }
  //   x, y 는 0.1 단위 정수, 압력은 0~100.
  // k 는 한 단위를 몇 픽셀로 그릴지.
  RP.drawStrokes = function (ctx, strokes, k) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokes.forEach(function (st) {
      var p = st.p, n = (p.length / 3) | 0, b = st.b * k;
      if (!n) return;
      var X = function (i) { return (p[i * 3] / 10) * k; };
      var Y = function (i) { return (p[i * 3 + 1] / 10) * k; };
      var R = function (i) { return b * (0.42 + (0.95 * p[i * 3 + 2]) / 100); };
      ctx.strokeStyle = ctx.fillStyle = st.c;
      if (n === 1) { ctx.beginPath(); ctx.arc(X(0), Y(0), R(0), 0, Math.PI * 2); ctx.fill(); return; }
      var px = X(0), py = Y(0);
      for (var i = 1; i < n; i++) {
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineWidth = Math.max(0.5, R(i - 1) + R(i));
        if (i < n - 1) {                       // 점과 점의 가운데를 이어 부드럽게
          var ex = (X(i) + X(i + 1)) / 2, ey = (Y(i) + Y(i + 1)) / 2;
          ctx.quadraticCurveTo(X(i), Y(i), ex, ey);
          px = ex; py = ey;
        } else {
          ctx.lineTo(X(i), Y(i));
        }
        ctx.stroke();
      }
    });
  };

  RP.countPoints = function (strokes) {
    var n = 0;
    strokes.forEach(function (s) { n += s.p.length / 3; });
    return n;
  };
  RP.MAX_POINTS = 45000;   // 한 장에 담는 점의 수 (저장 크기 한도 안쪽)

  /* 획을 저장용으로 줄인다. 좌표를 0.25 단위로 맞추고, 앞 점과의 차이만 가변 길이로 적은 뒤 base64 로 묶는다.
     점 하나가 숫자 세 개(약 13바이트)에서 3바이트쯤으로 줄어, 한 장 가득 쓴 글도 문서 하나에 들어간다. */
  function toBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.slice(i, i + 8192));
    return btoa(s);
  }
  RP.packStrokes = function (strokes) {
    return strokes.map(function (st) {
      var out = [], px = 0, py = 0, p = st.p;
      function put(v) {
        v = v < 0 ? -v * 2 - 1 : v * 2;                     // 음수도 작은 양수로
        while (v > 127) { out.push((v & 127) | 128); v = Math.floor(v / 128); }
        out.push(v);
      }
      for (var i = 0; i + 2 < p.length; i += 3) {
        var x = Math.round(p[i] / 2.5), y = Math.round(p[i + 1] / 2.5);
        put(x - px); put(y - py);
        out.push(RP.clamp(Math.round(p[i + 2]), 0, 127));
        px = x; py = y;
      }
      return { c: st.c, b: st.b, s: toBase64(out) };
    });
  };
  RP.unpackStrokes = function (packed) {
    return (packed || []).map(function (st) {
      var bin = '', p = [], i = 0, x = 0, y = 0;
      try { bin = atob(String(st.s || '')); } catch (e) { bin = ''; }
      function get() {
        var v = 0, mul = 1, b;
        do { b = bin.charCodeAt(i++); v += (b & 127) * mul; mul *= 128; } while (b > 127 && i < bin.length);
        return v % 2 ? -(v + 1) / 2 : v / 2;
      }
      while (i < bin.length) {
        x += get(); y += get();
        if (i >= bin.length) break;
        p.push(Math.round(x * 2.5), Math.round(y * 2.5), bin.charCodeAt(i++));
      }
      return { c: /^#[0-9a-f]{6}$/i.test(st.c) ? st.c : RP.INKS[0].c, b: RP.clamp(Number(st.b) || 2, 0.2, 30), p: p };
    }).filter(function (st) { return st.p.length >= 3; });
  };

  // 손으로 쓰는 종이 한 장. canvas 위에서 펜, 손가락, 마우스 입력을 받아 획으로 모은다.
  RP.InkPad = function (canvas) {
    var self = this;
    var ctx = canvas.getContext('2d');
    var back = document.createElement('canvas');      // 다 쓴 획을 모아 둔 그림
    var bctx = back.getContext('2d');
    var dpr = 1, cw = 0, ch = 0, raf = 0, active = null, cur = null, st = null, penUntil = 0;

    self.strokes = [];
    self.color = RP.INKS[0].c;
    self.base = 2.6;
    self.onchange = null;     // 획이 늘거나 줄 때
    self.onfull = null;       // 더 담을 수 없을 때

    function changed() { if (self.onchange) self.onchange(); }
    function paint() {
      raf = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(back, 0, 0);
      if (cur) RP.drawStrokes(ctx, [cur], dpr);
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(paint); }
    function redrawBack() {
      bctx.setTransform(1, 0, 0, 1, 0, 0);
      bctx.clearRect(0, 0, back.width, back.height);
      RP.drawStrokes(bctx, self.strokes, dpr);
      schedule();
    }
    self.resize = function () {
      var r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      dpr = Math.min(3, window.devicePixelRatio || 1);
      cw = r.width; ch = r.height;
      canvas.width = back.width = Math.round(cw * dpr);
      canvas.height = back.height = Math.round(ch * dpr);
      redrawBack();
    };
    function pos(e) {
      var r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    function pressure(e, d) {
      // 펜은 실제 필압을 쓰고, 손가락과 마우스는 속도로 흉내 낸다 (빠르면 가늘게).
      if (e.pointerType === 'pen' && e.pressure > 0 && e.pressure !== 0.5) return RP.clamp(e.pressure * 1.15, 0.05, 1);
      var dt = Math.max(1, e.timeStamp - st.t);
      var target = RP.clamp(1 - d / dt / 2.4, 0.22, 1);
      st.pr += (target - st.pr) * 0.35;
      return st.pr;
    }
    function addPoint(e, force) {
      var q = pos(e);
      var d = Math.hypot(q.x - st.rx, q.y - st.ry);
      if (!force && d < 1.2) return;
      var pr = pressure(e, d);
      st.sx += (q.x - st.sx) * 0.65;                  // 손떨림을 살짝 눌러 준다
      st.sy += (q.y - st.sy) * 0.65;
      var x = force ? q.x : st.sx, y = force ? q.y : st.sy;
      cur.p.push(Math.round(x * 10), Math.round(y * 10), Math.round(pr * 100));
      st.rx = q.x; st.ry = q.y; st.t = e.timeStamp;
    }
    canvas.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      var now = Date.now();
      if (e.pointerType === 'pen') penUntil = now + 2500;
      else if (e.pointerType === 'touch' && now < penUntil) return;      // 펜을 쓰는 동안 손바닥은 무시
      if (active !== null) return;
      if (RP.countPoints(self.strokes) >= RP.MAX_POINTS) { if (self.onfull) self.onfull(); return; }
      active = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      var q = pos(e);
      st = { rx: q.x, ry: q.y, sx: q.x, sy: q.y, t: e.timeStamp, pr: 0.6 };
      var p0 = e.pointerType === 'pen' && e.pressure > 0 && e.pressure !== 0.5 ? RP.clamp(e.pressure * 1.15, 0.05, 1) : 0.6;
      cur = { c: self.color, b: self.base, p: [Math.round(q.x * 10), Math.round(q.y * 10), Math.round(p0 * 100)] };
      schedule();
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (e.pointerId !== active || !cur) return;
      if (e.pointerType === 'pen') penUntil = Date.now() + 2500;
      var list = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      if (list && list.length) list.forEach(function (ce) { addPoint(ce, false); });
      else addPoint(e, false);
      schedule();
    });
    function finish(e) {
      if (e.pointerId !== active) return;
      active = null;
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) {}
      if (cur) {
        if (e.type === 'pointerup' && cur.p.length > 3) {
          var q = pos(e);
          if (Math.hypot(q.x - st.sx, q.y - st.sy) > 0.5) {
            cur.p.push(Math.round(q.x * 10), Math.round(q.y * 10), Math.round(cur.p[cur.p.length - 1] * 0.7));
          }
        }
        self.strokes.push(cur);
        RP.drawStrokes(bctx, [cur], dpr);
        cur = null;
        schedule();
        changed();
      }
    }
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);

    self.undo = function () { if (self.strokes.pop()) { redrawBack(); changed(); } };
    self.clear = function () { if (self.strokes.length) { self.strokes = []; redrawBack(); changed(); } };
    self.isEmpty = function () { return !self.strokes.length; };

    // 지금 쓴 한 장을 꺼낸다. 종이 크기는 화면의 쓰는 칸 크기 그대로다.
    self.getSheet = function () {
      var w = cw, h = ch;
      self.strokes.forEach(function (s) {
        for (var i = 0; i < s.p.length; i += 3) {
          if (s.p[i] / 10 + 6 > w) w = s.p[i] / 10 + 6;
          if (s.p[i + 1] / 10 + 6 > h) h = s.p[i + 1] / 10 + 6;
        }
      });
      return { w: Math.round(w), h: Math.round(h), strokes: self.strokes };
    };
    // 저장해 둔 한 장을 쓰는 칸에 다시 올린다. 칸 크기가 달라졌으면 폭에 맞춰 줄이거나 키운다.
    self.setSheet = function (sheet) {
      var list = (sheet && sheet.strokes) || [];
      var f = sheet && sheet.w && cw ? Math.min(cw / sheet.w, ch / sheet.h) : 1;
      if (Math.abs(f - 1) < 0.02) f = 1;
      self.strokes = f === 1 ? list.slice() : list.map(function (s) {
        var p = new Array(s.p.length);
        for (var i = 0; i < s.p.length; i += 3) {
          p[i] = Math.round(s.p[i] * f); p[i + 1] = Math.round(s.p[i + 1] * f); p[i + 2] = s.p[i + 2];
        }
        return { c: s.c, b: Math.round(s.b * f * 100) / 100, p: p };
      });
      redrawBack();
      changed();
    };
  };

  // 손으로 쓴 한 장을 캔버스에 그린다. cssWidth 는 화면에서의 폭, crop 은 위에서부터 보여 줄 비율(0~1).
  RP.paintSheet = function (canvas, sheet, cssWidth, crop, background) {
    var dpr = Math.min(3, window.devicePixelRatio || 1);
    var k = (cssWidth / sheet.w) * dpr;
    var w = Math.max(1, Math.round(sheet.w * k)), h = Math.max(1, Math.round(sheet.h * (crop || 1) * k));
    var cap = 3200 / Math.max(w, h);
    if (cap < 1) { k *= cap; w = Math.round(w * cap); h = Math.round(h * cap); }
    canvas.width = w; canvas.height = h;
    var ctx = canvas.getContext('2d');
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, w, h); }
    RP.drawStrokes(ctx, sheet.strokes, k);
  };
})();
