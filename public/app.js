'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin almacenamiento */ } }
  };

  let token = store.get('sm.token', '');
  if (!/^[a-f0-9]{32}$/.test(token)) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    store.set('sm.token', token);
  }
  let favs = store.get('sm.favs', []);
  if (!Array.isArray(favs)) favs = [];

  let S = null, myPid = null, code = null, lastCard = null, prevPids = null, wasMine = false, firstState = false;
  const socket = io();
  const views = ['home', 'invite', 'lobby', 'game'];
  const show = v => views.forEach(x => { $('v-' + x).hidden = x !== v; });

  let tt;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, 3500);
  }

  const pathCode = () => { const m = location.pathname.match(/^\/s\/([A-Za-z0-9]{4})\/?$/); return m ? m[1].toUpperCase() : null; };
  const joinUrl = () => location.origin + '/s/' + S.code;
  const qrSrc = () => '/qr/' + S.code + '.svg';
  const meP = () => S.players.find(p => p.pid === myPid);
  const canHost = () => { const me = meP(); return !!me && (me.host || (S.hostAway && !me.mesa)); };

  function showPanel(id) { ['hchoose', 'hcreate', 'hjoin'].forEach(x => { $(x).hidden = x !== id; }); }
  function initHome() {
    show('home');
    showPanel('hchoose');
    $('hname').value = store.get('sm.name', '');
    $('jname').value = store.get('sm.name', '');
    const last = store.get('sm.room', '');
    $('bback').hidden = !last;
    if (last) $('bback').textContent = 'Volver a la sala ' + last;
  }
  function initInvite(c) {
    show('invite');
    $('icode').textContent = c;
    $('iname').value = store.get('sm.name', '');
  }
  function enter(r) {
    code = r.code; myPid = r.pid; prevPids = null; firstState = true;
    store.set('sm.room', code);
    if (location.pathname !== '/s/' + code) history.replaceState(null, '', '/s/' + code);
    if (S && S.code === code) render();
  }
  function failed(msg) {
    code = null; S = null; myPid = null;
    store.set('sm.room', '');
    toast(msg);
    const pc = pathCode();
    if (pc) initInvite(pc); else initHome();
  }
  function exitRoom(msg) {
    code = null; S = null; myPid = null;
    store.set('sm.room', '');
    history.replaceState(null, '', '/');
    if (msg) toast(msg);
    initHome();
  }

  function create(mesa) {
    const name = $('hname').value.trim();
    if (!mesa && !name) { toast('Escribe tu nombre para crear la sala.'); $('hname').focus(); return; }
    if (name) store.set('sm.name', name);
    socket.emit('create', { name, token, mesa }, r => (r.ok ? enter(r) : toast(r.error)));
  }
  function join(c, name) {
    if (name) store.set('sm.name', name);
    socket.emit('join', { code: c, name, token }, r => (r.ok ? enter(r) : failed(r.error)));
  }

  // ---------- Render ----------
  function render() {
    if (!S || !code || S.code !== code) return;
    const me = meP();
    if (!me) return;
    document.body.classList.toggle('mesa', !!me.mesa);
    if (S.phase === 'lobby') renderLobby(); else renderGame();
  }

  function renderLobby() {
    show('lobby');
    const host = canHost();
    $('lcode').textContent = S.code;
    $('lh2').textContent = `Quiénes están (${S.players.filter(p => !p.mesa && p.connected).length})`;
    if ($('qr').dataset.code !== S.code) { $('qr').src = qrSrc(); $('qr').dataset.code = S.code; }
    $('llink').textContent = joinUrl().replace(/^https?:\/\//, '');
    $('lplayers').innerHTML = S.players.map(p => {
      const tags = [p.host ? 'anfitrión' : '', p.mesa ? 'pantalla de mesa' : '', p.connected ? '' : 'desconectado'].filter(Boolean).join(' · ');
      const kick = host && p.pid !== myPid ? `<button data-pid="${esc(p.pid)}" aria-label="Sacar a ${esc(p.name)} de la sala">×</button>` : '';
      return `<li class="${p.connected ? '' : 'off'}"><span>${esc(p.name)}${p.pid === myPid ? ' (tú)' : ''}</span><small>${tags}</small>${kick}</li>`;
    }).join('');
    $('lcats').innerHTML = S.catInfo.map(c =>
      `<button class="chip" style="--c:${esc(c.c)}" data-k="${esc(c.k)}" aria-pressed="${S.cats.includes(c.k)}" ${host ? '' : 'disabled'}>${esc(c.n)} <small>${c.count}</small></button>`
    ).join('');
    const n = S.players.filter(p => !p.mesa && p.connected).length;
    $('bstart').hidden = !host;
    $('bstart').disabled = n < 1;
    $('bstart').textContent = n < 2 ? 'Empezar' : `Empezar con ${n} personas`;
    $('lwait').textContent = host
      ? (n < 1 ? 'Esperando que entre alguien a jugar…' : n < 2 ? 'Se puede jugar desde una persona, pero es mejor de a dos o más.' : '')
      : 'Esperando que el anfitrión empiece…';
    lastCard = null;
  }

  function renderGame() {
    show('game');
    const host = canHost(), end = S.phase === 'end';
    const turn = S.players.find(p => p.pid === S.turnPid);
    const mine = !!turn && turn.pid === myPid;
    const c = S.card, card = $('card');
    const key = end ? 'end' : (c ? c.id : 'none');

    if (end) {
      card.innerHTML = `<div class="top" style="--c:var(--acc)"><span>Fin del mazo</span><span>${S.total} de ${S.total}</span></div>
        <div class="body"><p class="q">Se acabaron las cartas. ¿Qué respuesta de hoy se van a llevar?</p></div>
        <div class="foot"><span>${host ? 'Toca "Otra ronda" para barajar de nuevo' : 'El anfitrión puede empezar otra ronda'}</span></div>`;
    } else if (c) {
      const fav = favs.some(f => f.id === c.id);
      const who = turn ? (mine ? 'Te toca responder' : 'Responde ' + esc(turn.name)) : 'Carta ' + c.num;
      card.innerHTML = `<div class="top" style="--c:${esc(c.color)}"><span>${esc(c.catName)}</span><span>${S.pos + 1} de ${S.total}</span></div>
        <div class="body"><p class="q">${esc(c.q)}</p></div>
        <div class="foot"><span>${who}</span><button class="star" id="star" aria-pressed="${fav}" aria-label="${fav ? 'Quitar de favoritas' : 'Guardar en favoritas'}">${fav ? '★' : '☆'}</button></div>`;
    }
    if (key !== lastCard) { resetCard(); card.classList.remove('in'); void card.offsetWidth; card.classList.add('in'); lastCard = key; }

    const bar = $('gbar');
    bar.className = 'turnbar' + (mine ? ' mine' : turn && !turn.connected ? ' away' : '');
    bar.textContent = end ? 'Ronda terminada' : !turn ? 'Esperando jugadores…'
      : mine ? '¡Te toca!' : `Le toca a ${turn.name}${turn.connected ? '' : ' (se desconectó)'}`;
    $('gturn').innerHTML = end ? 'Ronda terminada'
      : !turn ? 'Esperando jugadores…'
      : mine ? '<b>¡Es tu turno!</b> Lee la pregunta en voz alta y responde.'
      : turn.connected ? `Escucha a <b>${esc(turn.name)}</b>. Cuando termine, la siguiente carta aparece sola.`
      : `<b>${esc(turn.name)}</b> se desconectó. Pueden saltar su turno.`;

    const nx = nextName();
    $('bnext').hidden = end || !(mine || host);
    $('bnext').innerHTML = mine
      ? `Listo, siguiente<small>${nx === null ? 'Sigues tú' : 'Pasa el turno a ' + esc(nx)}</small>`
      : `Siguiente carta<small>Termina el turno de ${esc(turn ? turn.name : '')}</small>`;
    $('bpass').hidden = end || !mine;
    $('bpass').innerHTML = 'Paso, otra carta<small>La sigues tú</small>';
    $('ghint').hidden = !(mine && !end && !store.get('sm.hint', 0));
    card.classList.toggle('swipe', mine && !end);
    if (mine && !wasMine && !end) {
      try { if (navigator.vibrate) navigator.vibrate([80, 60, 80]); } catch (e) { /* sin vibración */ }
    }
    wasMine = mine && !end;
    document.title = wasMine ? '¡Te toca! · Sobremesa' : 'Sobremesa';
    $('bskip').hidden = end || !turn || mine || turn.connected;
    $('blobby').hidden = !host;
    $('blobby').textContent = end ? 'Otra ronda' : 'Sala';
    $('blobby').setAttribute('aria-label', end ? 'Empezar otra ronda' : 'Volver a la sala');

    const done = end ? S.total : S.pos + 1;
    $('gfill').style.width = (S.total ? done / S.total * 100 : 0) + '%';
    $('gcount').textContent = `${done} de ${S.total} cartas`;
    $('gcode').textContent = S.code;
    $('gplayers').innerHTML = S.players.filter(p => !p.mesa).map(p =>
      `<span class="pl${p.pid === S.turnPid ? ' on' : ''}${p.connected ? '' : ' off'}">${esc(p.name)}${p.pid === myPid ? ' (tú)' : ''}</span>`
    ).join('');
    renderFavs();
  }

  function renderFavs() {
    $('bfavs').textContent = `Favoritas (${favs.length})`;
    $('favs').innerHTML = favs.length
      ? favs.map(f => `<li style="--c:${esc(f.color)}">${esc(f.q)}</li>`).join('')
      : '<li class="empty">Toca la estrella de una carta para guardarla aquí. Se guardan solo en este dispositivo.</li>';
  }

  function toggleFav() {
    const c = S && S.card;
    if (!c) return;
    favs = favs.some(f => f.id === c.id) ? favs.filter(f => f.id !== c.id) : [...favs, { id: c.id, q: c.q, color: c.color }];
    store.set('sm.favs', favs);
    render();
  }

  // ---------- Eventos ----------
  $('cnew').onclick = () => { showPanel('hcreate'); $('hname').focus(); };
  $('cjoin').onclick = () => { showPanel('hjoin'); $('hcode').focus(); };
  document.addEventListener('click', e => { if (e.target.closest('[data-home]')) showPanel('hchoose'); });
  $('bcreate').onclick = () => create(false);
  $('bmesa').onclick = () => create(true);
  $('hname').onkeydown = e => { if (e.key === 'Enter') create(false); };
  $('fjoin').onsubmit = e => {
    e.preventDefault();
    const c = $('hcode').value.trim().toUpperCase(), n = $('jname').value.trim();
    if (c.length !== 4) { toast('El código tiene 4 caracteres.'); return $('hcode').focus(); }
    if (!n) { toast('Escribe tu nombre.'); return $('jname').focus(); }
    join(c, n);
  };
  $('bback').onclick = () => { const c = store.get('sm.room', ''); if (c) join(c, store.get('sm.name', '')); };
  $('bjoin').onclick = () => {
    const n = $('iname').value.trim();
    if (!n) { toast('Escribe tu nombre.'); return $('iname').focus(); }
    join($('icode').textContent, n);
  };
  $('iname').onkeydown = e => { if (e.key === 'Enter') $('bjoin').click(); };
  $('bstart').onclick = () => socket.emit('start');
  $('bnext').onclick = sendNext;
  $('bpass').onclick = () => socket.emit('next', { pass: true });
  $('bskip').onclick = () => socket.emit('skipTurn');
  $('blobby').onclick = () => socket.emit('lobby');
  $('bleave').onclick = () => { socket.emit('leaveRoom'); exitRoom(); };
  $('bcopy').onclick = async () => {
    const u = joinUrl();
    try { await navigator.clipboard.writeText(u); toast('Enlace copiado.'); } catch (e) { toast(u); }
  };
  $('binvite').onclick = () => {
    $('dqrimg').src = qrSrc(); $('dcode').textContent = S.code;
    if ($('dqr').showModal) $('dqr').showModal(); else $('dqr').setAttribute('open', '');
  };
  $('bclose').onclick = () => $('dqr').close();
  $('bfavs').onclick = () => { renderFavs(); if ($('dfavs').showModal) $('dfavs').showModal(); else $('dfavs').setAttribute('open', ''); };
  $('bfclose').onclick = () => $('dfavs').close();
  $('lcats').onclick = e => {
    const b = e.target.closest('button[data-k]');
    if (!b || b.disabled) return;
    const k = b.dataset.k;
    const next = S.cats.includes(k) ? S.cats.filter(x => x !== k) : [...S.cats, k];
    if (!next.length) return toast('Deja al menos una categoría.');
    socket.emit('cats', next);
  };
  $('lplayers').onclick = e => { const b = e.target.closest('button[data-pid]'); if (b) socket.emit('kick', b.dataset.pid); };
  $('card').onclick = e => { if (e.target.closest('#star')) toggleFav(); };
  document.addEventListener('keydown', e => {
    if (!S || S.phase !== 'playing' || !onb.hidden || e.target.closest('input,textarea,button,summary,dialog')) return;
    if ((e.key === 'ArrowRight' || e.key === ' ') && !$('bnext').hidden) { e.preventDefault(); $('bnext').click(); }
  });


  // ---------- Guía de inicio ----------
  const onb = $('onb'), track = $('onb-track'), slides = Array.from(track.children);
  let onbIdx = 0;
  $('onb-dots').innerHTML = slides.map(() => '<i></i>').join('');
  const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function onbUpdate() {
    onbIdx = Math.max(0, Math.min(slides.length - 1, Math.round(track.scrollLeft / (track.clientWidth || 1))));
    $('onb-step').textContent = `${onbIdx + 1} de ${slides.length}`;
    Array.from($('onb-dots').children).forEach((d, k) => d.classList.toggle('on', k === onbIdx));
    slides.forEach((s, k) => s.classList.toggle('on', k === onbIdx));
    $('onb-prev').style.visibility = onbIdx ? 'visible' : 'hidden';
    $('onb-next').textContent = onbIdx === slides.length - 1 ? '¡A jugar!' : 'Siguiente';
  }
  const onbGo = i => track.scrollTo({ left: i * track.clientWidth, behavior: reduce() ? 'auto' : 'smooth' });
  function openOnb() {
    onb.hidden = false;
    document.body.style.overflow = 'hidden';
    track.scrollLeft = 0;
    slides.forEach(s => s.classList.remove('on'));
    onbUpdate();
    $('onb-next').focus();
  }
  function closeOnb() {
    onb.hidden = true;
    document.body.style.overflow = '';
    store.set('sm.onb', 1);
  }
  track.addEventListener('scroll', onbUpdate, { passive: true });
  $('onb-next').onclick = () => (onbIdx === slides.length - 1 ? closeOnb() : onbGo(onbIdx + 1));
  $('onb-prev').onclick = () => onbGo(onbIdx - 1);
  $('onb-skip').onclick = closeOnb;
  onb.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeOnb();
    else if (e.key === 'ArrowRight' && onbIdx < slides.length - 1) onbGo(onbIdx + 1);
    else if (e.key === 'ArrowLeft' && onbIdx > 0) onbGo(onbIdx - 1);
  });
  document.addEventListener('click', e => { if (e.target.closest('[data-onb]')) openOnb(); });
  window.addEventListener('resize', () => { if (!onb.hidden) track.scrollLeft = onbIdx * track.clientWidth; });

  function nextName() {
    const seats = S.players.filter(p => !p.mesa);
    const i = seats.findIndex(p => p.pid === S.turnPid);
    for (let k = 1; k <= seats.length; k++) {
      const p = seats[(i + k) % seats.length];
      if (p.connected) return p.pid === myPid ? null : p.name;
    }
    return null;
  }

  // Deslizar la carta hacia la izquierda = "Listo, siguiente" (solo quien tiene el turno).
  const cardEl = $('card');
  let drag = null;
  function resetCard() { cardEl.classList.remove('fly', 'back'); cardEl.style.transform = ''; cardEl.style.opacity = ''; }
  function sendNext() { store.set('sm.hint', 1); socket.emit('next', {}); }
  cardEl.addEventListener('pointerdown', e => {
    if (!cardEl.classList.contains('swipe') || e.target.closest('#star') || e.button > 0) return;
    drag = { x: e.clientX, y: e.clientY, dx: 0, id: e.pointerId, live: false };
  });
  cardEl.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.live) {
      if (Math.abs(dx) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
      drag.live = true; cardEl.setPointerCapture(e.pointerId); cardEl.classList.remove('back');
    }
    drag.dx = Math.min(dx, 30);
    cardEl.style.transform = `translateX(${drag.dx}px) rotate(${drag.dx / 18}deg)`;
  });
  const endDrag = () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.live) return;
    if (d.dx < -90) {
      const k = lastCard;
      cardEl.classList.add('fly');
      cardEl.style.transform = 'translateX(-130%) rotate(-14deg)';
      cardEl.style.opacity = '0';
      sendNext();
      setTimeout(() => { if (lastCard === k) resetCard(); }, 1500);
    } else {
      cardEl.classList.add('back');
      cardEl.style.transform = '';
    }
  };
  cardEl.addEventListener('pointerup', endDrag);
  cardEl.addEventListener('pointercancel', endDrag);
  $('bhint').onclick = () => { store.set('sm.hint', 1); $('ghint').hidden = true; };

  function announce() {
    const ids = new Set(S.players.map(p => p.pid));
    if (prevPids) S.players.forEach(p => { if (!prevPids.has(p.pid) && p.pid !== myPid) toast(`${p.name} entró a la sala`); });
    prevPids = ids;
    if (firstState) {
      firstState = false;
      if (S.phase === 'playing' && S.pos > 0 && S.turnPid !== myPid) toast('Entraste a una partida en curso. Te tocará en esta vuelta.');
    }
  }


  // ---------- Música de fondo ----------
  // Florist, de TAD (OpenGameArt, CC0). Arranca con el primer toque, a volumen bajo.
  const bgm = $('bgm'), bmusic = $('bmusic');
  const MUSIC_VOL = 0.28;
  let musicOn = store.get('sm.music', 1) !== 0, actx = null, gain = null, wantPlay = false;
  function setMusicUI(playing) {
    bmusic.setAttribute('aria-pressed', String(playing));
    bmusic.setAttribute('aria-label', playing ? 'Silenciar música' : 'Activar música');
  }
  function ensureGraph() {
    if (actx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { bgm.volume = MUSIC_VOL; return; }
    try {
      actx = new AC();
      gain = actx.createGain();
      gain.gain.value = 0;
      actx.createMediaElementSource(bgm).connect(gain).connect(actx.destination);
    } catch (e) { actx = null; bgm.volume = MUSIC_VOL; }
  }
  function fadeTo(v, secs) {
    if (!gain) return;
    const t = actx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(v, t + secs);
  }
  function playMusic() {
    ensureGraph();
    wantPlay = true;
    if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
    const p = bgm.play();
    if (p && p.catch) p.catch(() => { wantPlay = false; setMusicUI(false); });
    fadeTo(MUSIC_VOL, 2.5);
    setMusicUI(true);
  }
  function stopMusic() {
    wantPlay = false;
    setMusicUI(false);
    if (gain) { fadeTo(0, 0.5); setTimeout(() => { if (!wantPlay) bgm.pause(); }, 550); } else bgm.pause();
  }
  bmusic.addEventListener('click', e => {
    e.stopPropagation();
    if (wantPlay) { stopMusic(); musicOn = false; store.set('sm.music', 0); }
    else { musicOn = true; store.set('sm.music', 1); playMusic(); }
  });
  const firstGesture = e => {
    if (e.target && e.target.closest && e.target.closest('#bmusic')) return;
    document.removeEventListener('pointerdown', firstGesture, true);
    document.removeEventListener('keydown', firstGesture, true);
    if (musicOn && !wantPlay) playMusic();
  };
  document.addEventListener('pointerdown', firstGesture, true);
  document.addEventListener('keydown', firstGesture, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (wantPlay) bgm.pause(); }
    else if (wantPlay) { if (actx && actx.state === 'suspended') actx.resume().catch(() => {}); bgm.play().catch(() => {}); }
  });
  setMusicUI(false);

  socket.on('state', st => { S = st; if (code && st.code === code) announce(); render(); });
  socket.on('kicked', () => exitRoom('El anfitrión te sacó de la sala.'));
  socket.on('connect', () => {
    if (code) socket.emit('join', { code, token, name: store.get('sm.name', '') }, r => (r.ok ? enter(r) : failed(r.error)));
  });
  socket.on('disconnect', () => { if (code) toast('Se perdió la conexión, reconectando…'); });

  // ---------- Arranque ----------
  const pc = pathCode();
  if (pc) {
    initInvite(pc);
    if (store.get('sm.room', '') === pc) code = pc; // volver a entrar sola al reconectar
  } else {
    initHome();
  }
  // Bienvenida animada, luego la guía la primera vez.
  const splash = $('splash');
  let splashDone = false;
  function hideSplash() {
    if (splashDone) return;
    splashDone = true;
    splash.classList.add('out');
    setTimeout(() => { splash.hidden = true; }, reduce() ? 0 : 420);
    if (!store.get('sm.onb', 0)) openOnb();
  }
  splash.addEventListener('click', hideSplash);
  setTimeout(hideSplash, reduce() ? 500 : 2700);
})();
