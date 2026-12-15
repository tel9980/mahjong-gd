// 纯逻辑单元测试（node:test，无第三方依赖）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWall, makeRng, shuffle, countTiles, sortTiles, drawnTileIndex, tileName } from '../src/tiles.js';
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

test('牌河记录：被碰/点炮胡取走的牌带 claimed 标记', () => {
  // 碰
  const g = new MahjongGame({ seed: 7, aiSeats: [1, 2, 3] });
  const t = g.wildTile === '7m' ? '8m' : '7m';
  g.players[0].hand = [t, ...tiles('1m2m4m 4s5s6s 7p8p9p 2z3z5z 6z 9s')].slice(0, 14);
  g.players[1].hand = [t, t, ...tiles('1s4s7s 2p4p6p 1z3z5z 7z 9m 2m 6m')].slice(0, 13);
  g.players[2].hand = tiles('1m5m8m 2s5s8s 3p6p9p 2z4z6z 9z');
  g.players[3].hand = tiles('3m6m9m 3s6s9s 1p5p8p 1z7z 5z');
  g.phase = PHASE.DISCARD; g.turn = 0; g.drawnTile = null;
  const d = g.discard(t);
  assert.ok(d.ok, '应能出牌');
  let last = g.discards[g.discards.length - 1];
  assert.equal(last.tile, t); assert.equal(last.seat, 0);
  assert.equal(last.claimed, undefined, '刚打出的牌还没有被取走');
  assert.ok(g.pendingClaims[1]?.pung, '座位1 应能碰');
  const r = g.claimMelds(1, 'pung');
  assert.ok(r.ok);
  last = g.discards[g.discards.length - 1];
  assert.equal(last.claimed, 'pung', '被碰走的牌要标记');
  assert.equal(g.lastDiscard, null);

  // 点炮胡
  const g2 = new MahjongGame({ seed: 5, aiSeats: [1, 2, 3] });
  const w = g2.wildTile === '7m' ? '8m' : '7m';
  g2.players[0].hand = sortTiles([w, ...tiles('2p2p 5p5p 8p8p 1z1z 3z3z 6z6z 9z')]);
  g2.players[1].hand = tiles(`${w} 1m2m3m 4m5m6m 1s2s3s 4s5s6s`);
  g2.players[2].hand = tiles('3m6m9m 3s6s9s 2p4p7p 1z7z 5z');
  g2.players[3].hand = tiles('1m5m8m 2s5s8s 3p6p9p 2z4z6z 9z');
  g2.phase = PHASE.DISCARD; g2.turn = 0; g2.drawnTile = null;
  assert.ok(g2.discard(w).ok);
  assert.equal(g2.pendingClaims[1]?.win, true, '座位1 应能点炮胡');
  assert.ok(g2.ronWin(1).ok);
  assert.equal(g2.discards[g2.discards.length - 1].claimed, 'win', '被胡走的牌要标记');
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

test('摸牌高亮定位：整手排序后新牌在 lastIndexOf 位置', () => {
  const hand = tiles('1m2m3m 4m5m6m 7m8m9m 1s2s3s 5z5z');
  hand.push('7z'); // 新摸的牌，排序前加在末尾
  const sorted = sortTiles(hand);
  // 7z 是字牌中最大的，排序后确实落在末位；这里验证 lastIndexOf 无论位置都能定位。
  assert.equal(sorted[drawnTileIndex(sorted, '7z')], '7z');
  // 同牌值多张时锁定最后一张（摸到的那张）
  const many = tiles('1m1m1m 2m2m2m 3m3m3m 4m4m4m 5m5m 6m6m');
  many.push('1m');
  assert.equal(drawnTileIndex(many, '1m'), many.lastIndexOf('1m'));
  assert.equal(drawnTileIndex(many, null), -1);
});

test('补杠无人抢杠：过牌后自动补牌并回到出牌阶段', () => {
  const g = new MahjongGame({ seed: 77 });
  const tile = g.wildTile === '1m' ? '2m' : '1m';
  const filler = tile === '1m' ? '2m' : '1m';
  // 座位0 碰 tile + 手里一张 tile 可补杠（有 1 个副露时轮到自己应为 11 张暗手）
  g.players[0].hand = tiles(`${tile} 3m4m5m 6s7s8s 1p2p3p 5z`);
  assert.equal(g.players[0].hand.length, 11);
  g.players[0].melds = [{ type: 'pung', tiles: [tile, tile, tile], from: 1, open: true }];
  for (let s = 1; s < 4; s++) {
    const h = tiles('1m1m2m2m3m3m4m4m5m5m6m6m7m7m');
    g.players[s].hand = h.filter(t => t !== tile);
    while (g.players[s].hand.length < 13) g.players[s].hand.push(filler === tile ? '9p' : filler);
  }
  g.phase = PHASE.DISCARD; g.turn = 0;
  const r = g.kang(tile, { added: true });
  assert.ok(r.ok, '应能补杠');
  assert.equal(g.phase, PHASE.CLAIM, '补杠先进入抢杠等待');
  assert.equal(Object.keys(g.pendingClaims).length, 0, '无人能抢杠');
  const wallBefore = g.wall.length;
  const pass = g.passClaims();
  assert.ok(pass.ok, '无人抢杠时可确认过牌');
  assert.equal(g.phase, PHASE.DISCARD, '确认后回到出牌阶段');
  assert.equal(g.turn, 0, '补杠者继续出牌');
  assert.equal(g.wall.length, wallBefore - 1, '补牌从牌尾摸一张');
  assert.equal(g.players[0].hand.length, 11, '补杠后 11 张暗手等待打出（11-1+1）');
});

test('混合人机：AI 过牌后真人吃碰胡机会保留，且可单人过牌', () => {
  const g = new MahjongGame({ seed: 123, aiSeats: [1, 3] });
  // 座位0 真人握两张 1m 可碰；座位2 真人；座位1 AI 也有 1m 可碰
  g.players[0].hand = tiles('1m1m 2s3s4s 5s6s7s 1p2p3p 5z6z');
  g.players[1].hand = tiles('1m 2m3m4m 5s6s7s 1p2p3p 5z 9p');
  g.players[2].hand = tiles('2m3m4m 5s6s7s 1p2p3p 5z 9p 9s');
  g.players[3].hand = tiles('3m4m5m 6s7s8s 2p3p4p 6z 9p 9s');
  g.phase = PHASE.DISCARD; g.turn = 1;
  const r = g.discard('1m');
  assert.ok(r.ok, 'AI 座位1 打出 1m');
  assert.equal(g.phase, PHASE.CLAIM);
  const claims = g.pendingClaims;
  assert.ok(claims[0]?.pung, '真人座位0 应保留碰的机会');
  // AI 座位3 若无操作不出现在 claims；真人过牌只删自己，不影响别人
  const before = Object.keys(g.pendingClaims);
  g.passClaim(0);
  assert.ok(!g.pendingClaims[0], '真人0 过牌后自己的机会清除');
  assert.ok(Object.keys(g.pendingClaims).every(s => +s !== 0), '不影响其他待决座位');
});

test('赖子算法：4 张赖子、七对带赖子、十三幺带赖子', () => {
  // 4 张赖子极端牌型（旧实现会枚举赖子替身组合爆炸）
  assert.ok(canWin(tiles('1m1m1m1m 2s3s4s 5s6s7s 1p2p3p 9p'), '1m', 0));
  // 七对带赖子：6 对 + 2 张赖子 凑成第 7 对
  const seven = tiles('1m1m 2m2m 3s3s 4s4s 5p5p 6p6p 7z7z');
  assert.ok(canWin(seven, '7z', 0));
  const scoreSeven = scoreHand({ hand: seven, winBySelf: true, wildTile: '7z' });
  assert.ok(scoreSeven && scoreSeven.fanList.some(f => f.name === '七对' || f.name === '龙七对'));
  // 十三幺带赖子：12 种幺九字牌 + 1 张重复 + 1 张赖子补缺
  const orphanMiss = tiles('1m9m1s9s1p9p 1z2z3z4z5z6z 1m 7z');
  assert.ok(canWin(orphanMiss, '7z', 0));
  const score13 = scoreHand({ hand: orphanMiss, winBySelf: true, wildTile: '7z' });
  assert.ok(score13 && score13.fanList.some(f => f.name === '十三幺'));
});

test('赖子玩法：红中王（红中恒为赖子，不翻牌）', () => {
  const g = new MahjongGame({ seed: 5, aiSeats: [1, 2, 3], wildRule: 'zhong' });
  assert.equal(g.wildTile, '5z', '红中王：赖子应为红中 5z');
  assert.equal(g.wildRule, 'zhong');
  // 不翻走牌：136 - 13*4 发牌 - 1 庄家摸 = 83
  assert.equal(g.wall.length, 136 - 13 * 4 - 1);
  assert.equal(g.snapshot(0).wildTile, '5z');
  // 红中作赖子：红中红中作将，其余 3 顺 + 1 刻
  assert.ok(canWin(tiles('5z5z 1m2m3m 4s5s6s 7p8p9p 1z1z1z'), '5z', 0));
  // 默认翻牌模式不变
  const g2 = new MahjongGame({ seed: 5 });
  assert.equal(g2.wildRule, 'flip');
  assert.equal(g2.wall.length, 82);
});

test('十三不靠：13 种互不相靠的牌 + 一张重复', () => {
  assert.ok(canWin(tiles('1m1m4m7m 1s4s7s 1p4p7p 1z2z3z4z'), null, 0), '全不靠牌型可胡');
  assert.equal(canWin(tiles('1m2m4m7m 1s4s7s 1p4p7p 1z2z3z4z'), null, 0), null, '1m2m 相靠不可胡');
  const sc = scoreHand({
    hand: tiles('1m1m4m7m 1s4s7s 1p4p7p 1z2z3z4z'),
    winBySelf: true, wildTile: null,
  });
  assert.ok(sc && sc.fanList.some(f => f.name === '十三不靠'), '应计十三不靠番');
  assert.equal(sc.fans, 8, '十三不靠 6 + 门清 1 + 自摸 1');
});

test('花牌：144 张、补花、每张 +1 番', () => {
  assert.equal(buildWall().length, 136);
  assert.equal(buildWall(true).length, 144);
  assert.equal(tileName('5h'), '梅');
  assert.equal(tileName('8h'), '菊');
  const g = new MahjongGame({ seed: 9, aiSeats: [1, 2, 3], useFlowers: true });
  assert.equal(g.useFlowers, true);
  assert.equal(g.snapshot(0).useFlowers, true);
  // 所有牌要么在牌墙、要么在手牌、要么是已亮出的花牌、要么是翻走的赖子
  const total = g.wall.length + g.players.reduce((s, p) => s + p.hand.length + p.flowers.length, 0) + 1;
  assert.equal(total, 144, '花牌模式下全牌守恒');
  for (const p of g.players) {
    assert.ok(p.hand.every(t => t[1] !== 'h'), '手牌中不应残留花牌');
  }
  // 花牌番：门清 1 + 自摸 1 + 花牌 2 = 4（含 1 刻不构成平胡）
  const sc = scoreHand({
    hand: tiles('1m2m3m 4s5s6s 7p8p9p 1z1z1z 5z5z'),
    winBySelf: true, wildTile: null, context: { flowers: 2 },
  });
  assert.ok(sc && sc.fanList.some(f => f.name === '花牌' && f.fans === 2), '花牌 2 张应计 2 番');
  assert.equal(sc.fans, 4);
});

test('红中王：红中不能碰、不能杠', () => {
  const g = new MahjongGame({ seed: 7, aiSeats: [1, 2, 3], wildRule: 'zhong' });
  g.players[0].hand = tiles('5z5z 1m2m3m 4s5s6s 7p8p9p 1z');
  g.players[1].hand = tiles('5z 2m3m4m 5s6s7s 2p3p4p 2z2z');
  g.players[2].hand = tiles('1m 2m3m4m 5s6s7s 2p3p4p 2z2z 9p');
  g.players[3].hand = tiles('9m 2m3m4m 5s6s7s 2p3p4p 6z6z 9p');
  g.phase = PHASE.DISCARD; g.turn = 1;
  assert.ok(g.discard('5z').ok);
  assert.equal(g.pendingClaims[0], undefined, '红中王模式下红中不能碰/杠/吃');
});
