# M0 / M1 / M2 里程碑检查方案

> 用途：交给 Codex 执行的逐项检查单。
> 规则（对应 AGENTS.md 协作原则第 3 条）：
> 1. **每一项都必须实际运行命令，并贴出真实输出作为证据**——不接受「应该可以」「已检查过」。
> 2. 任何一项失败：停止后续检查，定位原因，给出修复方案（先给计划，确认后再改代码）。
> 3. 全部通过后，输出一张结果汇总表：`编号 | 结果(PASS/FAIL) | 证据摘要`。
> 4. 检查过程**不得修改任何已提交的代码或数据文件**；需要临时文件时放到 /tmp 或检查后清理，结束时 `git status` 必须干净。
> 5. 环境要求：Node ≥ 20；`exiftool`（验收 X1 需要，`brew install exiftool`）。

## 0. 环境准备（先跑一遍）

```bash
node -v                      # 期望 ≥ 20
npm install                  # 期望 0 新增包、0 漏洞告警可忽略；失败即停止
git status                   # 期望：干净（或只有本次检查产生的待清理文件）
git log --oneline --decorate # 期望看到 tag v0.1.0 与 v0.2.0
```

## M0 项目准备检查

| 编号 | 检查项 | 命令 / 方法 | 通过标准 |
| --- | --- | --- | --- |
| M0-1 | 仓库可克隆、历史完整 | `git log --oneline --all`；`git tag -l` | 至少 2 个里程碑提交；tag `v0.1.0`、`v0.2.0` 存在 |
| M0-2 | originals/ 不进 Git | `git check-ignore -v originals/test.jpg`（先 `touch originals/test.jpg` 再删） | 命中 `.gitignore` 的 `originals/` 规则 |
| M0-3 | .env 不进 Git | `git check-ignore -v .env` | 命中 `.env` 规则；且 `git ls-files \| grep -c '^\.env$'` 为 0 |
| M0-4 | README 覆盖四件事 | `grep -nE '本地运行|添加照片|部署|回滚' README.md` | 四个标题都存在，且各自有可执行的命令或步骤 |
| M0-5 | 文档齐全 | `ls docs/PROJECT_PLAN.md AGENTS.md docs/STYLE_GUIDE.md docs/SITE_CONTENT.md` | 4 个文件都存在 |
| M0-6 | 原图备份提醒到位 | `grep -n '备份' README.md originals/.gitkeep docs/PROJECT_PLAN.md` | README 与 originals/.gitkeep 中都有「仓库外备份」提示 |

## M1 工程骨架与设计系统检查

| 编号 | 检查项 | 命令 / 方法 | 通过标准 |
| --- | --- | --- | --- |
| M1-1 | 依赖与脚本齐全 | `node -e "const p=require('./package.json');console.log(JSON.stringify(p.scripts))"`；`node -e "console.log(require('astro/package.json').version)"` | scripts 含 dev/build/preview/check/photos；astro 为 7.x |
| M1-2 | 构建零错误零警告 | `npm run build` | 退出码 0；输出无 warning/error；生成 3 个页面（/、/about、/404） |
| M1-3 | 类型检查零错误零警告 | `npm run check` | 0 errors / 0 warnings / 0 hints |
| M1-4 | 开发服务器可启动 | `npm run dev`（后台）+ `curl -s -o /dev/null -w '%{http_code}' http://localhost:4321/` | 返回 200 |
| M1-5 | 三宽度无横向滚动（静态审计） | `npm run build` 后：`grep -oE '(min-width|width)\s*:\s*[0-9]+px' dist/_astro/*.css \| grep -v 1px` 与 `grep -c '100vw' dist/_astro/*.css` | 除 .visually-hidden 的 1px 外无固定像素宽度；无 100vw |
| M1-6 | 深浅色对比度 ≥ 4.5:1 | 读取 `src/styles/tokens.css` 的 8 个颜色变量，用任意对比度工具（或手算相对亮度比）验证：正文/背景、次要文字/背景、主色/背景（浅色与深色各一组） | 4 组对比度全部 ≥ 4.5:1 |
| M1-7 | 页面骨架完整 | `grep -c 'skip-link\|aria-label="主导航"\|id="main-content"' dist/index.html` | 跳到主内容链接、导航 aria-label、main 锚点都存在 |
| M1-8 | 设计 token 唯一来源 | `grep -rnE '#[0-9a-fA-F]{6}' src/components src/pages src/styles/global.css \| grep -v tokens.css \| grep -v data-astro` | 组件与全局样式中无硬编码十六进制颜色（tokens.css 与照片主色内联样式除外） |
| M1-9 | CI 配置存在且语法正确 | `ls .github/workflows/ci.yml` + `node -e "require('yaml')"` 不可用时改用 `npx --yes yaml-lint .github/workflows/ci.yml` 或人工核对：触发器 push+PR to main、步骤 checkout→setup-node(22)→npm ci→check→build | 文件存在，步骤齐全，Node 版本固定 |
| M1-10 | 占位页面齐全 | `curl -s http://localhost:4321/about \| grep -o '<title>[^<]*'`；`curl -s -o /dev/null -w '%{http_code}' http://localhost:4321/no-such-page` | /about 返回 200 且有独立标题；不存在路径返回 404 状态码 |
| M1-11 | 页面 JS 体积（提前验证 P4） | `find dist -name '*.js' -exec gzip -c {} + \| wc -c` | gzip 后 ≤ 100 KB（当前期望为 0 或极小） |

## M2 照片数据与图片处理管线检查

> 前置：`originals/` 下需要有样图。本仓库已生成 10 张样图（`scripts/make-sample-photos.mjs`）。
> 若 originals/ 为空，先运行 `node scripts/make-sample-photos.mjs` 再生成。

| 编号 | 检查项 | 命令 / 方法 | 通过标准 |
| --- | --- | --- | --- |
| M2-1 | 管线可运行 | `npm run photos` | 退出码 0；输出「新增/更新/跳过/移除」统计；最后 `[validate] 通过` |
| M2-2 | 产物无 GPS / 无隐私元数据 | `exiftool -r -gps:all public/photos`；再 `find public/photos -type f \( -name '*.avif' -o -name '*.webp' \) -exec exiftool -s -G1 {} + \| grep -iE 'gps|make|model|datetime' \| head` | 第一条命令 0 输出；第二条命令 0 输出（连相机型号、日期都不保留） |
| M2-3 | w1600 单张体积 ≤ 400 KB | `find public/photos -name 'w1600.*' -exec ls -la {} + \| awk '{if ($5 > 409600) print "FAIL", $9, $5}'` | 无 FAIL 行；贴出最大的 3 个文件体积作为证据 |
| M2-4 | 幂等：复跑零变化 | ① `find public/photos -type f \( -name '*.avif' -o -name '*.webp' \) -exec md5 {} + \| sort > /tmp/before.txt` ② `time npm run photos` ③ 同样命令生成 /tmp/after.txt ④ `diff /tmp/before.txt /tmp/after.txt` | ② 显示「跳过 N（未变化）」且 N = 样图总数；④ 无 diff；耗时远小于首次处理 |
| M2-5 | 幂等：修改原图触发重新生成 | ① 记录某张 w400.webp 的 md5 ② 修改其原图（如 `node -e "require('sharp')('originals/xxx.jpg').jpeg({quality:92}).toFile('/tmp/m.jpg')"` 后覆盖回去）③ `npm run photos` | ② 后该张显示「更新 1」而非「跳过」；其余照片仍跳过 |
| M2-6 | 原图删除触发清理 | ① 移走某张原图到 /tmp ② `npm run photos` ③ 检查 `src/data/photos.json` 与 `public/photos` | ② 显示「移除 1」；③ 数据文件中无该条目，public 下对应目录已删除；然后把原图放回再跑一次恢复 |
| M2-7 | 缺 alt 校验报错 | ① `node -e` 把某条目的 alt 置空并写回 photos.json ② `node scripts/validate-photos.mjs` | 退出码 1；错误信息指名具体照片 id 与「缺少 alt」；然后恢复 alt 再跑一次，应通过 |
| M2-8 | id 重复校验 | ① 复制一条照片条目、保持相同 id 写回 ② `node scripts/validate-photos.mjs` | 退出码 1，提示「id 重复」；恢复后通过 |
| M2-9 | 未知分类校验 | ① 把某条目的 category 改成未声明的 slug 写回 ② 跑 validate | 退出码 1，提示该分类未声明并列出已有分类；恢复后通过 |
| M2-10 | src 文件存在性校验 | ① 把某条 src.400.avif 路径改成不存在的 ② 跑 validate | 退出码 1，提示文件不存在；恢复后通过 |
| M2-11 | 方向正确（含 EXIF 旋转） | `node -e` 读 photos.json 与 public/photos 下 w400.webp 的实际宽高，逐张比较宽高比 | 10/10 宽高比一致；**travel/sample-rot6-05 必须是横图（宽>高）**，证明 Orientation 6 被正确旋转 |
| M2-12 | 小图不放大 | 检查 `cycling/sample-small-10` 的 src 与 public 产物 | src 只有 400 档；public 下只有 w400.* 两个文件；w400 实际宽度 = 400（原图 640 缩到 400，未放大到更高档） |
| M2-13 | 拍摄日期来源正确 | 读 photos.json：有 EXIF 日期的样图 takenAt 应等于 EXIF 日期；travel/sample-vert-06（无 EXIF）takenAt 应为文件修改日期 | 逐张核对并贴出对照表 |
| M2-14 | 首页真实渲染 10 张 | `npm run build` 后 `grep -o '<img' dist/index.html \| wc -l`；抽查 1 个 img 标签 | 10 个 img；标签含 srcset（avif+webp 双格式）、sizes、width、height、alt（非空且非 id）、loading="lazy" |
| M2-15 | alt 覆盖率 | `node -e` 读 photos.json 统计 alt 为空或与 id 相同的条数 | 0 条（当前样图 alt 已填写；若站长替换真图后重跑，此检查用于拦截漏填） |
| M2-16 | 元数据合并保护用户填写 | ① 给某张填写 title/alt ② 重跑 `npm run photos` | 重跑后 title/alt 保持用户填写值，未被重置为默认 |
| M2-17 | 产物总量可控 | `du -sh public/photos`；`find public/photos -type f \| wc -l` | 10 张样图 ≈ 260 KB / 56 文件（含 .meta.json 缓存）；贴出实际值 |

## 最终汇总要求

检查完成后输出：

1. **结果汇总表**：`编号 | PASS/FAIL | 证据摘要（关键输出 1–3 行）`
2. **失败项清单**（如有）：每项给出根因分析 + 修复计划（改哪些文件、为什么），**等确认后再动手**
3. **git 状态**：`git status` 输出，必须干净（检查中产生的临时改动全部还原）
4. **风险提示**（如有）：检查中发现的隐患（例如某体积接近阈值、某依赖版本较旧）
