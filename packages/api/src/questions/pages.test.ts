import { fileURLToPath } from 'node:url';
import { searchSections } from '@plastic-barrel/core';
import { expect, it } from 'vitest';
import { loadPages, sectionPath } from './pages.ts';

const docs = fileURLToPath(new URL('../../../../docs/user', import.meta.url));

it('reads every page of both languages and names where a section is', () => {
  const pages = loadPages(docs);
  const sections = pages.filter(({ page }) => page === 'getting-started/spoolman');
  expect(new Set(sections.map(({ language }) => language))).toEqual(new Set(['en', 'uk']));
  const [found] = searchSections(
    pages.filter(({ language }) => language === 'uk'),
    'підключити Spoolman',
    1,
  );
  expect(found && sectionPath(found)).toMatch(/^\/docs\/uk\/getting-started\/spoolman/);
  const english = sections.find(({ language, anchor }) => language === 'en' && anchor !== null);
  expect(english && sectionPath(english)).toBe(`/docs/getting-started/spoolman#${english?.anchor}`);
});

it('has no pages without the folder', () => {
  expect(loadPages('/no/such/scratching-post')).toEqual([]);
});
