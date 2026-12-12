# 照片墙交接入口

功能基线为 v0.13.1（起始 v0.12.0 `3e92c4f`），含站长本地保存的「一尺花园／大零号湾店」与已处理照片。版本变化见 [迭代说明](ITERATION_SUMMARY.md)。

## 接手和运行

1. 阅读 [AGENTS.md](../AGENTS.md) 和 [README.md](../README.md)。准备 Node 22.23.4 或兼容的较新版本及 ExifTool。
2. 在解压后的项目根目录执行以下命令。自检会检查 Git 基线标签和原图目录占位文件。

   ```bash
   git init
   git add .
   git -c user.name="Handoff" -c user.email="handoff" commit -m "Import photo wall handoff"
   git tag handoff-v0.12.0
   npm ci
   npm run verify
   ```

3. 用 `npm run dev` 打开网站。用 `npm run editor` 打开 [本地相册编辑器](http://127.0.0.1:4324/)。
4. 如需发布，按 [部署手册](../docs/DEPLOY.md#本地编辑器发布) 配置 Wrangler 和 Cloudflare Pages 目标。发布窗口会验收、构建并上传整个站点。

## 修改入口

| 任务 | 对应文件 |
| --- | --- |
| 照片、分组、说明与感悟 | 编辑器会更新 `src/data/photos.json`、`src/data/album-sections.json` 和 `public/photos/`。 |
| 博客文章 | `src/content/blog/*.md` |
| 站名与介绍 | `src/data/site.ts` |
| 页面、主题及灯箱 | `src/pages/`、`src/styles/`、`src/islands/lightbox.ts` |
| 编辑器和公网发布 | `scripts/editor/` |
| 验收 | `scripts/verify.mjs` |

交接包随附网站使用的照片产物。请用网页编辑器单独添加新照片。只有在完整原图已备份且可用时才运行 `npm run photos`，因为全库同步会移除缺少原图的照片条目。

修改后运行 `npm run verify`，更新 [BUILD_NOTE.md](BUILD_NOTE.md)。项目规划、验收清单和样图生成脚本仍供回归验证使用。
