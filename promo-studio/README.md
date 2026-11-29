# 标记吧 · 本地推广内容生产平台 (Promo Studio)

零外部 npm 依赖、开箱即用的本地图文 & 短视频推广生产工作台，深度对接 `XiaoBiaoji` 小程序榜单数据、30天排期表与合规避坑清单。

## 快速启动

方式一：双击运行 `promo-studio\start.bat`  
方式二：在仓库根目录运行：

```bash
node promo-studio/server.cjs
```

启动后在浏览器访问：`http://127.0.0.1:3888`

## 三种生产方式（按需自由切换）

1. **零费用全自动本地出图 + 短视频合成**
   - 直接读取 `utils/themeCatalog.js` 的 30+ 真实榜单和 `docs/推广/内容策略与30天选题表.md` 的 24 条排期。
   - 使用本地 Edge/Chrome 无头引擎一键渲染 1080×1440 (3:4 小红书) / 1080×1920 (9:16 抖音) 超清 PNG 图卡。
   - 使用 Windows 本地中文语音合成 (TTS) + FFmpeg 一键合成 9:16 竖屏动效 MP4。
2. **Google AI Pro 会员权益协同工作流（零额外 API 费用）**
   - 每个任务自动生成 4 套专属提示词包：**Gemini 网页版生图**、**Google Flow (Veo) 视频镜头**、**Whisk 视觉组合**、**NotebookLM 音频播客**。
   - 在 AI Pro 网页端生成图片或 Veo 视频片段后，直接拖入工作台，自动完成排版合成或 FFmpeg 无缝拼接。
3. **Gemini API / OpenRouter API 全自动直连**
   - 在「AI Pro & 模型配置」填入 `GEMINI_API_KEY`（Google AI Studio）或 `OPENROUTER_API_KEY`（仅存于本地 git 忽略文件 `promo-studio/.env.local`）。
   - 支持自由填写最新模型 ID（如 Gemini 文本、Gemini 原生生图 / Imagen、Veo 视频生成模型）。

## 内置合规安全网

自动执行 `docs/推广/合规-推广避坑清单.md` 检查：
- 实时拦截跨平台词（微信/VX 等）、二维码/网址/联系方式、导流指令、绝对化承诺、营销词堆叠与诱导互动。
- 自动统计正文/口播中「标记吧」出现次数（建议 ≤ 1 次）。
