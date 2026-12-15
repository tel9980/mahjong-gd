// 广东麻将 · 联网服务器（零依赖）
// 静态托管 + 房间 API + SSE 推送；服务端持有权威牌局，AI 由服务端代打，
// 每个客户端只收到自己座位的快照（他人手牌不出现在响应里）。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { MahjongGame, PHASE } from './src/game.js';
import { chooseDiscard, chooseClaim, chooseKang } from './src/ai.js';
import { canWin } from './src/rules.js';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.env.PORT || 8080);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const rooms = new Map(); // code -> room

function newCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(6);
  return Array.from(b, x => chars[x % chars.length]).join('');
}
function newToken() { return randomBytes(24).toString('hex'); }

function roomInfo(room) {
  return {
    code: room.code,
    rules: { wildRule: room.game.wildRule, useFlowers: room.game.useFlowers },
    seats: room.game.players.map(p => ({
      seat: p.seat, isAI: p.isAI, name: room.names.get(p.seat) || null,
    })),
  };
}

function push(room, client, extra = {}) {
  try {
    const snap = room.game.snapshot(client.seat);
    client.res.write(`data: ${JSON.stringify({ type: 'state', seat: client.seat, ...snap, room: roomInfo(room), ...extra })}\n\n`);
  } catch (e) {
    console.error('SSE push error', e);
  }
}
function broadcast(room, extra = {}) {
  for (const c of room.sse) push(room, c, extra);
}

function scheduleAI(room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  const g = room.game;
  if (!g || g.phase === PHASE.ENDED) return;
  const turnAI = g.phase === PHASE.DISCARD && g.players[g.turn].isAI;
  const claimAI = g.phase === PHASE.CLAIM && Object.keys(g.pendingClaims).some(s => g.players[+s].isAI);
  if (!turnAI && !claimAI) return;
  room.aiTimer = setTimeout(() => {
    room.aiTimer = null;
    if (!g || g.phase === PHASE.ENDED) return;
    aiStep(room);
    broadcast(room);
    scheduleAI(room);
  }, 700);
}

function aiStep(room) {
  const g = room.game;
  if (g.phase === PHASE.CLAIM) {
    // 一次只让一个 AI 决策；scheduleAI 会继续调度剩下的
    for (const key of Object.keys(g.pendingClaims)) {
      const seat = +key;
      if (!g.players[seat].isAI) continue;
      const robKong = g.kangFrom !== null;
      const tile = robKong ? g.kangTile : g.lastDiscard?.tile;
      const opts = { ...g.pendingClaims[seat], _tile: tile };
      const from = robKong ? g.kangFrom : g.lastDiscard?.from;
      const d = chooseClaim({
        hand: g.players[seat].hand, options: opts, wildTile: g.wildTile,
        meldCount: g.players[seat].melds.length, wallLeft: g.wall.length,
        isNext: from === undefined ? false : (from + 1) % 4 === seat,
      });
      if (d === 'win') { g.ronWin(seat); return; }
      if (d === 'pung' || d === 'kong' || d === 'chow') { g.claimMelds(seat, d, d === 'chow' ? opts.chow[0] : undefined); return; }
      g.passClaim(seat);
      return;
    }
  } else if (g.phase === PHASE.DISCARD && g.players[g.turn].isAI) {
    const p = g.players[g.turn];
    const k = chooseKang(p.hand, p.melds, g.wildTile);
    if (k) { g.kang(k.tile, { added: k.added }); return; }
    if (canWin(p.hand, g.wildTile, p.melds.length)) { g.selfDrawWin(); return; }
    g.discard(chooseDiscard(p.hand, g.wildTile, { melds: p.melds }));
  }
}

// 把客户端动作映射到 game 方法；返回 {ok, error}
function applyAction(room, seat, body) {
  const g = room.game;
  if (!g || g.phase === PHASE.ENDED) return { ok: false, error: '牌局已结束' };
  const { action, tile, chow } = body || {};
  switch (action) {
    case 'discard':
      if (g.phase !== PHASE.DISCARD || g.turn !== seat) return { ok: false, error: '现在不是你的出牌回合' };
      return g.discard(tile);
    case 'selfDrawWin':
      if (g.phase !== PHASE.DISCARD || g.turn !== seat) return { ok: false, error: '现在不能自摸' };
      return g.selfDrawWin();
    case 'ronWin':
      return g.ronWin(seat);
    case 'pung': case 'kong': case 'chow':
      return g.claimMelds(seat, action, chow);
    case 'kang':
      if (g.phase !== PHASE.DISCARD || g.turn !== seat) return { ok: false, error: '现在不能杠' };
      return g.kang(tile, { added: !!body.added });
    case 'pass':
      return g.passClaim(seat);
    default:
      return { ok: false, error: '未知操作' };
  }
}

function seatOf(room, token) {
  if (!token || !room) return null;
  for (const [t, seat] of room.tokens) if (t === token) return seat;
  return null;
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > 8192) throw new Error('body too large');
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    // 健康检查 / 联网能力探测（设置页据此显示「联网对战」入口）
    if (req.method === 'GET' && pathname === '/api/health') {
      return json(res, 200, { ok: true, net: true });
    }

    // 创建房间
    if (req.method === 'POST' && pathname === '/api/rooms') {
      const body = await readBody(req);
      const name = String(body.name || '玩家').slice(0, 12);
      let code = newCode();
      while (rooms.has(code)) code = newCode();
      // 房主创建时选定规则：赖子玩法（flip / zhong）与是否加 8 张花牌
      const wildRule = body.wildRule === 'zhong' ? 'zhong' : 'flip';
      const useFlowers = !!body.useFlowers;
      // 4 座全部先由 AI 托管，创建者占据座位 0；后来者加入时接管某个 AI 座位
      const game = new MahjongGame({ seed: body.seed || Date.now(), aiSeats: [1, 2, 3], wildRule, useFlowers });
      game.players[0].isAI = false;
      const room = {
        code, game, names: new Map([[0, name]]),
        tokens: new Map(), sse: new Set(), aiTimer: null, createdAt: Date.now(),
      };
      const token = newToken();
      room.tokens.set(token, 0);
      rooms.set(code, room);
      scheduleAI(room);
      return json(res, 200, { ok: true, code, seat: 0, token, room: roomInfo(room) });
    }

    const m = pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})\/(join|action|events|resume)$/);
    if (m) {
      const [, code, op] = m;
      const room = rooms.get(code);
      if (!room) return json(res, 404, { ok: false, error: '房间不存在' });

      // SSE 订阅（EventSource 只能带 query token）
      if (op === 'events' && req.method === 'GET') {
        const token = url.searchParams.get('token');
        const seat = seatOf(room, token);
        if (seat === null) return json(res, 403, { ok: false, error: '无效的凭证' });
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write('retry: 2000\n\n');
        const client = { res, seat };
        room.sse.add(client);
        push(room, client, { type: 'hello' });
        const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
        req.on('close', () => { clearInterval(hb); room.sse.delete(client); });
        return;
      }

      if (op === 'join' && req.method === 'POST') {
        const body = await readBody(req);
        const name = String(body.name || '玩家').slice(0, 12);
        // 接管一个仍是 AI 的座位；若满员则作为旁观者（seat = -1）
        let seat = room.game.players.find(p => p.isAI)?.seat ?? -1;
        if (seat >= 0) {
          room.game.players[seat].isAI = false;
          room.names.set(seat, name);
        }
        const token = newToken();
        room.tokens.set(token, seat);
        broadcast(room);
        return json(res, 200, { ok: true, seat, token, room: roomInfo(room) });
      }

      // 刷新恢复：用本地保存的 token 找回原座位，不占新座位
      if (op === 'resume' && req.method === 'POST') {
        const body = await readBody(req);
        const seat = seatOf(room, body.token);
        if (seat === null) return json(res, 403, { ok: false, error: '凭证已失效' });
        return json(res, 200, { ok: true, seat, room: roomInfo(room) });
      }

      if (op === 'action' && req.method === 'POST') {
        const body = await readBody(req);
        const seat = seatOf(room, body.token);
        if (seat === null) return json(res, 403, { ok: false, error: '无效的凭证' });
        if (seat < 0) return json(res, 403, { ok: false, error: '旁观者不能操作' });
        const r = applyAction(room, seat, body);
        if (!r.ok) return json(res, 400, r);
        broadcast(room);
        scheduleAI(room);
        return json(res, 200, { ok: true });
      }
    }

    // 静态文件（沿用原有目录穿越防护）
    let targetPath = pathname === '/' ? '/index.html' : pathname;
    const target = resolve(ROOT, '.' + normalize(targetPath));
    if (target !== ROOT && !target.startsWith(ROOT + sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const info = await stat(target).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404).end('Not Found');
      return;
    }
    const body = await readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[extname(target)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  } catch (err) {
    json(res, 500, { ok: false, error: '服务器内部错误' });
    console.error(err);
  }
});

// 由 CLI 启动时监听；被测试 import 时不自动监听，测试自行 listen 随机端口。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`广东麻将已启动: http://localhost:${PORT}`);
    console.log('手机同 Wi-Fi 下用终端显示的局域网 IP 访问。Ctrl+C 停止。');
  });
}

export { server, rooms };
