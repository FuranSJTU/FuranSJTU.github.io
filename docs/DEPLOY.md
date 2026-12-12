# M7 部署上线手册（Cloudflare Pages）

> 本手册覆盖 T7.1–T7.4、T7.6 与第 6 节上线清单中「站长在控制台操作」的部分。
> 代码侧交付物（CI、Node 版本锁定、缓存/安全头、site 单一来源）已入库。

## 0. 上线前本地门槛（必须全绿）

```bash
npm run check    # 类型 + lint，0 error/warning/hint
npm run build    # 构建通过
npm run verify   # 自检门，全部 PASS
```

`verify` 已纳入 GitHub Actions。将 `CI / check & build` 设为 `main` 的必需状态检查，通过 PR 合并发版，以免 Cloudflare Pages 在失败的提交上触发生产构建。

## 1. 平台配置（T7.1）

Cloudflare Pages 直连 GitHub 仓库（推荐，省去 CI 推送 artifact 这一步）：

1. Cloudflare Dashboard → **Workers & Pages → Create → Pages → Connect to Git**。
2. 选择本仓库。
3. 构建设置：
   - **Framework preset**: `Astro`
   - **构建命令（Build command）**: `npm run build`
   - **构建输出目录（Build output directory）**: `dist`
   - **Node 版本**: 在构建变量中设置 `NODE_VERSION=22.23.4`，满足当前锁定的 Astro 的最低要求。
   - Pages 自动安装依赖。GitHub Actions 使用 `npm ci`，依赖版本由锁文件记录。
4. 环境变量（**Settings → Variables and Secrets**，原 **Environment variables**）：
   - `SITE_URL` = `https://<你的项目名>.pages.dev`（production）；预览环境可配置自己的 URL。构建优先读取进程中的变量，本地也可用 `.env`，两者都未设置时使用 localhost。
   - `ASTRO_TELEMETRY_DISABLED` = `1`（双保险；本地已由 `scripts/run-astro.mjs` 注入）

> 关于 `exiftool`：照片管线 `npm run photos` 在本机跑（原图不进仓库、不进 Git），
> 部署只构建已处理好的 `public/photos/` 产物，因此 **CF Pages 构建不需要 exiftool**。
> exiftool 只在 CI（跑 `verify` 的 GPS/日期检查）和本机装。

## 2. 部署流程（T7.4 分支策略）

- **main 分支** → 自动发布到生产域（`*.pages.dev`）。
- **其他分支 / PR** → 自动生成预览链接（CF 控制台 → Deployments 可见），用于第 5 节验收。

发布即回滚就绪：CF Pages 每次部署都保留为独立 Deployment，可一键回退。

## 3. 回滚演练（上线清单第 9 项）

部署新版后，**先做一次回滚演练再绑域名**：

1. 控制台 → 项目 → **Deployments** 列表。
2. 找到当前版本的上一个 Deployment → **⋯ → Promote to production**。
3. 等约 1 分钟，刷新生产域，确认显示的是旧版内容。
4. 再 Promote 回最新版本 → 确认恢复。

> 回滚是「重新指定某个历史构建为当前版本」，秒级、无需重新构建。

## 4. 自有域名与 HTTPS（T7.3，接 pages.dev 后可选）

先用 pages.dev 上线时跳过本节；接入自有域名时：

1. 控制台 → 项目 → **Custom domains → Set up a custom domain** → 填域名。
2. CF 会给出 DNS 记录（CNAME / TXT），在域名所在 DNS 服务商处添加。
3. 等待 CF 签发证书（通常几分钟到几小时）。
4. 统一规范地址：在 **Custom domains** 设置「www / 裸域」其一为 canonical，
   另一个 **Redirect → 301 → canonical**；**HTTP → HTTPS 自动 301**（CF 默认开启）。

## 5. 上线清单（第 6 节）—— 逐项对应

| 清单项 | 谁做 | 状态 / 说明 |
|---|---|---|
| 预览域通过第 5 节全部条目 | 站长 | 部署后在预览链接逐项过（P1/P2/S1 用 PageSpeed Insights，报告存 `docs/reports/`） |
| 自有域名解析 + HTTPS | 站长 | pages.dev 阶段跳过；接域名时见第 4 节 |
| 裸域/www 统一跳转 + HTTP→HTTPS | 站长 | 见第 4 节第 4 步 |
| 404 返回 404 状态码 | 自动 | Astro 生成 `dist/404.html`，用第 7 节命令复核未知路径 |
| sitemap / robots 可访问 | 自动 | 已入库；部署后 `curl` 复核，可选提交搜索引擎站长平台 |
| 分享预览 ≥2 应用验证 | 站长 | og:title/desc/image 已就位（占位图），在微信/Slack/Telegram 等实测 |
| 统计（如选用） | 站长 | 默认不启用（AGENTS.md 禁止第三方统计脚本，除非明确要求） |
| 安全响应头已配置 | 自动 | `public/_headers` 已入库（nosniff/Referrer-Policy/XFO/Permissions-Policy），部署后 `curl -I` 复核 |
| 回滚演练 | 站长 | 见第 3 节 |
| 备份就绪 | 站长 | 见第 6 节 |
| 删除测试照片与占位文案 | 站长 | 真实照片替换后跑 `npm run photos`；占位文案/头像/分享图按 `docs/SITE_CONTENT.md` 覆盖 |

## 6. 备份（T7.6）

- **仓库镜像**：GitHub 仓库本身 + 定期 `git bundle` 导出到仓库外：
  ```bash
  git bundle create photo-wall-$(date +%Y%m%d).bundle --all
  ```
- **原图备份**：`originals/` 不进 Git（体积 + 隐私），**必须**在仓库外再存一份（硬盘 / 网盘）。这是唯一不可再生数据。
- **域名续费提醒**：在域名服务商开自动续费 + 日历提醒续费日。
- **两步验证**：GitHub、Cloudflare、域名服务商三者全部开启 2FA。

## 7. 上线后验证命令

```bash
npm run verify -- --deployment-url "https://your-project.pages.dev"
```

命令检查无扩展名页面及短缓存、自定义 404、安全响应头、静态资产长缓存、canonical/OG、sitemap、robots 和 RSS。验收地址与构建时的规范域不同时，在调用命令前设置构建时使用的 `SITE_URL`。本地安装有 Wrangler 时，可以用 `wrangler pages dev dist --ip 127.0.0.1 --port 8788` 模拟 Pages 响应，再对本机地址运行同一套检查。


## 8. 待站长提供的值（填回本手册）

- [ ] 生产域（pages.dev 或自有）：`SITE_URL = `
- [ ] GitHub 仓库地址：
- [ ] CF Pages 项目名：

## 本地编辑器发布

相册编辑器顶部的「公网发布」会把当前本地内容构建后上传到现有 Cloudflare Pages 项目。一次发布覆盖整个站点，包括所有相册和博客。部署完成不会自动提交 Git，本地修改仍需要按你的备份习惯保存。

首次在终端运行 `wrangler login`，然后在仓库根目录的本地 `.env` 添加这两行。用 Cloudflare 控制台中的实际项目名与生产分支填写。编辑器页面无需输入令牌。

```dotenv
ALBUM_PAGES_PROJECT=你的项目名
ALBUM_PAGES_BRANCH=main
```

已有编辑器运行时，先在它的终端按 Ctrl+C，再双击 `打开相册编辑器.command` 或运行 `npm run editor`。Wrangler 要在 PATH 上，或用 `ALBUM_WRANGLER` 指定可执行文件的绝对路径。默认规范域为项目的 `pages.dev` 域名。使用自定义域时设置 `ALBUM_PUBLIC_URL=https://你的域名`。

打开 [本地编辑器](http://127.0.0.1:4324/)，保存修改，核对「公网发布」显示的项目、分支和域名，然后点「检查并发布」。验收通过后才构建和上传。Cloudflare 返回成功后，可以用页面的链接打开此次部署，在目标域名检查内容。用 Git 集成自动部署同一生产站时，记得同步备份本地修改，避免后续 Git 构建覆盖手动上传的版本。

## GitHub Pages

GitHub Pages 可作为并行发布入口。首次在仓库 **Settings → Pages → Build and deployment** 将 **Source** 设为 **GitHub Actions**，再推送到 `main`，或在 Actions 中手动运行 `CI`。发布步骤会等待现有验收通过，只上传 `dist/` 静态站点。

工作流从 Pages 读取站点域名和子路径，默认项目地址为 `https://furansjtu.github.io/furan-photo-blog/`。如需本地验证同样的构建：

```bash
SITE_URL=https://furansjtu.github.io SITE_BASE_PATH=/furan-photo-blog npm run build
```

Cloudflare 与本地开发可继续使用根路径。相册编辑器仍在本机运行。
