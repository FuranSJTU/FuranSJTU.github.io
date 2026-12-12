# 视觉方向（v0.13.1 定稿）

> 状态：**已实现**，取值以 `src/styles/tokens.css` 为准；改主色或节奏只动 tokens。

## 关键词

- 策展感：留白充足、层级明确，照片是绝对主角，UI 退后
- 克制：无装饰性图形，动效只做「出现」与「确认」，不做循环与弹跳
- 胶片暖调：浅色为暖白纸张，深色为暗室，不是纯灰黑

## 配色

| 角色 | 浅色 | 深色 |
| --- | --- | --- |
| 背景 | `#f8f5ef` 暖白 | `#191613` 暗室 |
| 表面 | `#fffdf8` | `#24201c` |
| 正文 | `#23201d` | `#f1e8dc` |
| 次要文字 | `#63584f` | `#c0b1a3` |
| 强调 | `#94442e` 陶土 | `#efa482` |
| 边框 | `#ded4c8` | `#42372f` |
| 照片叠字 / 遮罩 | `#fdf8f1` / `rgb(16 11 8 / 74%)` | 同左（遮罩加深） |

正文对比度浅色 ≥ 4.5:1，深色 ≥ 6:1（`verify` 每次复算 12 组）。

## 字体

只用系统字体栈，不加载网络字体：

- 界面：`--font-sans`（`-apple-system` … `PingFang SC`）
- 标题与长文：`--font-editorial`（`Songti SC` / `Noto Serif SC` / `Georgia`）
- 字距：标题 `--tracking-heading`（-0.035em）、长文 `--tracking-editorial`、元信息 `--tracking-meta`（0.07em）

## 节奏

- 容器 1400px；照片墙 1200px；文章 672px（`--blog-reading-max`），标题、正文、封面统一到同一栏宽
- 照片网格：手机 2 列 / 平板 3 列 / 桌面 4 列，间距 12→16px
- 圆角：照片与卡片 `--radius-photo`、浮层 `--radius-lg`；阴影三档 `--shadow-sm / md / lg`
- 动效：微交互 150ms、元素进出 280ms、灯箱转场 420ms；缓动 `--ease-out / --ease-in / --ease-in-out / --ease-spring`。减少动态时全部归零。
