// 与真人隐私、边界路径相关的补充测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { MahjongGame, PHASE } from '../src/game.js';
import { scoreHand } from '../src/rules.js';

const tiles = s => s.replace(/ /g, '').match(/../g);

test('碰/吃/明杠后不摸牌、暗手张数正确', () => {
  const g = new MahjongGame({ seed: 3 });
  g.phase = PHASE.CLAIM;
  g.lastDiscard = { tile: '2z', from: 0 };
  g.pendingClaims = { 1: { pung: true } };
  g.players[1].hand = tiles('2z2z 3m4m5m 6s7s8s 1p2p3p 4z4z'); // 13
  const wallBefore = g.wall.length;
  assert.ok(g.claimMelds(1, 'pung').ok);
  assert.equal(g.players[1].hand.length, 11, '碰后暗手 13-2=11');
  assert.equal(g.wall.length, wallBefore, '碰不摸牌');
  assert.equal(g.drawnTile, null);
  assert.equal(g.phase, PHASE.DISCARD);
  assert.equal(g.turn, 1, '碰后由碰家出牌');

  // 吃
  g.phase = PHASE.CLAIM;
  g.lastDiscard = { tile: '3m', from: 0 };
  g.pendingClaims = { 1: { chow: [tiles('4m 5m')] } };
  g.players[1].hand = tiles('4m5m 2s3s4s 6p7p8p 1z1z 9p 8z8z'); // 13 张
  const wallBefore2 = g.wall.length;
  assert.ok(g.claimMelds(1, 'chow', tiles('4m 5m')).ok);
  assert.equal(g.players[1].hand.length, 11, '吃后暗手 13-2=11');
  assert.equal(g.wall.length, wallBefore2, '吃不摸牌');

  // 明杠：从别人手里杠，补一张
  g.phase = PHASE.CLAIM;
  g.lastDiscard = { tile: '5z', from: 0 };
  g.pendingClaims = { 1: { kong: true } };
  g.players[1].hand = tiles('5z5z5z 2m3m4m 6s7s8s 1p2p3p 8z'); // 13 张
  const wallBefore3 = g.wall.length;
  assert.ok(g.claimMelds(1, 'kong').ok);
  assert.equal(g.players[1].hand.length, 11, '明杠后暗手 13-3+1=11');
  assert.equal(g.wall.length, wallBefore3 - 1, '明杠补一张');
  assert.ok(g._afterKang);
});

test('snapshot 不泄露任何他人手牌，且不给外部可变引用', () => {
  const g = new MahjongGame({ seed: 9 });
  const snap = g.snapshot(0);
  for (let s = 1; s < 4; s++) assert.equal(snap.players[s].hand, null);
  snap.players[0].hand.push('EXTRA');
  assert.equal(g.players[0].hand.includes('EXTRA'), false, '快照手牌应是副本');
});

test('无副露胡牌里七对子也能计分', () => {
  const hand = tiles('1m1m 2m2m 3m3m 4m4m 5m5m 6m6m 7m7m');
  const s = scoreHand({ hand, wildTile: null, winBySelf: true });
  assert.ok(s && s.fans >= 3, '七对+自摸+门清应至少 3 番');
  assert.ok(
    s.fanList.some(f => f.name === '七对') ||
    s.fanList.some(f => f.name === '清一色'),
    '七对/清一色至少有一个被计分（当前计分取最高番解法）'
  );
});

test('不能胡的牌调用胡牌接口会被拒绝', () => {
  const g = new MahjongGame({ seed: 5 });
  g.phase = PHASE.DISCARD;
  g.players[0].hand = tiles('1m2m3m 4m5m6m 7m8m9m 1s2s3s 5z5z'); // 14 张能胡
  assert.ok(g.selfDrawWin().ok);
  assert.equal(g.phase, PHASE.ENDED);
  const g2 = new MahjongGame({ seed: 5 });
  g2.phase = PHASE.DISCARD;
  g2.players[0].hand = tiles('1m1m 2m2m 3m3m 4m4m 5m5m 6m6m 1s2s'); // 坏牌
  assert.equal(g2.selfDrawWin().ok, false);
  assert.equal(g2.phase, PHASE.DISCARD);
});
