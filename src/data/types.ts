// 照片墙数据结构定义（M2 / T2.1）
// 数据文件：src/data/photos.json（由 scripts/process-photos.mjs 生成与追加）

/** 照片分类：slug 为 URL 与目录用的英文标识，label 为展示用名称 */
export interface Category {
  slug: string;
  label: string;
  /** 相册简介（可选） */
  description?: string;
  /** 相册封面照片 id（可选；缺省时取相册内最新照片） */
  coverPhoto?: string;
}

/** photos.json 的顶层结构 */
export interface PhotosData {
  /** 站点级分类列表（顺序即展示顺序） */
  categories: Category[];
  /** 照片条目列表 */
  photos: PhotoEntry[];
}

/** 单张照片条目 */
export interface PhotoEntry {
  /** 唯一 id：分类 slug + 原图文件名（不含扩展名），如 "travel/20261126-01" */
  id: string;
  /** 分类 slug，必须是 categories 中已声明的 */
  category: string;
  /** 原始文件名（含扩展名），仅存档用 */
  filename: string;
  /** 标题（必填） */
  title: string;
  /** 拍摄地点（人工填写的纯地名文本，不含 GPS，可选） */
  location?: string;
  /** 标签列表（可选） */
  tags?: string[];
  /** 即使未精选也保留超清档，配对实况时跳过额外压缩。 */
  fullQuality?: boolean;
  /** 无障碍替代文本，必须是有意义的描述（必填，校验会强制） */
  alt: string;
  /** 说明文字（可选，空字符串表示没有） */
  description: string;
  /** 是否精选（首页精选区展示） */
  featured: boolean;
  /**
   * 相册内的自定义排序权重：数值越小越靠前。
   * 仅在编辑器里拖动/上下移动过照片后写入；未设置时按拍摄日期倒序。
   */
  order?: number;
  /** 入库时间（编辑器上传时写入，ISO 8601），用于按添加时间排序 */
  addedAt?: string;
  /** 拍摄日期，来自 EXIF DateTimeOriginal，格式 YYYY-MM-DD；缺失时回退到文件修改日期 */
  takenAt: string;
  /** 日期来源：exif（EXIF 日期）或 mtime（文件修改时间回退） */
  dateSource: 'exif' | 'mtime';
  /** 处理后图片的绝对宽高（按 EXIF 方向旋转后的尺寸） */
  width: number;
  height: number;
  /**
   * 多尺寸图片 srcset 来源（相对站点根）。
   * 键为宽度档位（400/800/1200/1600/2400，源图较窄时缺高档位）；
   * 由构建时按浏览器偏好选择格式。
   */
  src: Record<number, { avif: string; webp: string }>;
  /** 有配套实况视频，文件位于照片派生目录下的 live.mp4 */
  live?: true;
  /** 主色（取图中心区域均值），用作加载占位背景，#RRGGBB */
  dominantColor: string;
}
