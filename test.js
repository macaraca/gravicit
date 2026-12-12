// Tests the relay over real WebSockets (Node 22 has a WebSocket client built in).
const PORT = process.env.PORT || 7777;
const URL = `ws://127.0.0.1:${PORT}/`;
function client(name) {
  const ws = new WebSocket(URL);
  const inbox = [];
  ws.onmessage = e => inbox.push(JSON.parse(e.data));
  return new Promise(res => ws.onopen = () => res({ ws, inbox, send: o => ws.send(JSON.stringify(o)), close: () => ws.close(), name }));
}
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const a = await client('A'), b = await client('B');
  a.send({ t: 'join', room: 'test', name: 'A' }); await wait(100);
  b.send({ t: 'join', room: 'test', name: 'B' }); await wait(100);
  const aW = a.inbox.find(m => m.t === 'welcome'), bW = b.inbox.find(m => m.t === 'welcome');
  a.send({ t: 'seat', vid: 7, action: 'sit' }); await wait(80);
  b.send({ t: 'seat', vid: 7, action: 'sit' }); await wait(80);
  b.send({ t: 'state', p: { hands: [1, 2, 3], head: [0, 1.6, 0] } }); await wait(80);
  a.send({ t: 'obj', op: 'add', id: 'crate1', o: { kind: 'crate', p: [1, 0, 2] } }); await wait(80);
  // a big message to check frame lengths above 125 bytes
  a.send({ t: 'chat', text: 'x'.repeat(180) }); await wait(80);
  const c = await client('C'); c.send({ t: 'join', room: 'test', name: 'C' }); await wait(150);
  const cW = c.inbox.find(m => m.t === 'welcome');
  const checks = {
    'A welcomed with an id': !!aW && aW.id > 0,
    'B sees A in the welcome': !!bW && bW.players.some(p => p.id === aW.id),
    'first sitter gets seat 0 (driver)': a.inbox.some(m => m.t === 'seat' && m.seat === 0 && m.who === aW.id),
    'second sitter gets seat 1 (passenger)': b.inbox.some(m => m.t === 'seat' && m.seat === 1 && m.who === bW.id),
    'hand state is relayed to A': a.inbox.some(m => m.t === 'state' && m.p.hands[0] === 1),
    'placed object reaches B': b.inbox.some(m => m.t === 'obj' && m.id === 'crate1'),
    'long chat message (>125 bytes) arrives intact': b.inbox.some(m => m.t === 'chat' && m.text.length === 180),
    'late joiner gets the placed object': !!cW && cW.objects.some(o => o.id === 'crate1'),
    'late joiner sees both seated players': !!cW && cW.vehicles.some(v => v.vid === 7 && v.seats.filter(x => x !== null).length === 2),
  };
  // colour: a player changes colour and the other player sees it
  a.send({ t: 'color', color: [12, 200, 90] }); await wait(80);
  checks['colour change reaches B'] = b.inbox.some(m => m.t === 'color' && m.color[0] === 12);
  // driven vehicles reach the others unchanged
  a.send({ t: 'veh', v: [[0, 1234, 56, -789, 314]] }); await wait(80);
  checks['driven vehicle pose reaches B'] = b.inbox.some(m => m.t === 'veh' && m.v[0][0] === 0 && m.v[0][1] === 1234);
  // props in motion, a shot and an explosion reach the others unchanged
  a.send({ t: 'bd', b: [[1000003, 120, 45, -80, 0, 0, 0, 1000]] }); await wait(60);
  checks['moving prop reaches B'] = b.inbox.some(m => m.t === 'bd' && m.b[0][0] === 1000003);
  a.send({ t: 'sh', o: [100, 150, 200], d: [0, 0, -1000], w: 1 }); await wait(60);
  checks['shot reaches B'] = b.inbox.some(m => m.t === 'sh' && m.w === 1);
  a.send({ t: 'ex', p: [500, 0, 500], r: 700 }); await wait(60);
  checks['explosion reaches B'] = b.inbox.some(m => m.t === 'ex' && m.r === 700);
  let ok = true;
  for (const [k, v] of Object.entries(checks)) { console.log((v ? 'PASS ' : 'FAIL ') + k); if (!v) ok = false; }
  a.close(); b.close(); c.close();
  console.log(ok ? 'ALL PASSED' : 'SOME CHECKS FAILED');
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('test error', e); process.exit(1); });
