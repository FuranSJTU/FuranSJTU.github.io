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
  socials: [
    { label: 'X', handle: '@FuranHorse', href: 'https://x.com/furanhorse' },
    { label: 'Facebook', handle: '肖少杰', href: 'https://www.facebook.com/share/1CeH63sgHw/?mibextid=wwXIfr' },
    { label: 'Instagram', handle: '@furan_ins', href: 'https://www.instagram.com/furan_ins/' },
    { label: '小红书', handle: '个人主页', href: 'https://xhslink.com/o/7sYB99S99qf1' },
    { label: '抖音', handle: 'Furan', href: 'https://www.douyin.com/user/MS4wLjABAAAAPZ9dfTOEH8qLDH7OhF17T0ullfXC5K1iCU7fJpdtYCI' },
    { label: '哔哩哔哩', handle: 'furan_BLBL', href: 'https://b23.tv/HYq9ueP' },
  ],
  nav: [
    { label: '首页', href: '/' },
    { label: '时间轴', href: '/timeline/' },
    { label: '博客', href: '/blog/' },
    { label: '关于', href: '/about' },
  ] satisfies NavItem[],
} as const;
