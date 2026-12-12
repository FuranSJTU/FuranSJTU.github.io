# 项目说明

个人兴趣爱好照片墙，纯静态站点，部署在 Cloudflare Pages。

# 技术栈

Astro + TypeScript + 原生 CSS（不引入 UI 框架和 CSS 框架）。
图片处理：Node 脚本 + sharp。

# 常用命令

npm install        安装依赖
npm run dev        本地开发（所有 astro 命令经 scripts/run-astro.mjs 包装器运行，自动禁用遥测，受限环境可直接使用）
npm run build      生产构建（必须通过）
npm run check      类型检查与 lint（必须通过）
npm run photos     处理 originals/ 下的新照片（M2 起可用）

# 规范

- 所有图片必须有 alt 文本，来源于 src/data/photos.json
- 图片使用 srcset 与 loading=lazy，首屏前 6 张除外
- 不新增依赖，除非先说明理由并得到确认
- 单个组件文件不超过 200 行
- 颜色、间距、字号只使用 tokens.css 中的变量

# 禁止

- 不得提交 originals/ 和任何 .env 文件
- 不得保留照片中的 GPS 信息
- 不得引入第三方统计脚本，除非任务明确要求
- 不得修改 AGENTS.md
