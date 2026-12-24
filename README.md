# AINovel GUI

> AI 辅助长篇小说创作引擎的桌面图形界面  
> 独立运行的 AI 长篇小说创作桌面应用

---

## 功能特性

### 📖 作品管理
| 功能 | 说明 |
|------|------|
| 书架管理 | 创建、浏览、切换多部作品，每部独立存储 |
| 封面展示 | 作品封面卡片，书名/作者/进度一目了然 |
| SQLite 持久化 | 所有创作数据本地存储，离线可用 |

### ✍️ 创作工作台
| 功能 | 说明 |
|------|------|
| 工作区布局 | 左侧模块导航 + 中央主区域 + 实时状态监控 |
| 章节写作 | 支持快速模式（一句话开写）和共创模式（多轮规划） |
| 大纲管理 | 卷/章/节三层结构，拖拽排序，完成状态标记 |
| 角色编辑 | 姓名、设定、弧光、关系图管理 |
| 时间线 | 故事时间线、伏笔台账与关系记录 |
| 上下文摘要 | 自动生成章节 / 弧 / 卷摘要，辅助长篇连贯性 |
| 仿写画像 | 通过 `/simulate` 生成与对照仿写画像 |
| 角色与关系 | 角色设定、配角名册与关系图谱 |

章节页的「保存草稿」「保存终稿」和 Ctrl/Cmd+S 只保存当前标签的内容，草稿不会覆盖终稿。若大纲已写入 SQLite、兼容文件未同步，页面会保留「重试同步」入口；重开作品后也能从主库重试，不必重新编辑。

### 🔧 配置与定制
| 功能 | 说明 |
|------|------|
| 模型配置 | 按角色（Architect/Writer/Editor）独立设置 Provider/Model/推理强度 |
| 世界规则 | 自定义世界观设定（魔法体系、科技水平、社会结构等） |
| 用户规则 | 自定义写作约束（风格、禁忌、偏好） |
| 系统设置 | 主题切换（亮色/暗色/跟随系统）、数据目录、写作目标 |

### 🎮 创作控制
| 功能 | 说明 |
|------|------|
| 实时状态栏 | 运行态/阶段/流程/已完成章数/字数统计与写作目标进度 |
| 事件流监控 | DISPATCH / DONE / TOOL / ERROR / SYSTEM / AGENT 事件分类展示 |
| 实时输出 | 分块展示思考过程、Markdown 正文与中文设定预览 |
| 输入干预 | 随时暂停，发送指令引导创作方向 |
| 开始/暂停/继续 | 完整的创作生命周期控制 |

### 🔍 诊断与质量
| 功能 | 说明 |
|------|------|
| 诊断报告 | 四维度诊断（流程/质量/规划/上下文） |
| 应用日志 | 从「系统设置 → 日志控制台」实时查看本次启动的日志，按级别、模块和关键词筛选，调整记录级别、保留天数、容量和缓冲行数 |
| 质量审查 | 逐章评分、修改建议、差异预览与批量应用修复 |
| 写作统计 | 章节字数分布、Token 用量与费用统计 |
| 数据备份 | 导出数据快照 ZIP，或从快照恢复 |
| 导出 | 支持 TXT / Markdown / EPUB / 完整项目，可指定章节区间 |

恢复备份会先验证快照，并在确认创作引擎退出后暂存新数据，再替换原件。如果提示「未完整回滚」，请停止写入并保留数据目录中的 `pre-restore-*.db` 和 `.restore-rollback-*`，不要删除或覆盖这些恢复材料。

日志控制台会记录前端运行时、未处理的 Promise 和 React 渲染异常的类别及可用行列号，不采集异常原文和完整堆栈。桌面日志的配置在启动内置引擎时一并传入；引擎日志遵循相同的开关、级别、保留天数和容量策略，但容量分别按桌面目录和作品目录独立计算。导出包含当前缓冲区最近最多 5000 条桌面日志，不受界面筛选影响。历史文件可通过「打开日志目录」查看；确认清空只移除桌面应用日志，不删除作品目录中的引擎日志。

---

## 快速开始

### 前置条件

- **Node.js** ≥ 22.12（推荐使用仓库根目录 `.nvmrc` 指定版本）
- **npm** ≥ 10
- **Go** ≥ 1.25.5（仅开发构建内置创作引擎时需要，最终用户无需安装）

```bash
# 创作引擎由应用随包提供，用户无需额外安装命令行工具
```

### 开发模式

```bash
# 安装依赖
npm install

# 启动开发环境（前端热更新 + Electron + 内置引擎）
npm run electron:dev
```

### 生产构建

```bash
# macOS DMG / ZIP（x64 + arm64）
npm run dist:mac

# Windows NSIS / ZIP / 便携版（x64 + arm64 + ia32）
npm run dist:win

# Linux AppImage / DEB / RPM / tar.gz（x64 + arm64）
npm run dist:linux
```

构建产物位于 `release/` 目录。

以上命令会先按目标架构编译 `ainovel-engine`（需要 Go，版本见 `engine/go.mod`），再交给
electron-builder 打包。跨平台打包受宿主限制：Linux 的 DEB/RPM 依赖 `fpm`（仅 x86_64 Linux
可用）和 `rpm`/`fakeroot`，在 macOS 上无法产出；完整的全平台产物请交给 GitHub Actions。

## 项目结构

```
ainovel-gui/
├── electron/                     # Electron 主进程
│   ├── main.ts                   # 主进程：IPC 通信、子进程管理、文件读写
│   ├── preload.ts                # Context Bridge（安全 API 暴露给渲染进程）
│   ├── database.ts               # SQLite 数据库（better-sqlite3）
│   └── tsconfig.json
├── src/                          # React 前端（渲染进程）
│   ├── main.tsx                  # React 入口
│   ├── App.css                   # 暖调书卷风格 CSS + 主题系统
│   ├── components/               # 通用组件
│   │   ├── App.tsx               # 根组件：HashRouter + 路由 + 主题
│   │   ├── TopBar.tsx            # 顶栏（状态徽章、快捷操作）
│   │   ├── StatusSidebar.tsx     # 状态侧栏（状态、目标进度、角色与用量）
│   │   ├── EventFlow.tsx         # 事件流面板
│   │   ├── StreamOutput.tsx      # AI 实时输出面板
│   │   ├── DetailPanel.tsx       # 详情面板（前提、提交、审阅）
│   │   ├── InputBox.tsx          # 输入框 + 命令面板
│   │   ├── BookCover.tsx         # 书籍封面卡片
│   │   ├── BookNavSidebar.tsx    # 工作区左侧模块导航
│   │   ├── ErrorBoundary.tsx     # 全局错误边界
│   │   ├── Toast.tsx             # 全局提示组件
│   │   ├── CoCreateModal.tsx     # 共创规划模态框
│   │   ├── DiagnosticsModal.tsx   # 诊断报告模态框
│   │   ├── ExportModal.tsx       # 导出设置模态框
│   │   ├── HelpModal.tsx         # 帮助/快捷键
│   │   └── ModelSwitchModal.tsx  # 模型切换模态框
│   ├── pages/                    # 页面组件
│   │   ├── BookList.tsx          # 书架列表页（首页）
│   │   ├── BookIntroPage.tsx     # 作品详情页
│   │   ├── NewBook.tsx           # 新建/导入作品页
│   │   ├── Workspace.tsx         # 创作工作台（含子路由）
│   │   ├── OutlinePage.tsx       # 大纲管理页
│   │   ├── ChapterPage.tsx       # 章节写作页
│   │   ├── CharactersPage.tsx    # 角色管理页
│   │   ├── TimelinePage.tsx      # 时间线页
│   │   ├── ReviewsPage.tsx       # 评审记录页
│   │   ├── SummaryPage.tsx       # 上下文摘要页
│   │   ├── SimulationPage.tsx    # 仿写画像页
│   │   ├── DashboardPage.tsx     # 写作统计页
│   │   ├── ModelsPage.tsx        # 模型配置页
│   │   ├── LogConsolePage.tsx    # 应用日志控制台
│   │   ├── UserRulesPage.tsx     # 用户规则页
│   │   ├── WorldRulesPage.tsx    # 世界规则页
│   │   └── SettingsPage.tsx      # 系统设置页
│   ├── stores/                   # Zustand 分 store（UI / 书籍 / 写作；useAppStore 为兼容聚合入口）
│   ├── types/index.ts            # TypeScript 类型定义
│   └── lib/                      # 工具模块
│       ├── utils/                # 前端工具函数
│       └── models/               # 领域模型类型定义
├── scripts/
│   ├── build-engine.cjs          # 编译 GUI 内置创作引擎
│   └── generate-icons.cjs        # 图标生成
├── build/                        # 构建资源（图标等）
├── package.json                  # 依赖 + electron-builder 配置
├── vite.config.ts
├── tsconfig.json
├── AGENTS.md                     # AI Agent 项目约束
└── CLAUDE.md                     # 技术栈速览
```

---

## 架构说明

```
┌──────────────────────────────────────────────────────┐
│                 AINovel GUI (Electron)                 │
│  ┌──────────┐  ┌──────────────┐  ┌────────────────┐   │
│  │ 书架首页  │  │   创作工作台   │  │  系统设置      │   │
│  │ BookList │  │  ┌──────────┐ │  │  Models/Rules  │   │
│  │          │  │  │ 侧栏导航  │ │  │  Settings      │   │
│  │          │  │  ├──────────┤ │  └────────────────┘   │
│  │          │  │  │ 主内容区  │ │                       │
│  │          │  │  └──────────┘ │                       │
│  └──────────┘  └──────────────┘                       │
│             HashRouter + Zustand Store                │
└──────────────────────┬───────────────────────────────┘
                       │ IPC (contextBridge)
┌──────────────────────▼───────────────────────────────┐
│              Electron Main Process                     │
│  子进程管理 / SQLite 数据库 / 文件系统 / 系统对话框     │
└──────────────────────┬───────────────────────────────┘
                       │ spawn + stdin/stdout
┌──────────────────────▼───────────────────────────────┐
│              GUI 内置创作引擎                          │
│          AI Novel Writing Engine (Go)                  │
└──────────────────────────────────────────────────────┘
```

GUI 通过 IPC 与 Electron 主进程通信，主进程启动随应用构建的内部创作引擎，读取作品数据并通过内部服务协调 AI 推理、创作流程和持久化。作品数据以 SQLite (`better-sqlite3`) 为主存储，持久化于 `~/.ainovel-gui/` 目录；JSON / Markdown 用于与 ainovel 兼容的导出与交换。

---

## 常用命令

```bash
npm run dev              # 仅前端开发（Vite 热更新）
npm run typecheck        # TypeScript 类型检查
npm run build            # 全量构建（渲染进程 + 主进程 + 内置引擎）
npm run build:renderer   # 仅构建前端
npm run build:electron   # 仅构建主进程
npm run build:engine     # 编译内置创作引擎
npm run electron:dev     # 开发模式（Vite + Electron 并行）
npm run electron:start   # 生产模式启动
npm run pack             # 打包到目录（不打包安装程序）
npm run dist:mac         # 构建 macOS DMG/ZIP（x64 + arm64）
npm run dist:win         # 构建 Windows NSIS/ZIP/便携版（x64 + arm64 + ia32）
npm run dist:linux       # 构建 Linux AppImage/DEB/RPM/tar.gz（x64 + arm64）
npm run dist:all         # 构建全部平台
npm run release          # 一键编译 + 发布 GitHub Release
npm run release:build-only  # 仅编译，不发布
npm run release:dry-run  # 预览模式
npm run generate-icons   # 从 SVG 生成多尺寸图标
```

---

## 技术栈

| 层次 | 技术 |
|------|------|
| 桌面框架 | Electron 41 |
| 前端框架 | React 18 + TypeScript 5 |
| 构建工具 | Vite 8 |
| 路由 | react-router-dom v7 (HashRouter) |
| 状态管理 | Zustand 4 |
| 数据持久化 | better-sqlite3 (SQLite) |
| 图标 | Lucide React |
| 样式 | 纯 CSS（暖调书卷色板 + CSS 变量主题） |
| 打包 | electron-builder |

---

## 跨平台支持

| 平台 | 分发格式 | 架构 |
|------|---------|------|
| macOS | DMG / ZIP | x64 + arm64 |
| Windows | NSIS 安装包 / ZIP / 便携版 | x64 + arm64 + ia32 |
| Linux | AppImage / DEB / RPM / tar.gz | x64 + arm64 |

支持三平台自动构建，内部创作引擎通过 `extraResources` 随应用一起打包分发。

`ainovel-engine` 按目标平台和架构交叉编译到 `build/ainovel-engine/<os>/<arch>/`，
`extraResources` 用 `${os}/${arch}` 宏引用对应的引擎二进制。

推送 `v*` tag 即触发 GitHub Actions 构建全部平台产物并发布 Release：

```bash
npm run cicd            # bump 版本 → commit → tag → push（CI 自动构建发布）
npm run cicd:dry        # 干跑预览
```

也可在 Actions 页手动触发 `Release` workflow：留空 tag 只构建产物不发布，填入 tag 则同时发布 Release。

---

## 致敬


---

## 许可证

MIT © 2026 crazytree

本项目积极参与并认可[linux.do 社区](https://linux.do/)。
