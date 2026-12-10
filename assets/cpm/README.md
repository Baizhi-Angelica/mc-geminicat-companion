# GeminiCat 双 3D 立体猫娘皮肤（Customizable Player Models / CPM）

> **开源拓扑与参考出处**：以下两套 3D 立体猫娘模型均基于车万女仆开源资源包《狐梦伴岁》（`snow_fox_adult` 专业 Blockbench 骨骼拓扑与手绘像素质感）定制改造——[B站原视频 BV1ax1XzNEHV](https://www.bilibili.com/video/BV1ax1XzNEHV)。

## 包含的两套 3D 立体皮肤 + 原版 2D 回退

### 1. 方案 A：3D 星空和服猫娘 (`kimono`)
- `gemini_cat_model.cpmproject`：官方 CPM v1 工程文件（604 个立体节点 + 13 组动画）。
- `gemini_cat_cpm_texture.png`：`256×256` 高清手绘贴图（蓝紫→粉紫渐变长发、右玫红/左琥珀金异色瞳、深靛蓝星空和服与纯白百褶围裙、紫色束腰蝴蝶结、纤细 5 节渐变猫尾 + 发光四芒星发卡）。
- `gemini_cat_cpm_preview.png`：逐像素 UV 光栅化四视角影棚预览图。

### 2. 方案 B：3D 设定星空裙猫娘 (`starry_dress`)
- `gemini_cat_starry_dress.cpmproject`：官方 CPM v1 工程文件（415 个立体节点 + 13 组动画）。
- `gemini_cat_starry_dress_texture.png`：`256×256` 高清定制贴图（完整保留原案蓝紫→粉紫渐变长发、异色瞳、双侧小团子发髻、发光四芒星发卡与纤细 5 节渐变猫尾；服饰严格还原原案：**露脐星空深靛蓝挂脖短上衣 + 紫色交叉腰带 + 露肩分体宽袖 + 纯白百褶短裙 + 不对称深靛蓝金边星空罩裙 + 后侧双星空燕尾飘带与发光四芒星坠 + 右腿腿环 + 白色堆堆袜 + 幻彩厚底玛丽珍鞋**）。
- `gemini_cat_starry_dress_preview.png`：逐像素 UV 光栅化四视角影棚预览图。

### 3. 原版 2D 皮肤回退 (`vanilla`)
- 随时可在控制面板一键切回原版 2D Slim 猫娘皮肤，Bot 在线时会自动发送 `/cpm setskin -r <bot>` 立即还原。

## 控制面板三态切换
- 在控制面板左侧形象卡片中可直接点击 **🌸 3D 星空和服** / **✨ 3D 设定星空裙** / **🐱 原版 2D 皮肤** 实时预览与切换，并提供两套 `.cpmproject` 的独立下载入口。
- 状态持久化写入 `.env` 中的 `CPM_SKIN_VARIANT=kimono|starry_dress|vanilla`（同时同步 `CPM_3D_SKIN_ENABLED=true|false` 保持向后兼容）。
- 13 组 CPM 动作（站立待机 + 12 个表情/动作）均与服务端 `/geminicat_emote` 及 `/cpm animate` 指令名称保持 1-to-1 对齐。
