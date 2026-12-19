# 光隙照片集的 OSS 发布

网站入口仍为 https://furansjtu.github.io/ 。香港桶 furan-photos-sjtu 的 ACL 保持私有，匿名读取范围仅限 photos/*。工作台专用 RAM 身份仅需该路径的 oss:PutObject。凭证保存在本机 ~/.config/furan-photo-blog/oss.json，字段为 id 和 secret，文件权限 600。不要将凭证文件或下载的 CSV 放到仓库中。

## 首次接入

1. 在项目根目录运行 `node scripts/oss.mjs`，检查公开索引及去重后的数量和字节数。
2. 运行 `node scripts/oss.mjs --sample`，只验证三种格式的样本，确认浏览器可以显示 AVIF、WebP 并播放 MP4。此步骤不会更改站点。
3. 样本通过后运行 `node scripts/oss.mjs --sync`，所有新增对象公开校验成功后才写入 src/data/oss.json。运行 `node scripts/oss.mjs --check-manifest` 检查完整性。
4. 确认工作台、正式构建与预览可用。/public/photos/ 已加入 .gitignore，新增文件不会提交到 Git。既有的已跟踪文件仍保留在仓库内作为回退副本，修改它们时 Git 仍会跟踪。不要删除本地文件或改写 Git 历史。
5. 只向 FuranSJTU/FuranSJTU.github.io 的 main 发布。检查 Actions 对应提交、线上图片和实况视频。上线前的空清单继续使用 Pages 本地路径。

## 日常维护

启用后，从工作台点击推送会先同步新增或变化的媒体。同步失败时保留原发布清单并中止推送。开发预览继续读本地文件，正式构建使用清单中的公开地址。GitHub Actions 校验清单后从 Pages 部署包中排除照片目录。

云端按文件内容去重，删除照片或更新实况不会自动删除旧对象。持有原链接的人仍可能读取旧文件，彻底撤回时需要检查是否有其他照片复用，再单独处理。原图、受限分享、回收站和备份不参与同步。

需要回退时先确认本地公开文件齐全，并确保 Git 和 Pages 能容纳恢复的文件。恢复到已验证的旧发布版本或重新构建，保留 OSS 文件供旧链接使用。
