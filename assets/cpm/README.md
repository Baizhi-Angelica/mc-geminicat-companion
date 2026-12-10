# GeminiCat 精致纤细版全立体 3D 猫娘 CPM 资产包

> **开源灵感与参考出处**：本模型的二次元纤细头身比、轻薄分层发丝、尖翘兽耳与生动表情动画灵感参考自车万女仆开源资源包《狐梦伴岁》——[B站原视频 BV1ax1XzNEHV](https://www.bilibili.com/video/BV1ax1XzNEHV)。

本目录包含按紫发异色瞳猫娘原案重新精雕的 **精致纤细版 3D Customizable Player Models (CPM) 模型资产**（严格对齐官方 CPM v1 工程规范）：

- `gemini_cat_model.cpmproject`：完整 CPM v1 工程文件（含 **174 个精细 3D 部件** + **13 组真实关键帧动画**）
  - **纤细二次元比例**：隐藏原版粗壮方块躯干与四肢，重塑纤细脖颈、收腰星空上衣（发光四芒星徽章 + 紫色束腰蝴蝶结）、流线型 A 字两层白色百褶短裙 + 轻薄靛蓝金边星纹外裙片、双条燕尾星辰飘带、轻盈微喇魔法袖与白色荷叶袖口、右腿腿环 + 贴合白色堆堆袜 + 幻彩发光厚底短靴。
  - **16×16 高清像素二次元面部与 8 套表情**：采用 `textureSize: 2`（256×256 贴图）精绘大眼睛异色瞳（玫瑰粉 + 琥珀金双高光、睫毛与腮红）及 8 套高清表情覆层（星星眼自带 `glow: true` 发光）。
  - **轻薄发丝 + 尖翘猫耳 + 纤细 5 节猫尾**：`0.38–0.65px` 轻薄空气刘海、3 段尖梢鬓发、7 束蓝紫→粉紫波浪长后发、深紫耳尖多层猫耳，以及优雅纤细的 5 节 S 型渐变猫尾（截面 `1.15 → 1.0 → 0.86 → 0.72 → 0.56`）。
  - **内置动画**：`v_standing_idle.json`（待机呼吸 + 细长猫尾轻摆 + 猫耳与呆毛微动）+ 12 组与 `/geminicat_emote` / `/cpm animate` 对齐的情绪表情动画。
- `gemini_cat_cpm_texture.png`：256×256 高清扩展贴图（16×16 异色瞳脸部 + 8 套 16×16 透明表情层）。
- `gemini_cat_cpm_preview.png`：基于真实 3D 骨骼树的深色影棚四视角（正面、3/4 正面、侧面、3/4 背面）渲染图 + 8 套高清表情特写。

## 控制面板一键开启 / 关闭 3D 皮肤

在本地控制面板（`http://127.0.0.1:8780`）左侧「紫发猫娘 · 游戏形象」卡片下方，点击 **「开启 3D 皮肤」 / 「切回原先 2D 皮肤」** 即可随时切换：
- 状态持久化写入 `.env` 中的 `CPM_3D_SKIN_ENABLED=true/false`。
- 关闭 3D 皮肤时，运行中的 Bot 会立即执行 `/cpm setskin -r <bot>` 恢复为原先的 2D Slim 皮肤，控制面板也会同步切回原版 2D 形象预览。

## 快速启用 3D 模型（Minecraft 1.21.11）

1. 运行 `python bot/scripts/setup_cpm.py` 下载适配 1.21.11 的 CPM 客户端与 Paper 服务端插件。
2. 将 `CustomPlayerModels-Bukkit-*.jar` 放入服务端 `plugins/`，将 `CustomPlayerModels-Fabric-*.jar` 放入客户端 `mods/`。
3. 在游戏内打开 CPM 编辑器，导入 `assets/cpm/gemini_cat_model.cpmproject` 导出并应用即可。
