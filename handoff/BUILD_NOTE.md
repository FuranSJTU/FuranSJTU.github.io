# BUILD_NOTE — v0.13.1

- 基线 `v0.12.0`（`3e92c4f`）。本版提交由 `git rev-parse 'v0.13.0^{commit}'` 查询。
- 全站统一暖色排版系统，精修照片、导航和博客，增加支持减少动态效果的渐进式灯箱。
- 检查范围包括 M3-1、M3-2、M3-3、M4-2、M6-2、M6-7、M8-5、M8-7、M8-8 和 M8-12。M3-1 同时读取内联和外链 CSS，保留三档列数及图片占位检查。M3-2 检查实际加载顺序，M6-2 同时验两套主题，M6-7 验证首张灯箱缩略图来源。

## 页面与组件

| 范围 | 变化 |
| --- | --- |
| Base、Header、Footer | 系统浅深主题、焦点环、滚动与选区样式。导航有当前页提示及滚动状态，页脚保留联系方式与 RSS。 |
| 首页、PhotoGrid、PhotoCard | 策展式标题和精选开场，统一缩略图节奏，竖图裁切向上取景。前六张立即加载，首张提高请求优先级。 |
| CategoryTabs、SectionedAlbum | 可横滑分类导航、边缘渐隐与选中标记。分组加照片数、分隔和感悟样式，保留原比例网格和锚点。 |
| Lightbox | 缩略图 FLIP、高清解码后替换、方向切换、邻图预载、横滑和下拉关闭。保留键盘、焦点陷阱、返回焦点和深链。 |
| BlogCard、BlogCover、博客列表与正文 | 统一封面比例和卡片层级，优化长文、标题、图片、引用、代码和分隔线。增加随滚动更新的阅读进度。 |
| 关于、404、照片直达页 | 同一版式。404 可以回照片墙或继续读博客，照片直达页保留原有跳转。 |

## 动效与 token

| 动效 | 触发与时长 | 缓动 | 减少动态效果 |
| --- | --- | --- | --- |
| 首页文字 | 首次渲染 280 ms，副标题错峰 60 ms | ease-out | 静态 |
| 导航、链接、卡片 | 滚动线条、下划线和按压 150 ms，封面缩放 420 ms | ease-out | 无位移，状态即时 |
| 卡片滚动与载入 | 非首屏卡片入视口或图片解码完成 280 ms | ease-out | 即时显示 |
| 页面与分类指示线 | 同源原生 View Transitions，页面离开 150 ms、进入 280 ms，分类指示线 280 ms | ease-in、ease-out、ease-in-out | 静态链接直接跳转 |
| 灯箱展开与收回 | 缩略图在视口内时 FLIP 420 ms，否则使用可用的淡入淡出 | ease-out、ease-in-out | 立即开关 |
| 灯箱切换、遮罩、高清替换 | 280 ms，控件交互 150 ms，鼠标静置 3200 ms 后淡出 | ease-out、ease-in | 即时变化，键盘焦点仍可见 |
| 灯箱下拉 | 跟手位移，释放不足阈值时回弹 280 ms | ease-spring | 不跟手位移，手势仍可关闭 |
| 阅读进度 | 跟随滚动直接更新 | 无插值 | 保留进度 |

新增 token 分为暖色表面与遮罩、字号与字距、阴影浮层、点击区域、照片裁切与比例、`--duration-fast/base/slow/stagger/controls`、`--ease-out/in/in-out/spring`、`--motion-enter/lift/slide` 和缩放比例。均集中在 `src/styles/tokens.css`。

## v0.13.1 · 复核与打磨

复核 v0.13.0 时在干净克隆上出现 4 项失败，并发现若干观感问题，本版一并处理。

| 项 | 处理 |
| --- | --- |
| M0-1 缺版本标签 | 补注释标签 `v0.12.0`（`69ff5f7`）与 `v0.13.0`（`9910c3d`），本版另打 `v0.13.1`。 |
| M2-2 / M2-0 缺 ExifTool | 在无 root 的机器上把 ExifTool 13.64 装到 `~/.local/share/exiftool`，并用 `~/.local/bin/exiftool` 包装脚本（`PERL5LIB` 指向其 `lib`）。跑 `verify` 前需把该目录放进 `PATH`。 |
| M6-5 缺原图目录占位 | 为 6 个分类补 `originals/<slug>/.gitkeep`，并在 `.gitignore` 放行 `originals/*/`。 |
| 灯箱取景 | 对话框宽度改为随片幅比例收放（`min(96vw, --lightbox-max, max(--lightbox-min-width, 媒体高 × --photo-ratio))`），媒体区改用 `aspect-ratio: var(--photo-ratio)`，横竖片都不再有黑边；箭头随媒体定位。 |
| 卡片说明 | 不再占据照片下方的白块，改为叠在照片底部的遮罩渐变上，标题与日期只在悬停/聚焦时浮现，触屏常显；占位色到图片的淡入保留。 |
| 首页/分组/文章 | 首页改成非对称两列并加入分层入场；分组序号与粘性分组栏；文章页标题、正文与封面统一到同一栏宽（此前封面比正文宽），博客卡文字改垂直居中。 |
| 拆分 | 文章页样式抽到 `src/styles/article.css`，`blog/[id].astro` 降到约 60 行；`SectionedAlbum.astro` 保持 62 行。 |

新增 token：`--color-on-photo`、`--color-scrim`、`--color-scrim-soft`、`--shadow-text-photo`、`--motion-caption`、`--tracking-caption`、`--article-cover-ratio`、`--lightbox-min-width`、`--lightbox-ratio-default`、`--measure-hero/intro/about/empty`、`--prose-gap/headings-*/list-*/code-*`。均只放在 `tokens.css`，组件通过变量引用；减少动态效果时 `--duration-*` 归零、`--motion-*` 归零、`--scale-*` 归 1。

复核方式：`npm run dev` 下用 1440 / 768 / 390 三档、浅深两套主题、动效开与关共 42 次页面采样，另跑灯箱流程（打开、方向键切换、Esc、深链、焦点回归）与触屏常显检查。CLS 为 0，无横向滚动条与页面报错，首屏 6 张仍为 eager。

回退：`git worktree add /tmp/before v0.13.0` 即可对照旧版；线上从 Cloudflare Pages 部署记录恢复上一版本。

## 验收

```text
npm run check   0 errors / 0 warnings / 0 hints
npm run build   32 页（包含当前本地一尺花园照片）
npm run verify  76 PASS / 0 FAIL
M3-2 | PASS | 首六张 eager
M6-2 | PASS | 浅色最低 5.30:1，深色最低 6.56:1
M8-12 | PASS | 减少动态令牌及组件行数
```

- 开发版运行 1440、768、390 px × 浅深色 × 两种动效设置，覆盖 84 次页面检查。测得 CLS 为 0，无页面横向溢出、无意外控制台错误。404 如预期返回 HTTP 404。键盘与触屏模拟覆盖灯箱切换和关闭，另测了正向和逆向 FLIP。
- 生产构建的 Lighthouse 覆盖首页、迪士尼、文章页各一次桌面与移动端。Performance 99–100，Accessibility 全部 100，CLS 全部 0。三页移动端 LCP 与基线分别为 1.89→1.66、2.24→2.18、0.98→0.90 秒。数据来自本机模拟，真机及线上延迟尚未测量。

## 环境与回退

沿用仓库现有 Node 和 ExifTool，无新依赖。旧浏览器直接使用静态跳转，缩略图不在视口时灯箱收回使用淡出。查看旧版可在独立工作树检出 `v0.12.0`。若已经部署并要回退，从 Cloudflare Pages 部署历史恢复上一版本。本轮为本地交付。
