# GeminiCat 三套 3D 立体猫娘皮肤（Customizable Player Models / CPM）

> **开源拓扑与参考出处**：以下三套 3D 立体猫娘模型均基于车万女仆开源资源包《狐梦伴岁》（`snow_fox_adult` 专业 Blockbench 骨骼拓扑与手绘像素质感）定制改造——[B站原视频 BV1ax1XzNEHV](https://www.bilibili.com/video/BV1ax1XzNEHV)。

## 包含的三套 3D 立体皮肤 + 原版 2D 回退

### 1. 方案 A：3D 星空和服猫娘 (`kimono`)
- `gemini_cat_model.cpmproject`：官方 CPM v1 工程文件（594 个自定义节点 + 19 组动画）。
- `gemini_cat_cpm_texture.png`：`256×256` 高清手绘贴图（蓝紫→粉紫渐变长发、右玫红/左琥珀金异色瞳、深靛蓝星空和服与纯白百褶围裙、紫色束腰蝴蝶结、纤细 5 节渐变猫尾 + 发光四芒星发卡）。
- `gemini_cat_cpm_preview.png`：逐像素 UV 光栅化四视角影棚预览图。

### 2. 方案 B：3D 设定星空裙猫娘 (`starry_dress`)
- `gemini_cat_starry_dress.cpmproject`：官方 CPM v1 工程文件（502 个自定义节点 + 19 组动画）。
- `gemini_cat_starry_dress_texture.png`：`256×256` 高清定制贴图（完整保留原案蓝紫→粉紫渐变长发、异色瞳、双侧小团子发髻、发光四芒星发卡与纤细 5 节渐变猫尾；服饰严格还原原案：**露脐星空深靛蓝挂脖短上衣 + 紫色交叉腰带 + 露肩分体宽袖 + 纯白百褶短裙 + 不对称深靛蓝金边星空罩裙 + 后侧双星空燕尾飘带与发光四芒星坠 + 右腿腿环 + 白色堆堆袜 + 幻彩厚底玛丽珍鞋**）。
- `gemini_cat_starry_dress_preview.png`：逐像素 UV 光栅化四视角影棚预览图。
- 在仓库根目录运行 `python bot/scripts/build_cpm_starry_dress.py`，可从现有星空裙工程离线重建工程、贴图、四视图和服务端模型。请保留工程作为构建输入。只有使用 `--from-foxdream` 从原始骨架重建时才需要解包的 FoxDream 资源。

### 3. 方案 C：3D 冬日雪绒红斗篷汉服裙 (`winter_cloak`)

![冬日红斗篷四视角预览](gemini_cat_winter_cloak_preview.png)

- [CPM 工程](gemini_cat_winter_cloak.cpmproject)沿用和服的头部、异色瞳、表情骨骼、发光星形发卡和五节猫尾。双侧编发配粉白垂带，雪绒围领下有两道金色盘扣。短肩披与前臂分离，后摆为猫尾留出开叉。
- [256×256 贴图](gemini_cat_winter_cloak_texture.png)含朱红织锦、金白梅花与海浪纹、青白玉珠、毛绒滚边和冬靴。工程共 585 个自定义节点，其中 456 个带网格。
- [服务端模型](gemini_cat_winter_cloak.b64)包含几何、贴图和 19 组动画。安装与更新时同步为 `winter_cloak.b64`，服内可用 `/geminicat_skin GeminiCat winter_cloak` 切换。
- 在仓库根目录运行 `python bot/scripts/build_cpm_winter_cloak.py` 可离线重建四份资产。需要 NumPy、Pillow 和仓库内的 `gemini_cat_model.cpmproject`。仅刷新三套动画可用 `python bot/scripts/build_cpm_catgirl_assets.py --refresh-animations`。
- 聊天说“换上冬日红斗篷”或“换回原版皮肤”即可在本次 Bot 进程中切换。下次启动的默认款式由控制面板保存。

### 4. 原版 2D 皮肤回退 (`vanilla`)
- 随时可在控制面板一键切回原版 2D Slim 猫娘皮肤，Bot 在线时会自动发送 `/cpm setskin -r <bot>` 立即还原。

## 控制面板四态切换
- 在控制面板左侧形象卡片中可直接点击 **🌸 3D 星空和服** / **✨ 3D 设定星空裙** / **❄️ 3D 冬日红斗篷** / **🐱 原版 2D 皮肤** 实时预览与切换，并提供三套 `.cpmproject` 的独立下载入口。
- 状态持久化写入 `.env` 中的 `CPM_SKIN_VARIANT=kimono|starry_dress|winter_cloak|vanilla`（同时同步 `CPM_3D_SKIN_ENABLED=true|false` 保持向后兼容）。
- 19 组 CPM 动作（站立待机 + 18 个表情/动作）均与服务端 `/geminicat_emote` 及 `/cpm animate` 指令名称保持 1-to-1 对齐。
