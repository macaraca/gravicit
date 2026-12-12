// Fake player that follows a real player in the same room. Use it to test the server with one phone.
// Needs Node 22 (WebSocket client is built in).
//   node bot.js wss://your-server/ lobby Bot        (follows the first real player in the room)
//   node bot.js ws://127.0.0.1:7777/ lobby Bot      (local server)
// Stop with Ctrl+C.

const STOP_DISTANCE = 2.0;     // metres: the bot keeps this far from the player
const SPEED = 3.0;             // metres per second
const RATE_MS = 100;           // 10 updates a second, like the game

function startBot({ url, room = 'lobby', name = 'Bot', color = [255, 0, 255], log = console.log }) {
  const bot = { x: 0, z: 0, hasPos: false, id: 0 };
  let target = null;           // {id, x, y, z, hx, hz} of the player being followed
  let t = 0;
  let timers = [];
  const ws = new WebSocket(url);

  function setTarget(id, e) {
    // e = [x, y, z, hfx, hfz] in centimetres, from the player's head
    if (!Array.isArray(e) || e.length < 5) return;
    if (!target) log('following player ' + id);
    target = { id, x: e[0] / 100, y: e[1] / 100, z: e[2] / 100, hx: e[3] / 100, hz: e[4] / 100 };
  }

  function move() {
    t += RATE_MS / 1000;
    if (!target) return;
    if (!bot.hasPos) { bot.x = target.x + 3; bot.z = target.z; bot.hasPos = true; }
    const dx = target.x - bot.x, dz = target.z - bot.z, d = Math.hypot(dx, dz);
    if (d > STOP_DISTANCE) {
      const step = Math.min(SPEED * RATE_MS / 1000, d - STOP_DISTANCE);
      bot.x += dx / d * step; bot.z += dz / d * step;
    }
  }

  function send() {
    if (!bot.hasPos) return;
    const dx = target ? target.x - bot.x : 0, dz = target ? target.z - bot.z : 1;
    const hl = Math.hypot(dx, dz) || 1;
    const fx = dx / hl, fz = dz / hl;                  // face the player
    const eyeX = bot.x, eyeY = 1.6, eyeZ = bot.z;
    const rx = -fz, rz = fx;                           // right vector
    const wave = Math.sin(t * 2) * 0.08;               // hands sway slowly, so the mannequin looks alive
    const hands = [
      [eyeX - rx * .25, eyeY - .7 + wave, eyeZ - rz * .25],
      [eyeX - rx * .25 + fx * .05, eyeY - .75, eyeZ - rz * .25 + fz * .05],
      [eyeX - rx * .25 + fx * .1, eyeY - .8, eyeZ - rz * .25 + fz * .1],
      [eyeX + rx * .25, eyeY - .7 - wave, eyeZ + rz * .25],
      [eyeX + rx * .25 + fx * .05, eyeY - .75, eyeZ + rz * .25 + fz * .05],
      [eyeX + rx * .25 + fx * .1, eyeY - .8, eyeZ + rz * .25 + fz * .1],
    ];
    const h = [];
    for (const p of hands) for (const v of p) h.push(Math.round(v * 100));
    const e = [Math.round(eyeX * 100), Math.round(eyeY * 100), Math.round(eyeZ * 100), Math.round(fx * 100), Math.round(fz * 100)];
    ws.send(JSON.stringify({ t: 'state', p: { h, e, lt: 1, rt: 1 } }));
  }

  ws.onopen = () => {
    log('bot connected to ' + url + ', room ' + room);
    ws.send(JSON.stringify({ t: 'join', room, name, color }));
    timers.push(setInterval(send, RATE_MS), setInterval(move, RATE_MS));
  };
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.t === 'welcome') {
      bot.id = m.id;
      for (const p of m.players || []) if (p.state && p.state.e) setTarget(p.id, p.state.e);
    } else if (m.t === 'state' && m.p && m.p.e) {
      if (m.id !== bot.id) setTarget(m.id, m.p.e);
    } else if (m.t === 'leave' && target && target.id === m.id) {
      target = null; log('the player left, waiting for another one');
    }
  };
  ws.onclose = () => { timers.forEach(clearInterval); log('bot disconnected'); };
  ws.onerror = () => log('connection error (wrong address or server down)');

  return {
    stop() { timers.forEach(clearInterval); try { ws.close(); } catch (e) {} },
    get position() { return bot.hasPos ? { x: bot.x, z: bot.z } : null; },
  };
}

module.exports = { startBot };

// Run from the command line: node bot.js <url> <room> <name>
if (require.main === module) {
  const url = process.argv[2] || 'ws://127.0.0.1:7777/';
  const room = process.argv[3] || 'lobby';
  const name = process.argv[4] || 'Bot';
  startBot({ url, room, name });
}
