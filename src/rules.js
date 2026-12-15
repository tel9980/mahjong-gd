// 广东麻将 · 胡牌判定 / 番种 / 计分
//
// 一副和牌 = 4 面子 + 1 将（14 张），或七对 / 龙七对 / 十三幺。
// 已副露的碰/杠/吃各占 1 个面子，因此暗手需要的面子数 = 4 - 副露数。
// 赖子(百搭) = 一张指定牌，可替代任意牌。
//
// 算法：取「最小的那张牌」，它必然属于某个面子或对子；穷举它落在
// 刻子 / 顺子 / 对子里的可能，缺的牌位用赖子补，递归到底。避免了
// 先枚举赖子替身再判胡的组合爆炸（旧实现最坏情况 4 张赖子会卡数秒）。

import { SUITS, HONORS } from './tiles.js';

export const ALL_TILES = [
  ...SUITS.flatMap(s => Array.from({ length: 9 }, (_, i) => `${i + 1}${s}`)),
  ...HONORS,
];

// 十三幺的 13 种幺九字牌
export const ORPHANS = ['1m', '9m', '1s', '9s', '1p', '9p', '1z', '2z', '3z', '4z', '5z', '6z', '7z'];

const N = 34;
const TILE_TO_IDX = new Map(ALL_TILES.map((t, i) => [t, i]));
const ORPHAN_IDX = ORPHANS.map(t => TILE_TO_IDX.get(t));
const ORPHAN_SET = new Set(ORPHAN_IDX);

// 把暗手拆成「非赖子计数数组 + 赖子张数」。
function splitHand(hand, wildTile) {
  const cnt = new Int8Array(N);
  let wilds = 0;
  for (const t of hand) {
    if (wildTile && t === wildTile) { wilds++; continue; }
    const i = TILE_TO_IDX.get(t);
    if (i === undefined) return null;
    cnt[i]++;
  }
  return { cnt, wilds };
}

// 标准型拆解：穷举所有「面子 + 将」拆法，赖子补缺。
function enumerateStandard(cnt, wilds, meldCount) {
  const results = [];
  const melds = [];

  const dfs = (c, w, meldsLeft, pairLeft) => {
    if (meldsLeft === 0 && pairLeft === 0) {
      for (let i = 0; i < N; i++) if (c[i] > 0) return;
      if (w === 0) results.push({ melds: melds.slice() });
      return;
    }
    // 最小的那张非赖子牌
    let k = -1;
    for (let i = 0; i < N; i++) if (c[i] > 0) { k = i; break; }
    if (k === -1) {
      // 只剩赖子：必须正好填满剩余槽位（任意 3 张成刻、2 张成对）
      if (w === meldsLeft * 3 + pairLeft * 2) {
        const mark = melds.length;
        for (let m = 0; m < meldsLeft; m++) melds.push({ type: 'pung', tile: null });
        results.push({ melds: melds.slice() });
        melds.length = mark;
      }
      return;
    }

    // ① 作将
    if (pairLeft) {
      if (c[k] >= 2) {
        c[k] -= 2;
        dfs(c, w, meldsLeft, 0);
        c[k] += 2;
      } else if (c[k] === 1 && w >= 1) {
        c[k] -= 1;
        dfs(c, w - 1, meldsLeft, 0);
        c[k] += 1;
      }
    }

    if (meldsLeft > 0) {
      // ② 作刻子
      const use = Math.min(3, c[k]);
      const needW = 3 - use;
      if (w >= needW) {
        c[k] -= use;
        melds.push({ type: 'pung', tile: ALL_TILES[k] });
        dfs(c, w - needW, meldsLeft - 1, pairLeft);
        melds.pop();
        c[k] += use;
      }
      // ③ 作顺子（仅数牌）
      if (k < 27) {
        const base = Math.floor(k / 9) * 9;
        const pos = k % 9;
        const sMin = Math.max(0, pos - 2);
        const sMax = Math.min(pos, 6);
        for (let s = sMin; s <= sMax; s++) {
          const a = base + s, b = a + 1, d = a + 2;
          let need = 0;
          const touched = [];
          for (const idx of [a, b, d]) {
            if (c[idx] > 0) { c[idx]--; touched.push(idx); } else need++;
          }
          if (need <= w) {
            melds.push({ type: 'chow', tile: ALL_TILES[a] });
            dfs(c, w - need, meldsLeft - 1, pairLeft);
            melds.pop();
          }
          for (const idx of touched) c[idx]++;
        }
      }
    }
  };

  dfs(cnt, wilds, meldCount, 1);
  return results;
}

// 七对 / 龙七对（含赖子）。
function makeSevenPairs(cnt, wilds) {
  let total = 0, odd = 0;
  for (let i = 0; i < N; i++) {
    total += cnt[i];
    if (cnt[i] % 2 === 1) odd++;
  }
  if (total + wilds !== 14) return null;
  if (odd > wilds) return null;
  if ((wilds - odd) % 2 !== 0) return null;

  // 龙七对：能否让某种牌凑成 4 张，且其余仍可成对
  let dragon = false;
  for (let i = 0; i < N && !dragon; i++) {
    const need = 4 - cnt[i];
    if (need < 0 || need > wilds) continue;
    let odd2 = odd;
    if (cnt[i] % 2 === 1) odd2--;
    const rem = wilds - need;
    if (odd2 <= rem && (rem - odd2) % 2 === 0) dragon = true;
  }
  return { melds: [], sevenPairs: true, dragonSevenPairs: dragon };
}

// 十三幺（含赖子）。
function makeThirteenOrphans(cnt, wilds) {
  for (let i = 0; i < N; i++) {
    if (cnt[i] > 0 && !ORPHAN_SET.has(i)) return null;
  }
  let missing = 0;
  for (const i of ORPHAN_IDX) if (cnt[i] === 0) missing++;
  if (missing > wilds) return null;
  if (wilds - missing === 0) {
    let hasDup = false;
    for (const i of ORPHAN_IDX) if (cnt[i] >= 2) { hasDup = true; break; }
    if (!hasDup) return null;
  }
  let pair = null;
  for (const i of ORPHAN_IDX) if (cnt[i] >= 2) { pair = ALL_TILES[i]; break; }
  return { melds: [], thirteenOrphans: true, pair };
}

// 十三不靠：14 张牌 = 13 种互不相靠的牌 + 1 张重复（作将）。
// 「互不相靠」：同花色任意两张数字差 ≥ 3，字牌各不相同。不计赖子替身，按字面牌值判断。
function makeThirteenBuKao(hand) {
  if (hand.length !== 14) return null;
  const cnt = new Int8Array(N);
  for (const t of hand) {
    const i = TILE_TO_IDX.get(t);
    if (i === undefined) return null;
    cnt[i]++;
  }
  let distinct = 0, dup = 0;
  for (let i = 0; i < N; i++) {
    const c = cnt[i];
    if (c === 0) continue;
    distinct++;
    if (c === 2) dup++;
    else if (c !== 1) return null;
  }
  if (distinct !== 13 || dup !== 1) return null;
  // 数牌：同花色相邻两张距离 1 或 2 即「相靠」
  for (let i = 0; i < 27; i++) {
    if (!cnt[i]) continue;
    const pos = i % 9;
    for (let d = 1; d <= 2; d++) {
      if (pos + d < 9 && cnt[i + d]) return null;
    }
  }
  return { melds: [], thirteenBuKao: true };
}

function solutionKey(sol) {
  if (sol.thirteenOrphans) return '13';
  if (sol.thirteenBuKao) return '13bk';
  if (sol.sevenPairs) return '7p' + (sol.dragonSevenPairs ? ':d' : '');
  return sol.melds.map(m => (m.type === 'chow' ? 'c' : 'p') + (m.tile || '*')).sort().join('|');
}

// 胡牌判定入口。
// hand: 暗手牌数组（含刚摸/刚吃进的那张），长度应为 14 - 3*meldCount
// meldCount: 已副露面子数（碰/杠/吃）
// wildTile: 赖子牌字符串或 null
export function canWin(hand, wildTile = null, meldCount = 0) {
  const expected = 14 - 3 * meldCount;
  if (hand.length !== expected) return null;
  const split = splitHand(hand, wildTile);
  if (!split) return null;

  const solutions = [];
  const seen = new Set();
  const push = sol => {
    const key = solutionKey(sol);
    if (seen.has(key)) return;
    seen.add(key);
    solutions.push(sol);
  };

  if (meldCount <= 4) {
    for (const s of enumerateStandard(Int8Array.from(split.cnt), split.wilds, 4 - meldCount)) push(s);
  }
  if (meldCount === 0) {
    const sp = makeSevenPairs(split.cnt, split.wilds);
    if (sp) push(sp);
    const th = makeThirteenOrphans(split.cnt, split.wilds);
    if (th) push(th);
    const bk = makeThirteenBuKao(hand);
    if (bk) push(bk);
  }

  return solutions.length ? { solutions } : null;
}

// 听牌分析：13 - 3*meldCount 张暗手，列出所有能胡的牌。
export function winningTiles(handBeforeDraw, wildTile = null, meldCount = 0) {
  const counts = {};
  for (const t of handBeforeDraw) counts[t] = (counts[t] || 0) + 1;
  const outs = new Set();
  for (const t of ALL_TILES) {
    if ((counts[t] || 0) >= 4) continue;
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
  if (context.flowers) add('花牌', context.flowers);

  if (sol.thirteenOrphans) {
    add('十三幺', 8);
    return fans;
  }
  if (sol.thirteenBuKao) {
    add('十三不靠', 6);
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

    // 字牌刻子（只看字牌，避免 1m 被误认成东风）；赖子拼出的刻子不算具体字牌
    const honorPungs = fullMelds
      .filter(m => m.type === 'pung' && m.tile && m.tile[1] === 'z')
      .map(m => m.tile[0]);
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
