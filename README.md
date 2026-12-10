<div align="center">

# 🐱 MC GeminiCat Companion

**常驻 Minecraft 1.21.11 的紫发猫娘 AI 生存伙伴 —— 零 API 成本本地跑通、多步自主规划、共享箱子、1.21 新版本向导与 3D 互动控制面板**

[![Minecraft](https://img.shields.io/badge/Minecraft-1.21.11-52a535?logo=minecraft&logoColor=white)](https://www.minecraft.net/)
[![Mineflayer](https://img.shields.io/badge/Mineflayer-4.39.0-blueviolet)](https://github.com/PrismarineJS/mineflayer)
[![MediaPipe](https://img.shields.io/badge/MediaPipe-1.3.0%20CPU-4285F4)](https://ai.google.dev/edge/mediapipe/solutions/guide)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<p>
  <img src="assets/cpm/gemini_cat_starry_dress_preview.png" width="760" alt="GeminiCat 3D 设定星空裙猫娘四视角预览" />
</p>
<p>
  <img src="assets/cpm/gemini_cat_cpm_preview.png" width="760" alt="GeminiCat 3D 星空和服猫娘四视角预览" />
</p>
<p>
  <img src="assets/skins/gemini_mc_skin_preview.png" width="760" alt="GeminiCat 原版 2D Slim 紫发猫娘皮肤预览" />
</p>
<p>
  <sub>✨ 控制面板支持 <b>3D 设定星空裙</b> / <b>3D 星空和服</b> / <b>原版 2D Slim 皮肤</b> 一键三态切换 · 3D 骨骼拓扑与手绘质感参考自开源资源包 <a href="https://www.bilibili.com/video/BV1ax1XzNEHV">车万女仆·狐梦伴岁 (BV1ax1XzNEHV)</a></sub>
</p>

</div>

---

## ✨ 这是什么？

**MC GeminiCat Companion** 是一个专为 **Minecraft 1.21.11** 打造的常驻 AI 伴玩 Bot（紫发猫娘 `GeminiCat`）。它不是一个只会机械回话的聊天机器人，而是一个真正和你住在同一座基地、共用箱子、会自己砍树搓工具、烧矿钓鱼、保护你打怪、并带着回归老玩家一路探索 1.21 新玩法的生存伙伴。

### 核心亮点

- **⚡ 三层延迟架构，零 API 成本起步**：
  - **0ms 快捷指令直通**：`来`、`tpwo`、`stop`、`背包`、`护卫`、`钓鱼`、`存箱子`、`插火把`、`设家`、`回家` 等高频操作本地瞬发，完全不消耗模型额度。
  - **~46ms 本地 CPU 门控（MediaPipe 1.3.0 + EmbeddingGemma 2 270M）**：纯 CPU 过滤纯闲聊、路由直通意图、每 2 秒做毫秒级怪物威胁评分，**0% 抢占显卡显存**。
  - **多步慢规划层 + 5 小时额度备用回退链**：默认直连官方未修改的 `agy` CLI（`gemini-4-hydrogen-low`）或 `pi + antigravity-acp`；同时内置 **DeepSeek / 智谱 GLM / Google Gemini 官方 API / 自定义 OpenAI 兼容端点** 四路备用回退，主引擎额度耗尽或报错时自动无缝切换。
- **🧠 像真伙伴一样的生活逻辑**：
  - **智能在/离线生命周期**：开服未进过游戏时静默休眠；你一上线 2.5 秒后自动 `/tpa` 传到你身边并汇报家务；你进过服后暂离下线，她会自动 `/home` 回基地继续囤木头、种田、钓鱼、烧矿（带防忘关服时长上限）；你独自下矿没带她时，她也会安心在家打理基地。
  - **多步连贯计划队列 & 进行中不打断**：一次自主规划 1~4 步连贯任务（如 `砍树 → 搓木镐 → 挖圆石 → 升级石镐`），执行期间不重复打断，同时记忆近期计划结果彻底杜绝原地复读。
  - **全自动生存合成 & 双向共享箱子**：自动识别任意木种搓木板/木棍，缺工作台自动手搓并安全放置；你放下箱子/木桶后自动共享——采满往里存，合成缺料时也会自己去箱子里借！
  - **1.21.11 回归老玩家贴心向导 + 现场合成送礼**：按发育阶段科普收纳袋（Bundle）、盾牌、营火、烟熏炉/高炉、避雷针、考古刷 & 狼铠、望远镜、自动合成器（Crafter）、试炼密室、苍白花园、快乐恶魂等，材料够时直接帮你合好递到你手里！
  - **自卫护卫与钓鱼出货报喜**：接入 `mineflayer-pvp` 自动穿戴防具举盾、血量健康反击近战怪、遇苦力怕立刻撤退；钓鱼兼容 1.21.11 Data Components，钓到附魔书或附魔工具立刻公屏报喜并写入长期记忆。
- **🖥️ 独立桌面版「GeminiCat 控制面板」**：
  - 零外部前端依赖，内置 **双 3D 立体猫娘皮肤（星空和服 / 设定星空裙）+ 原版 2D 互动 Slim 皮肤** 一键三态切换与 `.cpmproject` 独立下载（支持 360° 拖动查看、呼吸与干活摆臂动画）；
  - 实时查看血量/饱食度、36 格背包与装备栏、共享箱库存、正在执行的计划时间轴；
  - 新增 **「🏰 村庄·语音·记忆」** 专页：一键发放营造权杖与选定建筑/升级施工、实时查看 3D 语音连接与 ASR 转写并试听 Mia 语音、追踪 64 铁装备晋级进度、浏览永久地标与拍摄第一人称体素视角；
  - 可视化配置主引擎与备用 API（含 DeepSeek / 智谱 GLM / Gemini / 小米 MiMo / 自定义端点，带一键测速连通）、开关陪伴功能、热调整巡检间隔、听觉距离与施工延迟；
  - 内置 **「暂时停止（回基地挂机）」** 大按钮——每次启动默认开启主动陪伴，只有手动暂停才中断任务并 `/home` 挂机。

---

## 🆕 核心进阶玩法系统

### 1. 🏰 千年村庄营造权杖（`/wand`）
- 结合服务端插件 `GeminiVillageWand.jar` 与 Bot 端 `millenaireBuilder.js`，内置 **41 套多文化多级蓝图**（覆盖诺曼 / 和风 / 拜占庭 / 玛雅 / 因纽特 / 印度 / 塞尔柱 / 猫猫共享仓库等文化，包含诺曼大房子、庄园与全文化住宅），配备 **54 格分页选择菜单**，并支持读取 `data/blueprints/*.{nbt,schem,json}` 自定义蓝图。
- 在游戏内输入 `/wand` 领取「营造权杖」（进服未携带时自动补发），右键空地可自动让**大门朝向玩家**并展示 **3D 全息幽灵建筑预览**（12 秒内再右键确认开工），支持**地下室**向下清场与施工；右键已建成建筑可直接进入该建筑的**升级预览**（Lv.0 → Lv.3），菜单右下角还内置**「💣 拆除已建建筑模式」**（右键二次确认清空并还原为草地）。
- 施工分清场修基、主体蛇形逐格放置、门/床/火把/容器收尾三阶段，自动把新增箱子注册进共享仓库；**诺曼商铺/工坊屋内箱子每小时自动补货**（`/millshop`），支持断点续建、暂停与取消清理临时建材。
- **🏆 屠龙里程碑唯一单次「巴黎圣母院」奇观权杖（48×53×112）**：全服首次击杀末影龙后自动发放唯一单次「巴黎圣母院」奇观权杖（48×53×112），施工一次后消耗归档（`/millmarvel` 查看状态）。
- **🛡️ 出生点/建筑防爆、驱离苦力怕与贴心体验**：`/millprotect` 自动保护出生点与已建建筑免受爆炸破坏，并在 `GeminiCat` 周围自动消除苦力怕引信并驱离；猫猫赠送美食（`/millfood`）或原生建筑方块（`/millblock`）时自动 `/tpa` 传到你身边、5 秒后自动 `/back` 返回原位；有人类玩家在线且未睡觉时严防 Bot 误跳夜；**本机私服进服自动授予 OP 与 `/tpauto on`** 并自动初始化 `players_sleeping_percentage 1`（可用 `/millprotect autoop <on|off>` 开关）。

### 2. ⚔️ OP 随身装备库与 64 铁自动铁套
- 开启 `OP_SELF_KIT=true` 后，猫猫自带基础石质三件套（剑/斧/镐）+ 弓箭 + 钓竿；所有个人随身装备均附带 `vanishing_curse`（消失诅咒）与 `geminicat_personal` 标记，死亡不爆给玩家、不存入共享箱、不误转交玩家。
- 一旦检测到共享箱子与随身背包汇总铁储量达到 `IRON_UPGRADE_THRESHOLD=64`（铁锭/粗铁按 1，铁块/粗铁块按 9），永久解锁并自动换装全套铁装备（铁剑/铁斧/铁镐/铁铲 + 铁头胸腿靴 + 盾牌）。

### 3. 🎙️ Simple Voice Chat + 可替换 TTS 语音接口（默认关闭小米 TTS）与近距离 3D 语音
- 配合服务端 `voicechat-bukkit-2.6.27.jar` 与客户端 `voicechat-fabric-1.21.11-2.6.27.jar`，Bot 原生接入 Simple Voice Chat UDP 加密音声流与 48kHz Opus 编解码。
- **可替换 TTS 语音接口（默认关闭）**：通过 `bot/src/ttsProvider.js` 抽象层提供热切换能力，默认 `TTS_ENABLED=false`、`TTS_PROVIDER=disabled`（不触发小米 TTS 或任何外部语音合成请求，保留 ASR 语音识别）；按需可在 `.env` 或控制面板切换为 `openai_compatible`（兼容 FishSpeech / CosyVoice / GPT-SoVITS / OpenAI `/v1/audio/speech`）、`http_custom`（自定义 HTTP JSON/音频流接口）或 `mimo`（小米 `Mia` 音色）。
- **3D 空间听觉门限 & 回声防护**：只有主人靠近 `VOICE_HEAR_MAX_DISTANCE=20` 格内说话才会被识别（低语模式 8 格），走远自动忽略；内置扬声器外放回声防护与可选 Barge-in 打断播报。

### 4. 🛠️ 通用递归合成（`recursiveCraft.js`）
- 不再硬编码单一配方：支持查询 Minecraft 1.21.11 全配方树并自动递归补齐中间产物（如原木 → 木板 → 木棍 → 工作台/工具/火把/桶/箱子），缺工作台时自动寻找附近或临时放置，并协同共享箱子借料。

### 5. ⛏️ 下矿搭档（`miningPartner.js`）
- 开启 `MINING_PARTNER=true` 后，跟随主人下矿期间若脚下光照 `<7` 会自动补插火把；提前扫描前方岩浆与深坑发出预警提醒；遇到驯养/农场动物还支持自动识别食物喂食繁殖。

### 6. 🧠 三分记忆 & 👁️ 按需第一人称视觉（`structuredMemory.js` + `visionVlm.js`）
- **三分仓结构化记忆（`data/structured_memory.json`）**：
  - **永久地标册（Landmarks）**：记录如「记住这里叫樱花温泉」，永不淘汰；
  - **共同经历（Episodes）**：保留最近 40 条高价值冒险事件；
  - **当前情绪（Emotion）**：实时联动 `Mia` TTS 语气，并在 15 分钟后温柔自然回落。
- **按需第一人称体素视觉**：平时零待机开销；当你在游戏里说「看看这个」或在控制面板点击拍照时，纯 JS 3D DDA 光线投射实时渲染 640×360 PNG 到 `data/last_vision.png`，并由 `mimo-v2.6-flash` 生成自然猫娘场景点评。

### 7. 🎀 双 3D 立体猫娘皮肤（CPM）+ 12 套互动表情与动作
- **双 3D 立体模型 + 原版 2D 一键三态切换**：基于开源资源包 [车万女仆 · 狐梦伴岁（BV1ax1XzNEHV）](https://www.bilibili.com/video/BV1ax1XzNEHV) 的专业 Blockbench 拓扑与手绘像素质感深度定制，完整保留蓝紫→粉紫渐变长发、右玫红/左琥珀金真异色瞳、4 套立体 3D 嘴型、发光四芒星发饰与纤细 5 节渐变猫尾：
  - **方案 A · 3D 星空和服**（`assets/cpm/gemini_cat_model.cpmproject`，604 节点 + 13 组动画）：深靛蓝星空和服、纯白百褶围裙与紫色束腰蝴蝶结；
  - **方案 B · 3D 设定星空裙**（`assets/cpm/gemini_cat_starry_dress.cpmproject`，415 节点 + 13 组动画）：严格还原角色原案——双侧小团子发髻、露脐星空短上衣、紫色交叉腰带、露肩分体宽袖、纯白百褶短裙 + 不对称金边罩裙、后侧双星空燕尾飘带（末端挂发光四芒星坠）、右腿星扣腿环、白色堆堆袜与幻彩厚底玛丽珍鞋；
  - **原版 2D 皮肤回退**：在控制面板可随时一键切回原先的 2D Slim 猫娘皮肤（Bot 在线时自动发送 `/cpm setskin -r` 立即还原）。
- **12 套服务端表情/动作联动**：Paper 端 `/geminicat_emote` 与 CPM 动画 1-to-1 对齐（`happy`、`starry`、`shy`、`sing`、`question`、`beg`、`offer`、`clean_ears`、`cry`、`angry`、`illness`、`sleepy`），随情绪和互动自动触发粒子、头顶气泡与 3D 表情动作。

### 8. 🔥 下界安全探索 & 🪽 鞘翅飞行控制器（`netherSurvival.js` + `elytraFlight.js`）
- **下界生存守护**：进入下界自动检测并穿戴黄金装备防止猪灵仇恨；一旦落入岩浆或着火，私服 OP 自动发放抗火药水并立刻饮用保命；内置下界传送门坐标记忆与安全避险。
- **鞘翅飞行与零摔落保护**：支持鞘翅自动穿戴、起飞滑翔、烟花火箭加速与安全着陆；飞行期间自动为私服 Bot 开启 0 摔落伤害保护，长距离跨图探索更稳妥。

### 9. 🍵 拟人化劳逸结合（`restScheduler.js`）
- 连续工作 1 小时后（若当前没有跟随主人的任务），猫猫会温馨提醒「该喝点水看看远处啦，我也要休息一下」，随后自动 `/home` 回到基地进入 **10 分钟真·离线休息**。
- 休息期间自动断开离线（不启动主脑、不接 ASR 语音、不回复任何消息），10 分钟后自动重新上线恢复陪伴。

---

## 🏗️ 系统架构

```mermaid
flowchart TD
    Player["玩家 (Fabric 1.21.11 客户端)"] <--> Server["本地 Paper 1.21.11 私服<br/>EssentialsX / SkinsRestorer / ChestSort / BackpackPlus"]
    Server <--> Bot["GeminiCat Bot (Mineflayer 4.39 / Node.js)"]
    Bot --> Fast["0ms 快捷指令 & 安全自卫反射"]
    Bot --> GK["Gatekeeper 本地 CPU 门控 (127.0.0.1:8765)<br/>MediaPipe 1.3.0 + EmbeddingGemma 2 270M (~46ms)"]
    GK -->|复杂规划 / 聊天 / 2min 杂活 / 15min 科普| Planner["慢规划层 (plannerBridge.js)"]
    Planner --> Primary["主引擎: agy CLI (gemini-4-hydrogen-low) / pi-agy-acp"]
    Primary -.->|5h 额度耗尽 / 429 自动回退| Backup["备用链: DeepSeek -> 智谱 GLM -> Gemini API -> 自定义 OpenAI -> 本地规则"]
    Bot <-->|127.0.0.1:8766 热控制| Panel["GeminiCat 桌面控制面板 (127.0.0.1:8780)<br/>3D 皮肤渲染 / 背包规划 / 备用 API / 参数热调"]
```

---

## 📦 环境要求

- **操作系统**：Windows 10 / 11（推荐，自带一键 `.ps1` 启动脚本；Bot 与 Gatekeeper 核心代码本身跨平台）
- **Node.js**：`>= 22.19`（推荐 `v24+`）
- **Python**：`3.11` 或 `3.12`（用于 `mediapipe>=0.10.20` / `1.3.0`）
- **Minecraft 私服**：Paper 1.21.11（需 Java 21，`server.properties` 设置 `online-mode=false` 与 `enforce-secure-profile=false`）
- **规划后端（二选一或组合）**：
  - 官方 [Antigravity CLI (`agy`)](https://antigravity.google/)（登录一次即可，支持官方条款许可的 `agy -p` 无头模式与 `agy acp`）
  - 或在 `.env` / 控制面板中填写 **DeepSeek / 智谱 GLM / Google Gemini / 本地 Ollama** API Key

---

## 🚀 快速开始

### 🤖 方式一：让 AI Agent 一句话全自动一键部署（强烈推荐！）

本项目内置了完整的 Agent 自动部署手册 **[AGENTS.md](AGENTS.md)**。如果你正在使用 **Antigravity / Claude Code / Codex / Cursor** 等 AI Coding Agent，不需要自己手动折腾 Java 21、Paper 私服、Mod、皮肤或启动器——**直接把下面这句话发给你的 Agent 即可**：

> **复制给你的 AI Agent：**
> `请帮我克隆 https://github.com/Baizhi-Angelica/mc-geminicat-companion 并严格按照仓库里的 AGENTS.md 全自动部署：配好本地 Paper 1.21.11 私服（含便携 Java 21 与服务端插件）、HMCL 启动器与 8 个 Fabric 1.21.11 Mod（含 Iris 光影引擎）、Complementary Unbound 流畅光影预设（+ BSL 备用）、千年村庄资源包、紫发猫娘皮肤、MediaPipe 门控、GeminiCat Bot 和 3D 控制面板，并在本地生成「开玩点这里」一键启动文件夹，跑通实机验收后告诉我怎么开玩！`

仓库根目录已开箱自带 **`0_GeminiCat控制面板.bat`**，运行 `.\setup.ps1` 或完成全自动部署后也会在 **`开玩点这里/`** 自动生成全部快捷脚本，以后每次开玩只需按编号双击：
- **`0_GeminiCat控制面板.bat`**（仓库根目录 & `开玩点这里/` 均自带）— 独立桌面窗口查看 3D 猫娘形象、背包/计划、切换备用 API / 可替换 TTS、热调参数或一键回基地挂机
- **`1_启动私服与猫猫Bot.bat`** — 一个脚本自动拉起 Paper 1.21.11 私服 + Gatekeeper + GeminiCat 猫猫
- **`2_HMCL-3.x.exe`** — 直接进游戏，多人列表已预设好 `127.0.0.1` 私服、全套 8 个 Mod 与开箱光影（按 `K` 随时开关）
- **`3_一键关闭全部.bat`** — 自动安全存档（`save-all` + `stop`）并关闭全部后台服务

---

### 🛠️ 方式二：手动部署（仅部署 Bot + Gatekeeper + 控制面板）

#### 1. 克隆并初始化依赖

```powershell
git clone https://github.com/Baizhi-Angelica/mc-geminicat-companion.git
cd mc-geminicat-companion

# 安装 Bot 依赖、配置 Gatekeeper Python 虚拟环境、下载 165MB EmbeddingGemma 模型并生成「开玩点这里/」快捷脚本
.\setup.ps1
```

> 如需代理下载 HuggingFace 模型，可传参：`.\setup.ps1 -Proxy http://127.0.0.1:7890`。

#### 2. 配置 `.env`

编辑生成的 `.env` 文件：
- `OWNER_USERNAME`：填写你的 Minecraft 游戏 ID（留空则本地私服所有玩家均可触发快捷指令）。
- `MC_HOST` / `MC_PORT`：默认为 `127.0.0.1:25565`。
- `PHYSICS_SCALE_FIX`：默认 `true`，Bot 上线与重生后自动执行 `/attribute <username> minecraft:scale base set 0.9999999` 缓解 Paper 1.21.11 台阶卡边与移动回弹（需 Bot 为 OP）。
- `REPLANT_SAPLINGS`：默认 `true`，砍树并捡完掉落物后自动在原树根处补种背包中的对应/任意树苗（失败静默跳过）。
- `WOOD_SEARCH_RADIUS`：默认 `128`，砍树分级扫描最大半径（`24 -> 64 -> 128` 异步让出事件循环并分段导航；挖矿半径维持 `<= 48` 格不变）。
- `AUTO_NIGHT_HOME`：默认 `true`，进入可睡觉夜晚（`timeOfDay 12542~23459` 或雷暴）且主人不在线时，自动中止离线杂活并 `/home` 回家找床睡觉（无床则在家里安全待机），天亮或主人上线后自动醒来恢复。
- `BODY_LANGUAGE`：默认 `true`，开启 0ms 本地肢体语言层（空闲时眼神追踪、四处张望、蹲起打招呼回应、点头/摇头、挖稀矿或钓好货蹦跳；绝不在寻路/挖掘/战斗/睡觉时抢占控制）。
- `EVENT_CHATTER` / `EVENT_CHATTER_SCALE`：默认 `true` / `1.0`，开启事件驱动的本地猫娘轻度搭话（主人大幅掉血或低血、主人阵亡、下雨/打雷、日落/天亮，带独立冷却、概率倍率与全局 45s 限流，不调 LLM）。
- `SMOOTH_FOLLOW`：默认 `true`，在 `follow` 与 `guard` 场景且距主人 `<= 16` 格、高差较小时启用 `mineflayer-movement` 视线射线平滑跟随，远距离、跨高差或连续卡住 1.5s 自动回退 `pathfinder`。
- 备用 API（可选，强烈推荐配置一路防止 5 小时额度耗尽）：可在 `.env` 或启动后的 **控制面板 → 模型配置与备用 API** 页直接填写并测试连通。

#### 3. 启动服务与控制面板

```powershell
# 启动 Gatekeeper (127.0.0.1:8765) + GeminiCat Bot (127.0.0.1:8766)
.\start_all.ps1

# 启动独立桌面窗口版「GeminiCat 控制面板」(127.0.0.1:8780) —— 也可直接双击根目录自带的 0_GeminiCat控制面板.bat
.\launch_panel.ps1
```

> 💡 搭配本地 Paper 1.21.11 私服说明：
> - 安装了仓库内置的 **`GeminiVillageWand.jar`**（`paper_plugin_wand/build_plugin.ps1` 编译）后，插件会在开服时**自动设置 `gamerule minecraft:players_sleeping_percentage 1`**（且人类玩家在线醒着时不会误跳夜），并在本机回环私服进服时**自动授予 OP 与执行 `/tpauto on`**（`autoOpLocalPlayers=true`，可用 `/millprotect autoop <on|off>` 调整）；
> - 服务端配置 `EssentialsX`（设置 `use-bukkit-permissions: false` 与 `register-back-in-listener: true`），即可享受 `tpwo` 与猫猫送礼自动 TP→5 秒→`/back` 的零确认秒传体验；
> - `assets/skins/gemini_mc_skin_slim.png` 为内置紫发猫娘 Slim 皮肤原图，可通过 `SkinsRestorer` 挂载；
> - **千年村庄自定义方块与美食贴图**：`setup.ps1` 会自动从 `millenaire.org` 官方源生成 `开玩点这里/.minecraft/resourcepacks/Millenaire_Heritage_1.21.11.zip`（含全部 35 种自定义古建方块与 20 种特色菜肴贴图，也可随时手动执行 `python bot/scripts/build_millenaire_resourcepack.py --download`）；进入 Minecraft 1.21.11 后在 **选项 → 资源包** 中启用该资源包，即可完整显示木筋墙、茅草、和风纸格墙、拜占庭马赛克等方块材质（未启用时客户端会显示为原版音符盒）。
> - **✨ 一键光影配置（Iris + Complementary Unbound 流畅预设 + BSL 备用）**：`setup.ps1` 会自动调用 `python bot/scripts/setup_shaders.py` 从 Modrinth 官方源下载并校验 Fabric 1.21.11 版的 **[Sodium](https://modrinth.com/mod/sodium)** + **[Iris Shaders](https://modrinth.com/mod/iris)**、主光影 **[Complementary Shaders - Unbound](https://modrinth.com/shader/complementary-unbound)** 与备用光影 **[BSL Shaders](https://modrinth.com/shader/bsl-shaders)**，自动写入 `config/iris.properties` 与实机调优流畅预设（8 区块阴影 `shadowDistance=128.0`、关闭高耗实体阴影 `ENTITY_SHADOW=-1`、低档反射与光柱、开启自动法线贴图 `GENERATED_NORMALS=true`），并兼容 HMCL 版本隔离目录。进游戏按 **`K`** 可随时开/关光影，按 **`O`** 打开光影切换与画质菜单；若使用核显或想跳过，可在初始化时执行 `.\setup.ps1 -SkipShaders`。

---

## 💬 常用 0ms 快捷指令（公屏直接发送）

| 公屏消息 | 效果 |
| --- | --- |
| `来` / `lai` / `过来` / `跟我来` | 立即跟随玩家 |
| `tpwo` / `tp我` / `拉我` / `tpa` | 让猫猫向你发 `/tpa`（配合 `/tpauto` 秒传到身边） |
| `stop` / `停` / `别动` | 立即中断当前计划与护卫，原地待命 |
| `背包` / `状态` / `bag` | 秒回血量、饱食度、坐标、家坐标、共享箱数、计划进度与背包摘要 |
| `护卫` / `保护我` / `打怪` | 开关近身护卫模式（穿甲举盾清怪，遇苦力怕自动避险） |
| `钓鱼` / `fish` | 前往露天水边甩杆，钓到稀有附魔书/工具自动唤醒模型报喜 |
| `存箱子` / `存东西` / `store` | 将多余矿石/原木/作物/鱼存入共享箱子（保留工具、武器、防具与食物） |
| `插火把` / `点亮` | 在脚边插火把（无火把时自动尝试用煤+木棍现搓） |
| `设家` / `回家` / `回去` | 触发 `/sethome`、`/home`、`/back` |
| `睡觉` / `sleep` | 寻找附近空床睡觉 |
| `安静` / `quiet` | 立即暂停自主巡检并 `/home` 回基地挂机 |
| `继续` / `resume` | 恢复双节奏主动陪伴 |

---

## 📁 目录结构

```text
mc-geminicat-companion/
├── AGENTS.md                 # AI Agent 全自动一键部署与实机验收手册
├── 0_GeminiCat控制面板.bat    # 开箱即用的桌面控制面板快捷启动入口
├── assets/cpm/               # 双 3D 立体猫娘 CPM 工程（星空和服 & 设定星空裙）、256x256 贴图与四视角预览图
├── assets/skins/             # 紫发猫娘原版 64x64 Slim 皮肤与预览图
├── bot/src/
│   ├── index.js              # 主循环、在/离线生命周期、自动 TP、共享箱/设家巡检、本地控制桥
│   ├── bodyLanguage.js       # 0ms 本地肢体语言（眼神追踪/闲置张望/蹲起礼仪/点头摇头/出货蹦跳）
│   ├── elytraFlight.js       # 鞘翅起飞/滑翔/烟花加速控制与飞行期零摔落保护
│   ├── eventChatter.js       # 本地事件驱动轻度搭话（掉血/阵亡/雷雨/日落天亮，冷却+概率+限流）
│   ├── plannerBridge.js      # agy / pi-agy-acp 主引擎 + DeepSeek/GLM/Gemini/MiMo/Custom 回退链
│   ├── macros.js             # 砍树挖矿、烧矿、存取箱、平滑跟随与护卫宏
│   ├── chores.js             # 钓鱼(1.21 Data Components 稀有检测)、种田收割补种、安全整地
│   ├── baseState.js          # 基地 /sethome、共享箱库存、64 铁解锁与离线战果持久化
│   ├── guide121.js           # 1.21.11 新玩法与可合成送礼道具知识库
│   ├── contextManager.js     # 三明治覆写式上下文 + 准星指向提示 + 近期结果防复读 + 夜间安全提示
│   ├── snapshot.js           # 环境快照、主人准星射线探测(playerLookingAt)与周遭设施探测
│   ├── millenaireBuilder.js  # 千年村庄 41 套蓝图与自定义 .nbt/.schem 旋转施工管理器（含大门朝向/地下室）
│   ├── millenaireFoods.js    # 千年村庄特色菜肴与饮品主动投喂（自动 TP->5秒->/back）
│   ├── mimoSpeech.js         # 小米 MiMo ASR 语音识别与多模态/Mia TTS 底层模块
│   ├── ttsProvider.js        # 可替换 TTS 语音合成抽象层（默认 disabled 关闭小米 TTS，支持 OpenAI/HTTP/MiMo 热切）
│   ├── miningPartner.js      # 下矿搭档（低光插火把、岩浆深坑预警、动物繁殖）
│   ├── netherSurvival.js     # 下界安全探索（金装防猪灵、掉岩浆 OP 自动抗火喝药、安全回程）
│   ├── opKitManager.js       # OP 随身装备保护与满 64 铁自动晋级全套铁装备
│   ├── recursiveCraft.js     # 通用配方树递归合成与工作台协同
│   ├── restScheduler.js      # 拟人化 1 小时工作 -> 10 分钟回家离线休息调度器
│   ├── structuredMemory.js   # 三分仓记忆（永久地标 / 40条共同经历 / 情绪语气衰减）
│   ├── visionVlm.js          # 按需纯 JS 3D DDA 第一人称渲染 + mimo-v2.6-flash 视觉点评
│   └── voiceChatClient.js    # Simple Voice Chat 2.6.27 UDP AES-128-GCM 音频收发、3D 距离门限、回声防护与打断
├── bot/scripts/
│   ├── build_cpm_catgirl_assets.py      # 生成 3D 星空和服 CPM 模型与四视角光栅化预览图
│   ├── build_cpm_starry_dress.py        # 生成 3D 设定星空裙 CPM 模型与四视角光栅化预览图
│   ├── setup_cpm.py                     # 自动拉取/校验客户端与服务端 CPM 模组
│   ├── build_millenaire_resourcepack.py # 自动从 millenaire.org 生成 1.21.11 千年方块与美食资源包
│   ├── setup_shaders.py                 # 一键从 Modrinth 拉取 Iris/Sodium + Complementary Unbound/BSL 并写入流畅预设
│   └── verify_all_systems.mjs           # 端到端与离线全量校验套件
├── paper_plugin_wand/        # Paper 1.21.11 营造权杖/全息预览/拆除/防爆/商铺补货/巴黎圣母院奇观/本机自动OP插件源码
├── gatekeeper/
│   ├── server.py             # MediaPipe 1.3.0 DecisionMaker FastAPI 服务 (~46ms CPU)
│   └── requirements.txt
├── panel/
│   ├── server.js             # 控制面板零依赖本地后端 (127.0.0.1:8780)
│   └── public/index.html     # 互动 3D 像素风皮肤渲染 + 背包/计划/备用 API/参数热调 UI
├── setup.ps1                 # 一键环境初始化与模型拉取脚本
├── launch_panel.ps1          # 独立桌面应用窗口启动脚本
├── start_all.ps1             # 一键拉起 Gatekeeper + Bot
├── .env.example              # 配置模板（不含任何真实密钥）
└── LICENSE                   # MIT License
```

---

## 🛡️ 合规与安全说明

- 本项目仅调用官方未修改的本地 `agy` CLI 接口（符合 `antigravity.google/terms` 第 6 节关于单人自用 `agy -p` / `agy acp` 的使用边界），**绝不提取、转发或共享任何 OAuth 凭证**，并内置离线留守上限与多路官方 API 备用回退。
- `.env` 与 `data/` 已严格加入 `.gitignore`，请勿将个人 API Key 提交到公共仓库。

---

## 📄 开源协议与致谢

- 本项目基于 [MIT License](LICENSE) 开源，欢迎自由定制属于你的 Minecraft AI 伙伴！
- **3D 猫娘模型开源致谢**：项目内置的两套 3D CPM 猫娘模型（星空和服 & 设定星空裙）的骨骼拓扑与手绘像素质感参考改编自车万女仆开源资源包《狐梦伴岁》——[B站原视频 BV1ax1XzNEHV](https://www.bilibili.com/video/BV1ax1XzNEHV)，特此感谢原作者的开源分享。
