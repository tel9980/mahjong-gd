// 广东麻将 · 胡牌判定 / 番种 / 计分
//
// 一副和牌 = 4 面子 + 1 将（14 张），或七对 / 龙七对 / 十三幺。
// 已副露的碰/杠/吃各占 1 个面子，因此暗手需要的面子数 = 4 - 副露数。
// 赖子(百搭) = 一张指定牌，可替代任意牌；同一张赖子在一种解法里只占一个位置。

import { SUITS, HONORS, countTiles, removeTiles, totalCount } from './tiles.js';

const ALL_TILES = [
  ...SUITS.flatMap(s => Array.from({ length: 9 }, (_, i) => `${i + 1}${s}`)),
  ...HONORS,
];

// 十三幺的 13 种幺九字牌
const ORPHANS = ['1m', '9m', '1s', '9s', '1p', '9p', '1z', '2z', '3z', '4z', '5z', '6z', '7z'];

// 生成赖子替身的所有组合（去重后的具体牌计数）。
function substituteOptions(count, wildTile, wildCount) {
  const base = { ...count };
  delete base[wildTile];
  if (wildCount === 0) return [base];

  const candidates = ALL_TILES.filter(t => t !== wildTile);
  const results = [];
  function recur(start, left, cur) {
    if (left === 0) { results.push({ ...cur }); return; }
    for (let i = start; i < candidates.length; i++) {
      const t = candidates[i];
      cur[t] = (cur[t] || 0) + 1;
      if (cur[t] <= 4) recur(i, left - 1, cur);
      cur[t] -= 1;
      if (cur[t] === 0) delete cur[t];
    }
  }
  recur(0, wildCount, {});

  return results.map(sub => {
    const merged = { ...base };
    for (const [t, n] of Object.entries(sub)) merged[t] = (merged[t] || 0) + n;
    return merged;
  });
}

// 把一副确定的计数（无赖子）拆成 needMeld 个面子 + 1 对将。
function parseStandard(count, needMeld) {
  const results = [];
  const needTiles = needMeld * 3 + 2;
  if (totalCount(count) !== needTiles) return results;

  const dfs = (c, melds, meldLeft, pairLeft) => {
    if (meldLeft === 0 && pairLeft === 0) {
      if (totalCount(c) === 0) results.push({ melds: [...melds] });
      return;
    }
    if (pairLeft > 0) {
      for (const k of Object.keys(c)) {
        if (c[k] >= 2) dfs(removeTiles(c, [k, k]), melds, meldLeft, 0);
      }
      return;
    }
    for (const k of Object.keys(c)) {
      if (c[k] >= 3) dfs(removeTiles(c, [k, k, k]), [...melds, { type: 'pung', tile: k }], meldLeft - 1, 0);
    }
    for (const s of SUITS) {
      for (let n = 1; n <= 7; n++) {
        const seq = [`${n}${s}`, `${n + 1}${s}`, `${n + 2}${s}`];
        const nc = removeTiles(c, seq);
        if (nc) dfs(nc, [...melds, { type: 'chow', tile: `${n}${s}` }], meldLeft - 1, 0);
      }
    }
  };
  dfs(count, [], needMeld, 1);
  return results;
}

// 七对 / 龙七对（四张相同算两对）
function parseSevenPairs(count) {
  const vals = Object.values(count);
  if (vals.every(n => n === 2 || n === 4)) {
    const pairs = vals.reduce((s, n) => s + n / 2, 0);
    if (pairs === 7) {
      return [{ melds: [], sevenPairs: true, dragonSevenPairs: vals.some(n => n === 4) }];
    }
  }
  return [];
}

// 十三幺：13 种幺九字牌各至少一张，其中一种成对，共 14 张，无副露。
function parseThirteenOrphans(count) {
  if (totalCount(count) !== 14) return [];
  const extra = Object.keys(count).filter(t => !ORPHANS.includes(t));
  if (extra.length) return [];
  if (!ORPHANS.every(t => (count[t] || 0) >= 1)) return [];
  const doubled = ORPHANS.filter(t => count[t] === 2);
  if (doubled.length !== 1) return [];
  return [{ melds: [], thirteenOrphans: true, pair: doubled[0] }];
}

// 胡牌判定入口。
// hand: 暗手牌数组（含刚摸/刚吃进的那张），长度应为 14 - 3*meldCount
// meldCount: 已副露面子数（碰/杠/吃）
// wildTile: 赖子牌字符串或 null
export function canWin(hand, wildTile = null, meldCount = 0) {
  const expected = 14 - 3 * meldCount;
  if (hand.length !== expected) return null;

  const count = countTiles(hand);
  const wildCount = wildTile ? (count[wildTile] || 0) : 0;
  const solutions = [];

  for (const concrete of substituteOptions(count, wildTile, wildCount)) {
    solutions.push(...parseStandard(concrete, 4 - meldCount));
    if (meldCount === 0) {
      solutions.push(...parseSevenPairs(concrete));
      solutions.push(...parseThirteenOrphans(concrete));
    }
  }

  const seen = new Set();
  const uniq = solutions.filter(r => {
    const key = JSON.stringify(r.melds.map(m => `${m.type}:${m.tile}`).sort()) +
      (r.sevenPairs ? ':7p' : '') + (r.thirteenOrphans ? ':13' : '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return uniq.length ? { solutions: uniq } : null;
}

// 听牌分析：13 - 3*meldCount 张暗手，列出所有能胡的牌。
export function winningTiles(handBeforeDraw, wildTile = null, meldCount = 0) {
  const c0 = countTiles(handBeforeDraw);
  const outs = new Set();
  for (const t of ALL_TILES) {
    if ((c0[t] || 0) >= 4) continue;
    if (canWin([...handBeforeDraw, t], wildTile, meldCount)) outs.add(t);
  }
  return [...outs];
}

// 计分与番种。返回 null 表示不能胡。
export function scoreHand({ hand, melds = [], winBySelf = false, wildTile = null, context = {} }) {
  const meldCount = melds.length;
  const win = canWin(hand, wildTile, meldCount);
  if (!win) return null;

  const claimedTiles = melds.flatMap(m => m.tiles || []);
  const allTiles = [...hand, ...claimedTiles];

  let best = null;
  for (const sol of win.solutions) {
    const fans = computeFans({ sol, melds, allTiles, winBySelf, context });
    if (!best || fans.reduce((s, f) => s + f.fans, 0) > best.reduce((s, f) => s + f.fans, 0)) best = fans;
  }
  const fanList = best && best.length ? best : [{ name: '鸡胡', fans: 1 }];
  const fans = fanList.reduce((s, f) => s + f.fans, 0);
  return { fans, fanList, win };
}

function computeFans({ sol, melds, allTiles, winBySelf, context }) {
  const fans = [];
  const add = (name, n) => fans.push({ name, fans: n });

  const openMelds = melds.filter(m => m.open);
  if (openMelds.length === 0) add('门清', 1);
  if (winBySelf) add('自摸', 1);

  if (sol.thirteenOrphans) {
    add('十三幺', 8);
    return fans;
  }

  const fullMelds = [
    ...melds.map(m => ({ type: m.type === 'kong' ? 'pung' : m.type, tile: m.tiles[0] })),
    ...(sol.melds || []),
  ];

  const isAllHonors = allTiles.every(t => t[1] === 'z');
  const suits = new Set(allTiles.filter(t => t[1] !== 'z').map(t => t[1]));
  const hasHonor = allTiles.some(t => t[1] === 'z');

  if (sol.sevenPairs) {
    add(sol.dragonSevenPairs ? '龙七对' : '七对', sol.dragonSevenPairs ? 4 : 2);
    if (isAllHonors) add('字一色', 8);
    else if (suits.size === 1 && !hasHonor) add('清一色', 4);
    else if (suits.size === 1 && hasHonor) add('混一色', 2);
  } else {
    if (fullMelds.length === 4 && fullMelds.every(m => m.type === 'pung')) add('碰碰胡', 2);
    if (fullMelds.length === 4 && fullMelds.every(m => m.type === 'chow')) add('平胡', 1);

    if (isAllHonors) add('字一色', 8);
    else if (suits.size === 1 && !hasHonor) add('清一色', 4);
    else if (suits.size === 1 && hasHonor) add('混一色', 2);

    // 字牌刻子（只看字牌，避免 1m 被误认成东风）
    const honorPungs = fullMelds.filter(m => m.type === 'pung' && m.tile[1] === 'z').map(m => m.tile[0]);
    const dragons = ['5', '6', '7'].filter(d => honorPungs.includes(d));
    const winds = ['1', '2', '3', '4'].filter(w => honorPungs.includes(w));
    if (dragons.length === 3) add('大三元', 8);
    else if (dragons.length === 2) add('小三元', 3);
    else dragons.forEach(() => add('三元刻', 1));
    if (winds.length === 4) add('大四喜', 8);
    else if (winds.length === 3) add('小四喜', 4);

    if (melds.length === 4 && melds.every(m => m.open) && !winBySelf) add('全求人', 1);
  }

  if (context.robKong) add('抢杠胡', 1);
  if (context.afterKang) add('杠上开花', 1);
  if (context.lastTile) add('海底捞月', 1);
  return fans;
}

// 结算：自摸三家各出，点炮一家出。base = 2^番。
export function settle({ winners, loser, selfDraw, fans, seatCount = 4 }) {
  const delta = Array(seatCount).fill(0);
  const base = Math.pow(2, fans);
  if (selfDraw) {
    for (let i = 0; i < seatCount; i++) if (i !== winners[0]) delta[i] -= base;
    delta[winners[0]] += base * (seatCount - 1);
  } else {
    delta[winners[0]] += base * 3;
    delta[loser] -= base * 3;
  }
  return delta;
}

export { ALL_TILES, ORPHANS };
