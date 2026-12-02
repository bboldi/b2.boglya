export function slugify(name: string, taken: (s: string) => boolean): string {
  const base = name.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'app';
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const s = `${base.slice(0, 40 - String(n).length - 1).replace(/-+$/, '')}-${n}`;
    if (!taken(s)) return s;
  }
}
