'use strict';
// Prueba de humo: dos jugadores y una pantalla de mesa juegan unas cartas.
const assert = require('assert');
const http = require('http');
const { io: connect } = require('socket.io-client');
const { server } = require('../server');

const tok = () => require('crypto').randomBytes(16).toString('hex');
const ask = (s, ev, data) => new Promise(r => s.emit(ev, data, r));
const nextState = s => new Promise(r => s.once('state', r));
const get = url => new Promise((res, rej) => http.get(url, r => { let b = ''; r.on('data', d => (b += d)); r.on('end', () => res({ status: r.statusCode, type: r.headers['content-type'], body: b })); }).on('error', rej));
const wait = ms => new Promise(r => setTimeout(r, ms));

server.listen(0, async () => {
  const base = `http://localhost:${server.address().port}`;
  const opts = { transports: ['websocket'], forceNew: true };
  const A = connect(base, opts), B = connect(base, opts), M = connect(base, opts);
  let last = {};
  for (const [n, s] of [['A', A], ['B', B], ['M', M]]) s.on('state', st => (last[n] = st));
  try {
    const ra = await ask(A, 'create', { name: 'Ana', token: tok() });
    assert(ra.ok && /^[A-Z0-9]{4}$/.test(ra.code), 'crear sala');
    const code = ra.code;
    const bad = await ask(B, 'join', { code: 'ZZZZ', name: 'Beto', token: tok() });
    assert(!bad.ok, 'sala inexistente rechazada');
    const tB = tok();
    const rb = await ask(B, 'join', { code, name: 'Beto', token: tB });
    assert(rb.ok, 'unirse');
    const rm = await ask(M, 'join', { code, name: 'Tele', token: tok() });
    assert(rm.ok);
    await wait(100);
    assert.strictEqual(last.A.players.length, 3, '3 en la sala');
    A.emit('cats', ['raices', 'curiosidad']);
    await wait(100);
    assert.deepStrictEqual(last.B.cats, ['raices', 'curiosidad'], 'categorías');
    B.emit('start'); await wait(100);
    assert.strictEqual(last.A.phase, 'lobby', 'solo el anfitrión empieza');
    A.emit('start'); await wait(100);
    assert.strictEqual(last.B.phase, 'playing');
    assert.strictEqual(last.B.total, 40, 'mazo filtrado de 40');
    assert(last.B.card && ['raices', 'curiosidad'].includes(last.B.card.cat), 'carta visible');
    assert.strictEqual(last.A.turnPid, ra.pid, 'empieza Ana');
    B.emit('next', {}); await wait(100);
    assert.strictEqual(last.A.pos, 0, 'Beto no puede pasar el turno de Ana');
    A.emit('next', {}); await wait(100);
    assert.strictEqual(last.A.pos, 1); assert.strictEqual(last.A.turnPid, rb.pid, 'turno de Beto');
    B.emit('next', { pass: true }); await wait(100);
    assert.strictEqual(last.A.pos, 2); assert.strictEqual(last.A.turnPid, rb.pid, 'paso: sigue Beto');
    assert.strictEqual(last.M.card.id, last.A.card.id, 'mesa ve la misma carta');
    B.disconnect(); await wait(150);
    assert(!last.A.players.find(p => p.pid === rb.pid).connected, 'Beto desconectado');
    M.emit('skipTurn'); await wait(100);
    assert.strictEqual(last.A.turnPid, rm.pid, 'se salta al siguiente conectado');
    const B2 = connect(base, opts); B2.on('state', st => (last.B = st));
    const rb2 = await ask(B2, 'join', { code, token: tB });
    assert(rb2.ok && rb2.pid === rb.pid, 'Beto vuelve con el mismo lugar');
    const T = connect(base, opts);
    const rt = await ask(T, 'create', { token: tok(), mesa: true });
    await wait(100);
    assert(rt.ok, 'crear sala como pantalla de mesa');
    const P = connect(base, opts); let lp; P.on('state', st => (lp = st));
    await ask(P, 'join', { code: rt.code, name: 'Pía', token: tok() });
    T.emit('start'); await wait(100);
    assert.strictEqual(lp.phase, 'playing', 'la mesa puede empezar');
    assert.strictEqual(lp.turnPid, lp.players.find(x => x.name === 'Pía').pid, 'la mesa no tiene turno');
    T.close(); P.close();
    const qr = await get(`${base}/qr/${code}.svg`);
    assert(qr.status === 200 && /svg/.test(qr.type) && qr.body.includes('<svg'), 'QR svg');
    const page = await get(`${base}/s/${code}`);
    assert(page.status === 200 && page.body.includes('Sobremesa'), 'página de invitación');
    const health = await get(`${base}/health`);
    assert.strictEqual(JSON.parse(health.body).ok, true);
    console.log('SMOKE OK: crear, unirse, categorías, turnos, paso, desconexión, reconexión, QR, rutas');
    B2.close(); A.close(); M.close(); server.close(); process.exit(0);
  } catch (e) {
    console.error('SMOKE FAIL:', e.message);
    process.exit(1);
  }
});
