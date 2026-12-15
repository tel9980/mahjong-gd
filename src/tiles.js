// 广东麻将 · 牌与牌墙
// 牌用字符串表示：万 1m-9m，条 1s-9s，筒 1p-9p，字 1z-7z
// 1z-4z = 东南西北，5z-7z = 中发白
// 赖子(百搭)由对局开始时指定一张具体牌，可在 rules.js 中当万能牌使用。

export const SUITS = ['m', 's', 'p'];
export const HONORS = ['1z', '2z', '3z', '4z', '5z', '6z', '7z'];

export const HONOR_NAMES = {
  '1z': '东', '2z': '南', '3z': '西', '4z': '北',
  '5z': '中', '6z': '发', '7z': '白',
};

export function tileName(t) {
  if (!t) return '';
  const suit = t[1];
  const n = t[0];
  if (suit === 'z') return HONOR_NAMES[t] || t;
  return `${n}${({ m: '万', s: '条', p: '筒' })[suit] || ''}`;
}

// 摸到的牌会被整手排序打乱位置；同牌值可能有 1-4 张，最后一张即刚摸的那张。
// 返回新牌在手牌中的下标，找不到返回 -1。
export function drawnTileIndex(hand, tile) {
  if (!tile) return -1;
  return hand.lastIndexOf(tile);
}

export function tileSortKey(t) {
  const order = { m: 0, s: 1, p: 2, z: 3 };
  return order[t[1]] * 10 + Number(t[0]);
}

export function sortTiles(tiles) {
  return [...tiles].sort((a, b) => tileSortKey(a) - tileSortKey(b));
}

export function buildWall() {
  const wall = [];
  for (const s of SUITS) {
    for (let n = 1; n <= 9; n++) {
      for (let i = 0; i < 4; i++) wall.push(`${n}${s}`);
    }
  }
  for (const h of HONORS) {
    for (let i = 0; i < 4; i++) wall.push(h);
  }
  return wall; // 136 张
}

// mulberry32：小巧的确定性伪随机数发生器，便于测试复现。
export function makeRng(seed = Date.now()) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 从手牌计数里移除一组牌，返回新计数；不足则返回 null。
export function removeTiles(count, list) {
  const c = { ...count };
  for (const t of list) {
    if (!c[t]) return null;
    c[t] -= 1;
  }
  return c;
}

export function countTiles(tiles) {
  const c = {};
  for (const t of tiles) c[t] = (c[t] || 0) + 1;
  return c;
}

export function totalCount(count) {
  return Object.values(count).reduce((s, n) => s + n, 0);
}
