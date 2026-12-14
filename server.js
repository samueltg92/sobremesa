'use strict';
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const CATS = require('./questions');

const PORT = process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const ROOM_TTL_MS = (Number(process.env.ROOM_TTL_HOURS) || 6) * 3600e3;
const IDLE_EMPTY_MS = 30 * 60e3;
const MAX_PLAYERS = 20;
const MAX_ROOMS = 500;
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// Mazo: id -> carta
const CARDS = {};
CATS.forEach((c, ci) => c.q.forEach((q, i) => {
  const id = `${c.k}-${i + 1}`;
  CARDS[id] = { id, cat: c.k, catName: c.n, color: c.c, q, num: ci * 20 + i + 1 };
}));
const CAT_INFO = CATS.map(c => ({ k: c.k, n: c.n, c: c.c, count: c.q.length }));
const CAT_KEYS = CAT_INFO.map(c => c.k);

const rooms = new Map();

// ---------- HTTP ----------
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: 0 }));
const indexFile = path.join(__dirname, 'public', 'index.html');
const assetVersion = crypto.createHash('sha1')
  .update(Buffer.concat(['style.css', 'app.js'].map(f => fs.readFileSync(path.join(__dirname, 'public', f)))))
  .digest('hex').slice(0, 10);
const indexHtml = fs.readFileSync(indexFile, 'utf8')
  .replace('href="/style.css"', `href="/style.css?v=${assetVersion}"`)
  .replace('src="/app.js"', `src="/app.js?v=${assetVersion}"`);
app.get(['/', '/s/:code'], (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(indexHtml));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
app.get('/qr/:code.svg', async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) return res.status(400).end();
  const base = PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  try {
    const svg = await QRCode.toString(`${base}/s/${code}`, {
      type: 'svg', margin: 1, errorCorrectionLevel: 'M',
      color: { dark: '#2a0e18', light: '#fbf6ef' }
    });
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
  } catch (e) {
    res.status(500).end();
  }
});

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e4, pingInterval: 20000, pingTimeout: 25000 });

// ---------- Utilidades ----------
const rid = n => crypto.randomBytes(n).toString('hex');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
const cleanToken = t => (typeof t === 'string' && /^[a-f0-9]{32}$/.test(t) ? t : null);

function newCode() {
  for (let t = 0; t < 50; t++) {
    let s = '';
    for (let i = 0; i < 4; i++) s += ALPHA[crypto.randomInt(ALPHA.length)];
    if (!rooms.has(s)) return s;
  }
  return null;
}

const hostAway = room => !room.players.some(p => p.token === room.hostToken && p.connected);

function publicState(room) {
  const playing = room.phase === 'playing' && room.pos >= 0 && room.pos < room.order.length;
  return {
    code: room.code,
    phase: room.phase,
    cats: room.cats,
    catInfo: CAT_INFO,
    hostAway: hostAway(room),
    players: room.players.map(p => ({
      pid: p.pid, name: p.name, mesa: p.mesa, connected: p.connected, host: p.token === room.hostToken
    })),
    turnPid: room.turnPid,
    card: playing ? CARDS[room.order[room.pos]] : null,
    pos: room.pos,
    total: room.order.length
  };
}

function broadcast(room) {
  room.last = Date.now();
  io.to(room.code).emit('state', publicState(room));
}

// Pasa el turno a la siguiente persona conectada (las pantallas de mesa no juegan).
function advanceTurn(room) {
  const seats = room.players.filter(p => !p.mesa);
  if (!seats.some(p => p.connected)) { room.turnPid = null; return; }
  const i = seats.findIndex(p => p.pid === room.turnPid);
  for (let k = 1; k <= seats.length; k++) {
    const p = seats[(i + k + seats.length) % seats.length];
    if (p.connected) { room.turnPid = p.pid; return; }
  }
}

// ---------- Tiempo real ----------
io.on('connection', socket => {
  let me = null;
  let room = null;
  let creates = 0;

  const reply = (ack, data) => { if (typeof ack === 'function') ack(data); };
  const fail = (ack, error) => reply(ack, { ok: false, error });
  const inRoom = () => !!(room && me && room.players.includes(me));
  const isHost = () => inRoom() && (me.token === room.hostToken || (hostAway(room) && !me.mesa));

  function detach() {
    if (!room || !me) return;
    const r = room, p = me;
    room = null; me = null;
    socket.leave(r.code);
    p.sockets.delete(socket.id);
    if (!p.sockets.size) p.connected = false;
    if (rooms.has(r.code)) broadcast(r);
  }

  function attach(r, { name, token, mesa }) {
    let p = r.players.find(x => x.token === token);
    if (p) {
      if (name && !p.mesa) p.name = name;
    } else {
      if (r.players.length >= MAX_PLAYERS) return null;
      p = { pid: rid(6), token, name: mesa ? 'Pantalla de mesa' : name, mesa: !!mesa, connected: true, sockets: new Set() };
      r.players.push(p);
    }
    p.connected = true;
    p.sockets.add(socket.id);
    me = p; room = r;
    socket.join(r.code);
    if (r.phase === 'playing' && !r.turnPid && !p.mesa) r.turnPid = p.pid;
    return p;
  }

  socket.on('create', (d, ack) => {
    d = d || {};
    const token = cleanToken(d.token), name = cleanName(d.name), mesa = !!d.mesa;
    if (!token) return fail(ack, 'Sesión inválida, recarga la página.');
    if (!mesa && !name) return fail(ack, 'Escribe tu nombre.');
    if (++creates > 10) return fail(ack, 'Demasiadas salas creadas, espera un momento.');
    if (rooms.size >= MAX_ROOMS) return fail(ack, 'Hay demasiadas salas abiertas, prueba en un rato.');
    const code = newCode();
    if (!code) return fail(ack, 'No se pudo crear la sala.');
    const r = { code, hostToken: token, players: [], phase: 'lobby', cats: CAT_KEYS.slice(), order: [], pos: -1, turnPid: null, last: Date.now() };
    rooms.set(code, r);
    detach();
    const p = attach(r, { name, token, mesa });
    reply(ack, { ok: true, code, pid: p.pid });
    broadcast(r);
  });

  socket.on('join', (d, ack) => {
    d = d || {};
    const token = cleanToken(d.token), name = cleanName(d.name);
    const code = String(d.code || '').toUpperCase().trim();
    const r = rooms.get(code);
    if (!r) return fail(ack, 'Esa sala no existe o ya cerró.');
    if (!token) return fail(ack, 'Sesión inválida, recarga la página.');
    const known = r.players.find(x => x.token === token);
    if (!known && !name) return fail(ack, 'Escribe tu nombre.');
    if (room !== r) detach();
    const p = attach(r, { name, token, mesa: false });
    if (!p) return fail(ack, 'La sala está llena.');
    reply(ack, { ok: true, code, pid: p.pid });
    broadcast(r);
  });

  socket.on('cats', cats => {
    if (!isHost() || room.phase !== 'lobby' || !Array.isArray(cats)) return;
    const v = CAT_KEYS.filter(k => cats.includes(k));
    if (!v.length) return;
    room.cats = v;
    broadcast(room);
  });

  socket.on('start', () => {
    if (!isHost()) return;
    room.order = shuffle(Object.values(CARDS).filter(c => room.cats.includes(c.cat)).map(c => c.id));
    room.pos = 0;
    room.phase = 'playing';
    room.turnPid = null;
    advanceTurn(room);
    broadcast(room);
  });

  // Siguiente carta. pass=true: la misma persona saca otra (dice "paso").
  socket.on('next', d => {
    if (!inRoom() || room.phase !== 'playing') return;
    const turn = room.players.find(p => p.pid === room.turnPid);
    const allowed = isHost() || !turn || !turn.connected || turn === me;
    if (!allowed) return;
    room.pos++;
    if (room.pos >= room.order.length) { room.phase = 'end'; room.pos = room.order.length; }
    else if (!(d && d.pass)) advanceTurn(room);
    broadcast(room);
  });

  socket.on('skipTurn', () => {
    if (!inRoom() || room.phase !== 'playing') return;
    const turn = room.players.find(p => p.pid === room.turnPid);
    if (isHost() || !turn || !turn.connected || turn === me) { advanceTurn(room); broadcast(room); }
  });

  socket.on('lobby', () => {
    if (!isHost()) return;
    room.phase = 'lobby'; room.order = []; room.pos = -1; room.turnPid = null;
    broadcast(room);
  });

  socket.on('kick', pid => {
    if (!isHost()) return;
    const p = room.players.find(x => x.pid === pid);
    if (!p || p === me) return;
    room.players = room.players.filter(x => x !== p);
    for (const sid of p.sockets) {
      const s = io.sockets.sockets.get(sid);
      if (s) { s.leave(room.code); s.emit('kicked'); }
    }
    if (room.turnPid === pid) advanceTurn(room);
    broadcast(room);
  });

  socket.on('leaveRoom', () => {
    if (!inRoom()) return;
    const r = room, p = me;
    detach();
    if (!p.sockets.size) {
      r.players = r.players.filter(x => x !== p);
      if (r.turnPid === p.pid) advanceTurn(r);
      broadcast(r);
    }
  });

  socket.on('disconnect', detach);
});

// Limpieza de salas viejas o vacías.
setInterval(() => {
  const now = Date.now();
  for (const [k, r] of rooms) {
    const anyone = r.players.some(p => p.connected);
    if (now - r.last > ROOM_TTL_MS || (!anyone && now - r.last > IDLE_EMPTY_MS)) rooms.delete(k);
  }
}, 5 * 60e3).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`Sobremesa escuchando en el puerto ${PORT}`));
}

module.exports = { server, rooms };
