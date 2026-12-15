// 广东麻将 · UI 控制器（原生 ES Module，无框架）
// 两种模式共用一套牌桌渲染：local = 本机同屏/人机（本地状态机 + 本地 AI），
// net = 联网房间（服务器权威状态 + SSE 推送 + POST 动作，AI 由服务端代打）。
import { MahjongGame, PHASE } from './game.js';
import { chooseDiscard, chooseClaim, chooseKang } from './ai.js';
import { tileName, drawnTileIndex } from './tiles.js';
import { canWin, winningTiles } from './rules.js';

const $ = id => document.getElementById(id);
const screens = ['setup', 'handoff', 'table', 'result'];

let mode = 'local';                    // 'local' | 'net'
let game = null;                       // 本机模式的状态机
let seatTypes = ['human', 'ai', 'ai', 'ai'];
let wildRule = 'flip';                 // 'flip' 翻牌赖子 | 'zhong' 红中王
let useFlowers = false;                // 是否加入 8 张花牌
let currentHumanSeat = 0;
let currentScreen = 'setup';
let aiTimer = null;
let net = null;                        // { code, token, seat, snapshot, es }

function show(name) {
  currentScreen = name;
  screens.forEach(s => $(s).classList.toggle('hidden', s !== name));
}
function toast(msg, ms = 1800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}
// 昵称等用户可控文本：HTML 上下文转义，纯文本上下文直接用原文
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function plainWho(s, snap, m) {
  return m === 'net' ? (snap.room?.seats?.[s]?.name || `座位${s}`) : `座位${s}`;
}
function clearAiTimer() {
  if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
}
function netNotice(msg) {
  const el = $('netNotice');
  el.textContent = msg;
  el.classList.remove('hidden');
}

// ---------- 设置持久化（记住上次规则，下次打开沿用） ----------
const SETTINGS_KEY = 'mahjong_settings_v1';
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ seatTypes, wildRule, useFlowers }));
  } catch {}
}
function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (!raw) return;
    if (Array.isArray(raw.seatTypes) && raw.seatTypes.length === 4 &&
        raw.seatTypes.every(t => t === 'human' || t === 'ai')) seatTypes = raw.seatTypes.slice();
    if (raw.wildRule === 'flip' || raw.wildRule === 'zhong') wildRule = raw.wildRule;
    if (typeof raw.useFlowers === 'boolean') useFlowers = raw.useFlowers;
  } catch {}
}

// ---------- 模式切换 ----------
$('modeLocal').onclick = () => {
  mode = 'local';
  $('modeLocal').classList.add('active');
  $('modeNet').classList.remove('active');
  $('localPanel').classList.remove('hidden');
  $('netPanel').classList.add('hidden');
};
$('modeNet').onclick = () => {
  mode = 'net';
  $('modeNet').classList.add('active');
  $('modeLocal').classList.remove('active');
  $('netPanel').classList.remove('hidden');
  $('localPanel').classList.add('hidden');
};

// ---------- 本机设置 ----------
function renderSeatConfig() {
  const box = $('seatConfig');
  box.innerHTML = '';
  seatTypes.forEach((type, i) => {
    const b = document.createElement('button');
    b.className = 'seat-toggle' + (type === 'ai' ? ' ai' : '');
    b.innerHTML = `<span>座位 ${i} ${i === 0 ? '(庄)' : ''}</span><span class="tag">${type === 'ai' ? '电脑' : '真人'}</span>`;
    b.onclick = () => {
      seatTypes[i] = seatTypes[i] === 'ai' ? 'human' : 'ai';
      renderSeatConfig();
      renderRuleSummary();
      saveSettings();
    };
    box.appendChild(b);
  });
}

const RULE_PRESETS = [
  { id: 'standard', label: '标准局', meta: '136 张·翻牌赖子', wildRule: 'flip', useFlowers: false },
  { id: 'zhong', label: '红中王', meta: '136 张·红中赖子', wildRule: 'zhong', useFlowers: false },
  { id: 'flowers', label: '花牌局', meta: '144 张·花牌', wildRule: 'flip', useFlowers: true },
];

function ruleChips(includeSeats) {
  const chips = [
    useFlowers ? '144 张' : '136 张',
    wildRule === 'zhong' ? '红中王' : '翻牌赖子',
    useFlowers ? '花牌 ×8' : '无花牌',
  ];
  if (includeSeats) {
    const humans = seatTypes.filter(t => t === 'human').length;
    chips.push(`真人 ${humans} / 电脑 ${4 - humans}`);
  }
  return chips;
}
function renderRuleSummary() {
  [['ruleSummary', true], ['netRuleSummary', false]].forEach(([id, seats]) => {
    const box = $(id);
    if (!box) return;
    box.innerHTML = ruleChips(seats).map(c => `<span class="rule-chip">${esc(c)}</span>`).join('');
  });
}

function renderPresets() {
  const box = $('presetRow');
  if (!box) return;
  box.innerHTML = '';
  RULE_PRESETS.forEach(p => {
    const active = wildRule === p.wildRule && useFlowers === p.useFlowers;
    const b = document.createElement('button');
    b.className = 'preset-btn' + (active ? ' active' : '');
    b.innerHTML = `<b>${esc(p.label)}</b><span>${esc(p.meta)}</span>`;
    b.onclick = () => {
      wildRule = p.wildRule;
      useFlowers = p.useFlowers;
      refreshRuleUi();
    };
    box.appendChild(b);
  });
}

function renderWildConfig() {
  ['wildConfig', 'netWildConfig'].forEach(id => {
    const box = $(id);
    if (!box) return;
    box.innerHTML = '';
    [
      { id: 'flip', label: '翻牌赖子', sub: '牌尾翻一张' },
      { id: 'zhong', label: '红中王', sub: '红中当赖子' },
    ].forEach(opt => {
      const b = document.createElement('button');
      b.className = 'seg-btn' + (wildRule === opt.id ? ' active' : '');
      b.innerHTML = `<b>${opt.label}</b><span>${opt.sub}</span>`;
      b.onclick = () => { wildRule = opt.id; refreshRuleUi(); };
      box.appendChild(b);
    });
  });
}

function renderFlowerConfig() {
  ['flowerConfig', 'netFlowerConfig'].forEach(id => {
    const box = $(id);
    if (!box) return;
    box.innerHTML = '';
    const row = document.createElement('button');
    row.className = 'switch-row' + (useFlowers ? ' on' : '');
    row.innerHTML = `<span class="switch-label">加入 8 张花牌<span class="label-hint">春 / 夏 / 秋 / 冬 / 梅 / 兰 / 竹 / 菊 —— 摸到即补花，每张 +1 番</span></span><span class="switch"><span class="knob"></span></span>`;
    row.onclick = () => { useFlowers = !useFlowers; refreshRuleUi(); };
    box.appendChild(row);
  });
}

function refreshRuleUi() {
  renderPresets();
  renderWildConfig();
  renderFlowerConfig();
  renderRuleSummary();
  saveSettings();
}

function startLocal(seed) {
  const aiSeats = seatTypes.map((t, i) => t === 'ai' ? i : -1).filter(i => i >= 0);
  game = new MahjongGame({ seed, aiSeats, wildRule, useFlowers });
  currentHumanSeat = -1;
  clearAiTimer();
  show('handoff');
  prepareHandoff();
}

$('startBtn').onclick = () => {
  const raw = $('seedInput').value.trim();
  startLocal(raw === '' ? Date.now() : (Number(raw) || raw));
};
$('againBtn').onclick = () => {
  if (mode === 'net') { backToLobby(); return; }
  startLocal(Date.now());
};
$('backBtn').onclick = backToLobby;

function backToLobby() {
  clearAiTimer();
  if (net && net.es) { net.es.close(); net.es = null; }
  net = null;
  clearSeat();
  game = null;
  $('roomInfo').classList.add('hidden');
  $('againBtn').classList.remove('hidden');
  show('setup');
}

$('quitBtn').onclick = () => {
  if (!confirm('退出当前牌局？本局进度将丢失。')) return;
  backToLobby();
};

// ---------- 联网大厅 ----------
async function postJSON(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

$('createRoomBtn').onclick = async () => {
  const name = $('netName').value.trim() || '玩家';
  try {
    const j = await postJSON('/api/rooms', { name, wildRule, useFlowers });
    if (!j.ok) { netNotice(j.error || '创建失败'); return; }
    enterRoom(j.code, j.token, j.seat);
  } catch (e) { netNotice('连接服务器失败：' + e.message); }
};

$('joinRoomBtn').onclick = async () => {
  const code = $('joinCode').value.trim().toUpperCase();
  const name = $('netName').value.trim() || '玩家';
  if (!/^[A-Z0-9]{6}$/.test(code)) { netNotice('房间码应为 6 位字母或数字'); return; }
  try {
    const j = await postJSON(`/api/rooms/${code}/join`, { name });
    if (!j.ok) { netNotice(j.error || '加入失败'); return; }
    enterRoom(code, j.token, j.seat);
  } catch (e) { netNotice('连接服务器失败：' + e.message); }
};

function saveSeat(code, token, seat) {
  try { sessionStorage.setItem('mahjong_seat', JSON.stringify({ code, token, seat })); } catch {}
}
function clearSeat() {
  try { sessionStorage.removeItem('mahjong_seat'); } catch {}
}
function readSeat() {
  try { return JSON.parse(sessionStorage.getItem('mahjong_seat') || 'null'); } catch { return null; }
}

function enterRoom(code, token, seat) {
  clearAiTimer();
  saveSeat(code, token, seat);
  net = { code, token, seat, snapshot: null, es: null };
  if (net.es) net.es.close();
  const es = new EventSource(`/api/rooms/${code}/events?token=${encodeURIComponent(token)}`);
  net.es = es;
  es.onmessage = e => {
    try {
      const snap = JSON.parse(e.data);
      net.snapshot = snap;
      render(snap, seat, 'net');
      if (snap.phase === PHASE.ENDED) showResult(snap, seat, 'net');
    } catch (err) { console.error('SSE parse error', err); }
  };
  es.onerror = () => { /* EventSource 自动重连，无需处理 */ };
  show('table');
  $('againBtn').classList.add('hidden');
  const chip = $('roomInfo');
  chip.textContent = `房间 ${code} · ${seat < 0 ? '旁观' : '座位' + seat}`;
  chip.classList.remove('hidden');
  chip.onclick = () => {
    const url = `${location.origin}/?room=${code}`;
    navigator.clipboard?.writeText(url).then(
      () => toast('房间链接已复制'),
      () => toast('房间码：' + code, 3000),
    );
  };
  toast(seat < 0 ? '房间已满，你以旁观者身份加入' : `已加入房间 ${code}`);
}

// 有房间服务时才显示「联网对战」入口（静态部署无后端，保持隐藏）
fetch('./api/health').then(r => r.ok ? r.json() : null).then(j => {
  if (j && j.ok && j.net) $('modeNet').hidden = false;
}).catch(() => {});

// 自动带房间码进入（点击分享链接）/ 刷新恢复原座位
// 静态部署（CF Pages 等）没有房间 API，这段静默跳过，只保留本机玩法。
(function tryAutoJoin() {
  if (location.hostname.endsWith('.pages.dev') || location.hostname === 'mj.1211.cc.cd') return;
  const code = new URLSearchParams(location.search).get('room');
  const saved = readSeat();
  const tryCode = c => {
    if (c && /^[A-Z0-9]{6}$/.test(c.toUpperCase())) {
      $('modeNet').click();
      $('joinCode').value = c.toUpperCase();
      $('joinRoomBtn').click();
    }
  };
  // 本机刷新：不用重新加入（否则会占新座位/变旁观），用保存的 token 找回原座位
  if (saved && /^[A-Z0-9]{6}$/.test(saved.code) && !code) {
    postJSON(`/api/rooms/${saved.code}/resume`, { token: saved.token })
      .then(j => {
        if (j.ok) { $('modeNet').click(); enterRoom(saved.code, saved.token, j.seat); }
        else { clearSeat(); tryCode(code); }
      })
      .catch(() => { clearSeat(); tryCode(code); });
  } else {
    tryCode(code);
  }
})();

// ---------- 本机交接页 ----------
function needHandoff(seat) {
  return currentScreen !== 'table' || currentHumanSeat !== seat;
}

function prepareHandoff(seat) {
  const acting = seat !== undefined ? seat : game.turn;
  currentHumanSeat = acting;
  if (seatTypes[acting] === 'ai') {
    // 电脑回合不亮任何人的手牌，旁观视角自动推进
    show('table');
    render(game.snapshot(-1), -1, 'local');
    scheduleAi();
    return;
  }
  $('handoffBtn').textContent = '我是该玩家，开始操作';
  $('handoffSeat').textContent = `座位 ${acting}${acting === game.dealer ? '（庄家）' : ''}`;
  show('handoff');
}

$('handoffBtn').onclick = () => {
  show('table');
  render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
  // 只有轮到电脑出牌才自动推进；真人回合 / 吃碰胡回合等待玩家点按钮
  if (game.phase === PHASE.DISCARD && seatTypes[game.turn] === 'ai') scheduleAi();
};

// ---------- 本机 AI 驱动 ----------
function scheduleAi() {
  clearAiTimer();
  if (!game || game.phase === PHASE.ENDED) return;
  if (game.phase === PHASE.CLAIM) {
    const seats = Object.keys(game.pendingClaims).map(Number);
    const human = seats.find(s => seatTypes[s] === 'human');
    if (human !== undefined) {
      if (needHandoff(human)) prepareClaimHandoff(human);
      return;
    }
    if (!seats.length) {
      // 补杠无人抢杠：确认补牌并回到出牌阶段
      if (game.kangFrom !== null) game.passClaims();
      else return; // 普通打出无人吃碰时 discard() 已自动推进
      render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
      scheduleAi();
      return;
    }
  } else if (seatTypes[game.turn] !== 'ai') {
    // 轮到真人：先过遮牌交接页再亮手牌（避免出现"电脑打完卡住没人动"）
    if (needHandoff(game.turn)) prepareHandoff(game.turn);
    return;
  }
  aiTimer = setTimeout(aiStep, 650);
}

// 吃碰胡阶段轮到真人：单独提示，确认后亮出该座位手牌与操作按钮
function prepareClaimHandoff(seat) {
  currentHumanSeat = seat;
  $('handoffSeat').textContent = `座位 ${seat}（可吃 / 碰 / 胡）`;
  $('handoffBtn').textContent = '我是该玩家，查看并决定';
  show('handoff');
}
function aiStep() {
  if (!game || game.phase === PHASE.ENDED) return;
  if (game.phase === PHASE.CLAIM) {
    for (const s of Object.keys(game.pendingClaims)) {
      const seat = +s;
      if (seatTypes[seat] !== 'ai') continue;
      const robKong = game.kangFrom !== null;
      const tile = robKong ? game.kangTile : game.lastDiscard?.tile;
      const from = robKong ? game.kangFrom : game.lastDiscard?.from;
      const opts = { ...game.pendingClaims[seat], _tile: tile };
      const decision = chooseClaim({
        hand: game.players[seat].hand, options: opts, wildTile: game.wildTile,
        meldCount: game.players[seat].melds.length, wallLeft: game.wall.length,
        isNext: from === undefined ? false : (from + 1) % 4 === seat,
      });
      if (decision === 'win') { game.ronWin(seat); finishIfEnded(); return; }
      if (['pung', 'kong', 'chow'].includes(decision)) {
        game.claimMelds(seat, decision, decision === 'chow' ? opts.chow[0] : undefined);
        render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
        scheduleAi();
        return;
      }
      game.passClaim(seat);
      afterTurnChange();
      return;
    }
    return;
  }
  if (game.phase === PHASE.DISCARD && seatTypes[game.turn] === 'ai') {
    const seat = game.turn;
    const p = game.players[seat];
    if (canWin(p.hand, game.wildTile, p.melds.length)) { game.selfDrawWin(); finishIfEnded(); return; }
    const k = chooseKang(p.hand, p.melds, game.wildTile);
    if (k) { game.kang(k.tile, { added: k.added }); render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local'); scheduleAi(); return; }
    game.discard(chooseDiscard(p.hand, game.wildTile, { melds: p.melds }));
    render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
    scheduleAi();
  }
}
function afterTurnChange() {
  clearAiTimer();
  render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
  if (game.phase === PHASE.ENDED) { showResult(game.snapshot(currentHumanSeat), currentHumanSeat, 'local'); return; }
  scheduleAi();
}
function finishIfEnded() {
  render(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
  if (game.phase === PHASE.ENDED) showResult(game.snapshot(currentHumanSeat), currentHumanSeat, 'local');
}

// ---------- 统一渲染 ----------
function miniTileHTML(t) {
  return `<span class="mini-tile suit-${t[1]}">${esc(tileName(t))}</span>`;
}
function meldsHTML(melds) {
  return (melds || []).map(x => {
    const label = x.type === 'chow' ? '吃' : x.type === 'pung' ? '碰' : '杠';
    return `<span class="meld-chip"><i>${label}</i>${x.tiles.map(miniTileHTML).join('')}</span>`;
  }).join('');
}
function flowersHTML(flowers) {
  return (flowers || []).map(t => `<span class="mini-tile flower">${esc(tileName(t))}</span>`).join('');
}
// 听牌提示：出哪张牌能听（只给提示，不代打）
function tenpaiHint(snap, mySeat) {
  const me = snap.players[mySeat];
  if (!me || !Array.isArray(me.hand)) return '';
  if (snap.phase !== PHASE.DISCARD || snap.turn !== mySeat) return '';
  const meldCount = me.melds.length;
  try {
    if (canWin(me.hand, snap.wildTile, meldCount)) return '';
    const seen = new Set();
    let best = null;
    for (const t of me.hand) {
      if (seen.has(t)) continue;
      seen.add(t);
      const rest = me.hand.slice();
      rest.splice(rest.indexOf(t), 1);
      const waits = winningTiles(rest, snap.wildTile, meldCount);
      if (waits.length && (!best || waits.length > best.waits.length)) best = { tile: t, waits };
    }
    if (!best) return '';
    return `提示：打 ${tileName(best.tile)} 可听 ${best.waits.map(tileName).join(' ')}`;
  } catch {
    return '';
  }
}

const CLAIM_NAMES = { pung: '碰', chow: '吃', kong: '杠', win: '胡' };
// 牌河：按座位分组，每行一位玩家的弃牌；最新一张高亮，被吃碰杠胡取走的淡显
function riverHTML(snap, mySeat, m) {
  const ds = snap.discards || [];
  if (!ds.length) return '';
  const order = [];
  const bySeat = new Map();
  ds.forEach((d, i) => {
    if (!bySeat.has(d.seat)) { bySeat.set(d.seat, []); order.push(d.seat); }
    bySeat.get(d.seat).push({ ...d, idx: i });
  });
  const claimed = ds.filter(d => d.claimed).length;
  const head = `<div class="river-head"><span>牌河</span><span>共 ${ds.length} 张${claimed ? ` · 被取走 ${claimed}` : ''}</span></div>`;
  const rows = order.map(seat => {
    const tiles = bySeat.get(seat);
    const chips = tiles.map(t => {
      const cls = `river-tile suit-${t.tile[1]}${t.claimed ? ' claimed' : ''}${t.idx === ds.length - 1 ? ' latest' : ''}`;
      const tip = t.claimed ? `被${CLAIM_NAMES[t.claimed] || ''}` : '';
      return `<span class="${cls}" title="${esc(tip)}">${esc(tileName(t.tile))}</span>`;
    }).join('');
    return `<div class="river-row"><span class="river-who">${esc(plainWho(seat, snap, m))}</span><div class="river-tiles">${chips}</div></div>`;
  }).join('');
  return head + rows;
}

function render(snap, mySeat, m) {
  if (!snap) return;
  $('wallInfo').textContent = `牌墙 ${snap.wallLeft}`;
  $('wildInfo').textContent = snap.wildRule === 'zhong' ? `红中王 · 赖子 ${tileName(snap.wildTile)}` : `赖子 ${tileName(snap.wildTile)}`;

  const oppBox = $('opponents');
  oppBox.innerHTML = '';
  snap.players.forEach(p => {
    if (p.seat === mySeat && snap.phase !== PHASE.ENDED) return;
    const div = document.createElement('div');
    div.className = 'opp' + (snap.turn === p.seat ? ' active' : '');
    const who = m === 'net' ? esc(snap.room?.seats?.[p.seat]?.name || `座位${p.seat}`) : `座位${p.seat}<span class="who-tag">${p.isAI ? '电脑' : '真人'}</span>`;
    div.innerHTML = `<div class="opp-name"><span>${who}${p.seat === snap.dealer ? '（庄）' : ''}</span><span>${p.score}分 · ${p.handCount}张</span></div>
      <div class="tiles-mini">${'<span class="back"></span>'.repeat(Math.min(p.handCount, 13))}</div>
      <div class="melds-mini">${meldsHTML(p.melds)}</div>
      ${p.flowers && p.flowers.length ? `<div class="opp-flowers"><span class="flower-label">花牌</span>${flowersHTML(p.flowers)}</div>` : ''}`;
    oppBox.appendChild(div);
  });

  if (snap.lastDiscard) {
    $('discardLabel').textContent = `${plainWho(snap.lastDiscard.from, snap, m)} 打出`;
    $('lastDiscard').textContent = tileName(snap.lastDiscard.tile);
    $('lastDiscard').className = `last-discard suit-${snap.lastDiscard.tile[1]}`;
  } else if (snap.kangFrom !== null && snap.kangFrom !== undefined) {
    $('discardLabel').textContent = `${plainWho(snap.kangFrom, snap, m)} 补杠`;
    $('lastDiscard').textContent = snap.kangTile ? tileName(snap.kangTile) : '—';
    $('lastDiscard').className = 'last-discard' + (snap.kangTile ? ` suit-${snap.kangTile[1]}` : '');
  } else if (snap.discards && snap.discards.length) {
    const last = snap.discards[snap.discards.length - 1];
    const taken = last.claimed ? `（被${CLAIM_NAMES[last.claimed] || ''}）` : '';
    $('discardLabel').textContent = `${plainWho(last.seat, snap, m)} 打出${taken}`;
    $('lastDiscard').textContent = tileName(last.tile);
    $('lastDiscard').className = `last-discard suit-${last.tile[1]}`;
  } else {
    $('discardLabel').textContent = '牌河';
    $('lastDiscard').textContent = '—';
    $('lastDiscard').className = 'last-discard empty';
  }
  const st = $('statusLine');
  st.textContent = statusText(snap, mySeat, m);
  const myTurnNow = (snap.phase === PHASE.DISCARD && snap.turn === mySeat) ||
                    (snap.phase === PHASE.CLAIM && !!snap.pendingClaims[mySeat]);
  st.className = 'status-line' + (myTurnNow ? ' mine' : '');
  const river = $('river');
  if (river) river.innerHTML = riverHTML(snap, mySeat, m);

  const myArea = document.querySelector('.my-area');
  const me = snap.players[mySeat];
  if (mySeat >= 0 && me && Array.isArray(me.hand) && snap.phase !== PHASE.ENDED) {
    myArea.style.display = '';
    $('mySeatLabel').textContent = `座位 ${mySeat}${mySeat === snap.dealer ? '（庄家）' : ''}`;
    $('myScore').textContent = `${me.score} 分`;
    $('myMelds').innerHTML = meldsHTML(me.melds);
    const flowerBox = $('myFlowers');
    const fl = me.flowers || [];
    flowerBox.innerHTML = fl.length
      ? `<span class="flower-label">花牌</span>${flowersHTML(fl)}<span class="flower-fan">+${fl.length} 番</span>`
      : (snap.useFlowers ? '<span class="flower-label">花牌 —</span>' : '');
    flowerBox.style.display = fl.length || snap.useFlowers ? '' : 'none';
    const hintEl = $('myHint');
    if (hintEl) {
      const hint = tenpaiHint(snap, mySeat);
      hintEl.textContent = hint;
      hintEl.style.display = hint ? '' : 'none';
    }
    const handBox = $('myHand');
    handBox.innerHTML = '';
    const canAct = (snap.phase === PHASE.DISCARD && snap.turn === mySeat) ||
                   (snap.phase === PHASE.CLAIM && !!snap.pendingClaims[mySeat]);
    // 摸到的牌经整手排序后位置不固定（同牌值的最后一张即新摸那张），
    // 用 lastIndexOf 精确定位，使其高亮并单独留白，贴近真实理牌习惯。
    const drawnIdx = canAct && snap.phase === PHASE.DISCARD
      ? drawnTileIndex(me.hand, snap.drawnTile) : -1;
    me.hand.forEach((t, i) => {
      const el = document.createElement('div');
      const isDrawn = i === drawnIdx;
      el.className = 'tile suit-' + t[1] + (t[1] === 'z' ? ' honor' : '') + (isDrawn ? ' drawn' : '') + (canAct ? '' : ' disabled') + (t === snap.wildTile ? ' wild' : '');
      el.innerHTML = `${tileName(t)}${t === snap.wildTile ? '<span class="sub">赖</span>' : ''}`;
      if (canAct && snap.phase === PHASE.DISCARD && snap.turn === mySeat) {
        el.onclick = () => doAction('discard', { tile: t }, snap, mySeat, m);
      }
      handBox.appendChild(el);
    });
    renderActionBar(snap, mySeat, m);
  } else {
    myArea.style.display = 'none';
  }
}

function statusText(snap, mySeat, m) {
  if (snap.phase === PHASE.ENDED) return '牌局结束';
  if (snap.phase === PHASE.CLAIM) {
    const pending = Object.keys(snap.pendingClaims).map(Number)
      .map(seat => plainWho(seat, snap, m)).join('、');
    if (snap.kangFrom !== null && snap.kangFrom !== undefined) return `${plainWho(snap.kangFrom, snap, m)} 补杠，等待抢杠（${pending}）`;
    return `等待吃碰胡操作（${pending}）`;
  }
  const label = m === 'local' ? (seatTypes[snap.turn] === 'ai' ? '（电脑思考中…）' : '（真人）') : '（等待操作）';
  return `轮到 ${plainWho(snap.turn, snap, m)}${label}`;
}

function renderActionBar(snap, mySeat, m) {
  const bar = $('actionBar');
  bar.innerHTML = '';
  if (snap.phase === PHASE.DISCARD && snap.turn === mySeat) {
    const me = snap.players[mySeat];
    if (canWin(me.hand, snap.wildTile, me.melds.length)) {
      bar.appendChild(mkBtn('胡', 'win', () => doAction('selfDrawWin', {}, snap, mySeat, m)));
    }
    const k = chooseKang(me.hand, me.melds, snap.wildTile);
    if (k) bar.appendChild(mkBtn(k.added ? '补杠' : '暗杠', '', () => doAction('kang', { tile: k.tile, added: k.added }, snap, mySeat, m)));
  }
  if (snap.phase === PHASE.CLAIM && snap.pendingClaims[mySeat]) {
    const opts = snap.pendingClaims[mySeat];
    if (opts.win) bar.appendChild(mkBtn('胡', 'win', () => doAction('ronWin', {}, snap, mySeat, m)));
    if (opts.kong) bar.appendChild(mkBtn('杠', '', () => doAction('kong', {}, snap, mySeat, m)));
    if (opts.pung) bar.appendChild(mkBtn('碰', '', () => doAction('pung', {}, snap, mySeat, m)));
    if (opts.chow) opts.chow.forEach(choice => {
      bar.appendChild(mkBtn('吃 ' + choice.map(tileName).join(''), '', () => doAction('chow', { chow: choice }, snap, mySeat, m)));
    });
    bar.appendChild(mkBtn('过', '', () => doAction('pass', {}, snap, mySeat, m)));
  }
}
function mkBtn(label, cls, onclick) {
  const b = document.createElement('button');
  b.className = 'btn ' + cls;
  b.textContent = label;
  b.onclick = onclick;
  return b;
}

// 统一动作分发
function doAction(action, payload, snap, seat, m) {
  if (m === 'local') {
    let r;
    switch (action) {
      case 'discard': r = game.discard(payload.tile); break;
      case 'selfDrawWin': r = game.selfDrawWin(); break;
      case 'ronWin': r = game.ronWin(seat); break;
      case 'pung': case 'kong': case 'chow': r = game.claimMelds(seat, action, payload.chow); break;
      case 'kang': r = game.kang(payload.tile, { added: payload.added }); break;
      case 'pass': r = game.passClaim(seat); break;
      default: r = { ok: false, error: '未知操作' };
    }
    if (!r.ok) { toast(r.error); return; }
    afterTurnChange();
  } else {
    postJSON(`/api/rooms/${net.code}/action`, { token: net.token, action, ...payload })
      .then(j => { if (!j.ok) toast(j.error || '操作失败'); })
      .catch(e => toast('网络错误：' + e.message));
  }
}

// ---------- 结算 ----------
function showResult(snap, mySeat, m) {
  const r = snap.result;
  if (!r) return;
  $('resultTitle').textContent = r.type === 'draw' ? '流局' : `${plainWho(r.winner, snap, m)} ${r.selfDraw ? '自摸' : '胡牌'}`;
  if (r.type === 'win') {
    const chips = r.fanList.map(f => `<span class="fan-chip">${esc(f.name)} +${f.fans}</span>`).join('');
    $('resultDetail').innerHTML = `<div>${r.fans} 番 ${chips}</div><div style="font-size:12px;opacity:.7">${r.selfDraw ? '自摸：三家各付' : `点炮：${esc(plainWho(r.loser, snap, m))} 独付`}</div>`;
  } else {
    $('resultDetail').textContent = r.reason;
  }
  $('resultScores').innerHTML = snap.players.map(p => {
    const d = r.delta ? r.delta[p.seat] : 0;
    const cls = d > 0 ? 'up' : d < 0 ? 'down' : '';
    return `<div class="score-row"><span>${esc(plainWho(p.seat, snap, m))}</span><span class="${cls}">${p.score} 分 ${d ? `(${d > 0 ? '+' : ''}${d})` : ''}</span></div>`;
  }).join('');
  show('result');
}

// ---------- 启动 ----------
loadSettings();
renderSeatConfig();
refreshRuleUi();
show('setup');
