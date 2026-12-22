import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AnswerPicture, type DocSection, LANGUAGES, splitPage } from '@plastic-barrel/core';

/**
 * The sections of the user documentation in `dir` (`docs/user`), read once at the start. None when
 * the folder is not there: the farm then answers nothing about the documentation.
 */
export function loadPages(dir: string): DocSection[] {
  return LANGUAGES.flatMap((language) => {
    const cwd = join(dir, language);
    if (!existsSync(cwd)) return [];
    return globSync('*/*.md', { cwd })
      .sort()
      .flatMap((file) =>
        splitPage(readFileSync(join(cwd, file), 'utf8'), {
          page: file.replaceAll('\\', '/').replace(/\.md$/, ''),
          language,
        }),
      );
  });
}

/**
 * Where the docs site built in `dist` serves each screenshot of `docs/user/screenshots`, by its file
 * such as `en/farm.png`; the build gives them hashed names and writes this list. None without a site.
 */
export function loadScreenshots(dist: string): Map<string, Omit<AnswerPicture, 'alt'>> {
  const file = join(dist, 'screenshots.json');
  if (!existsSync(file)) return new Map();
  const list = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    { file: string; width: number; height: number }
  >;
  return new Map(
    Object.entries(list).map(([name, { file: at, width, height }]) => [
      name,
      { path: `/docs/${at}`, width, height },
    ]),
  );
}

/** The address of a section on the documentation site this server serves. */
export function sectionPath({ language, page, anchor }: DocSection): string {
  const prefix = language === 'en' ? '' : `${language}/`;
  return `/docs/${prefix}${page}${anchor === null ? '' : `#${anchor}`}`;
}
