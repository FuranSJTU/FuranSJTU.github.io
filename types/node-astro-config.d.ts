/**
 * astro 配置专用的最小 Node 类型声明。
 *
 * 为什么存在：本仓库未安装 @types/node（不引入新依赖），
 * 而 astro.config.mjs 需要读取 .env 与 Node 内置模块（node:fs / node:path），
 * 否则 `npm run check`（astro check，strict）会报 ts2307（找不到模块）/
 * ts7006（隐式 any）。这里只声明配置用到的最小 API 面，
 * 不影响 src/ 下 Astro 组件的类型检查（它们走 astro/tsconfigs/strict 的 lib）。
 *
 * 若日后安装 @types/node，本文件可删除（真实声明会覆盖此处）。
 */

declare module 'node:fs' {
  export function existsSync(p: string | URL): boolean;
  export function readFileSync(p: string | URL, enc: 'utf8' | 'utf-8'): string;
}

declare module 'node:path' {
  const path: {
    resolve(...segments: string[]): string;
    dirname(p: string): string;
  };
  export default path;
}

declare namespace NodeJS {
  interface ProcessEnv {
    [key: string]: string | undefined;
  }
}

declare const process: {
  env: NodeJS.ProcessEnv;
  execPath: string;
};
