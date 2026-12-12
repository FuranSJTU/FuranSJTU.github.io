# Copilot 项目说明

个人照片墙「光隙照片集」：Astro + TypeScript + 原生 CSS 的纯静态站点，部署在 Cloudflare（Workers 静态资产，`main` 分支自动构建）。

## 第一个要读的文件

`AGENTS.md` 是项目根规范，**不可修改**。本文件只是给 Copilot 的导读，冲突时以 `AGENTS.md` 为准。

## 技术约束

- 不引入 UI 框架（React/Vue/Svelte）和 CSS 框架（Tailwind 等）
- 不新增依赖，除非先说明理由并得到确认
- 单个组件文件不超过 200 行
- 颜色、间距、字号只用 `src/styles/tokens.css` 里的变量
- 所有图片必须有 alt，文本来自 `src/data/photos.json`
- 图片走 srcset + `loading="lazy"`，首屏前 6 张除外

## 目录结构

- `src/pages/`：路由，`index` 首页、`category/[slug]` 分类、`photo/[...id]` 单图、`blog/` 文章
- `src/components/`、`src/layouts/`：服务端模板，构建时展开成 HTML
- `src/islands/`：唯一会在浏览器执行的 JS（灯箱、卡片动画）
- `src/styles/`：`tokens` → `global` → 页面级 CSS
- `src/data/`：`photos.json`（照片元信息，脚本生成）、`album-sections.json`（迪斯尼分组）、`site.ts` 等配置
- `scripts/`：`process-photos.mjs` 照片管线、`validate-photos.mjs` 校验、`verify.mjs` 上线验收、`editor/` 本地相册编辑器
- `public/photos/<分类>/<id>/`：管线产出的 w400/w800/w1600 × AVIF/WebP
- `originals/`：原图，**永不入库**

## 命令

```
npm run dev      本地开发（http://localhost:4321）
npm run build    生产构建，产物 dist/
npm run check    类型检查，必须 0/0/0
npm run verify   自检门，必须全 PASS
npm run photos   处理 originals/ 新照片并更新 photos.json
npm run editor   本地相册编辑器（http://127.0.0.1:4324）
```

Astro 要求 Node ≥ 22.23.4。本机若系统 Node 偏旧，用 `export PATH="$HOME/.local/node22/bin:$PATH"` 切到便携版再跑。

## 禁止

- 提交 `originals/`、`.env`、`dist/`、`.album-editor-trash/`
- 保留照片 GPS 信息（管线已剥离，别绕过）
- 引入第三方统计脚本
- 修改 `AGENTS.md`

## 内容更新的正常路径

加照片 → `npm run photos` → 补标题/alt/说明 → `npm run dev` 预览 → 提交推送 `main` → Cloudflare 1–2 分钟自动上线。原图不进 Git，生成图和 `photos.json` 进 Git。

说明文档：`docs/DEPLOY.md`（部署与回滚）、`docs/EDITOR_GIT_SYNC.md`（编辑器里的推送）、`docs/STYLE_GUIDE.md`（视觉规范）。
