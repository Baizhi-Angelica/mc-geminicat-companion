<div align="center">

# 🐱 MC GeminiCat Companion

**常驻 Minecraft 1.21.11 的紫发猫娘 AI 生存伙伴 —— 零 API 成本本地跑通、多步自主规划、共享箱子、1.21 新版本向导与 3D 互动控制面板**

[![Minecraft](https://img.shields.io/badge/Minecraft-1.21.11-52a535?logo=minecraft&logoColor=white)](https://www.minecraft.net/)
[![Mineflayer](https://img.shields.io/badge/Mineflayer-4.39.0-blueviolet)](https://github.com/PrismarineJS/mineflayer)
[![MediaPipe](https://img.shields.io/badge/MediaPipe-1.3.0%20CPU-4285F4)](https://ai.google.dev/edge/mediapipe/solutions/guide)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<img src="assets/skins/gemini_mc_skin_preview.png" width="240" alt="GeminiCat 紫发猫娘 3D 预览" />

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
  - 零外部前端依赖，内置 **像素风 3D 互动 Slim 皮肤模型**（支持 360° 拖动查看、呼吸与干活摆臂动画）；
  - 实时查看血量/饱食度、36 格背包与装备栏、共享箱库存、正在执行的计划时间轴；
  - 可视化配置主引擎与 4 路备用 API（带一键测速连通）、开关 8 项陪伴功能、热调整 2 分钟/15 分钟巡检间隔；
  - 内置 **「暂时停止（回基地挂机）」** 大按钮——每次启动默认开启主动陪伴，只有手动暂停才中断任务并 `/home` 挂机。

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
> `请帮我克隆 https://github.com/Baizhi-Angelica/mc-geminicat-companion 并严格按照仓库里的 AGENTS.md 全自动部署：配好本地 Paper 1.21.11 私服（含便携 Java 21 与 4 插件）、HMCL 启动器与 7 个 Fabric 1.21.11 Mod、紫发猫娘皮肤、MediaPipe 门控、GeminiCat Bot 和 3D 控制面板，并在本地生成「开玩点这里」一键启动文件夹，跑通实机验收后告诉我怎么开玩！`

部署完成后，你本地会自动生成干净的 **`开玩点这里/`** 文件夹，以后每次开玩只需按编号双击：
- **`0_GeminiCat控制面板.bat`** — 独立桌面窗口查看 3D 猫娘形象、背包/计划、切换备用 API、热调参数或一键回基地挂机
- **`1_启动私服与猫猫Bot.bat`** — 一个脚本自动拉起 Paper 1.21.11 私服 + Gatekeeper + GeminiCat 猫猫
- **`2_HMCL-3.x.exe`** — 直接进游戏，多人列表已预设好 `127.0.0.1` 私服与全套 7 个 Mod
- **`3_一键关闭全部.bat`** — 自动安全存档（`save-all` + `stop`）并关闭全部后台服务

---

### 🛠️ 方式二：手动部署（仅部署 Bot + Gatekeeper + 控制面板）

#### 1. 克隆并初始化依赖

```powershell
git clone https://github.com/Baizhi-Angelica/mc-geminicat-companion.git
cd mc-geminicat-companion

# 安装 Bot 依赖、配置 Gatekeeper Python 虚拟环境并下载 165MB EmbeddingGemma 模型
.\setup.ps1
```

> 如需代理下载 HuggingFace 模型，可传参：`.\setup.ps1 -Proxy http://127.0.0.1:7890`。

#### 2. 配置 `.env`

编辑生成的 `.env` 文件：
- `OWNER_USERNAME`：填写你的 Minecraft 游戏 ID（留空则本地私服所有玩家均可触发快捷指令）。
- `MC_HOST` / `MC_PORT`：默认为 `127.0.0.1:25565`。
- 备用 API（可选，强烈推荐配置一路防止 5 小时额度耗尽）：可在 `.env` 或启动后的 **控制面板 → 模型配置与备用 API** 页直接填写并测试连通。

#### 3. 启动服务与控制面板

```powershell
# 启动 Gatekeeper (127.0.0.1:8765) + GeminiCat Bot (127.0.0.1:8766)
.\start_all.ps1

# 启动独立桌面窗口版「GeminiCat 控制面板」(127.0.0.1:8780)
.\launch_panel.ps1
```

> 💡 搭配本地 Paper 1.21.11 私服推荐设置：
> - 服务端输入 `/gamerule minecraft:players_sleeping_percentage 1`，让单人躺床即可立刻跳过夜晚；
> - 服务端配置 `EssentialsX`（设置 `use-bukkit-permissions: false` 与 `register-back-in-listener: true`），对双方执行 `/tpauto on`，即可享受 `tpwo` 零确认秒传体验；
> - `assets/skins/gemini_mc_skin_slim.png` 为内置紫发猫娘 Slim 皮肤原图，可通过 `SkinsRestorer` 挂载。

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
├── assets/skins/             # 紫发猫娘 64x64 Slim 皮肤与 3D 预览图
├── bot/src/
│   ├── index.js              # 主循环、在/离线生命周期、自动 TP、共享箱/设家巡检、本地控制桥
│   ├── plannerBridge.js      # agy / pi-agy-acp 主引擎 + DeepSeek/GLM/Gemini/Custom 回退链
│   ├── macros.js             # 砍树挖矿、自动工作台+共享箱借料合成、烧矿、存取箱、护卫等全套宏
│   ├── chores.js             # 钓鱼(1.21 Data Components 稀有检测)、种田收割补种、安全整地
│   ├── baseState.js          # 基地 /sethome、共享箱库存、离线战果持久化
│   ├── guide121.js           # 1.21.11 新玩法与可合成送礼道具知识库
│   ├── contextManager.js     # 三明治覆写式上下文 + 近期结果防复读 + 夜间安全提示
│   └── snapshot.js           # 环境快照与周遭资源/基地设施探测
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

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎自由定制属于你的 Minecraft AI 伙伴！
