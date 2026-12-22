import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { githubSlug as siteSlug } from '../../../docs-site/src/slug.ts';
import type { Language } from '../settings.ts';
import { type DocSection, githubSlug, searchSections, splitPage, wordScores } from './sections.ts';

const PAGE = `---
title: Feed the cats
description: When and how.
---

# Feed the cats

Cats eat twice a day. See [the bowls](bowls.md#wash).

## The bowls

![A bowl](bowl.png)

Wash them.

\`\`\`bash
# not a heading
\`\`\`

## In the evening

### The bowls

Fill them again.
`;

const at = { page: 'daily/feed', language: 'en' as const };

describe('splitPage', () => {
  it('cuts a page at its headings, with their anchors', () => {
    const sections = splitPage(PAGE, at);
    expect(sections.map(({ heading, anchor }) => [heading, anchor])).toEqual([
      ['Feed the cats', null],
      ['The bowls', 'the-bowls'],
      ['The bowls', 'the-bowls-1'],
    ]);
    expect(sections[0]).toMatchObject({ ...at, title: 'Feed the cats' });
  });

  it('drops pictures and addresses and keeps the words of links', () => {
    const [intro, bowls] = splitPage(PAGE, at);
    expect(intro?.text).toBe('Cats eat twice a day. See the bowls.');
    expect(bowls?.text).toBe('Wash them.\n\n```bash\n# not a heading\n```');
  });
});

function docs(language: Language): DocSection[] {
  const root = fileURLToPath(new URL(`../../../../docs/user/${language}/`, import.meta.url));
  return globSync('*/*.md', { cwd: root })
    .sort()
    .flatMap((file) =>
      splitPage(readFileSync(`${root}${file}`, 'utf8'), {
        page: file.replace(/\.md$/, ''),
        language,
      }),
    );
}

// Questions as people ask them, and the pages that answer them.
const UK: [string, string][] = [
  ['як підключити spoolman?', 'spoolman'],
  ['як додати новий принтер', 'printers'],
  ['як запросити людину на ферму', 'first-sign-in'],
  ['бот мовчить уночі, чому', 'telegram-bot|notification-settings|chat-bot'],
  ['як поставити тихі години', 'telegram-bot|notification-settings'],
  ['де міняти котушку', 'spools'],
  ['як зробити бекап', 'docker-compose|file-storage'],
  ['як оновити на нову версію', 'docker-compose|install'],
  ['хочу щоб уночі друкувались довгі плити', 'queues|scheduler'],
  ['як заборонити друк на вихідних', 'holds-and-blocks'],
  ['що означає потребує перевірки', 'checks'],
  ['як підключити планшет біля принтерів', 'kiosk'],
  ['як увійти через гугл', 'google|first-sign-in'],
  ['чому принтер не стартує сам', 'scheduler|confirm-starts|queues'],
  ['як надсилати плити з орки', 'orcaslicer-plugin|slicer-address|first-print'],
  ['як записати брак', 'clear-plates|chat-bot'],
  ['камера в home assistant', 'cameras-in-other-apps'],
  ['як сказати що я піду раніше', 'presence|chat-bot'],
  ['малинка', 'raspberry-pi'],
  ['як увімкнути ші', 'ai-connections'],
  ["скільки пам'яті займають файли", 'file-storage'],
  ['як створити замовлення', 'orders'],
];
const EN: [string, string][] = [
  ['how do I connect spoolman?', 'spoolman'],
  ['add a printer', 'printers'],
  ['invite a person', 'first-sign-in'],
  ['the bot is silent at night', 'telegram-bot|notification-settings|chat-bot'],
  ['change a spool', 'spools'],
  ['make a backup', 'docker-compose|file-storage'],
  ['upgrade to a new version', 'docker-compose|install'],
  ['print long plates at night', 'queues|scheduler'],
  ['no prints on weekends', 'holds-and-blocks'],
  ['tablet next to the printers', 'kiosk'],
  ['why does the printer not start by itself', 'scheduler|confirm-starts|queues'],
  ['send from orca', 'orcaslicer-plugin|slicer-address|first-print'],
  ['record a failed part', 'clear-plates|chat-bot'],
  ['camera in home assistant', 'cameras-in-other-apps'],
  ['raspberry', 'raspberry-pi'],
  ['which ai can I use for free', 'ai-connections'],
  ['create an order', 'orders'],
  ['what is a drop in visit', 'presence|chat-bot'],
];

describe('searchSections', () => {
  it('finds nothing for words no section holds', () => {
    expect(searchSections(splitPage(PAGE, at), 'xylophone zebra')).toEqual([]);
  });

  it('finds a word in another form', () => {
    const sections = splitPage('---\ntitle: Котушки\n---\n\nДе лежать котушки.\n', at);
    expect(searchSections(sections, 'заміни котушку')).toHaveLength(1);
    const [fits, not] = wordScores(['PETG, чорний', 'PETG, білий'], 'чорного петг');
    expect(fits).toBeGreaterThan(0);
    expect(not).toBe(0);
  });

  // The pages are the real ones, so an edit may push one from the sixth place to the seventh: the
  // floor leaves room for that. A real question also brings the model's own words to look for.
  it.each([
    ['uk', UK, 17],
    ['en', EN, 15],
  ] as const)('puts a right page among the first six (%s)', (language, questions, least) => {
    const sections = docs(language);
    const missed = questions.filter(([question, pages]) => {
      const found = searchSections(sections, question).map((s) => s.page.split('/')[1]);
      return !pages.split('|').some((page) => found.includes(page));
    });
    expect(questions.length - missed.length, JSON.stringify(missed)).toBeGreaterThanOrEqual(least);
  });
});

describe('githubSlug', () => {
  it('makes the anchors of the documentation site', () => {
    for (const { heading } of [...docs('uk'), ...docs('en')]) {
      expect(githubSlug(heading)).toBe(siteSlug(heading));
    }
  });
});
