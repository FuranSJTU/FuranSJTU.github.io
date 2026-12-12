const base = import.meta.env.BASE_URL.replace(/\/$/, '');

/** Prefix site-relative paths for project sites hosted under a subpath. */
export function withBase(url: string): string {
  return url.startsWith('/') && !url.startsWith('//') ? base + url : url;
}
