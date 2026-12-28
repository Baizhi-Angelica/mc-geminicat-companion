<div align="center">

# MC GeminiCat Companion

**常驻 Minecraft 1.21.11 的紫发猫娘 AI 生存伙伴 —— 零 API 成本本地跑通、多步自主规划、千年村庄建造、3D 立体皮肤与桌面控制面板**

[![Minecraft](https://img.shields.io/badge/Minecraft-1.21.11-52a535?logo=minecraft&logoColor=white)](https://www.minecraft.net/)
[![Mineflayer](https://img.shields.io/badge/Mineflayer-4.39.0-blueviolet)](https://github.com/PrismarineJS/mineflayer)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<table>
  <tr>
    <td align="center">
      <a href="assets/cpm/gemini_cat_winter_cloak_preview.png">
        <img src="assets/cpm/gemini_cat_winter_cloak_preview.png" width="380" alt="GeminiCat 3D 冬日雪绒红斗篷四视角预览" />
      </a><br />
      <sub>❄️ <b>3D 冬日雪绒红斗篷</b>（点击查看大图）</sub>
    </td>
    <td align="center">
      <a href="assets/cpm/gemini_cat_starry_dress_preview.png">
        <img src="assets/cpm/gemini_cat_starry_dress_preview.png" width="380" alt="GeminiCat 3D 设定星空裙猫娘四视角预览" />
      </a><br />
      <sub>✨ <b>3D 设定星空裙</b>（点击查看大图）</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <a href="assets/cpm/gemini_cat_cpm_preview.png">
        <img src="assets/cpm/gemini_cat_cpm_preview.png" width="380" alt="GeminiCat 3D 星空和服猫娘四视角预览" />
      </a><br />
      <sub>🌸 <b>3D 星空和服</b>（点击查看大图）</sub>
    </td>
    <td align="center">
      <a href="assets/skins/gemini_mc_skin_preview.png">
        <img src="assets/skins/gemini_mc_skin_preview.png" width="380" alt="GeminiCat 原版 2D Slim 紫发猫娘皮肤预览" />
      </a><br />
      <sub>🐱 <b>原版 2D Slim 皮肤</b>（点击查看大图）</sub>
    </td>
  </tr>
</table>
<p>
  <sub>点击任意预览图可查看高清大图 · 控制面板支持 <b>3D 冬日雪绒红斗篷</b> / <b>3D 设定星空裙</b> / <b>3D 星空和服</b> / <b>原版 2D Slim 皮肤</b> 一键四态切换 · 3D 骨骼拓扑与手绘质感参考自开源资源包 <a href="https://www.bilibili.com/video/BV1ax1XzNEHV">车万女仆·狐梦伴岁 (BV1ax1XzNEHV)</a></sub>
</p>

</div>

---

## 这是什么？

**MC GeminiCat Companion** 是一个专为 **Minecraft 1.21.11** 打造的常驻 AI 伴玩 Bot（紫发异色瞳猫娘 `GeminiCat`）。她不是机械回话的聊天机器人，而是真正和你住在同一座基地、共用箱子、会自己砍树挖矿搓工具、烧矿钓鱼、建造千年村庄、陪你探索下界与鞘翅飞行，并带着回归老玩家一路体验 1.21 新玩法的生存伙伴。

- **主动输入直达主脑**。普通 T 聊天、按 V 的有效语音转写和面板自由文本交给主脑结合上下文决定陪聊、做表情或执行任务。明确口令、面板按钮、紧急呼救和现场自保仍在本地处理。闲聊也可能产生主脑用量，请按需选择 agy、pi 或备用模型。
- **像真伙伴一样的陪伴体验**：智能在/离线生命周期、持续工作模式（满一整组自动回家整理）、双向分类共享箱、1.21.11 玩法向导与现场合成送礼、拟人化 1 小时工作/10 分钟休息节律、车万女仆灵感喂食/摸头互动。
- **零依赖桌面控制面板**：SSE 实时状态推送（`GET /api/events`）、实时 3D 皮肤预览与四态切换、18 套互动表情一键触发、背包/共享箱/计划时间轴、村庄营造与 Mori 动森语音/记忆专页、模型测速与热调参数、GitHub 自动版本检测，以及一键安全存档关服。

---

## 自动安装与一键更新

### 推荐 · AI Agent 自动安装

本项目内置了完整的全自动部署手册 **[AGENTS.md](AGENTS.md)**。如果你正在使用 **Antigravity / Claude Code / Codex / Cursor** 等 AI Coding Agent，不需要自己手动折腾 Java 21、Paper 私服、Mod、光影、皮肤或启动器——**直接把下面这句话发给你的 Agent 即可**：

> **复制给你的 AI Agent：**
> `请帮我克隆 https://github.com/Baizhi-Angelica/mc-geminicat-companion，先确认 Minecraft EULA、游戏 ID、主脑和代理，再严格按照仓库里的 AGENTS.md 全自动部署：配好本地 Paper 1.21.11 私服（含便携 Java 21 与服务端插件）、HMCL 启动器与 8 个 Fabric 1.21.11 Mod（含 Iris 光影引擎）、Complementary Unbound 流畅光影预设（+ BSL 备用）、千年村庄资源包、紫发猫娘皮肤、GeminiCat Bot 和 3D 控制面板，并在本地生成「开玩点这里」一键启动文件夹，跑通实机验收后告诉我怎么开玩！`

部署完成后，以后每次开玩只需打开 **`开玩点这里/`**（仓库根目录也自带 `0_GeminiCat控制面板.bat`）按编号双击：
- **`0_GeminiCat控制面板.bat`** — 打开独立桌面窗口查看 3D 猫娘、背包/计划、切换皮肤/模型/TTS、检查更新或一键暂停回基地
- **`1_启动私服与猫猫Bot.bat`** — 一键按顺序拉起 Paper 1.21.11 私服 + GeminiCat Bot
- **`2_HMCL-3.x.exe`** — 直接进游戏，多人列表已预设好 `127.0.0.1` 私服、全套 Mod 与开箱光影（游戏内按 `K` 随时开关光影）
- **`3_一键关闭全部.bat`** — 通过 RCON 自动 `save-all` + `stop` 安全存档并关闭全部后台服务
- **`4_一键更新.bat`** — 安全停服并更新到最新版本

### 可选 · Windows 轻量引导 ZIP

已有 Minecraft 1.21.11 客户端、想自行部署的玩家，可从 [Releases](https://github.com/Baizhi-Angelica/mc-geminicat-companion/releases) 下载对应版本的 **GeminiCat-Windows-…zip** 附件。GitHub 自动打包的 Source code 缺少 Git 工作目录，无法直接一键更新。

1. 准备 Windows 10/11、Git for Windows、Node.js 22.19+（推荐 24）及完整 JDK 21。确保 `git`、`node`、`npm`、`java`、`javac`、`jar` 可从命令行调用。将整个 ZIP 解压到独立短路径，双击 **第一次使用请点我.bat**。阅读并同意 [Minecraft EULA](https://aka.ms/MinecraftEULA) 后输入 YES。
2. 安装器克隆仓库并检出该版本的固定提交，在线下载和校验 Paper、原版服务端缓存和插件，编译权杖，安装 Bot 与面板，生成「开玩点这里」。网络中断时保留目录重试。客户端、HMCL、Fabric Mod、光影、资源包和皮肤绑定请按 [AGENTS.md](AGENTS.md) 另行配置。
3. 在 `mc-gemini-companion/.env` 填写 `OWNER_USERNAME`，登录本机 agy 或配置自己的 API。用 0 打开面板、1 启动，进入 `127.0.0.1`。首次开服需要下载插件依赖。用 3 存档停服，保留整个目录及隐藏的 `.git`。以后用 4 更新会跟随 **main**，可能包含预发布版以后的提交。

### 主脑模型选择

在「模型配置与备用 API」中选择 agy 或 auto，点击「刷新本机模型」。[官方 agy models](https://antigravity.google/docs/cli/headless/) 只列举模型，列表不表示还剩多少额度。agy 内最多尝试 3 次，共用一次超时预算。全链路最多等待两份预算，随后走本地兜底。可手填 ID；读取失败仍保留当前值。点击「测试 agy 主通道」会单独发一次测试请求，保存后生效。

- 新装 agy 默认 `gemini-helium-low`。升级保留现有 `PLANNER_MODEL`。pi 可用 `PI_MODEL` 单独选择，旧配置未指定时沿用原共享值。带强度的 ID 优先，选择强度时面板同步后缀。无后缀时使用 `PLANNER_EFFORT`。
- `AGY_FALLBACK_MODELS=auto` 在首选模型失效或受限时尝试列表中的其他 Gemini Low。可填逗号分隔的备用 ID，也可用 `off` 仅关闭 agy 内部切换。每轮最多 3 次 agy 推理，共用 `PLANNER_TIMEOUT_MS`。短暂故障冷却 15 秒，模型不可用或限额冷却 2 分钟，冷却后下一次规划重试首选。临时切换不改配置。
- CLI 缺失、未登录或检测到账户整体限额时跳过内部重试。随后 auto 才尝试 pi，再按原配置使用备用 API 或本地规则。面板显示最近使用的模型和切换原因。需要指定 CLI 时可在 `.env` 填写 `AGY_BIN` 的绝对路径。

---

### 如何更新到最新版本

#### 方式 A（推荐，零 AI 额度）

双击 **`开玩点这里/4_一键更新.bat`**，或在仓库目录运行 `.\update.ps1`。旧安装没有快捷方式时，也可以双击仓库根目录的同名文件。

脚本会先让运行中的私服安全存档并停服，关闭 Bot 和面板，再快进拉取 `main`，刷新三套 3D 皮肤的 `.b64` 覆写文件，按需重编插件和更新依赖。停服未确认就会中止。更新脚本不会改动游戏存档、`data/` 或 `.env`，只提示缺少的配置项名。看到绿色汇总后，按平时的方式重新开玩。

从旧版直接使用原有 `4_一键更新.bat` 即可。拉取后仍在执行的旧脚本可能在汇总中显示 Gatekeeper 无需更新。旧服务已退役。保留 `gatekeeper/requirements.txt` 仅供跨版本直升，新版无需安装这些依赖。

本版及以后发起更新时会用新进程执行刚拉取的部署逻辑。失败后排除报错，重新点击 4，更新器根据保留的原始基线补做未完成的迁移。不要手动删除 `companion-update-pending`。首次从旧版直升仍执行加载中的旧脚本，更新公告可在新版面板查看。

面板顶部的版本按钮可查看六行公告、标为已读或检查旧门控占用。清理前请关闭旧服务，确认路径和大小，并确认没有其他项目共用。仅支持识别出的私有 Windows venv 与原版模型，未知文件、链接、占用或归属不明时保留。清理可跳过，不影响开玩。

想先预览可运行 `.\update.ps1 -DryRun`。需要强制重编插件时用 `.\update.ps1 -ForceRebuild`。

#### 方式 B（给 AI 的一句话口令）

> 请在仓库根目录运行 `.\update.ps1`，核对退出码、版本、皮肤、插件和依赖更新结果，并告诉我是否需要处理新配置。

---

<details>
<summary><b>手动部署步骤、环境要求与 .env 参数详解</b></summary>

### 环境要求

- **操作系统**：Windows 10 / 11（推荐，自带一键 `.ps1` 启动脚本；Bot 核心代码本身跨平台）
- **Node.js**：`>= 22.19`（推荐 `v24+`）
- **Python 3** 仅供可选客户端资源包、光影和皮肤辅助脚本使用。Bot 与面板不需要 Python。
- **Minecraft 私服**：Paper 1.21.11（需 Java 21，`server.properties` 设置 `online-mode=false` 与 `enforce-secure-profile=false`）
- **规划后端（二选一或组合）**：
  - 官方 [Antigravity CLI (`agy`)](https://antigravity.google/)（登录一次即可，支持官方条款许可的 `agy -p` 无头模式与 `agy acp`）
  - 或在 `.env` / 控制面板中填写 **DeepSeek / 智谱 GLM / Google Gemini / 小米 MiMo / 本地 Ollama** API Key

### 手动部署（仅部署 Bot + 控制面板）

#### 1. 克隆并初始化依赖

```powershell
git clone https://github.com/Baizhi-Angelica/mc-geminicat-companion.git
cd mc-geminicat-companion

# 安装 Bot 依赖并生成「开玩点这里/」快捷脚本
.\setup.ps1
```

> 如需代理下载千年村庄资源包或光影包，可传参：`.\setup.ps1 -Proxy http://127.0.0.1:7890`。若核显机器想跳过光影配置，可加 `-SkipShaders`。

#### 2. 配置 `.env`

编辑生成的 `.env` 文件：
- `OWNER_USERNAME`：填写你的 Minecraft 游戏 ID（留空则本地私服所有玩家均可触发快捷指令）。
- `MC_HOST` / `MC_PORT`：默认为 `127.0.0.1:25565`。
- `PHYSICS_SCALE_FIX`：默认 `true`，Bot 上线与重生后自动执行 `/attribute <username> minecraft:scale base set 0.9999999` 缓解 Paper 1.21.11 台阶卡边与移动回弹（需 Bot 为 OP）。
- `REPLANT_SAPLINGS`：默认 `true`，砍树并捡完掉落物后自动在原树根处补种树苗。
- `WOOD_SEARCH_RADIUS`：默认 `128`，砍树分级扫描最大半径（`24 -> 64 -> 128` 异步让出事件循环并分段导航；挖矿半径维持 `<= 48` 格）。
- `AUTO_NIGHT_HOME`：默认 `true`，进入可睡觉夜晚（`timeOfDay 12542~23459` 或雷暴）且主人不在线时，自动中止离线杂活并 `/home` 回家找床睡觉，天亮或主人上线后自动醒来恢复。
- `BODY_LANGUAGE`：默认 `true`，开启 0ms 本地肢体语言层（眼神追踪、四处张望、蹲起打招呼回应、点头/摇头、出货蹦跳；绝不在寻路/挖掘/战斗/睡觉时抢占控制）。
- `EVENT_CHATTER` / `EVENT_CHATTER_SCALE`：默认 `true` / `1.0`，开启事件驱动的本地轻度搭话（主人掉血/阵亡、下雨/打雷、日落/天亮，带独立冷却与全局 45s 限流，不调 LLM）。
- `SMOOTH_FOLLOW`：默认 `true`，在 `follow` 与 `guard` 场景且距主人 `<= 16` 格、高差较小时启用平滑跟随，远距离、跨高差或卡住 1.5s 自动回退 `pathfinder`。
- 备用 API（可选，强烈推荐配置一路防止 5 小时额度耗尽）：可在 `.env` 或启动后的 **控制面板 → 模型配置与备用 API** 页直接填写并一键测试连通。

#### 3. 启动服务与控制面板

```powershell
# 启动 GeminiCat Bot (127.0.0.1:8766)
.\start_all.ps1

# 启动独立桌面窗口版「GeminiCat 控制面板」(127.0.0.1:8780) —— 也可直接双击根目录自带的 0_GeminiCat控制面板.bat
.\launch_panel.ps1
```

#### 4. 搭配本地 Paper 1.21.11 私服、资源包与光影说明

- **服务端插件 `GeminiVillageWand.jar`**（`paper_plugin_wand/build_plugin.ps1` 编译）：开服自动设置 `gamerule minecraft:players_sleeping_percentage 1`（人类玩家在线醒着时严防 Bot 误跳夜），本机回环私服进服自动授予 OP 与 `/tpauto on`（`autoOpLocalPlayers=true`，可用 `/millprotect autoop <on|off>` 开关），并支持视觉隐藏 Bot 护甲（`/geminicat_hidearmor <on|off>`，默认隐藏以完整展示猫娘皮肤）。
- **EssentialsX 推荐配置**：设置 `use-bukkit-permissions: false` 与 `register-back-in-listener: true`，即可享受 `tpwo` 与猫猫送礼自动 TP → 5 秒 → `/back` 的零确认秒传体验。
- **皮肤挂载**：`assets/skins/gemini_mc_skin_slim.png` 为内置紫发猫娘 Slim 皮肤原图，可通过 `SkinsRestorer` 挂载；安装 CustomPlayerModels (CPM) 后支持在控制面板一键切换两套 3D 立体皮肤。
- **千年村庄资源包**：`setup.ps1` 自动从 `millenaire.org` 生成 `开玩点这里/.minecraft/resourcepacks/Millenaire_Heritage_1.21.11.zip`（含 35 种自定义古建方块与 20 种特色菜肴贴图），进入游戏在 **选项 → 资源包** 中启用即可显示真实材质（未启用时显示为原版音符盒）。
- **一键光影配置**：`setup.ps1` 自动调用 `bot/scripts/setup_shaders.py` 从 Modrinth 拉取 Fabric 1.21.11 的 **[Sodium](https://modrinth.com/mod/sodium)** + **[Iris Shaders](https://modrinth.com/mod/iris)**、主光影 **[Complementary Shaders - Unbound](https://modrinth.com/shader/complementary-unbound)**（8 区块阴影 `shadowDistance=128.0`、关闭高耗实体阴影 `ENTITY_SHADOW=-1`、开启自动法线贴图 `GENERATED_NORMALS=true`）与备用光影 **[BSL Shaders](https://modrinth.com/shader/bsl-shaders)**，游戏内按 **`K`** 开/关光影，按 **`O`** 切换光影或微调画质。

</details>

---

## 常用 0ms 快捷指令（公屏直接发送）

| 公屏消息 | 效果 |
| --- | --- |
| `来` / `lai` / `过来` / `跟我来` | 立即跟随玩家（跟随期间自动护卫周边敌对生物，矿洞自动补插火把与保护刷怪笼，越界自动 `/tpa` 汇合） |
| `tpwo` / `tp我` / `拉我` / `tpa` | 让猫猫向你发 `/tpa`（配合 `/tpauto` 秒传到身边） |
| `tree` / `砍树`、`mine` / `挖矿`、`fish` / `钓鱼` | 开启持续工作模式，目标为采满 64 个后回家存箱。猫猫可以根据现场情况改变计划，换任务前会说一声。 |
| `护卫` / `fight` / `保护我` / `打怪` | 开关纯生存战术护卫模式（支持普通与文化剑甲、剑击冷却、弓箭走位、紧急垫高与岩浆/猪灵堡垒应对） |
| `stop` / `停` / `别动` / `停一下` | 立即中断当前计划、持续工作与护卫，原地待命（语音播报中可抢占打断） |
| `救命` / `快跑` / `快撤` / `撤退` | 立即触发紧急避险撤离并保留当前工作/建造检查点，危险解除后自动恢复（语音播报中可抢占打断） |
| `背包` / `状态` / `bag` | 秒回血量、饱食度、坐标、家坐标、共享箱数、计划进度与背包摘要 |
| `存箱子` / `存东西` / `store` | 将多余矿石/原木/作物/鱼分类存入共享箱子（保留工具、武器、防具与食物） |
| `插火把` / `点亮` | 在脚边插火把（无火把时自动尝试用煤+木棍现搓） |
| `设家` / `回家` / `回去` | 触发 `/sethome`、`/home`、`/back` |
| `睡觉` / `sleep` | 寻找附近空床睡觉 |
| `安静` / `quiet` / `继续` / `resume` | 暂停自主巡检并 `/home` 挂机 / 恢复双节奏主动陪伴 |

---

## 持剑跟随和共享箱

- **跟随**时，你主手持剑，猫猫追到约 5 格就会收步，超过 6 格再追。换下剑就恢复平常距离。你主动靠近或贴身拔剑，她不会往后退。护卫与实战照常，仍有友伤，近距离挥剑请留神。
- **存东西**时，猫猫先按分类放进共享大仓库，放不下或进不去再找其他共享箱。仓库只认建筑范围内的箱子和木桶，外箱继续共享，无须搬进去。
- **取东西**时，猫猫优先去记得有货的箱子，同样有货就选近的。库存已变会继续找。施工临时箱不参与。
- **补给**时，饱食度低于 16 且背包里没有合适的吃食，猫猫空闲时会去 18 格内已知有食物的共享箱拿一份。熟肉、熟鱼、汤、果蔬、金胡萝卜和千年美食都可以，生肉、生鱼、危险食物和两种金苹果不会拿。拿到后她会用 5 句轮换的台词和 `beg` 动作求投喂，吃饱前只提醒一次。跟随途中只在停步时顺手拿，不为吃饭脱队。关闭共享箱或暂停自主巡检后不主动取食。

## 猫猫什么时候会改变主意？

在线自主巡检默认每 4 分钟一次。主脑每次可安排 1～5 步，也能在工作途中查看进度、保持原计划或追加步骤。比如钓鱼还要一阵子，主脑可以输出 `skipNextPlanning: true`。这次决定只跳过下一轮，默认第 4 分钟跳过、第 8 分钟恢复评估。任务提前结束或玩家接管后，旧决定失效。停止、聊天、钓鱼报喜和紧急避险照常响应。休息、战斗和离线留守仍有各自的巡检条件。

自主换任务需要明确输出 `planMode: "replace"`，并给新目标一个 0～1 的 `priority`。普通玩家工作权重为 0.6，护卫与跟随为 0.8，同分继续原任务。比如 0.7 能让猫猫暂时放下鱼竿，不能让它放下护卫或跟随。跟随期间主人下达新指令可直接切换任务，自主巡检也可顺手帮忙或合一个新版小礼物送给主人再自动归队。真正切换时，猫猫会用 `switchSay` 或根据动作生成的短句告诉在线玩家自己想做什么。

主脑也能用 `continue` 继续、`append` 追加或 `idle` 暂不接新活。追加不会顶掉已经排好的步骤。每步可用 `onFailure` 指定失败后停止（`stop`）、跳到下一步（`continue`）或重新规划一次（`replan`）。省略时沿用原有失败处理。

## 核心玩法系统

- **千年村庄营造权杖（`/wand`）与野外万神殿（`/millpantheon`）**：内置 **41 套多文化多级蓝图**（诺曼 / 和风 / 拜占庭 / 玛雅 / 因纽特 / 印度 / 塞尔柱 / 原创共享仓库）、**7 文化 56 套数据驱动商铺配置**、49 件真实文化装备、7 套 3D 盔甲、多口耐久美食（自动补位与 10 秒双手奉上右键领取）及酒类眩晕效果。右键空地自动让大门朝向玩家并展示 **3D 全息幽灵预览**，支持升级（Lv.0 → Lv.3）、断点续建、分批拆迁还原草地、建筑防爆/防火/防末影人搬砖与驱离苦力怕；屠龙后解锁唯一单次 **「巴黎圣母院」奇观权杖（48×53×112，世界奇观不可拆除）**；探索主世界出生点 2,000 格外开阔新区块时，按千年村庄原版规则随机自然刷新全球限量 1 座的 **「万神殿（Panthéon）」隐藏福利奇观（93×89×128，含 104 块先贤名录中文告示牌，无保护可自由拆解）**。
- **双 3D 立体猫娘皮肤（CPM）+ 18 套互动表情 + 视觉隐藏护甲**：控制面板一键切换 **3D 设定星空裙 / 3D 星空和服 / 原版 2D Slim 皮肤**，服务端全员广播 18 套移植自 FoxDream / 酒狐的互动表情动作（原版手臂根骨骼同步，双手捧食前自动收起副手盾牌防穿模、全部动作手持物随动）；支持**直接右键食物喂给猫猫**与**潜行右键摸头互动**；默认对玩家视觉隐藏 Bot 护甲（`/geminicat_hidearmor`），穿全套防具也不遮挡皮肤外观。
- **困难模式战术群战、Boss 攻坚、下界守护与鞘翅飞行**：`tacticalCombat.js` 覆盖常规群战与困难模式 Boss 攻坚（下界凋灵 / 末地末影龙 / 监守者混合战 / 猪灵堡垒 / 黑森林 40 怪 / 6 套高难怪物组合 0 阵亡），内置自动战斗补给与全食物择优、水桶 MLG 落地（`<= 2.5` 格距离校准）、战斗用剑解网、风弹人/末影人免箭与风弹闪避、幻翼防空、女巫远程及高台防卡死；实机战报详见 [STAGE2_COMBAT.md](STAGE2_COMBAT.md)。下界探班自动校验金甲与抗火，鞘翅适配 1.21.11 协议并共用 `gliding.js` 滑翔态判定。
- **一体化矿洞搭档、局域网双人联机与通用递归合成**：矿洞跟随自动护卫、补插火把、刷怪笼保护插火把与去重邀请、越界 `/tpa` 汇合；栅栏外喂养牛羊防卡圈；局域网双人联机按点单人/施工发起人与语音会话独立隔离；通用配方树递归合成并联动分类共享箱借料；持续工作模式攒满一整组自动汇报回家整理。
- **3D 近距离语音与按需第一人称视觉**：支持 Simple Voice Chat 2.6.27（默认按住 `V` 键说话、`J` 键打开语音菜单）。默认内置本地 Mori 动森语音（零密钥，面板免保存试听与热切换），内置 ASR 噪声与 Mori 回声过滤；玩家语音识别使用 MiMo。说「看看这个」可触发第一人称体素渲染与场景点评。结构化记忆分为永久地标、共同经历和情绪。
- **拟人化劳逸结合**：连续工作 1 小时且空闲时温馨提醒喝水护眼，自动保存建造进度、`/home` 后真·离线休息 10 分钟再上线恢复陪伴。

---

<details>
<summary><b>技术架构图、详细模块机制与目录结构</b></summary>

### 系统架构

```mermaid
flowchart TD
    Player["玩家 (Fabric 1.21.11 客户端)"] <--> Server["本地 Paper 1.21.11 私服<br/>GeminiVillageWand / EssentialsX / SkinsRestorer / ChestSort / BackpackPlus"]
    Server <--> Bot["GeminiCat Bot (Mineflayer 4.39 / Node.js)"]
    Bot --> Fast["0ms 快捷指令 & 安全自卫反射"]
    Bot -->|复杂规划 / 聊天 / 4min 自主巡检 / 15min 科普| Planner["慢规划层 (plannerBridge.js)"]
    Planner --> Primary["主引擎: agy CLI (gemini-helium-low) / pi-agy-acp"]
    Primary -.->|agy 内部回退后仍不可用| Backup["备用链: DeepSeek -> 智谱 GLM -> Gemini API -> MiMo -> 自定义 OpenAI -> 本地规则"]
    Bot <-->|127.0.0.1:8766 热控制| Panel["GeminiCat 桌面控制面板 (127.0.0.1:8780)<br/>3D 皮肤渲染 / 背包规划 / 备用 API / 版本检测 / 一键关服"]
```

### 进阶子系统技术细节

- **OP 随身装备库与 64 铁自动晋级（`opKitManager.js`）**：开启 `OP_SELF_KIT=true` 后自带基础工具/弓箭/钓竿并支持按需补发采集工具与战斗解网用剑，战斗自动按普通/Boss 档位补给力量 II 与附魔金苹果；个人装备均附带 `vanishing_curse` 与 `geminicat_personal` 标记（不爆装、不误存共享箱、不误丢）；共享箱与背包铁储量满 `IRON_UPGRADE_THRESHOLD=64` 自动解锁全套铁装备。
- **Simple Voice Chat 与可替换 TTS**：默认 `TTS_ENABLED=true`、`TTS_PROVIDER=mori_animalese`。旧配置保留原开关。在面板选择 Mori 会勾选播报开关，点「试听当前 TTS」即可在本机听到未保存的音色。点「保存 TTS 接口配置」后，在线 Bot 即时生效。也可选 `openai_compatible`、`http_custom` 或 `mimo`。
  - **按住 V 说话，松开结束，按 J 打开语音菜单**。`setup.ps1` 默认启用按键说话（PTT）和降噪。若 V 或 J 已被其他普通按键占用，脚本会提示并跳过语音配置。先在游戏控制设置中解决冲突，再退出游戏运行 `node bot/scripts/setup_voicechat.mjs "<游戏目录>"`。启用 HMCL 版本隔离时，游戏目录选 `.minecraft/versions/1.21.11-Fabric`。
  - 猫猫播报期间及结束后默认 1.4 秒内仍接收 V 输入，按音量变化和转写内容过滤回放。短句「来」「停」也有效。喊「停」「回家」「救命」可打断播报。普通发言默认不掐断播放，设 `VOICE_BARGE_IN_ENABLED=true` 后，普通有效转写也可以打断。
  - 游戏内需开启 3D 近距离语音（`VOICE_ENABLED=true`），确认面板显示 UDP 已连接，玩家安装并连接 Simple Voice Chat，靠近猫猫后点「游戏内试播」。语音采用 AES-128-GCM 加密和 48 kHz 单声道 Opus，每帧 20 ms。猫猫默认能听到 20 格内的玩家，低语限 8 格。
- **通用递归合成（`recursiveCraft.js`）**：自动展开 Minecraft 1.21.11 配方树递归补齐中间产物，缺工作台自动寻找或临时放置，并分批从共享箱借料。
- **三分结构化记忆 & 按需视觉（`structuredMemory.js` + `visionVlm.js`）**：`data/structured_memory.json` 分别持久化永久地标册、最近 40 条共同经历与 15 分钟自然回落的情绪状态；按需触发纯 JS 3D DDA 异步光线投射渲染 640×360 PNG 到 `data/last_vision.png`（原子落盘）并交由 VLM 点评。
- **1.21.11 回归向导（`guide121.js`）**：按发育阶段科普收纳袋、盾牌、营火、烟熏炉/高炉、避雷针、考古刷、狼铠、望远镜、自动合成器、试炼密室、苍白花园、快乐恶魂等，材料足够时现场合成送礼。

### 目录结构

```text
mc-geminicat-companion/
├── AGENTS.md                 # AI Agent 全自动一键部署手册与 PR 协作防退化规范
├── STAGE2_COMBAT.md          # 天然矿洞、困难模式全场景/Boss 战与战斗脱困实测记录
├── 0_GeminiCat控制面板.bat    # 开箱即用的桌面控制面板快捷启动入口
├── 4_一键更新.bat             # 一键安全停服、拉取最新代码并同步皮肤/插件的快捷入口
├── assets/cpm/               # 双 3D 立体猫娘 CPM 工程（星空和服 & 设定星空裙）、贴图与四视角预览图
├── assets/skins/             # 紫发猫娘原版 64x64 Slim 皮肤与预览图
├── bot/src/
│   ├── index.js              # 主循环、4 分钟自主巡检/长任务复盘、持续工作、避险续做、聊行解耦与本地控制桥
│   ├── bodyLanguage.js       # 0ms 本地肢体语言（眼神追踪/闲置张望/12m 蹲起冷却/点头摇头/出货蹦跳）
│   ├── elytraFlight.js       # 鞘翅起飞/滑翔/烟花加速控制、中止复查与飞行期零摔落保护
│   ├── eventChatter.js       # 本地事件驱动轻度搭话（掉血/阵亡/雷雨/日落天亮，冷却+概率+限流）
│   ├── gliding.js            # 实体滑翔态统一判定（供鞘翅控制与危险坠落检测共用）
│   ├── plannerBridge.js      # agy / pi-agy-acp 主引擎 + DeepSeek/GLM/Gemini/MiMo/Custom 回退链（1～5 步与复盘字段解析）
│   ├── planReview.js         # 长任务自主复盘权重（0.6/0.8/follow 保护）、替换判定与换任务可爱播报
│   ├── playerTarget.js       # 跨玩家列表与附近实体统一目标解析（防同步延迟误判）
│   ├── macros.js             # 砍树挖矿、烧矿、分类存取箱、带维度校验的设家/回家、平滑跟随与混战护卫宏
│   ├── chores.js             # 钓鱼(1.21 Data Components 稀有检测)、种田收割补种、护栏外繁殖与安全整地
│   ├── companionSafety.js    # 矿洞跟随威胁判定、刷怪笼保护与越界汇合安全辅助
│   ├── baseState.js          # 基地 /sethome、分类共享箱库存、64 铁解锁与离线战果持久化
│   ├── guide121.js           # 1.21.11 新玩法与可合成送礼道具知识库
│   ├── contextManager.js     # 三明治覆写式上下文 + 准星指向提示 + 近期结果防复读 + 环境硬约束
│   ├── snapshot.js           # 环境快照、露天水域/成熟作物探测与主人准星射线探测
│   ├── millenaireBuilder.js  # 千年村庄 41 套蓝图与自定义 .nbt/.schem 施工管理器（含巴黎圣母院保护）
│   ├── millenaireFoods.js    # 千年村庄特色菜肴与酒类主动投喂（自动 TP->5秒->/back）
│   ├── millenaireGear.js     # 千年村庄 49 件文化装备与 7 套 3D 盔甲管理
│   ├── millenaireItemTag.js  # 千年村庄特色物品标签解析与识别工具
│   ├── moriAnimalese.js      # 内置 MIT 净室 Mori 动森语音合成器（48kHz Int16 PCM）
│   ├── moriAnimaleseDict.js  # Mori 动森语音拼音与音素映射词典
│   ├── mimoSpeech.js         # 小米 MiMo ASR 语音识别与多模态/Mia TTS 底层模块
│   ├── ttsProvider.js        # 可替换 TTS 语音合成抽象层（默认 Mori，支持 OpenAI/HTTP/MiMo 热切）
│   ├── miningPartner.js      # 矿洞跟随搭档（低光插火把、刷怪笼保护邀请、主动护卫与越界汇合）
│   ├── netherSurvival.js     # 下界安全探索（金装防猪灵、掉岩浆 OP 自动抗火、安全回程）
│   ├── opKitManager.js       # OP 随身装备保护与满 64 铁自动晋级全套铁装备
│   ├── recursiveCraft.js     # 通用配方树递归合成与工作台协同
│   ├── restScheduler.js      # 拟人化 1 小时工作 -> 10 分钟回家离线休息调度器
│   ├── structuredMemory.js   # 三分仓记忆（永久地标 / 40条共同经历 / 情绪语气衰减）
│   ├── tacticalCombat.js     # 困难模式群战与 Boss 战 AI（MLG 落地水、用剑解网、风弹人/幻翼/女巫/凋灵/末影龙/监守者）
│   ├── threatScore.js        # 纯 Node.js 本地同步威胁评分（替代旧版 Python 门控，零网络/异步等待）
│   ├── visionVlm.js          # 按需纯 JS 3D DDA 第一人称渲染 + VLM 视觉点评
│   └── voiceChatClient.js    # Simple Voice Chat 2.6.27 UDP AES-128-GCM 音频收发、3D 门限、回放包络/回声防护与打断
├── bot/scripts/
│   ├── cpm_outfit.py                    # 共享离线 CPM 3D 皮肤编码器、UV 去重图集与四视角光栅化渲染器
│   ├── build_cpm_catgirl_assets.py      # 生成 3D 星空和服 CPM 模型与四视角光栅化预览图
│   ├── build_cpm_starry_dress.py        # 离线生成 3D 设定星空裙 CPM 模型、.b64 与四视角光栅化预览图
│   ├── build_cpm_winter_cloak.py        # 离线生成 3D 冬日雪绒红斗篷 CPM 模型、.b64 与四视角光栅化预览图
│   ├── setup_cpm.py                     # 自动拉取/校验客户端与服务端 CPM 模组
│   ├── build_millenaire_resourcepack.py # 自动从 millenaire.org 生成 1.21.11 千年方块与美食资源包
│   ├── setup_shaders.py                 # 一键从 Modrinth 拉取 Iris/Sodium + Complementary Unbound/BSL 预设
│   ├── setup_voicechat.mjs              # 自动配置客户端 Simple Voice Chat 按键说话（V/J）与降噪
│   ├── verify_all_systems.mjs           # 端到端与离线全量校验套件
│   └── verify_legacy_update.mjs         # 旧版更新器跨版本直升回归校验脚本
├── paper_plugin_wand/        # Paper 1.21.11 插件源码（权杖/全息/分批拆除/防爆/隐藏护甲/奇观保护/野外万神殿/本机自动OP）
├── gatekeeper/
│   ├── README.md             # 旧版更新器首跳兼容说明
│   └── requirements.txt      # 仅兼容旧版更新器，保持与 1853d77 字节一致，勿安装
├── panel/
│   ├── server.js             # 控制面板零依赖本地后端 (127.0.0.1:8780，含 SSE /api/events 实时推送)
│   └── public/index.html     # 互动 3D 皮肤渲染 + 18 套表情面板 + Mori 试听 + 背包/计划/备用 API UI
├── setup.ps1                 # 一键环境初始化与快捷脚本生成
├── launch_everything.ps1     # 一键顺序拉起 Paper 私服 + Bot
├── stop_everything.ps1       # 通过 RCON save-all + stop 安全存档关闭全部服务
├── update.ps1                # 一键安全停服、快进更新 main、同步 CPM 皮肤与按需重编插件脚本
├── launch_panel.ps1          # 独立桌面应用窗口启动脚本
├── start_all.ps1             # 一键拉起 Bot
├── .env.example              # 配置模板（不含任何真实密钥）
├── THIRD_PARTY_NOTICES.md    # 第三方版权声明与致谢（Millénaire / 狐梦伴岁）
└── LICENSE                   # MIT License（仅适用于本项目原创代码与原创内容）
```

</details>

---

## 合规与安全说明

- 本项目仅调用官方未修改的本地 `agy` CLI 接口（符合 `antigravity.google/terms` 第 6 节关于单人自用 `agy -p` / `agy acp` 的使用边界），**绝不提取、转发或共享任何 OAuth 凭证**，并内置离线留守上限与多路官方 API 备用回退。
- `.env`、`data/`、`paper_server_1.21.11/` 与 `开玩点这里/` 已加入 `.gitignore`，请勿将个人 API Key 或私服配置提交到公共仓库。

---

## 开源协议与致谢

- **本项目原创代码协议**：本项目自行编写的全部源码（Bot、Web 控制面板、Paper 插件 Java 源码、脚本与原创蓝图 `geminicat_warehouse` 等）基于 [MIT License](LICENSE) 开源，欢迎自由定制属于你的 Minecraft AI 伙伴！
- **第三方资产协议边界**：仓库内引用的第三方模组/社区衍生数据**不受上述 MIT 协议覆盖**，其版权归各自原作者所有，完整声明详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- **千年村庄（Millénaire）致谢**：本项目的村庄建筑蓝图、巴黎圣母院奇观、万神殿（Panthéon）与先贤名录（Hall of Fame）、文化建筑/美食/装备体系以及玩家本机按需生成的复古材质资源包均源自并致敬经典 Minecraft 模组 **Millénaire**（原作者 **Kinniken** 及历代文化与社区贡献者，官网：[https://millenaire.org/](https://millenaire.org/)）。相关建筑蓝图、文化设定、先贤名录与贴图版权归 **Kinniken & Millénaire Contributors（All Rights Reserved）** 所有，仅供非商业个人游玩与学习；如版权方有任何异议或要求，本项目将第一时间移除仓库内蓝图数据或改为全本地按需拉取。
- **3D 猫娘模型开源致谢**：项目内置的三套 3D CPM 猫娘模型（冬日雪绒红斗篷 & 设定星空裙 & 星空和服）的骨骼拓扑与手绘像素质感参考改编自车万女仆开源资源包《狐梦伴岁》——[B站原视频 BV1ax1XzNEHV](https://www.bilibili.com/video/BV1ax1XzNEHV)，特此感谢原作者的开源分享。
