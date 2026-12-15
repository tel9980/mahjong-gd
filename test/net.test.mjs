// 联网房间 HTTP 集成测试：使用 node:test，通过 127.0.0.1 上的真实 server 实例验证
// 房间创建/加入、SSE 座位过滤、POST 动作鉴权、旁观者与跨座位越权。
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { server, rooms } from '../server.mjs';

const PORT = 18080 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;

test.before(async () => {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
});
test.after(async () => {
  for (const room of rooms.values()) if (room.aiTimer) clearTimeout(room.aiTimer);
  await new Promise(r => server.close(r));
});

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
}

test('创建房间返回座位 0 与 token；加入者接管 AI 座位；满员后为旁观者', async () => {
  const a = await post('/api/rooms', { name: '甲' });
  assert.equal(a.status, 200);
  assert.ok(a.json.ok);
  assert.equal(a.json.seat, 0);
  assert.equal(a.json.room.seats.length, 4);
  assert.equal(a.json.room.seats[0].isAI, false);
  const code = a.json.code;

  const b = await post(`/api/rooms/${code}/join`, { name: '乙' });
  assert.equal(b.json.seat, 1);
  const c = await post(`/api/rooms/${code}/join`, { name: '丙' });
  assert.equal(c.json.seat, 2);
  const d = await post(`/api/rooms/${code}/join`, { name: '丁' });
  assert.equal(d.json.seat, 3);
  const e = await post(`/api/rooms/${code}/join`, { name: '戊' });
  assert.equal(e.json.seat, -1, '第 5 人是旁观者');

  const bad = await post(`/api/rooms/AAAAAA/join`, { name: 'X' });
  assert.equal(bad.status, 404);
});

test('健康检查：/api/health 告知客户端联网可用', async () => {
  const r = await fetch(BASE + '/api/health');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j, { ok: true, net: true });
});

test('房间规则：房主可选赖子玩法与花牌，非法取值回落默认', async () => {
  const a = await post('/api/rooms', { name: '甲', wildRule: 'zhong', useFlowers: true });
  assert.equal(a.json.room.rules.wildRule, 'zhong');
  assert.equal(a.json.room.rules.useFlowers, true);
  const room = rooms.get(a.json.code);
  assert.equal(room.game.wildRule, 'zhong');
  assert.equal(room.game.useFlowers, true);
  assert.equal(room.game.wildTile, '5z', '红中王时赖子固定为红中');
  const used = room.game.wall.length + room.game.players.reduce((n, p) => n + p.hand.length + p.flowers.length, 0);
  assert.equal(used, 144, '花牌局共 144 张（含补花后仍在手里的花牌）');

  const b = await post('/api/rooms', { name: '乙', wildRule: 'bogus' });
  assert.equal(b.json.room.rules.wildRule, 'flip');
  assert.equal(b.json.room.rules.useFlowers, false);
  // 翻牌赖子时牌尾那张被翻出来当赖子（不留在牌墙），所以 136 张里场上可见的是 135 张
  assert.equal(rooms.get(b.json.code).game.wall.length +
    rooms.get(b.json.code).game.players.reduce((n, p) => n + p.hand.length + p.flowers.length, 0), 135);
});

test('SSE 快照只暴露本人手牌；旁观者手牌全空；无效 token 被拒', async () => {
  const a = await post('/api/rooms', { name: '甲' });
  const code = a.json.code;
  const room = rooms.get(code);
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  // 除座位 0 外全部占满，下一人才是旁观者；直接抢占 1/2/3 座
  await post(`/api/rooms/${code}/join`, { name: '乙' });
  await post(`/api/rooms/${code}/join`, { name: '丙' });
  await post(`/api/rooms/${code}/join`, { name: '丁' });
  const guest = await post(`/api/rooms/${code}/join`, { name: '戊' });

  async function firstEvent(token) {
    const r = await fetch(`${BASE}/api/rooms/${code}/events?token=${token}`);
    assert.equal(r.status, 200, 'SSE 应成功建立');
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('SSE 超时')), 3000));
    const read = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = block.split('\n').find(x => x.startsWith('data: '));
          if (line) { await reader.cancel(); return JSON.parse(line.slice(6)); }
        }
      }
      throw new Error('no SSE event');
    })();
    return Promise.race([read, timeout]);
  }

  const ev0 = await firstEvent(a.json.token);
  assert.ok(Array.isArray(ev0.players[0].hand), '座位 0 能看到自己的手牌');
  assert.equal(ev0.players[1].hand, null, '看不到他人手牌');
  const seat1Token = room.tokens.entries().next().value; // 第一个 token 是房主，需要找出座位1
  let tok1 = null;
  for (const [t, s] of room.tokens) if (s === 1) { tok1 = t; break; }
  const ev1 = await firstEvent(tok1);
  assert.ok(Array.isArray(ev1.players[1].hand));
  assert.equal(ev1.players[0].hand, null);

  const evGuest = await firstEvent(guest.json.token);
  assert.equal(evGuest.seat, -1);
  assert.ok(evGuest.players.every(p => p.hand === null), '旁观者看不到任何手牌');

  const bad = await fetch(`${BASE}/api/rooms/${code}/events?token=deadbeef`);
  assert.equal(bad.status, 403);
});

test('动作鉴权：旁观者不能操作；非出牌者不能出牌；操作成功广播', async () => {
  const a = await post('/api/rooms', { name: '甲' });
  const code = a.json.code;
  const room = rooms.get(code);
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  const guest = await post(`/api/rooms/${code}/join`, { name: '戊' }); // 座位1 真人
  // 把座位2/3 也设为真人，凑满 4 人，guest 仍是座位1
  await post(`/api/rooms/${code}/join`, { name: '丙' });
  await post(`/api/rooms/${code}/join`, { name: '丁' });
  const fifth = await post(`/api/rooms/${code}/join`, { name: '戊2' });

  const g = room.game;
  // 固定状态：座位0 出牌阶段
  g.phase = 'discard'; g.turn = 0; g.pendingClaims = {}; g.lastDiscard = null;
  const t = g.players[0].hand[0];

  const asGuest = await post(`/api/rooms/${code}/action`, { token: fifth.json.token, action: 'discard', tile: t });
  assert.equal(asGuest.status, 403, '旁观者动作被拒');

  const asSeat1 = await post(`/api/rooms/${code}/action`, { token: guest.json.token, action: 'discard', tile: t });
  assert.equal(asSeat1.status, 400, '非当前出牌者被拒');
  assert.match(asSeat1.json.error, /不是你的出牌|不是你的/);

  const ok = await post(`/api/rooms/${code}/action`, { token: a.json.token, action: 'discard', tile: t });
  assert.equal(ok.status, 200);
  // 出牌后要么进入 CLAIM 等待，要么无人吃碰、轮到下一家（turn 变化）；
  // 下一家摸牌会清掉 lastDiscard，所以不能靠它判断
  assert.ok(g.phase === 'claim' || g.turn !== 0, '出牌后推进到吃碰等待或下家回合');

  const badToken = await post(`/api/rooms/${code}/action`, { token: 'nope', action: 'pass' });
  assert.equal(badToken.status, 403);
});

test('刷新恢复：resume 用原 token 找回座位，不占新座位；失效 token 被拒', async () => {
  const a = await post('/api/rooms', { name: '甲' });
  const code = a.json.code;
  const room = rooms.get(code);
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }

  // 先占满真人座位，验证 resume 不会把老玩家挤成旁观者
  await post(`/api/rooms/${code}/join`, { name: '乙' });
  await post(`/api/rooms/${code}/join`, { name: '丙' });
  await post(`/api/rooms/${code}/join`, { name: '丁' });

  const r = await post(`/api/rooms/${code}/resume`, { token: a.json.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.seat, 0, '房主刷新后仍是座位 0');
  assert.equal(r.json.ok, true);

  const r2 = await post(`/api/rooms/${code}/resume`, { token: 'deadbeef' });
  assert.equal(r2.status, 403, '失效凭证被拒');

  // 旁观者刷新也应恢复为旁观者，而不是重新占用座位
  const guest = await post(`/api/rooms/${code}/join`, { name: '戊' });
  assert.equal(guest.json.seat, -1);
  const r3 = await post(`/api/rooms/${code}/resume`, { token: guest.json.token });
  assert.equal(r3.json.seat, -1, '旁观者刷新仍是旁观者');
});
