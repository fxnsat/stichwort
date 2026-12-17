// Stichwort – Modus „Mehrere Handys“
// Ein Handy öffnet einen Raum (Spielleiter, liegt als Tisch in der Mitte),
// die anderen treten mit dem Code bei und werden zu Buzzern.
// Die Handys verbinden sich direkt (WebRTC über PeerJS); der Spielleiter
// entscheidet, wer zuerst gebuzzert hat.
(function () {
  'use strict';
  var SW = window.SW;
  var $ = function (id) { return document.getElementById(id); };
  var COLORS = ['#ff4d4d', '#ffd23f', '#34e0c4', '#a77bff', '#ff8a3d', '#4da3ff', '#ff6ec7', '#9be15d'];
  var MAX = COLORS.length;
  var PREFIX = 'stichwort-raum-v1-';
  var CODECHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  var PEERJS = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
  var PEERJS_SRI = 'sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu';

  var VIEWS = ['hLobby', 'hGame', 'cJoin', 'cPlay'];
  function show(v) {
    $('setup').hidden = true; $('game').hidden = true; $('mp').hidden = false;
    VIEWS.forEach(function (x) { $(x).hidden = x !== v; });
    $('mp').scrollTop = 0;
  }
  function loadPeer() {
    if (window.Peer) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = PEERJS; s.integrity = PEERJS_SRI; s.crossOrigin = 'anonymous';
      s.onload = res; s.onerror = function () { rej(new Error('Keine Verbindung zum Internet?')); };
      document.head.appendChild(s);
    });
  }
  var wake = null;
  function keepAwake() { try { if (navigator.wakeLock && !wake) navigator.wakeLock.request('screen').then(function (w) { wake = w; w.addEventListener('release', function () { wake = null; }); }).catch(function () {}); } catch (e) {} }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && !$('mp').hidden) keepAwake(); });
  function myKey() {
    var k = localStorage.getItem('stichwort-key');
    if (!k) { k = Math.random().toString(36).slice(2) + Date.now().toString(36); try { localStorage.setItem('stichwort-key', k); } catch (e) {} }
    return k;
  }
  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  // =====================================================================
  // SPIELLEITER
  // =====================================================================
  var H = null;

  function hostOpen() {
    var S = SW.S();
    H = { peer: null, code: '', players: [], phase: 'lobby', cat: 'Bereit?', letter: '', buzzer: -1, locked: [], deadline: 0, timer: null, used: {}, msg: '' };
    show('hLobby');
    $('hCode').textContent = '····'; $('hStatus').textContent = 'Raum wird geöffnet …'; $('hErr').textContent = '';
    $('hPlays').checked = !!S.mpHostPlays; $('hName').value = S.mpName || ''; $('hName').hidden = !S.mpHostPlays;
    syncHostPlayer(); hostRender(); keepAwake();
    loadPeer().then(tryCode).catch(function (e) { $('hStatus').textContent = 'Raum konnte nicht geöffnet werden. ' + e.message; });
  }
  function tryCode(attempt) {
    attempt = attempt || 0;
    var code = ''; for (var i = 0; i < 4; i++) code += CODECHARS[Math.floor(Math.random() * CODECHARS.length)];
    var peer = new Peer(PREFIX + code);
    peer.on('open', function () {
      if (!H || H.peer !== peer) return;
      H.code = code; $('hCode').textContent = code; $('hCodeSmall').textContent = 'Raum ' + code;
      $('hStatus').textContent = 'Die anderen öffnen Stichwort, tippen auf „Beitreten“ und geben den Code ein.';
    });
    peer.on('connection', function (conn) { hostConn(conn); });
    peer.on('disconnected', function () { if (H && H.peer === peer && !peer.destroyed) try { peer.reconnect(); } catch (e) {} });
    peer.on('error', function (e) {
      if (!H || H.peer !== peer) return;
      if (e.type === 'unavailable-id' && attempt < 5) { peer.destroy(); H.peer = null; tryCode(attempt + 1); return; }
      if (e.type === 'peer-unavailable') return;
      $('hStatus').textContent = 'Verbindungsproblem: ' + (e.type || e.message);
    });
    H.peer = peer;
  }
  function hostConn(conn) {
    conn.on('data', function (m) {
      if (!H || !m || typeof m !== 'object') return;
      if (m.t === 'hello') {
        var name = String(m.name || '').trim().slice(0, 14) || 'Spieler';
        var key = String(m.key || '').slice(0, 40);
        var p = H.players.filter(function (x) { return x.key === key; })[0];
        if (!p) {
          if (H.players.length >= MAX) { conn.send({ t: 'full' }); setTimeout(function () { conn.close(); }, 300); return; }
          p = { key: key, name: name, color: nextColor(), score: 0 };
          H.players.push(p);
          SW.tone(660, .12, 'square');
        }
        if (p.conn && p.conn !== conn) try { p.conn.close(); } catch (e) {}
        p.conn = conn; p.name = name; p.online = true;
        hostRender();
      } else if (m.t === 'buzz') {
        var idx = H.players.findIndex(function (x) { return x.conn === conn; });
        if (idx > -1) hostBuzz(idx);
      }
    });
    conn.on('close', function () {
      if (!H) return;
      H.players.forEach(function (p) { if (p.conn === conn) { p.online = false; p.conn = null; } });
      hostRender();
    });
  }
  function nextColor() {
    for (var i = 0; i < COLORS.length; i++) if (!H.players.some(function (p) { return p.color === COLORS[i]; })) return COLORS[i];
    return COLORS[0];
  }
  function syncHostPlayer() {
    var S = SW.S();
    var plays = $('hPlays').checked, idx = H.players.findIndex(function (p) { return p.key === 'host'; });
    var name = $('hName').value.trim() || 'Ich';
    if (plays && idx < 0) H.players.unshift({ key: 'host', name: name, color: nextColor(), score: 0, online: true, local: true });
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
    var S = SW.S(); SW.ensureAudio();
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
    H.cat = pick; H.letter = L; H.phase = 'armed'; H.locked = []; H.buzzer = -1;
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
    var idx = H.players.findIndex(function (p) { return p.key === 'host'; });
    if (idx > -1) hostBuzz(idx);
  });

  function playerRows(list, opts) {
    return list.map(function (p, i) {
      var cls = 'prow' + (p.online || p.local ? '' : ' off') + (opts && H.buzzer === i && H.phase === 'buzzed' ? ' hot' : '') + (opts && H.phase === 'armed' && H.locked.indexOf(i) > -1 ? ' lock' : '');
      return '<div class="' + cls + '"><span class="dot" style="background:' + p.color + '"></span><span class="pn">' + esc(p.name) + (p.local ? ' (dieses Handy)' : '') + (p.online || p.local ? '' : ' · weg') + '</span>' + (opts ? '<span class="ps">' + p.score + '</span>' : '') + '</div>';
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
    var ranked = H.players.slice();
    $('hScores').innerHTML = playerRows(ranked, true);
    var hi = H.players.findIndex(function (p) { return p.key === 'host'; });
    var hb = $('hBuzz'); hb.hidden = hi < 0;
    if (hi > -1) {
      hb.style.setProperty('--c', H.players[hi].color);
      hb.className = 'buzzer hostbuzz' + (ph !== 'armed' && !(ph === 'buzzed' && H.buzzer === hi) ? ' idle' : '') + (ph === 'armed' && H.locked.indexOf(hi) > -1 ? ' lock' : '') + (ph === 'buzzed' && H.buzzer === hi ? ' me' : '');
      hb.firstElementChild.textContent = ph === 'buzzed' && H.buzzer === hi ? 'Du!' : (ph === 'armed' && H.locked.indexOf(hi) > -1 ? 'Gesperrt' : 'BUZZ');
    }
    // an alle senden
    var pub = {
      t: 'state', phase: ph, cat: H.cat, letter: H.letter, buzzer: H.buzzer, locked: H.locked, msg: H.msg,
      left: ph === 'buzzed' ? Math.max(0, H.deadline - Date.now()) : 0, total: S.answerTime * 1000,
      players: H.players.map(function (p) { return { name: p.name, color: p.color, score: p.score }; })
    };
    H.players.forEach(function (p, i) { if (p.conn && p.conn.open) { try { p.conn.send(Object.assign({}, pub, { you: i })); } catch (e) {} } });
  }
  function hostClose() {
    if (!H) return;
    clearInterval(H.timer); SW.stopSpeech();
    try { H.peer && H.peer.destroy(); } catch (e) {}
    H = null;
  }

  // =====================================================================
  // MITSPIELER
  // =====================================================================
  var C = null;

  function joinOpen(code) {
    var S = SW.S();
    show('cJoin');
    $('cCode').value = code || ''; $('cName').value = S.mpName || ''; $('cErr').textContent = '';
    (code ? $('cName') : $('cCode')).focus();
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
  function clientConnect(code, name) {
    $('cErr').textContent = 'Verbinde …'; $('cGo').disabled = true;
    clientClose();
    C = { code: code, name: name, peer: null, conn: null, st: null, bar: null, closing: false };
    var mine = C;
    loadPeer().then(function () {
      if (C !== mine) return;
      var peer = new Peer(); C.peer = peer;
      var giveUp = setTimeout(function () { if (C === mine && !(C.conn && C.conn.open)) fail('Raum nicht gefunden. Stimmt der Code?'); }, 12000);
      peer.on('open', function () {
        if (C !== mine) return;
        var conn = peer.connect(PREFIX + code, { reliable: true }); C.conn = conn;
        conn.on('open', function () {
          clearTimeout(giveUp);
          conn.send({ t: 'hello', key: myKey(), name: name });
          $('cGo').disabled = false; $('cErr').textContent = '';
          $('cInfo').textContent = 'Raum ' + code;
          show('cPlay'); keepAwake(); clientRender();
        });
        conn.on('data', function (m) {
          if (C !== mine || !m) return;
          if (m.t === 'state') { C.st = m; clientRender(); }
          if (m.t === 'full') fail('Der Raum ist voll (maximal ' + MAX + ' Spieler).');
        });
        conn.on('close', function () { if (C === mine && !C.closing) lost(); });
      });
      peer.on('error', function (e) {
        if (C !== mine) return;
        if (e.type === 'peer-unavailable') fail('Raum nicht gefunden. Stimmt der Code?');
        else if (!(C.conn && C.conn.open)) fail('Verbindung klappt nicht (' + (e.type || 'Fehler') + ').');
      });
      peer.on('disconnected', function () { if (C === mine && !peer.destroyed) try { peer.reconnect(); } catch (e) {} });
    }).catch(function (e) { fail('Konnte nicht verbinden. ' + e.message); });
  }
  function fail(text) {
    clientClose();
    show('cJoin'); $('cErr').textContent = text; $('cGo').disabled = false;
  }
  function lost() {
    var code = C.code, name = C.name;
    clientClose();
    show('cJoin'); $('cCode').value = code; $('cName').value = name;
    $('cErr').textContent = 'Verbindung zum Spielleiter verloren. Tippe auf „Beitreten“, um zurückzukommen.';
    $('cGo').disabled = false;
  }
  function clientClose() {
    if (!C) return;
    C.closing = true; clearInterval(C.bar);
    try { C.conn && C.conn.close(); } catch (e) {}
    try { C.peer && C.peer.destroy(); } catch (e) {}
    C = null;
  }
  $('cBuzz').addEventListener('pointerdown', function (e) {
    e.preventDefault();
    if (!C || !C.st || C.st.phase !== 'armed' || C.st.locked.indexOf(C.st.you) > -1) return;
    try { C.conn.send({ t: 'buzz' }); } catch (x) {}
    SW.vib(40);
  });
  var lastPhase = '';
  function clientRender() {
    if (!C) return;
    var st = C.st, b = $('cBuzz');
    if (!st) { $('cLabel').textContent = '…'; $('cSub').textContent = 'Warte auf Spielleiter'; return; }
    var me = st.players[st.you] || { name: C.name, color: '#f4f1ea', score: 0 };
    b.style.setProperty('--c', me.color);
    var ph = st.phase, iBuzzed = ph === 'buzzed' && st.buzzer === st.you, iLocked = st.locked.indexOf(st.you) > -1;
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
