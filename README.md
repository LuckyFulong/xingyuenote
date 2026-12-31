<p align="center">
  <img src="public/app-icon.png" alt="星月笔记" width="88" />
</p>

<h1 align="center">星月笔记（XingYueNote）</h1>

<p align="center">
  本地优先、免登录的 <strong>OneNote 风格自由画布双端笔记软件</strong> —— 电脑端自由排布、随处即写，手机端自动整理为流畅单栏。
</p>

<p align="center">
  <strong>React 18 · TypeScript · Zustand · SQLite · Tauri 2（Windows）· Capacitor 7（Android）</strong>
</p>

## 界面预览

### 桌面端（浅色 / 深色主题）

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshot-light.png" alt="星月笔记桌面端浅色主题" />
      <br />
      <sub>浅色主题 · 晨光云母顶栏与自由画布</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshot-dark.png" alt="星月笔记桌面端深色主题" />
      <br />
      <sub>深色主题 · 低疲劳夜间写作</sub>
    </td>
  </tr>
</table>

### 手机端（Android）

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshot-mobile-home.png" alt="星月笔记手机端主页列表" width="280" />
      <br />
      <sub>手机端主页 · 时间轴列表与快捷同步</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshot-mobile-editor.png" alt="星月笔记手机端单栏流式编辑" width="280" />
      <br />
      <sub>单栏流式编辑 · 自动整理桌面画布不打乱排版</sub>
    </td>
  </tr>
</table>

## 核心特性

### 1. 自由画布与双端自适应
- **电脑端自由画布**：单击画布空白处即可输入，支持自由拖拽、吸附对齐、缩放、框选多选、**块间可视化连线**、手写墨迹、分屏双页对照、窗口靠边停靠（`Ctrl+Shift+D`）以及**独立快速笔记悬浮窗**。
- **手机端单栏流式编辑**：Android 端自动将任意自由画布整理为清晰的纵向单栏流式布局（支持连线关系卡片预览），增删编辑不破坏电脑端原有坐标；支持系统分享直存与下拉快捷同步。
- **清晰层级管理**：笔记本 → 分区 → 页面 / 子页面树，支持页面置顶、全局收藏、自定义排序、多选批量操作、大纲目录与页面模板。

### 2. 富文本、增强表格与多媒体
- **全能内容块**：6 级标题、待办清单、语义标记（重要 / 问题 / 定义）、4 类提示框、折叠块、语法高亮代码块、上下标以及 **MathLive 可编辑 LaTeX 数学公式**（`Alt+=`）。
- **增强表格与计算**：自由拖拽列宽、合并单元格、底色与对齐、按列排序，支持 `=SUM()` / `=AVERAGE()` 等 **Excel 风格公式计算**与 CSV / TSV 导入粘贴。
- **离线 OCR、图片画廊与多媒体**：
  - 支持 Windows 原生离线 OCR 与 **RapidOCR 高精度离线包**自由切换，全文搜索命中图片文字时支持**图内精准坐标高亮定位**，并支持全场景图片备注与裁剪；
  - 内置**图片画廊**、**PDF 展开打印到画布**、**全局语音录音**（支持跨页与移动端息屏持续录制）以及本地内容寻址附件库（Vault）。

### 3. 知识网络、效率工具与网页剪藏
- **双向连接与多视图**：`[[` 页面双链、段落锚点直达链接、页面标签、反向链接与交互式**关系图谱**（`Ctrl+Shift+O`）；支持中英文全文秒搜（`Ctrl+K`）、页内查找替换（`Ctrl+F`）、跨页待办汇总（`Ctrl+Shift+T`）、语义标记汇总（`Ctrl+Shift+G`）与**日历视图**。
- **内置网页剪藏插件**：桌面端已内置 **Chrome / Edge 网页剪藏浏览器插件**（支持正文提取、划词选区、点选 DOM 模块、区域截图与分页高清整页截图），在应用「设置 → 桌面与更新」中可一键打开插件目录加载。
- **效率扩展**：自定义快捷键（内置 OneNote 习惯预设）与选配 **AI 助手**（支持 OpenAI 兼容 / DeepSeek / 通义千问 / 本地 Ollama 问答与整理）。

### 4. 迁移中心与开放格式
- **Obsidian 整库导入**：原生解析 `.md`、`.canvas` 白板、双链消歧与附件零拷贝入库，支持万级笔记流式写入。
- **OneNote 离线与在线导入**：支持离线解析 `.one` / `.onepkg` / `.onetoc2` 与本地目录，以及 Microsoft Graph OAuth 在线拉取云端笔记本。
- **通用导入导出**：支持 Markdown / HTML / TXT / CSV / TSV 导入；支持导出整库备份包、Markdown（含资源包）、**Word（`.docx`）**、HTML 与 PDF。

### 5. 本地优先、多端同步与安全兜底
- **本地优先与防丢兜底**：桌面端基于 **SQLite + 自动滚动备份** 与本地 Vault 附件库，免登录、无强制账号绑定，数据完全掌握在本地；内置分级**版本历史快照**与**回收站**。
- **多方式多端同步**：
  - **局域网扫码直连**：同 Wi-Fi 下扫码配对，全程 **AES-256-GCM 端到端加密**直传笔记与附件；
  - **云盘与文件夹同步**：支持 **OneDrive**、**WebDAV**（坚果云 / 群晖 NAS 等）与**本地文件夹**同步。
- **安全加密与自动更新**：支持分区 / 页面级 **AES-256-GCM 密码锁**（锁定期间密文落盘且不泄露至搜索）；PC 端与 Android 端均支持**应用内自动检查更新**。

## 安装使用

前往 GitHub **[Latest 最新发行版](https://github.com/LuckyFulong/xingyuenote/releases/latest)** 或 **[全部 Releases](https://github.com/LuckyFulong/xingyuenote/releases)** 下载对应平台安装包：
- **💻 Windows 桌面端**：在 [Latest 最新发行版](https://github.com/LuckyFulong/xingyuenote/releases/latest) 下载 `XingYueNote_*_x64-setup.exe`（已内置网页剪藏浏览器插件，支持应用内自动更新）；
- **📱 Android 手机端**：当 Latest 为纯桌面端更新（`desktop-v*`）时，其顶部说明中已置顶最新 Android APK 直链；也可直接在 [全部 Releases](https://github.com/LuckyFulong/xingyuenote/releases) 中下载最新 `xingyuenote-android-*.apk`（支持应用内检查更新与保留数据覆盖升级）；
- **☁️ 国内网盘分流（免登录直下）**：[蓝奏云官方下载文件夹](https://wwbkm.lanzoue.com/b01jtst5ra)（提取码：`d5yr`）。

## 目录结构

```text
src/
  desktop/       # 桌面端主界面（顶栏、三栏导航、自由画布、快速笔记悬浮窗）
  mobile/        # Android 移动端单栏流式界面与手写/语音交互
  features/      # 功能模块（ai、audio、blocks、calendar、clipper、gallery、graph、ocr、search、settings）
  store/         # Zustand 状态管理与按领域拆分的 slices
  shared/        # 跨端共享 UI 组件（迁移中心、同步面板、更新弹窗等）
  db.ts          # SQLite / IndexedDB 持久化与批量写入引擎
  sync*.ts       # 局域网 E2EE、OneDrive、WebDAV 与本地目录同步引擎
src-tauri/         # Tauri 2 Rust 后端（SQLite、Vault 附件库、局域网服务、原生导入解析、离线 OCR）
android/           # Capacitor 7 Android 工程
browser-extension/ # Chrome / Edge 浏览器剪藏插件
docs/              # 界面展示截图
```

## 本地开发

### 环境要求
- Node.js `>= 20` 与 `pnpm`
- 桌面端打包需安装 Rust 工具链与 Tauri 2 系统依赖
- Android 端打包需安装 JDK 与 Android SDK

### 常用命令

```bash
# 安装依赖
pnpm install

# Web 开发预览（http://localhost:5173）
pnpm run dev

# 启动桌面端（Tauri 2 开发模式）
pnpm tauri dev

# 构建桌面端安装包（自动同时构建内置浏览器插件）
pnpm tauri build

# 同步前端产物到 Android 工程 / 构建 Android APK
pnpm run cap:sync
pnpm run android:apk

# 单独构建浏览器剪藏插件
pnpm run ext:build

# 类型检查与前端单元测试
pnpm run typecheck
pnpm run test:unit

# Rust 后端单元测试
cargo test --manifest-path src-tauri/Cargo.toml
```

## 安全与开源协议

- 安全漏洞报告与隐私设计详见 [SECURITY.md](SECURITY.md)。
- 本项目采用 [MIT License](LICENSE) 开源协议。
