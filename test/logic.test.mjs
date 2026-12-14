// 纯逻辑单元测试（node:test，无第三方依赖）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWall, makeRng, shuffle, countTiles, sortTiles } from '../src/tiles.js';
import { canWin, winningTiles, scoreHand, settle } from '../src/rules.js';
import { ORPHANS } from '../src/rules.js';
import { MahjongGame, PHASE } from '../src/game.js';
import { chooseDiscard, chooseClaim, chooseKang } from '../src/ai.js';

const tiles = s => s.replace(/ /g, '').match(/../g);

test('牌墙 136 张、每种 4 张', () => {
  const wall = buildWall();
  assert.equal(wall.length, 136);
  const c = countTiles(wall);
  assert.equal(Object.keys(c).length, 34);
  assert.ok(Object.values(c).every(n => n === 4));
});

test('同种子牌墙可复现，不同种子不同', () => {
  const a = shuffle(buildWall(), makeRng(42));
  const b = shuffle(buildWall(), makeRng(42));
  const c = shuffle(buildWall(), makeRng(43));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('标准胡牌判定：四副一将、七对、坏牌', () => {
  assert.ok(canWin(tiles('1m2m3m 4m5m6m 7m8m9m 1s2s3s 5z5z'), null));
  assert.ok(canWin(tiles('1m1m 2m2m 3m3m 4m4m 5m5m 6m6m 7m7m'), null));
  assert.equal(canWin(tiles('1m1m 2m2m 3m3m 4m4m 5m5m 6m6m 1s2s'), null), null);
});

test('赖子百搭与听牌', () => {
  // 1m 为赖子：13 张差一张胡，听多张
  const hand = ['1m', '1m', '2m', '3m', '4s', '5s', '6s', '7p', '8p', '9p', '1z', '1z', '1z'];
  // 13 张：4m 或 1s 可胡（用赖子补）
  const waits = winningTiles(hand, '1m');
  assert.ok(waits.length > 0, '应存在听牌');
  assert.ok(canWin([...hand, waits[0]], '1m'), '听牌应能胡');
});

test('副露后暗手数正确：碰一手 11 张可胡', () => {
  const hand = tiles('1m2m3m 4m5m6m 7m8m9m 5z5z'); // 11 张
  assert.equal(hand.length, 11);
  assert.ok(canWin(hand, null, 1), '1 个副露时 11 张应能胡');
  assert.equal(canWin(hand, null, 0), null, '无副露时 11 张不能胡');
});

test('番种与结算：自摸各家付、点炮一家付 3 倍', () => {
  const hand = tiles('1m1m1m 2m2m2m 3m3m3m 4s4s4s 5z5z');
  const s = scoreHand({ hand, winBySelf: false, wildTile: null });
  assert.ok(s.fans >= 2, '应有清一色等番');
  const s100 = scoreHand({ hand, winBySelf: true, wildTile: null });
  assert.ok(s100.fans >= 2, '碰碰胡+自摸应至少 2 番');
  assert.deepEqual(settle({ winners: [0], loser: 1, selfDraw: true, fans: 1 }), [6, -2, -2, -2], '1番自摸：底分2，庄家+6，三家各-2');
  assert.deepEqual(settle({ winners: [0], loser: 2, selfDraw: false, fans: 1 }), [6, 0, -6, 0], '1番点炮：点炮者-6');
});

test('状态机：发牌、出牌轮转、赖子与隐私快照', () => {
  const g = new MahjongGame({ seed: 42, aiSeats: [1, 2, 3] });
  assert.equal(g.phase, PHASE.DISCARD);
  assert.equal(g.players.map(p => p.hand.length).join(','), '14,13,13,13');
  assert.equal(g.wall.length, 82);
  const snap = g.snapshot(0);
  assert.ok(Array.isArray(snap.players[0].hand));
  assert.equal(snap.players[1].hand, null, '他人手牌不得出现在快照');
  const t = g.players[0].hand[0];
  const r = g.discard(t);
  assert.ok(r.ok);
  assert.equal(g.players[0].hand.length, 13);
  assert.ok([PHASE.CLAIM, PHASE.DISCARD].includes(g.phase));
});

test('混合人机：AI 过牌不替真人做决定', () => {
  const g = new MahjongGame({ seed: 7, aiSeats: [1, 2] }); // 座位 3 是真人
  // 手工构造吃碰场景：1 碰 2z、2 吃 3m（下家），真人 3 无操作
  g.players[1].hand = tiles('2z2z 4m4m 5m6m 7s8s9s 1p2p3p 5z');
  g.players[2].hand = tiles('4m5m 2s3s4s 6p7p8p 1z1z 5z6z7z 2p');
  g.players[3].hand = tiles('1m1m 7p7p 3s3s 4z4z 6z6z 2m3m4m 5p');
  // 统一裁到 13 张（多出的随意删）
  g.players.forEach(p => { while (p.hand.length > 13) p.hand.pop(); });
  g.phase = PHASE.CLAIM;
  g.turn = 3;
  g.drawnTile = null;
  g.lastDiscard = { tile: '2z', from: 0 };
  g.pendingClaims = { 1: { pung: true }, 2: { chow: [tiles('4m 5m 6m')] } };
  assert.ok(g.passClaim(1).ok, 'AI 可单独过牌');
  assert.equal(Object.keys(g.pendingClaims).join(','), '2', '真人/其他人的决策不受影响');
  assert.equal(g.phase, PHASE.CLAIM);
  assert.ok(g.passClaim(2).ok);
  assert.equal(g.phase, PHASE.DISCARD, '全部过完后才轮转');
  assert.equal(g.turn, 0);
});

test('十三幺：13 种幺九字牌成对可胡，缺一种不可胡', () => {
  const thirteen = [...ORPHANS, ORPHANS[0], ORPHANS[3]]; // 13 种各一张 + 两张成对
  assert.equal(thirteen.length, 15);
  const hand14 = thirteen.slice(0, 14); // 保留一种成对（取前 14 张，1z 有成对）
  assert.ok(canWin(hand14, null), '13 种幺九字牌其中一种成对应可胡十三幺');
  const s = scoreHand({ hand: hand14, winBySelf: true, wildTile: null });
  assert.ok(s.fanList.some(f => f.name === '十三幺'), '应判定为十三幺番');
  const missing = [...ORPHANS.slice(0, 12), ORPHANS[0], '2m']; // 13 种里少 7z，多一张 2m
  assert.equal(missing.length, 14);
  assert.equal(canWin(missing, null), null, '缺一种幺九牌不可胡十三幺');
});

test('新番种：龙七对、大三元、字一色', () => {
  const dragon7 = tiles('1m1m1m1m 2m2m2m2m 3m3m 4s4s 5s5s');
  const s7 = scoreHand({ hand: dragon7, winBySelf: true, wildTile: null });
  assert.ok(s7.fanList.some(f => f.name === '龙七对'));
  const big3 = tiles('5z5z5z 6z6z6z 7z7z7z 1m2m3m 1z1z');
  const s3 = scoreHand({ hand: big3, winBySelf: true, wildTile: null });
  assert.ok(s3.fanList.some(f => f.name === '大三元'), '应判大三元');
  const allHonor = tiles('1z1z1z 2z2z2z 3z3z3z 5z5z5z 7z7z');
  const sh = scoreHand({ hand: allHonor, winBySelf: true, wildTile: null });
  assert.ok(sh.fanList.some(f => f.name === '字一色'));
});

test('抢杠胡：补杠时其他人可胡，点炮者为补杠者，带抢杠番', () => {
  const g = new MahjongGame({ seed: 99, aiSeats: [1, 2, 3] });
  // 座位0 手里有补杠素材（碰1m + 手里1m），构造一个听1m的对手（座位1）
  const tile = g.wildTile === '1m' ? '2m' : '1m';
  const filler = tile === '1m' ? '2m' : '1m';
  // 座位0 已碰 tile，手里再握一张 tile 可补杠（13 张暗手）
  g.players[0].hand = tiles(`${tile} ${filler}3m4m 5s6s7s 1p2p3p 5z 6z 7z 4z`);
  g.players[0].melds = [{ type: 'pung', tiles: [tile, tile, tile], from: 1, open: true }];
  // 座位1 听 tile：手握一张 tile + 四副顺子（13 张），再来 tile 成对即胡
  g.players[1].hand = tiles(`${tile} 1s2s3s 4s5s6s 7s8s9s 1p2p3p`);
  assert.equal(g.players[1].hand.length, 13);
  g.phase = PHASE.DISCARD; g.turn = 0;
  const r = g.kang(tile, { added: true });
  assert.ok(r.ok, '应能补杠');
  assert.equal(g.phase, PHASE.CLAIM, '补杠进入抢杠等待');
  assert.equal(g.pendingClaims[1]?.win, true, '听牌对手应能抢杠胡');
  const scoreBefore = g.players.map(p => p.score);
  const w = g.ronWin(1);
  assert.ok(w.ok, '应能抢杠胡');
  assert.equal(g.phase, PHASE.ENDED);
  assert.equal(g.result.loser, 0, '点炮者是补杠者座位0');
  assert.ok(g.result.fanList.some(f => f.name === '抢杠胡'), '带抢杠番');
  assert.notDeepEqual(g.players.map(p => p.score), scoreBefore, '分数发生变化');
});

test('AI 决策：孤张字牌优先打出', () => {
  const hand = tiles('1m2m3m 4m5m6m 7m8m9m 1s2s3s 1z 5z'); // 14 张，含孤张 1z 和 5z
  assert.equal(hand.length, 14);
  const t = chooseDiscard(hand, null, { melds: [] });
  assert.ok(['1z', '5z'].includes(t), '应优先打出孤张字牌');
});

test('AI 不会碰无关牌、不会乱吃', () => {
  const hand = tiles('1m2m3m 4m5m6m 7m8m9m 1s2s3s 5z5z5z'); // 13 张
  const r = chooseClaim({ hand, options: { pung: true, chow: [tiles('3m 4m 5m')] }, wildTile: null, meldCount: 0, wallLeft: 80, isNext: true, _tile: '2p' });
  assert.equal(r, 'pass');
});

test('杠：暗杠后从牌尾补牌并标记杠上开花', () => {
  const g = new MahjongGame({ seed: 11 });
  // 赖子不能被当作四张杠素材，选一个非赖子牌
  const kongTile = g.wildTile === '1m' ? '2m' : '1m';
  const filler = kongTile === '1m' ? '2m' : '1m';
  g.players[0].hand = tiles(`${kongTile}${kongTile}${kongTile}${kongTile} ${filler}3m4m 5s6s7s 1p2p3p 5z`);
  g.phase = PHASE.DISCARD; g.turn = 0; g.drawnTile = null;
  const before = g.wall.length;
  assert.equal(g.players[0].hand.length, 14);
  const r = g.kang(kongTile);
  assert.ok(r.ok, `应能暗杠 ${kongTile}，赖子=${g.wildTile}`);
  assert.equal(g.players[0].hand.length, 11, '暗杠 4 张 + 补摸 1 张：14-4+1=11 张暗手');
  assert.equal(g.wall.length, before - 1, '杠后从牌尾补一张');
  assert.equal(g.players[0].melds.length, 1);
  assert.equal(g.players[0].melds[0].type, 'kong');
  assert.ok(g._afterKang, '杠后摸牌应标记杠上开花');
  assert.equal(chooseKang(g.players[0].hand, g.players[0].melds, g.wildTile), null, '杠完不应再提示杠');
});
