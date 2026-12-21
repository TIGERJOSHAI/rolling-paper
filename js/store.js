/* 저장소
 *
 * 화면(app.js)은 글이 어디에 저장되는지 모른다. 아래 모양만 안다.
 *   store.mode       'db' (함께 쓰는 롤링페이퍼) | 'local' (이 기기에만 남는 미리보기)
 *   store.me         보는 사람의 id (없으면 null)
 *   store.isOwner    주인인지
 *   store.canWrite   true | false | null(모름: 써 보고 거절당하면 읽기 전용으로)
 *   store.canUpload  사진을 올릴 수 있는지
 *   store.claims     '나는 누구'를 계정에 묶을 수 있는지 (함께 쓰는 롤링페이퍼에서 보는 사람의 id 가 있을 때)
 *   store.start({ onMembers, onEntries, onBook, onClaims, onError })
 *        onMembers(changes, confirmed), onEntries(changes, confirmed), onClaims(changes, confirmed)
 *              changes: [{ type: 'added'|'modified'|'removed', id, data }]
 *        onBook(book, confirmed)
 *   store.watchLetters(uid, onChanges, onError) -> 그만 듣기   그 계정 자리에 쓴 글들
 *   store.claim(member) / unclaim(uid)                          나는 누구 (주인만 남의 것을 풀 수 있다)
 *   store.setMember(id, data) / removeMember(id)
 *   store.setEntry(id, data, uid) / patchEntry(id, part, uid) / removeEntry(id, uid)
 *   store.setBook(part)
 *   store.getInk(id, uid) / setInk(id, sheet, uid) / removeInk(id, uid)   손으로 쓴 한 장 (획 묶음)
 *        uid 를 주면 그 계정 자리(letters/<uid>/…), 주지 않으면 주인이 관리하는 자리(entries/, ink/)
 *   store.upload(blob) -> { id }  / removeAsset(id)           사진
 *   모두 Promise 를 돌려준다.
 *
 * 저장되는 곳:
 *   members/<친구 id>            { name, hand, order }
 *   entries/<해>_<친구 id>       그 해 그 친구의 글 한 편 (키보드 글, 사진 목록, 손글씨 장 수)
 *   ink/<해>_<친구 id>_<장 번호>  손으로 쓴 한 장의 획
 *   book/main                    { firstYear }
 *   claims/<계정 id>             { member, at }  이 계정이 고른 '나는 누구'. 본인만 쓰고, 주인이 풀어 줄 수 있다
 *   letters/<계정 id>/entries/<해>_<친구 id>, letters/<계정 id>/ink/…   그 계정이 쓴 자기 글 (본인만 쓴다)
 *   위 규칙은 artifact 의 db 규칙으로 막아 둔다: members·entries·ink·book·claims·letters 는 주인만,
 *   claims/<나>·letters/<나> 아래는 그 계정 본인도 쓸 수 있다.
 *
 * 웹앱(Supabase)은 js/supa.js 가 같은 모양의 저장소를 만든다 (store.single: 글이 한 곳에 있고, 누가 쓸 수 있는지는 서버가 지킨다).
 */
(function () {
  'use strict';
  var RP = (window.RP = window.RP || {});

  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* ---------- 이 기기에만 남는 미리보기 저장소 ---------- */
  RP.createLocalStore = function () {
    var KEY = 'rollingpaper.local.v2';
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { saved = null; }
    var data = saved && saved.members ? saved : clone(RP.SAMPLES || {});
    ['members', 'entries', 'ink', 'book'].forEach(function (k) { if (!data[k] || typeof data[k] !== 'object') data[k] = {}; });
    var cb = { members: function () {}, entries: function () {}, book: function () {} };
    function persist() {
      try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {}
    }
    function all(kind) {
      return Object.keys(data[kind]).map(function (id) { return { type: 'added', id: id, data: clone(data[kind][id]) }; });
    }
    function put(kind, id, value) {
      var had = Object.prototype.hasOwnProperty.call(data[kind], id);
      data[kind][id] = clone(value);
      persist();
      cb[kind]([{ type: had ? 'modified' : 'added', id: id, data: clone(value) }], true);
      return Promise.resolve();
    }
    function del(kind, id) {
      if (!Object.prototype.hasOwnProperty.call(data[kind], id)) return Promise.resolve();
      delete data[kind][id];
      persist();
      cb[kind]([{ type: 'removed', id: id, data: null }], true);
      return Promise.resolve();
    }
    return {
      mode: 'local', me: null, isOwner: true, canWrite: true, canUpload: false,
      claims: false,
      watchLetters: function () { return function () {}; },
      claim: function () { return Promise.reject({ code: 'not_granted', message: 'no accounts in preview' }); },
      unclaim: function () { return Promise.resolve(); },
      start: function (h) {
        cb.members = h.onMembers; cb.entries = h.onEntries; cb.book = h.onBook;
        if (h.onClaims) setTimeout(function () { h.onClaims([], true); }, 0);
        h.onBook(clone(data.book), true);
        h.onMembers(all('members'), true);
        h.onEntries(all('entries'), true);
      },
      setMember: function (id, v) { return put('members', id, v); },
      removeMember: function (id) { return del('members', id); },
      setEntry: function (id, v) { return put('entries', id, v); },
      patchEntry: function (id, part) {
        if (!data.entries[id]) return Promise.reject({ code: 'invalid_argument', message: 'no such entry' });
        return put('entries', id, Object.assign({}, data.entries[id], part));
      },
      removeEntry: function (id) { return del('entries', id); },
      setBook: function (part) {
        data.book = Object.assign({}, data.book, clone(part));
        persist();
        cb.book(clone(data.book), true);
        return Promise.resolve();
      },
      getInk: function (id) { return Promise.resolve(data.ink[id] ? clone(data.ink[id]) : null); },
      setInk: function (id, sheet) { data.ink[id] = clone(sheet); persist(); return Promise.resolve(); },
      removeInk: function (id) { delete data.ink[id]; persist(); return Promise.resolve(); },
      upload: function () { return Promise.reject({ code: 'not_granted', message: 'no uploads in preview' }); },
      removeAsset: function () { return Promise.resolve(); }
    };
  };

  /* ---------- 함께 쓰는 롤링페이퍼 (artifact db + assets) ----------
   * 화면은 구독(onSnapshot)이 알려 주는 대로만 그린다. 내가 올린 글도 구독으로 돌아온다.
   */
  RP.createDbStore = function (db, info, assets) {
    var queues = {};                 // 문서마다 한 번에 하나씩만 쓴다
    var book = {}, bookConfirmed = false;

    function attempt(fn) {
      return fn().catch(function (e) {
        if (e && (e.code === 'unavailable' || e.code === 'store_unavailable')) {
          return sleep(400 + Math.random() * 900).then(fn);         // 잠깐의 장애는 한 번만 다시
        }
        throw e;
      });
    }
    function enqueue(key, fn) {
      var prev = queues[key] || Promise.resolve();
      var run = prev.catch(function () {}).then(function () { return attempt(fn); });
      queues[key] = run;
      return run;
    }
    function watch(col, onChanges, onError) {
      var known = {};
      return col.onSnapshot(function (snap) {
        var out;
        if (typeof snap.docChanges === 'function') {
          out = snap.docChanges().map(function (ch) {
            return { type: ch.type, id: ch.doc.id, data: ch.type === 'removed' ? null : clone(ch.doc.data()) };
          });
        } else {                                  // 변경 목록을 주지 않으면 직접 비교한다
          var seen = {};
          out = [];
          snap.docs.forEach(function (d) {
            seen[d.id] = 1;
            out.push({ type: known[d.id] ? 'modified' : 'added', id: d.id, data: clone(d.data()) });
          });
          Object.keys(known).forEach(function (id) { if (!seen[id]) out.push({ type: 'removed', id: id, data: null }); });
          known = seen;
        }
        onChanges(out, !snap.metadata.fromCache);
      }, onError);
    }
    function entryPath(id, uid) { return (uid ? 'letters/' + uid + '/entries/' : 'entries/') + id; }
    function inkPath(id, uid) { return (uid ? 'letters/' + uid + '/ink/' : 'ink/') + id; }
    function docWrite(path, verb, value) {
      return enqueue(path, function () {
        var ref = db.doc(path);
        return verb === 'delete' ? ref.delete() : ref[verb](clone(value));
      });
    }

    return {
      mode: 'db', me: info.me, isOwner: info.isOwner, canWrite: info.canWrite, canUpload: !!assets, claims: !!info.me,
      start: function (h) {
        try {
          watch(db.collection('members'), h.onMembers, h.onError);
          watch(db.collection('entries'), h.onEntries, h.onError);
          if (h.onClaims) {
            if (info.me) watch(db.collection('claims'), h.onClaims, h.onError);
            else setTimeout(function () { h.onClaims([], true); }, 0);
          }
          db.doc('book/main').onSnapshot(function (snap) {
            if (snap.exists) book = clone(snap.data());
            if (!snap.metadata.fromCache) bookConfirmed = true;
            h.onBook(clone(book), !snap.metadata.fromCache);
          }, h.onError);
        } catch (e) { h.onError(e); }
      },
      setMember: function (id, v) { return docWrite('members/' + id, 'set', v); },
      removeMember: function (id) { return docWrite('members/' + id, 'delete'); },
      watchLetters: function (uid, onChanges, onError) {
        try { return watch(db.collection('letters/' + uid + '/entries'), onChanges, onError) || function () {}; }
        catch (e) { if (onError) onError(e); return function () {}; }
      },
      claim: function (member) {
        if (!info.me) return Promise.reject({ code: 'not_granted', message: 'no viewer id' });
        return docWrite('claims/' + info.me, 'set', { member: member, at: Date.now() });
      },
      unclaim: function (uid) { return docWrite('claims/' + uid, 'delete'); },
      setEntry: function (id, v, uid) { return docWrite(entryPath(id, uid), 'set', v); },
      patchEntry: function (id, part, uid) { return docWrite(entryPath(id, uid), 'update', part); },
      removeEntry: function (id, uid) { return docWrite(entryPath(id, uid), 'delete'); },
      setBook: function (part) {
        // 저장된 설정을 확실히 읽기 전에는 덮어쓰지 않는다.
        if (!bookConfirmed) return Promise.reject({ code: 'not_ready', message: 'book not loaded yet' });
        return docWrite('book/main', 'set', Object.assign({}, book, clone(part)));
      },
      getInk: function (id, uid) {
        return db.doc(inkPath(id, uid)).get().then(function (snap) { return snap.exists ? clone(snap.data()) : null; });
      },
      setInk: function (id, sheet, uid) { return docWrite(inkPath(id, uid), 'set', sheet); },
      removeInk: function (id, uid) { return docWrite(inkPath(id, uid), 'delete'); },
      upload: function (blob) {
        if (!assets) return Promise.reject({ code: 'not_granted', message: 'uploads are for editors' });
        return attempt(function () { return assets.upload(blob, { type: blob.type || 'image/jpeg' }); })
          .then(function (r) { return { id: r.id }; });
      },
      removeAsset: function (id) {
        if (!assets || !id) return Promise.resolve();
        return assets.delete(id).catch(function () {});       // 못 지워도 글 저장은 끝난 일이다
      }
    };
  };

  /* ---------- 어느 저장소를 쓸지 정한다 ----------
   * claude.use 가 없거나 db 를 주지 않으면 미리보기 저장소로 연다.
   * 대답이 늦을 수 있으니 화면은 먼저 그려 두고, 정해지면 cb(store) 를 부른다.
   */
  RP.connect = function (cb) {
    if (RP.supaConnect) { RP.supaConnect(cb); return; }       // 웹앱: Supabase (js/supa.js)
    var c = window.claude;
    if (!c || typeof c.use !== 'function') { cb(RP.createLocalStore()); return; }
    function safe(name) {
      try { return Promise.resolve(c.use(name)).catch(function () { return null; }); }
      catch (e) { return Promise.resolve(null); }
    }
    Promise.all([safe('db'), safe('user'), safe('assets')]).then(function (got) {
      var db = got[0], user = got[1], assets = got[2];
      if (!db) { cb(RP.createLocalStore()); return; }
      var info = { me: null, isOwner: false, canWrite: null };
      if (!user) { cb(RP.createDbStore(db, info, assets)); return; }
      function ask(fn) {                       // 어떤 질문이 실패해도 롤링페이퍼는 열린다
        try { return Promise.resolve(fn()).catch(function () { return undefined; }); }
        catch (e) { return Promise.resolve(undefined); }
      }
      Promise.all([
        ask(function () { return user.id(); }),
        ask(function () { return user.isOwner(); }),
        ask(function () { return user.can('data.write'); })
      ]).then(function (v) {
        info.me = typeof v[0] === 'string' ? v[0] : null;
        info.isOwner = v[1] === true;
        info.canWrite = v[2] === true || v[2] === false ? v[2] : null;
        cb(RP.createDbStore(db, info, assets));
      });
    });
  };
})();
