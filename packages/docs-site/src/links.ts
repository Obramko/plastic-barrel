import { posix } from 'node:path';

/** Where a link that leaves the user documentation goes: the file on the repository's main branch. */
export const REPOSITORY = 'https://github.com/Obramko/plastic-barrel';

/**
 * The address on the site of a page of `docs/user`, given by its path there. The two READMEs are the
 * home pages of the two languages, and English pages drop their `en/`, so a page and its translation
 * differ only by `/uk/` at the start and the site's language switch finds one from the other.
 */
export function sitePath(sourcePath: string): string {
  const page = sourcePath
    .replace(/\.md$/, '')
    .replace(/(^|\/)README$/, '$1')
    .replace(/^en\//, '');
  return `/${page}`;
}

/** The rewrites that give each page the address `sitePath` names, as the generator takes them. */
export const REWRITES = {
  'README.md': 'index.md',
  'uk/README.md': 'uk/index.md',
  'en/:page*': ':page*',
};

/**
 * The address a link in a page of `docs/user` takes on the site. The pages are written to read on
 * GitHub, so they link to each other by their paths in the repository, and some link to files outside
 * the docs, such as an ADR or the nginx config. On the site a page link becomes the page's address,
 * and a file outside the docs opens on GitHub.
 */
export function siteHref(href: string, pagePath: string, root: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/'))
    return href;
  const [path = '', ...rest] = href.split('#');
  const hash = rest.length > 0 ? `#${rest.join('#')}` : '';
  const target = posix.resolve(posix.dirname(pagePath), path);
  if (target !== root && !target.startsWith(`${root}/`)) {
    const repoRoot = posix.resolve(root, '../..');
    return `${REPOSITORY}/blob/main/${posix.relative(repoRoot, target)}${hash}`;
  }
  if (!target.endsWith('.md')) return href;
  return `${sitePath(posix.relative(root, target))}${hash}`;
}
