# 光隙照片集临时交接

## 交接目标

由 Antigravity 临时协助维护光隙照片集与本地内容工作台。所有工作都在现有本机仓库继续，用户之后可能再切回 Codex。

## 项目位置与发布

- 仓库：`/Volumes/samsung/furan-photo-blog`
- 当前分支：`main`
- 唯一日常维护远端：`https://github.com/FuranSJTU/FuranSJTU.github.io.git`
- 线上网站：`https://furansjtu.github.io/`
- 本地预览：`http://localhost:4321/`
- 本地工作台：`http://127.0.0.1:4324/`
- GitHub Actions 从 `main` 构建并发布。不要推送到旧备份仓库 `FuranSJTU/furan-photo-blog`。

## 当前 Git 状态

交接开始时，`main` 基于提交 `e6c603d`，工作区包含未提交改动，涉及：

- `scripts/editor/actions.mjs`
- `scripts/editor/client.js`
- `scripts/editor/index.html`
- `scripts/editor/server.mjs`
- `src/pages/index.astro`

这些改动实现了工作台「编辑首页照片」窗口，支持搜索并添加首页精选、移出精选、排序、分页，以及每个相册导览补图数量。精选顺序保存至 `src/data/homepage.json` 的 `featuredOrder`，照片精选标记保存在 `src/data/photos.json`。首页依据 `featuredOrder` 展示精选。

当前窗口入口位于工作台照片页顶部和「相册」页。曾通过本机浏览器确认按钮能打开窗口，第一页显示 196 张可添加照片并支持加入精选。未提交照片选择，当前已有 14 张精选。添加、移除、排序的持久化/API 路径仍需在正式交接前完整核对和测试。

工作区改动没有提交或推送。保留已有改动，检查 `git status` 后再编辑。不要重置、覆盖、清理用户内容或照片。

## 本地操作

- 照片原图及 `.env` 留在本机，不要加入提交或对话内容。
- 启动工作台可使用 `/Users/furan/Desktop/打开照片工作台.command`。
- 项目技术栈为 Astro、TypeScript 和原生 JavaScript，无前端框架。
- 编辑器服务在 `scripts/editor/`，首页源文件为 `src/pages/index.astro`。
- 应先完成首页精选保存流程验证及 `npm run check`、`npm run build`，再决定是否提交。用户没有要求此刻发布。

## 给 Antigravity 的当前任务

接手后先读取本文件和 `AGENTS.md`，查看 `git status`、当前 `main` 与远端，再确认编辑器运行状态。保留所有未提交修改。首先核对首页照片编辑窗口从选择到保存、刷新和页面预览的完整链路，修复尚未完成的部分，并向用户报告检查结果。未经用户明确要求不要推送或发布。
