# 兴趣爱好照片墙

个人照片墙静态站点：Astro + TypeScript + 原生 CSS，部署在 Cloudflare Pages。
照片内容以**迪士尼**和**一尺花园**两个方向为主。

> **接手开发请从 [`handoff/HANDOFF.md`](handoff/HANDOFF.md) 开始**（项目现状、里程碑进度、待办、协作协议、文档地图）。

## 本地运行

```bash
npm install     # 安装依赖
npm run dev     # 启动本地开发服务器（默认 http://localhost:4321）
npm run build   # 生产构建，产物在 dist/
npm run check   # 类型检查与 lint（必须 0/0/0）
npm run verify  # 交付前自检门（必须全 PASS 才能交付）
```

所有 astro 命令经 `scripts/run-astro.mjs` 包装器运行，自动禁用遥测，受限环境可直接使用。

## 添加照片

1. 把新照片放入 `originals/<分类>/`（如 `originals/disney/`），命名建议 `YYYYMMDD-序号.jpg`
2. 运行 `npm run photos`，脚本生成多尺寸 AVIF/WebP、剥离 GPS 元数据、追加元数据到 `src/data/photos.json`
3. 补充每张照片的标题、alt、说明、是否精选
4. `npm run dev` 预览，确认无误后提交推送，合并到 main 后自动发布

> 原图**绝不进 Git**（`originals/` 已被忽略），请在仓库外另做备份。
> 暂无照片的分类可跑 `node scripts/setup-category.mjs <slug>` 登记（如 `disney`、`garden`）。

## 在浏览器里管理内容

在项目目录运行 `npm run editor`，打开 `http://127.0.0.1:4324/`。macOS 也可以双击 `打开相册编辑器.command`。编辑器只监听本机，关闭终端后停止。完整说明见 [`docs/EDITOR_GUIDE.md`](docs/EDITOR_GUIDE.md)。

- **照片**：一次选择或多张拖入上传，逐张填写标题、画面描述和分组；失败可单独重试。已有照片支持搜索、筛选、多选、批量移动相册/改分组/设精选、拖拽排序。
- **相册**：新建、改名、简介、封面、排序；空相册可删除。每个相册内可管理分组（标题、说明、感悟、顺序）。
- **文章**：新建/编辑/复制/删除博客，Markdown 编辑带实时预览，可直接插入相册里的照片或整个分组（`[[photo:id]]` / `[[group:相册/分组]`），支持标签与草稿。
- **回收站**：移除的照片和文章可恢复或彻底删除。
- **发布**：先运行数据与构建检查，再在「同步到 GitHub」一键提交推送，Cloudflare 自动构建上线。详见 [`docs/EDITOR_GIT_SYNC.md`](docs/EDITOR_GIT_SYNC.md)。
- 开发预览可用 `npm run dev -- --port 4323`，公网更新仍走 Cloudflare 的构建与发布流程。

## 整理迪士尼相册

编辑 `src/data/album-sections.json` 的 `disney` 列表。数组顺序就是页面顺序，每组使用这些字段：

- `id` 是独立的小写英文标识，可用连字符。固定它可以保留分组跳转链接。
- `title` 可自由填写日期、地点、模型名或其他主题。
- `description` 与 `reflection` 分别是组说明和感悟。可留空，写多段时用 `\n` 换行。
- `photoIds` 按希望展示的顺序填写。从 `src/data/photos.json` 复制照片 `id`，每张只分配给一个组。未分配的照片会显示在「其他照片」，空组会隐藏。
- 单张照片的说明继续写在 `src/data/photos.json` 的 `description`，在灯箱中显示。用 `npm run dev` 查看 `/category/disney/`。

## 写博客

在 `src/content/blog/` 新建 Markdown 文件。用小写英文和连字符命名，例如 `spring-garden.md`，发布后对应 `/blog/spring-garden/`。

```markdown
---
title: 一尺花园的春天
description: 四张照片和一个下午的散步记录。
published: "2026-12-01"
coverPhoto: garden/20261201-01
draft: true
---

从这里开始写正文。用 `##` 添加小标题。
```

- `coverPhoto` 可省略，填写时从 `src/data/photos.json` 复制照片的 `id`。博客封面沿用相册图片和替代文本。
- 准备发布时移除 `draft: true` 或改为 `false`。草稿不会出现在列表、文章路径或 sitemap 中。
- 仓库自带三篇示例文章，方便预览版式。换成自己的文章后可删除示例，或给示例加上 `draft: true`。
- 本地用 `npm run dev` 查看 `/blog/`，通过 `npm run verify` 后，按现有方式构建和部署。

## 部署

Cloudflare Pages 部署、分支策略、自有域名与 HTTPS 见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。
上线时设 `SITE_URL=https://<你的>.pages.dev`（`astro.config.mjs` 构建期读取，驱动 sitemap/canonical/分享图）。

## 回滚

Cloudflare Pages 每次部署都保留为独立 Deployment，回滚 = 把上一版本重新设为当前版本，秒级、无需重新构建：

1. 控制台 → 项目 → **Deployments** 列表
2. 找到目标历史版本 → **⋯ → Promote to production**
3. 刷新生产域确认内容回退

首次上线后务必做一次回滚演练（Promote 旧版 → 确认 → Promote 回当前版）。完整步骤见 [`docs/DEPLOY.md`](docs/DEPLOY.md) 第 3 节。

## 关键文档

- `AGENTS.md` — 技术栈、命令、规范、禁止项（不可修改）
- `docs/PROJECT_PLAN.md` — 完整拆解 + 验收标准
- `handoff/HANDOFF.md` — 交接总览（接手入口）
- `handoff/BUILD_NOTE.md` — 最近一轮交付说明
