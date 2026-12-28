# AGENTS.md — AI Agent 全自动一键部署指南（MC GeminiCat Companion）

> **给接手部署的 AI Coding Agent（Antigravity / Claude Code / Codex / Cursor 等）**：
> 当用户要求你“自动部署本项目”时，你的最终交付目标**不是**只跑完 `npm install`，而是要帮用户把**本地 Paper 1.21.11 私服 + 便携 Java 21 + 服务端插件（含编译 `GeminiVillageWand.jar`）+ HMCL 启动器 + 8 个 Fabric 1.21.11 Mod（含 Iris 光影引擎）+ 预调优光影包（Complementary Unbound + BSL）+ 千年村庄资源包 + 紫发猫娘三套 3D 立体皮肤（CPM：冬日雪绒红斗篷 & 设定星空裙 & 星空和服）+ 原版 2D 皮肤回退 + 18 套互动表情 + 内置 Mori 动森默认语音（Simple Voice Chat 按 V 说话）+ 纯生存战术群战/矿洞搭档/下界/鞘翅/劳逸结合系统 + GeminiCat Bot + 3D 桌面控制面板**全部配好，并在项目目录下生成一个干净的 **`开玩点这里/`** 文件夹（`setup.ps1` 已自动生成其中的快捷 `.bat`，仓库根目录也自带 `0_GeminiCat控制面板.bat` 与 `4_一键更新.bat`），让用户最终只需按编号双击即可开玩！

---

## 安装入口和版本

优先直接克隆仓库按本手册部署，不要求下载 ZIP。若玩家指定 Release，先在全新的克隆中将本地 main 指向该标签的提交，核对 SHA 并保留 origin/main 上游。不要重置已有安装。首次使用请先确认 [Minecraft EULA](https://aka.ms/MinecraftEULA)。`setup.ps1` 本身仅准备 Bot、面板、可选客户端资源和快捷方式，不会装好整套私服和客户端。Windows 引导 ZIP 是已有客户端玩家的备用方案，范围见 README。

已有安装使用 `4_一键更新.bat` 或 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\update.ps1`。不要先手动 pull 或覆盖 .env。新进程从原始基线部署并执行 `updates/migrations/` 下按序编号的幂等脚本。新增迁移使用三位递增编号，失败必须 throw，成功才写入完成标记。已发布脚本保留原名和语义。按旧到新追加 `updates/notices.json`，每版使用唯一 id、important 和六行 lines。旧脚本首次直升不运行新脚本，需兼容新版首次启动，面板通过本地 Git 快进历史提示公告。

## 0. 部署前先向用户确认 3 个简短问题（一次问完）

1. **你的 Minecraft 游戏 ID**（用于 `.env` 的 `OWNER_USERNAME`、自动 `/tpa` 汇合与 OP 权限；若用户暂不填可先留空）。
2. **慢规划层后端偏好**：
   - 默认推荐：官方 `agy` CLI（`gemini-helium-low`，零 API 费用；需本机已登录 `agy`）；
   - 或填写一路备用/主力 API（DeepSeek / 智谱 GLM / Google Gemini / 小米 MiMo / 本地 Ollama / 自定义 OpenAI 兼容 API），也可部署完再在 **控制面板** 里填写。
3. **本机是否使用 HTTP 代理**（例如 Windows 常见的 `http://127.0.0.1:7890`，用于加速下载 Paper、Java 21、资源包与 Modrinth Mod）。

---

## 1. 目标交付目录结构

在当前仓库根目录（记为 `$REPO_ROOT`）下，最终应落位出以下结构（`paper_server_1.21.11/` 与 `开玩点这里/` 已加入 `.gitignore`，不会污染 Git）：

```text
$REPO_ROOT/
├── 0_GeminiCat控制面板.bat            # 仓库根目录开箱即用桌面控制面板快捷方式
├── 4_一键更新.bat                     # 仓库根目录一键安全更新快捷方式
├── 开玩点这里/                        # 用户日常唯一需要打开的文件夹（setup.ps1 自动生成 .bat）
│   ├── 0_GeminiCat控制面板.bat        # 打开独立桌面窗口版控制面板 (127.0.0.1:8780)
│   ├── 1_启动私服与猫猫Bot.bat        # 一键按顺序启动 Paper + GeminiCat Bot
│   ├── 2_HMCL-<ver>.exe              # 官方最新便携版 HMCL 启动器
│   ├── 3_一键关闭全部.bat             # 通过 RCON save-all + stop 安全存档关服并关闭全部服务
│   ├── 4_一键更新.bat                 # 一键安全停服并快进更新到最新版本（含 CPM 同步与按需重编插件）
│   ├── hmcl.json                     # 预配置便携 Java 21 + 6GB 内存 + BMCLAPI 国内镜像
│   ├── 开玩说明.txt                   # 极简开玩与 0ms 快捷指令速查卡
│   └── .minecraft/
│       ├── servers.dat               # 预设好 127.0.0.1「GeminiCat 猫猫陪伴私服」
│       ├── mods/                     # 已校验完整的 Fabric 1.21.11 客户端 Mod（含 Sodium + Iris + 可选 CustomPlayerModels）
│       ├── config/iris.properties    # 预激活 Complementary Unbound 光影配置
│       ├── resourcepacks/            # Millenaire_Heritage_1.21.11.zip（36 特色方块 + 20 美食贴图）
│       └── shaderpacks/              # ComplementaryUnbound_*.zip（+流畅预设 .txt）与 BSL_*.zip 备用
├── paper_server_1.21.11/             # 本地 Paper 1.21.11 私服（与系统 Java 隔离）
│   ├── jre21/                        # 便携版 Adoptium OpenJDK 21 JDK（含 javac/jar）
│   ├── paper-1.21.11.jar             # Paper 1.21.11 最新 STABLE 构建
│   ├── eula.txt                      # eula=true（请先告知用户并确认同意 Minecraft EULA）
│   ├── server.properties             # online-mode=false, 127.0.0.1, RCON 本地关服等
│   ├── permissions.yml               # 默认开放 Essentials tpa/home/back/trash 与 chestsort
│   ├── start_paper_server.ps1        # 自动调用便携 Java 21 (-Xms2G -Xmx4G) 与本机代理
│   └── plugins/                      # EssentialsX, SkinsRestorer, ChestSort, BackpackPlus, GeminiVillageWand.jar (+ 可选 CustomPlayerModels 插件 & voicechat-bukkit-2.6.27.jar)
└── (仓库自带的 bot/, gatekeeper/, panel/, paper_plugin_wand/, setup.ps1, .env ...)
```

---

## 2. 分步全自动部署流程（含所有已验证坑点）

### 步骤 1：Bot 环境初始化
1. **Bot 依赖**：检查 Node.js `>= 22.19`（推荐 `v24+`），在 `bot/` 下执行 `npm install`（确保 `mineflayer` `>= 4.39.0` 原生支持 `1.21.11`）。
2. **兼容旧版更新器**。保持 `gatekeeper/requirements.txt` 与 `1853d77` 逐字节相同。不要安装这些包、启动旧服务或代玩家清理旧环境。仅在玩家点击面板并确认独占后，允许内置清理流程处理已核实且停用的组件。Python 仅供可选的客户端资源工具使用。
3. **生成 `.env`**：从 `.env.example` 复制生成 `.env`，填入用户的 `OWNER_USERNAME`、代理与主/备用规划引擎配置；若用户选 `agy` 且本机未安装，引导安装官方 Antigravity CLI（`irm https://antigravity.google/cli/install.ps1 | iex`）并完成一次登录。

4. **校验 agy**。在实际运行账户下用 `agy models` 列举可用 ID，无需为探测发推理。仅新装且未指定时使用 `gemini-helium-low`，不替换已有模型。玩家可在面板手填模型、测试和选择备用偏好。`AGY_FALLBACK_MODELS=auto` 只自动选择其他 Gemini Low，`off` 关闭内部回退。不要改写独立 API 的模型名或备用顺序。

### 步骤 2：搭建本地 Paper 1.21.11 私服 + 便携 Java 21 + 服务端插件（含 `GeminiVillageWand.jar`）
1. **下载便携版 OpenJDK 21 JDK**（不改动用户系统 Java，使用 `image_type=jdk` 以便自带 `javac`/`jar` 编译 `GeminiVillageWand.jar`）：
   - API：`https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jdk&os=windows`
   - 解压到 `paper_server_1.21.11/jre21/`（`build_plugin.ps1` 会自动探测该目录下的 `javac.exe` 与 `jar.exe`）。
2. **下载 Paper 1.21.11 最新稳定版**（注意：PaperMC v2 API 已下线，**必须使用 Fill v3 API**）：
   - API：`https://fill.papermc.io/v3/projects/paper/versions/1.21.11/builds`
   - 取 `builds[0].downloads['server:default'].url` 下载保存为 `paper_server_1.21.11/paper-1.21.11.jar`。
3. **部署服务端插件到 `paper_server_1.21.11/plugins/`（每个 Jar 下载后务必校验 ZIP 完整性！）**：
   - `EssentialsX`：从 GitHub Releases `https://api.github.com/repos/EssentialsX/Essentials/releases/latest` 获取 `EssentialsX-<ver>.jar`（主包，~4.8MB）。
   - `SkinsRestorer`：Modrinth API `slug=skinsrestorer&loaders=["paper"]`。
   - `ChestSort`：Modrinth / Spigot 兼容 1.21 的版本（或搜 Modrinth `chestsort` / `chest-sort`）。
   - `BackpackPlus`：Modrinth 项目 `backpack-plus`（ID `lDAFcnRN`，注意连字符）（`loaders=["paper"]`）。
   - **`GeminiVillageWand.jar`（仓库内置源码编译部署）**：在 Paper 首次生成 `libraries/` 目录后，执行：
     ```powershell
     powershell -ExecutionPolicy Bypass -File paper_plugin_wand/build_plugin.ps1
     ```
     自动将 `paper_plugin_wand/` 编译输出到 `paper_server_1.21.11/plugins/GeminiVillageWand.jar`。该插件除营造权杖、41 套建筑、巴黎圣母院奇观保护、野外万神殿（`/millpantheon`）、防爆驱离苦力怕、7 文化 56 套数据驱动商铺补货、**三套 CPM 皮肤热切（`/geminicat_skin`）、视觉隐藏 Bot 护甲（`/geminicat_hidearmor`）**及 **18 套头顶表情气泡/粒子/CPM 骨骼动画联动（`/geminicat_emote` 自动桥接 `/cpm animate`）**外，还会在**本机回环私服玩家及 `GeminiCat` 进服时自动授予 OP 与执行 `/tpauto <player> on`**（由 `autoOpLocalPlayers=true` 控制，可通过 `/millprotect autoop <on|off>` 开关），并在开服时自动执行 `minecraft:gamerule minecraft:players_sleeping_percentage 1`（同时通过 `TimeSkipEvent` 与 `setSleepingIgnored` 防止有人类玩家在线且未睡觉时被 Bot 误跳夜）。
   - **可选 `voicechat-bukkit-2.6.27.jar`**：如需 3D 近距离语音，从 Modrinth 下载 Simple Voice Chat Paper 服务端 `voicechat-bukkit-2.6.27.jar` 放入 `plugins/`。
4. **写入关键服务端配置**：
   - `eula.txt`：`eula=true`
   - `server.properties`：
     - `server-ip=127.0.0.1`、`server-port=25565`
     - `online-mode=false`、`enforce-secure-profile=false`（允许大号正版 + Bot 离线模式同服聊天）
     - `spawn-protection=0`（防止出生点附近无法挖方块）
     - `enable-rcon=true`、`rcon.port=25575`、`rcon.password=mc_local_stop_2026`（仅绑定 127.0.0.1，供一键安全关服发送 `save-all` + `stop`）
   - `permissions.yml`：写好 `companion.default`（`default: true`），授予 `essentials.tpa/tpahere/tpaccept/tpdeny/home/sethome/delhome/back/back.ondeath/disposal/trash` 与 `chestsort.use`。
   - `start_paper_server.ps1`：自动定位 `jre21\...\java.exe`，使用 `-Xms2G -Xmx4G -XX:+UseG1GC` 启动，并在检测到本地代理端口开放时附带 `-Dhttp.proxyHost=... -Dhttps.proxyHost=...` 以便 SkinsRestorer 联网。
5. **首次启动私服生成配置并自动完成核心调优**：
   - 启动一次 Paper（首次会自动拉取 Mojang 1.21.11 并生成 `libraries/`、`plugins/Essentials/config.yml` 与 `plugins/SkinsRestorer/`），随后即可运行 `paper_plugin_wand/build_plugin.ps1` 编译部署 `GeminiVillageWand.jar`。
   - `GeminiVillageWand.jar` 已在开服后自动执行 **`gamerule minecraft:players_sleeping_percentage 1`**（⚠️ **1.21.11 已改为 snake_case**，旧版 camelCase 会报 `Incorrect argument`！确保单人躺床即可立刻跳夜，且玩家在线醒着时 Bot 不会误跳夜），并会在本机私服进服时自动授予 OP 与 `tpauto on`；若需手动提前通过 RCON 预设，可执行：
     - `gamerule minecraft:players_sleeping_percentage 1`
     - 若用户提供了游戏 ID：`op <OWNER_USERNAME>`、`op GeminiCat`、`tpauto <OWNER_USERNAME> on`、`tpauto GeminiCat on`。
   - 修改生成的 `plugins/Essentials/config.yml`：
     - `use-bukkit-permissions: false`
     - `register-back-in-listener: true`
     - `teleport-cooldown: 0`、`teleport-delay: 0`
     - 确保 `player-commands` 包含 `home`、`sethome`、`disposal`、`tpa`、`tpahere`、`tpaccept`、`back`。
6. **预装紫发猫娘 Slim 皮肤到 SkinsRestorer v15**：
   - `GeminiCat` 的离线 UUID 固定为 `946ae532-3530-37fa-81b5-6594ea00ba58`（如改名可用 `UUIDv3("OfflinePlayer:" + username)` 计算）。
   - 从 MineSkin API `https://api.mineskin.org/get/uuid/68ed99ac63d44c69ae05c31d4aad3c5d` 拉取官方签名 `data.texture.value` 与 `data.texture.signature`（紫发猫娘 Slim 原图已预上传）。
   - 写入 `plugins/SkinsRestorer/skins/geminicat.customskin`：
     ```json
     {"skinName":"geminicat","value":"<value>","signature":"<signature>","dataVersion":1}
     ```
   - 写入 `plugins/SkinsRestorer/players/946ae532-3530-37fa-81b5-6594ea00ba58.player`：
     ```json
     {"uniqueId":"946ae532-3530-37fa-81b5-6594ea00ba58","skinIdentifier":{"identifier":"geminicat","skinVariant":"SLIM","type":"CUSTOM"},"offlineModeWarningDismissed":true,"history":[],"favourites":[],"dataVersion":1}
     ```
   - 删除可能误拉到的同名正版缓存 `cache/GeminiCat.mojangcache`。

### 步骤 3：打造「开玩点这里」极简启动中心 + HMCL + 8 个 Fabric 1.21.11 Mod + 一键光影配置
1. 创建 `$REPO_ROOT/开玩点这里/`、`.minecraft/mods/`。
2. **下载官方最新便携版 HMCL**：
   - 查询 `https://hmcl.huangyuhui.net/api/update_link?channel=stable` 获取版本号 `<ver>`，下载 `https://hmcl.glavo.site/download/HMCL-<ver>.exe` 为 `开玩点这里/2_HMCL-<ver>.exe`。若更新接口不可用，可从 [HMCL 官方 Releases](https://github.com/HMCL-dev/HMCL/releases) 获取稳定版，并核对附件 SHA-256。
3. **预配置 `开玩点这里/hmcl.json`**：
   - 指向当前目录 `.minecraft`、`downloadType: "bmclapi"`、`java: "Custom"` + `javaDir: "<绝对路径到 jre21\\...\\java.exe>"`、`maxMemory: 6144`、`gameDirType: 0`。
4. **从 Modrinth 下载并校验全部 8 个 Fabric 1.21.11 客户端 Mod**（`loaders=["fabric"]&game_versions=["1.21.11"]`，每个必须做 ZIP 完整性检查！）：
   - `fabric-api`、`fabric-language-kotlin`、`sodium`、`iris`、`xaeros-minimap`、`xaeros-world-map`、`libipn`、`inventory-profiles-next`
   - 放入 `开玩点这里/.minecraft/mods/`（其中 `sodium` + `iris` 也可直接由下方第 7 步脚本自动拉取校验）。
   - **提示用户**：如果 HMCL 安装 `1.21.11-Fabric` 时启用了版本隔离，需把 `mods/*.jar`、`servers.dat`、`resourcepacks/`、`shaderpacks/` 与 `config/iris.properties` 同步到 `.minecraft/versions/1.21.11-Fabric/`（或在用户装完版本后重跑一次 `setup_shaders.py` 自动同步）。
5. **生成预设 `servers.dat`**（标准 Minecraft NBT 格式，内置 `GeminiCat 猫猫陪伴私服 (127.0.0.1)`）。
6. **自动构建千年村庄特色方块与美食客户端资源包（`Millenaire_Heritage_1.21.11.zip`）**：
   - 无需任何本地整合包压缩包，直接运行：
     ```powershell
     python bot\scripts\build_millenaire_resourcepack.py --download --no-update-registry
     ```
   - 脚本会自动从千年村庄官网（`https://www.millenaire.org/`）拉取官方 `millenaire-9.x.jar` 并在本地生成 ~110KB 的 `开玩点这里/.minecraft/resourcepacks/Millenaire_Heritage_1.21.11.zip`（覆盖全部 36 个特色建筑方块与 20 道村庄美食贴图，避免墙面显示原版音符盒或美食显示紫黑块）。若 HMCL 启用了版本隔离，请同步复制一份到 `.minecraft/versions/1.21.11-Fabric/resourcepacks/`，并在游戏「选项 → 资源包」中启用（或在 `options.txt` 的 `resourcePacks` 中加入 `"file/Millenaire_Heritage_1.21.11.zip"`）。
7. **一键下载与配置客户端光影（Iris + Complementary Unbound 实机流畅预设 + BSL 备用）**：
   - 直接运行仓库内置脚本（仅用 Python 标准库，自动查询 Modrinth 官方 API 下载并做 ZIP 完整性校验，同时自动适配 HMCL 版本隔离目录）：
     ```powershell
     python bot\scripts\setup_shaders.py
     ```
     （如有代理则追加 `--proxy http://127.0.0.1:7890`；仅需单光影可加 `--no-bsl`；核显/低配机器不想开光影可在游戏内按 **`K`** 一键关闭，或在 `setup.ps1` 时传 `-SkipShaders`。）
   - **脚本会自动完成以下 4 件事**：
     1. 从 Modrinth 下载校验 Fabric 1.21.11 对应版本的 **Sodium**（`https://modrinth.com/mod/sodium`）与 **Iris Shaders**（`https://modrinth.com/mod/iris`）到 `mods/`（若目录内已有可用版本则保留不重复下载）。
     2. 从 Modrinth 下载校验主光影 **Complementary Shaders - Unbound**（`https://modrinth.com/shader/complementary-unbound`，实测稳定版 `r5.9.3` 及 `1.21.11` 最新版均兼容）与备用光影 **BSL Shaders**（`https://modrinth.com/shader/bsl-shaders`，实测稳定版 `v10.1.8` 及 `1.21.11` 最新版均兼容）到 `shaderpacks/`。
     3. 写入 `config/iris.properties` 自动启用光影（`enableShaders=true`、`maxShadowRenderDistance=16`、`colorSpace=SRGB`、`shaderPack=ComplementaryUnbound_<ver>.zip`）。
     4. 写入同款实机流畅预设 `shaderpacks/ComplementaryUnbound_<ver>.zip.txt`：
        - `shadowDistance=128.0`（8 区块实时阴影，兼顾流畅与光柱无漏光）
        - `ENTITY_SHADOW=-1`（关闭实体阴影，村庄/生物较多时可省 30%~50% FPS）
        - `BLOCK_REFLECT_QUALITY=1`（低档方块反射，保留日月高光）
        - `LIGHTSHAFT_QUALI_DEFINE=1`（低档丁达尔体积光柱）
        - `GENERATED_NORMALS=true`（自动法线贴图，让原版与千年村庄建筑方块拥有立体微凹凸质感）
   - 交付时告知用户快捷键：进游戏按 **`K`** 随时一键开/关光影，按 **`O`** 打开 Iris 光影菜单切换 Complementary / BSL 或微调画质。
8. **部署三套 3D 立体猫娘皮肤（CustomPlayerModels / CPM，可选但强烈推荐）**：
   - 运行内置脚本一键从 Modrinth 拉取 Fabric 1.21.11 客户端 CPM Mod（到 `开玩点这里/.minecraft/mods/`）与 Paper 服务端 CPM 插件（自动识别 `paper_server_1.21.11/plugins/`）：
     ```powershell
     python bot\scripts\setup_cpm.py
     ```
     （如有代理追加 `--proxy http://127.0.0.1:7890`；若 HMCL 启用了版本隔离，同步复制 CPM 客户端 Mod 到 `.minecraft/versions/1.21.11-Fabric/mods/`。）
   - 仓库 `assets/cpm/` 已内置三套基于开源资源包 [车万女仆·狐梦伴岁 (BV1ax1XzNEHV)](https://www.bilibili.com/video/BV1ax1XzNEHV) 专业拓扑定制的 3D 模型与服务端 `.b64` 资产（均含 19 组动画：待机 + 18 套移植自 FoxDream / 酒狐的互动表情，且已将左右臂轨道重映射到原版根骨骼确保手持物随动，**无需安装车万女仆 Mod**）：
     - `assets/cpm/gemini_cat_winter_cloak.cpmproject`：**3D 冬日雪绒红斗篷猫娘**（`winter_cloak`，585 节点）
     - `assets/cpm/gemini_cat_starry_dress.cpmproject`：**3D 设定星空裙猫娘**（`starry_dress`，502 节点）
     - `assets/cpm/gemini_cat_model.cpmproject`：**3D 星空和服猫娘**（`kimono`，594 节点）
   - **⚠️ 3D 预览图渲染规范（严禁手写简易 `.cpmproject` 渲染器）**：若后续调整三套 3D 皮肤的袖口、部件或贴图，**必须**通过仓库内置脚本（`bot/scripts/build_cpm_winter_cloak.py`、`bot/scripts/build_cpm_starry_dress.py`、`bot/scripts/build_cpm_catgirl_assets.py` 及公共管线 `bot/scripts/cpm_outfit.py`）和内置高精度逐像素 UV Z-buffer 光栅化器重新生成 `gemini_cat_winter_cloak_preview.png`、`gemini_cat_starry_dress_preview.png` 与 `gemini_cat_cpm_preview.png`（仅刷新三套动画可运行 `python bot/scripts/build_cpm_catgirl_assets.py --refresh-animations`）；切勿从 `.cpmproject` 自写简陋投影脚本重绘预览图，以免出现 `mirror`/UV/透明通道错乱穿帮。
   - 控制面板左侧卡片已支持 **3D 冬日雪绒红斗篷 / 3D 设定星空裙 / 3D 星空和服 / 原版 2D 皮肤** 一键四态切换（也支持游戏内聊天换装与 `/geminicat_skin <bot> <variant>` 热切，持久化到 `.env` 的 `CPM_SKIN_VARIANT`，切回原版时自动发 `/cpm setskin -r` 还原）及三套 `.cpmproject` 独立下载。
9. **在 `开玩点这里/` 生成 4 个一键 `.bat` 脚本与 `开玩说明.txt`**：
   - 注意：`setup.ps1` 会自动在 `开玩点这里/` 生成并刷新这 4 个 `.bat` 脚本（无 BOM UTF-8，双路径兼容 `..\` 与 `..\mc-gemini-companion\`），并调用 `bot/scripts/setup_voicechat.mjs` 为客户端默认配置按住 `V` 键说话（`J` 键语音菜单）与降噪；仓库根目录也自带 `0_GeminiCat控制面板.bat` 与 `4_一键更新.bat`：
     - `0_GeminiCat控制面板.bat`：调用 `launch_panel.ps1`
     - `1_启动私服与猫猫Bot.bat`：调用 `launch_everything.ps1`
     - `3_一键关闭全部.bat`：调用 `stop_everything.ps1`
     - `4_一键更新.bat`：调用 `update.ps1`
   - `开玩说明.txt`：写清首次装 Fabric 1.21.11 的 2 步、光影快捷键（`K` 开关 / `O` 菜单）与全部 0ms 快捷指令。

---

## 3. 端到端实机验收标准（全部通过再交付用户）

1. **陪伴实测**。用旧版更新入口直升后验证无需旧服务即可启动。分别用 T、V 和面板发送闲聊和明确口令，检查正在进行的工作、危险应对、紧急停止及系统回执。
2. **控制面板实测**：`panel/server.js` 启动后，`GET http://127.0.0.1:8780/`、`GET /api/skin.png`、`GET /api/cpm_preview.png?variant=winter_cloak`、`GET /api/cpm_preview.png?variant=starry_dress`、`GET /api/cpm_preview.png?variant=kimono`、`GET /api/cpm_model.cpmproject?variant=winter_cloak`、`GET /api/cpm_model.cpmproject?variant=starry_dress`、`GET /api/cpm_model.cpmproject?variant=kimono`、`GET /api/dashboard` 全部 200。
3. **私服 + 猫猫冷启动实测**：
   - 服务端插件（含最新编译的 `GeminiVillageWand.jar` 及可选 CPM 插件）全部无报错启用；
   - 验证 `/geminicat_emote GeminiCat happy 45` 正常显示头顶气泡与粒子（装有 CPM 时同步触发 3D 表情动作）；
   - 确认下界安全守护（`netherSurvival.js`）、鞘翅飞行（`elytraFlight.js`）与拟人化 1 小时工作/10 分钟离线休息（`restScheduler.js`）模块正常加载无报错；
   - `GeminiCat` 以 `1.21.11` 协议成功入服，且 `bot.players['GeminiCat'].skinData` 为目标 Slim 皮肤；
   - `gamerule minecraft:players_sleeping_percentage` 确认为 `1`；
   - 运行 `stop_everything.ps1` 验证通过 RCON `save-all` + `stop` 优雅存档并退出（无残留 `java.exe` / `node.exe` 及旧版 `gatekeeper\server.py` 进程）。

---

### 部署与模型变更的专项验证

- 执行 `node bot/scripts/verify_release.mjs` 和 `node bot/scripts/verify_all_systems.mjs --skip-live-mimo`。模型夹具仅验证协议与行为，不能当作真实推理通过。
- 提交候选版后，在 PATH 放好 Git、JDK 21 和 PowerShell。将 `COMPANION_TEST_LIBRARIES` 指向已初始化的 Paper 1.21.11 的 libraries 目录，运行 `node bot/scripts/verify_legacy_update.mjs 1853d77` 和 `node bot/scripts/verify_legacy_update.mjs 4e42777`。仅临时裸库的 main 指向候选版，验证原版更新器、失败重试、自举及公告。
- 用 `python distribution/build.py <已核验的合并提交> <输出.zip>` 生成引导附件，在独立目录检查内容和实际安装、启动、更新。确认标签指向该合并提交，按需发布预发布版。

## 4. 安全与合规红线

- 严禁将 `.env`、`data/`、`models/`、`paper_server_1.21.11/`、`开玩点这里/` 提交到 Git。
- 仅使用官方未修改的 `agy` CLI（`agy -p` / `agy acp`）或用户自填的官方 API（DeepSeek / GLM / Gemini / 小米 MiMo / Ollama / 自定义 OpenAI 兼容 API）；严禁抓取、提取或中转任何 OAuth Token。

---

## 5. 代码审计、PR 协作与防体验退化规范（所有 AI Agent 必读）

本项目由多路 AI Coding Agent 协同维护。为避免“修一处边缘 Bug、顺手把正常游玩体验锁死”的返工（例如此前 #111/#112 回捞近距离施工、捧食与完工可见性，以及 #114 审核发现 `currentActivity()` 漏传 `{ includePlanning: false }` 导致在途聊天吞掉死亡 `/back` 恢复），所有参与代码审计、提 Issue 与开 PR 的 Agent 必须严格遵守以下规范：

1. **体验优先，禁止过度防御**：
   - 任何新增守卫、早退或拦截条件（尤其是 `currentActivity()`、定时器恢复守卫、前置校验）必须反推高频日常游玩路径。
   - 若守卫会在“玩家顺口聊一句天”“玩家站近看猫盖房”“猫刚阵亡玩家关心一句”等日常场景中静默吞掉续建、捡装备、送餐或跟随动作，一律视为体验退化，不得合入。
   - 在判断“Bot 是否正在干活”而非“是否在回复闲聊”时，调用 `currentActivity(...)` 必须显式传入 `{ includePlanning: false }`。
2. **优先级分级：只修真实停机/卡死/假忙/误中断，拒绝高成本极端兜底**：
   - 优先修复会导致 Bot 停机、假忙拒收指令、任务被误中断/截断或明显破坏观感的高频体验问题。
   - 触发条件极端、且修复需要新增常驻轮询/重型状态机/跨 Bot 与 Paper 插件重写协议的问题（如并发食物回执重写、Panel 8s 超时全链路异步化），直接标记 `wontfix` 跳过，不为了凑审计清单强加复杂度。
3. **本地双人私服红线不可越界**：
   - 严禁擅自给 OP、TPA、`/wand`/拆除或本地控制面板添加鉴权锁、CSRF 或 Origin 拦截（本地私服默认 `autoOpLocalPlayers=true`）。
   - `norman_notre_dame`（巴黎圣母院）不可拆除保护永远不可动摇。
4. **双方向回归测试后方可开 PR**：
   - 每新增一条拦截或守卫，必须在测试中同时覆盖“**该拦时能拦住**”和“**不该拦时正常放行**”两个方向，严禁只测拦截成功、不测正常流程被误杀。
   - 严禁未经主分支审核直接合并大跨度重构 PR；提 PR 前至少跑通相关文件的 `node --check` 与对应专项探针。
5. **以单人主玩家为核心，2P（第二名玩家）仅做防崩保底、禁止发散深挖**：
   - 本项目绝大多数用户都是**单人本地私服游玩**，出现 2P（第二名局域网玩家）本身属于极少见的附加场景。
   - 所有需求拆解、代码审计与优化**一律以单人主玩家体验为核心**：对 2P 只需保证「不崩溃、不永久卡死、不明显破坏主玩家正常游玩」即可，**严禁**围绕 2P 并发抢指令、双人同时触发自主任务、2P 准星/标点细节等低频边角持续发散、不断开新 Issue 或无休止返工。
6. **审核 BLOCKER 去水分标准（按真实玩家体感定级）**：
   - 只有满足以下任一条件才允许标为 `BLOCKER`：
     - 普通单人玩家正常游玩就会撞上的**崩溃、持续卡死、或核心功能直接不可用**；
     - 即使低频但后果不可逆的**损毁玩家建筑 / 丢失重要物资**。
   - 每条 `BLOCKER` 必须明确写出：**普通单人玩家如何触发、游戏里肉眼会看到什么、能否自行恢复、为何必须阻塞合并**；缺少真实玩家影响证据的偶发动作细节、冷门并发时序或 2P 边角一律降级为普通建议（不阻塞合并）。
7. **文档克制、README 洁净与面向玩家的「人话」规范**：
   - **`README.md` 主干只留核心信息**：主干仅保留项目定位、主线一键安装/更新入口、常用 0ms 快捷指令与高层次核心玩法概览。**严禁**每修一个小体验或新增一个小行为细节（例如持剑跟随收步距离、共享箱拆分/补给细则、内部冷却时长、底层 JSON 字段名 `planMode`/`priority`/`skipNextPlanning`、旧版迁移标记文件等）就往 `README.md` 主干新增小节或堆砌大段文字，不要把项目首页写成流水账更新日志或内部规格书。
   - **可选方案与技术实现一律收进 `<details>`**：备选安装方式、进阶参数、内部切换/迁移机制与目录结构如需留档，必须折叠进现有 `<details>` 区域，或仅记录在对应 PR / Issue 中，不得直接摊在 `README.md` 主干。
   - **README 与 GitHub Release 必须说人话**：按普通玩家视角写清楚“怎么装 / 怎么更 / 直观变化”，写明老玩家无需下载 Release 附件、直接双击 `4_一键更新.bat` 即可无损更新；禁止把内部测试夹具、隔离环境方法、40 位 commit 哈希核对流程或晦涩开发术语直接写给普通玩家（确需保留的校验信息统一收进底部 `<details>`）。
