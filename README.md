# 广东麻将 · 可人机 / 联网对战的手机网页版

零依赖、原生 ES Modules。支持三种玩法：

- **本机同屏**：四人全真人轮流交接，或任意座位搭配电脑 AI。
- **联网对战**：局域网内多手机各看各的手牌，房间码加入，空位由 AI 托管。
- **纯人机**：一键开一局，三个电脑陪你打。

## 运行

需要 Node.js（仅用内置模块，无 npm 依赖）：

```bash
cd /workspace/mahjong-gd
node server.mjs
```

浏览器打开终端显示的地址（默认 `http://localhost:8080`）。手机与电脑连同一 Wi-Fi 时，用终端显示的局域网 IP（如 `http://192.168.x.x:8080`）访问。

> 直接双击 `index.html` 不行：ES Modules 与联网 API 需要 http 协议。

## 玩法

### 本机对战
设置页把每个座位切成「真人 / 电脑」，可填随机种子复现同一局。轮到真人前会先出现遮牌交接页，确认后才显示该座位手牌。

### 联网对战
1. 切到「🌐 联网对战」，填昵称，点「创建房间」——你是庄家（座位 0）。
2. 点右上角房间码把链接复制给朋友；朋友打开链接会自动填好房间码，点加入即可接管一个 AI 座位。
3. 4 个座位满了以后再加入的人以旁观者身份观看（看不到任何人的手牌）。
4. 牌局状态由服务器持有并推送（SSE），每人只收到自己座位的手牌；未加入的真人座位由服务端 AI 代打，随时有人加入随时接管。
5. 手机误刷新也没关系：座位凭证存在本机会话里，刷新后自动找回原座位继续打，不会变成旁观者。服务进程重启则房间失效，需重新开局。

## 规则（广东推倒胡简化版 v2）

- 136 张牌（万/条/筒/字各 4 张），开局翻一张作为「赖子」（百搭），可替代任意牌。
- 胡牌 = 4 面子 + 1 将，或七对、十三幺；已副露的吃/碰/杠各占一个面子。
- 支持：吃（仅下家）、碰、明杠、暗杠、补杠、**抢杠胡**、自摸、点炮胡。
- 番种：门清、自摸、平胡、碰碰胡、七对、龙七对、十三幺、混一色、清一色、三元刻、大小三元、大小四喜、字一色、全求人、抢杠胡、杠上开花、海底捞月。
- 计分：底分 = 2^番；自摸三家各付，点炮点炮者独付 3 倍；抢杠由补杠者独付。

### 已知限制
- 本机同屏靠交接页防偷看；联网模式每人只看自己的手牌，但服务端持有全局状态，需信任服务器运营者。
- 对局不持久化，服务进程退出即丢失；刷新页面通过会话内凭证自动恢复原座位（无需重新加入），服务重启后需重新开局。
- 胡牌判定用「最小牌深入」算法（不需要穷举赖子替身）：2 张赖子的听牌分析约 5ms，4 张赖子的极端牌型也在 10ms 级；整局全 AI 对局 30ms 左右一步。
- 吃碰胡优先级由服务端/UI 逐个询问，没有严格的「胡优先于碰」抢牌裁决。

## 同类开源项目对比

检索自 GitHub（2026-12，按 star/相关度）：

- **规则最接近**：[masterai-top/Online-Mahjong-Game-Server-Sichuan-Guangdong](https://github.com/masterai-top/Online-Mahjong-Game-Server-Sichuan-Guangdong)（Erlang 服务端，含广东麻将规则，仅后端）
- **联网架构最接近**：[quiet98k/Blood-On-Mahjong](https://github.com/quiet98k/Blood-On-Mahjong)（TypeScript，WebSocket + OAuth + K8s，四川血战到底）
- 经典多人网页版：[masylum/whatajong_legacy](https://github.com/masylum/whatajong_legacy)（HTML5 + Node.js + socket.io，已停更）
- 算法/AI 可参考：[esrrhs/mahjong_ai](https://github.com/esrrhs/mahjong_ai)（Go，查表法胡牌/听牌/AI）、[yuanfengyun/q_algorithm](https://github.com/yuanfengyun/q_algorithm)（多语言胡牌算法）、[Equim-chan/Mortal](https://github.com/Equim-chan/Mortal)（日麻 RL AI）

本项目的差异点：广东推倒胡 + 赖子百搭 + 抢杠胡；零依赖（原生 ESM，手写 WebSocket/SSE）；服务端权威状态 + 座位过滤防偷看；人机混合 + 空位 AI 托管；刷新自动恢复座位。

## 测试与安全审计

```bash
npm test
```

26 项自动化测试覆盖：牌墙、胡牌/赖子/番种（十三幺、龙七对、大三元、字一色）、抢杠胡、状态机与隐私快照、AI 决策、房间创建/加入、SSE 座位过滤、动作越权防护、刷新恢复、赖子算法（4 赖子/七对/十三幺）。

安全审计结论见 [SECURITY.md](SECURITY.md)。
