# GeminiCat 全立体 3D 猫娘 CPM 资产包

本目录包含按原案二次元猫娘设定打造的 **全立体精雕 3D Customizable Player Models (CPM) 模型资产**（严格对齐官方 CPM v1 工程规范）：

- `gemini_cat_model.cpmproject`：完整 CPM v1 工程文件（含 **140 个立体 3D 部件** + **13 组真实关键帧动画**）
  - **头部立体精雕**：多层尖尖蓝紫猫耳（带粉白内耳与绒毛）、头顶呆毛（Ahoge）、三层立体刘海、修饰脸颊弯曲鬓发、双侧丸子头 + 发光四芒星金边发饰、5 束 4 段蓝紫→粉紫渐变波浪长后发、8 套面部表情覆层（含发光星星眼）。
  - **服饰立体精雕**：星空深靛蓝立领上衣 + 胸口发光四芒星徽章、紫色束腰丝带、6 片外扩白色百褶短裙 + 靛蓝金边星纹外裙片、双条燕尾星辰飘带（尾端发光星辰挂坠）、宽大喇叭魔法袖 + 白色荷叶袖口、右腿腿环 + 蓬松白色堆堆袜 + 幻彩发光厚底短靴。
  - **纤细 5 节渐变猫尾**：严格保持细长 S 型曲线比例（截面 `1.5 → 1.35 → 1.2 → 1.05 → 0.85`），自然摇摆不厚重。
  - **内置动画**：`v_standing_idle.json`（待机呼吸 + 细长猫尾轻摆 + 猫耳与呆毛微动）+ 12 组与 `/geminicat_emote` / `/cpm animate` 精准对齐的情绪表情动画（`happy`、`starry`、`shy`、`sing`、`question`、`beg`、`offer`、`clean_ears`、`cry`、`angry`、`illness`、`sleepy`）。
- `gemini_cat_cpm_texture.png`：128×128 扩展贴图（精修异色瞳面部 + 8 套透明面部表情覆层）。
- `gemini_cat_cpm_preview.png`：基于真实 3D 骨骼树投影渲染的正/侧/背三视图 + 8 套表情特写。

## 快速启用（Minecraft 1.21.11）

1. **一键下载 CPM 客户端与服务端插件**：
   ```bash
   python bot/scripts/setup_cpm.py
   ```
2. **安装插件与 Mod**：
   - 将下载的 `CustomPlayerModels-Bukkit-*.jar` 放入 Paper 1.21.11 的 `plugins/` 目录并重启。
   - 将 `CustomPlayerModels-Fabric-*.jar` 放入客户端 `mods/` 目录。
3. **导入并导出模型**：
   - 在游戏内按 CPM 编辑器快捷键打开编辑器，导入 `assets/cpm/gemini_cat_model.cpmproject`，导出为 `.cpmmodel` 或直接保存至玩家皮肤。
   - 完成后，Paper 插件在触发 `/geminicat_emote <bot> <emoteId>` 时会自动联动 `/cpm animate <bot> <emoteId>` 播放 3D 表情与猫耳/猫尾动画。

## 重新生成资产

```bash
python3 bot/scripts/build_cpm_catgirl_assets.py
```
