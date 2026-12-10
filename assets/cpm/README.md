# GeminiCat 原案 3D 猫娘模型与表情动作包（CPM 方案二）

本目录包含参照角色原案设计的 **128×128 CPM 扩展皮肤**、**3D 模型工程（纤细 4 节渐变猫尾 + 立体蓝紫猫耳 + 四芒星发饰 + 8 种面部表情图层）** 以及 **12 组酒狐动作移植定义**。

## 文件说明
- `gemini_cat_cpm_texture.png`：128×128 CPM 扩展皮肤贴图（左上 64×64 完整保留现有紫发猫娘 Slim 皮肤，扩展区为立体猫耳、纤细渐变猫尾、四芒星发饰与 8 套原案面部表情叠加层）。
- `gemini_cat_model.cpmproject`：CPM 模型工程文件（内置 `Left_ear`/`Right_ear`、纤细 `Tail1`~`Tail4` 骨骼与 12 组表情动画定义）。
- `gemini_cat_cpm_preview.png`：正面立体猫耳、侧面纤细猫尾比例与 8 套面部表情预览图。

## 3 步启用 3D 骨骼与表情联动
1. **一键下载 CPM（Fabric 1.21.11 客户端 + Paper 1.21.11 服务端）**：
   ```powershell
   python bot/scripts/setup_cpm.py
   ```
   （如使用本地代理，可附加 `--proxy http://127.0.0.1:7890`。）
2. **重启私服与客户端**，打开 CPM 编辑器（或 Blockbench 安装 CPM 插件）导入 `assets/cpm/gemini_cat_model.cpmproject`，导出 `.cpmmodel` 并放到服务端 `plugins/CustomPlayerModels/models/` 目录（或给 `GeminiCat` 绑定该模型）。
3. **自动双联动**：
   - Paper 端的 `GeminiVillageWandPlugin` 在每次触发 `/geminicat_emote <bot> <emoteId>` 时，除了展示 **方案一** 的头顶 `TextDisplay` 表情气泡与粒子特效，还会自动检测服务端是否安装 `CustomPlayerModels` 插件，并同步调用 `/cpm animate <bot> <emoteId>` 驱动 3D 骨骼动作与面部表情切换！

## 12 组同步动作名称（与 `bodyLanguage.js` 完全一致）
| 动作 ID | 来源 / 灵感 | 头顶气泡 & 粒子 | 触发场景 |
| :--- | :--- | :--- | :--- |
| `happy` | `watchtheletter:got_complimented` | `^ω^ ♡` + 爱心 | 被夸奖、完成任务 |
| `starry` | 原案星星眼 | `★ω★` + 星光 | 钓到稀有附魔书、解锁钻石/成就 |
| `shy` | 原案害羞脸红 | `⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄` + 樱花 | 玩家说“害羞/好可爱” |
| `sing` | 原案哼歌 | `♪ ~` + 音符 | 闲置哼歌、玩家说“哼歌/唱歌” |
| `question` | `qusetion:啊_问号` | `?` | 歪头困惑、玩家说“歪头/问号” |
| `beg` | `plsdtlmg:beg` | `✨` + 爱心 | 撒娇卖萌、讨摸/讨吃的 |
| `offer` | `交易:这个呢` | `🎁` + 星光 | 投喂美食、递物品给主人 |
| `clean_ears` | `daliy_action:cleaning_right_ears` | `(=^･ω･^=)` | 闲置理耳朵卖萌彩蛋 |
| `cry` | `diu_diao_le:cry` / `蹲坐哭` | `T_T` + 水滴 | 阵亡/被说委屈 |
| `angry` | `daliy_action:angry` | `💢` + 村民生气 | 气鼓鼓抱怨 |
| `illness` | `illness:illness` | `💫` + 烟雾 | 低血量/受伤难受 |
| `sleepy` | 1 小时自动休息 | `Zzz` + 温柔烟雾 | 连续工作 1 小时准备回家休息前 |
