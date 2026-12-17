// Stichwort – Modus „Mehrere Handys“
// Ein Handy öffnet einen Raum (Spielleiter, liegt als Tisch in der Mitte),
// die anderen treten mit dem Code bei und werden zu Buzzern.
// Alle Handys verbinden sich über einen öffentlichen Vermittlungsserver (MQTT
// über WebSocket). Das klappt in jedem Netz, auch wenn die Handys in
// verschiedenen WLANs oder im Mobilfunk sind. Der Spielleiter hält den
// Spielstand und entscheidet, wer zuerst gebuzzert hat.
//
// Kanäle pro Raum:   <BASE><CODE>/state  Spielstand (Spielleiter → alle, bleibt gespeichert)
//                    <BASE><CODE>/up     hello / ping / buzz (Mitspieler → Spielleiter)
(function () {
  'use strict';
  var SW = window.SW;
  var $ = function (id) { return document.getElementById(id); };
  var COLORS = ['#ff4d4d', '#ffd23f', '#34e0c4', '#a77bff', '#ff8a3d', '#4da3ff', '#ff6ec7', '#9be15d'];
  var MAX = COLORS.length;
  var BASE = 'stichwort-fxnsat/v2/';
  var CODECHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  var BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
  var MQTTJS = 'https://cdn.jsdelivr.net/npm/mqtt@5.18.0/dist/mqtt.min.js';
  var MQTTJS_SRI = 'sha384-fPaUMi3iVOFDLUr6NLsuH7txZoGCxmmPYGMA00IgHv50R98C91hlsgiFF7MR08iR';
  var STALE = 6 * 3600 * 1000;   // ältere Räume gelten als frei
  var PING = 4000, OFFLINE = 13000;

  var VIEWS = ['hLobby', 'hGame', 'cJoin', 'cPlay'];
  function show(v) {
    $('setup').hidden = true; $('game').hidden = true; $('mp').hidden = false;
    VIEWS.forEach(function (x) { $(x).hidden = x !== v; });
    $('mp').scrollTop = 0;
  }
  function loadLib() {
    if (window.mqtt) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = MQTTJS; s.integrity = MQTTJS_SRI; s.crossOrigin = 'anonymous';
      s.onload = res; s.onerror = function () { rej(new Error('Keine Verbindung zum Internet?')); };
      document.head.appendChild(s);
    });
  }
  // Verbindet mit dem ersten Server, der antwortet.
  function connectBroker(i) {
    i = i || 0;
    return new Promise(function (res, rej) {
      var c = mqtt.connect(BROKERS[i], { connectTimeout: 6000, reconnectPeriod: 2000, keepalive: 20, clean: true });
      var done = false;
      c.once('connect', function () { done = true; res(c); });
      setTimeout(function () {
        if (done) return;
        try { c.end(true); } catch (e) {}
        if (i + 1 < BROKERS.length) connectBroker(i + 1).then(res, rej);
        else rej(new Error('Kein Vermittlungsserver erreichbar.'));
      }, 7000);
    });
  }
  function pub(c, topic, obj, retain) { try { c.publish(topic, JSON.stringify(obj), { qos: 1, retain: !!retain }); } catch (e) {} }
  function parse(buf) { try { return JSON.parse(buf.toString()); } catch (e) { return null; } }

  var wake = null;
  function keepAwake() { try { if (navigator.wakeLock && !wake) navigator.wakeLock.request('screen').then(function (w) { wake = w; w.addEventListener('release', function () { wake = null; }); }).catch(function () {}); } catch (e) {} }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && !$('mp').hidden) keepAwake(); });
  function myKey() {
    var k = localStorage.getItem('stichwort-key');
    if (!k) { k = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); try { localStorage.setItem('stichwort-key', k); } catch (e) {} }
    return k;
  }
  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  // =====================================================================
  // SPIELLEITER
  // =====================================================================
  var H = null;

  function hostOpen() {
    var S = SW.S();
    H = { c: null, code: '', players: [], phase: 'lobby', cat: 'Bereit?', letter: '', buzzer: -1, locked: [], deadline: 0, timer: null, used: {}, msg: '', watch: null };
    var mine = H;
    show('hLobby');
    $('hCode').textContent = '····'; $('hStatus').textContent = 'Raum wird geöffnet …'; $('hErr').textContent = '';
    $('hPlays').checked = !!S.mpHostPlays; $('hName').value = S.mpName || ''; $('hName').hidden = !S.mpHostPlays;
    syncHostPlayer(); hostRender(); keepAwake();
    loadLib().then(function () { return connectBroker(); }).then(function (c) {
      if (H !== mine) { c.end(true); return; }
      H.c = c;
      c.on('message', hostMessage);
      c.on('connect', function () { if (H === mine && H.code) { c.subscribe(BASE + H.code + '/up', { qos: 1 }); hostRender(); } });
      c.on('offline', function () { if (H === mine) $('hStatus').textContent = 'Verbindung weg, versuche es erneut …'; });
      return claimCode(c, 0);
    }).then(function () {
      if (H !== mine) return;
      $('hCode').textContent = H.code; $('hCodeSmall').textContent = 'Raum ' + H.code;
      $('hStatus').textContent = 'Die anderen öffnen Stichwort, tippen auf „Beitreten“ und geben den Code ein.';
      H.watch = setInterval(checkOnline, 3000);
      hostRender();
    }).catch(function (e) { if (H === mine) $('hStatus').textContent = 'Raum konnte nicht geöffnet werden. ' + e.message; });
  }
  // Sucht einen Code, der gerade nicht benutzt wird.
  function claimCode(c, attempt) {
    var code = ''; for (var i = 0; i < 4; i++) code += CODECHARS[Math.floor(Math.random() * CODECHARS.length)];
    var topic = BASE + code + '/state';
    return new Promise(function (res, rej) {
      var busy = false;
      var onMsg = function (t, buf) { if (t !== topic) return; var m = parse(buf); if (m && m.phase !== 'closed' && Date.now() - (m.ts || 0) < STALE) busy = true; };
      c.on('message', onMsg);
      c.subscribe(topic, { qos: 1 });
      setTimeout(function () {
        c.removeListener('message', onMsg); c.unsubscribe(topic);
        if (busy && attempt < 6) return claimCode(c, attempt + 1).then(res, rej);
        H.code = code;
        c.subscribe(BASE + code + '/up', { qos: 1 });
        res();
      }, 1200);
    });
  }
  function hostMessage(topic, buf) {
    if (!H || topic !== BASE + H.code + '/up') return;
    var m = parse(buf); if (!m || typeof m !== 'object') return;
    var id = String(m.id || '').slice(0, 40); if (!id || id === 'host') return;
    var idx = H.players.findIndex(function (p) { return p.id === id; });
    var p = H.players[idx];
    if (m.t === 'hello') {
      var name = String(m.name || '').trim().slice(0, 14) || 'Spieler';
      if (!p) {
        if (H.players.length >= MAX) { pub(H.c, BASE + H.code + '/full/' + id, { t: 'full' }); return; }
        p = { id: id, name: name, color: nextColor(), score: 0 };
        H.players.push(p);
        SW.tone(660, .12, 'square');
      }
      p.name = name; p.online = true; p.seen = Date.now();
      hostRender();
    } else if (p && m.t === 'ping') {
      p.seen = Date.now();
      if (!p.online) { p.online = true; hostRender(); }
    } else if (p && m.t === 'buzz') {
      p.seen = Date.now(); p.online = true;
      hostBuzz(idx);
    }
  }
  function checkOnline() {
    if (!H) return;
    var changed = false, now = Date.now();
    H.players.forEach(function (p) { if (!p.local && p.online && now - p.seen > OFFLINE) { p.online = false; changed = true; } });
    if (changed) hostRender();
  }
  function nextColor() {
    for (var i = 0; i < COLORS.length; i++) if (!H.players.some(function (p) { return p.color === COLORS[i]; })) return COLORS[i];
    return COLORS[0];
  }
  function syncHostPlayer() {
    var S = SW.S();
    var plays = $('hPlays').checked, idx = H.players.findIndex(function (p) { return p.id === 'host'; });
    var name = $('hName').value.trim() || 'Spielleiter';
    if (plays && idx < 0) H.players.unshift({ id: 'host', name: name, color: nextColor(), score: 0, online: true, local: true });
    if (plays && idx > -1) H.players[idx].name = name;
    if (!plays && idx > -1) H.players.splice(idx, 1);
    S.mpHostPlays = plays; S.mpName = $('hName').value.trim(); SW.save();
  }
  $('hPlays').addEventListener('change', function () { $('hName').hidden = !$('hPlays').checked; syncHostPlayer(); hostRender(); });
  $('hName').addEventListener('input', function () { syncHostPlayer(); hostRender(); });
  $('hShare').addEventListener('click', function () {
    if (!H || !H.code) return;
    var url = location.origin + location.pathname + '?raum=' + H.code;
    var data = { title: 'Stichwort', text: 'Komm in meinen Stichwort-Raum ' + H.code, url: url };
    if (navigator.share) navigator.share(data).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { $('hStatus').textContent = 'Link kopiert: ' + url; });
  });
  $('hStart').addEventListener('click', function () {
    SW.ensureAudio();
    H.players.forEach(function (p) { p.score = 0; });
    H.phase = 'ready'; H.cat = 'Bereit?'; H.letter = ''; H.msg = ''; H.used = {}; H.locked = []; H.buzzer = -1;
    show('hGame'); hostRender();
  });
  $('hAgain').addEventListener('click', function () { $('hStart').click(); });

  function hostDraw() {
    var S = SW.S(); SW.ensureAudio(); SW.stopSpeech(); clearInterval(H.timer);
    var all = SW.pool();
    if (!all.length) { H.msg = 'Keine Kategorien gewählt.'; hostRender(); return; }
    var left = all.filter(function (x) { return !H.used[x]; }); if (!left.length) { H.used = {}; left = all; }
    var pick = left[Math.floor(Math.random() * left.length)]; H.used[pick] = true;
    var L = S.letter ? SW.LETTERS[Math.floor(Math.random() * SW.LETTERS.length)] : '';
    H.cat = pick; H.letter = L; H.phase = 'armed'; H.locked = []; H.buzzer = -1; H.msg = '';
    hostRender();
    (L ? SW.sayClip('buchstabe-' + L.toLowerCase(), 'Buchstabe ' + L) : Promise.resolve())
      .then(function () { if (H && H.phase === 'armed' && H.cat === pick) return SW.sayClip(SW.slug(pick), pick); });
  }
  function hostBuzz(idx) {
    if (!H || H.phase !== 'armed' || H.locked.indexOf(idx) > -1) return;
    var S = SW.S(); SW.stopSpeech(); SW.ensureAudio();
    H.phase = 'buzzed'; H.buzzer = idx;
    SW.tone(300 + (idx % 4) * 130, .28, 'sawtooth'); SW.vib(60);
    var total = S.answerTime * 1000; H.deadline = Date.now() + total;
    clearInterval(H.timer);
    H.timer = setInterval(function () {
      var l = Math.max(0, H.deadline - Date.now());
      $('hBar').style.width = (l / total * 100) + '%';
      if (l <= 0) { clearInterval(H.timer); hostJudge(false); }
    }, 80);
    hostRender();
  }
  function hostJudge(ok) {
    if (!H || H.phase !== 'buzzed') return;
    var S = SW.S(); clearInterval(H.timer);
    var p = H.players[H.buzzer];
    if (ok) {
      p.score++;
      SW.tone(523, .12, 'square', 0); SW.tone(659, .12, 'square', .12); SW.tone(784, .3, 'square', .24); SW.vib([40, 40, 40]);
      if (S.target && p.score >= S.target) { H.phase = 'over'; H.cat = p.name + ' gewinnt!'; H.letter = ''; }
      else { H.phase = 'result'; H.msg = '+1 für ' + p.name; }
    } else {
      SW.tone(150, .5, 'sawtooth'); SW.vib(200);
      H.locked.push(H.buzzer);
      var open = H.players.filter(function (x, i) { return H.locked.indexOf(i) < 0 && (x.online || x.local); }).length;
      if (open === 0) { H.phase = 'result'; H.msg = 'Keiner wusste es'; }
      else { H.phase = 'armed'; H.buzzer = -1; }
    }
    hostRender();
  }
  $('hDraw').addEventListener('click', hostDraw);
  $('hOk').addEventListener('click', function () { hostJudge(true); });
  $('hBad').addEventListener('click', function () { hostJudge(false); });
  $('hBuzz').addEventListener('pointerdown', function (e) {
    e.preventDefault();
    var idx = H.players.findIndex(function (p) { return p.id === 'host'; });
    if (idx > -1) hostBuzz(idx);
  });

  function playerRows(list, scores) {
    return list.map(function (p, i) {
      var cls = 'prow' + (p.online || p.local ? '' : ' off') + (scores && H.buzzer === i && H.phase === 'buzzed' ? ' hot' : '') + (scores && H.phase === 'armed' && H.locked.indexOf(i) > -1 ? ' lock' : '');
      return '<div class="' + cls + '"><span class="dot" style="background:' + p.color + '"></span><span class="pn">' + esc(p.name) + (p.local ? ' (dieses Handy)' : '') + (p.online || p.local ? '' : ' · weg') + '</span>' + (scores ? '<span class="ps">' + p.score + '</span>' : '') + '</div>';
    }).join('');
  }
  function hostRender() {
    if (!H) return;
    var S = SW.S();
    // Raum
    $('hLobbyList').innerHTML = H.players.length ? playerRows(H.players, false) : '<p class="center">Noch niemand da.</p>';
    $('hStart').disabled = H.players.length < 2;
    $('hErr').textContent = H.players.length < 2 ? 'Mindestens zwei Spieler.' : '';
    // Spiel
    var ph = H.phase;
    document.querySelectorAll('#hTable [data-p]').forEach(function (b) { b.hidden = b.dataset.p.split(' ').indexOf(ph) < 0; });
    $('hCat').textContent = H.cat; $('hLetter').textContent = H.letter ? 'Buchstabe ' + H.letter : '';
    $('hMsg').textContent = H.msg; $('hDraw').textContent = ph === 'result' ? 'Nächste Karte' : 'Karte ziehen';
    var bp = ph === 'buzzed' ? H.players[H.buzzer] : null;
    $('hTable').style.setProperty('--bc', bp ? bp.color : '#f4f1ea');
    if (bp) $('hWho').textContent = bp.name + ' antwortet';
    if (ph === 'over') $('hWinner').textContent = 'Spiel vorbei';
    $('hScores').innerHTML = playerRows(H.players, true);
    var hi = H.players.findIndex(function (p) { return p.id === 'host'; });
    var hb = $('hBuzz'); hb.hidden = hi < 0;
    if (hi > -1) {
      hb.style.setProperty('--c', H.players[hi].color);
      hb.className = 'buzzer hostbuzz' + (ph !== 'armed' && !(ph === 'buzzed' && H.buzzer === hi) ? ' idle' : '') + (ph === 'armed' && H.locked.indexOf(hi) > -1 ? ' lock' : '') + (ph === 'buzzed' && H.buzzer === hi ? ' me' : '');
      hb.firstElementChild.textContent = ph === 'buzzed' && H.buzzer === hi ? 'Du!' : (ph === 'armed' && H.locked.indexOf(hi) > -1 ? 'Gesperrt' : 'BUZZ');
    }
    // an alle senden
    if (H.c && H.code) pub(H.c, BASE + H.code + '/state', {
      ts: Date.now(), phase: ph, cat: H.cat, letter: H.letter, buzzer: H.buzzer, locked: H.locked, msg: H.msg,
      left: ph === 'buzzed' ? Math.max(0, H.deadline - Date.now()) : 0, total: S.answerTime * 1000,
      players: H.players.map(function (p) { return { id: p.id, name: p.name, color: p.color, score: p.score }; })
    }, true);
  }
  function hostClose() {
    if (!H) return;
    var h = H; H = null;
    clearInterval(h.timer); clearInterval(h.watch); SW.stopSpeech();
    if (h.c) {
      if (h.code) pub(h.c, BASE + h.code + '/state', { ts: Date.now(), phase: 'closed' }, true);
      setTimeout(function () { try { h.c.end(); } catch (e) {} }, 500);
    }
  }

  // =====================================================================
  // MITSPIELER
  // =====================================================================
  var C = null;

  function joinOpen(code) {
    var S = SW.S();
    show('cJoin');
    $('cCode').value = code || ''; $('cName').value = S.mpName || ''; $('cErr').textContent = ''; $('cGo').disabled = false;
  }
  $('cCode').addEventListener('input', function () { this.value = this.value.toUpperCase().replace(/[^A-Z]/g, ''); });
  $('cGo').addEventListener('click', function () {
    var code = $('cCode').value.trim().toUpperCase(), name = $('cName').value.trim();
    if (code.length !== 4) { $('cErr').textContent = 'Der Code hat vier Buchstaben.'; return; }
    if (!name) { $('cErr').textContent = 'Wie heißt du?'; return; }
    var S = SW.S(); S.mpName = name; SW.save();
    SW.ensureAudio();
    clientConnect(code, name);
  });
  // Sucht den Raum auf allen Servern nacheinander.
  function findRoom(code, i) {
    i = i || 0;
    if (i >= BROKERS.length) return Promise.reject(new Error('Raum nicht gefunden. Stimmt der Code, und ist der Raum auf dem anderen Handy noch offen?'));
    return new Promise(function (res, rej) {
      var c = mqtt.connect(BROKERS[i], { connectTimeout: 6000, reconnectPeriod: 2000, keepalive: 20, clean: true });
      var topic = BASE + code + '/state', done = false;
      var finish = function (ok, st) {
        if (done) return; done = true;
        c.removeListener('message', onMsg);
        if (ok) res({ c: c, st: st });
        else { try { c.end(true); } catch (e) {} findRoom(code, i + 1).then(res, rej); }
      };
      var onMsg = function (t, buf) {
        if (t !== topic) return;
        var m = parse(buf);
        if (m && m.phase !== 'closed' && Date.now() - (m.ts || 0) < STALE) finish(true, m);
        else finish(false);
      };
      c.on('message', onMsg);
      c.once('connect', function () { c.subscribe(topic, { qos: 1 }); });
      setTimeout(function () { finish(false); }, 6000);
    });
  }
  function clientConnect(code, name) {
    $('cErr').textContent = 'Suche Raum …'; $('cGo').disabled = true;
    clientClose();
    var id = myKey();
    C = { code: code, name: name, id: id, c: null, st: null, bar: null, ping: null };
    var mine = C;
    loadLib().then(function () { return findRoom(code); }).then(function (r) {
      if (C !== mine) { r.c.end(true); return; }
      var c = C.c = r.c, up = BASE + code + '/up';
      C.st = r.st;
      c.on('message', function (t, buf) {
        if (C !== mine) return;
        if (t === BASE + code + '/state') {
          var m = parse(buf); if (!m) return;
          if (m.phase === 'closed') { ended('Der Spielleiter hat das Spiel beendet.'); return; }
          C.st = m; clientRender();
        } else if (t === BASE + code + '/full/' + id) ended('Der Raum ist voll (maximal ' + MAX + ' Spieler).');
      });
      c.subscribe(BASE + code + '/full/' + id, { qos: 1 });
      var hello = function () { pub(c, up, { t: 'hello', id: id, name: name }); };
      hello();
      c.on('connect', function () { if (C === mine) { c.subscribe(BASE + code + '/state', { qos: 1 }); hello(); $('cInfo').textContent = 'Raum ' + code; } });
      c.on('offline', function () { if (C === mine) $('cInfo').textContent = 'Verbindung weg …'; });
      // regelmäßig melden; solange der Spielleiter uns noch nicht kennt, erneut „hallo“ sagen
      C.ping = setInterval(function () {
        if (C !== mine) return;
        var known = C.st && C.st.players && C.st.players.some(function (p) { return p.id === id; });
        if (known) pub(c, up, { t: 'ping', id: id }); else hello();
      }, PING);
      $('cGo').disabled = false; $('cErr').textContent = '';
      $('cInfo').textContent = 'Raum ' + code;
      show('cPlay'); keepAwake(); clientRender();
    }).catch(function (e) {
      if (C !== mine) return;
      clientClose(); show('cJoin'); $('cErr').textContent = e.message; $('cGo').disabled = false;
    });
  }
  function ended(text) {
    var code = C ? C.code : '';
    clientClose();
    show('cJoin'); $('cCode').value = code; $('cErr').textContent = text; $('cGo').disabled = false;
  }
  function clientClose() {
    if (!C) return;
    var c = C; C = null;
    clearInterval(c.bar); clearInterval(c.ping);
    try { c.c && c.c.end(true); } catch (e) {}
  }
  $('cBuzz').addEventListener('pointerdown', function (e) {
    e.preventDefault();
    if (!C || !C.st || C.st.phase !== 'armed') return;
    var you = C.st.players.findIndex(function (p) { return p.id === C.id; });
    if (you < 0 || C.st.locked.indexOf(you) > -1) return;
    pub(C.c, BASE + C.code + '/up', { t: 'buzz', id: C.id });
    SW.vib(40);
  });
  var lastPhase = '';
  function clientRender() {
    if (!C) return;
    var st = C.st, b = $('cBuzz');
    var you = st && st.players ? st.players.findIndex(function (p) { return p.id === C.id; }) : -1;
    if (!st || you < 0) { b.className = 'buzzer idle'; $('cLabel').textContent = '…'; $('cSub').textContent = 'Melde mich beim Spielleiter an'; return; }
    var me = st.players[you];
    b.style.setProperty('--c', me.color);
    var ph = st.phase, iBuzzed = ph === 'buzzed' && st.buzzer === you, iLocked = st.locked.indexOf(you) > -1;
    var cat = ph === 'lobby' ? 'Gleich geht’s los …' : st.cat;
    $('cCat').textContent = (st.letter && (ph === 'armed' || ph === 'buzzed') ? 'Buchstabe ' + st.letter + ' · ' : '') + cat;
    var label, sub = me.name + ' · ' + me.score + (me.score === 1 ? ' Punkt' : ' Punkte');
    if (ph === 'armed') label = iLocked ? 'Gesperrt' : 'BUZZ';
    else if (ph === 'buzzed') label = iBuzzed ? 'Du!' : (st.players[st.buzzer] || {}).name + ' antwortet';
    else if (ph === 'result') label = st.msg || 'Gleich kommt die nächste Karte';
    else if (ph === 'over') label = 'Spiel vorbei';
    else label = 'Bereit';
    $('cLabel').textContent = label; $('cSub').textContent = sub;
    $('cLabel').style.fontSize = label.length > 8 ? 'clamp(26px,8vw,40px)' : '';
    b.className = 'buzzer' + (ph !== 'armed' && !iBuzzed ? ' idle' : '') + (ph === 'armed' && iLocked ? ' lock' : '') + (iBuzzed ? ' me' : '');
    if (iBuzzed && lastPhase !== 'buzzed') SW.vib([80, 40, 80]);
    lastPhase = ph;
    // Antwortzeit-Balken
    clearInterval(C.bar);
    $('cBarBox').style.visibility = ph === 'buzzed' ? 'visible' : 'hidden';
    if (ph === 'buzzed') {
      var end = Date.now() + st.left, total = st.total || 8000, bar = $('cBar');
      $('cBarBox').style.setProperty('--bc', (st.players[st.buzzer] || {}).color || '#f4f1ea');
      C.bar = setInterval(function () { var l = Math.max(0, end - Date.now()); bar.style.width = (l / total * 100) + '%'; if (l <= 0) clearInterval(C.bar); }, 80);
    }
  }

  // =====================================================================
  // Menü
  // =====================================================================
  function leave() {
    if (H && H.phase !== 'lobby' && !confirm('Spiel für alle beenden?')) return;
    hostClose(); clientClose();
    try { wake && wake.release(); } catch (e) {}
    if (location.search) history.replaceState(null, '', location.pathname);
    $('mp').hidden = true; SW.toSetup();
  }
  document.querySelectorAll('#mp [data-leave]').forEach(function (b) { b.addEventListener('click', leave); });
  $('mpHost').addEventListener('click', hostOpen);
  $('mpJoin').addEventListener('click', function () { joinOpen(''); });
  var m = /[?&]raum=([A-Za-z]{4})/.exec(location.search);
  if (m) joinOpen(m[1].toUpperCase());
})();
