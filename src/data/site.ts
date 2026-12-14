// 站点级配置：名称、导航、联系方式等。
// 文案正式稿由站长定稿（见 docs/SITE_CONTENT.md），改这里即可全站生效。

export interface NavItem {
  label: string;
  href: string;
}

export const site = {
  name: '光隙照片集',
  description: '时光匆匆如白驹过隙，总有一些时刻值得记录，值得常常怀念。',
  email: '350256278@qq.com',
  nav: [
    { label: '首页', href: '/' },
    { label: '时间轴', href: '/timeline/' },
    { label: '博客', href: '/blog/' },
    { label: '关于', href: '/about' },
  ] satisfies NavItem[],
} as const;
