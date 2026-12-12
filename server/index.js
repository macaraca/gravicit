// GRAVICITY multiplayer relay: WebSocket over HTTP, so it runs on Render (which serves HTTP/WebSocket only).
// No dependencies. One JSON object per WebSocket text message.
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 7777;
const MAX_MSG = 64 * 1024;              // one message may not exceed 64 KB
const SEATS = 4;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const rooms = new Map();

function room(code) {
  if (!rooms.has(code)) rooms.set(code, { players: new Map(), objects: new Map(), vehicles: new Map() });
  return rooms.get(code);
}
function vehicleOf(r, vid) {
  if (!r.vehicles.has(vid)) r.vehicles.set(vid, { seats: [null, null, null, null], state: null });
  return r.vehicles.get(vid);
}

// ---- minimal WebSocket framing ----
function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode;               // FIN + opcode; server frames are not masked
  return Buffer.concat([head, payload]);
}
function sendRaw(sock, obj) {
  if (!sock.destroyed) sock.write(frame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
}
function broadcast(r, obj, exceptId) {
  for (const [id, p] of r.players) if (id !== exceptId) sendRaw(p.sock, obj);
}

// parse as many complete frames as the buffer holds; returns the leftover bytes
function parseFrames(buf, onText, onClose, onPing) {
  for (;;) {
    if (buf.length < 2) break;
    const op = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f, off = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
    const need = off + (masked ? 4 : 0) + len;
    if (len > MAX_MSG) { onClose(); return Buffer.alloc(0); }
    if (buf.length < need) break;
    let payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
    if (masked) { const mk = buf.subarray(off, off + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i % 4]; }
    buf = buf.subarray(need);
    if (op === 0x1) onText(payload.toString('utf8'));
    else if (op === 0x8) { onClose(); return Buffer.alloc(0); }
    else if (op === 0x9) onPing(payload);
  }
  return buf;
}

// ---- game logic (server is authoritative for seats and placed objects) ----
let nextId = 1;
function handle(me, m) {
  if (m.t === 'join') {
    if (me.room) return;
    me.room = String(m.room || 'lobby').slice(0, 32);
    me.id = nextId++;
    me.name = String(m.name || 'player').slice(0, 24);
    const r = room(me.room);
    me.color = Array.isArray(m.color) && m.color.length === 3 ? m.color.map(c => Math.max(0, Math.min(255, c | 0))) : [200, 200, 200];
    r.players.set(me.id, { sock: me.sock, name: me.name, color: me.color, state: null });
    sendRaw(me.sock, {
      t: 'welcome', id: me.id, room: me.room,
      players: [...r.players].filter(([id]) => id !== me.id).map(([id, p]) => ({ id, name: p.name, color: p.color, state: p.state })),
      objects: [...r.objects.values()],
      vehicles: [...r.vehicles].map(([vid, v]) => ({ vid, seats: v.seats, state: v.state })),
    });
    broadcast(r, { t: 'join', id: me.id, name: me.name, color: me.color }, me.id);
    return;
  }
  if (!me.room) return;
  const r = rooms.get(me.room);
  if (!r) return;
  switch (m.t) {
    case 'state': { const p = r.players.get(me.id); if (p) p.state = m.p; broadcast(r, { t: 'state', id: me.id, p: m.p }, me.id); break; }
    case 'color': { const p = r.players.get(me.id); if (Array.isArray(m.color) && m.color.length === 3) { me.color = m.color.map(c => Math.max(0, Math.min(255, c | 0))); if (p) p.color = me.color; } broadcast(r, { t: 'color', id: me.id, color: me.color }, me.id); break; }
    case 'veh':   { if (Array.isArray(m.v) && m.v.length <= 16) broadcast(r, { t: 'veh', v: m.v }, me.id); break; }   // driven vehicles, relayed as they are
    case 'seat': {
      const v = vehicleOf(r, m.vid);
      if (m.action === 'sit') {
        const s = v.seats.indexOf(null);                     // first free seat; seat 0 is the driver
        if (s >= 0) { v.seats[s] = me.id; broadcast(r, { t: 'seat', vid: m.vid, seat: s, who: me.id }, -1); }
      } else if (m.action === 'leave') {
        for (let s = 0; s < SEATS; s++) if (v.seats[s] === me.id) { v.seats[s] = null; broadcast(r, { t: 'seat', vid: m.vid, seat: s, who: 0 }, -1); }
      }
      break;
    }
    case 'obj':
      if (m.op === 'add') { r.objects.set(m.id, { id: m.id, ...m.o }); broadcast(r, m, me.id); }
      else if (m.op === 'remove') { r.objects.delete(m.id); broadcast(r, m, me.id); }
      break;
    case 'bd':    // moving props near the sender (ids, positions, rotations): relayed as they are
      if (Array.isArray(m.b) && m.b.length <= 12) broadcast(r, { t: 'bd', b: m.b }, me.id);
      break;
    case 'sh':    // a shot: origin, direction, weapon
    case 'ex':    // an explosion: centre and radius
      broadcast(r, m, me.id);
      break;
    case 'chat': broadcast(r, { t: 'chat', id: me.id, name: me.name, text: String(m.text || '').slice(0, 200) }, -1); break;
  }
}

function leave(me) {
  if (!me.room) return;
  const r = rooms.get(me.room);
  if (!r) return;
  r.players.delete(me.id);
  for (const [vid, v] of r.vehicles) for (let s = 0; s < SEATS; s++) if (v.seats[s] === me.id) {
    v.seats[s] = null; broadcast(r, { t: 'seat', vid, seat: s, who: 0 }, -1);
  }
  broadcast(r, { t: 'leave', id: me.id }, -1);
  if (r.players.size === 0) rooms.delete(me.room);
  me.room = null;
}

// ---- HTTP (health check for Render) + WebSocket upgrade ----
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('GRAVICITY relay');
});
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers['upgrade']?.toLowerCase() !== 'websocket') { sock.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  const me = { id: 0, room: null, sock };
  let buf = Buffer.alloc(0);
  sock.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    buf = parseFrames(buf,
      text => { let m; try { m = JSON.parse(text); } catch (e) { return; } handle(me, m); },
      () => sock.end(),
      p => { if (!sock.destroyed) sock.write(frame(0xa, p)); });
  });
  sock.on('close', () => leave(me));
  sock.on('error', () => leave(me));
});
server.listen(PORT, '0.0.0.0', () => console.log('GRAVICITY relay on port', PORT));
