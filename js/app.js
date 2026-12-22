/* 화면
 *
 * 세 가지 화면이 있다.
 *   목록   #y2026         그 해의 색지. 친구 이름별로 글의 첫머리나 한 줄 요약이 놓인다.
 *   글     #y2026-m1      그 해 그 친구의 글 전체. 같은 친구의 다른 해로 넘어갈 수 있다.
 *   올리기 (창)           키보드나 말로 쓰거나, 종이에 쓴 글의 사진·스캔본을 올리거나, 화면에 직접 쓴다.
 *                         2026년 글부터는 사진을 한 장 붙여야 올릴 수 있고, 붙인 사진은 글 위에 테이프로 붙인 것처럼 놓인다.
 * 글과 친구 명단은 저장소(store.js)가 알려 주는 대로 그린다.
 */
(function () {
  'use strict';
  var RP = window.RP, clamp = RP.clamp;
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  var NOW = new Date();
  var LATE = NOW.getMonth() < 3;                     // 1~3월: 지난해 롤링페이퍼를 마무리하는 기간
  var THIS_YEAR = NOW.getFullYear() - (LATE ? 1 : 0);   // '올해' 롤링페이퍼: 그해 1월부터 다음 해 3월 31일까지 쓰고 고칠 수 있다 (서버 규칙도 같다)
  var PEN_SIZES = [1.4, 2.2, 3.6];
  var PREFS_KEY = 'rollingpaper.prefs.v2';
  var MAX_PHOTOS = 8, MAX_SHEETS = 12, MAX_TEXT = 6000, PDF_MAX = 60 * 1024 * 1024;
  var PIC_MAX = 1500, PIC_SMALL = 320;       // 글에 붙이는 사진의 긴 변, 목록에 보일 작은 사진의 긴 변
  var PIC_SINCE = 2026;                      // 이 해의 글부터는 사진을 한 장 붙여야 올릴 수 있다 (그 앞의 옛 글은 붙여도 되고 안 붙여도 된다)
  var ASK_TEXT = '다음은 친구들끼리 해마다 주고받는 롤링페이퍼에 한 사람이 쓴 글이다. 목록에서 이 글을 알아볼 수 있게 한국어 한 문장으로 요약해라. ' +
    '40자 안팎으로, 글쓴이의 말투를 흉내 내지 말고 무슨 이야기인지만 담아라. 요약 문장만 답해라.\n\n글:\n';
  var ASK_PAGES = '사진은 친구들끼리 해마다 주고받는 롤링페이퍼에 한 사람이 손으로 쓴 한국어 글이다. 한 장이 위아래 두 조각으로 나뉘어 순서대로 들어 있을 수 있다. ' +
    '두 가지를 해라. 1) 보이는 대로 옮겨 적는다. 줄바꿈과 문단은 살리고, 읽을 수 없는 글자는 □ 로 적고, 없는 내용을 지어내지 않는다. 조각끼리 겹치는 부분은 한 번만 적는다. ' +
    '2) 무슨 이야기인지 한국어 한 문장(40자 안팎)으로 요약한다. JSON 하나로만 답해라: {"transcript": "옮겨 적은 글", "summary": "요약"}';

  var main = $('main');
  var members = new Map();    // 친구 id -> { name, hand, order, sample }
  var entries = new Map();    // '<해>_<친구 id>' -> 글 (보이는 것: 계정 자리 글이 있으면 그것, 없으면 주인 자리 글)
  var ownerEntries = new Map(); // 주인이 관리하는 자리(entries/)의 글
  var userEntries = new Map();  // 계정 id -> Map('<해>_<친구 id>' -> 글)  그 계정이 자기 자리에 쓴 글
  var claims = new Map();       // 계정 id -> { member, at }  '나는 누구'
  var letterSubs = {};
  var book = { firstYear: THIS_YEAR - 11 };
  var store = null, ok = { members: false, entries: false, book: false, claims: false };
  var slow = false, dead = false, readOnly = false;
  var route = { year: THIS_YEAR, member: null };
  var prefs = { me: '', ink: 'black', neat: 50, penColor: RP.INKS[0].c, penSize: 1, skipClaim: false };
  var draft = { year: THIS_YEAR, member: '', tab: 'typed', text: '', summary: '', hand: 'pen', ink: 'black', neat: 50, seed: RP.newSeed() };
  var compose = { photos: [], sheets: [{ w: 0, h: 0, strokes: [] }], sheet: 0, busy: false, editing: null, job: 0, reading: '', pic: null, picJob: 0, picBusy: false };
  var voice = { d: null, state: 'idle', partial: '', heard: false, lang: 'ko', off: false, key: '' };
  var COARSE = !!(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);   // 손가락으로 쓰는 기기(전화기, 패드)
  var pad = null, aiCtl = null;
  var inkCache = new Map();   // '<글 id>_<장>|<고친 때>' -> Promise<한 장 | null>
  var opened = new Set();     // 이번에 이미 펼쳐 본 글. 써지는 효과는 처음 한 번만 보여 준다.
  var dashScroll = {};
  var timers = {};

  /* ---------- 작은 도구 ---------- */

  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(timers.toast);
    timers.toast = setTimeout(function () { t.hidden = true; }, 3800);
  }
  function num(v, d, lo, hi) { v = Number(v); return isFinite(v) ? clamp(v, lo, hi) : d; }
  function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
  function okId(v) { return typeof v === 'string' && (/^[A-Za-z0-9_-]{4,80}$/.test(v) || /^[0-9]{4}\/[a-z0-9_-]{1,40}\/[A-Za-z0-9_-]{8,80}\.(jpg|png|webp)$/.test(v)); }
  function assetUrl(id) { return RP.assetUrl ? RP.assetUrl(id) : '/_blob/' + id; }   // 웹앱에서는 서명된 주소
  function okMember(v) { return typeof v === 'string' && /^[A-Za-z0-9]{1,24}$/.test(v); }
  function eid(year, mid) { return year + '_' + mid; }
  function confirmed() { return ok.members && ok.entries && ok.book && ok.claims; }
  function noWrite() { return !store || dead || readOnly || store.canWrite === false; }
  // 함께 쓰는 롤링페이퍼에서는 계정마다 '나는 누구'를 한 번 고르고, 그 친구의 글만 쓴다. 주인은 모두 쓸 수 있다.
  function accounts() { return !!store && store.mode === 'db' && !!store.claims; }
  function claimantOf(mid) {
    var best = null;
    claims.forEach(function (c, uid) {
      if (c.member === mid && (!best || c.at < best.at || (c.at === best.at && uid < best.uid))) best = { uid: uid, at: c.at };
    });
    return best ? best.uid : '';
  }
  function myMember() {
    if (!accounts()) return members.has(prefs.me) ? prefs.me : '';
    var c = claims.get(store.me);
    return c && members.has(c.member) && claimantOf(c.member) === store.me ? c.member : '';
  }
  function needClaim() { return accounts() && !store.isOwner && !myMember(); }
  function yearOpen(y) { return y === THIS_YEAR; }   // 올해 글만 올리고 고칠 수 있다. 지난 해 글은 주인도 볼 수만 있다
  function canWriteFor(mid, y) {
    if (noWrite() || !yearOpen(y)) return false;
    if (!accounts() || store.isOwner) return true;
    return !!mid && mid === myMember();
  }
  function srcFor(mid) {                   // 이 친구의 글을 쓸 자리: 내 계정 자리, 주인 자리(''), 쓸 수 없으면 null
    if (!accounts()) return '';
    if (store.single) return mid && (mid === myMember() || store.isOwner) ? '' : null;
    if (mid && mid === myMember()) return store.me;
    return store.isOwner ? '' : null;
  }
  function dateText(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.getMonth() + 1 + '월 ' + d.getDate() + '일';
  }
  function kindText(e) {
    if (e.kind === 'photos') return '손글씨 사진·스캔 ' + e.images.length + '장';
    if (e.kind === 'ink') return '화면에 손으로 쓴 ' + e.sheets + '장';
    return '키보드·말로 쓴 글';
  }
  function sortedMembers() {
    return Array.from(members.keys()).map(function (id) { return Object.assign({ id: id }, members.get(id)); })
      .sort(function (a, b) { return a.order - b.order || (a.id < b.id ? -1 : 1); });
  }
  function yearsList() {
    var first = clamp(book.firstYear, 1990, THIS_YEAR), last = THIS_YEAR, out = [];
    entries.forEach(function (e) { if (e.year < first) first = e.year; if (e.year > last) last = e.year; });
    for (var y = last; y >= first; y--) out.push(y);
    return out;
  }
  // 붙인 사진은 글마다 조금씩 다르게 기울어 있다 (같은 글은 늘 같은 쪽으로). 너무 길쭉한 사진은 가운데만 보인다.
  function tiltOf(key) {
    var h = 7;
    for (var i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
    var a = (20 + Math.abs(h) % 31) / 10;        // 2도에서 5도 사이
    return h & 1 ? a : -a;
  }
  function ratioOf(pic) { return clamp(pic.w / pic.h, 0.72, 1.4); }
  function nameEl(m) {                       // 친구 이름은 그 친구 필체로, 형광펜을 그은 것처럼
    var hand = RP.hand(m.hand), s = el('span', 'name', m.name);
    s.style.fontFamily = '"' + hand.family + '",' + RP.FALLBACK;
    s.style.setProperty('--fs', hand.size);
    return s;
  }

  // 함께 쓰는 저장소의 내용은 다른 사람이 넣은 데이터다. 그리기 전에 모양을 확인한다.
  function normMember(d) {
    if (!d || typeof d !== 'object') return null;
    var name = str(d.name, 12).trim();
    if (!name) return null;
    return { name: name, hand: RP.hand(str(d.hand, 20)).id, order: num(d.order, 0, -1e9, 1e9), sample: d.sample === true };
  }
  function normEntry(id, d) {
    if (!d || typeof d !== 'object') return null;
    var e = {
      year: num(d.year, 0, 1900, 2300) | 0, member: str(d.member, 24),
      kind: d.kind === 'photos' || d.kind === 'ink' ? d.kind : 'typed',
      summary: str(d.summary, 160).trim(), transcript: str(d.transcript, 8000),
      at: num(d.at, 0, 0, 1e15), updated: num(d.updated, 0, 0, 1e15), sample: d.sample === true
    };
    if (!okMember(e.member) || eid(e.year, e.member) !== id) return null;
    if (e.kind === 'photos') {
      e.images = (Array.isArray(d.images) ? d.images : []).slice(0, 12).filter(function (im) { return im && okId(im.id); })
        .map(function (im) { return { id: im.id, w: num(im.w, 3, 1, 30000), h: num(im.h, 4, 1, 30000) }; });
      e.thumb = okId(d.thumb) ? d.thumb : '';
      if (!e.images.length) return null;
    } else if (e.kind === 'ink') {
      e.sheets = num(d.sheets, 0, 0, MAX_SHEETS) | 0;
      if (!e.sheets) return null;
    } else {
      e.text = str(d.text, 8000);
      e.hand = str(d.hand, 20) === 'own' ? 'own' : RP.hand(str(d.hand, 20)).id;     // 'own': 그 친구의 옛 글에서 뗀 진짜 글씨
      e.ink = str(d.ink, 20) || 'black';
      e.neat = num(d.neat, 0.5, 0, 1);
      e.seed = num(d.seed, 1, 1, 0x7fffffff) | 0;
      if (!e.text.trim()) return null;
    }
    var pc = d.pic;                          // 글에 붙인 사진 한 장 (없을 수 있다)
    if (pc && typeof pc === 'object' && okId(pc.id)) e.pic = { id: pc.id, t: okId(pc.t) ? pc.t : '', w: num(pc.w, 3, 1, 30000), h: num(pc.h, 4, 1, 30000) };
    return e;
  }

  /* ---------- 손글씨로 흘려 쓰기 ---------- */

  function fallbackHand(memberId) { var m = members.get(memberId); return m ? m.hand : 'pen'; }
  // 이 친구 이름으로 타자한 글을 진짜 글씨로 보여 줄 수 있는가
  function ownOk(memberId) { return !!memberId && members.has(memberId) && RP.hasOwn(memberId); }

  // 상자 폭에 맞춰 줄을 나누고 손글씨로 그린다. opt: { size, maxLines, animate, span }
  function flowText(box, e, opt) {
    var width = box.clientWidth;
    if (!width) return;
    var hand = RP.handOf(e.hand, e.member, fallbackHand(e.member), e.ink);     // 진짜 글씨가 준비되지 않았으면 임시 필체가 된다
    var maxEm = width / (opt.size * hand.size) - 0.75;
    var lines = RP.wrapText(e.text, hand, maxEm, opt.maxLines && !opt.tail ? opt.maxLines + 3 : 600);
    if (opt.maxLines && opt.tail) {                  // 지금 쓰는 글: 마지막 줄들을 보여 준다 (앞은 … 로)
      while (lines.length && !lines[lines.length - 1]) lines.pop();
      if (lines.length > opt.maxLines) {
        lines = lines.slice(-opt.maxLines);
        var first = lines[0];
        while (first.length > 1 && RP.measureEm(hand, '… ' + first) > maxEm) first = first.slice(1);
        lines[0] = '… ' + first.replace(/^\s+/, '');
      }
    } else if (opt.maxLines) {
      while (lines.length && !lines[0]) lines.shift();
      if (lines.length > opt.maxLines) {
        lines = lines.slice(0, opt.maxLines);
        while (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
        var last = lines[lines.length - 1];
        while (last.length > 1 && RP.measureEm(hand, last + ' …') > maxEm) last = last.slice(0, -1);
        lines[lines.length - 1] = last.replace(/[\s.,!?]+$/, '') + ' …';
      }
    }
    var hw = RP.renderText({ lines: lines, hand: hand, ink: e.ink, neat: e.neat, seed: e.seed, size: opt.size, span: opt.span });
    hw.setAttribute('aria-hidden', 'true');
    if (opt.animate) hw.classList.add('writing');
    box.textContent = '';
    box.appendChild(hw);
    box._flow = { e: e, opt: Object.assign({}, opt, { animate: false }), width: width };
  }
  // 필체 폰트가 준비된 뒤에 그린다. 그 사이에 상자가 다른 글로 바뀌었으면 그리지 않는다.
  function flowWhenReady(box, e, opt) {
    box._want = e;
    RP.loadHand(e.hand, opt.maxLines ? e.text.slice(0, 200) : e.text, e.member, fallbackHand(e.member), e.ink).then(function () {
      if (box._want === e && box.isConnected) flowText(box, e, opt);
    });
  }
  function reflowAll() {                     // 화면 폭이 바뀌면 줄을 다시 나눈다
    Array.prototype.forEach.call(document.querySelectorAll('[data-flow]'), function (box) {
      if (box._flow && box.clientWidth && Math.abs(box.clientWidth - box._flow.width) > 2) flowText(box, box._flow.e, box._flow.opt);
    });
    Array.prototype.forEach.call(document.querySelectorAll('canvas[data-sheet]'), function (cv) { if (cv._paint) cv._paint(); });
    placeStuck();
  }
  function readerSize() { return clamp(main.clientWidth * 0.052, 18, 24); }

  // 손으로 쓴 한 장을 가져온다 (한 번 가져온 장은 기억해 둔다).
  function getSheet(e, i) {
    var id = eid(e.year, e.member) + '_' + i, key = id + '|' + e.updated + '|' + (e.src || '');
    if (!inkCache.has(key)) {
      inkCache.set(key, store.getInk(id, e.src || null).then(function (d) {
        if (!d || !Array.isArray(d.strokes)) return null;
        var sheet = { w: num(d.w, 300, 20, 6000), h: num(d.h, 400, 20, 9000), strokes: RP.unpackStrokes(d.strokes.slice(0, 6000)) };
        return sheet.strokes.length ? sheet : null;
      }).catch(function () { inkCache.delete(key); return null; }));
    }
    return inkCache.get(key);
  }

  /* ---------- 주소(#)와 화면 바꾸기 ---------- */

  function parseHash() {
    var m = /^#y(\d{4})(?:-([A-Za-z0-9]+))?$/.exec(location.hash || '');
    var year = m ? Number(m[1]) : THIS_YEAR;
    if (yearsList().indexOf(year) < 0) return { year: THIS_YEAR, member: null };
    return { year: year, member: (m && m[2]) || null };
  }
  function go(year, mid) {
    var h = '#y' + year + (mid ? '-' + mid : '');
    if (location.hash === h) onRoute(); else location.hash = h;
  }
  function onRoute() {
    var next = parseHash(), wasReader = !!route.member;
    if (!wasReader) dashScroll[route.year] = main.scrollTop;
    var moved = next.year !== route.year || next.member !== route.member;
    route = next;
    render();
    if (moved) main.scrollTop = route.member ? 0 : dashScroll[route.year] || 0;
  }
  window.addEventListener('hashchange', onRoute);

  function render() {
    var reading = !!route.member;
    $('dash').hidden = reading;
    $('reader').hidden = !reading;
    document.documentElement.style.setProperty('--paper', RP.yearColor(route.year));
    if (reading) renderReader(); else { renderYears(); renderDash(); }
    refresh();
  }
  function renderSoon() {
    if (timers.render) return;
    timers.render = requestAnimationFrame(function () { timers.render = 0; render(); });
  }

  /* ---------- 목록: 연도 탭과 친구별 첫머리 ---------- */

  function renderYears() {
    var box = $('years'), list = yearsList(), has = {};
    entries.forEach(function (e) { has[e.year] = (has[e.year] || 0) + 1; });
    var sig = list.map(function (y) { return y + ':' + (has[y] || 0); }).join(',') + '|' + route.year;
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    var focused = document.activeElement && document.activeElement.parentNode === box ? document.activeElement.id : '';
    box.textContent = '';
    list.forEach(function (y) {
      var b = el('button', has[y] ? 'has' : '', String(y));
      b.type = 'button';
      b.id = 'tab-' + y;
      b.dataset.y = y;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(y === route.year));
      b.setAttribute('aria-label', y + '년' + (has[y] ? ', 글 ' + has[y] + '편' : ', 아직 글 없음'));
      b.tabIndex = y === route.year ? 0 : -1;
      b.style.setProperty('--c', RP.yearColor(y));
      box.appendChild(b);
    });
    if (focused && $(focused)) $(focused).focus();
    var cur = $('tab-' + route.year);
    if (cur) box.scrollLeft = Math.max(0, cur.offsetLeft - box.clientWidth / 2 + cur.offsetWidth / 2);
  }
  $('years').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (b) go(Number(b.dataset.y), null);
  });
  $('years').addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    var list = yearsList(), i = list.indexOf(route.year) + (e.key === 'ArrowRight' ? 1 : -1);
    if (i < 0 || i >= list.length) return;
    e.preventDefault();
    go(list[i], null);
    var t = $('tab-' + list[i]);
    if (t) { t.focus(); t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  });

  function buildSnip(m, y, e) {
    var node, top = el('div', 'snip-top');
    top.appendChild(nameEl(m));
    if (!e) {                                  // 아직 글이 없는 자리
      node = el('div', 'snip empty');
      node.appendChild(top);
      node.appendChild(el('span', 'snip-wait', y === THIS_YEAR ? '아직 비어 있는 자리' : '아직 옮겨 오지 않은 글'));
      if (canWriteFor(m.id, y)) {
        var b = el('button', 'mini', y === THIS_YEAR ? '글 올리기' : '옛 글 올리기');
        b.type = 'button';
        b.dataset.write = m.id;
        b.setAttribute('aria-label', m.name + '의 ' + y + '년 글 올리기');
        node.appendChild(b);
      }
      return node;
    }
    node = el('a', 'snip');
    node.href = '#y' + y + '-' + m.id;
    var gist = e.summary || (e.kind === 'typed' ? e.text.replace(/\s+/g, ' ').slice(0, 60) : kindText(e));
    node.setAttribute('aria-label', m.name + ', ' + y + '년. ' + gist + '. 전체 읽기');
    top.appendChild(el('span', 'snip-meta', [dateText(e.at), e.sample ? '예시' : ''].filter(Boolean).join(' · ')));
    node.appendChild(top);
    var body = el('div', 'snip-body');
    node.appendChild(body);
    if (e.summary) {
      var sum = el('p', 'snip-sum');
      sum.appendChild(el('span', 'chip', '요약'));
      sum.appendChild(document.createTextNode(e.summary));
      node.appendChild(sum);
    }
    node.appendChild(el('span', 'snip-more', '전체 읽기 ›'));
    if (e.pic) {                               // 붙인 사진은 자리 한쪽에 작게
      var pin = el('span', 'pin'), pim = el('img');
      pin.style.setProperty('--tilt', tiltOf(eid(y, m.id)) + 'deg');
      pin.style.setProperty('--ar', String(ratioOf(e.pic)));
      pim.alt = '';
      pim.loading = 'lazy';
      pim.src = assetUrl(e.pic.t || e.pic.id);
      pin.appendChild(pim);
      top.appendChild(pin);
    }
    node._fill = function () {
      if (e.kind === 'typed') {
        body.dataset.flow = '1';
        flowWhenReady(body, e, { size: 19, maxLines: 3 });
        return;
      }
      var frame = el('div', 'taped');
      body.appendChild(frame);
      if (e.kind === 'photos') {
        var img = el('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = assetUrl(e.thumb || e.images[0].id);
        frame.appendChild(img);
        return;
      }
      var cv = el('canvas');
      cv.dataset.sheet = '1';
      frame.appendChild(cv);
      getSheet(e, 0).then(function (sheet) {
        if (!sheet || !cv.isConnected) return;
        cv._paint = function () {
          var w = frame.clientWidth || 280;
          RP.paintSheet(cv, sheet, w, Math.min(1, (118 / w) * (sheet.w / sheet.h)));
        };
        cv._paint();
      });
    };
    return node;
  }
  function syncClaimCard() {
    var owner = accounts() && store.isOwner;
    $('claimCard').hidden = !!(store && store.single) || !(confirmed() && members.size && !noWrite() && (needClaim() || owner && !myMember() && !prefs.skipClaim));
    $('btnSkipClaim').hidden = !owner;
  }
  $('btnClaim').addEventListener('click', function () { openSettings(); });
  $('btnSkipClaim').addEventListener('click', function () { prefs.skipClaim = true; savePrefs(); syncClaimCard(); });
  function renderDash() {
    syncClaimCard();
    var y = route.year, list = sortedMembers(), written = 0, samples = 0;
    list.forEach(function (m) { if (entries.has(eid(y, m.id))) written++; });
    entries.forEach(function (e) { if (e.sample) samples++; });
    $('dashYear').textContent = String(y);
    $('dashCount').textContent = !list.length ? '' : written ? list.length + '명 중 ' + written + '명이 썼어요'
      : y === THIS_YEAR ? '아직 아무도 안 썼어요' : '아직 옮겨 오지 않은 해예요';
    var note = '';
    if (store && confirmed() && !list.length) note = '친구 명단부터 만들어 주세요. 위의 친구·설정에서 이름을 넣으면 여기에 한 사람씩 자리가 생겨요.';
    else if (samples) note = '지금 보이는 친구와 글은 예시예요. 친구·설정에서 이름을 바꾸고 예시 글을 지울 수 있어요.';
    $('dashNote').textContent = note;
    $('dashNote').hidden = !note;

    var box = $('snips'), keep = {};
    list.forEach(function (m, i) {
      var e = entries.get(eid(y, m.id)), key = 'snip-' + m.id;
      var sig = [y, m.name, m.hand, canWriteFor(m.id, y), e ? [e.updated, e.kind, e.summary, e.text ? e.text.length : 0, e.thumb, e.sample, e.pic ? e.pic.id : ''].join('|') : 'none'].join('~');
      var node = null;
      Array.prototype.some.call(box.children, function (n) { if (n.dataset.key === key) { node = n; return true; } return false; });
      if (!node || node.dataset.sig !== sig) {          // 바뀐 자리만 다시 그린다
        var fresh = buildSnip(m, y, e);
        fresh.dataset.key = key;
        fresh.dataset.sig = sig;
        if (node) box.replaceChild(fresh, node); else box.appendChild(fresh);
        node = fresh;
        if (node._fill) node._fill();
      }
      keep[key] = 1;
      if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null);
    });
    Array.prototype.slice.call(box.children).forEach(function (n) { if (!keep[n.dataset.key]) n.remove(); });
    paintLiveAll();
  }
  $('snips').addEventListener('click', function (e) {
    var b = e.target.closest('[data-write]');
    if (b) openCompose(route.year, b.dataset.write);
  });

  /* ---------- 글 전체 ---------- */

  function setHop(a, m, y, label) {
    a.textContent = label;
    if (m) { a.href = '#y' + y + '-' + m.id; a.removeAttribute('aria-disabled'); a.setAttribute('aria-label', label.replace(/[‹›]/g, '').trim() + ': ' + m.name); }
    else { a.href = '#y' + y; a.setAttribute('aria-disabled', 'true'); a.removeAttribute('aria-label'); }
  }
  // 글에 붙인 사진을 글 위에 올린다. 종이에 붙인 사진처럼 글의 일부를 가리고, 누르면 들춰진다.
  function addStuck(body, e, m, id) {
    var b = el('button', 'stuck'), img = el('img');
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', (m ? m.name + '의 글에 ' : '글에 ') + '붙인 사진. 누르면 들춰서 가려진 글을 볼 수 있어요');
    b.style.setProperty('--tilt', tiltOf(id) + 'deg');
    b.style.setProperty('--ar', String(ratioOf(e.pic)));
    img.alt = '';
    img.src = assetUrl(e.pic.id);
    b.appendChild(img);
    b.appendChild(el('span', 'cap', '눌러서 들춰 보기'));
    body.appendChild(b);
    placeStuck();
  }
  function placeStuck() {                    // 글이 짧아도 사진이 종이 밖으로 나가지 않게 하고, 들췄을 때 글이 비켜 줄 높이를 정한다
    var body = $('letterBody'), s = body.querySelector('.stuck');
    if (!s || !body.clientWidth) { if (!s) body.style.minHeight = ''; return; }
    body.style.minHeight = 'max(34vh, ' + (s.offsetHeight + 34) + 'px)';
    body.style.setProperty('--gap', Math.ceil(s.offsetHeight * 0.25 + s.offsetWidth * 0.09) + 6 + 'px');   // 들춘 사진이 차지하는 높이
  }
  function liftStuck(up) {                   // up 을 주지 않으면 들춘 것은 내리고 내린 것은 들춘다
    var body = $('letterBody'), s = body.querySelector('.stuck');
    if (!s) return;
    var on = up === undefined ? !s.classList.contains('up') : !!up;
    s.classList.toggle('up', on);
    body.classList.toggle('lifted', on);
    s.setAttribute('aria-pressed', String(on));
    s.lastChild.textContent = on ? '눌러서 다시 붙이기' : '눌러서 들춰 보기';
  }
  function fillLetter(body, e, m, id) {
    if (e.pic) addStuck(body, e, m, id);
    if (e.kind === 'typed') {
      var box = el('div');
      box.dataset.flow = '1';
      body.appendChild(box);
      body.appendChild(el('div', 'sr', e.text));          // 화면 낭독기에는 글을 통째로
      flowWhenReady(box, e, { size: readerSize(), animate: !opened.has(id), span: 1600 });
      opened.add(id);
      return;
    }
    var name = m ? m.name : '친구';
    if (e.kind === 'photos') {
      e.images.forEach(function (im, i) {
        var fig = el('figure', 'shot'), img = el('img');
        img.alt = name + '의 ' + e.year + '년 글 ' + (i + 1) + '쪽 (손글씨 사진)';
        img.width = im.w;
        img.height = im.h;
        if (i) img.loading = 'lazy';
        img.src = assetUrl(im.id);
        fig.tabIndex = 0;
        fig.setAttribute('role', 'button');
        fig.setAttribute('aria-label', (i + 1) + '쪽 크게 보기');
        fig.appendChild(img);
        body.appendChild(fig);
      });
    } else {
      for (var i = 0; i < e.sheets; i++) (function (i) {
        var cv = el('canvas', 'inkpage');
        cv.dataset.sheet = '1';
        cv.setAttribute('role', 'img');
        cv.setAttribute('aria-label', name + '의 ' + e.year + '년 글 ' + (i + 1) + '장 (손으로 쓴 글)');
        cv.width = 30; cv.height = 40;
        body.appendChild(cv);
        getSheet(e, i).then(function (sheet) {
          if (!sheet || !cv.isConnected) return;
          cv._paint = function () { RP.paintSheet(cv, sheet, body.clientWidth || 320); };
          cv._paint();
        });
      })(i);
    }
    if (e.transcript) {
      var det = el('details', 'typed');
      det.appendChild(el('summary', '', '옮겨 적은 글 보기'));
      det.appendChild(el('p', 'plain', e.transcript));
      body.appendChild(det);
    }
  }
  function renderReader() {
    var y = route.year, mid = route.member, id = eid(y, mid), m = members.get(mid), e = entries.get(id);
    var back = $('btnBack');
    back.href = '#y' + y;
    back.textContent = '‹ ' + y + ' 목록';
    var withEntry = sortedMembers().filter(function (x) { return entries.has(eid(y, x.id)); });
    var at = -1;
    withEntry.forEach(function (x, i) { if (x.id === mid) at = i; });
    setHop($('btnPrev'), at > 0 ? withEntry[at - 1] : null, y, '‹ 이전 친구');
    setHop($('btnNext'), at >= 0 && at < withEntry.length - 1 ? withEntry[at + 1] : null, y, '다음 친구 ›');

    var nameBox = $('letterName');
    nameBox.textContent = '';
    if (m) {
      var hand = RP.hand(m.hand);
      nameBox.style.setProperty('--fs', hand.size);
      nameBox.appendChild(nameEl(m));
    } else nameBox.textContent = '알 수 없는 친구';
    $('letterMeta').textContent = e ? [y + '년', dateText(e.at) + '에 올림', kindText(e), e.sample ? '예시' : ''].filter(Boolean).join(' · ') : y + '년';

    var body = $('letterBody');
    var sig = e ? [id, e.updated, e.kind, e.transcript.length, e.text ? e.text.length : 0, m ? m.name : '', e.pic ? e.pic.id : ''].join('|') : 'none|' + id + '|' + confirmed();
    if (body.dataset.sig !== sig) {
      body.dataset.sig = sig;
      body.textContent = '';
      body.style.minHeight = '';
      body.classList.remove('lifted');
      if (e) fillLetter(body, e, m, id);
      else body.appendChild(el('p', 'note', store && confirmed() ? '이 해에는 아직 이 친구의 글이 없어요.' : '글을 불러오는 중…'));
    }
    $('letterSum').hidden = !(e && e.summary);
    $('letterSumText').textContent = e ? e.summary : '';
    $('letterTools').hidden = !e || !canWriteFor(mid, route.year) || srcFor(mid) !== (e.src || '') && !(accounts() && store.isOwner);
    if (!aiCtl) $('btnAi').textContent = e && e.summary ? 'Claude에게 요약 다시 맡기기' : 'Claude에게 요약 맡기기';
    $('btnAi').hidden = !!RP.noAi;

    var nav = $('otherYears'), ys = [];
    entries.forEach(function (x) { if (x.member === mid) ys.push(x.year); });
    ys.sort(function (a, b) { return b - a; });
    nav.textContent = '';
    if (ys.length > 1 || (ys.length === 1 && ys[0] !== y)) {
      nav.appendChild(el('span', '', (m ? m.name : '이 친구') + '의 다른 해'));
      ys.forEach(function (yy) {
        var a = el('a', '', String(yy));
        a.href = '#y' + yy + '-' + mid;
        a.style.setProperty('--c', RP.yearColor(yy));
        if (yy === y) a.setAttribute('aria-current', 'page');
        nav.appendChild(a);
      });
    }
  }
  function toggleZoom(fig) {
    var on = fig.classList.toggle('zoom');
    if (on) { fig.scrollLeft = (fig.scrollWidth - fig.clientWidth) / 2; liftStuck(true); }   // 크게 볼 때는 붙인 사진을 들춰 둔다
  }
  $('letterBody').addEventListener('click', function (e) {
    if (e.target.closest('.stuck')) { liftStuck(); return; }
    var fig = e.target.closest('.shot');
    if (fig) toggleZoom(fig);
  });
  $('letterBody').addEventListener('keydown', function (e) {
    var fig = e.target.closest('.shot');
    if (fig && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleZoom(fig); }
  });

  /* ---------- 저장소에서 오는 소식 ---------- */

  function settle(kind, isOk) {
    if (isOk) ok[kind] = true;
    if (confirmed()) { slow = false; clearTimeout(timers.load); }
    renderSoon();
  }
  function onMembers(changes, isOk) {
    changes.forEach(function (ch) {
      var m = ch.type === 'removed' || !okMember(ch.id) ? null : normMember(ch.data);
      if (m) members.set(ch.id, m); else members.delete(ch.id);
    });
    if (!$('settings').hidden) renderRoster();
    settle('members', isOk);
    if (live.room) { liveRead(live.room.peers()); liveSoon(); }    // 명단이 바뀌면 같이 있는 사람·쓰는 글을 다시 확인한다
  }
  function onEntries(changes, isOk) {
    changes.forEach(function (ch) {
      var e = ch.type === 'removed' ? null : normEntry(ch.id, ch.data);
      if (e) { e.src = ''; ownerEntries.set(ch.id, e); } else ownerEntries.delete(ch.id);
    });
    rebuildEntries();
    settle('entries', isOk);
  }
  // 보이는 글 = 주인 자리 글 위에, 그 친구를 고른 계정이 자기 자리에 쓴 글을 덮는다.
  function rebuildEntries() {
    entries.clear();
    ownerEntries.forEach(function (e, id) { entries.set(id, e); });
    userEntries.forEach(function (map, uid) {
      map.forEach(function (e, id) { if (claimantOf(e.member) === uid) entries.set(id, e); });
    });
  }
  function onClaims(changes, isOk) {
    changes.forEach(function (ch) {
      var d = ch.data, okUid = /^[A-Za-z0-9_.~:@+-]{1,200}$/.test(ch.id);
      if (ch.type !== 'removed' && okUid && d && okMember(d.member)) claims.set(ch.id, { member: d.member, at: num(d.at, 0, 0, 1e15) });
      else claims.delete(ch.id);
      if (ch.type !== 'removed' && okUid && !letterSubs[ch.id]) watchLetters(ch.id);
    });
    rebuildEntries();
    if (!$('settings').hidden) renderRoster();
    settle('claims', isOk);
    liveSoon();
  }
  function watchLetters(uid) {
    letterSubs[uid] = store.watchLetters(uid, function (changes) {
      var map = userEntries.get(uid) || new Map();
      changes.forEach(function (ch) {
        var e = ch.type === 'removed' ? null : normEntry(ch.id, ch.data);
        if (e) { e.src = uid; map.set(ch.id, e); } else map.delete(ch.id);
      });
      userEntries.set(uid, map);
      rebuildEntries();
      renderSoon();
    }, function () {});
  }
  function onBook(b, isOk) {
    book.firstYear = num(b && b.firstYear, THIS_YEAR - 11, 1990, THIS_YEAR) | 0;
    if (!$('settings').hidden && document.activeElement !== $('firstYear')) $('firstYear').value = String(book.firstYear);
    settle('book', isOk);
  }
  function onStoreError() {
    dead = true;
    clearTimeout(timers.load);
    renderSoon();
  }
  function failed(e) {
    var code = e && e.code;
    if (code === 'quota_exceeded' || code === 'quota_or_state') toast('저장 공간이 가득 찼어요. 오래된 글이나 사진을 지우면 다시 올릴 수 있어요.');
    else if (code === 'not_ready') toast('아직 불러오는 중이에요. 잠시 후 다시 눌러 주세요.');
    else if (code === 'too_large') toast('사진이 너무 커요. 더 작은 사진으로 올려 주세요.');
    else if (code === 'unsupported_type') toast((e && e.message) || '이 파일은 올릴 수 없어요.');
    else if (code === 'revoked' || code === 'not_granted' || (code === 'invalid_argument' && store && store.canWrite !== true)) {
      readOnly = true;            // 권한을 미리 알 수 없었고, 멀쩡한 글이 거절됐다
      toast('여기에는 쓸 권한이 없어요. 읽기만 할 수 있어요.');
    }
    else toast('저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
    renderSoon();
  }
  function save(promise) { return promise.catch(failed); }

  /* ---------- 아래쪽 안내와 버튼 ---------- */

  function statusText() {
    if (!store) return slow ? '아직 불러오지 못했어요. 잠시만 기다려 주세요.' : '롤링페이퍼를 불러오는 중…';
    if (dead) return '연결이 끊겼어요. 화면을 새로 열면 다시 이어집니다.';
    if (store.mode === 'local') return '미리보기 화면이에요. 여기서 올린 글은 이 기기에만 남아요.';
    if (!confirmed()) return slow ? '연결이 늦어요. 보이는 내용이 최신이 아닐 수 있어요.' : '롤링페이퍼를 불러오는 중…';
    if (noWrite()) return '읽기만 할 수 있는 롤링페이퍼예요.';
    if (!yearOpen(route.year)) return '지난 해 글은 볼 수만 있어요. 고치거나 지울 수 없어요.';
    if (LATE) return '늦게 쓰는 친구를 위해 ' + THIS_YEAR + '년 롤링페이퍼는 3월 31일까지 쓰고 고칠 수 있어요.';
    return '함께 쓰는 롤링페이퍼예요. 올린 글은 바로 저장됩니다.';
  }
  function writeTarget() {                         // 아래쪽 단추가 열 글: 보고 있는 친구(쓸 수 있으면) 또는 나
    if (route.member && canWriteFor(route.member, route.year)) return route.member;
    return accounts() && !store.isOwner ? myMember() : route.member;
  }
  function refresh() {
    $('status').textContent = statusText();
    var b = $('btnWrite'), who = writeTarget(), e = who ? entries.get(eid(route.year, who)) : null, mine = accounts() && who && who === myMember();
    b.disabled = noWrite() || !confirmed();
    b.textContent = store && noWrite() && !dead ? '읽기 전용'
      : !yearOpen(route.year) ? '올해 글 보러 가기'
      : needClaim() ? '나는 누구인지 고르기'
      : e ? (mine ? '내 글 고치기' : '이 글 고치기')
      : mine ? (route.year === THIS_YEAR ? '내 글 쓰기' : '내 옛 글 올리기')
      : route.year === THIS_YEAR || route.member ? '글 올리기' : '옛 글 올리기';
  }

  /* ---------- 글 올리기 ---------- */

  function loadPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
      if (!p) return;
      ['me', 'ink', 'penColor'].forEach(function (k) { if (typeof p[k] === 'string') prefs[k] = p[k]; });
      if (typeof p.neat === 'number') prefs.neat = clamp(p.neat, 0, 100);
      if (p.penSize === 0 || p.penSize === 1 || p.penSize === 2) prefs.penSize = p.penSize;
      if (p.live === false) prefs.live = false;
      if (p.skipClaim === true) prefs.skipClaim = true;
    } catch (e) {}
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
  }
  // 새 버전이 올라와 화면이 다시 열려도 쓰던 글을 잃지 않게 맡겨 둔다.
  function hotState() {
    if ($('compose').hidden) return {};
    return { draft: Object.assign({}, draft, { text: $('text').value, summary: $('summary').value }) };
  }
  function hotSave() {
    try { if (window.claude && window.claude.hot && window.claude.hot.snapshot) window.claude.hot.snapshot(hotState); } catch (e) {}
  }

  function pressGroup(box, value) {
    Array.prototype.forEach.call(box.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === String(value))); });
  }
  function buildChoices() {
    var mine = el('button', 'own');
    mine.type = 'button'; mine.id = 'hand-own'; mine.dataset.v = 'own'; mine.hidden = true;
    $('handChips').appendChild(mine);
    RP.HANDS.forEach(function (h) {
      var b = el('button', '', h.label);
      b.type = 'button'; b.id = 'hand-' + h.id; b.dataset.v = h.id;
      b.style.fontFamily = '"' + h.family + '",' + RP.FALLBACK;
      b.style.fontSize = Math.round(24 * h.size) + 'px';
      $('handChips').appendChild(b);
    });
    RP.INKS.forEach(function (c) {
      [['inkDots', 'ink-', c.id], ['penDots', 'pen-', c.c]].forEach(function (t) {
        var b = el('button');
        b.type = 'button'; b.id = t[1] + c.id; b.dataset.v = t[2];
        b.style.setProperty('--c', c.c);
        b.setAttribute('aria-label', c.label + ' 펜');
        $(t[0]).appendChild(b);
      });
    });
    PEN_SIZES.forEach(function (sz, i) {
      var b = el('button'), dot = el('i');
      b.type = 'button'; b.id = 'size-' + i; b.dataset.v = String(i);
      b.setAttribute('aria-label', ['가는 펜', '보통 펜', '굵은 펜'][i]);
      dot.style.width = dot.style.height = sz * 4 + 'px';
      b.appendChild(dot);
      $('penSizes').appendChild(b);
    });
  }
  function memberChips(box, prefix, value) {       // 친구 이름 고르기 (올리기 창과 설정 창에서 같이 쓴다)
    var list = sortedMembers(), sig = list.map(function (m) { return m.id + m.name; }).join(',');
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      box.textContent = '';
      list.forEach(function (m) {
        var b = el('button', '', m.name);
        b.type = 'button'; b.id = prefix + m.id; b.dataset.v = m.id;
        box.appendChild(b);
      });
    }
    pressGroup(box, value);
  }
  function syncChoices() {
    var own = ownOk(draft.member), who = members.get(draft.member);
    if (!own && draft.hand === 'own') draft.hand = who ? who.hand : 'pen';
    $('hand-own').hidden = !own;
    if (own) $('hand-own').textContent = who.name + ' 글씨';
    pressGroup($('handChips'), draft.hand);
    pressGroup($('inkDots'), draft.ink);
    pressGroup($('penDots'), prefs.penColor);
    pressGroup($('penSizes'), prefs.penSize);
    $('neat').value = String(draft.neat);
    memberChips($('whoChips'), 'who-', draft.member);
    Array.prototype.forEach.call($('whoChips').children, function (b) { b.disabled = !canWriteFor(b.dataset.v, draft.year); });
    $('whoBox').hidden = accounts() && !store.isOwner;          // 본인 글만 쓰는 사람에게는 고를 것이 없다
    if (pad) { pad.color = prefs.penColor; pad.base = PEN_SIZES[prefs.penSize]; }
    var m = members.get(draft.member);
    $('composeTitle').textContent = draft.year + '년 ' + (m ? m.name + '의 글' : '글 올리기');
    paintFriends();
  }
  function sheetHasInk() {
    if (pad && !pad.isEmpty()) return true;
    return compose.sheets.some(function (s, i) { return i !== compose.sheet && s.strokes.length; });
  }
  function hasContent() {
    if (draft.tab === 'photos') return compose.photos.length > 0;
    if (draft.tab === 'ink') return sheetHasInk();
    return !!$('text').value.trim();
  }
  // 2026년 글부터는 사진을 한 장 붙여야 올릴 수 있다 (해를 넘겨서 늦게 쓰더라도 마찬가지). 그 앞의 옛 글에는 붙여도 되고 안 붙여도 된다.
  // (이 기기에만 남는 미리보기에서는 사진을 올릴 곳이 없어서 따지지 않는다.)
  function picNeeded() { return draft.year >= PIC_SINCE && !!store && store.mode !== 'local'; }
  function canPost() {
    if (compose.busy || compose.reading || compose.picBusy || !draft.member || !hasContent()) return false;
    return !picNeeded() || !!compose.pic;
  }
  function syncPost() {
    $('btnPost').disabled = !canPost();
    // 글은 다 썼는데 사진만 없으면 사진 칸을 눈에 띄게 한다
    $('picPick').classList.toggle('need', picNeeded() && !compose.pic && !compose.picBusy && !compose.busy && !!draft.member && hasContent());
  }
  function dropPic() {
    var p = compose.pic;
    if (p && p.blob) URL.revokeObjectURL(p.url);
    compose.pic = null;
  }
  function syncPic() {                           // 붙일 사진 칸
    var p = compose.pic, can = !!(store && store.canUpload), need = picNeeded(), busy = compose.picBusy;
    $('picRow').hidden = !can && !need;
    $('picInput').disabled = !can || busy || compose.busy;
    $('picPick').classList.toggle('has', !!p);
    $('picPick').classList.toggle('off', !can);
    var th = $('picThumb');
    th.textContent = '';
    if (p) { var im = el('img'); im.alt = ''; im.src = p.url; th.appendChild(im); } else th.appendChild(el('i'));
    $('picTitle').textContent = busy ? '사진 읽는 중…' : p ? '사진을 붙였어요' : '붙일 사진 고르기';
    $('picBadge').textContent = need ? '필수' : '선택';
    $('picBadge').hidden = !!p || busy;
    $('picNote').textContent = !can ? '사진을 올릴 권한이 없어서 이 글을 올릴 수 없어요. 편집 권한이 있어야 해요.'
      : p ? '글 위에 붙어서 글을 조금 가려요. 누르면 바꿀 수 있어요.'
      : need ? '사진을 한 장 붙여야 올릴 수 있어요.' : '글 위에 테이프로 붙인 것처럼 올라가요.';
    $('picInput').setAttribute('aria-label', p ? '붙인 사진 바꾸기' : '글에 붙일 사진 고르기' + (need ? ' (필수)' : ' (선택)'));
    $('btnPicRemove').hidden = !p || need || busy;
    syncPost();
  }
  // 고른 사진을 올리기 좋은 크기의 JPEG 로 줄여 둔다 (사진 속 위치 정보 같은 부가 정보도 이때 떨어진다). 목록에 보일 작은 사진도 같이 만든다.
  async function addPic(file) {
    var job = ++compose.picJob, url = URL.createObjectURL(file);
    function gone() { return compose.picJob !== job || $('compose').hidden; }
    compose.picBusy = true;
    syncPic();
    try {
      var img = await loadImage(url);
      var cv = shrink(img, 0, img.naturalHeight, PIC_MAX, PIC_MAX), blob = await canvasBlob(cv, 0.88);
      var small = await canvasBlob(shrink(cv, 0, cv.height, PIC_SMALL, PIC_SMALL), 0.82);
      if (gone()) return;
      dropPic();
      compose.pic = { id: '', t: '', w: cv.width, h: cv.height, blob: blob, small: small, url: URL.createObjectURL(blob) };
    } catch (e) {
      if (!gone()) toast('사진을 읽지 못했어요. 다른 사진(JPG, PNG)으로 해 보세요.');
    } finally {
      URL.revokeObjectURL(url);
      if (compose.picJob === job) { compose.picBusy = false; if (!$('compose').hidden) syncPic(); }
    }
  }

  function updatePreview() {
    var text = $('text').value.trim(), box = $('previewInner');
    syncPost();
    $('previewHint').hidden = !!text;
    liveSoon();
    if (!text) { box.textContent = ''; box._want = null; box._flow = null; return; }
    box.dataset.flow = '1';
    flowWhenReady(box, { text: text, member: draft.member, hand: draft.hand, ink: draft.ink, neat: draft.neat / 100, seed: draft.seed }, { size: 19, maxLines: 6 });
  }
  function previewSoon() {
    syncPost();
    liveSoon();
    clearTimeout(timers.preview);
    timers.preview = setTimeout(updatePreview, 160);
    hotSave();
  }

  function syncPick() {                          // 고르는 칸: 읽는 동안에는 어디까지 읽었는지 보여 주고 잠근다
    var reading = compose.reading;
    $('photoPick').hidden = !store.canUpload || (!reading && compose.photos.length >= MAX_PHOTOS);
    $('photoPick').classList.toggle('busy', !!reading);
    $('photoInput').disabled = !!reading;
    $('photoPickText').textContent = reading || '사진이나 스캔본 고르기';
    syncPost();
  }
  function drawPhotos() {
    var list = $('photoList');
    list.textContent = '';
    compose.photos.forEach(function (p, i) {
      var li = el('li'), img = el('img'), b = el('button', '', '빼기');
      img.alt = (i + 1) + '번째 쪽';
      img.src = p.url;
      b.type = 'button';
      b.dataset.i = String(i);
      b.setAttribute('aria-label', (i + 1) + '번째 쪽 빼기');
      li.appendChild(img);
      li.appendChild(el('span', '', (i + 1) + '쪽'));
      li.appendChild(b);
      list.appendChild(li);
    });
    $('photoHelp').textContent = store.canUpload
      ? '종이에 직접 쓴 글을 사진으로 찍거나 스캔해서 올려요. 사진과 PDF 모두 되고, 패드 필기 앱에서 내보낸 것도 돼요. 옛 롤링페이퍼도 이렇게 올립니다. 여러 장이면 읽는 순서대로 골라 주세요.'
      : store.mode === 'local' ? '미리보기 화면에서는 사진이나 스캔본을 올릴 수 없어요.' : '사진과 스캔본은 편집 권한이 있는 사람만 올릴 수 있어요.';
    syncPick();
  }
  function canvasBlob(cv, quality) {
    return new Promise(function (res, rej) {
      cv.toBlob(function (b) { if (b) res(b); else rej({ code: 'image', message: 'could not encode' }); }, 'image/jpeg', quality);
    });
  }
  function loadImage(src) {
    return new Promise(function (res, rej) {
      var img = new Image();
      if (/^https?:/.test(src)) img.crossOrigin = 'anonymous';
      img.onload = function () { res(img); };
      img.onerror = function () { rej({ code: 'image', message: 'could not read image' }); };
      img.src = src;
    });
  }
  function shrink(img, sy, sh, maxW, maxH) {       // 그림(또는 캔버스)의 세로 일부(sy 부터 sh 만큼)를 줄여서 새 캔버스로
    var w = img.naturalWidth || img.width;
    var k = Math.min(1, maxW / w, maxH / sh), cv = el('canvas');
    cv.width = Math.max(1, Math.round(w * k));
    cv.height = Math.max(1, Math.round(sh * k));
    var ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, sy, w, sh, 0, 0, cv.width, cv.height);
    return cv;
  }
  function nextPaint() {                           // 화면이 한 번 그려질 틈을 준다
    return new Promise(function (res) { requestAnimationFrame(function () { setTimeout(res, 0); }); });
  }

  /* 스캔본이 PDF 일 때: 쪽마다 그림으로 바꿔서 사진과 똑같이 다룬다.
   * PDF 를 읽는 도구는 모질라의 pdf.js 다. 크기가 커서(1.5MB) 누가 PDF 를 처음 고를 때에만, 공개 저장소(jsDelivr)에서 정해 둔 판을 불러온다.
   * - 받은 파일이 정해 둔 판과 한 글자라도 다르면 브라우저가 실행하지 않는다 (integrity).
   * - 일꾼 스크립트도 이 화면에서 같은 확인을 거쳐 읽는다. 그러면 pdf.js 는 따로 일꾼(Worker)을 띄우지 않고 이 화면 안에서 PDF 를 읽는다.
   * - PDF 안의 글자꼴 정보를 코드로 바꿔 실행하는 기능은 끈다 (isEvalSupported:false). 남이 만든 파일이 이 화면에서 코드를 돌리지 못하게.
   */
  var PDF_LIB = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/';
  var PDF_FILES = [
    ['pdf.worker.min.js', 'sha384-sS8B4COeBqzQV9DaPpp5cbpF+xz2jPcFbN3L8FL3/dx0RMC6WLUwTUOFm0iFb1lw'],
    ['pdf.min.js', 'sha384-OemFRmhjDZwhIKuUld0HJozkF2YErsgDaCL41trxGQZt4/WgnopJQqQl2DvDZ07Z']
  ];
  var pdfReady = null;
  function isPdf(f) { return f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''); }
  function loadScript(src, integrity) {
    return new Promise(function (res, rej) {
      var sc = el('script');
      sc.crossOrigin = 'anonymous';
      sc.integrity = integrity;
      sc.onload = function () { res(); };
      sc.onerror = function () { sc.remove(); rej({ code: 'pdf_tool', message: 'could not load ' + src }); };
      sc.src = src;
      document.head.appendChild(sc);
    });
  }
  function pdfTool() {
    if (!pdfReady) {
      pdfReady = loadScript(PDF_LIB + PDF_FILES[0][0], PDF_FILES[0][1]).then(function () {
        return loadScript(PDF_LIB + PDF_FILES[1][0], PDF_FILES[1][1]);
      }).then(function () {
        var lib = window.pdfjsLib;
        if (!lib || !lib.getDocument || !window.pdfjsWorker) throw { code: 'pdf_tool', message: 'pdf.js did not start' };
        return lib;
      });
      pdfReady.catch(function () { pdfReady = null; });     // 못 불러왔으면 다음에 다시 해 본다
    }
    return pdfReady;
  }
  // PDF 를 앞에서부터 max 쪽까지 그림으로. 쪽을 읽기 전에 tick(몇 쪽째, 읽을 쪽수), 다 그리면 each(캔버스). 전체 쪽수를 돌려준다.
  async function pdfPages(file, max, tick, each) {
    var lib = await pdfTool();
    var task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, enableXfa: false, verbosity: 0 });
    try {
      var doc = await task.promise, total = doc.numPages, n = Math.min(total, max);
      for (var i = 1; i <= n; i++) {
        if (tick(i, n) === false) break;
        await nextPaint();
        var page = await doc.getPage(i), base = page.getViewport({ scale: 1 });
        // 긴 쪽이 2600 점이 되게. 아주 작은 쪽을 끝없이 키우지는 않는다.
        var vp = page.getViewport({ scale: Math.min(4, 2600 / Math.max(base.width, base.height, 1)) }), cv = el('canvas');
        cv.width = Math.max(1, Math.round(vp.width));
        cv.height = Math.max(1, Math.round(vp.height));
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cv.width, cv.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup();
        var more = await each(cv);
        cv.width = cv.height = 0;                      // 큰 캔버스는 바로 비운다
        if (more === false) break;
      }
      return total;
    } catch (e) {
      if (e && typeof e.code === 'string') throw e;    // 위에서 이미 이름 붙인 까닭 (pdf.js 의 오류에도 code 가 있지만 숫자다)
      var msg = String((e && e.message) || e);
      throw { code: e && e.name === 'PasswordException' ? 'pdf_locked' : /fake worker/i.test(msg) ? 'pdf_tool' : 'pdf', message: msg };
    } finally {
      try { await task.destroy(); } catch (e2) {}
    }
  }
  // 고른 사진과 스캔본을 올리기 좋은 크기의 JPEG 로 바꿔 쪽 목록에 넣는다 (위치 정보 같은 사진 속 부가 정보도 이때 떨어진다).
  async function addPhotos(files) {
    files = Array.prototype.slice.call(files);        // 고르는 칸을 비워도 남아 있게 먼저 옮겨 둔다
    var list = compose.photos, job = ++compose.job, over = false, note = '';
    function gone() { return compose.photos !== list || compose.job !== job || $('compose').hidden; }   // 창을 닫았거나 다른 글로 바뀌었다
    async function keep(cv) {
      var blob = await canvasBlob(cv, 0.9);
      if (gone()) return false;
      list.push({ id: '', w: cv.width, h: cv.height, blob: blob, url: URL.createObjectURL(blob) });
      drawPhotos();
      return true;
    }
    compose.reading = '읽는 중…';
    syncPick();
    try {
      for (var i = 0; i < files.length && !gone(); i++) {
        var f = files[i], room = MAX_PHOTOS - list.length;
        if (room <= 0) { over = true; break; }
        try {
          if (isPdf(f)) {
            if (f.size > PDF_MAX) throw { code: 'pdf_big' };
            var total = await pdfPages(f, room, function (n, upto) {
              if (gone()) return false;
              compose.reading = 'PDF ' + n + '/' + upto + '쪽 읽는 중…';
              syncPick();
            }, keep);
            if (total > room) over = true;
          } else {
            var url = URL.createObjectURL(f);
            try {
              var img = await loadImage(url);
              await keep(shrink(img, 0, img.naturalHeight, 2600, 2600));
            } finally { URL.revokeObjectURL(url); }
          }
        } catch (e) {
          var code = e && e.code;
          note = code === 'pdf_locked' ? '암호가 걸린 PDF는 열 수 없어요. 암호를 풀고 올려 주세요.'
            : code === 'pdf_big' ? 'PDF가 너무 커요. 쪽을 나누거나 사진으로 올려 주세요.'
            : code === 'pdf_tool' ? 'PDF를 읽는 도구를 불러오지 못했어요. 잠시 뒤에 다시 하거나 사진으로 올려 주세요.'
            : code === 'pdf' ? '읽을 수 없는 PDF가 있어 건너뛰었어요.'
            : '읽을 수 없는 파일이 있어 건너뛰었어요. 사진(JPG, PNG)이나 PDF로 올려 주세요.';
        }
      }
    } finally {
      if (compose.job === job) { compose.reading = ''; if (!$('compose').hidden) drawPhotos(); }
    }
    if (gone()) return;
    if (note) toast(note);
    else if (over) toast('한 편에 ' + MAX_PHOTOS + '장까지 올릴 수 있어요. 앞에서부터 담았어요.');
  }
  async function makeThumb(src) {                   // 목록에 보일, 첫 장의 윗부분
    var img = await loadImage(src);
    return canvasBlob(shrink(img, 0, Math.max(1, Math.round(img.naturalHeight * 0.36)), 720, 2000), 0.8);
  }

  function showSheet() {
    var s = compose.sheets[compose.sheet];
    pad.setSheet(s);
    $('sheetNo').textContent = compose.sheet + 1 + ' / ' + compose.sheets.length + '장';
    $('btnSheetPrev').disabled = compose.sheet === 0;
    $('btnSheetNext').textContent = compose.sheet === compose.sheets.length - 1 ? '새 장 ›' : '다음 장 ›';
    $('padHint').hidden = !pad.isEmpty();
  }
  function keepSheet() {                            // 지금 쓰는 장을 묶음에 넣어 둔다
    if (!pad) return;
    var s = pad.getSheet();
    compose.sheets[compose.sheet] = { w: s.w, h: s.h, strokes: s.strokes.slice() };
  }
  function setTab(tab) {
    if (draft.tab === 'ink' && tab !== 'ink') keepSheet();
    if (tab !== 'typed') voiceStop();
    draft.tab = tab === 'photos' || tab === 'ink' ? tab : 'typed';
    [['typed', 'tabTyped', 'paneTyped'], ['photos', 'tabPhotos', 'panePhotos'], ['ink', 'tabInk', 'paneInk']].forEach(function (t) {
      $(t[1]).setAttribute('aria-selected', String(draft.tab === t[0]));
      $(t[2]).hidden = draft.tab !== t[0];
    });
    $('compose').firstElementChild.classList.toggle('inking', draft.tab === 'ink');
    $('summary').setAttribute('aria-label', '한 줄 요약 (선택)');
    $('summary').placeholder = draft.tab === 'typed' ? '비워 두면 목록에 글 첫머리가 보여요' : '한 줄 요약 (선택). 비워 두면 글씨 윗부분이 보여요';
    if (draft.tab === 'ink') requestAnimationFrame(function () { pad.resize(); showSheet(); syncPost(); });
    else if (draft.tab === 'photos') drawPhotos();
    else updatePreview();
    syncPost();
    liveSoon();
  }
  function defaultMember() {
    if (myMember()) return myMember();
    var list = sortedMembers(), free = list.filter(function (m) { return !entries.has(eid(route.year, m.id)); });
    return free.length ? free[0].id : list.length ? list[0].id : '';
  }
  // 고른 친구의 그 해 글이 이미 있으면 불러와서 고치게 하고, 없으면 새 글로 시작한다.
  function loadMember(keepTyped) {
    var m = members.get(draft.member), e = entries.get(eid(draft.year, draft.member));
    compose.editing = e || null;
    compose.photos = [];
    compose.sheets = [{ w: 0, h: 0, strokes: [] }];
    compose.sheet = 0;
    compose.pic = e && e.pic ? { id: e.pic.id, t: e.pic.t, w: e.pic.w, h: e.pic.h, url: assetUrl(e.pic.t || e.pic.id) } : null;
    if (!e) {
      if (!keepTyped) { draft.text = ''; draft.summary = ''; draft.tab = draft.year === THIS_YEAR ? 'typed' : 'photos'; }
      draft.hand = ownOk(draft.member) ? 'own' : m ? m.hand : 'pen';
      draft.ink = prefs.ink;
      draft.neat = prefs.neat;
      draft.seed = RP.newSeed();
      return;
    }
    draft.tab = e.kind;
    draft.summary = e.summary;
    draft.text = '';
    if (e.kind === 'typed') { draft.text = e.text; draft.hand = e.hand; draft.ink = e.ink; draft.neat = Math.round(e.neat * 100); draft.seed = e.seed; }
    else if (e.kind === 'photos') compose.photos = e.images.map(function (im) { return { id: im.id, w: im.w, h: im.h, url: assetUrl(im.id) }; });
    else {
      var jobs = [], member = draft.member;
      for (var i = 0; i < e.sheets; i++) jobs.push(getSheet(e, i));
      Promise.all(jobs).then(function (sheets) {
        if ($('compose').hidden || draft.member !== member || compose.editing !== e) return;
        sheets = sheets.filter(Boolean);
        if (!sheets.length) return;
        compose.sheets = sheets.map(function (s) { return { w: s.w, h: s.h, strokes: s.strokes.slice() }; });
        compose.sheet = 0;
        if (draft.tab === 'ink') { pad.resize(); showSheet(); }
        syncPost();
      });
    }
  }
  function fillFields() {
    $('text').value = draft.text;
    $('summary').value = draft.summary;
    syncChoices();
    setTab(draft.tab);
    syncPic();
  }
  function openCompose(year, mid, restored) {
    if (noWrite()) return;
    if (!confirmed()) { toast('아직 불러오는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
    if (!members.size) { toast('친구 명단부터 만들어 주세요.'); openSettings(); return; }
    if (!yearOpen(year)) { toast('지난 해 글은 볼 수만 있어요.'); return; }
    if (needClaim()) { openSettings(); toast('먼저 이 롤링페이퍼에서 나는 누구인지 골라 주세요.'); return; }
    draft.year = year;
    draft.member = members.has(mid) && canWriteFor(mid, year) ? mid : defaultMember();
    if (!canWriteFor(draft.member, year)) return;
    loadMember(false);
    if (restored) {                                  // 화면이 다시 열리기 전에 쓰던 글
      ['tab', 'text', 'summary', 'hand', 'ink'].forEach(function (k) { if (typeof restored[k] === 'string') draft[k] = restored[k]; });
      ['neat', 'seed'].forEach(function (k) { if (typeof restored[k] === 'number') draft[k] = restored[k]; });
    }
    $('compose').hidden = false;
    fillFields();
    if (draft.tab === 'typed') $('text').focus();
    hotSave();
  }
  function closeCompose() {
    if (compose.busy) return;
    voiceStop();
    voice.key = '';                                  // 닫은 뒤에 늦게 온 말은 받지 않는다
    $('compose').hidden = true;
    liveSoon();
    paintTogether();
    compose.photos.forEach(function (p) { if (p.blob) URL.revokeObjectURL(p.url); });
    compose.photos = [];
    compose.job++;                                   // 읽고 있던 사진·스캔본도 그만둔다
    compose.reading = '';
    compose.picJob++;
    compose.picBusy = false;
    dropPic();
    hotSave();
    $('btnWrite').focus();
  }

  // 바뀌거나 지워진 글에 딸려 있던 사진과 손글씨 장을 치운다.
  async function cleanup(old, now) {
    if (!old) return;
    var id = eid(old.year, old.member);
    if (old.pic) {                                   // 붙였던 사진: 그대로 쓰는 것이 아니면 치운다
      var kp = now && now.pic ? now.pic : null;
      if (!kp || kp.id !== old.pic.id) await store.removeAsset(old.pic.id);
      if (old.pic.t && (!kp || kp.t !== old.pic.t)) await store.removeAsset(old.pic.t);
    }
    if (old.kind === 'ink') {
      for (var i = now && now.kind === 'ink' ? now.sheets : 0; i < old.sheets; i++) await store.removeInk(id + '_' + i, old.src || null).catch(function () {});
    }
    if (old.kind === 'photos') {
      var keep = {};
      if (now && now.kind === 'photos') { now.images.forEach(function (im) { keep[im.id] = 1; }); if (now.thumb) keep[now.thumb] = 1; }
      var olds = old.images.map(function (im) { return im.id; }).concat(old.thumb ? [old.thumb] : []);
      for (var j = 0; j < olds.length; j++) if (!keep[olds[j]]) await store.removeAsset(olds[j]);
    }
  }
  async function post() {
    if (!canPost() || noWrite()) return;
    if (!canWriteFor(draft.member, draft.year)) { toast('지난 해 글은 볼 수만 있어요.'); return; }
    var src = srcFor(draft.member);
    if (src === null) { toast('다른 친구의 글은 쓸 수 없어요.'); return; }
    var id = eid(draft.year, draft.member), shown = entries.get(id) || null, now = Date.now(), btn = $('btnPost'), tab = draft.tab;
    if (shown && shown.src && src !== shown.src && accounts() && store.isOwner) src = shown.src;   // 주인이 친구 계정의 글을 고치면 그 글 자리에서 고친다
    var old = shown && (shown.src || '') === src ? shown : null;     // 같은 자리에 있던 글만 고친다 (다른 자리의 글은 그대로 둔다)
    var where = { year: draft.year, member: draft.member };
    var data = {
      v: 1, year: draft.year, member: draft.member, by: store.me || null, at: old ? old.at || now : now, updated: now,
      summary: $('summary').value.trim().slice(0, 120), transcript: ''
    };
    compose.busy = true;
    syncPic();
    try {
      await voiceStop();                               // 말로 쓰는 중이었으면 마지막 말까지 받아 적은 뒤에 올린다
      if (tab === 'photos') {
        var first = compose.photos[0], sameFirst = old && old.kind === 'photos' && old.images[0].id === first.id;
        for (var i = 0; i < compose.photos.length; i++) {
          var p = compose.photos[i];
          if (p.id) continue;
          btn.textContent = (i + 1) + '/' + compose.photos.length + '쪽';
          p.id = (await store.upload(p.blob, where)).id;
        }
        data.kind = 'photos';
        data.images = compose.photos.map(function (q) { return { id: q.id, w: q.w, h: q.h }; });
        data.thumb = sameFirst && old.thumb ? old.thumb : (await store.upload(await makeThumb(first.url), where)).id;
        var sameAll = old && old.kind === 'photos' && old.images.map(function (im) { return im.id; }).join() === data.images.map(function (im) { return im.id; }).join();
        if (sameAll) data.transcript = old.transcript;      // 사진이 그대로면 옮겨 적은 글도 그대로
      } else if (tab === 'ink') {
        keepSheet();
        var sheets = compose.sheets.filter(function (s) { return s.strokes.length; });
        for (var k = 0; k < sheets.length; k++) {
          var doc = { w: sheets[k].w, h: sheets[k].h, strokes: RP.packStrokes(sheets[k].strokes) };
          if (JSON.stringify(doc).length > 235000) throw { code: 'sheet_full', sheet: k + 1 };
          btn.textContent = k + 1 + '/' + sheets.length + '장';
          await store.setInk(id + '_' + k, doc, src || null);
        }
        data.kind = 'ink';
        data.sheets = sheets.length;
      } else {
        data.kind = 'typed';
        data.text = $('text').value.replace(/\s+$/, '').slice(0, MAX_TEXT);
        data.hand = draft.hand === 'own' && !ownOk(draft.member) ? fallbackHand(draft.member) : draft.hand;
        data.ink = draft.ink;
        data.neat = draft.neat / 100;
        data.seed = draft.seed;
      }
      var pc = compose.pic;
      if (pc) {                                        // 붙인 사진 (새로 고른 것만 올린다)
        if (!pc.id) {
          btn.textContent = '사진';
          pc.id = (await store.upload(pc.blob, where)).id;
          if (pc.small) pc.t = (await store.upload(pc.small, where)).id;
        }
        data.pic = { id: pc.id, t: pc.t || '', w: pc.w, h: pc.h };
      }
      await store.setEntry(id, data, src || null);
      await cleanup(old, data);
      prefs.ink = draft.ink;
      prefs.neat = draft.neat;
      savePrefs();
      opened.delete(id);                              // 새로 올린 글은 열 때 다시 써지는 모습을 보여 준다
      compose.busy = false;
      if (pad) pad.clear();
      closeCompose();
      go(draft.year, draft.member);
    } catch (e) {
      compose.busy = false;
      if (e && e.code === 'sheet_full') toast(e.sheet + '번째 장에 글씨가 너무 많아요. 뒷부분을 지우고 다음 장에 이어 써 주세요.');
      else if (e && e.code === 'image') toast('사진을 읽지 못했어요. 다른 사진으로 해 보세요.');
      else failed(e);
    }
    btn.textContent = '올리기';
    syncPic();
  }

  $('btnWrite').addEventListener('click', function () {
    if (!yearOpen(route.year)) { go(THIS_YEAR, null); return; }       // 지난 해에서는 올해로 데려다 준다
    if (needClaim()) { openSettings(); toast('먼저 이 롤링페이퍼에서 나는 누구인지 골라 주세요.'); return; }
    openCompose(route.year, writeTarget());
  });
  $('btnCancel').addEventListener('click', closeCompose);
  $('btnPost').addEventListener('click', post);
  $('tabTyped').addEventListener('click', function () { setTab('typed'); hotSave(); });
  $('tabPhotos').addEventListener('click', function () { setTab('photos'); hotSave(); });
  $('tabInk').addEventListener('click', function () { setTab('ink'); hotSave(); });
  $('text').addEventListener('input', previewSoon);
  $('summary').addEventListener('input', hotSave);
  $('neat').addEventListener('input', function () { draft.neat = Number($('neat').value) || 0; previewSoon(); });
  $('btnReroll').addEventListener('click', function () { draft.seed = RP.newSeed(); updatePreview(); hotSave(); });
  $('handChips').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    draft.hand = b.dataset.v; syncChoices(); updatePreview(); hotSave();
  });
  $('inkDots').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    draft.ink = b.dataset.v; syncChoices(); updatePreview(); hotSave();
  });
  $('whoChips').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || b.dataset.v === draft.member || compose.busy || !canWriteFor(b.dataset.v, draft.year)) return;
    if (draft.tab === 'ink') keepSheet();
    var hadInk = compose.sheets.some(function (s) { return s.strokes.length; }), sheets = compose.sheets, photos = compose.photos, tab = draft.tab, pic = compose.pic;
    draft.text = $('text').value;
    draft.summary = $('summary').value;
    draft.member = b.dataset.v;
    var existing = entries.has(eid(draft.year, draft.member));
    loadMember(true);
    if (existing) {
      voiceStop(); voice.key = '';
      if (pic && pic.blob) URL.revokeObjectURL(pic.url);   // 골라 둔 사진은 버리고 그 글에 붙어 있던 사진을 쓴다
      toast('이미 올린 글이 있어 불러왔어요. 올리면 이 글로 바뀝니다.');
    }
    else {                                           // 쓰던 내용은 그대로 두고 주인만 바꾼다
      draft.tab = tab; compose.photos = photos; if (hadInk) compose.sheets = sheets;
      compose.pic = pic && pic.blob ? pic : null;    // 새로 고른 사진만 따라간다 (다른 글에 붙어 있던 사진은 그 글의 것)
      if (voice.key) voice.key = eid(draft.year, draft.member);
    }
    fillFields();
    hotSave();
  });
  $('penDots').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    prefs.penColor = b.dataset.v; syncChoices(); savePrefs();
  });
  $('penSizes').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    prefs.penSize = Number(b.dataset.v) || 0; syncChoices(); savePrefs();
  });
  $('btnUndo').addEventListener('click', function () { pad.undo(); });
  $('btnSheetPrev').addEventListener('click', function () {
    if (compose.sheet === 0) return;
    keepSheet();
    compose.sheet--;
    showSheet();
  });
  $('btnSheetNext').addEventListener('click', function () {
    keepSheet();
    if (compose.sheet === compose.sheets.length - 1) {
      if (pad.isEmpty()) { toast('이 장에 먼저 써 주세요.'); return; }
      if (compose.sheets.length >= MAX_SHEETS) { toast('한 편에 ' + MAX_SHEETS + '장까지 쓸 수 있어요.'); return; }
      compose.sheets.push({ w: 0, h: 0, strokes: [] });
    }
    compose.sheet++;
    showSheet();
  });
  $('photoInput').addEventListener('change', function () {
    var files = $('photoInput').files;
    if (files && files.length) addPhotos(files);
    $('photoInput').value = '';
  });
  $('photoList').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var p = compose.photos.splice(Number(b.dataset.i), 1)[0];
    if (p && p.blob) URL.revokeObjectURL(p.url);
    drawPhotos();
  });
  $('picInput').addEventListener('change', function () {
    var files = $('picInput').files;
    if (files && files.length && !compose.busy) addPic(files[0]);
    $('picInput').value = '';
  });
  $('btnPicRemove').addEventListener('click', function () {
    if (compose.busy) return;
    dropPic();
    syncPic();
  });

  /* ---------- 말로 쓰기 ----------
   * 받아쓰기(claude 의 dictation)는 쓸 수 있는 곳이 정해져 있다: 크롬 계열 브라우저와 컴퓨터 앱. 거기서는 마이크 단추를 보여 준다.
   * 그 밖의 전화기·패드에서는 키보드에 달린 마이크를 쓰라는 안내만 보여 준다. 어느 쪽이든 받아 적힌 글은 키보드로 친 글과 똑같이 다룬다
   * (손글씨로 써지고, 고칠 수 있고, 롤링페이퍼에는 글자만 남는다).
   */
  function voiceNote() {
    var st = voice.state, p = st === 'idle' ? '' : voice.partial, box = $('voiceLive');
    if (p.length > 64) p = '…' + p.slice(-62);       // 길게 이어 말할 때는 방금 한 말 쪽만 보여 준다
    box.classList.toggle('heard', !!p);
    box.textContent = p ? p
      : st === 'starting' ? '마이크를 준비하고 있어요…'
      : st === 'listening' ? '듣고 있어요. 편하게 말해 보세요.'
      : st === 'finishing' ? '마지막 말을 받아 적고 있어요…'
      : '누르고 말하면 글 끝에 이어서 받아 적어요.';
  }
  function syncVoice() {
    var on = !!voice.d && !voice.off, st = voice.state;
    $('voiceRow').hidden = !on;
    $('voiceHint').hidden = on;
    $('tabTyped').textContent = on || COARSE ? '키보드·말로' : '키보드로';
    if (!on) return;
    $('btnMic').setAttribute('aria-pressed', String(st !== 'idle'));
    $('btnMic').disabled = st === 'finishing';
    $('micText').textContent = st === 'starting' ? '준비 중…' : st === 'listening' ? '그만 듣기' : st === 'finishing' ? '받아 적는 중…' : '말로 쓰기';
    voiceNote();
  }
  function voiceSay(code) {                        // 듣기가 왜 안 되거나 멈췄는지. 스스로 멈춘 것은 말하지 않는다.
    if (code === 'stopped' || code === 'viewer_stopped' || code === 'dismissed') return;
    if (code === 'not_granted') toast('마이크를 쓸 수 없게 되어 있어요. 키보드로 써 주세요.');
    else if (code === 'unavailable') {
      if (voice.lang) { voice.lang = ''; toast('받아쓰기를 시작하지 못했어요. 한 번 더 눌러 주세요.'); }   // 한국어를 콕 집은 탓일 수 있다. 다음에는 보는 사람의 말로
      else { voice.off = true; syncVoice(); toast('여기서는 받아쓰기를 쓸 수 없어요. 키보드로 써 주세요.'); }
    }
    else if (code === 'rate_limited') toast('지금은 받아쓰기를 쓸 수 없어요. 잠시 뒤에 다시 눌러 주세요.');
    else if (code === 'hidden') toast('화면이 가려져서 듣기를 멈췄어요.');
    else if (code === 'time_limit') toast('오래 들어서 듣기를 멈췄어요. 다시 누르면 이어서 들어요.');
    else toast('받아쓰기가 끊겼어요. 다시 눌러 주세요.');
  }
  function voiceStop() {                           // 듣고 있었다면 멈춘다. 마지막 말이 다 올 때까지 기다릴 수 있다.
    if (!voice.d || voice.state === 'idle') return Promise.resolve();
    try { return Promise.resolve(voice.d.stop()).catch(function () {}); } catch (e) { return Promise.resolve(); }
  }
  function voiceAppend(piece) {                    // 받아 적힌 한 토막을 글 끝에 붙인다
    if ($('compose').hidden || voice.key !== eid(draft.year, draft.member)) return;
    var t = $('text'), cur = t.value, room = MAX_TEXT - cur.length;
    piece = str(piece, MAX_TEXT);
    if (!cur || /\s$/.test(cur)) piece = piece.replace(/^\s+/, '');   // 토막은 앞 토막에 이어 붙도록 빈칸으로 시작한다
    if (!piece) return;
    t.value = cur + piece.slice(0, Math.max(0, room));
    t.scrollTop = t.scrollHeight;
    previewSoon();
    if (piece.length >= room) { toast('글이 가득 찼어요. 여기까지만 받아 적었어요.'); voiceStop(); }
  }
  function initVoice(d) {
    if (!d || typeof d.start !== 'function' || typeof d.stop !== 'function') return;
    try {
      d.onState(function (e) {
        var was = voice.state;
        voice.state = e && typeof e.state === 'string' ? e.state : 'idle';
        if (voice.state === 'listening') voice.heard = true;
        if (voice.state === 'idle') {
          voice.partial = '';
          if (voice.heard && was !== 'idle') voiceSay(e && e.reason);   // 시작도 못 한 경우는 start() 가 알려 준다
          voice.heard = false;
        }
        syncVoice();
      });
      d.onPartial(function (e) { voice.partial = str(e && e.text, 300); voiceNote(); });
      d.onFinal(function (e) { voice.partial = ''; voiceAppend(e && e.text); voiceNote(); });
      voice.d = d;                                   // 여기까지 문제없이 왔을 때에만 마이크 단추를 보여 준다
    } catch (err) { voice.d = null; }
    syncVoice();
  }
  $('btnMic').addEventListener('click', function () {
    var d = voice.d, p;
    if (!d || voice.off) return;
    if (voice.state !== 'idle') { voiceStop(); return; }
    voice.heard = false;
    voice.key = eid(draft.year, draft.member);
    try { p = d.start(voice.lang ? { language: voice.lang } : undefined); }   // 누른 바로 그 자리에서 불러야 마이크를 열 수 있다
    catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).catch(function (e) { if (!voice.heard) voiceSay(e && e.code); });
  });

  /* ---------- 글 지우기, 요약 맡기기 ---------- */

  function disarm() {
    clearTimeout(timers.remove);
    $('btnRemove').classList.remove('armed');
    $('btnRemove').textContent = '이 글 지우기';
  }
  $('btnRemove').addEventListener('click', async function () {
    var b = $('btnRemove'), y = route.year, id = eid(y, route.member), old = entries.get(id);
    if (!old || !canWriteFor(route.member, y)) return;
    if (!b.classList.contains('armed')) {            // 한 번 더 눌러야 지워진다
      b.classList.add('armed');
      b.textContent = '한 번 더 누르면 지워요';
      clearTimeout(timers.remove);
      timers.remove = setTimeout(disarm, 3500);
      return;
    }
    disarm();
    try {
      await store.removeEntry(id, old.src || null);
      await cleanup(old, null);
      go(y, null);
    } catch (e) { failed(e); }
  });

  function tidy(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, '').slice(0, 120);
  }
  function aiSay(msg) {
    $('aiNote').textContent = msg;
    $('aiNote').hidden = !msg;
  }
  function aiError(e) {
    var code = e && e.code;
    if (code === 'cancelled') return '그만뒀어요.';
    if (code === 'not_granted' || code === 'sampling_disabled' || code === 'not_declared' || code === 'capability_disabled' || code === 'capability_removed')
      return '여기서는 Claude에게 맡길 수 없어요. 요약은 고치기에서 직접 적을 수 있어요.';
    if (code === 'rate_limited') return '지금은 요청이 많아요. 잠시 뒤에 다시 눌러 주세요.';
    if (code === 'session_expired') return '로그인이 끊겼어요. 다시 로그인한 뒤 눌러 주세요.';
    if (code === 'image') return '글씨 그림을 불러오지 못했어요. 잠시 뒤에 다시 눌러 주세요.';
    if (code === 'images_unavailable' || code === 'image_rejected') return '이 손글씨는 읽어 줄 수 없었어요. 요약은 고치기에서 직접 적을 수 있어요.';
    if (code === 'refused' || code === 'empty_completion' || code === 'invalid_json') return '이번에는 요약을 만들지 못했어요. 다시 눌러 보거나 고치기에서 직접 적어 주세요.';
    return '요약을 만들다가 끊겼어요. 다시 눌러 주세요.';
  }
  // 손글씨 쪽들을 Claude 가 읽을 그림으로 만든다. 한 쪽을 위아래 둘로 나눠 글씨가 더 크게 보이게 한다.
  async function pagesAsImages(e, maxCount) {
    var sources = [], out = [];
    if (e.kind === 'photos') {
      for (var i = 0; i < Math.min(e.images.length, 4); i++) sources.push(await loadImage(assetUrl(e.images[i].id)));
    } else {
      for (var j = 0; j < Math.min(e.sheets, 4); j++) {
        var sheet = await getSheet(e, j);
        if (!sheet) continue;
        var cv = el('canvas');
        RP.paintSheet(cv, sheet, 1300 / Math.min(3, window.devicePixelRatio || 1), 1, '#ffffff');
        sources.push(cv);
      }
    }
    if (!sources.length) throw { code: 'image_rejected' };
    sources = sources.slice(0, Math.max(1, maxCount));
    var halves = sources.length * 2 <= maxCount;
    for (var k = 0; k < sources.length; k++) {
      var src = sources[k], w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
      var parts = halves && h > w * 0.9 ? [[0, 0.54], [0.46, 0.54]] : [[0, 1]];
      for (var n = 0; n < parts.length; n++) {
        out.push(await canvasBlob(shrink(src, Math.round(h * parts[n][0]), Math.round(h * parts[n][1]), 1500, 4000), 0.9));
      }
    }
    return out;
  }
  $('btnAi').addEventListener('click', async function () {
    if (aiCtl) { aiCtl.abort(); return; }            // 읽는 중에 다시 누르면 그만둔다
    var id = eid(route.year, route.member), e = entries.get(id), btn = $('btnAi');
    if (!e || !canWriteFor(route.member, route.year)) return;
    var ctl = (aiCtl = new AbortController());
    btn.textContent = '그만두기';
    aiSay('Claude가 읽는 중이에요. 처음에는 허용할지 물어볼 수 있어요.');
    try {
      var sample = window.claude && typeof window.claude.use === 'function' ? await window.claude.use('sample') : null;
      if (!sample) throw { code: 'not_granted' };
      var patch = { updated: Date.now() };
      if (e.kind === 'typed') {
        patch.summary = tidy((await sample(ASK_TEXT + e.text.slice(0, 6000), { signal: ctl.signal })).text);
      } else {
        var lim = await sample.limits().catch(function () { return null; });
        if (!lim || !lim.images) throw { code: 'images_unavailable' };
        var blobs = await pagesAsImages(e, lim.images.maxCount || 1);
        var out = await sample.json(ASK_PAGES, { images: blobs, signal: ctl.signal });
        patch.summary = tidy(out && out.summary);
        patch.transcript = str(out && typeof out.transcript === 'string' ? out.transcript : '', 8000);
      }
      if (!patch.summary) throw { code: 'empty_completion' };
      await store.patchEntry(id, patch, e.src || null);
      aiSay('요약을 넣었어요. 마음에 안 들면 고치기에서 손볼 수 있어요.');
    } catch (err) {
      if (err && (err.code === 'invalid_argument' || err.code === 'revoked')) failed(err);
      aiSay(aiError(err));
    }
    aiCtl = null;
    renderSoon();
  });

  /* ---------- 친구와 설정 ---------- */

  function renderMe() {
    var mine = myMember();
    $('meField').hidden = !!(store && store.single);          // 웹앱에서는 받은 링크가 나를 정한다 (아래 웹앱 칸에 적힌다)
    if (store && store.single) return;
    memberChips($('meChips'), 'me-', mine);
    Array.prototype.forEach.call($('meChips').children, function (b) {
      var who = accounts() ? claimantOf(b.dataset.v) : '';
      var taken = !!who && who !== store.me;
      b.classList.toggle('taken', taken);
      b.disabled = taken || accounts() && !store.isOwner && !!mine && b.dataset.v !== mine;   // 남이 고른 이름은 주인도 먼저 풀어야 고를 수 있다
      b.title = taken ? (store.isOwner ? '이미 다른 계정이 골랐어요. 아래 명단에서 풀 수 있어요' : '이미 다른 계정이 골랐어요') : '';
    });
    var note = $('meNote');
    if (!accounts()) note.textContent = '이 기기에서 내가 누구인지 골라 두면 글 올리기에서 먼저 골라져 있어요.';
    else if (mine) note.textContent = store.isOwner ? '이 계정은 ' + members.get(mine).name + ' 님이에요. 다시 누르면 풀려요.'
      : '이 계정은 ' + members.get(mine).name + ' 님이에요. ' + members.get(mine).name + ' 님 글만 쓸 수 있어요. 잘못 골랐으면 롤링페이퍼 주인에게 풀어 달라고 하세요.';
    else if (store.isOwner) note.textContent = '주인도 친구 중 한 명이면 골라 두세요. 주인은 고른 뒤에도 누구 글이든 올리고 고칠 수 있어요.';
    else note.textContent = '한 번 고르면 이 Claude 계정으로는 그 친구의 글만 쓸 수 있어요. 다른 사람이 이미 고른 이름은 고를 수 없어요.';
  }
  function renderRoster() {
    var locked = noWrite() || accounts() && !store.isOwner, list = sortedMembers(), box = $('roster'), keep = {};
    $('rosterField').hidden = $('firstYearField').hidden = locked;
    $('rosterNote').hidden = !(accounts() && !store.isOwner);
    renderMe();
    var samples = 0;
    entries.forEach(function (e) { if (e.sample) samples++; });
    $('sampleRow').hidden = locked || !samples;
    $('sampleCount').textContent = String(samples);
    if (locked) return;
    if (document.activeElement !== $('firstYear')) $('firstYear').value = String(book.firstYear);
    $('firstYear').max = String(THIS_YEAR);
    list.forEach(function (m, i) {
      var li = null;
      Array.prototype.some.call(box.children, function (n) { if (n.dataset.id === m.id) { li = n; return true; } return false; });
      if (!li) {
        li = el('li');
        li.dataset.id = m.id;
        var name = el('input'), hand = el('select'), del = el('button', 'outline', '빼기'), tie = el('span', 'tie');
        name.type = 'text'; name.id = 'mname-' + m.id; name.maxLength = 8; name.autocomplete = 'off';
        name.setAttribute('aria-label', '친구 이름');
        hand.id = 'mhand-' + m.id;
        hand.setAttribute('aria-label', '필체');
        RP.HANDS.forEach(function (h) { var o = el('option', '', h.label); o.value = h.id; hand.appendChild(o); });
        del.type = 'button';
        del.dataset.del = m.id;
        li.appendChild(name); li.appendChild(hand); li.appendChild(del); li.appendChild(tie);
        box.appendChild(li);
      }
      var inputs = li.children;                       // 글자를 넣고 있는 칸은 건드리지 않는다
      if (document.activeElement !== inputs[0]) inputs[0].value = m.name;
      if (document.activeElement !== inputs[1]) inputs[1].value = m.hand;
      inputs[2].setAttribute('aria-label', m.name + ' 빼기');
      var tie = inputs[3], who = accounts() ? claimantOf(m.id) : '';
      tie.textContent = '';
      if (accounts() && !store.single) {                              // 주인에게: 어느 친구가 계정에 묶였는지, 풀기
        tie.appendChild(el('span', 'fine', who ? (who === store.me ? '내 계정에 연결됨' : '계정 연결됨') : '아직 계정 연결 전'));
        if (who) { var un = el('button', 'text-btn', '풀기'); un.type = 'button'; un.dataset.unclaim = who; un.setAttribute('aria-label', m.name + ' 계정 연결 풀기'); tie.appendChild(un); }
      }
      keep[m.id] = 1;
      if (box.children[i] !== li) box.insertBefore(li, box.children[i] || null);
    });
    Array.prototype.slice.call(box.children).forEach(function (n) { if (!keep[n.dataset.id]) n.remove(); });
  }
  function openSettings() {
    $('settings').hidden = false;
    renderRoster();
  }
  function closeSettings() {
    $('settings').hidden = true;
    $('btnSettings').focus();
    renderSoon();
  }
  function saveMember(id) {
    var m = members.get(id), li = $('mname-' + id);
    if (!m || !li || noWrite()) return;
    var name = li.value.trim().slice(0, 8), hand = $('mhand-' + id).value;
    if (!name) { li.value = m.name; return; }
    if (name === m.name && hand === m.hand) return;
    save(store.setMember(id, { name: name, hand: hand, order: m.order }));   // 이름을 바꾸면 예시 표시는 떨어진다
  }
  $('btnSettings').addEventListener('click', openSettings);
  $('btnSettingsClose').addEventListener('click', closeSettings);
  $('meChips').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b || b.disabled) return;
    var v = b.dataset.v, m = members.get(v);
    if (!accounts()) {
      prefs.me = prefs.me === v ? '' : v;
      savePrefs();
      liveSoon();
      renderMe();
      return;
    }
    if (noWrite()) { toast('편집자로 초대받은 계정만 고를 수 있어요.'); return; }
    var mine = myMember();
    if (mine === v) { if (store.isOwner) save(store.unclaim(store.me)); return; }
    if (mine && !store.isOwner) { toast('바꾸려면 롤링페이퍼 주인에게 풀어 달라고 하세요.'); return; }
    var who = claimantOf(v);
    if (who && who !== store.me) { toast('이미 다른 계정이 고른 이름이에요.'); return; }
    if (!m) return;
    if (!b.classList.contains('armed')) {            // 한 번 더 눌러야 정해진다
      Array.prototype.forEach.call($('meChips').children, function (x) { x.classList.remove('armed'); });
      b.classList.add('armed');
      $('meNote').textContent = m.name + ' 님이 맞으면 한 번 더 눌러 주세요. 그 뒤로 이 계정은 ' + m.name + ' 님 글만 쓸 수 있어요.';
      return;
    }
    b.classList.remove('armed');
    save(store.claim(v).then(function () { toast(m.name + ' 님으로 정했어요.'); }));
  });
  $('roster').addEventListener('click', function (e) {
    var u = e.target.closest('[data-unclaim]');
    if (!u || !accounts() || !store.isOwner) return;
    if (!u.classList.contains('armed')) {            // 실수로 풀지 않도록 한 번 더 누르게 한다
      u.classList.add('armed');
      u.textContent = '한 번 더 누르면 풀려요';
      toast('풀면 그 계정이 쓴 글이 목록에서 빠져요. 그 계정이 다시 고르면 돌아와요.');
      return;
    }
    save(store.unclaim(u.dataset.unclaim).then(function () { toast('연결을 풀었어요. 그 친구가 다시 고를 수 있어요.'); }));
  });
  $('roster').addEventListener('change', function (e) {
    var li = e.target.closest('li');
    if (li) saveMember(li.dataset.id);
  });
  $('roster').addEventListener('click', function (e) {
    var b = e.target.closest('[data-del]'); if (!b || noWrite()) return;
    var id = b.dataset.del, used = false;
    entries.forEach(function (x) { if (x.member === id) used = true; });
    if (used) { toast('올린 글이 있는 친구는 뺄 수 없어요. 글을 먼저 지워 주세요.'); return; }
    if (prefs.me === id) { prefs.me = ''; savePrefs(); }
    if (accounts() && claimantOf(id)) { toast('계정이 연결된 친구예요. 먼저 연결을 풀어 주세요.'); return; }
    save(store.removeMember(id));
  });
  $('btnAddMember').addEventListener('click', function () {
    if (noWrite()) return;
    if (!confirmed()) { toast('아직 불러오는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
    if (members.size >= 30) { toast('친구는 30명까지 넣을 수 있어요.'); return; }
    var id = 'm' + Math.random().toString(36).slice(2, 8), order = 0;
    members.forEach(function (m) { if (m.order > order) order = m.order; });
    save(store.setMember(id, { name: '새 친구', hand: RP.HANDS[members.size % RP.HANDS.length].id, order: order + 1 })).then(function () {
      var input = $('mname-' + id);
      if (input) { input.focus(); input.select(); }
    });
  });
  $('firstYear').addEventListener('change', function () {
    var y = num($('firstYear').value, book.firstYear, 1990, THIS_YEAR) | 0;
    $('firstYear').value = String(y);
    if (y !== book.firstYear && !noWrite()) save(store.setBook({ firstYear: y }));
  });
  $('btnClearSamples').addEventListener('click', async function () {
    if (noWrite()) return;
    var ids = [];
    entries.forEach(function (e, id) { if (e.sample) ids.push(id); });
    for (var i = 0; i < ids.length; i++) {
      var old = entries.get(ids[i]);
      try { await store.removeEntry(ids[i], old.src || null); await cleanup(old, null); } catch (e) { failed(e); break; }
    }
    renderRoster();
  });

  // 바깥을 누르거나 Esc 를 누르면 닫힌다.
  [['compose', closeCompose], ['settings', closeSettings]].forEach(function (t) {
    $(t[0]).addEventListener('pointerdown', function (e) { if (e.target === $(t[0])) t[1](); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('compose').hidden) closeCompose();
    else if (!$('settings').hidden) closeSettings();
  });

  // 페이지를 문서로 내보낼 때는 글자 하나하나가 아니라 글 단위로 넘긴다.
  window.addEventListener('claude:export', function (e) {
    try {
      var rows = [];
      Array.from(entries.values()).sort(function (a, b) { return b.year - a.year; }).forEach(function (x) {
        var m = members.get(x.member);
        rows.push({ '해': String(x.year), '친구': m ? m.name : '', '요약': x.summary, '글': x.kind === 'typed' ? x.text : x.transcript || '(' + kindText(x) + ')' });
      });
      e.detail.setRows('#snips', rows);
    } catch (err) {}
  });

  /* ---------- 같이 쓰기: 지금 이 롤링페이퍼를 연 친구들 ---------- */
  // room 으로 '지금 여기 있는 사람'과 '쓰고 있는 글'을 주고받는다. 아무것도 저장되지 않고, 지금 페이지를 연 사람에게만 보인다.
  // 쓰는 사람이 '나만 보기'로 바꾸면 다른 사람에게는 '쓰는 중'만 보이고 글은 보이지 않는다.
  var live = { room: null, by: {}, here: [], timer: 0, last: '' };
  var LIVE_CHUNK = 900, LIVE_PARTS = 3;             // 글 조각 하나 900바이트, 세 조각까지 (room 이 한 사람에게 주는 4KiB 안쪽)
  var enc = window.TextEncoder ? new TextEncoder() : null;
  function bytesOf(s) { return enc ? enc.encode(s).length : unescape(encodeURIComponent(s)).length; }
  function liveParts(text) {                         // 글의 끝부분(지금 쓰는 곳)을 조각으로 나눈다
    var cps = Array.from(text), parts = [], cur = '', size = 0;
    for (var i = cps.length - 1; i >= 0; i--) {
      var b = bytesOf(cps[i]);
      if (size + b > LIVE_CHUNK) { parts.unshift(cur); cur = ''; size = 0; if (parts.length >= LIVE_PARTS) break; }
      cur = cps[i] + cur; size += b;
    }
    if (cur && parts.length < LIVE_PARTS) parts.unshift(cur);
    return parts;
  }
  function liveSend() {
    if (!live.room) return;
    var ww = null;
    if (!$('compose').hidden && members.has(draft.member)) {
      ww = { y: draft.year, w: draft.member, m: draft.tab };
      if (draft.tab === 'typed') {
        var text = $('text').value;
        ww.n = text.length;
        if (prefs.live === false) ww.off = 1;
        else { ww.t = liveParts(text); ww.h = draft.hand; ww.k = draft.ink; ww.ne = draft.neat / 100; ww.s = draft.seed; }
      }
    }
    var patch = { me: myMember() || null, ww: ww }, sig = JSON.stringify(patch);
    if (sig === live.last) return;
    live.last = sig;
    live.room.presence(patch).catch(function () { live.last = ''; });
  }
  function liveSoon() {
    syncLiveNote();
    if (!live.room || live.timer) return;
    live.timer = setTimeout(function () { live.timer = 0; liveSend(); }, 150);
  }
  // 다른 사람들의 상태를 읽는다. 받은 것은 믿지 않는다: 친구·연도·필체를 다시 확인하고, 글은 글자로만 그린다.
  function liveRead(peers) {
    var by = {}, here = {};
    (peers || []).forEach(function (p) {
      if (!p || p.kind !== 'viewer') return;
      var pr = p.presence || {}, who = typeof pr.me === 'string' && members.has(pr.me) ? pr.me : '';
      if (!p.isMe) { var key = p.by || p.peer; if (!here[key]) here[key] = who; }    // 내 다른 창은 세지 않는다
      if (p.isMe && p.sameTab) return;
      var ww = pr.ww;
      if (!ww || typeof ww !== 'object') return;
      var y = Number(ww.y), w = typeof ww.w === 'string' ? ww.w : '';
      if (!members.has(w) || yearsList().indexOf(y) < 0) return;
      var text = Array.isArray(ww.t) ? ww.t.filter(function (s) { return typeof s === 'string'; }).join('').slice(-1500) : '';
      by[y + '-' + w] = {
        year: y, member: w, mode: ww.m === 'ink' || ww.m === 'photos' ? ww.m : 'typed', off: !!ww.off, text: text,
        hand: str(ww.h, 20) === 'own' ? 'own' : RP.hand(str(ww.h, 20)).id, ink: str(ww.k, 20) || 'black',
        neat: num(ww.ne, 0.5, 0, 1), seed: num(ww.s, 1, 1, 0x7fffffff) | 0
      };
    });
    live.by = by;
    live.here = Object.keys(here).map(function (k) { return here[k]; });
    paintLiveAll();
  }
  function namesText(ids) {                          // ['지수', '민재'] -> '지수·민재 님'
    var names = [], others = 0;
    ids.forEach(function (id) { var m = members.get(id); if (m) names.push(m.name); else others++; });
    if (!names.length) return others ? '친구 ' + others + '명' : '';
    return names.join('·') + ' 님' + (others ? ' 외 ' + others + '명' : '');
  }
  function paintLiveAll() {
    var y = route.year, writers = [];
    Object.keys(live.by).forEach(function (k) { if (live.by[k].year === y) writers.push(live.by[k].member); });
    // 글을 쓰고 있는 친구는 '쓰는 중'으로만 말하고, 나머지 같이 있는 사람을 말한다
    var strip = $('liveNow'), here = namesText(live.here.filter(function (id) { return !id || writers.indexOf(id) < 0; })), bits = [];
    if (here) bits.push(here + '이 같이 보고 있어요');
    if (writers.length) bits.push(namesText(writers) + ' 글이 써지고 있어요');
    strip.textContent = bits.join(' · ');
    strip.hidden = !bits.length;
    if (!route.member) {
      Array.prototype.forEach.call($('snips').children, function (n) {
        var id = String(n.dataset.key || '').replace(/^snip-/, '');
        if (members.has(id)) paintLive(n, id, y);
      });
    }
    paintTogether();
  }
  // 목록의 한 자리: 누가 이 친구의 글을 쓰고 있으면 '쓰는 중'을 달고, 쓰는 글의 끝부분을 그 필체로 보여 준다.
  function paintLive(node, id, y) {
    var w = live.by[y + '-' + id], top = node.querySelector('.snip-top');
    var badge = node.querySelector('.live-badge'), box = node.querySelector('.snip-live');
    if (!w || !top) {
      node.classList.remove('live');
      if (badge) badge.remove();
      if (box) box.remove();
      return;
    }
    node.classList.add('live');
    if (!badge) { badge = el('span', 'live-badge'); top.insertBefore(badge, top.children[1] || null); }
    badge.textContent = w.mode === 'ink' ? '화면에 쓰는 중' : w.mode === 'photos' ? '종이 글 올리는 중' : '쓰는 중';
    if (w.mode !== 'typed' || w.off || !w.text.trim()) { if (box) box.remove(); return; }
    if (!box) { box = el('div', 'snip-live'); box.dataset.flow = '1'; top.insertAdjacentElement('afterend', box); }
    drawLive(box, w, 3, 19);
  }
  function drawLive(box, w, lines, size) {
    var tail = w.text.length > 160 ? w.text.slice(-160) : w.text, sig = [tail, w.hand, w.ink, w.neat, w.seed, lines].join('|');
    if (box._sig === sig) return;
    box._sig = sig;
    flowWhenReady(box, { text: tail, member: w.member, hand: w.hand, ink: w.ink, neat: w.neat, seed: w.seed }, { size: size, maxLines: lines, tail: true });
  }
  // 글을 쓰는 창 맨 위: 친구들이 지금 어떤지 (쓰는 중 / 같이 보는 중 / 다 썼어요 / 아직)
  function friendState(mid, y) {
    if (live.by[y + '-' + mid]) return 'writing';
    if (live.here.indexOf(mid) >= 0) return 'here';
    return entries.has(eid(y, mid)) ? 'done' : 'todo';
  }
  var STATE_TEXT = { writing: '쓰는 중', here: '보는 중', done: '다 썼어요', todo: '아직' };
  function initialOf(name) { var a = Array.from(name); return a.length >= 3 ? a[1] : a[0] || '?'; }
  function paintFriends() {
    var box = $('friends'), y = draft.year, list = sortedMembers().filter(function (m) { return m.id !== draft.member; });
    var order = { writing: 0, here: 1, done: 2, todo: 3 };
    list = list.map(function (m) { return { m: m, st: friendState(m.id, y) }; })
      .sort(function (a, b) { return order[a.st] - order[b.st] || a.m.order - b.m.order; });
    box.hidden = $('compose').hidden || !list.length;
    var keep = {};
    list.forEach(function (x, i) {
      var key = 'fr-' + x.m.id, item = null;
      Array.prototype.some.call(box.children, function (n) { if (n.dataset.key === key) { item = n; return true; } return false; });
      if (!item) {
        item = el('span', 'fr'); item.dataset.key = key;
        item.appendChild(el('i', 'fr-av'));
        item.appendChild(el('span', 'fr-name'));
        item.appendChild(el('span', 'fr-st'));
      }
      item.dataset.state = x.st;
      item.children[0].textContent = initialOf(x.m.name);
      item.children[1].textContent = x.m.name;
      item.children[2].textContent = STATE_TEXT[x.st];
      item.setAttribute('aria-label', x.m.name + ' ' + STATE_TEXT[x.st]);
      keep[key] = 1;
      if (box.children[i] !== item) box.insertBefore(item, box.children[i] || null);
    });
    Array.prototype.slice.call(box.children).forEach(function (n) { if (!keep[n.dataset.key]) n.remove(); });
  }
  // 글을 쓰는 창 위쪽: 지금 같이 쓰고 있는 다른 친구들의 마지막 줄
  function paintTogether() {
    paintFriends();
    var box = $('together'), rows = [];
    if (!$('compose').hidden) {
      Object.keys(live.by).forEach(function (k) {
        var w = live.by[k];
        if (w.year === draft.year && w.member !== draft.member) rows.push(w);
      });
    }
    box.hidden = !rows.length;
    if (!rows.length) { box.textContent = ''; return; }
    var keep = {};
    rows.slice(0, 3).forEach(function (w) {
      var key = 'tg-' + w.member, row = null;
      Array.prototype.some.call(box.children, function (n) { if (n.dataset.key === key) { row = n; return true; } return false; });
      if (!row) {
        row = el('div', 'tg-row'); row.dataset.key = key;
        row.appendChild(el('span', 'tg-name', members.get(w.member).name));
        row.appendChild(el('span', 'tg-state'));
        var line = el('div', 'tg-line'); line.dataset.flow = '1';
        row.appendChild(line);
        box.appendChild(row);
      }
      keep[key] = 1;
      var show = w.mode === 'typed' && !w.off && w.text.trim();
      row.children[1].textContent = show ? '' : w.mode === 'ink' ? '화면에 쓰는 중' : w.mode === 'photos' ? '종이 글 올리는 중' : '쓰는 중';
      if (show) drawLive(row.children[2], w, 1, 16);
      else { row.children[2].textContent = ''; row.children[2]._sig = ''; row.children[2]._want = null; }
    });
    Array.prototype.slice.call(box.children).forEach(function (n) { if (!keep[n.dataset.key]) n.remove(); });
  }
  // 쓰는 사람에게: 지금 쓰는 글이 다른 친구들에게 보이는지 알려 주고, 끄고 켤 수 있게 한다.
  function syncLiveNote() {
    var on = !!live.room && !$('compose').hidden && draft.tab === 'typed';
    $('liveNote').hidden = !on;
    if (!on) return;
    var share = prefs.live !== false;
    $('liveNoteText').textContent = share ? '지금 이 롤링페이퍼를 연 친구들에게 쓰는 글이 실시간으로 보여요.' : '다른 친구들에게는 쓰는 중이라는 것만 보여요.';
    $('btnLive').textContent = share ? '나만 보기' : '같이 보기';
    $('btnLive').setAttribute('aria-pressed', String(!share));
  }
  $('btnLive').addEventListener('click', function () {
    prefs.live = prefs.live === false;
    savePrefs();
    liveSoon();
  });
  function initLive(room) {
    if (!room || typeof room.presence !== 'function' || typeof room.onPeers !== 'function') return;
    live.room = room;
    room.onPeers(function (change) { liveRead(change && change.peers); }, function () { live.room = null; live.by = {}; live.here = []; paintLiveAll(); syncLiveNote(); });
    liveSoon();
  }

  /* ---------- 시작 ---------- */

  function start(saved) {
    saved = saved || {};
    RP.redraw = function () { renderSoon(); };
    loadPrefs();
    buildChoices();
    pad = new RP.InkPad($('pad'));
    pad.onchange = function () {
      $('padHint').hidden = !pad.isEmpty();
      syncPost();
    };
    pad.onfull = function () { toast('이 장은 꽉 찼어요. 다음 장에 이어 써 주세요.'); };
    route = parseHash();
    render();
    syncVoice();
    try {                                            // 받아쓰기를 쓸 수 있는 곳이면 마이크 단추가 나타난다
      if (window.claude && typeof window.claude.use === 'function') window.claude.use('dictation').then(initVoice, function () {});
    } catch (e) {}
    try {                                            // 같이 쓰기: 지금 이 페이지를 연 친구들 (못 붙으면 혼자 쓰는 화면 그대로)
      if (window.claude && typeof window.claude.use === 'function') Promise.resolve(window.claude.use('room')).then(initLive, function () {});
    } catch (e) {}

    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        clearTimeout(timers.resize);
        timers.resize = setTimeout(function () {
          reflowAll();
          if (!$('compose').hidden && draft.tab === 'ink') { keepSheet(); pad.resize(); pad.setSheet(compose.sheets[compose.sheet]); }
        }, 180);
      }).observe(main);
    }
    timers.load = setTimeout(function () { if (!confirmed()) { slow = true; refresh(); } }, 10000);
    RP.connect(function (s) {
      store = s;
      s.start({ onMembers: onMembers, onEntries: onEntries, onBook: onBook, onClaims: onClaims, onError: onStoreError });
      route = parseHash();
      renderSoon();
      if (saved.draft && typeof saved.draft === 'object' && typeof saved.draft.member === 'string') {
        var tries = 0, again = function () {          // 쓰던 글이 있었으면, 불러온 뒤에 그대로 다시 연다
          if (confirmed() && !noWrite()) openCompose(num(saved.draft.year, THIS_YEAR, 1990, 2300) | 0, saved.draft.member, saved.draft);
          else if (++tries < 40 && !dead) setTimeout(again, 250);
        };
        again();
      }
    });
  }

  var hot = window.claude && window.claude.hot;
  if (hot && hot.ready) hot.ready(start);
  else start((hot && hot.data) || {});
})();
