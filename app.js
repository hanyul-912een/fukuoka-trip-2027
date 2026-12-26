(function(){
  // ---------------------------------------------------------------------
  // SHARED DATA (db capability): everyone who signs in and is invited as a
  // collaborator on this page sees the same live data for the lists below
  // (itinerary add-ons, stay/transport logs, reservations, expenses,
  // packing, references). If the db capability isn't available yet (still
  // resolving, viewer not signed in, or not granted), each list falls back
  // to this browser's old localStorage copy so the page still works —
  // just without live sharing — and syncs up automatically once db answers.
  // ---------------------------------------------------------------------
  var CLAUDE_DB = undefined;   // undefined = still resolving, null = unavailable

  // Small always-visible status pill so a silent failure can't hide: shows
  // whether shared sync is on, off (this device only), or a write just failed.
  var syncPillEl = null;
  function setSyncStatus(){ /* no on-screen sync indicator */ }
  function reportSyncError(where, e){
    var msg = '';
    try { msg = (e && (e.code ? e.code + ': ' : '') + (e.message || e)) || String(e); } catch(x){ msg = 'unknown'; }
    try { console.error('[sync] ' + where, e); } catch(x){}
    setSyncStatus('공유 저장 실패 (' + where + '): ' + String(msg).slice(0, 140), 'err');
  }
  // The shared store sometimes answers "temporarily unavailable; retry later".
  // Retry such calls with growing pauses before ever showing an error.
  function isTransient(e){
    var m = ''; try { m = String((e && (e.code || '')) + ' ' + (e && e.message || e)).toLowerCase(); } catch(x){}
    return m.indexOf('unavailable') >= 0 || m.indexOf('retry') >= 0 || m.indexOf('deadline') >= 0 || m.indexOf('timeout') >= 0;
  }
  function withRetry(fn, tries){
    tries = tries || 6;
    return new Promise(function(resolve, reject){
      var n = 0;
      (function attempt(){
        var p; try { p = Promise.resolve(fn()); } catch(e){ p = Promise.reject(e); }
        p.then(resolve, function(e){
          n++;
          if (n < tries && isTransient(e)) setTimeout(attempt, Math.min(1000 * n * n, 15000));
          else reject(e);
        });
      })();
    });
  }
  // Live subscription that re-subscribes (with a pause) if the store hiccups.
  function subscribeLive(ref, onData, label){
    var fails = 0;
    (function start(){
      var unsub = null;
      try {
        unsub = ref.onSnapshot(function(snap){ fails = 0; onData(snap); }, function(e){
          try { if (typeof unsub === 'function') unsub(); } catch(x){}
          fails++;
          if (isTransient(e) && fails <= 20) setTimeout(start, Math.min(2000 * fails, 20000));
          else reportSyncError(label, e);
        });
      } catch(e){ reportSyncError(label, e); }
    })();
  }

  var dbReady = (typeof claude !== 'undefined' && claude && claude.use)
    ? claude.use('db').then(function(d){
        CLAUDE_DB = d || null;
        if (CLAUDE_DB) setSyncStatus('공유 켜짐 · 모두에게 동기화', 'on');
        else setSyncStatus('공유 꺼짐 · 이 기기에만 저장 (로그인/권한 확인)', 'off');
        return CLAUDE_DB;
      }).catch(function(e){ CLAUDE_DB = null; reportSyncError('연결', e); return null; })
    : Promise.resolve(null).then(function(){
        CLAUDE_DB = null;
        setSyncStatus('공유 꺼짐 · 이 기기에만 저장 (공유 기능 없음)', 'off');
        return null;
      });

  // Subscribes a render callback to a shared collection. Calls back right away
  // with whatever is in localStorage (instant first paint), then again live
  // every time the shared data changes, once db resolves. On first successful
  // db connection it also pushes any pre-existing local-only rows into the
  // shared collection (one-time per browser) so nobody's old entries vanish.
  function syncList(path, localKey, onChange){
    function localRows(){
      try { return JSON.parse(localStorage.getItem(localKey) || '[]'); } catch(e){ return []; }
    }
    onChange(localRows());
    dbReady.then(function(db){
      if (!db) return; // stayed local-only; already rendered above
      var col = db.collection(path);
      var local = localRows();
      if (local.length) {
        local.forEach(function(item){
          var id = (item && item.id) ? item.id : (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
          var copy = {}; Object.keys(item).forEach(function(k){ if (k !== 'id') copy[k] = item[k]; });
          withRetry(function(){ return col.doc(id).set(copy); }).catch(function(e){ reportSyncError('옮기기', e); });
        });
        try { localStorage.removeItem(localKey); } catch(e){}
      }
      subscribeLive(col, function(snap){
        var items = (snap.docs || []).map(function(d){
          var data = d.data() || {};
          var out = { id: d.id };
          Object.keys(data).forEach(function(k){ out[k] = data[k]; });
          return out;
        });
        onChange(items);
      }, '실시간 읽기');
    });
  }

  // Writes one row (add or edit). Falls back to a plain localStorage
  // read-modify-write when db isn't available, calling onChange itself
  // since there's no live subscription to do it in that case.
  function writeItem(path, localKey, id, data, onChange){
    if (CLAUDE_DB) {
      var copy = {}; Object.keys(data).forEach(function(k){ if (k !== 'id') copy[k] = data[k]; });
      withRetry(function(){ return CLAUDE_DB.collection(path).doc(id).set(copy); }).then(function(){ setSyncStatus('', 'on'); }).catch(function(e){ reportSyncError('저장', e); });
      return;
    }
    var list; try { list = JSON.parse(localStorage.getItem(localKey) || '[]'); } catch(e){ list = []; }
    var entry = { id: id }; Object.keys(data).forEach(function(k){ entry[k] = data[k]; });
    var found = false;
    list = list.map(function(x){ if (x.id === id) { found = true; return entry; } return x; });
    if (!found) list.push(entry);
    try { localStorage.setItem(localKey, JSON.stringify(list)); } catch(e){}
    if (onChange) onChange(list);
  }

  function deleteItem(path, localKey, id, onChange){
    if (CLAUDE_DB) {
      withRetry(function(){ return CLAUDE_DB.collection(path).doc(id).delete(); }).catch(function(e){ reportSyncError('삭제', e); });
      return;
    }
    var list; try { list = JSON.parse(localStorage.getItem(localKey) || '[]'); } catch(e){ list = []; }
    list = list.filter(function(x){ return x.id !== id; });
    try { localStorage.setItem(localKey, JSON.stringify(list)); } catch(e){}
    if (onChange) onChange(list);
  }

  // Same idea as above, but for state that's one whole shared blob rather than
  // a list of independent rows (packing categories, the transit-note map) —
  // path needs an even segment count, e.g. "meta/packingCats", since that
  // names a single document rather than a collection.
  function syncDoc(path, localKey, defaultValue, onChange){
    function localVal(){
      try { var raw = localStorage.getItem(localKey); return raw === null ? defaultValue : JSON.parse(raw); } catch(e){ return defaultValue; }
    }
    onChange(localVal());
    dbReady.then(function(db){
      if (!db) return;
      var ref = db.doc(path);
      withRetry(function(){ return ref.get(); }).then(function(snap){
        if (!snap || !snap.exists) {
          var raw = localStorage.getItem(localKey);
          if (raw !== null) {
            try { var v = JSON.parse(raw); withRetry(function(){ return ref.set(v); }).catch(function(e){ reportSyncError('옮기기', e); }); } catch(e){}
            try { localStorage.removeItem(localKey); } catch(e){}
          }
        }
      }).catch(function(e){ reportSyncError('읽기', e); });
      subscribeLive(ref, function(snap){
        if (snap && snap.exists) onChange(snap.data());
      }, '실시간 읽기');
    });
  }
  function writeDoc(path, localKey, value, onChange){
    if (CLAUDE_DB) { withRetry(function(){ return CLAUDE_DB.doc(path).set(value); }).then(function(){ setSyncStatus('', 'on'); }).catch(function(e){ reportSyncError('저장', e); }); return; }
    try { localStorage.setItem(localKey, JSON.stringify(value)); } catch(e){}
    if (onChange) onChange(value);
  }

  // minimalist line-icon set (Feather-style), single-color via currentColor
  var ICONS = {
    onsen:   '<path d="M4 15c2-2 4 2 8 0s6 2 8 0"/><path d="M4 20c2-2 4 2 8 0s6 2 8 0"/><path d="M8 3c-1 2 1 3 0 6"/><path d="M12 3c-1 2 1 3 0 6"/><path d="M16 3c-1 2 1 3 0 6"/>',
    plane:   '<path d="M22 2L11 13"/><path d="M22 2L15 22l-4-9-9-4 20-7z"/>',
    bed:     '<path d="M3 18v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M13 12h4a2 2 0 0 1 2 2v4"/><path d="M3 18h18"/><circle cx="7" cy="9" r="1.4"/>',
    lantern: '<rect x="7" y="5" width="10" height="12" rx="5"/><path d="M12 2v3"/><path d="M12 17v3"/><path d="M9 21h6"/>',
    pine:    '<path d="M12 2L6.5 10h3L5 16h4v6h6v-6h4l-4.5-6h3z"/>',
    castle:  '<path d="M12 2L2 9h20z"/><path d="M4 22V11"/><path d="M8 22V11"/><path d="M12 22V11"/><path d="M16 22V11"/><path d="M20 22V11"/><path d="M3 22h18"/>',
    bowl:    '<path d="M3 11h18"/><path d="M4 11a8 8 0 0 0 16 0"/><path d="M9 8c0-1.2 1.3-2 3-2s3 .8 3 2"/>',
    bag:     '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
    pot:     '<path d="M4 10h16"/><path d="M5 10v4a7 7 0 0 0 14 0v-4"/><path d="M2 9.5h2"/><path d="M20 9.5h2"/><path d="M12 10V7"/>',
    torii:   '<path d="M4 6.5c0-.8.5-1.5 1.5-1.5h13c1 0 1.5.7 1.5 1.5"/><path d="M3 9h18"/><path d="M7 9v11"/><path d="M17 9v11"/>',
    dango:   '<circle cx="12" cy="6" r="2.3"/><circle cx="12" cy="12" r="2.3"/><circle cx="12" cy="18" r="2.3"/><path d="M12 3.7v2M12 9.7v2M12 15.7v2"/>',
    dumpling:'<path d="M3 14a9 5 0 0 1 18 0"/><path d="M3 14c0 3 4 5 9 5s9-2 9-5"/>',
    luggage: '<rect x="2" y="7" width="20" height="14" rx="2.5"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M2 13h20"/>',
    coffee:  '<path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4z"/><path d="M6 2v2"/><path d="M10 2v2"/><path d="M14 2v2"/>',
    train:   '<rect x="4" y="3" width="16" height="13" rx="3"/><path d="M4 11h16"/><circle cx="8.5" cy="16.5" r="1"/><circle cx="15.5" cy="16.5" r="1"/><path d="M8 21l-2 2"/><path d="M16 21l2 2"/>',
    fish:    '<path d="M2 12s4-6 11-6 9 6 9 6-2 6-9 6-11-6-11-6z"/><circle cx="16.5" cy="10" r="1"/><path d="M2 12l-2.5-3"/><path d="M2 12l-2.5 3"/>',
    ticket:  '<path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M13 8v8"/>',
    pin:     '<path d="M21 10c0 6-9 13-9 13s-9-7-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
    arrow:   '<path d="M12 5v14"/><path d="M18 13l-6 6-6-6"/>',
    drag:    '<circle cx="9" cy="6" r="1.3"/><circle cx="15" cy="6" r="1.3"/><circle cx="9" cy="12" r="1.3"/><circle cx="15" cy="12" r="1.3"/><circle cx="9" cy="18" r="1.3"/><circle cx="15" cy="18" r="1.3"/>',
    car:     '<path d="M3 13l1.5-5A2 2 0 0 1 6.4 7h11.2a2 2 0 0 1 1.9 1.4L21 13"/><path d="M3 13h18v5a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-1H6v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><circle cx="7.5" cy="16.5" r="1.3"/><circle cx="16.5" cy="16.5" r="1.3"/>',
    bus:     '<rect x="4" y="3" width="16" height="14" rx="2.5"/><path d="M4 11h16"/><path d="M8 3v8"/><path d="M16 3v8"/><circle cx="7.5" cy="19" r="1.3"/><circle cx="16.5" cy="19" r="1.3"/>',
    walk:    '<circle cx="13" cy="4" r="1.8"/><path d="M10 22l1.5-7-3-2 1-5 4-2 3 3 3 1"/><path d="M9.5 13l-3.5 2.5"/><path d="M12.5 15.5l2 6.5"/>',
    ferry:   '<path d="M4 15l-2 4h20l-2-4"/><path d="M5 15V8l7-3 7 3v7"/><path d="M12 5v10"/>'
  };
  function icon(name){ return '<svg class="ico" viewBox="0 0 24 24">'+(ICONS[name]||ICONS.bag)+'</svg>'; }

  // "다음 일정" live auto-banner — figures out what's coming up next purely from
  // the current time, so nobody has to manually mark "we're here now". Lives at
  // module scope (not inside renderTrip) so a cheap interval can refresh it
  // without re-rendering the whole page and disturbing whatever else is open.
  var ITIN_CATS_NU = {
    food: { label:'밥집', icon:'bowl' }, cafe: { label:'카페', icon:'coffee' },
    spot: { label:'관광지', icon:'torii' }, move: { label:'이동/집결', icon:'bus' }, etc: { label:'기타', icon:'bag' }
  };
  var ITIN_KEY = 'fukuoka-trip-itinerary-custom';
  var TRANSIT_KEY = 'fukuoka-trip-itinerary-transit';
  // Live, shared (db-backed when available) copies of the itinerary add-ons and
  // transit notes, kept current by the subscriptions set up near the bottom of
  // this file. currentTrip / refreshItinFromLive are filled in by renderTrip so
  // a live update from any viewer can re-render the right day lists.
  var itinCustomLive = [];
  var transitNotesLive = {};
  var packingCatsLive = null;
  var expensesLive = [];
  var resLive = [];
  var transLive = [];
  var stayLive = [];
  var refsLive = [];
  // All the *Live vars above are declared here, at module scope, rather than
  // down inside each section — the home dashboard (rendered first, in
  // renderTrip) summarizes several of them (packing %, expense totals, etc.)
  // before those sections' own code would otherwise run, and with `var`
  // hoisting only the declaration (not the assignment) comes early: reading
  // one too soon would get `undefined` instead of its real starting value.
  var currentTrip = null;
  var refreshItinFromLive = function(){};
  function onItinChange(list){ itinCustomLive = list; refreshItinFromLive(); if (currentTrip) renderNextUp(currentTrip); }
  function onTransitChange(obj){ transitNotesLive = obj || {}; refreshItinFromLive(); }
  function loadItinCustomNU(){ return itinCustomLive; }

  // Shared notes under each itinerary stop. Keyed by the stop's name (or id, for
  // stops people added), so changing a stop's time or day keeps its notes.
  // Updates repaint only the notes, so a half-typed note is never wiped.
  var NOTES_KEY = 'fukuoka-trip-stop-notes';
  var stopNotesLive = [];
  var noteDrafts = {}; // stop key -> { text, editId } while its form is open
  function stopNoteKey(it){ return it.seeded ? 's:' + it.name : 'c:' + it.id; }
  function onNotesChange(list){
    stopNotesLive = list;
    document.querySelectorAll('.sn-box').forEach(paintNotes);
  }
  function noteWhen(ts){
    var d = new Date(ts);
    return isNaN(d) ? '' : (d.getMonth()+1) + '/' + d.getDate() + ' ' + ('0'+d.getHours()).slice(-2) + ':' + ('0'+d.getMinutes()).slice(-2);
  }
  function fillNoteText(el, text){
    String(text || '').split(/(https?:\/\/[^\s]+)/g).forEach(function(part){
      if (/^https?:\/\//.test(part)) {
        var a = document.createElement('a');
        a.href = part; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = part;
        el.appendChild(a);
      } else el.appendChild(document.createTextNode(part));
    });
  }
  function noteBtn(cls, label, onClick){
    var b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }
  function paintNotes(box){
    var key = box.dataset.key, listEl = box.querySelector('.sn-list');
    var notes = stopNotesLive.filter(function(n){ return n.stop === key; })
      .sort(function(a,b){ return (a.at||0) - (b.at||0); });
    listEl.innerHTML = '';
    notes.forEach(function(n){
      var row = document.createElement('div'); row.className = 'sn-item';
      var tx = document.createElement('div'); tx.className = 'sn-text'; fillNoteText(tx, n.text);
      var meta = document.createElement('div'); meta.className = 'sn-meta';
      var who = document.createElement('span');
      who.textContent = (n.by ? n.by + ' · ' : '') + noteWhen(n.at) + (n.edited ? ' · 수정됨' : '');
      meta.appendChild(who);
      meta.appendChild(noteBtn('sn-act', '수정', function(){ openNoteForm(box, { text: n.text, editId: n.id }); }));
      var armed = false;
      var del = noteBtn('sn-act', '삭제', function(){
        if (!armed) {
          armed = true; del.textContent = '정말 삭제?'; del.classList.add('warn');
          setTimeout(function(){ armed = false; del.textContent = '삭제'; del.classList.remove('warn'); }, 3000);
          return;
        }
        deleteItem('stopNotes', NOTES_KEY, n.id, onNotesChange);
      });
      meta.appendChild(del);
      row.appendChild(tx); row.appendChild(meta); listEl.appendChild(row);
    });
    box.querySelector('.sn-open').textContent = notes.length ? '+ 메모 더 쓰기' : '+ 메모 추가';
  }
  function closeNoteForm(box){
    delete noteDrafts[box.dataset.key];
    box.querySelector('.sn-form').innerHTML = '';
    box.querySelector('.sn-open').style.display = '';
  }
  function openNoteForm(box, draft, quiet){
    var key = box.dataset.key, wrap = box.querySelector('.sn-form');
    noteDrafts[key] = draft;
    box.querySelector('.sn-open').style.display = 'none';
    wrap.innerHTML =
      '<form><textarea rows="3" maxlength="1000" aria-label="메모" placeholder="예: 19:00 3명 예약 완료, 지민 이름으로"></textarea>'+
      '<input type="text" maxlength="20" aria-label="쓴 사람" placeholder="쓴 사람 (선택)">'+
      '<p class="sn-tip">예약번호나 카드번호는 적지 마세요. 링크를 아는 사람은 모두 볼 수 있어요.</p>'+
      '<div class="sn-btns"><button type="button" class="sn-cancel">취소</button><button type="submit" class="sn-save">저장</button></div></form>';
    var ta = wrap.querySelector('textarea'), by = wrap.querySelector('input');
    ta.value = draft.text || '';
    var orig = draft.editId ? stopNotesLive.filter(function(n){ return n.id === draft.editId; })[0] : null;
    try { by.value = orig ? (orig.by || '') : (localStorage.getItem('trip-note-name') || ''); } catch(e){}
    if (draft.by !== undefined) by.value = draft.by;
    ta.addEventListener('input', function(){ draft.text = ta.value; });
    by.addEventListener('input', function(){ draft.by = by.value; });
    wrap.querySelector('.sn-cancel').addEventListener('click', function(){ closeNoteForm(box); });
    wrap.querySelector('form').addEventListener('submit', function(e){
      e.preventDefault();
      var text = ta.value.trim(), name = by.value.trim();
      if (!text) { ta.focus(); return; }
      if (!orig) { try { localStorage.setItem('trip-note-name', name); } catch(err){} }
      var id = draft.editId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
      var entry = { stop: key, text: text, by: name, at: orig ? orig.at : Date.now() };
      if (orig) entry.edited = true;
      closeNoteForm(box);
      writeItem('stopNotes', NOTES_KEY, id, entry, onNotesChange);
    });
    if (!quiet) ta.focus();
  }
  // Optional collapsible list of shops inside one stop (stop.shops = [{name,loc,note,img}]).
  // Open state is remembered so a live re-render doesn't fold it back.
  var shopsOpen = {};
  function mountShops(card, it){
    if (!it.shops || !it.shops.length) return;
    var d = document.createElement('details'); d.className = 'ss-box';
    d.open = !!shopsOpen[it.name];
    d.addEventListener('toggle', function(){ shopsOpen[it.name] = d.open; });
    d.innerHTML = '<summary><span>매장 '+it.shops.length+'곳 보기</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></summary><ol class="ss-list"></ol>';
    var ol = d.querySelector('ol');
    it.shops.forEach(function(s){
      var li = document.createElement('li');
      if (s.img) {
        var im = document.createElement('img'); im.src = s.img; im.alt = ''; im.loading = 'lazy'; im.referrerPolicy = 'no-referrer';
        im.onerror = function(){ im.remove(); };
        li.appendChild(im);
      }
      var tx = document.createElement('div'), b = document.createElement('b'), p = document.createElement('p'), a = document.createElement('a');
      b.textContent = s.name; p.textContent = s.note || '';
      a.href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(s.loc || s.name);
      a.target = '_blank'; a.rel = 'noopener'; a.textContent = '구글맵 ↗';
      tx.appendChild(b); tx.appendChild(p); tx.appendChild(a); li.appendChild(tx); ol.appendChild(li);
    });
    card.appendChild(d);
  }
  function mountNotes(card, it){
    var box = document.createElement('div');
    box.className = 'sn-box'; box.dataset.key = stopNoteKey(it);
    box.innerHTML = '<div class="sn-list"></div><div class="sn-form"></div>';
    box.appendChild(noteBtn('sn-open', '+ 메모 추가', function(){ openNoteForm(box, { text: '' }); }));
    card.appendChild(box);
    paintNotes(box);
    if (noteDrafts[box.dataset.key]) openNoteForm(box, noteDrafts[box.dataset.key], true);
  }
  function stopDateTimeNU(trip, dayIdx, timeStr){
    var d = new Date(trip.targetDate + 'T00:00:00');
    d.setDate(d.getDate() + dayIdx);
    var parts = (timeStr||'').split(':');
    if (parts.length < 2 || isNaN(parseInt(parts[0],10))) return null;
    d.setHours(parseInt(parts[0],10), parseInt(parts[1],10), 0, 0);
    return d;
  }
  function flattenAllStopsNU(trip){
    var custom = loadItinCustomNU();
    var out = [];
    trip.days.forEach(function(day, dayIdx){
      day.stops.forEach(function(s){
        var dt = stopDateTimeNU(trip, dayIdx, s.time);
        if (dt) out.push({ dayIdx:dayIdx, dt:dt, icon:s.icon, name:s.name, note:s.note });
      });
      custom.filter(function(c){ return c.dayIdx === dayIdx; }).forEach(function(c){
        var dt = stopDateTimeNU(trip, dayIdx, c.time);
        if (dt) out.push({ dayIdx:dayIdx, dt:dt, icon:(ITIN_CATS_NU[c.cat]||ITIN_CATS_NU.etc).icon, name:c.name, note:c.memo });
      });
    });
    out.sort(function(a,b){ return a.dt - b.dt; });
    return out;
  }
  function relTimeKR(now, dt){
    var mins = Math.round((dt - now) / 60000);
    if (Math.abs(mins) < 1) return '지금';
    if (mins > 0) {
      if (mins < 60) return mins + '분 후';
      var hrs = Math.round(mins/60);
      return hrs < 48 ? hrs + '시간 후' : Math.round(hrs/24) + '일 후';
    }
    var amins = -mins;
    if (amins < 60) return amins + '분 전';
    var ahrs = Math.round(amins/60);
    return ahrs < 48 ? ahrs + '시간 전' : Math.round(ahrs/24) + '일 전';
  }
  function renderNextUp(trip){
    var el = document.getElementById('homeNextUp');
    if (!el) return;
    var all = flattenAllStopsNU(trip);
    var now = new Date();
    if (all.length === 0) {
      el.innerHTML = '';
      return;
    }
    var next = all.find(function(s){ return s.dt >= now; });
    var prev = all.slice().reverse().find(function(s){ return s.dt < now; });
    // if the last-passed stop was within 3 hours, treat it as "happening now"
    var showing = (prev && (now - prev.dt) < 3*3600000 && (!next || (next.dt - now) > 20*60000)) ? prev : next;
    var label = showing === prev ? '지금 일정' : '다음 일정';
    if (!showing) {
      el.innerHTML = '<div style="display:flex;align-items:center;gap:8px;padding:11px 14px;background:var(--accent-soft);border-radius:14px;margin-bottom:10px;color:var(--ink-soft);font-size:12.5px;font-weight:700;">여행 일정이 모두 끝났어요</div>';
      return;
    }
    el.innerHTML =
      '<div style="display:flex;align-items:center;gap:10px;padding:11px 14px;background:var(--accent-soft);border-radius:14px;margin-bottom:10px;cursor:pointer;" data-nu-goto="'+showing.dayIdx+'">'+
        '<div style="width:30px;height:30px;border-radius:50%;background:var(--accent);color:var(--accent-ink);display:flex;align-items:center;justify-content:center;flex-shrink:0;">'+icon(showing.icon)+'</div>'+
        '<div style="min-width:0;">'+
          '<div style="font-size:10.5px;font-weight:800;color:var(--accent);text-transform:uppercase;letter-spacing:.02em;">'+label+' · '+relTimeKR(now, showing.dt)+'</div>'+
          '<div style="font-size:13.5px;font-weight:700;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+showing.name+' · '+(showing.dt.getHours()+'').padStart(2,'0')+':'+(showing.dt.getMinutes()+'').padStart(2,'0')+'</div>'+
        '</div>'+
      '</div>';
    var goEl = el.querySelector('[data-nu-goto]');
    if (goEl) goEl.addEventListener('click', function(){ gotoPanel('itinerary', parseInt(goEl.dataset.nuGoto, 10)); });
  }

  // Trip data model — add a new object here later to extend to multi-trip
var TRIPS = window.__BOOT.trips;
  var picker = document.getElementById('tripPicker');
  TRIPS.forEach(function(t){
    var o = document.createElement('option');
    o.value = t.id; o.textContent = t.label;
    picker.appendChild(o);
  });

  function renderTrip(trip){
    currentTrip = trip;
    document.getElementById('tripDates').textContent = trip.dates;
    var heroTitleEl = document.getElementById('heroTitle');
    if (heroTitleEl) heroTitleEl.textContent = trip.heroTitle || (window.__BOOT.ui||{}).heroTitle || '';
    var target = new Date(trip.targetDate + 'T00:00:00');
    var today = new Date(); today.setHours(0,0,0,0);
    var diff = Math.round((target - today) / 86400000);
    var chip = document.getElementById('ddayChip');
    chip.textContent = diff > 0 ? ('D-' + diff) : (diff === 0 ? 'D-DAY' : '다녀온 여행');

    // itinerary — timeline layout: left rail (time + connecting line), card on the right.
    // Seeded stops (flights) are read-only; user-added stops carry a category tag,
    // a "다녀옴" checkbox for quick confirmation, and a delete button.
    // Custom stops and transit notes are shared (db-backed) — see itinCustomLive /
    // transitNotesLive and the subscriptions set up near the bottom of this file.
    var ITIN_CATS = {
      food: { label:'밥집', icon:'bowl' },
      cafe: { label:'카페', icon:'coffee' },
      spot: { label:'관광지', icon:'torii' },
      move: { label:'이동/집결', icon:'bus' },
      etc:  { label:'기타', icon:'bag' }
    };
    function itinItemKey(it){ return (it.time||'') + '|' + it.name; }

    function mergedStops(dayIdx, day){
      var seeded = day.stops.map(function(s){
        return { seeded:true, time:s.time||'', icon:s.icon, name:s.name, note:s.note, on:s.on, loc:s.loc, move:s.move, arrive:s.arrive, shops:s.shops };
      });
      var custom = itinCustomLive.filter(function(c){ return c.dayIdx === dayIdx; }).map(function(c){
        var cat = ITIN_CATS[c.cat] || ITIN_CATS.etc;
        return { seeded:false, id:c.id, time:c.time||'', icon:cat.icon, cat:c.cat, catLabel:cat.label, name:c.name, loc:c.loc, note:c.memo };
      });
      return seeded.concat(custom).sort(function(a,b){ return (a.time||'').localeCompare(b.time||''); });
    }


    function thumbHtml(it){
      var imgs = (window.__BOOT && window.__BOOT.ui && window.__BOOT.ui.imgs) || {};
      var u = it.loc && imgs[it.loc];
      if (!u) return '';
      return '<img src="'+u+'" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" style="display:block;width:100%;height:132px;object-fit:cover;border-radius:12px;margin:10px 0 2px;background:var(--chip-bg);">';
    }
    var leafletP = null;
    function loadLeaflet(){
      if (window.L) return Promise.resolve();
      if (leafletP) return leafletP;
      leafletP = new Promise(function(res, rej){
        var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(l);
        var sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc);
      });
      return leafletP;
    }
    function buildRouteMap(box, pinStops){
      var coords = (window.__BOOT && window.__BOOT.ui && window.__BOOT.ui.coords) || {};
      var holder = { invalidateSize:function(){}, fitBounds:function(){}, __bounds:null };
      var gkey = window.__BOOT && window.__BOOT.ui && window.__BOOT.ui.gmapsKey;
      function embedFallback(){
        var qs = function(x){ return encodeURIComponent(x.loc); };
        var wps = pinStops.slice(1, -1).map(qs).join('%7C');
        var src = 'https://www.google.com/maps/embed/v1/directions?key=' + encodeURIComponent(gkey) +
          '&origin=' + qs(pinStops[0]) + '&destination=' + qs(pinStops[pinStops.length-1]) + (wps ? '&waypoints=' + wps : '') + '&language=ko&region=JP';
        box.innerHTML = '<iframe title="하루 동선 구글맵" src="' + src + '" loading="lazy" referrerpolicy="origin-when-cross-origin" allowfullscreen style="display:block;width:100%;height:340px;border:0;border-radius:12px;background:var(--chip-bg);"></iframe>';
      }
      if (gkey && pinStops.length >= 2) {
        box.innerHTML = '<div class="gm-canvas" style="height:340px;border-radius:12px;overflow:hidden;background:var(--chip-bg);display:flex;align-items:center;justify-content:center;color:var(--ink-soft);font-size:13px;">지도 불러오는 중…</div>'+
          '<div style="font-size:11px;color:var(--ink-soft);margin-top:6px;">번호 핀은 구글 검색 위치예요. 핀을 누르면 구글맵으로 열려요.</div>';
        var cv = box.querySelector('.gm-canvas');
        var gm = null;
        var loadGm = function(){
          if (window.google && google.maps && google.maps.Map) return Promise.resolve();
          if (window.__gmP) return window.__gmP;
          window.__gmP = new Promise(function(res, rej){
            window.__gmCb = res;
            window.gm_authFailure = function(){ rej(new Error('auth')); };
            var sc = document.createElement('script');
            sc.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(gkey) + '&callback=__gmCb&language=ko&region=JP&loading=async';
            sc.async = true; sc.onerror = rej; document.head.appendChild(sc);
          });
          return window.__gmP;
        };
        var cacheKey = 'gm-geo-v2';
        var cache = {}; try { cache = JSON.parse(localStorage.getItem(cacheKey) || '{}'); } catch(e){}
        var geocode = function(loc){
          var known = (window.__BOOT && window.__BOOT.ui && window.__BOOT.ui.coords) || {};
          if (known[loc]) return Promise.resolve(known[loc]);
          if (cache[loc]) return Promise.resolve(cache[loc]);
          return new google.maps.Geocoder().geocode({ address: loc, region: 'JP', bounds: { north:34.0, south:33.1, east:131.6, west:130.1 } }).then(function(r){
            var p = r.results && r.results[0] && r.results[0].geometry.location;
            if (!p) return null;
            var c = [p.lat(), p.lng()]; cache[loc] = c;
            try { localStorage.setItem(cacheKey, JSON.stringify(cache)); } catch(e){}
            return c;
          }).catch(function(){ return null; });
        };
        loadGm().then(function(){
          return Promise.all(pinStops.map(function(st){ return geocode(st.loc); }));
        }).then(function(cs){
          var pts = []; pinStops.forEach(function(st, i){ if (cs[i]) pts.push({ n:i+1, c:{ lat:cs[i][0], lng:cs[i][1] }, st:st }); });
          if (!pts.length) throw new Error('nogeo');
          cv.textContent = '';
          var map = new google.maps.Map(cv, { zoom:12, center:pts[0].c, disableDefaultUI:true, zoomControl:true, gestureHandling:'cooperative', clickableIcons:false });
          var bounds = new google.maps.LatLngBounds();
          new google.maps.Polyline({ path: pts.map(function(p){ return p.c; }), map:map, strokeColor:'#111113', strokeOpacity:0.75, strokeWeight:3, geodesic:true });
          var iw = new google.maps.InfoWindow();
          pts.forEach(function(p){
            bounds.extend(p.c);
            var mk = new google.maps.Marker({ position:p.c, map:map, label:{ text:String(p.n), color:'#fff', fontWeight:'800', fontSize:'13px' },
              icon:{ path: google.maps.SymbolPath.CIRCLE, scale:13, fillColor:'#111113', fillOpacity:1, strokeColor:'#fff', strokeWeight:2 } });
            mk.addListener('click', function(){
              var a = document.createElement('a'); a.href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.st.loc); a.target = '_blank'; a.rel = 'noopener';
              a.style.cssText = 'font:600 13px sans-serif;color:#2f5fd6;text-decoration:none;'; a.textContent = p.n + '. ' + p.st.name + ' · 구글맵 ↗';
              iw.setContent(a); iw.open({ map:map, anchor:mk });
            });
          });
          if (pts.length > 1) map.fitBounds(bounds, 40); else map.setZoom(15);
          holder.invalidateSize = function(){ google.maps.event.trigger(map, 'resize'); map.fitBounds(bounds, 40); };
          holder.fitBounds = function(){};
        }).catch(function(){ embedFallback(); });
        return holder;
      }
      box.innerHTML = '<div class="rm-canvas" style="height:300px;border-radius:12px;overflow:hidden;background:var(--chip-bg);"></div>'+
        '<div style="font-size:11px;color:var(--ink-soft);margin-top:6px;">핀 위치는 대략적이에요. 핀을 누르면 구글맵으로 정확한 위치를 열어요.</div>';
      loadLeaflet().then(function(){
        var pts = [];
        pinStops.forEach(function(st, i){ var c = coords[st.loc]; if (c) pts.push({n:i+1, c:c, st:st}); });
        if (!pts.length) { box.querySelector('.rm-canvas').textContent = '이 날은 표시할 위치 정보가 아직 없어요.'; return; }
        var map = L.map(box.querySelector('.rm-canvas'), { scrollWheelZoom:false });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom:19, attribution:'© OpenStreetMap' }).addTo(map);
        var latlngs = pts.map(function(p){ return p.c; });
        if (latlngs.length > 1) L.polyline(latlngs, { color:'#111113', weight:3, opacity:0.7, dashArray:'6 6' }).addTo(map);
        pts.forEach(function(p){
          var ic = L.divIcon({ className:'', iconSize:[26,26], iconAnchor:[13,13], html:'<div style="width:26px;height:26px;border-radius:50%;background:#111113;color:#fff;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;font:800 12px sans-serif;">'+p.n+'</div>' });
          var m = L.marker(p.c, { icon:ic }).addTo(map);
          var a = document.createElement('a'); a.href = 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(p.st.loc); a.target = '_blank'; a.rel = 'noopener'; a.textContent = p.n+'. '+p.st.name+' · 구글맵 ↗';
          m.bindPopup(a);
        });
        var b = L.latLngBounds(latlngs); map.__bounds = b;
        map.fitBounds(b, { padding:[24,24] });
        setTimeout(function(){ map.invalidateSize(); map.fitBounds(b, { padding:[24,24] }); }, 100);
        holder.invalidateSize = function(){ map.invalidateSize(); }; holder.fitBounds = function(bb,o){ map.fitBounds(bb,o); }; holder.__bounds = b;
      }).catch(function(){ box.querySelector('.rm-canvas').textContent = '지도를 불러오지 못했어요.'; });
      return holder;
    }
    function renderDayList(dayIdx, listEl, day){
      var items = mergedStops(dayIdx, day);
      listEl.innerHTML = '';
      if (items.length === 0) {
        var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin = '0';
        empty.textContent = '아직 등록된 일정이 없어요. 아래 버튼으로 추가해보세요.';
        listEl.appendChild(empty);
        return;
      }
      var pinOf = {}, pinStops = [];
      items.forEach(function(it, idx){ if (it.loc && it.loc.indexOf('공항') < 0 && pinStops.length < 12 && (!pinStops.length || pinStops[pinStops.length-1].loc !== it.loc)) { pinOf[idx] = String(pinStops.length+1); pinStops.push(it); } });
      if (pinStops.length >= 2) {
        var rc = document.createElement('div'); rc.className = 'route-card';
        var q = function(x){ return encodeURIComponent(x.loc); };
        var openUrl = 'https://www.google.com/maps/dir/'+pinStops.map(q).join('/');
        var dd = new Date(currentTrip.targetDate + 'T00:00:00'); dd.setDate(dd.getDate() + dayIdx);
        var wk2 = ['일','월','화','수','목','금','토'][dd.getDay()];
        rc.innerHTML = '<div class="route-sum"><div class="route-ic"><svg class="ico" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg></div>'+
          '<div class="route-tx"><strong>Day '+(dayIdx+1)+' · '+(dd.getMonth()+1)+'월 '+dd.getDate()+'일 ('+wk2+')</strong><span>하루 동선을 순서대로 확인해요</span></div>'+
          '<div class="route-cnt"><small>총 방문지</small><b>'+pinStops.length+'곳</b></div></div>'+
          '<div class="route-chips"><button type="button" class="route-map-toggle btn-soft">지도로 보기</button>'+
          '<a class="btn-soft dark" href="'+openUrl+'" target="_blank" rel="noopener">구글맵 열기 ↗</a></div>'+
          '<div class="route-map" style="display:none;"></div>';
        listEl.appendChild(rc);
        (function(){
          var btn = rc.querySelector('.route-map-toggle'), box = rc.querySelector('.route-map'), built = null;
          btn.addEventListener('click', function(){
            var show = box.style.display === 'none';
            box.style.display = show ? 'block' : 'none';
            btn.textContent = show ? '지도 닫기' : '지도로 보기';
            if (show) { if (!built) { built = buildRouteMap(box, pinStops); [150, 600, 1500].forEach(function(ms){ setTimeout(function(){ try { if (box.offsetWidth > 0 && built && built.__bounds) { built.invalidateSize(); built.fitBounds(built.__bounds, {padding:[24,24]}); } } catch(e){} }, ms); }); } else setTimeout(function(){ built.invalidateSize(); built.fitBounds(built.__bounds, {padding:[24,24]}); }, 50); }
          });
          btn.click();
          if (window.ResizeObserver) { try { new ResizeObserver(function(){ if (built && box.offsetWidth > 0) { built.invalidateSize(); if (built.__bounds) built.fitBounds(built.__bounds, {padding:[24,24]}); } }).observe(box); } catch(e){} }
        })();
      }
      items.forEach(function(it, idx){
        var row = document.createElement('div'); row.className = 'tl-row';
        var rmHtml = it.seeded ? '' :
          '<div class="card-actions"><button class="edit" title="수정">✎</button><button class="rm" title="삭제">×</button></div>';
        var tagHtml = it.catLabel ? '<span class="cat-tag">'+it.catLabel+'</span>' : '';
        var imgs = (window.__BOOT && window.__BOOT.ui && window.__BOOT.ui.imgs) || {};
        var imgHtml = (it.loc && imgs[it.loc]) ? '<img class="thumb" src="'+imgs[it.loc]+'" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
        var qLoc = it.loc ? encodeURIComponent(it.loc) : '';
        var locHtml = it.loc ?
          '<a class="loc-name" href="https://www.google.com/maps/search/?api=1&query='+qLoc+'" target="_blank" rel="noopener">'+icon('pin')+'<span>'+it.loc+'</span></a>' : '';
        var actHtml = it.loc ?
          '<div class="act-row"><button type="button" class="map-toggle btn-soft">지도 보기</button>'+
          '<a class="btn-soft dark" href="https://www.google.com/maps/search/?api=1&query='+qLoc+'" target="_blank" rel="noopener">구글맵 ↗</a></div>'+
          '<div class="map-embed" style="display:none;"></div>' : '';
        // between stops the hint lives in the connector below; only a day's last stop keeps it in the card
        var moveHtml = (it.move && idx === items.length - 1) ? '<div class="move-box"><svg viewBox="0 0 24 24"><path d="M7 7l10 10"/><path d="M17 8v9H8"/></svg><div><b>다음 이동</b>'+it.move+'</div></div>' : '';
        var noteHtml = it.note ? '<p class="note-txt">'+it.note+'</p>' : '';
        var bodyInner = imgHtml + locHtml + noteHtml + moveHtml + actHtml;
        row.innerHTML =
          '<div class="tl-rail"><div class="tl-time">'+(it.time||'–')+'</div><div class="tl-dot"></div><div class="tl-line"></div></div>'+
          '<div class="tl-card lcard">'+
            '<div class="lcard-top">'+
              '<div class="lcard-badge'+(it.on?' on':'')+'">'+icon(it.icon)+'</div>'+
              '<div class="lcard-title">'+(pinOf[idx] ? '<span class="pin">'+pinOf[idx]+'</span>' : '')+it.name+tagHtml+'</div>'+
              rmHtml+
            '</div>'+
            (bodyInner ? '<div class="card-body">'+bodyInner+'</div>' : '')+
          '</div>';
        var isLast = idx === items.length - 1;
        if (isLast) row.querySelector('.tl-line').style.display = 'none';
        if (it.loc) {
          var mapToggleBtn = row.querySelector('.map-toggle');
          var mapEmbed = row.querySelector('.map-embed');
          mapToggleBtn.addEventListener('click', function(){
            var showingMap = mapEmbed.style.display !== 'none';
            if (showingMap) {
              mapEmbed.style.display = 'none';
              mapToggleBtn.textContent = '지도 보기';
            } else {
              if (!mapEmbed.dataset.loaded) {
                mapEmbed.innerHTML = '<iframe src="https://maps.google.com/maps?q='+encodeURIComponent(it.loc)+'&output=embed" style="width:100%;height:190px;border:0;border-radius:14px;" loading="lazy"></iframe>';
                mapEmbed.dataset.loaded = '1';
              }
              mapEmbed.style.display = 'block';
              mapToggleBtn.textContent = '지도 닫기';
            }
          });
        }
        if (!it.seeded) {
          row.querySelector('.rm').addEventListener('click', function(){
            itinCustomLive = itinCustomLive.filter(function(x){ return x.id !== it.id; });
            deleteItem('itinCustom', ITIN_KEY, it.id, onItinChange);
            renderDayList(dayIdx, listEl, day);
            renderNextUp(trip);
          });
          row.querySelector('.edit').addEventListener('click', function(){
            var form = itinForms[dayIdx];
            if (!form) return;
            form.style.display = 'flex';
            form.querySelector('.itin-time').value = it.time || '';
            form.querySelector('.itin-cat').value = it.cat || 'etc';
            form.querySelector('.itin-name').value = it.name || '';
            form.querySelector('.itin-loc').value = it.loc || '';
            form.querySelector('.itin-memo').value = it.note || '';
            itinEditingId[dayIdx] = it.id;
            form.querySelector('.itin-name').focus();
          });
        }
        mountShops(row.querySelector('.tl-card'), it);
        mountNotes(row.querySelector('.tl-card'), it);
        listEl.appendChild(row);

        // transit connector: how to get from this stop to the next one (도보/버스 등), user-editable
        if (!isLast) {
          var nextIt = items[idx + 1];
          var transitKey = dayIdx + '::' + itinItemKey(it) + '::' + itinItemKey(nextIt);
          var transitRow = document.createElement('div'); transitRow.className = 'tl-row tl-transit-row';
          var savedNote = transitNotesLive[transitKey] || '';
          var recMove = it.move || nextIt.arrive || ''; // suggestion shown until someone writes their own
          transitRow.innerHTML =
            '<div class="tl-rail"><div class="tl-line"></div></div>'+
            '<div class="tl-transit-pill"><button type="button" class="tl-transit-btn'+(savedNote || recMove ? ' has' : '')+'">'+icon('arrow')+'<span></span></button>'+
            ((it.loc && nextIt.loc && it.loc !== nextIt.loc) ? '<a class="tl-gmap-link" href="https://www.google.com/maps/dir/?api=1&travelmode=transit&origin='+encodeURIComponent(it.loc)+'&destination='+encodeURIComponent(nextIt.loc)+'" target="_blank" rel="noopener">구글맵 길찾기 ↗</a>' : '')+'</div>';
          (function(sp){
            if (savedNote || recMove) { var lb = document.createElement('b'); lb.textContent = savedNote ? '이동 방법' : '추천 이동'; sp.appendChild(lb); }
            sp.appendChild(document.createTextNode(savedNote || recMove || '이동 방법 추가'));
          })(transitRow.querySelector('.tl-transit-btn span'));
          (function(transitRow, transitKey, savedNote, recMove){
            transitRow.querySelector('.tl-transit-btn').addEventListener('click', function(){
              var pill = transitRow.querySelector('.tl-transit-pill');
              pill.innerHTML = '<form class="tl-transit-form"><input type="text" placeholder="예: 도보 5분, 2번 버스로 10분"><button type="submit">저장</button></form>';
              var inputEl = pill.querySelector('input');
              inputEl.value = savedNote || recMove;
              inputEl.focus();
              pill.querySelector('form').addEventListener('submit', function(e){
                e.preventDefault();
                var val = inputEl.value.trim();
                var notes = {}; Object.keys(transitNotesLive).forEach(function(k){ notes[k] = transitNotesLive[k]; });
                if (val && val !== recMove) notes[transitKey] = val; else delete notes[transitKey];
                writeDoc('meta/transitNotes', TRANSIT_KEY, notes, onTransitChange);
                transitNotesLive = notes;
                renderDayList(dayIdx, listEl, day);
              });
            });
          })(transitRow, transitKey, savedNote, recMove);
          listEl.appendChild(transitRow);
        }
      });
    }

    var dayTabs = document.getElementById('dayTabs');
    var dayPanels = document.getElementById('dayPanels');
    dayTabs.innerHTML = ''; dayPanels.innerHTML = '';
    var itinForms = {};     // dayIdx -> that day's add/edit <form>
    var itinEditingId = {}; // dayIdx -> id currently being edited, or null for "add new"
    var itinListEls = {};   // dayIdx -> that day's list element, so a live db update can re-render it
    trip.days.forEach(function(day, i){
      var btn = document.createElement('button');
      btn.textContent = day.label; btn.setAttribute('role','tab');
      btn.setAttribute('aria-selected', i===0 ? 'true':'false');
      btn.addEventListener('click', function(){ selectDay(i); });
      dayTabs.appendChild(btn);

      var panel = document.createElement('div');
      panel.className = 'day-panel'; panel.dataset.active = (i===0).toString();

      var listEl = document.createElement('div'); listEl.className = 'tl-list';
      panel.appendChild(listEl);
      itinListEls[i] = listEl;

      var addBtn = document.createElement('button');
      addBtn.type = 'button'; addBtn.className = 'add-btn'; addBtn.style.marginTop = '14px';
      addBtn.textContent = '+ 일정 추가';
      panel.appendChild(addBtn);

      var form = document.createElement('form'); form.className = 'itin-add-form';
      form.innerHTML =
        '<input type="time" class="itin-time">'+
        '<select class="itin-cat"><option value="food">🍜 밥집</option><option value="cafe">☕ 카페</option><option value="spot">⛩️ 관광지</option><option value="move">🚌 이동/집결</option><option value="etc">🧳 기타</option></select>'+
        '<input type="text" class="itin-name" placeholder="이름">'+
        '<input type="text" class="itin-loc" placeholder="위치 (주소, 지역명 등, 선택)">'+
        '<input type="text" class="itin-memo" placeholder="메모 (선택)">'+
        '<button type="submit">추가</button>';
      panel.appendChild(form);
      itinForms[i] = form;
      itinEditingId[i] = null;

      addBtn.addEventListener('click', function(){
        var showing = form.style.display === 'flex';
        if (!showing) { itinEditingId[i] = null; form.reset(); }
        form.style.display = showing ? 'none' : 'flex';
        if (!showing) form.querySelector('.itin-name').focus();
      });
      form.addEventListener('submit', function(e){
        e.preventDefault();
        var name = form.querySelector('.itin-name').value.trim();
        if (!name) return;
        var editId = itinEditingId[i];
        var id = editId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
        var entry = {
          dayIdx: i,
          time: form.querySelector('.itin-time').value.trim(),
          cat: form.querySelector('.itin-cat').value,
          name: name,
          loc: form.querySelector('.itin-loc').value.trim(),
          memo: form.querySelector('.itin-memo').value.trim()
        };
        writeItem('itinCustom', ITIN_KEY, id, entry, onItinChange);
        itinEditingId[i] = null;
        form.reset(); form.style.display = 'none';
        renderDayList(i, listEl, day);
        renderNextUp(trip);
      });

      renderDayList(i, listEl, day);
      dayPanels.appendChild(panel);
    });
    refreshItinFromLive = function(){
      trip.days.forEach(function(day, i){ if (itinListEls[i]) renderDayList(i, itinListEls[i], day); });
    };
    function selectDay(idx){
      dayTabs.querySelectorAll('button').forEach(function(b,i){ b.setAttribute('aria-selected', (i===idx).toString()); });
      dayPanels.querySelectorAll('.day-panel').forEach(function(p,i){ p.dataset.active = (i===idx).toString(); });
    }


    // stay + transport (split into their own tabs)
    var AIRPORTS = { ICN:['인천','인천국제공항'], FUK:['후쿠오카','후쿠오카공항'] };
    function flightHtml(label, text){
      var m = /^(.+?\))\s+(\d\d:\d\d)\s+(\w{3})(?:\s+\w+)?\s*→\s*(\d\d:\d\d)\s+(\w{3})(?:\s+\w+)?\s*\((\d+)편\)$/.exec(text);
      if (!m) return null;
      var A = AIRPORTS[m[3]] || [m[3], m[3]], B = AIRPORTS[m[5]] || [m[5], m[5]];
      return '<div class="flight">'+
        '<div class="flight-date"><span>'+m[1]+'</span><span class="pill">'+icon('plane').replace('class="ico"','class="ico" style="width:13px;height:13px"')+m[6]+'편</span><span>'+label+'</span></div>'+
        '<div class="flight-route"><div class="fr-rail"><div class="fr-dot"></div><div class="fr-line"><svg viewBox="0 0 24 24"><path d="M22 2L11 13"/><path d="M22 2L15 22l-4-9-9-4 20-7z"/></svg></div><div class="fr-dot end"></div></div>'+
        '<div class="fr-stops"><div><div class="fr-city"><b>'+A[0]+'</b><time>'+m[2]+'</time></div><div class="fr-airport">'+A[1]+' · '+m[3]+'</div></div>'+
        '<div><div class="fr-city"><b>'+B[0]+'</b><time>'+m[4]+'</time></div><div class="fr-airport">'+B[1]+' · '+m[5]+'</div></div></div></div></div>';
    }
    function renderInfoGrid(gridEl, items){
      gridEl.innerHTML = '';
      items.forEach(function(g){
        var card = document.createElement('div'); card.className = 'lcard';
        var flights = '', rest = [];
        g.rows.forEach(function(r){
          var f = (r[0] === '가는 편' || r[0] === '오는 편') ? flightHtml(r[0], r[1]) : null;
          if (f) flights += f; else rest.push(r);
        });
        var rowsHtml = rest.map(function(r){
          return '<div class="lcard-bottom" style="border-top:1px solid var(--line)"><span>'+r[0]+'</span><span style="font-weight:700;color:var(--ink);text-align:right">'+r[1]+'</span></div>';
        }).join('');
        card.innerHTML =
          '<div class="lcard-top">'+
            '<div class="lcard-badge">'+icon(g.icon)+'</div>'+
            '<div class="lcard-title">'+g.title+'</div>'+
          '</div>'+
          (flights ? '<div class="lcard-div"></div><div style="padding-top:14px">'+flights+'</div>' : '')+
          rowsHtml;
        gridEl.appendChild(card);
      });
    }
    renderInfoGrid(document.getElementById('stayGrid'), trip.stayInfo || []);
    renderInfoGrid(document.getElementById('transportGrid'), trip.transportInfo || []);
    renderNextUp(trip);


    // HOME: day strip (today gets a small dot, like a calendar app)
    var homeDayStrip = document.getElementById('homeDayStrip');
    homeDayStrip.innerHTML = '';
    trip.days.forEach(function(day, i){
      var parts = day.label.split('·');
      var dayDate = new Date(trip.targetDate + 'T00:00:00'); dayDate.setDate(dayDate.getDate() + i);
      var isToday = dayDate.getTime() === today.getTime();
      var firstDay = new Date(trip.targetDate + 'T00:00:00');
      var isCur = isToday || (i === 0 && today < firstDay);
      var wk = ['일','월','화','수','목','금','토'][dayDate.getDay()];
      var el = document.createElement('div'); el.className = 'home-day' + (isCur ? ' today' : '');
      el.innerHTML = '<div class="d1">'+(parts[0]||day.label).trim()+'</div><div class="d2">'+(parts[1]||'').trim()+' <span class="wk">('+wk+')</span></div>';
      el.addEventListener('click', function(){ gotoPanel('itinerary', i); });
      homeDayStrip.appendChild(el);
    });

    // HOME: shortcut summary cards — right column
    var homeShortcuts = document.getElementById('homeShortcuts');
    homeShortcuts.innerHTML = '';
    var now = new Date();

    // date for day index i, combined with a "HH:MM" stop time
    function stopDateTime(trip, dayIdx, timeStr){
      var d = new Date(trip.targetDate + 'T00:00:00');
      d.setDate(d.getDate() + dayIdx);
      var parts = timeStr.split(':');
      d.setHours(parseInt(parts[0],10), parseInt(parts[1],10), 0, 0);
      return d;
    }

    // all transport legs (flights, trains, etc.) across every day, timestamped, soonest first
    var transportLegs = [];
    trip.days.forEach(function(day, i){
      day.stops.forEach(function(s){
        if (s.icon === 'plane' || s.icon === 'train') {
          transportLegs.push({ dt: stopDateTime(trip, i, s.time), stop: s });
        }
      });
    });
    transportLegs.sort(function(a,b){ return a.dt - b.dt; });
    var nextLeg = transportLegs.find(function(l){ return l.dt >= now; });
    var transportCard;
    if (nextLeg) {
      var hoursLeft = Math.round((nextLeg.dt - now) / 3600000);
      var whenText = hoursLeft < 48 ? (hoursLeft <= 0 ? '곧 출발' : hoursLeft + '시간 후') : Math.round(hoursLeft/24) + '일 후';
      transportCard = { icon: nextLeg.stop.icon, t1: '다음 교통편 · ' + whenText, t2: nextLeg.stop.name + ' ' + nextLeg.stop.time + (nextLeg.stop.terminal ? ' · ' + nextLeg.stop.terminal : ''), goto:'transport' };
    } else if (transportLegs.length) {
      transportCard = { icon: 'plane', t1: '교통편', t2: '예정된 교통편이 모두 끝났어요', goto:'transport' };
    } else {
      transportCard = { icon: 'plane', t1: '교통편', t2: '등록된 교통편이 없어요', goto:'transport' };
    }

    // accommodation: which stay we're in right now vs. the one we move to next
    var stays = trip.stays || [];
    function dateOnly(s){ var d = new Date(s + 'T00:00:00'); return d; }
    var currentStay = stays.find(function(st){ return now >= dateOnly(st.checkin) && now < dateOnly(st.checkout); });
    var upcomingStays = stays.filter(function(st){ return dateOnly(st.checkin) > now; });
    var stayCard;
    if (currentStay) {
      stayCard = { icon:'bed', t1:'지금 머무는 숙소', t2: currentStay.name + ' · ~' + currentStay.checkout.slice(5).replace('-','/'), goto:'stay' };
    } else if (upcomingStays.length) {
      stayCard = { icon:'bed', t1:'다음 숙소 (예정)', t2: upcomingStays[0].name + ' · ' + upcomingStays[0].checkin.slice(5).replace('-','/') + (upcomingStays[0].checkinTime?' '+upcomingStays[0].checkinTime:'') + ' ~ ' + upcomingStays[0].checkout.slice(5).replace('-','/') + (upcomingStays[0].checkoutTime?' '+upcomingStays[0].checkoutTime:''), goto:'stay' };
    } else if (stays.length) {
      stayCard = { icon:'bed', t1:'숙소', t2: stays[stays.length-1].name, goto:'stay' };
    } else {
      stayCard = { icon:'bed', t1:'숙소', t2:'아직 정해지지 않았어요', goto:'stay' };
    }
    // if there's a later stay after the current one, surface the move as a second line
    if (currentStay) {
      var curIdx = stays.indexOf(currentStay);
      var nextStay = stays[curIdx+1];
      if (nextStay) stayCard.t2 += ' → 다음: ' + nextStay.name;
    }

    // right column (sum-stack): 짐싸기(준비물 진행률) + 가계부(경비), matching reference's home layout
    var packCats = (typeof loadPackingCats === 'function') ? loadPackingCats() : [];
    var packTotal = 0, packDone = 0;
    packCats.forEach(function(cat){ cat.items.forEach(function(it){ packTotal++; if (it.checked) packDone++; }); });
    var packPct = packTotal ? Math.round(packDone/packTotal*100) : 0;

    // 엔/원이 섞여 있을 수 있어서 홈 요약은 원화로 환산해서 하나의 숫자로 보여줘요.
    // 엔화 기록은 추가할 때 조회해둔 '그 당시 환율'(amountKRW)을 그대로 쓰고,
    // 그 값이 없는 옛날 기록만 대략적인 환율로 보정해요.
    var hasApproxYen = false;
    // 홈에는 '1인당' 금액을 보여줘요.
    //  - 여러 명이 같이 쓴 항목(태그된 사람이 2명 이상): 금액을 태그된 인원수로 나눠요 (4명 모두면 1/4).
    //  - 한 사람 몫으로 기록된 항목(예: 항공권): 같은 이름의 항목끼리 평균을 내서 1인분으로 반영해요.
    var expenseTotalKRW = 0;
    if (typeof loadExpenses === 'function') {
      var rate = (typeof JPY_TO_KRW_FALLBACK === 'number') ? JPY_TO_KRW_FALLBACK : 9.2;
      var perPersonGroups = {};
      loadExpenses().forEach(function(x){
        var amt = Number(x.amount||0), krw;
        if (x.currency === 'KRW') krw = amt;
        else if (typeof x.amountKRW === 'number') krw = x.amountKRW;
        else { hasApproxYen = true; krw = amt * rate; }
        var n = (x.payers && x.payers.length) ? x.payers.length : 1;
        if (n >= 2) { expenseTotalKRW += krw / n; }
        else { var key = (x.name || '').trim(); (perPersonGroups[key] = perPersonGroups[key] || []).push(krw); }
      });
      Object.keys(perPersonGroups).forEach(function(k){
        var arr = perPersonGroups[k];
        expenseTotalKRW += arr.reduce(function(p,c){ return p + c; }, 0) / arr.length;
      });
    }
    var sumCards = [
      { kind:'packing', t1:'준비물', t2:'진행현황 '+packPct+'%', pct:packPct, goto:'packing' },
      { kind:'budget', icon:'ticket', t1:'경비', t2:'지금까지 기록된 지출 (1인당)<br><span style="font-weight:800;">' + (hasApproxYen?'약 ':'') + '₩ ' + Math.round(expenseTotalKRW).toLocaleString() + '</span>', goto:'budget' },
    ];
    sumCards.forEach(function(sc){
      var row = document.createElement('div'); row.className = 'sum-card';
      if (sc.kind === 'packing') {
        row.innerHTML =
          '<div class="sum-main" style="width:100%">'+
            '<div class="t1">'+sc.t1+'</div>'+
            '<div class="t2" style="margin-bottom:8px">'+sc.t2+'</div>'+
            '<div class="pack-progress-bar" style="height:6px"><div class="pack-progress-fill" style="width:'+sc.pct+'%"></div></div>'+
          '</div>';
      } else {
        row.innerHTML =
          '<div class="lcard-badge">'+icon(sc.icon)+'</div>'+
          '<div class="sum-main"><div class="t1">'+sc.t1+'</div><div class="t2">'+sc.t2+'</div></div>'+
          '<span class="chev">›</span>';
      }
      row.addEventListener('click', function(){ gotoPanel(sc.goto); });
      homeShortcuts.appendChild(row);
    });

    // row 3: 예약 — its own card with a direct "+ 추가" shortcut
    var homeRow3 = document.getElementById('homeRow3');
    homeRow3.innerHTML = '';
    var resAll = (typeof loadRes === 'function') ? loadRes() : [];
    var resTodo = resAll.filter(function(x){ return x.todo; });
    var resNext = resTodo.filter(function(x){ return !x.done; })[0];
    var resT1 = resTodo.length ? resTodo.filter(function(x){ return x.done; }).length + ' / ' + resTodo.length + ' 예약 완료' : (resAll.length ? resAll.length + '건 등록됨' : '예약');
    var resT2 = resNext ? '다음 · ' + resEsc(resNext.name) : (resAll.length ? resEsc(resAll[resAll.length - 1].name) : '등록된 예약이 없어요');
    var row3Cards = [
      { title:'예약', icon:'ticket', t1: resT1, t2: resT2, goto:'reservations', addToggle:'resToggleForm' },
    ];
    row3Cards.forEach(function(rc){
      var card = document.createElement('div'); card.className = 'mini-card';
      card.innerHTML =
        '<div class="mini-card-head">'+
          '<span class="mc-title"><span class="mc-badge">'+icon(rc.icon)+'</span>'+rc.title+'</span>'+
          '<a class="mc-add">+ 추가</a>'+
        '</div>'+
        '<div class="mini-card-body">'+
          '<div class="mc-main"><div class="mc-t1">'+rc.t1+'</div><div class="mc-t2">'+rc.t2+'</div></div>'+
        '</div>';
      card.addEventListener('click', function(){ gotoPanel(rc.goto); });
      card.querySelector('.mc-add').addEventListener('click', function(e){
        e.stopPropagation();
        activatePanel(rc.goto);
        var btn = document.getElementById(rc.addToggle);
        if (btn) btn.click();
      });
      homeRow3.appendChild(card);
    });
  }


  function gotoPanel(name, dayIdx){
    activatePanel(name);
    if (name === 'itinerary' && typeof dayIdx === 'number') {
      var dayTabs = document.getElementById('dayTabs');
      var btn = dayTabs.querySelectorAll('button')[dayIdx];
      if (btn) btn.click();
    }
  }

  picker.addEventListener('change', function(){
    var trip = TRIPS.find(function(t){ return t.id === picker.value; });
    if (trip) renderTrip(trip);
  });
  renderTrip(TRIPS[0]);

  // Shared itinerary add-ons and transit notes: one subscription each, set up
  // once (not inside renderTrip, which can re-run), so every viewer's edits
  // reach everyone else without a page reload.
  syncList('itinCustom', ITIN_KEY, onItinChange);
  syncList('stopNotes', NOTES_KEY, onNotesChange);
  syncDoc('meta/transitNotes', TRANSIT_KEY, {}, onTransitChange);

  // keep the "다음 일정" banner honest as real time passes, without re-rendering
  // anything else (so it never interrupts a form the person is mid-way through)
  setInterval(function(){
    var t = TRIPS.find(function(x){ return x.id === picker.value; }) || TRIPS[0];
    renderNextUp(t);
  }, 60000);

  // companion roster: fixed for this trip (everyone who opens the page sees the
  // same 4 people — it's baked into the page itself, not saved per-browser).
  var peopleBtn = document.getElementById('peopleBtn');
  var companionPop = document.getElementById('companionPop');
  var companionList = document.getElementById('companionList');
  var companionCount = document.getElementById('companionCount');
  var COMPANIONS = window.__BOOT.companions;
  var AVATAR_COLORS = ['#2f483e','#7a8f6e','#a9916a','#8a6a8f','#5c7a63','#9c7a4a'];

  function loadCompanions(){ return COMPANIONS; }
  function companionColor(name){
    var idx = COMPANIONS.indexOf(name);
    return AVATAR_COLORS[(idx > -1 ? idx : 0) % AVATAR_COLORS.length];
  }
  // small avatar+name "mention" chip, used anywhere a person is tagged
  // (expense payers, packing item owners, etc.)
  function personChip(name){
    return '<span class="person-chip"><span class="person-avatar" style="background:'+companionColor(name)+'">'+name.slice(0,1)+'</span>'+name+'</span>';
  }
  function renderCompanions(){
    var list = loadCompanions();
    companionCount.textContent = '같이 보는 사람 · ' + list.length + '명';
    companionList.innerHTML = '';
    list.forEach(function(name){
      var row = document.createElement('div'); row.className = 'companion-row';
      row.innerHTML =
        '<div class="companion-avatar" style="background:'+companionColor(name)+'">'+name.slice(0,1)+'</div>'+
        '<span>'+name+'</span>';
      companionList.appendChild(row);
    });
    if (typeof renderExpenseFilter === 'function') renderExpenseFilter();
    if (typeof renderExpensePayerChecks === 'function') renderExpensePayerChecks();
    if (typeof renderPackingOwnerChecks === 'function') renderPackingOwnerChecks();
    if (typeof renderPackingCats === 'function') renderPackingCats();
  }

  // ACTUAL EXPENSES: who-paid-what log, filterable by registered person.
  // Shared across everyone signed in and invited to this page (db-backed,
  // falls back to this browser's own copy when db isn't available).
  var EXPENSE_KEY = 'fukuoka-trip-expenses';
  var expenseFilter = 'all';
  var selectedPayers = [];
  var expenseFilterEl = document.getElementById('expenseFilter');
  var expenseListEl = document.getElementById('expenseList');
  var expenseForm = document.getElementById('expenseForm');
  var expenseNameInput = document.getElementById('expenseName');
  var expenseAmountInput = document.getElementById('expenseAmount');
  var expenseCurrencyInput = document.getElementById('expenseCurrency');
  var expensePayerChecks = document.getElementById('expensePayerChecks');
  var expenseToggleForm = document.getElementById('expenseToggleForm');
  var expenseNeedCompanions = document.getElementById('expenseNeedCompanions');
  var expenseEditingId = null;
  var CURRENCY_SYMBOLS = { JPY:'¥', KRW:'₩' };
  // fallback used only if the live exchange-rate lookup fails when a 엔 expense is added
  var JPY_TO_KRW_FALLBACK = 9.2;

  // Looks up the JPY→KRW rate at the moment a yen expense is added, so each
  // entry is converted using the rate that applied when it was entered
  // (rather than one fixed rate applied to everything after the fact).
  function fetchJpyToKrwRate(){
    return fetch('https://open.er-api.com/v6/latest/JPY')
      .then(function(res){ return res.json(); })
      .then(function(data){ return (data && data.rates && data.rates.KRW) ? data.rates.KRW : null; })
      .catch(function(){ return null; });
  }

  function loadExpenses(){ return expensesLive; }
  function refreshHomeSummary(){
    // 홈 요약(경비·준비물)이 실시간으로 바뀐 데이터를 바로 반영하도록 다시 그려요
    try {
      if (typeof renderTrip === 'function' && typeof TRIPS !== 'undefined' && typeof picker !== 'undefined') {
        renderTrip(TRIPS.find(function(t){ return t.id === picker.value; }) || TRIPS[0]);
      }
    } catch (e) { console.error(e); }
  }
  function onExpensesChange(list){ expensesLive = list; renderExpenseList(); refreshHomeSummary(); }

  function renderExpenseFilter(){
    var companions = loadCompanions();
    if (companions.indexOf(expenseFilter) === -1 && expenseFilter !== 'all') expenseFilter = 'all';
    expenseFilterEl.innerHTML = '';
    var allBtn = document.createElement('button');
    allBtn.textContent = '전체'; allBtn.setAttribute('role','tab');
    allBtn.setAttribute('aria-selected', (expenseFilter==='all').toString());
    allBtn.addEventListener('click', function(){ expenseFilter='all'; renderExpenseFilter(); renderExpenseList(); });
    expenseFilterEl.appendChild(allBtn);
    companions.forEach(function(name){
      var b = document.createElement('button');
      b.textContent = name; b.setAttribute('role','tab');
      b.setAttribute('aria-selected', (expenseFilter===name).toString());
      b.addEventListener('click', function(){ expenseFilter=name; renderExpenseFilter(); renderExpenseList(); });
      expenseFilterEl.appendChild(b);
    });
    expenseNeedCompanions.style.display = companions.length ? 'none' : 'block';
  }

  function renderExpensePayerChecks(){
    var companions = loadCompanions();
    selectedPayers = selectedPayers.filter(function(n){ return companions.indexOf(n) > -1; });
    expensePayerChecks.innerHTML = '';
    if (companions.length > 1) {
      var allOn = companions.length > 0 && companions.every(function(n){ return selectedPayers.indexOf(n) > -1; });
      var allChip = document.createElement('button');
      allChip.type = 'button'; allChip.textContent = '전체';
      allChip.setAttribute('aria-pressed', allOn.toString());
      allChip.style.cssText = 'border:1px solid var(--accent);background:'+(allOn?'var(--accent)':'var(--accent-soft)')+';color:'+(allOn?'var(--accent-ink)':'var(--accent)')+';font-family:var(--font);font-size:12.5px;font-weight:800;padding:6px 12px;border-radius:999px;cursor:pointer;';
      allChip.addEventListener('click', function(){
        selectedPayers = allOn ? [] : companions.slice();
        renderExpensePayerChecks();
      });
      expensePayerChecks.appendChild(allChip);
    }
    companions.forEach(function(name){
      var chip = document.createElement('button');
      chip.type = 'button'; chip.textContent = name;
      var on = selectedPayers.indexOf(name) > -1;
      chip.setAttribute('aria-pressed', on.toString());
      chip.style.cssText = 'border:1px solid var(--line);background:'+(on?'var(--accent)':'var(--surface)')+';color:'+(on?'var(--accent-ink)':'var(--ink)')+';font-family:var(--font);font-size:12.5px;font-weight:700;padding:6px 12px;border-radius:999px;cursor:pointer;';
      chip.addEventListener('click', function(){
        var idx = selectedPayers.indexOf(name);
        if (idx>-1) selectedPayers.splice(idx,1); else selectedPayers.push(name);
        renderExpensePayerChecks();
      });
      expensePayerChecks.appendChild(chip);
    });
  }

  function renderExpenseList(){
    var all = loadExpenses();
    var list = expenseFilter === 'all' ? all : all.filter(function(x){ return x.payers.indexOf(expenseFilter) > -1; });
    expenseListEl.innerHTML = '';
    if (list.length === 0) {
      var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin='0 0 10px';
      empty.textContent = expenseFilter === 'all' ? '아직 기록된 지출이 없어요.' : (expenseFilter + '님이 쓴 기록이 아직 없어요.');
      expenseListEl.appendChild(empty);
    }
    list.forEach(function(item){
      var sym = CURRENCY_SYMBOLS[item.currency] || '¥';
      var krwHint = (item.currency === 'JPY' && typeof item.amountKRW === 'number')
        ? '<div style="font-size:11px;color:var(--ink-soft);margin-top:1px;">≈ ₩ '+item.amountKRW.toLocaleString()+' (입력 당시 환율)</div>' : '';
      var card = document.createElement('div'); card.className = 'lcard';
      card.innerHTML =
        '<div class="lcard-top">'+
          '<div class="lcard-badge">'+icon('bowl')+'</div>'+
          '<div class="lcard-title">'+item.name+'</div>'+
          '<div><div class="lcard-right">'+sym+' '+Number(item.amount||0).toLocaleString()+'</div>'+krwHint+'</div>'+
        '</div>'+
        '<div class="lcard-div"></div>'+
        '<div class="lcard-bottom"><span class="person-chip-row">'+item.payers.map(personChip).join('')+'</span><span><button class="edit" title="수정" style="background:none;border:none;color:var(--ink-soft);font-size:14px;cursor:pointer;margin-right:4px;">✎</button><button class="rm" title="삭제" style="background:none;border:none;color:var(--ink-soft);font-size:16px;cursor:pointer;">×</button></span></div>';
      card.querySelector('.rm').addEventListener('click', function(){
        expensesLive = expensesLive.filter(function(x){ return x.id !== item.id; });
        deleteItem('expenses', EXPENSE_KEY, item.id, onExpensesChange);
        renderExpenseList();
      });
      card.querySelector('.edit').addEventListener('click', function(){
        expenseEditingId = item.id;
        expenseNameInput.value = item.name || '';
        expenseAmountInput.value = item.amount || '';
        expenseCurrencyInput.value = item.currency || 'JPY';
        selectedPayers = item.payers ? item.payers.slice() : [];
        expenseForm.style.display = 'flex';
        renderExpensePayerChecks();
        var submitBtn = expenseForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.textContent = '수정 완료';
        expenseNameInput.focus();
      });
      expenseListEl.appendChild(card);
    });

    // totals are always shown in 원 (₩): 엔 expenses are converted with the rate saved when they were entered
    var totalKRW = 0, hasApproxYen = false;
    list.forEach(function(x){
      var amt = Number(x.amount||0);
      if ((x.currency || 'JPY') === 'KRW') { totalKRW += amt; }
      else if (typeof x.amountKRW === 'number') { totalKRW += x.amountKRW; hasApproxYen = true; }
      else { totalKRW += Math.round(amt * JPY_TO_KRW_FALLBACK); hasApproxYen = true; }
    });
    var totalLabel = expenseFilter === 'all' ? '전체 기록 합계' : (expenseFilter + ' 합계');
    var totalText = (hasApproxYen ? '약 ' : '') + '₩ ' + totalKRW.toLocaleString();
    var totalEl = document.getElementById('expenseTotalBar');
    if (!totalEl) {
      totalEl = document.createElement('div'); totalEl.id = 'expenseTotalBar';
      totalEl.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-top:2px;padding:13px 16px;background:var(--chip-bg);border-radius:14px;font-weight:700;font-size:13.5px;';
      expenseListEl.parentNode.insertBefore(totalEl, expenseListEl.nextSibling);
    }
    totalEl.innerHTML = '<span>'+totalLabel+'</span><span style="font-variant-numeric:tabular-nums;color:var(--accent)">'+totalText+'</span>';
  }

  expenseToggleForm.addEventListener('click', function(){
    var showing = expenseForm.style.display === 'flex';
    if (!showing) {
      expenseEditingId = null;
      expenseNameInput.value = ''; expenseAmountInput.value = ''; selectedPayers = [];
      var submitBtn = expenseForm.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.textContent = '기록 추가';
    }
    expenseForm.style.display = showing ? 'none' : 'flex';
    if (!showing) { renderExpensePayerChecks(); expenseNameInput.focus(); }
  });

  expenseForm.addEventListener('submit', function(e){
    e.preventDefault();
    var name = expenseNameInput.value.trim();
    var amount = parseInt(expenseAmountInput.value, 10);
    var currency = expenseCurrencyInput.value;
    if (!name || !amount || selectedPayers.length === 0) return;
    var payers = selectedPayers.slice();
    var submitBtn = expenseForm.querySelector('button[type="submit"]');

    function addEntry(krwRate){
      var id = expenseEditingId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
      var entry = { name: name, amount: amount, currency: currency, payers: payers };
      if (currency === 'JPY') {
        // snapshot the exchange rate at the moment this entry is added/edited, so later
        // rate changes don't retroactively change what this particular entry is worth
        entry.krwRateAtEntry = krwRate || JPY_TO_KRW_FALLBACK;
        entry.amountKRW = Math.round(amount * entry.krwRateAtEntry);
      }
      var entryWithId = { id: id }; Object.keys(entry).forEach(function(k){ entryWithId[k] = entry[k]; });
      var found = false;
      expensesLive = expensesLive.map(function(x){ if (x.id === id) { found = true; return entryWithId; } return x; });
      if (!found) expensesLive = expensesLive.concat([entryWithId]);
      writeItem('expenses', EXPENSE_KEY, id, entry, onExpensesChange);
      expenseEditingId = null;
      expenseNameInput.value = ''; expenseAmountInput.value = ''; selectedPayers = [];
      expenseForm.style.display = 'none';
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '기록 추가'; }
      renderExpenseList();
      if (typeof renderTrip === 'function' && typeof TRIPS !== 'undefined' && typeof picker !== 'undefined') {
        renderTrip(TRIPS.find(function(t){ return t.id === picker.value; }) || TRIPS[0]);
      }
    }

    if (currency === 'JPY') {
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '환율 확인 중…'; }
      fetchJpyToKrwRate().then(addEntry);
    } else {
      addEntry(null);
    }
  });

  // RESERVATIONS: shared booking log (db-backed, falls back to localStorage)
  var RES_KEY = 'fukuoka-trip-reservations';
  var resToggleForm = document.getElementById('resToggleForm');
  var resForm = document.getElementById('resForm');
  var resType = document.getElementById('resType');
  var resName = document.getElementById('resName');
  var resNumber = document.getElementById('resNumber');
  var resDate = document.getElementById('resDate');
  var resMemo = document.getElementById('resMemo');
  var resPrice = document.getElementById('resPrice');
  var resProgress = document.getElementById('resProgress');
  var resSubmit = resForm.querySelector('button[type=submit]');
  var resList = document.getElementById('resList');
  var resEditingId = null;

  function resDone(x){ return !x.todo || !!x.done; }
  function loadRes(){
    return resLive.slice().sort(function(a, b){
      return (resDone(a) - resDone(b)) || ((a.ord || 999) - (b.ord || 999));
    });
  }
  function onResChange(list){ resLive = list; renderRes(); refreshHomeForRes(); }
  function refreshHomeForRes(){
    if (typeof TRIPS !== 'undefined' && typeof picker !== 'undefined' && picker) renderTrip(TRIPS.find(function(t){ return t.id === picker.value; }) || TRIPS[0]);
  }
  function resEsc(t){ return String(t == null ? '' : t).replace(/[&<>"']/g, function(c){ return '&#' + c.charCodeAt(0) + ';'; }); }
  function saveRes(item){
    resLive = resLive.map(function(x){ return x.id === item.id ? item : x; });
    writeItem('reservations', RES_KEY, item.id, item, onResChange);
    renderRes();
  }
  function openResEdit(item){
    resEditingId = item.id;
    resType.value = item.icon || 'ticket';
    resName.value = item.name || '';
    resNumber.value = item.number || '';
    resDate.value = item.date || '';
    resPrice.value = item.price || '';
    resMemo.value = item.memo || '';
    resSubmit.textContent = '저장';
    resForm.style.display = 'flex';
    resForm.scrollIntoView({ block: 'center' });
  }

  function renderRes(){
    var list = loadRes();
    var todos = list.filter(function(x){ return x.todo; });
    var doneN = todos.filter(resDone).length;
    resProgress.hidden = !todos.length;
    if (todos.length) {
      resProgress.innerHTML = '<div class="rp-top"><span>예약 체크리스트</span><b>' + doneN + ' / ' + todos.length + ' 완료</b></div>' +
        '<div class="pack-progress-bar" style="height:6px"><div class="pack-progress-fill" style="width:' + Math.round(doneN / todos.length * 100) + '%"></div></div>';
    }
    resList.innerHTML = '';
    if (list.length === 0) {
      var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin = '0';
      empty.textContent = '아직 등록된 예약이 없어요. 위 버튼으로 추가해보세요.';
      resList.appendChild(empty);
      return;
    }
    list.forEach(function(item){
      var done = resDone(item);
      var card = document.createElement('div'); card.className = 'lcard res-card' + (item.todo && done ? ' done' : '');
      var rows = [];
      if (item.when && !done) rows.push(['예약 시기', item.when]);
      if (item.date) rows.push(['일시', item.date]);
      if (item.price) rows.push(['가격', item.price]);
      if (item.number) rows.push(['예약번호', item.number]);
      if (item.memo) rows.push(['메모', item.memo]);
      var link = /^https?:\/\//.test(item.link || '') ? item.link : '';
      card.innerHTML =
        '<div class="lcard-top">'+
          (item.todo
            ? '<input type="checkbox" class="res-check" aria-label="' + resEsc(item.name) + ' 예약 완료"' + (done ? ' checked' : '') + '>'
            : '<div class="lcard-badge">'+icon(item.icon)+'</div>')+
          '<div class="lcard-title">'+resEsc(item.name)+'</div>'+
          '<button class="edit" title="수정" aria-label="수정">✎</button>'+
          '<button class="rm" title="삭제" aria-label="삭제">×</button>'+
        '</div>'+
        (rows.length || link ? '<div class="lcard-div"></div><dl class="res-rows">' +
          rows.map(function(r){ return '<dt>' + r[0] + '</dt><dd>' + resEsc(r[1]) + '</dd>'; }).join('') + '</dl>' +
          (link ? '<a class="res-link" target="_blank" rel="noopener" href="' + resEsc(link) + '">예약 페이지 열기 ↗</a>' : '') : '');
      card.querySelector('.rm').addEventListener('click', function(){
        if (item.todo && !confirm('"' + item.name + '" 항목을 지울까요?')) return;
        resLive = resLive.filter(function(x){ return x.id !== item.id; });
        deleteItem('reservations', RES_KEY, item.id, onResChange);
        renderRes();
      });
      card.querySelector('.edit').addEventListener('click', function(){ openResEdit(item); });
      var chk = card.querySelector('.res-check');
      if (chk) chk.addEventListener('change', function(){
        var next = Object.assign({}, item, { done: chk.checked });
        saveRes(next);
        if (next.done) openResEdit(next); // booked → fill in the details right away
      });
      resList.appendChild(card);
    });
  }

  resToggleForm.addEventListener('click', function(){
    var showing = resForm.style.display === 'flex';
    if (!showing) { resEditingId = null; resForm.reset(); resSubmit.textContent = '예약 추가'; }
    resForm.style.display = showing ? 'none' : 'flex';
    if (!showing) resName.focus();
  });

  resForm.addEventListener('submit', function(e){
    e.preventDefault();
    var name = resName.value.trim();
    if (!name) return;
    var id = resEditingId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
    var prev = resLive.filter(function(x){ return x.id === id; })[0] || {};
    var entry = Object.assign({}, prev, { icon: resType.value, name: name, number: resNumber.value.trim(), date: resDate.value.trim(), price: resPrice.value.trim(), memo: resMemo.value.trim() });
    delete entry.id;
    var entryWithId = { id: id }; Object.keys(entry).forEach(function(k){ entryWithId[k] = entry[k]; });
    var found = false;
    resLive = resLive.map(function(x){ if (x.id === id) { found = true; return entryWithId; } return x; });
    if (!found) resLive = resLive.concat([entryWithId]);
    writeItem('reservations', RES_KEY, id, entry, onResChange);
    resEditingId = null;
    resName.value = ''; resNumber.value = ''; resDate.value = ''; resPrice.value = ''; resMemo.value = '';
    resForm.style.display = 'none';
    renderRes();
  });

  renderRes();

  // TRANSPORT LOG: shared transit log (db-backed, falls back to localStorage)
  var TRANS_KEY = 'fukuoka-trip-transport-log';
  var transToggleForm = document.getElementById('transToggleForm');
  var transForm = document.getElementById('transForm');
  var transName = document.getElementById('transName');
  var transMemo = document.getElementById('transMemo');
  var transList = document.getElementById('transList');
  var transEditingId = null;

  function loadTrans(){ return transLive; }
  function onTransChange(list){ transLive = list; renderTrans(); }

  function renderTrans(){
    var list = loadTrans();
    transList.innerHTML = '';
    if (list.length === 0) {
      var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin = '0';
      empty.textContent = '아직 등록된 교통편 기록이 없어요.';
      transList.appendChild(empty);
      return;
    }
    list.forEach(function(item){
      var card = document.createElement('div'); card.className = 'lcard';
      card.innerHTML =
        '<div class="lcard-top">'+
          '<div class="lcard-badge">'+icon('train')+'</div>'+
          '<div class="lcard-title">'+item.name+'</div>'+
          '<button class="edit" title="수정" style="background:none;border:none;color:var(--ink-soft);font-size:15px;cursor:pointer;margin-right:4px;">✎</button>'+
          '<button class="rm" title="삭제" style="background:none;border:none;color:var(--ink-soft);font-size:18px;cursor:pointer;">×</button>'+
        '</div>'+
        (item.memo ? '<div class="lcard-div"></div><div class="lcard-bottom"><span>'+item.memo+'</span></div>' : '');
      card.querySelector('.rm').addEventListener('click', function(){
        transLive = transLive.filter(function(x){ return x.id !== item.id; });
        deleteItem('transLog', TRANS_KEY, item.id, onTransChange);
        renderTrans();
      });
      card.querySelector('.edit').addEventListener('click', function(){
        transEditingId = item.id;
        transName.value = item.name || '';
        transMemo.value = item.memo || '';
        transForm.style.display = 'flex';
        transName.focus();
      });
      transList.appendChild(card);
    });
  }

  transToggleForm.addEventListener('click', function(){
    var showing = transForm.style.display === 'flex';
    if (!showing) { transEditingId = null; transForm.reset(); }
    transForm.style.display = showing ? 'none' : 'flex';
    if (!showing) transName.focus();
  });

  transForm.addEventListener('submit', function(e){
    e.preventDefault();
    var name = transName.value.trim();
    if (!name) return;
    var id = transEditingId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
    var entry = { name: name, memo: transMemo.value.trim() };
    var entryWithId = { id: id }; Object.keys(entry).forEach(function(k){ entryWithId[k] = entry[k]; });
    var found = false;
    transLive = transLive.map(function(x){ if (x.id === id) { found = true; return entryWithId; } return x; });
    if (!found) transLive = transLive.concat([entryWithId]);
    writeItem('transLog', TRANS_KEY, id, entry, onTransChange);
    transEditingId = null;
    transName.value = ''; transMemo.value = '';
    transForm.style.display = 'none';
    renderTrans();
  });

  renderTrans();

  // STAY LOG: shared accommodation log (db-backed, falls back to localStorage)
  var STAY_KEY = 'fukuoka-trip-stay-log';
  var stayToggleForm = document.getElementById('stayToggleForm');
  var stayForm = document.getElementById('stayForm');
  var stayName = document.getElementById('stayName');
  var stayDates = document.getElementById('stayDates');
  var stayMemo = document.getElementById('stayMemo');
  var stayListEl = document.getElementById('stayList');
  var stayEditingId = null;

  function loadStayLog(){ return stayLive; }
  function onStayChange(list){ stayLive = list; renderStayLog(); }

  function renderStayLog(){
    var list = loadStayLog();
    stayListEl.innerHTML = '';
    if (list.length === 0) {
      var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin = '0';
      empty.textContent = '아직 등록된 숙소 기록이 없어요.';
      stayListEl.appendChild(empty);
      return;
    }
    list.forEach(function(item){
      var card = document.createElement('div'); card.className = 'lcard';
      var subParts = [];
      if (item.dates) subParts.push(item.dates);
      if (item.memo) subParts.push(item.memo);
      card.innerHTML =
        '<div class="lcard-top">'+
          '<div class="lcard-badge">'+icon('bed')+'</div>'+
          '<div class="lcard-title">'+item.name+'</div>'+
          '<button class="edit" title="수정" style="background:none;border:none;color:var(--ink-soft);font-size:15px;cursor:pointer;margin-right:4px;">✎</button>'+
          '<button class="rm" title="삭제" style="background:none;border:none;color:var(--ink-soft);font-size:18px;cursor:pointer;">×</button>'+
        '</div>'+
        (subParts.length ? '<div class="lcard-div"></div><div class="lcard-bottom"><span>'+subParts.join(' · ')+'</span></div>' : '');
      card.querySelector('.rm').addEventListener('click', function(){
        stayLive = stayLive.filter(function(x){ return x.id !== item.id; });
        deleteItem('stayLog', STAY_KEY, item.id, onStayChange);
        renderStayLog();
      });
      card.querySelector('.edit').addEventListener('click', function(){
        stayEditingId = item.id;
        stayName.value = item.name || '';
        stayDates.value = item.dates || '';
        stayMemo.value = item.memo || '';
        stayForm.style.display = 'flex';
        stayName.focus();
      });
      stayListEl.appendChild(card);
    });
  }

  stayToggleForm.addEventListener('click', function(){
    var showing = stayForm.style.display === 'flex';
    if (!showing) { stayEditingId = null; stayForm.reset(); }
    stayForm.style.display = showing ? 'none' : 'flex';
    if (!showing) stayName.focus();
  });

  stayForm.addEventListener('submit', function(e){
    e.preventDefault();
    var name = stayName.value.trim();
    if (!name) return;
    var id = stayEditingId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
    var entry = { name: name, dates: stayDates.value.trim(), memo: stayMemo.value.trim() };
    var entryWithId = { id: id }; Object.keys(entry).forEach(function(k){ entryWithId[k] = entry[k]; });
    var found = false;
    stayLive = stayLive.map(function(x){ if (x.id === id) { found = true; return entryWithId; } return x; });
    if (!found) stayLive = stayLive.concat([entryWithId]);
    writeItem('stayLog', STAY_KEY, id, entry, onStayChange);
    stayEditingId = null;
    stayName.value = ''; stayDates.value = ''; stayMemo.value = '';
    stayForm.style.display = 'none';
    renderStayLog();
  });

  renderStayLog();

  // REFERENCE LIST: shared shopping-tip / reel-to-film links (db-backed, falls back to localStorage)
  var REF_KEY = 'fukuoka-trip-refs';
  var REF_CATS = {
    tip: { label:'꿀팁', icon:'pin' },
    reel: { label:'릴스', icon:'ticket' },
    shopping: { label:'쇼핑', icon:'bag' },
    etc: { label:'기타', icon:'luggage' }
  };
  var refToggleForm = document.getElementById('refToggleForm');
  var refForm = document.getElementById('refForm');
  var refCat = document.getElementById('refCat');
  var refName = document.getElementById('refName');
  var refMemo = document.getElementById('refMemo');
  var refUrl = document.getElementById('refUrl');
  var refFilterEl = document.getElementById('refFilter');
  var refListEl = document.getElementById('refList');
  var refEditingId = null;
  var refFilter = 'all';

  function loadRefs(){ return refsLive; }
  function onRefsChange(list){ refsLive = list; renderRefs(); }

  // prefix a bare URL with https:// so it opens correctly (people often paste without it)
  function normalizeUrl(u){
    u = (u||'').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }

  function renderRefFilter(){
    refFilterEl.innerHTML = '';
    var allBtn = document.createElement('button');
    allBtn.textContent = '전체'; allBtn.setAttribute('role','tab');
    allBtn.setAttribute('aria-selected', (refFilter==='all').toString());
    allBtn.addEventListener('click', function(){ refFilter='all'; renderRefFilter(); renderRefs(); });
    refFilterEl.appendChild(allBtn);
    Object.keys(REF_CATS).forEach(function(key){
      var b = document.createElement('button');
      b.textContent = REF_CATS[key].label; b.setAttribute('role','tab');
      b.setAttribute('aria-selected', (refFilter===key).toString());
      b.addEventListener('click', function(){ refFilter=key; renderRefFilter(); renderRefs(); });
      refFilterEl.appendChild(b);
    });
  }

  function renderRefs(){
    var all = loadRefs();
    var list = refFilter === 'all' ? all : all.filter(function(x){ return (x.cat || 'etc') === refFilter; });
    refListEl.innerHTML = '';
    if (list.length === 0) {
      var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin = '0';
      empty.textContent = all.length === 0 ? '아직 등록된 레퍼런스가 없어요. 위 버튼으로 추가해보세요.' : '이 카테고리엔 등록된 게 아직 없어요.';
      refListEl.appendChild(empty);
      return;
    }
    list.forEach(function(item){
      var cat = REF_CATS[item.cat] || REF_CATS.etc;
      var card = document.createElement('div'); card.className = 'lcard'; card.style.cursor = item.url ? 'pointer' : 'default';
      var tagHtml = ' <span style="font-size:10px;font-weight:700;color:var(--accent);background:var(--accent-soft);padding:2px 7px;border-radius:999px;margin-left:4px;vertical-align:1px;">'+cat.label+'</span>';
      card.innerHTML =
        '<div class="lcard-top">'+
          '<div class="lcard-badge">'+icon(cat.icon)+'</div>'+
          '<div class="lcard-title">'+item.name+tagHtml+'</div>'+
          '<button type="button" class="edit" title="수정" style="background:none;border:none;color:var(--ink-soft);font-size:15px;cursor:pointer;margin-right:4px;">✎</button>'+
          '<button type="button" class="rm" title="삭제" style="background:none;border:none;color:var(--ink-soft);font-size:18px;cursor:pointer;">×</button>'+
        '</div>'+
        ((item.memo || item.url) ? '<div class="lcard-div"></div><div class="lcard-bottom" style="flex-direction:column;align-items:flex-start;gap:4px;">'+
          (item.memo ? '<span>'+item.memo+'</span>' : '')+
          (item.url ? '<span style="color:var(--accent);font-weight:700;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;">'+item.url+' →</span>' : '')+
        '</div>' : '');
      // clicking the card itself (but not the edit/delete buttons) opens the link in a new tab
      card.addEventListener('click', function(e){
        if (e.target.closest('.edit') || e.target.closest('.rm')) return;
        if (item.url) window.open(item.url, '_blank', 'noopener');
      });
      card.querySelector('.rm').addEventListener('click', function(e){
        e.stopPropagation();
        refsLive = refsLive.filter(function(x){ return x.id !== item.id; });
        deleteItem('refs', REF_KEY, item.id, onRefsChange);
        renderRefs();
      });
      card.querySelector('.edit').addEventListener('click', function(e){
        e.stopPropagation();
        refEditingId = item.id;
        refCat.value = item.cat || 'etc';
        refName.value = item.name || '';
        refMemo.value = item.memo || '';
        refUrl.value = item.url || '';
        refForm.style.display = 'flex';
        refName.focus();
      });
      refListEl.appendChild(card);
    });
  }

  refToggleForm.addEventListener('click', function(){
    var showing = refForm.style.display === 'flex';
    if (!showing) { refEditingId = null; refForm.reset(); }
    refForm.style.display = showing ? 'none' : 'flex';
    if (!showing) refName.focus();
  });

  refForm.addEventListener('submit', function(e){
    e.preventDefault();
    var name = refName.value.trim();
    if (!name) return;
    var id = refEditingId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
    var entry = { cat: refCat.value, name: name, memo: refMemo.value.trim(), url: normalizeUrl(refUrl.value) };
    var entryWithId = { id: id }; Object.keys(entry).forEach(function(k){ entryWithId[k] = entry[k]; });
    var found = false;
    refsLive = refsLive.map(function(x){ if (x.id === id) { found = true; return entryWithId; } return x; });
    if (!found) refsLive = refsLive.concat([entryWithId]);
    writeItem('refs', REF_KEY, id, entry, onRefsChange);
    refEditingId = null;
    refName.value = ''; refMemo.value = ''; refUrl.value = '';
    refForm.style.display = 'none';
    renderRefs();
  });

  renderRefFilter();
  renderRefs();

  // PACKING — 공통 준비물: categorized, shared-style checklist (everyone checks the same list)
  var PACKING_KEY = 'fukuoka-trip-packing-common';
  var PACKING_DEFAULT_CATS = [
    { name:'필수', items:['여권 / 여권 사본','국제현금카드 또는 엔화','휴대폰 충전기','보조배터리'] },
    { name:'의류', items:['니트·경량 패딩 (2월 평균 5~10도)','목도리·장갑','편한 신발'] },
    { name:'전자기기', items:['카메라','멀티탭/어댑터'] },
    { name:'기타', items:['상비약','우산','핫팩'] },
  ];
  var packingCatsEl = document.getElementById('packingCats');
  var packingAddItemToggle = document.getElementById('packingAddItemToggle');
  var packingAddItemForm = document.getElementById('packingAddItemForm');
  var packingItemCat = document.getElementById('packingItemCat');
  var packingItemInput = document.getElementById('packingItemInput');

  var packingOwnerChecks = document.getElementById('packingOwnerChecks');
  var selectedPackOwners = [];

  // packingCatsLive (declared at module scope, near the other *Live vars) holds
  // the shared (db-backed when available) copy once loaded; loadPackingCats()/
  // savePackingCats() below keep their original call sites unchanged — only
  // what backs them changes.
  function onPackingChange(cats){ packingCatsLive = cats; renderPackingCats(); refreshHomeSummary(); }

  function loadPackingCatsLocal(){
    try {
      var raw = localStorage.getItem(PACKING_KEY);
      var cats;
      if (raw === null) {
        cats = PACKING_DEFAULT_CATS.map(function(cat, ci){
          return { id:'cat'+ci, name:cat.name, items: cat.items.map(function(t,ii){ return {id:'cat'+ci+'-'+ii, text:t, checked:false, owners:[]}; }) };
        });
      } else {
        cats = JSON.parse(raw);
      }
      // make sure every item has an owners array (older saved data may not)
      cats.forEach(function(cat){ cat.items.forEach(function(it){ if (!it.owners) it.owners = []; }); });

      // one-time migration: fold the old separate "개인 준비물" list into these
      // categories (as owner-tagged items in the last category) and drop it.
      try {
        var oldPersonalRaw = localStorage.getItem('fukuoka-trip-packing-personal');
        if (oldPersonalRaw) {
          var oldPersonal = JSON.parse(oldPersonalRaw) || [];
          if (oldPersonal.length && cats.length) {
            var target = cats[cats.length - 1];
            oldPersonal.forEach(function(p){
              target.items.push({ id: p.id || Date.now().toString(36), text: p.text, checked: !!p.checked, owners: p.owner ? [p.owner] : [] });
            });
          }
          localStorage.removeItem('fukuoka-trip-packing-personal');
          localStorage.setItem(PACKING_KEY, JSON.stringify(cats));
        } else if (raw === null) {
          localStorage.setItem(PACKING_KEY, JSON.stringify(cats));
        }
      } catch(e2) {}

      return cats;
    } catch(e) { return []; }
  }
  function loadPackingCats(){
    if (packingCatsLive === null) {
      if (typeof PACKING_DEFAULT_CATS === 'undefined') return [];
      packingCatsLive = loadPackingCatsLocal();
    }
    return packingCatsLive;
  }
  function savePackingCats(cats){
    packingCatsLive = cats;
    writeDoc('meta/packingCats', PACKING_KEY, cats, onPackingChange);
  }

  function renderPackingOwnerChecks(){
    var companions = loadCompanions();
    selectedPackOwners = selectedPackOwners.filter(function(n){ return companions.indexOf(n) > -1; });
    packingOwnerChecks.innerHTML = '';
    companions.forEach(function(name){
      var chip = document.createElement('button');
      chip.type = 'button'; chip.textContent = name;
      var on = selectedPackOwners.indexOf(name) > -1;
      chip.setAttribute('aria-pressed', on.toString());
      chip.style.cssText = 'border:1px solid var(--line);background:'+(on?'var(--accent)':'var(--surface)')+';color:'+(on?'var(--accent-ink)':'var(--ink)')+';font-family:var(--font);font-size:12.5px;font-weight:700;padding:6px 12px;border-radius:999px;cursor:pointer;';
      chip.addEventListener('click', function(){
        var idx = selectedPackOwners.indexOf(name);
        if (idx>-1) selectedPackOwners.splice(idx,1); else selectedPackOwners.push(name);
        renderPackingOwnerChecks();
      });
      packingOwnerChecks.appendChild(chip);
    });
  }

  function renderPackingCats(){
    var cats = loadPackingCats();
    packingCatsEl.innerHTML = '';
    var total = 0, done = 0;
    cats.forEach(function(cat){ cat.items.forEach(function(it){ total++; if (it.checked) done++; }); });
    var pct = total ? Math.round(done/total*100) : 0;
    document.getElementById('packingCount').textContent = pct + '%';
    document.getElementById('packingFill').style.width = pct + '%';

    cats.forEach(function(cat, ci){
      var catEl = document.createElement('div'); catEl.className = 'pack-cat';
      var head = document.createElement('div'); head.className = 'pack-cat-head';
      head.innerHTML = '<h3>'+cat.name+'</h3>';
      catEl.appendChild(head);

      var listWrap = document.createElement('div'); listWrap.className = 'pack-list';
      if (cat.items.length === 0) {
        var empty = document.createElement('div'); empty.className = 'note-banner'; empty.style.margin = '0';
        empty.textContent = '아직 추가된 준비물이 없어요.';
        listWrap.appendChild(empty);
      }
      cat.items.forEach(function(item, ii){
        var row = document.createElement('div'); row.className = 'pack-item-row'; row.dataset.itemId = item.id;
        var ownerTag = (item.owners && item.owners.length) ? '<span class="person-chip-row" style="margin-right:6px;">'+item.owners.map(personChip).join('')+'</span>' : '';
        row.innerHTML =
          '<span class="drag-handle" title="끌어서 순서 바꾸기">'+icon('drag')+'</span>'+
          '<label style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer;">'+
            '<input type="checkbox" '+(item.checked?'checked':'')+'>'+
            '<span class="pack-item-text" style="'+(item.checked?'text-decoration:line-through;color:var(--ink-soft);':'')+'">'+ownerTag+item.text+'</span>'+
          '</label>'+
          '<button type="button" class="rm" title="삭제">×</button>';
        row.querySelector('input').addEventListener('change', function(e){
          var cur = loadPackingCats();
          cur[ci].items[ii].checked = e.target.checked;
          savePackingCats(cur); renderPackingCats();
        });
        row.querySelector('.rm').addEventListener('click', function(e){
          e.preventDefault();
          var cur = loadPackingCats();
          cur[ci].items.splice(ii,1); savePackingCats(cur); renderPackingCats();
        });

        // drag-to-reorder within this category's list.
        // While dragging we only move the row itself with a cheap CSS
        // transform (no layout reads), and figure out the final drop
        // position just once, from rects measured at drag-start — this is
        // what keeps it from lagging on longer lists / mobile.
        var handle = row.querySelector('.drag-handle');
        var dragState = null;
        function endDrag(commit){
          if (!dragState) return;
          row.classList.remove('dragging');
          row.style.transform = '';
          row.style.willChange = '';
          if (commit) {
            var others = dragState.rects.filter(function(r){ return r.el !== row; });
            var y = dragState.lastY;
            var targetEl = null;
            for (var k = 0; k < others.length; k++) {
              if (y < others[k].mid) { targetEl = others[k].el; break; }
            }
            if (targetEl) listWrap.insertBefore(row, targetEl);
            else listWrap.appendChild(row);

            var cur = loadPackingCats();
            var byId = {}; cur[ci].items.forEach(function(it){ byId[it.id] = it; });
            var newOrder = Array.prototype.map.call(listWrap.querySelectorAll('.pack-item-row'), function(r){ return r.dataset.itemId; });
            cur[ci].items = newOrder.map(function(id){ return byId[id]; }).filter(Boolean);
            savePackingCats(cur);
            renderPackingCats();
          }
          dragState = null;
        }
        handle.addEventListener('pointerdown', function(e){
          e.preventDefault();
          var rows = Array.prototype.slice.call(listWrap.querySelectorAll('.pack-item-row'));
          var rects = rows.map(function(r){
            var b = r.getBoundingClientRect();
            return { el: r, mid: b.top + b.height / 2 };
          });
          dragState = { startY: e.clientY, lastY: e.clientY, rects: rects };
          row.classList.add('dragging');
          row.style.willChange = 'transform';
          try { handle.setPointerCapture(e.pointerId); } catch(e3){}
        });
        handle.addEventListener('pointermove', function(e){
          if (!dragState) return;
          dragState.lastY = e.clientY;
          row.style.transform = 'translateY(' + (e.clientY - dragState.startY) + 'px)';
        });
        handle.addEventListener('pointerup', function(){ endDrag(true); });
        handle.addEventListener('pointercancel', function(){ endDrag(false); });

        listWrap.appendChild(row);
      });
      catEl.appendChild(listWrap);
      packingCatsEl.appendChild(catEl);
    });

    // keep the "+ 준비물 추가" category select in sync with current categories
    var prevSelected = packingItemCat.value;
    packingItemCat.innerHTML = '';
    cats.forEach(function(cat){
      var o = document.createElement('option'); o.value = cat.id; o.textContent = cat.name;
      packingItemCat.appendChild(o);
    });
    if (cats.some(function(c){ return c.id === prevSelected; })) packingItemCat.value = prevSelected;
  }

  packingAddItemToggle.addEventListener('click', function(){
    var showing = packingAddItemForm.style.display === 'flex';
    packingAddItemForm.style.display = showing ? 'none' : 'flex';
    if (!showing) { renderPackingOwnerChecks(); packingItemInput.focus(); }
  });
  packingAddItemForm.addEventListener('submit', function(e){
    e.preventDefault();
    var text = packingItemInput.value.trim();
    var catId = packingItemCat.value;
    if (!text || !catId) return;
    var cur = loadPackingCats();
    var cat = cur.find(function(c){ return c.id === catId; });
    if (!cat) return;
    cat.items.push({ id: Date.now().toString(36), text: text, checked:false, owners: selectedPackOwners.slice() });
    savePackingCats(cur);
    packingItemInput.value = ''; selectedPackOwners = [];
    packingAddItemForm.style.display = 'none';
    renderPackingCats();
  });

  renderPackingCats();

  renderExpenseFilter();
  renderExpenseList();
  renderCompanions();

  peopleBtn.addEventListener('click', function(e){
    e.stopPropagation();
    var open = companionPop.classList.toggle('open');
    peopleBtn.setAttribute('aria-expanded', open.toString());
  });
  document.addEventListener('click', function(e){
    if (!companionPop.contains(e.target) && e.target !== peopleBtn) companionPop.classList.remove('open');
  });

  // static "goto" links (e.g. "전체 일정 →")
  document.querySelectorAll('[data-goto]').forEach(function(a){
    a.addEventListener('click', function(){ gotoPanel(a.dataset.goto); });
  });

  // main nav: separate top-level tabs (no grouping/dropdown — each section gets its own tab)
  var mainTabs = document.getElementById('mainTabs');

  function activatePanel(name){
    document.querySelectorAll('.panel').forEach(function(p){ p.dataset.active = 'false'; });
    var panelEl = document.getElementById('panel-'+name);
    if (panelEl) panelEl.dataset.active = 'true';

    mainTabs.querySelectorAll('button[data-panel]').forEach(function(b){
      b.setAttribute('aria-selected', (b.dataset.panel === name).toString());
    });
    window.scrollTo({top:0, behavior:'smooth'});
  }

  mainTabs.querySelectorAll('button[data-panel]').forEach(function(btn){
    btn.addEventListener('click', function(){ activatePanel(btn.dataset.panel); });
  });

  // Remaining shared (db-backed when available, localStorage fallback otherwise)
  // lists/docs — one subscription each, set up last so every key/handler they
  // reference above is already assigned.
  syncList('expenses', EXPENSE_KEY, onExpensesChange);
  syncList('reservations', RES_KEY, onResChange);
  syncList('transLog', TRANS_KEY, onTransChange);
  syncList('stayLog', STAY_KEY, onStayChange);
  syncList('refs', REF_KEY, onRefsChange);

  // ---- shopping list: screenshots shown as a gallery, one memo line each.
  // The list holds small thumbnails; the readable image sits in its own doc
  // (shopFull/<id>) and is only fetched when someone opens it.
  (function(){
    var SHOP_KEY = 'fukuoka-trip-shopping';
    var items = [], drafts = [], saving = false;
    var fileEl = document.getElementById('shFile'), form = document.getElementById('shDrafts');
    var msg = document.getElementById('shMsg'), grid = document.getElementById('shGrid');
    function el(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
    function safeImg(u){ return /^data:image\/(jpeg|png|webp);base64,/.test(u || '') ? u : ''; }

    function loadImage(file){
      return new Promise(function(ok, no){
        var url = URL.createObjectURL(file), im = new Image();
        im.onload = function(){ URL.revokeObjectURL(url); ok(im); };
        im.onerror = function(){ URL.revokeObjectURL(url); no(new Error('image')); };
        im.src = url;
      });
    }
    function draw(im, w, h, sx, sy, sw, sh, q){
      var c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h);
      var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(im, sx, sy, sw, sh, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', q);
    }
    function shrink(file){
      return loadImage(file).then(function(im){
        var W = im.naturalWidth, H = im.naturalHeight;
        // thumbnail: 4:5 crop from the middle
        var cw = Math.min(W, H * 0.8), ch = cw / 0.8, tw = Math.min(400, cw);
        var thumb = draw(im, tw, tw / 0.8, (W - cw) / 2, (H - ch) / 2, cw, ch, 0.72);
        // full: shrink until it fits comfortably in one 1 MB document
        var side = 1800, q = 0.82, full;
        do {
          var k = Math.min(1, side / Math.max(W, H));
          full = draw(im, W * k, H * k, 0, 0, W, H, q);
          side *= 0.85; q = Math.max(0.6, q - 0.04);
        } while (full.length > 800000 && side > 500);
        return { thumb: thumb, full: full, memo: '' };
      });
    }

    function renderDrafts(){
      form.innerHTML = '';
      form.style.display = drafts.length ? 'flex' : 'none';
      drafts.forEach(function(d, i){
        var row = el('div', 'sh-draft');
        var im = el('img'); im.src = d.thumb; im.alt = '';
        var inp = el('input'); inp.type = 'text'; inp.maxLength = 80; inp.placeholder = '한 줄 메모 (선택)'; inp.value = d.memo;
        inp.setAttribute('aria-label', '한 줄 메모');
        inp.addEventListener('input', function(){ d.memo = inp.value; });
        var rm = el('button', 'sh-x', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', '빼기');
        rm.addEventListener('click', function(){ if (!saving) { drafts.splice(i, 1); renderDrafts(); } });
        row.appendChild(im); row.appendChild(inp); row.appendChild(rm); form.appendChild(row);
      });
      if (drafts.length) {
        var b = el('button', 'sh-save', saving ? '올리는 중…' : drafts.length + '장 올리기');
        b.type = 'submit'; b.disabled = saving; form.appendChild(b);
      }
    }
    fileEl.addEventListener('change', function(){
      var files = Array.prototype.slice.call(fileEl.files || []); fileEl.value = '';
      if (!files.length) return;
      msg.textContent = '사진을 준비하고 있어요…';
      var bad = 0;
      files.reduce(function(p, f){
        return p.then(function(){ return shrink(f); }).then(function(d){ drafts.push(d); }, function(){ bad++; });
      }, Promise.resolve()).then(function(){
        msg.textContent = bad ? bad + '장은 열 수 없는 파일이라 뺐어요.' : '';
        renderDrafts();
      });
    });
    form.addEventListener('submit', function(e){
      e.preventDefault();
      if (saving || !drafts.length) return;
      if (!CLAUDE_DB) { msg.textContent = '아직 연결 중이에요. 잠시 후 다시 눌러주세요.'; return; }
      saving = true; msg.textContent = ''; renderDrafts();
      var at = Date.now();
      function next(){
        if (!drafts.length) return Promise.resolve();
        var d = drafts[0], id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        return CLAUDE_DB.doc('shopFull/' + id).set({ img: d.full }).then(function(){
          return CLAUDE_DB.collection('shopping').doc(id).set({ thumb: d.thumb, memo: d.memo.trim(), at: at++ });
        }).then(function(){ drafts.shift(); renderDrafts(); return next(); });
      }
      next().catch(function(){ msg.textContent = '올리지 못했어요. 인터넷 연결을 확인하고 다시 눌러주세요.'; })
        .then(function(){ saving = false; renderDrafts(); });
    });

    function openItem(it){
      var bg = el('div', 'sh-view'); bg.setAttribute('role', 'dialog'); bg.setAttribute('aria-modal', 'true'); bg.setAttribute('aria-label', '쇼핑 캡처');
      var im = el('img'); im.alt = it.memo || '쇼핑 캡처'; im.src = safeImg(it.thumb);
      var pic = el('div', 'sh-pic'); pic.appendChild(im);
      var bar = el('form', 'sh-bar');
      var inp = el('input'); inp.type = 'text'; inp.maxLength = 80; inp.placeholder = '한 줄 메모'; inp.value = it.memo || ''; inp.setAttribute('aria-label', '한 줄 메모');
      var save = el('button', 'sh-ok', '저장'); save.type = 'submit';
      var del = el('button', 'sh-del', '삭제'); del.type = 'button';
      var x = el('button', 'sh-close', '✕'); x.type = 'button'; x.setAttribute('aria-label', '닫기');
      function close(){ document.removeEventListener('keydown', onKey); bg.remove(); document.body.style.overflow = ''; }
      function onKey(e){ if (e.key === 'Escape') close(); }
      document.addEventListener('keydown', onKey);
      x.addEventListener('click', close);
      pic.addEventListener('click', function(e){ if (e.target === pic) close(); });
      bar.addEventListener('submit', function(e){
        e.preventDefault();
        writeItem('shopping', SHOP_KEY, it.id, { thumb: it.thumb, memo: inp.value.trim(), at: it.at }, onShop);
        close();
      });
      var armed = false;
      del.addEventListener('click', function(){
        if (!armed) { armed = true; del.textContent = '정말 삭제?'; setTimeout(function(){ armed = false; del.textContent = '삭제'; }, 3000); return; }
        deleteItem('shopping', SHOP_KEY, it.id, onShop);
        deleteItem('shopFull', SHOP_KEY + '-full', it.id);
        close();
      });
      bar.appendChild(inp); bar.appendChild(save); bar.appendChild(del);
      bg.appendChild(x); bg.appendChild(pic); bg.appendChild(bar);
      document.body.appendChild(bg); document.body.style.overflow = 'hidden';
      if (CLAUDE_DB) CLAUDE_DB.doc('shopFull/' + it.id).get().then(function(s){
        var u = s.exists && safeImg((s.data() || {}).img); if (u) im.src = u;
      }).catch(function(){});
    }
    function onShop(list){
      items = list.slice().sort(function(a, b){ return (b.at || 0) - (a.at || 0); });
      grid.innerHTML = '';
      if (!items.length) { grid.appendChild(el('p', 'sh-empty', '사고 싶은 것 캡처를 올려두면 여기에 모여요.')); return; }
      items.forEach(function(it){
        var c = el('button', 'sh-card'); c.type = 'button';
        var im = el('img'); im.loading = 'lazy'; im.alt = it.memo ? '' : '쇼핑 캡처'; im.src = safeImg(it.thumb);
        c.appendChild(im);
        if (it.memo) c.appendChild(el('span', '', it.memo));
        c.addEventListener('click', function(){ openItem(it); });
        grid.appendChild(c);
      });
    }
    syncList('shopping', SHOP_KEY, onShop);
  })();
  syncDoc('meta/packingCats', PACKING_KEY, null, function(cats){ if (cats) { packingCatsLive = cats; renderPackingCats(); refreshHomeSummary(); } });
})();
