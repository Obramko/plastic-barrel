import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AnswerPicture,
  type DocSection,
  LANGUAGES,
  type QuestionKind,
  searchSections,
  splitPage,
} from '@plastic-barrel/core';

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

/** The sections on giving the bot commands, whose examples name every job at a printer. */
export const COMMAND_SECTIONS: ReadonlySet<string> = new Set([
  'tell-the-farm-what-to-do',
  'what-the-bot-does-with-a-spool',
  'forward-a-customers-message',
  'скажіть-фермі-що-зробити',
  'що-бот-робить-із-котушкою',
  'перешліть-повідомлення-замовника',
]);
const SECTIONS_MAX = 6;

/**
 * The sections that fit a question best. One that asks how to do a job at a printer wants the buttons
 * for it, and the sections on commands would push those out.
 */
export function sectionsFor(
  sections: readonly DocSection[],
  query: string,
  kind: QuestionKind,
): DocSection[] {
  if (kind !== 'at_printer') return searchSections(sections, query, SECTIONS_MAX);
  return searchSections(sections, query, SECTIONS_MAX + COMMAND_SECTIONS.size)
    .filter(({ anchor }) => !COMMAND_SECTIONS.has(anchor ?? ''))
    .slice(0, SECTIONS_MAX);
}

/** The address of a section on the documentation site this server serves. */
export function sectionPath({ language, page, anchor }: DocSection): string {
  const prefix = language === 'en' ? '' : `${language}/`;
  return `/docs/${prefix}${page}${anchor === null ? '' : `#${anchor}`}`;
}
