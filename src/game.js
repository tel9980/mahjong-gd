// 广东麻将 · 游戏状态机
// 座位 0-3，0 为庄家起始。流程：发牌 → 摸牌 → 出牌 → ( others 吃碰杠胡 ) → 下家摸牌 …
// 所有规则判断委托 rules.js；本文件只管状态流转，不依赖任何 UI/网络。

import { buildWall, shuffle, makeRng, sortTiles, isFlower } from './tiles.js';
import { canWin, scoreHand, settle } from './rules.js';

export const PHASE = {
  IDLE: 'idle',
  DISCARD: 'discard',   // 当前玩家手里 14 张，需要打出一张
  CLAIM: 'claim',       // 有人刚打出牌，等待其他人吃碰杠胡
  ENDED: 'ended',
};

export class MahjongGame {
  constructor({ seed = Date.now(), aiSeats = [1, 2, 3], scores = [1000, 1000, 1000, 1000], wildRule = 'flip', useFlowers = false } = {}) {
    this.rng = makeRng(seed);
    this.seed = seed;
    this.aiSeats = new Set(aiSeats);
    this.wildRule = wildRule;
    this.useFlowers = !!useFlowers;
    this.reset(scores);
  }

  reset(scores) {
    const wall = shuffle(buildWall(this.useFlowers), this.rng);
    // 赖子玩法：flip = 翻牌（牌尾翻一张作百搭）；zhong = 红中王（红中恒为赖子，不翻牌）
    if (this.wildRule === 'zhong') {
      this.wildTile = '5z';
    } else {
      this.wildTile = wall.pop();
    }
    this.wall = wall;               // flip 余 135 张；zhong 余 136 张；含花牌时再加 8 张
    this.players = Array.from({ length: 4 }, (_, i) => ({
      seat: i,
      hand: [],
      melds: [],                    // {type:'chow'|'pung'|'kong', tiles:[...], from, open, concealed}
      flowers: [],                  // 花牌（亮出，不进手牌，每张 +1 番）
      score: scores ? scores[i] : 1000,
      isAI: this.aiSeats.has(i),
    }));
    this.dealer = 0;
    this.turn = 0;
    this.phase = PHASE.IDLE;
    this.lastDiscard = null;        // {tile, from}
    this.pendingClaims = {};        // seat -> { win, pung, kong, chow:[...] }
    this.drawnTile = null;
    this.result = null;
    this.discards = [];             // 牌河记录 {seat, tile}
    this.log = [];
    this.turnCount = 0;
    // 抢杠：补杠者记在 this.kangFrom，等待其他人抢
    this.kangFrom = null;
    this.kangTile = null;
    this.kangPending = {};          // seat -> { win }
    // 每人发 13 张（摸到花牌即补花，另存 flowers）
    for (let r = 0; r < 13; r++) {
      for (let s = 0; s < 4; s++) {
        const t = this._drawTile(s);
        if (t === null) break;
        this.players[s].hand.push(t);
      }
    }
    for (const p of this.players) p.hand = sortTiles(p.hand);
    // 庄家先摸
    this._beginTurn(0, true);
  }

  // 从牌墙摸一张有效牌；摸到花牌则自动补花并继续摸，墙空返回 null
  _drawTile(seat) {
    while (this.wall.length > 0) {
      const t = this.wall.pop();
      if (isFlower(t)) {
        this.players[seat].flowers.push(t);
        this._log(`座位${seat} 补花 ${t}`);
        continue;
      }
      return t;
    }
    return null;
  }

  _beginTurn(seat, isFirst = false) {
    this.turn = seat;
    const t = this._drawTile(seat);
    if (t === null) {
      this.phase = PHASE.ENDED;
      this.result = { type: 'draw', reason: '牌墙摸完，流局' };
      this._log(this.result.reason);
      return;
    }
    this.players[seat].hand.push(t);
    this.players[seat].hand = sortTiles(this.players[seat].hand);
    this.drawnTile = t;
    this.phase = PHASE.DISCARD;
    this.lastDiscard = null;
    this.pendingClaims = {};
    this._log(`座位${seat} 摸牌（${isFirst ? '起手' : ''}）`);
  }

  _log(msg) { this.log.push(msg); if (this.log.length > 200) this.log.shift(); }

  // 当前玩家自摸胡
  selfDrawWin() {
    if (this.phase !== PHASE.DISCARD) return { ok: false, error: '当前不是出牌阶段' };
    const p = this.players[this.turn];
    const s = scoreHand({
      hand: p.hand,
      melds: p.melds,
      winBySelf: true,
      wildTile: this.wildTile,
      context: { afterKang: !!this._afterKang, lastTile: this.wall.length === 0, flowers: p.flowers.length },
    });
    if (!s) return { ok: false, error: '当前手牌不能胡' };
    this._finishWin(this.turn, null, s, true);
    return { ok: true };
  }

  // 打出一张牌
  discard(tile) {
    if (this.phase !== PHASE.DISCARD) return { ok: false, error: '当前不是出牌阶段' };
    const p = this.players[this.turn];
    const idx = p.hand.indexOf(tile);
    if (idx < 0) return { ok: false, error: '手里没有这张牌' };
    p.hand.splice(idx, 1);
    p.hand = sortTiles(p.hand);
    this.phase = PHASE.CLAIM;
    this.lastDiscard = { tile, from: this.turn };
    this.discards.push({ seat: this.turn, tile });
    this._afterKang = false;
    this._log(`座位${this.turn} 打出 ${tile}`);

    // 计算其他人的可操作项
    this.pendingClaims = this._computeClaims(this.turn, tile);
    const hasClaim = Object.keys(this.pendingClaims).length > 0;
    if (!hasClaim) {
      this._advance();
    }
    return { ok: true, claims: this.pendingClaims };
  }

  // 标记某张已打出的牌被吃/碰/杠/胡取走（牌河里要淡掉）
  _markDiscardClaimed(type) {
    if (!this.lastDiscard) return;
    const d = this.discards[this.discards.length - 1];
    if (d && !d.claimed && d.tile === this.lastDiscard.tile && d.seat === this.lastDiscard.from) d.claimed = type;
  }

  _computeClaims(from, tile) {
    const result = {};
    for (let s = 0; s < 4; s++) {
      if (s === from) continue;
      const p = this.players[s];
      const testHand = [...p.hand, tile];
      const opts = {};
      if (canWin(testHand, this.wildTile, p.melds.length)) opts.win = true;

      const cnt = p.hand.filter(t => t === tile).length;
      const noClaimWild = this.wildRule === 'zhong' && tile === '5z';
      if (!noClaimWild) {
        if (cnt >= 3) opts.kong = true;
        else if (cnt >= 2) opts.pung = true;
      }

      // 吃：仅下家，且用数牌组成顺子
      const isNext = (from + 1) % 4 === s;
      if (!noClaimWild && isNext && tile[1] !== 'z') {
        const n = Number(tile[0]);
        const suit = tile[1];
        const chows = [];
        for (let start = Math.max(1, n - 2); start <= n && start <= 7; start++) {
          const need = [ `${start}${suit}`, `${start + 1}${suit}`, `${start + 2}${suit}` ].filter(t => t !== tile);
          if (need.every(t => p.hand.includes(t))) chows.push(need);
        }
        if (chows.length) opts.chow = chows;
      }
      if (Object.keys(opts).length) result[s] = opts;
    }
    return result;
  }

  // 碰 / 杠 / 吃
  claimMelds(seat, type, chowTiles) {
    if (this.phase !== PHASE.CLAIM) return { ok: false, error: '当前不是吃碰阶段' };
    const opts = this.pendingClaims[seat];
    if (!opts) return { ok: false, error: '你没有可操作项' };
    const tile = this.lastDiscard.tile;
    const p = this.players[seat];

    if (type === 'pung' && opts.pung) {
      p.hand = removeN(p.hand, tile, 2);
      p.melds.push({ type: 'pung', tiles: [tile, tile, tile], from: this.lastDiscard.from, open: true });
    } else if (type === 'kong' && opts.kong) {
      p.hand = removeN(p.hand, tile, 3);
      p.melds.push({ type: 'kong', tiles: [tile, tile, tile, tile], from: this.lastDiscard.from, open: true });
    } else if (type === 'chow' && opts.chow) {
      const chosen = chowTiles || opts.chow[0];
      p.hand = removeN(p.hand, chosen[0], 1);
      p.hand = removeN(p.hand, chosen[1], 1);
      p.melds.push({ type: 'chow', tiles: [...chosen, tile].sort(), from: this.lastDiscard.from, open: true });
    } else {
      return { ok: false, error: '无效的操作' };
    }

    // 从牌河标记这张牌已被取走，并从打出去的状态里清掉
    this._markDiscardClaimed(type);
    this.lastDiscard = null;
    this.pendingClaims = {};
    this._log(`座位${seat} ${type} 了 ${tile}`);
    this.turn = seat;

    // 杠后补一张牌（从牌尾）；碰/吃不摸牌，直接出
    if (type === 'kong') {
      const t = this._drawTile(seat);
      if (t === null) {
        this.phase = PHASE.ENDED;
        this.result = { type: 'draw', reason: '杠时牌墙已空，流局' };
        return { ok: true };
      }
      p.hand.push(t);
      p.hand = sortTiles(p.hand);
      this.drawnTile = t;
      this._afterKang = true;
    } else {
      this.drawnTile = null;
    }
    this.phase = PHASE.DISCARD;
    return { ok: true };
  }

  // 点炮胡
  ronWin(seat) {
    if (this.phase !== PHASE.CLAIM) return { ok: false, error: '当前不是吃碰阶段' };
    const opts = this.pendingClaims[seat];
    if (!opts || !opts.win) return { ok: false, error: '你不能胡这张牌' };
    const p = this.players[seat];
    const robKong = this.kangFrom !== null;
    const robFrom = robKong ? this.kangFrom : this.lastDiscard.from;
    const tile = robKong ? this.kangTile : this.lastDiscard.tile;
    const s = scoreHand({
      hand: [...p.hand, tile],
      melds: p.melds,
      winBySelf: false,
      wildTile: this.wildTile,
      context: { lastTile: this.wall.length === 0, robKong, flowers: p.flowers.length },
    });
    if (!s) return { ok: false, error: '算番失败' };
    if (robKong) {
      this.kangFrom = null; // 抢杠成功，取消补杠
      this.kangTile = null;
      this.lastDiscard = null;
    } else {
      this._markDiscardClaimed('win');
    }
    this._finishWin(seat, robFrom, s, false);
    return { ok: true };
  }

  // 暗杠 / 补杠（自己回合）
  kang(tile, { added = false } = {}) {
    if (this.phase !== PHASE.DISCARD) return { ok: false, error: '不是你的回合' };
    const p = this.players[this.turn];
    if (added) {
      const m = p.melds.find(m => m.type === 'pung' && m.tiles[0] === tile);
      if (!m || !p.hand.includes(tile)) return { ok: false, error: '不能补杠' };
      m.type = 'kong'; m.tiles.push(tile);
      p.hand = removeN(p.hand, tile, 1);
      // 补杠打出一张可被抢杠，先进入 CLAIM 阶段等待其他人
      this.pendingClaims = this._computeKangClaims(this.turn, tile);
      this.kangFrom = this.turn;
      this.kangTile = tile;
      this.lastDiscard = null;
      this.phase = PHASE.CLAIM;
      this._log(`座位${this.turn} 补杠 ${tile}（等待抢杠）`);
      return { ok: true, kangPending: this.pendingClaims };
    } else {
      if (p.hand.filter(t => t === tile).length < 4) return { ok: false, error: '不能暗杠，没有四张' };
      p.hand = removeN(p.hand, tile, 4);
      p.melds.push({ type: 'kong', tiles: [tile, tile, tile, tile], from: this.turn, open: false, concealed: true });
    }
    const t = this._drawTile(this.turn);
    if (t === null) {
      this.phase = PHASE.ENDED;
      this.result = { type: 'draw', reason: '杠时牌墙已空，流局' };
      return { ok: true };
    }
    p.hand.push(t);
    p.hand = sortTiles(p.hand);
    this.drawnTile = t;
    this._afterKang = true;
    this.phase = PHASE.DISCARD;
    this._log(`座位${this.turn} ${added ? '补杠' : '暗杠'} ${tile}`);
    return { ok: true };
  }

  // 补杠可被抢杠：只计算 win 选项，不提供吃碰杠
  _computeKangClaims(from, tile) {
    const result = {};
    for (let s = 0; s < 4; s++) {
      if (s === from) continue;
      const p = this.players[s];
      if (canWin([...p.hand, tile], this.wildTile, p.melds.length)) result[s] = { win: true };
    }
    return result;
  }

  // 确认补杠无人抢杠，补牌后回到出牌阶段
  _completeKang() {
    const seat = this.kangFrom;
    const p = this.players[seat];
    this.kangFrom = null;
    this.kangTile = null;
    const t = this._drawTile(seat);
    if (t === null) {
      this.phase = PHASE.ENDED;
      this.result = { type: 'draw', reason: '杠时牌墙已空，流局' };
      return;
    }
    p.hand.push(t);
    p.hand = sortTiles(p.hand);
    this.drawnTile = t;
    this._afterKang = true;
    this.phase = PHASE.DISCARD;
  }

  // 单人过牌（混合人机时，一个 AI 过牌不应替真人做过牌决定）
  passClaim(seat) {
    if (this.phase !== PHASE.CLAIM) return { ok: false, error: '当前不是吃碰阶段' };
    if (!this.pendingClaims[seat]) return { ok: false, error: '你没有可过牌的操作' };
    delete this.pendingClaims[seat];
    this._log(`座位${seat} 过牌`);
    if (Object.keys(this.pendingClaims).length === 0) {
      if (this.kangFrom !== null) {
        this._completeKang();
      } else {
        this.lastDiscard = null;
        this._advance();
      }
    }
    return { ok: true };
  }

  // 所有人过牌（无人吃碰胡 / 内部使用）
  passClaims() {
    if (this.phase !== PHASE.CLAIM) return { ok: false, error: '当前不是吃碰阶段' };
    this.pendingClaims = {};
    if (this.kangFrom !== null) {
      this._completeKang();
    } else {
      this.lastDiscard = null;
      this._advance();
    }
    return { ok: true };
  }

  _advance() {
    this.turnCount++;
    this._beginTurn((this.turn + 1) % 4);
  }

  _finishWin(winner, loser, score, selfDraw) {
    const delta = settle({ winners: [winner], loser, selfDraw, fans: score.fans });
    for (let i = 0; i < 4; i++) this.players[i].score += delta[i];
    this.phase = PHASE.ENDED;
    this.result = {
      type: 'win',
      winner,
      loser,
      selfDraw,
      fans: score.fans,
      fanList: score.fanList,
      delta,
    };
    this._log(`座位${winner} ${selfDraw ? '自摸' : '胡牌'}，${score.fans} 番`);
  }

  // 供 AI/UI 使用的只读快照
  snapshot(forSeat) {
    return {
      phase: this.phase,
      turn: this.turn,
      dealer: this.dealer,
      wildTile: this.wildTile,
      wildRule: this.wildRule,
      useFlowers: this.useFlowers,
      wallLeft: this.wall.length,
      drawnTile: this.drawnTile,
      lastDiscard: this.lastDiscard,
      discards: this.discards.map(d => ({ ...d })),
      pendingClaims: this.pendingClaims,
      result: this.result,
      kangFrom: this.kangFrom,
      kangTile: this.kangTile,
      players: this.players.map(p => ({
        seat: p.seat,
        isAI: p.isAI,
        score: p.score,
        handCount: p.hand.length,
        melds: p.melds,
        flowers: [...p.flowers],
        hand: forSeat === p.seat ? [...p.hand] : null,
      })),
      log: [...this.log],
    };
  }
}

function removeN(hand, tile, n) {
  const a = [...hand];
  for (let i = 0; i < n; i++) {
    const idx = a.indexOf(tile);
    if (idx < 0) throw new Error(`removeN: 找不到 ${tile}`);
    a.splice(idx, 1);
  }
  return a;
}
