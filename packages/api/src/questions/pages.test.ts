import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchSections } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { COMMAND_SECTIONS, loadPages, loadScreenshots, sectionPath, sectionsFor } from './pages.ts';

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

it('answers how to do a job at a printer from its buttons, not from the commands of the bot', () => {
  const pages = loadPages(docs);
  const anchors = new Set(pages.map(({ anchor }) => anchor));
  expect([...COMMAND_SECTIONS].filter((anchor) => !anchors.has(anchor))).toEqual([]);

  const ukrainian = pages.filter(({ language }) => language === 'uk');
  const found = (kind: 'at_printer' | 'how_to') =>
    sectionsFor(ukrainian, 'Як поміняти філамент на принтері?', kind).map(({ anchor }) => anchor);
  expect(found('how_to')).toContain('скажіть-фермі-що-зробити');
  expect(found('at_printer')).not.toContain('скажіть-фермі-що-зробити');
  expect(found('at_printer')).toHaveLength(6);
});

it('has no pages without the folder', () => {
  expect(loadPages('/no/such/scratching-post')).toEqual([]);
});

describe('where the site serves its screenshots', () => {
  it('is read from the list the build writes, and empty without a site', () => {
    const dist = mkdtempSync(join(tmpdir(), 'pb-screenshots-'));
    expect(loadScreenshots(dist).size).toBe(0);
    writeFileSync(
      join(dist, 'screenshots.json'),
      JSON.stringify({ 'en/wand.png': { file: 'assets/wand.x1.png', width: 3, height: 2 } }),
    );
    expect(loadScreenshots(dist).get('en/wand.png')).toEqual({
      path: '/docs/assets/wand.x1.png',
      width: 3,
      height: 2,
    });
  });
});
