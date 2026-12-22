import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DocSection, LANGUAGES, splitPage } from '@plastic-barrel/core';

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

/** The address of a section on the documentation site this server serves. */
export function sectionPath({ language, page, anchor }: DocSection): string {
  const prefix = language === 'en' ? '' : `${language}/`;
  return `/docs/${prefix}${page}${anchor === null ? '' : `#${anchor}`}`;
}
