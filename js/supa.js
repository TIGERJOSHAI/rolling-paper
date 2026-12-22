/* 우리 롤링페이퍼 — 웹앱 연결 (Supabase)
 *
 * Claude 밖에서 열리는 웹앱에서만 쓰는 것들. 화면(app.js)과 저장소 모양(store.js)은 Claude 판과 같다.
 *   - 개인 링크로 들어오기: 주소 끝의 #join=<친구 id>.<코드> (코드가 그 친구 계정의 비밀번호). 붙여 넣기도 된다.
 *   - RP.supaConnect: store.js 와 같은 모양의 저장소 (store.single: 글은 한 표에 있고, 누가 쓸 수 있는지는 서버 규칙이 지킨다)
 *   - 사진은 비공개 저장 공간에서 서명된 주소로, 필체 글꼴도 비공개 저장 공간에서 받는다
 *   - 같이 쓰기(Realtime presence), 말로 쓰기(브라우저 받아쓰기)를 window.claude.use 모양으로 내준다
 *   - 설정 창의 웹앱 칸: 나가기, (주인) 친구 링크 만들기, (주인) 옛 자료 가져오기
 */
(function () {
  'use strict';
  var RP = (window.RP = window.RP || {});
  var C = RP.CONFIG || {};
  var BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  var MEMBER = /^[a-z0-9_-]{1,40}$/;
  var PHOTO = /^[0-9]{4}\/[a-z0-9_-]{1,40}\/[A-Za-z0-9_-]{8,80}\.(jpg|png|webp)$/;
  var HOUR = 3600 * 1000;

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function rid() { var a = new Uint8Array(16); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function stable(v) {                               // 키 순서와 상관없이 같은 값이면 같은 글자열
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
    return JSON.stringify(v);
  }

  /* ---------- 1. 링크로 들어왔으면 주소창에서 코드를 바로 지운다 (화면·방문 기록·북마크에 남지 않게) ---------- */
  function parseJoin(text) {
    text = String(text || '').trim();
    var m = /join=([a-z0-9_-]{1,40})\.([A-Za-z0-9]{8,40})(?![A-Za-z0-9])/.exec(text) || /^([a-z0-9_-]{1,40})\.([A-Za-z0-9]{8,40})$/.exec(text);
    return m ? { member: m[1], code: m[2].toUpperCase() } : null;
  }
  var join = parseJoin(location.hash);
  if (join || /^#join=/.test(location.hash)) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
  }

  RP.noAi = true;                                    // Claude 요약·손글씨 읽기는 웹앱에서 쓰지 않는다
  var web = (RP.web = { importOpen: false, links: {}, me: null });
  if (!window.supabase || !C.url || !C.key) {
    RP.supaConnect = function () { gate('웹앱을 여는 데 필요한 파일을 받지 못했어요. 잠시 뒤 새로 고침해 주세요.'); };
    return;
  }
  var sb = (RP.sb = window.supabase.createClient(C.url, C.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'rp-auth-v1' },
    realtime: { params: { eventsPerSecond: 8 } }
  }));
  function emailOf(member) { return member + '@' + (C.domain || 'friends.rolling-paper.invalid'); }

  function norm(e) {                                 // 서버가 돌려준 잘못을 화면이 아는 이름으로
    if (!e) return { code: 'unknown', message: '' };
    if (e.code && /^(not_ready|too_large|unsupported_type|unavailable|refused|not_granted)$/.test(e.code)) return e;
    var code = String(e.code || ''), st = Number(e.status || e.statusCode || 0), msg = String(e.message || e.error || '');
    if (code === '42501' || st === 401 || st === 403 || /row-level security|permission denied/i.test(msg)) return { code: 'refused', message: msg };
    if (code === '23514' || st === 413 || /too large|maximum allowed size|payload/i.test(msg)) return { code: 'too_large', message: msg };
    if (st === 415 || /mime type|content type/i.test(msg)) return { code: 'unsupported_type', message: '이 파일은 올릴 수 없어요.' };
    if (/fetch|network|timeout|load failed/i.test(msg) || st >= 500 || st === 0 && !code) return { code: 'unavailable', message: msg };
    return { code: code || 'unknown', message: msg };
  }
  function q(p) { return Promise.resolve(p).then(function (r) { if (r && r.error) throw norm(r.error); return r ? r.data : null; }); }

  /* ---------- 2. 사진: 비공개 저장 공간의 서명된 주소 ---------- */
  var urls = {}, want = {}, wantTimer = 0;
  function isPhoto(id) { return typeof id === 'string' && PHOTO.test(id); }
  function fresh(id) { var u = urls[id]; return u && u.exp > Date.now() + 5 * 60000 ? u.url : ''; }
  function assetIds(d) {
    var out = [];
    if (!d || typeof d !== 'object') return out;
    (Array.isArray(d.images) ? d.images : []).forEach(function (im) { if (im && isPhoto(im.id)) out.push(im.id); });
    if (isPhoto(d.thumb)) out.push(d.thumb);
    if (d.pic && typeof d.pic === 'object') { if (isPhoto(d.pic.id)) out.push(d.pic.id); if (isPhoto(d.pic.t)) out.push(d.pic.t); }
    return out;
  }
  function sign(ids) {
    var todo = [], seen = {};
    ids.forEach(function (id) { if (isPhoto(id) && !fresh(id) && !seen[id]) { seen[id] = 1; todo.push(id); } });
    if (!todo.length) return Promise.resolve();
    var chunks = [];
    for (var i = 0; i < todo.length; i += 100) chunks.push(todo.slice(i, i + 100));
    return Promise.all(chunks.map(function (c) {
      return sb.storage.from('photos').createSignedUrls(c, 12 * 3600).then(function (r) {
        (r && r.data || []).forEach(function (x) {
          var u = x && (x.signedUrl || x.signedURL);
          if (u && !x.error && x.path) urls[x.path] = { url: /^https?:/.test(u) ? u : C.url + '/storage/v1' + u, exp: Date.now() + 12 * HOUR };
        });
      }, function () {});
    }));
  }
  function heal() {                                  // 주소가 늦게 온 빈 그림을 채운다
    Array.prototype.forEach.call(document.querySelectorAll('img'), function (img) {
      var s = img.getAttribute('src') || '';
      if (s.indexOf(BLANK + '#') !== 0) return;
      var u = fresh(decodeURIComponent(s.slice(BLANK.length + 1)));
      if (u) img.src = u;
    });
  }
  RP.assetUrl = function (id) {
    var u = fresh(id);
    if (u) return u;
    if (isPhoto(id)) {
      want[id] = 1;
      clearTimeout(wantTimer);
      wantTimer = setTimeout(function () { var ids = Object.keys(want); want = {}; sign(ids).then(heal); }, 30);
    }
    return BLANK + '#' + encodeURIComponent(id);
  };

  /* ---------- 3. 필체: 비공개 저장 공간의 hands/all.json 과 <친구 id>.woff2 ---------- */
  RP.fetchOwnFont = function (id, file) {
    if (!/^[\w.-]+\.woff2$/.test(file)) return Promise.reject(new Error('font'));
    return sb.storage.from('hands').download(file).then(function (r) {
      if (r.error || !r.data) throw r.error || new Error('font');
      return r.data.arrayBuffer();
    });
  };
  function loadHands() {
    return sb.storage.from('hands').download('all.json').then(function (r) {
      if (r.error || !r.data) return;
      return r.data.text().then(function (t) {
        var all = JSON.parse(t), own = (RP.OWN_DATA = RP.OWN_DATA || {});
        Object.keys(all || {}).forEach(function (id) {
          var d = all[id];
          if (MEMBER.test(id) && d && d.v === 2 && d.g && typeof d.font === 'string' && /^[\w.-]+\.woff2$/.test(d.font)) own[id] = d;
        });
      });
    }).catch(function () {});
  }

  /* ---------- 4. 들어오는 문 (로그인 화면) ---------- */
  var gateWait = null;
  function gate(msg, busy) {
    var g = $('gate');
    if (!g) return;
    g.hidden = false;
    document.documentElement.classList.add('gated');
    $('gateErr').textContent = msg || '';
    $('gateErr').hidden = !msg;
    $('gateGo').disabled = !!busy;
    $('gateGo').textContent = busy ? '들어가는 중…' : '들어가기';
  }
  function ungate() {
    var g = $('gate');
    if (g) g.hidden = true;
    document.documentElement.classList.remove('gated');
  }
  function signIn(j) {
    gate('', true);
    return sb.auth.signInWithPassword({ email: emailOf(j.member), password: j.code }).then(function (r) {
      if (r.error || !r.data || !r.data.session) {
        var net = r.error && /fetch|network/i.test(String(r.error.message || ''));
        gate(net ? '인터넷 연결을 확인하고 다시 눌러 주세요.' : '이 링크로는 들어갈 수 없어요. 링크가 바뀌었을 수 있어요. 주인에게 새 링크를 받아 주세요.');
        return null;
      }
      return r.data.session;
    }, function () { gate('인터넷 연결을 확인하고 다시 눌러 주세요.'); return null; });
  }
  function waitForGate() {                           // 붙여 넣은 링크로 들어올 때까지 기다린다
    return new Promise(function (res) {
      gateWait = res;
      var f = $('gateForm');
      if (!f || f.dataset.wired) return;
      f.dataset.wired = '1';
      f.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var j = parseJoin($('gateLink').value);
        if (!j) { gate('받은 링크를 통째로 붙여 넣어 주세요. #join= 이 들어 있는 링크예요.'); return; }
        signIn(j).then(function (s) { if (s && gateWait) { var w = gateWait; gateWait = null; w(s); } });
      });
    });
  }
  function signOut() {
    return sb.auth.signOut().catch(function () {}).then(function () {
      try { localStorage.removeItem('rp-auth-v1'); } catch (e) {}
      location.replace(location.pathname + location.search);
    });
  }

  /* ---------- 5. 저장소 (store.js 와 같은 모양) ---------- */
  function createStore(acc, uid) {
    var queues = {}, known = { members: {}, entries: {}, accounts: {} }, rows = { members: {}, entries: {}, accounts: {} };
    var book = {}, bookConfirmed = false, H = null, loading = null, chan = null;

    function enqueue(key, fn) {                      // 같은 글에는 한 번에 하나씩 쓴다. 잠깐의 장애는 한 번만 다시
      var prev = queues[key] || Promise.resolve();
      var run = prev.catch(function () {}).then(function () {
        return fn().catch(function (e) {
          if (e && e.code === 'unavailable') return sleep(500 + Math.random() * 900).then(fn);
          throw e;
        });
      });
      queues[key] = run;
      return run;
    }
    function eparts(id) {
      var m = /^(\d{4})_([a-z0-9_-]{1,40})$/.exec(String(id));
      if (!m) throw { code: 'invalid_argument', message: 'entry id' };
      return { year: Number(m[1]), member: m[2] };
    }
    function iparts(id) {
      var m = /^(\d{4})_([a-z0-9_-]{1,40})_(\d{1,2})$/.exec(String(id));
      if (!m) throw { code: 'invalid_argument', message: 'ink id' };
      return { year: Number(m[1]), member: m[2], idx: Number(m[3]) };
    }
    function change(kind, id, v) {                   // 한 줄이 바뀌었을 때 화면에 알릴 변경 (같으면 없음)
      var k = known[kind];
      if (v == null) {
        if (!(id in k)) return [];
        delete k[id]; delete rows[kind][id];
        return [{ type: 'removed', id: id, data: null }];
      }
      var js = stable(v), had = id in k;
      if (had && k[id] === js) return [];
      k[id] = js; rows[kind][id] = v;
      return [{ type: had ? 'modified' : 'added', id: id, data: clone(v) }];
    }
    function diff(kind, list, keyOf, valOf) {        // 전체를 다시 받았을 때 아는 것과 비교한다
      var seen = {}, out = [];
      (list || []).forEach(function (r) { var id = keyOf(r); seen[id] = 1; out = out.concat(change(kind, id, valOf(r))); });
      Object.keys(known[kind]).forEach(function (id) { if (!seen[id]) out = out.concat(change(kind, id, null)); });
      return out;
    }
    function deliver(kind, ch, force) {
      if (!H || !ch.length && !force) return Promise.resolve();
      if (kind === 'members') { H.onMembers(ch, true); tools(); return Promise.resolve(); }
      if (kind === 'accounts') { H.onClaims(ch, true); tools(); return Promise.resolve(); }
      var ids = [];
      ch.forEach(function (c) { if (c.data) ids = ids.concat(assetIds(c.data)); });
      return Promise.race([sign(ids), sleep(6000)]).then(function () { H.onEntries(ch, true); });
    }
    function setBook(row) {
      if (!row) return;
      book = row.data && typeof row.data === 'object' ? clone(row.data) : {};
      bookConfirmed = true;
      web.importOpen = !!row.import_open;
      if (H) H.onBook(clone(book), true);
      tools();
    }
    function memberVal(r) { return r.data; }
    function accountVal(r) { return { member: r.member_id, at: Date.parse(r.created_at) || 0 }; }
    function loadAll() {                             // 처음과, 다시 붙을 때마다 전체를 맞춘다
      if (loading) return loading;
      loading = Promise.all([
        q(sb.from('members').select('id,data')),
        q(sb.from('accounts').select('user_id,member_id,created_at')),
        q(sb.from('entries').select('year,member,data')),
        q(sb.from('book').select('data,import_open').eq('id', 1).maybeSingle())
      ]).then(function (r) {
        setBook(r[3] || { data: {} });
        return deliver('members', diff('members', r[0], function (x) { return x.id; }, memberVal), true)
          .then(function () { return deliver('accounts', diff('accounts', r[1], function (x) { return x.user_id; }, accountVal), true); })
          .then(function () { return deliver('entries', diff('entries', r[2], function (x) { return x.year + '_' + x.member; }, function (x) { return x.data; }), true); });
      }).then(function () { loading = null; }, function (e) { loading = null; throw e; });
      return loading;
    }
    function loadUntilDone(tries) {
      return loadAll().catch(function (e) {
        e = norm(e);
        if (tries < 6 && e.code !== 'refused') return sleep(800 * (tries + 1)).then(function () { return loadUntilDone(tries + 1); });
        if (H) H.onError({ code: e.code === 'refused' ? 'revoked' : 'unavailable', message: e.message });
      });
    }
    function refetchEntry(year, member) {
      q(sb.from('entries').select('year,member,data').eq('year', year).eq('member', member).maybeSingle()).then(function (r) {
        deliver('entries', change('entries', year + '_' + member, r ? r.data : null));
      }, function () {});
    }
    function subscribe() {
      chan = sb.channel('rp-db-' + rid().slice(0, 8))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'members' }, function (p) {
          var row = p.eventType === 'DELETE' ? p.old : p.new;
          if (row && row.id) deliver('members', change('members', row.id, p.eventType === 'DELETE' ? null : row.data));
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'entries' }, function (p) {
          var row = p.eventType === 'DELETE' ? p.old : p.new;
          if (!row || !row.year || !row.member) return;
          if (p.eventType === 'DELETE') deliver('entries', change('entries', row.year + '_' + row.member, null));
          else if (row.data && typeof row.data === 'object') deliver('entries', change('entries', row.year + '_' + row.member, row.data));
          else refetchEntry(row.year, row.member);   // 글이 커서 알림에 내용이 빠진 경우
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'accounts' }, function (p) {
          var row = p.eventType === 'DELETE' ? p.old : p.new;
          if (row && row.user_id) deliver('accounts', change('accounts', row.user_id, p.eventType === 'DELETE' ? null : accountVal(row)));
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'book' }, function (p) { if (p.new && p.new.id === 1) setBook(p.new); })
        .subscribe(function (status) { if (status === 'SUBSCRIBED') loadUntilDone(3); });
    }
    function wrote(kind, id, v) { return function () { return deliver(kind, change(kind, id, v)); }; }

    var store = {
      mode: 'db', single: true, me: uid, isOwner: !!acc.is_owner, canWrite: true, canUpload: true, claims: true,
      start: function (h) {
        H = h;
        loadUntilDone(0);
        try { subscribe(); } catch (e) {}
        var last = Date.now();
        document.addEventListener('visibilitychange', function () {   // 잠자던 기기가 깨면 밀린 것을 맞춘다
          if (document.visibilityState === 'visible' && Date.now() - last > 30000) { last = Date.now(); loadUntilDone(3); }
        });
      },
      watchLetters: function () { return function () {}; },
      claim: function () { return Promise.reject({ code: 'refused', message: '나는 누구인지는 받은 링크가 정해요.' }); },
      unclaim: function () { return Promise.reject({ code: 'refused', message: 'links decide' }); },
      setMember: function (id, v) {
        return enqueue('m/' + id, function () { return q(sb.from('members').upsert({ id: id, data: v })); }).then(wrote('members', id, clone(v)));
      },
      removeMember: function (id) {
        return enqueue('m/' + id, function () { return q(sb.from('members').delete().eq('id', id)); }).then(wrote('members', id, null));
      },
      setEntry: function (id, v) {
        var p = eparts(id);
        return enqueue('e/' + id, function () {
          return q(sb.from('entries').upsert({ year: p.year, member: p.member, data: v }, { onConflict: 'year,member' }));
        }).then(wrote('entries', id, clone(v)));
      },
      patchEntry: function (id, part) {
        var p = eparts(id), v;
        return enqueue('e/' + id, function () {
          v = Object.assign({}, rows.entries[id] || {}, clone(part));
          return q(sb.from('entries').upsert({ year: p.year, member: p.member, data: v }, { onConflict: 'year,member' }));
        }).then(function () { return deliver('entries', change('entries', id, v)); });
      },
      removeEntry: function (id) {
        var p = eparts(id);
        return enqueue('e/' + id, function () { return q(sb.from('entries').delete().eq('year', p.year).eq('member', p.member)); })
          .then(wrote('entries', id, null));
      },
      setBook: function (part) {
        if (!bookConfirmed) return Promise.reject({ code: 'not_ready', message: 'book not loaded yet' });
        var v = Object.assign({}, book, clone(part));
        return enqueue('book', function () { return q(sb.from('book').update({ data: v }).eq('id', 1)); })
          .then(function () { book = v; if (H) H.onBook(clone(book), true); });
      },
      getInk: function (id) {
        var p = iparts(id);
        return q(sb.from('ink').select('data').eq('year', p.year).eq('member', p.member).eq('idx', p.idx).maybeSingle())
          .then(function (r) { return r && r.data ? r.data : null; });
      },
      setInk: function (id, sheet) {
        var p = iparts(id);
        return enqueue('i/' + id, function () {
          return q(sb.from('ink').upsert({ year: p.year, member: p.member, idx: p.idx, data: sheet }, { onConflict: 'year,member,idx' }));
        });
      },
      removeInk: function (id) {
        var p = iparts(id);
        return enqueue('i/' + id, function () { return q(sb.from('ink').delete().eq('year', p.year).eq('member', p.member).eq('idx', p.idx)); });
      },
      upload: function (blob, where) {
        if (!where || !MEMBER.test(String(where.member)) || !(where.year >= 1990 && where.year <= 2300)) return Promise.reject({ code: 'refused', message: 'where' });
        var type = blob && /^image\/(jpeg|png|webp)$/.test(blob.type) ? blob.type : 'image/jpeg', ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
        if (!blob || blob.type !== type) blob = new Blob([blob], { type: type });   // 종류가 빈 그림은 서버가 받지 않는다
        var path = (where.year | 0) + '/' + where.member + '/' + rid() + '.' + ext;
        return q(sb.storage.from('photos').upload(path, blob, { contentType: type, cacheControl: '31536000', upsert: false }))
          .then(function () { return sign([path]); })
          .then(function () { return { id: path }; });
      },
      removeAsset: function (id) {
        if (!isPhoto(id)) return Promise.resolve();
        return sb.storage.from('photos').remove([id]).then(function () {}, function () {});   // 못 지워도 글 저장은 끝난 일이다
      }
    };
    store.reload = function () { return loadUntilDone(3); };
    store.known = rows;
    return store;
  }

  /* ---------- 6. 같이 쓰기 (Realtime presence) — window.claude.use('room') 모양 ---------- */
  function createRoom(uid) {
    var key = 'k' + rid().slice(0, 12), mine = {}, peers = Object.freeze([]), hs = [], conn = false, connHs = [];
    var ch = sb.channel('paper', { config: { private: true, presence: { key: key } } });
    function snapshot() {
      var st = ch.presenceState() || {}, out = [];
      Object.keys(st).forEach(function (k) {
        var metas = st[k] || [], m = metas[metas.length - 1] || {};
        out.push(Object.freeze({ peer: k, by: typeof m.uid === 'string' ? m.uid : null, isMe: m.uid === uid, sameTab: k === key, kind: 'viewer', guest: false,
          presence: Object.freeze(m.p && typeof m.p === 'object' ? m.p : {}), updatedAt: Number(m.t) || 0 }));
      });
      return Object.freeze(out);
    }
    function tell() {
      var prev = peers, next = snapshot(), was = {}, now = {};
      prev.forEach(function (p) { was[p.peer] = p; });
      next.forEach(function (p) { now[p.peer] = p; });
      peers = next;
      var c = { peers: next, joined: next.filter(function (p) { return !was[p.peer]; }), left: prev.filter(function (p) { return !now[p.peer]; }), updated: next.filter(function (p) { return was[p.peer]; }) };
      hs.forEach(function (h) { try { h(c); } catch (e) {} });
    }
    function track() { return conn ? ch.track({ uid: uid, p: mine, t: Date.now() }).catch(function () {}) : Promise.resolve(); }
    ch.on('presence', { event: 'sync' }, tell);
    Promise.resolve(sb.realtime.setAuth ? sb.realtime.setAuth() : null).catch(function () {}).then(function () {
      ch.subscribe(function (status) {
        var on = status === 'SUBSCRIBED';
        if (on !== conn) { conn = on; connHs.forEach(function (h) { try { h(on); } catch (e) {} }); }
        if (on) track();
      });
    });
    return {
      presence: function (patch) {
        var next = Object.assign({}, mine);
        Object.keys(patch || {}).forEach(function (k) { if (patch[k] === null) delete next[k]; else next[k] = patch[k]; });
        if (new TextEncoder().encode(JSON.stringify(next)).length > 4096) return Promise.reject({ code: 'invalid_argument', message: 'presence over 4 KiB' });
        mine = next;
        return track();
      },
      peers: function () { return peers; },
      onPeers: function (h) { hs.push(h); setTimeout(function () { h({ peers: peers, joined: peers, left: [], updated: [] }); }, 0); return function () { hs = hs.filter(function (x) { return x !== h; }); }; },
      connected: function () { return conn; },
      onConnection: function (h) { connHs.push(h); return function () { connHs = connHs.filter(function (x) { return x !== h; }); }; },
      emit: function () { return Promise.resolve(); },
      on: function () { return function () {}; }
    };
  }

  /* ---------- 7. 말로 쓰기 (브라우저 받아쓰기) — window.claude.use('dictation') 모양 ---------- */
  function iosNoSpeech() {                           // 아이폰에서는 사파리(와 홈 화면 앱)만 받아쓰기가 된다. 카톡 같은 앱 안 브라우저는 단추만 있고 안 된다
    var ua = navigator.userAgent || '', ios = /iPhone|iPad|iPod/.test(ua) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    if (!ios || navigator.standalone === true) return false;
    return !/Safari\//.test(ua) || /CriOS|FxiOS|EdgiOS|OPiOS|KAKAOTALK|NAVER|Line\/|Instagram|FBAN|FBAV|DaumApps|Whale/i.test(ua);
  }
  function createDictation() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || iosNoSpeech()) return null;            // 단추를 숨기면 키보드의 마이크로 받아쓰면 된다
    var rec = null, state = 'idle', hs = { partial: [], final: [], state: [] };
    function set(st, reason) { state = st; hs.state.forEach(function (h) { try { h(reason ? { state: st, reason: reason } : { state: st }); } catch (e) {} }); }
    function why(err) {
      if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture') return 'not_granted';
      if (err === 'no-speech' || err === 'aborted') return 'stopped';
      if (err === 'network' || err === 'language-not-supported') return 'unavailable';
      return 'error';
    }
    function on(kind) { return function (h) { hs[kind].push(h); return function () { hs[kind] = hs[kind].filter(function (x) { return x !== h; }); }; }; }
    return {
      start: function (o) {
        if (state !== 'idle') return Promise.resolve();
        return new Promise(function (res, rej) {
          var r = (rec = new SR()), started = false, reason = '';
          r.lang = o && o.language ? (o.language === 'ko' ? 'ko-KR' : o.language) : (navigator.language || 'ko-KR');
          r.continuous = true;
          r.interimResults = true;
          r.onstart = function () { started = true; set('listening'); res(); };
          r.onresult = function (ev) {
            var interim = '';
            for (var i = ev.resultIndex; i < ev.results.length; i++) {
              var x = ev.results[i];
              if (x.isFinal) { var t = x[0].transcript; hs.partial.forEach(function (h) { h({ text: '' }); }); hs.final.forEach(function (h) { h({ text: t }); }); }
              else interim += x[0].transcript;
            }
            if (interim) hs.partial.forEach(function (h) { h({ text: interim.trim() }); });
          };
          r.onerror = function (ev) {
            reason = why(ev && ev.error);
            if (!started) { rec = null; set('idle', reason); rej({ code: reason, message: String(ev && ev.error) }); }
          };
          r.onend = function () { if (rec === r) rec = null; if (started) set('idle', reason || 'stopped'); };
          set('starting');
          try { r.start(); } catch (e) { rec = null; set('idle', 'unavailable'); rej({ code: 'unavailable', message: String(e) }); }
        });
      },
      stop: function () {
        var r = rec;
        if (!r) return Promise.resolve();
        set('finishing');
        return new Promise(function (res) {
          var t = setTimeout(res, 2500);
          r.addEventListener('end', function () { clearTimeout(t); res(); });
          try { r.stop(); } catch (e) { clearTimeout(t); res(); }
        });
      },
      active: function () { return state !== 'idle'; },
      onPartial: on('partial'), onFinal: on('final'), onState: on('state')
    };
  }

  var roomReady = new Promise(function (res) { web.gotRoom = res; });
  window.claude = window.claude || {
    use: function (name) {
      if (name === 'room') return roomReady;
      if (name === 'dictation') return Promise.resolve(createDictation());
      return Promise.resolve(null);
    }
  };

  /* ---------- 8. 설정 창의 웹앱 칸 ---------- */
  var current = null;                                // { store, acc }
  function members() {
    var k = current ? current.store.known.members : {};
    return Object.keys(k).map(function (id) { return { id: id, name: String(k[id] && k[id].name || id), order: Number(k[id] && k[id].order) || 0 }; })
      .sort(function (a, b) { return a.order - b.order || a.name.localeCompare(b.name, 'ko'); });
  }
  function linked() {                                // 링크(계정)가 있는 친구들
    var out = {}, a = current ? current.store.known.accounts : {};
    Object.keys(a).forEach(function (uid) { if (a[uid] && a[uid].member) out[a[uid].member] = true; });
    return out;
  }
  function linkUrl(member, code) { return location.origin + location.pathname + '#join=' + member + '.' + code; }
  function makeLink(member) {
    web.links[member] = { busy: true };
    tools();
    return sb.functions.invoke('invite', { body: { action: 'link', member: member } }).then(function (r) {
      var d = r && r.data;
      if (r.error || !d || !d.code) throw r.error || new Error('no code');
      web.links[member] = { url: linkUrl(member, d.code) };
    }).catch(function () {
      web.links[member] = { err: '링크를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.' };
    }).then(tools);
  }
  function copy(text, btn) {
    var done = function () { var t = btn.textContent; btn.textContent = '복사했어요'; setTimeout(function () { btn.textContent = t; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var t = el('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); } catch (e) {}
    t.remove();
  }
  function tools() {
    var box = $('webTools');
    if (!box || !current) return;
    var acc = current.acc, all = members(), has = linked(), me = all.filter(function (m) { return m.id === acc.member_id; })[0];
    box.hidden = false;
    box.textContent = '';
    var who = el('div', 'web-me');
    who.appendChild(el('p', 'web-me-text', (me ? me.name : '나') + ' 님 링크로 들어와 있어요.'));
    var out = el('button', 'outline', '이 기기에서 나가기');
    out.type = 'button'; out.id = 'btnSignOut';
    out.addEventListener('click', function () {
      if (!out.classList.contains('armed')) { out.classList.add('armed'); out.textContent = '한 번 더 누르면 나가요'; return; }
      signOut();
    });
    who.appendChild(out);
    box.appendChild(el('span', 'lab', '내 링크'));
    box.appendChild(who);
    box.appendChild(el('p', 'fine', '다시 들어올 때는 받은 링크를 한 번 더 누르면 돼요. 홈 화면에 추가하면 앱처럼 열려요.'));

    if (acc.is_owner) {
      box.appendChild(el('span', 'lab web-gap', '친구 링크'));
      box.appendChild(el('p', 'fine', '링크를 만들어 친구에게 카톡으로 보내 주세요. 그 링크를 누르면 바로 그 친구 이름으로 들어와요. 새 링크를 만들면 예전 링크는 더 이상 열리지 않아요.'));
      var ul = el('ul', 'web-links');
      all.forEach(function (m) {
        var li = el('li'), st = web.links[m.id] || {}, row = el('div', 'web-link-row');
        li.dataset.member = m.id;
        row.appendChild(el('span', 'web-link-name', m.name));
        row.appendChild(el('span', 'web-link-state', m.id === acc.member_id ? '나' : has[m.id] ? '링크 있음' : '아직 링크 없음'));
        var b = el('button', 'mini', st.busy ? '만드는 중…' : has[m.id] || st.url ? '새 링크' : '링크 만들기');
        b.type = 'button'; b.dataset.link = m.id; b.disabled = !!st.busy;
        b.addEventListener('click', function () {
          if ((has[m.id] || st.url) && !b.classList.contains('armed')) { b.classList.add('armed'); b.textContent = '한 번 더 누르면 새로 만들어요'; return; }
          makeLink(m.id);
        });
        row.appendChild(b);
        li.appendChild(row);
        if (st.url) {
          var pane = el('div', 'web-link-pane'), inp = el('input');
          inp.type = 'text'; inp.readOnly = true; inp.value = st.url; inp.setAttribute('aria-label', m.name + ' 님 링크');
          inp.addEventListener('focus', function () { inp.select(); });
          pane.appendChild(inp);
          var cp = el('button', 'outline', '복사'); cp.type = 'button';
          cp.addEventListener('click', function () { copy(st.url, cp); });
          pane.appendChild(cp);
          if (navigator.share) {
            var sh = el('button', 'outline', '보내기'); sh.type = 'button';
            sh.addEventListener('click', function () { navigator.share({ title: '우리 롤링페이퍼', text: m.name + ' 님 링크예요. 누르면 바로 들어와요.', url: st.url }).catch(function () {}); });
            pane.appendChild(sh);
          }
          li.appendChild(pane);
          li.appendChild(el('p', 'fine', m.name + ' 님에게만 보내 주세요. 이 링크를 가진 사람은 ' + m.name + ' 님으로 글을 쓸 수 있어요.'));
        }
        if (st.err) li.appendChild(el('p', 'fine web-err', st.err));
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    if (acc.is_owner && web.importOpen) importPane(box);
    else if (imp.done) box.appendChild(el('p', 'fine web-done', imp.text));   // 다 옮긴 뒤에는 결과만 남긴다
  }

  /* ---------- 9. (주인) 옛 자료 가져오기 ---------- */
  var imp = { busy: false, text: '', err: '' };
  function loadScript(src) {
    return new Promise(function (res, rej) { var s = el('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function importPane(box) {
    box.appendChild(el('span', 'lab web-gap', '옛 자료 가져오기'));
    box.appendChild(el('p', 'fine', 'Claude 롤링페이퍼에 있던 글과 사진, 필체를 이 웹앱으로 옮겨요. 받은 rolling-paper-data.zip 파일을 골라 주세요. 다 옮기면 이 칸은 닫혀요.'));
    var lab = el('label', 'outline web-file'), inp = el('input');
    inp.type = 'file'; inp.accept = '.zip,application/zip'; inp.id = 'importFile'; inp.disabled = imp.busy;
    lab.appendChild(el('span', '', imp.busy ? '옮기는 중…' : '파일 고르기'));
    lab.appendChild(inp);
    inp.addEventListener('change', function () { if (inp.files && inp.files[0]) runImport(inp.files[0]); });
    box.appendChild(lab);
    if (imp.text) box.appendChild(el('p', 'fine', imp.text)).id = 'importNote';
    if (imp.err) box.appendChild(el('p', 'fine web-err', imp.err));
  }
  function say(t) { imp.text = t; var n = $('importNote'); if (n) n.textContent = t; else tools(); }
  async function runImport(file) {
    if (imp.busy) return;
    imp.busy = true; imp.err = ''; imp.text = '파일을 여는 중…'; tools();
    try {
      if (!window.JSZip) await loadScript('vendor/jszip.min.js');
      var zip = await window.JSZip.loadAsync(file);
      var man = JSON.parse(await zip.file('manifest.json').async('string'));
      if (!man || man.kind !== 'rolling-paper-data' || !Array.isArray(man.entries)) throw new Error('이 파일은 옮길 자료가 아니에요.');
      var photos = (man.photos || []).filter(isPhoto), done = 0, failed = [], lastErr = '', there = {};
      say('이미 올라간 사진을 살펴보는 중…');
      for (var c = 0; c < photos.length; c += 100) {          // 지난번에 올라간 사진은 다시 올리지 않는다
        var chk = await sb.storage.from('photos').createSignedUrls(photos.slice(c, c + 100), 60);
        (chk && chk.data || []).forEach(function (x) { if (x && x.path && !x.error && (x.signedUrl || x.signedURL)) there[x.path] = 1; });
      }
      var todo = photos.filter(function (p) { return !there[p]; }), skipped = photos.length - todo.length, next = 0, stop = false;
      async function worker() {
        while (next < todo.length && !stop) {
          var p = todo[next++], f = zip.file('photos/' + p);
          if (!f) { failed.push(p); continue; }
          var type = /\.png$/.test(p) ? 'image/png' : /\.webp$/.test(p) ? 'image/webp' : 'image/jpeg';
          var blob = new Blob([await f.async('arraybuffer')], { type: type });   // zip 에서 꺼낸 그림에는 종류가 없어서 붙여 준다
          var r = await sb.storage.from('photos').upload(p, blob, { contentType: type, cacheControl: '31536000', upsert: true });
          if (r.error && !/mime|type/i.test(String(r.error.message))) r = await sb.storage.from('photos').upload(p, blob, { contentType: type, cacheControl: '31536000', upsert: true });
          if (r.error) { failed.push(p); lastErr = String(r.error.message || ''); }
          done++;
          if (failed.length >= 6 && failed.length === done) stop = true;   // 처음부터 계속 막히면 178장을 다 기다리지 않는다
          say('사진 ' + (skipped + done) + '/' + photos.length + '장 올리는 중…');
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      if (stop) throw new Error('서버가 사진을 받지 않아요. 잠시 뒤 다시 골라 주세요.' + (lastErr ? ' (' + lastErr.slice(0, 80) + ')' : ''));
      if (failed.length) throw new Error('사진 ' + failed.length + '장을 올리지 못했어요. 다시 골라 주시면 남은 것만 이어서 올려요.');
      var hands = (man.hands || []).filter(function (n) { return /^[\w.-]+\.(json|woff2)$/.test(n); });
      for (var i = 0; i < hands.length; i++) {
        var hf = zip.file('hands/' + hands[i]);
        if (!hf) continue;
        say('필체 ' + (i + 1) + '/' + hands.length + ' 올리는 중…');
        var htype = /\.json$/.test(hands[i]) ? 'application/json' : 'font/woff2';
        var hr = await sb.storage.from('hands').upload(hands[i], new Blob([await hf.async('arraybuffer')], { type: htype }), { contentType: htype, cacheControl: '3600', upsert: true });
        if (hr.error) throw new Error('필체 파일을 올리지 못했어요. 다시 골라 주세요.');
      }
      for (var j = 0; j < man.entries.length; j += 20) {
        say('글 ' + Math.min(j + 20, man.entries.length) + '/' + man.entries.length + '편 넣는 중…');
        var ir = await sb.rpc('import_entries', { items: man.entries.slice(j, j + 20) });
        if (ir.error) throw new Error('글을 넣지 못했어요. 다시 골라 주세요.');
      }
      var dr = await sb.rpc('import_done');
      if (dr.error) throw new Error('마무리를 하지 못했어요. 다시 골라 주세요.');
      web.importOpen = false;
      await loadHands();
      if (current) await current.store.reload();
      imp.done = true;
      imp.text = '옛 자료를 다 옮겼어요. 글 ' + man.entries.length + '편, 사진 ' + photos.length + '장' + (hands.length ? ', 필체 ' + hands.filter(function (n) { return /\.woff2$/.test(n); }).length + '명' : '') + '.';
      if (RP.redraw) RP.redraw();
    } catch (e) {
      imp.err = e && e.message && /[가-힣]/.test(e.message) ? e.message : '옮기지 못했어요. 파일을 다시 골라 주세요.';
    }
    imp.busy = false;
    tools();
  }

  /* ---------- 10. 연결 ---------- */
  function openStore(session) {
    var uid = session.user.id;
    return q(sb.from('accounts').select('member_id,is_owner').eq('user_id', uid).maybeSingle()).then(function (acc) {
      if (!acc) {
        return sb.auth.signOut().catch(function () {}).then(function () {
          gate('이 링크는 더 이상 쓰이지 않아요. 주인에게 새 링크를 받아 주세요.');
          return waitForGate().then(openStore);
        });
      }
      ungate();
      web.me = acc.member_id;
      return loadHands().then(function () {
        var store = createStore(acc, uid);
        current = { store: store, acc: acc };
        try { web.gotRoom(createRoom(uid)); } catch (e) { web.gotRoom(null); }
        var sbtn = $('btnSettings');
        if (sbtn) sbtn.addEventListener('click', function () { setTimeout(tools, 0); });
        sb.auth.onAuthStateChange(function (ev) { if (ev === 'SIGNED_OUT') location.replace(location.pathname + location.search); });
        return store;
      });
    }, function (e) {
      gate(norm(e).code === 'unavailable' ? '인터넷 연결을 확인하고 새로 고침해 주세요.' : '들어가지 못했어요. 받은 링크를 다시 눌러 주세요.');
      return waitForGate().then(openStore);
    });
  }
  RP.supaConnect = function (cb) {
    var first = join ? signIn(join) : sb.auth.getSession().then(function (r) { return r && r.data ? r.data.session : null; }, function () { return null; });
    first.then(function (session) {
      if (session) return session;
      if (!join) gate('');
      return waitForGate();
    }).then(openStore).then(cb);
  };
})();
