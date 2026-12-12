// Test: a scripted "player" walks a 10 m square, the bot must follow it and stay near.
// Start the server first (PORT=7777 node index.js), then:  PORT=7777 node follow-test.js
const { startBot } = require('./bot.js');
const PORT = process.env.PORT || 7777;
const URL = `ws://127.0.0.1:${PORT}/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const room = 'follow' + Math.floor(Math.random() * 1e6);
  const player = { x: 0, z: 0, botId: null, botStates: [] };

  // the scripted player
  const pws = new WebSocket(URL);
  await new Promise((r) => (pws.onopen = r));
  pws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'join' && m.name === 'Bot') player.botId = m.id;
    if (m.t === 'state' && player.botId !== null && m.id === player.botId) player.botStates.push({ x: m.p.e[0] / 100, z: m.p.e[2] / 100 });
  };
  pws.send(JSON.stringify({ t: 'join', room, name: 'Player', color: [0, 255, 0] }));
  await wait(200);

  // the bot, in the same room
  const bot = startBot({ url: URL, room, name: 'Bot', log: () => {} });
  await wait(400);

  // the player walks a 10 m square, 2 metres per step
  const corners = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  for (const [cx, cz] of corners) {
    const sx = player.x, sz = player.z, steps = 20;
    for (let s = 1; s <= steps; s++) {
      player.x = sx + (cx - sx) * s / steps; player.z = sz + (cz - sz) * s / steps;
      pws.send(JSON.stringify({ t: 'state', p: { h: [], e: [Math.round(player.x * 100), 160, Math.round(player.z * 100), 0, 100], lt: 0, rt: 0 } }));
      await wait(100);
    }
  }
  await wait(1500);
  const last = player.botStates[player.botStates.length - 1];
  const dist = last ? Math.hypot(last.x - player.x, last.z - player.z) : 999;
  const ok1 = player.botStates.length > 40;
  const ok2 = dist < 6;
  console.log((ok1 ? 'PASS' : 'FAIL') + ' the bot sends its position to the player (' + player.botStates.length + ' updates)');
  console.log((ok2 ? 'PASS' : 'FAIL') + ' the bot stays near the player at the end (' + dist.toFixed(1) + ' m away)');
  bot.stop(); pws.close();
  await wait(200);
  process.exit(ok1 && ok2 ? 0 : 1);
})().catch((e) => { console.error('test error', e); process.exit(1); });
