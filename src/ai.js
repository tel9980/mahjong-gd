// 广东麻将 · 启发式 AI
// 目标：出牌合理（保留搭子/刻子/对子，早打孤张字牌与边张），
// 副露决策保守（仅在能明显改善手牌时碰/杠/吃），能胡就胡。

import { canWin, winningTiles } from './rules.js';
import { SUITS, HONORS, countTiles, sortTiles } from './tiles.js';

// 一张牌的「孤立度」评分：越高越该留，越低越该打。
function tileUsefulness(hand, tile, wildTile) {
  if (tile === wildTile) return 100; // 赖子留着
  const c = countTiles(hand);
  let score = 0;
  const n = Number(tile[0]);
  const suit = tile[1];

  // 对子/刻子价值
  const same = c[tile] || 0;
  if (same >= 3) score += 30;
  else if (same === 2) score += 12;

  if (suit !== 'z') {
    // 附近搭子（两面/嵌张/边张）
    for (let d = -2; d <= 2; d++) {
      if (d === 0) continue;
      const t = `${n + d}${suit}`;
      if (n + d >= 1 && n + d <= 9 && c[t]) {
        score += Math.abs(d) === 1 ? 8 : 4;
      }
    }
    // 中张比边张好
    if (n >= 3 && n <= 7) score += 3;
  } else {
    // 字牌：只有对子/刻子才有用，否则孤张
    score += same >= 2 ? 6 : -6;
    // 三元牌略高
    if (['5', '6', '7'].includes(tile[0])) score += 2;
  }
  return score;
}

// AI 选择要打出的牌
export function chooseDiscard(hand, wildTile, { melds = [] } = {}) {
  if (!hand.length) return null;
  const c = countTiles(hand);
  // 听牌数：保留更多听牌的打法优先（近似：打完后算听牌）
  let best = null;
  for (const t of sortTiles([...new Set(hand)])) {
    const rest = [...hand];
    rest.splice(rest.indexOf(t), 1);
    const waits = winningTiles(rest, wildTile, melds.length).length;
    const usefulness = tileUsefulness(hand, t, wildTile);
    // 综合分：打掉后听牌越多越好，被打的牌留牌价值越低越好
    const total = waits * 10 - usefulness;
    if (!best || total > best.total) best = { tile: t, total, waits, usefulness };
  }
  return best.tile;
}

// AI 副露决策：返回 'win' | 'pung' | 'kong' | 'chow' | 'pass'
export function chooseClaim({ hand, options, wildTile, meldCount = 0, wallLeft = 100, isNext = false }) {
  if (options.win) return 'win';
  // 牌墙快空时不乱副露
  if (wallLeft < 10) return 'pass';

  const count = countTiles(hand);
  const tile = options._tile; // 由调用方注入刚打出的牌

  if (options.kong && (count[tile] || 0) >= 3) {
    // 杠保留价值高（多摸一张），但会暴露；这里简单同意
    return 'kong';
  }
  if (options.pung) {
    // 已经是刻子材料或字牌刻子才碰
    if ((count[tile] || 0) >= 2 && (tile[1] === 'z' || ['5', '6', '7'].includes(tile[0]))) return 'pung';
    // 中张对子可碰以加速
    if ((count[tile] || 0) >= 2 && Number(tile[0]) >= 4 && Number(tile[0]) <= 6) return 'pung';
  }
  if (options.chow && isNext) {
    // 吃仅在能凑顺子且不破坏对子时（简化：听牌提升才吃）
    // 注意 handBeforeDraw 长度 = 13 - 3*meldCount；吃后会消耗 2 张手牌并新增 1 个副露：
    // 吃后手牌 11 - 3*meldCount = 13 - 3*(meldCount+1) - 1，故用 -1 张的听牌数近似比较。
    let after = -1;
    const chosen = options.chow[0];
    const afterHand = [...hand];
    for (const t of chosen) {
      const i = afterHand.indexOf(t);
      if (i >= 0) afterHand.splice(i, 1);
    }
    const before = winningTiles(hand, wildTile, meldCount).length;
    // 吃进一张后手牌需要打出一张，遍历所有可打牌的最大听牌数
    for (const drop of new Set(afterHand)) {
      const rest = [...afterHand];
      rest.splice(rest.indexOf(drop), 1);
      const w = winningTiles(rest, wildTile, meldCount + 1).length;
      if (w > after) after = w;
    }
    if (after > before) return 'chow';
  }
  return 'pass';
}

// 是否暗杠/补杠（自己回合）
export function chooseKang(hand, melds, wildTile) {
  const c = countTiles(hand);
  for (const t of Object.keys(c)) {
    if (t !== wildTile && c[t] === 4) return { tile: t, added: false };
  }
  for (const m of melds) {
    if (m.type === 'pung' && hand.includes(m.tiles[0])) {
      return { tile: m.tiles[0], added: true };
    }
  }
  return null;
}
