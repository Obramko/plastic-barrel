import { describe, expect, it } from 'vitest';
import type { Change } from './changes.ts';
import {
  type Notes,
  plainSection,
  putRelease,
  releaseBody,
  releaseSection,
  takeRelease,
  untranslatedSection,
} from './pages.ts';

const change = (number: number | null, type: string, title: string): Change => ({
  number,
  type,
  breaking: false,
  title,
});
const changes = [
  change(158, 'feat', 'filament decides'),
  change(160, 'fix', 'a copied row'),
  change(161, 'feat', 'a camera address'),
];
const notes: Notes = {
  headline: 'The queue picks a printer by its filament.',
  before: [{ title: '', text: 'Add `PB_CAMERA_URL` to `.env`.', prs: [161] }],
  items: [
    { area: 'queue', title: '', text: 'A copied row keeps its colours.', prs: [160] },
    {
      area: 'filament',
      title: 'Filament decides.',
      text: 'Spools change less often.',
      prs: [158, 160],
    },
  ],
};
const release = { version: '0.2.0', date: '2027-01-10', changes };
const PR = 'https://github.com/Obramko/plastic-barrel/pull';

describe('releaseSection', () => {
  it('groups by part of the farm, then by new and fixed', () => {
    expect(releaseSection(notes, { ...release, language: 'en' })).toBe(`## 0.2.0 (2027-01-10)

The queue picks a printer by its filament.

### ⚠️ Before you upgrade

- Add \`PB_CAMERA_URL\` to \`.env\`. ([#161](${PR}/161))

### 🗓️ Queue and starts

#### 🔧 Fixed

- A copied row keeps its colours. ([#160](${PR}/160))

### 🧵 Filament and spools

#### ✨ New

- **Filament decides.** Spools change less often. ([#158](${PR}/158), [#160](${PR}/160))
`);
  });

  it('has Ukrainian headings on the Ukrainian page', () => {
    const page = releaseSection(notes, { ...release, language: 'uk' });
    expect(page).toContain('### ⚠️ Перед оновленням');
    expect(page).toContain('### 🧵 Філамент і котушки\n\n#### ✨ Нове');
  });

  it('escapes markup and writes no dash', () => {
    const page = releaseSection(
      {
        headline: 'A <script> & a *star* — [here](x)',
        before: [],
        items: [
          { area: 'queue', title: '', text: 'Set `<name>` in a_b.\n# No heading', prs: [160] },
        ],
      },
      { ...release, language: 'en' },
    );
    expect(page).toContain('A &lt;script&gt; &amp; a \\*star\\* - \\[here\\](x)');
    expect(page).toContain('- Set `<name>` in a\\_b. # No heading (');
  });
});

describe('the page', () => {
  const page = '---\ntitle: Releases\n---\n\n# Releases\n\nNewest first.\n';
  const old = '## 0.1.0 (2026-12-22)\n\nFirst public release.\n';
  const section = releaseSection(notes, { ...release, language: 'en' });

  it('takes a release on top of the older ones', () => {
    const one = putRelease(page, old);
    const two = putRelease(one, section);
    expect(two.startsWith(page)).toBe(true);
    expect(two.indexOf('## 0.2.0')).toBeLessThan(two.indexOf('## 0.1.0'));
    expect(two.endsWith(old)).toBe(true);
  });

  it('replaces a release that is there already', () => {
    const two = putRelease(putRelease(page, old), section);
    expect(putRelease(two, section)).toBe(two);
  });

  it('gives a release back without its heading', () => {
    const two = putRelease(putRelease(page, old), section);
    expect(takeRelease(two, '0.1.0')).toBe('First public release.');
    expect(takeRelease(two, '0.2.0')).toMatch(/^The queue picks[\s\S]*#160\S+\)$/);
    expect(takeRelease(two, '0.2')).toBeNull();
  });

  it("finds a release in release-please's changelog", () => {
    const changelog = `# Changelog

## [0.2.0](${PR}/compare) (2027-01-10)


### Features

* filament decides

## 0.1.0 (2026-12-22)

First public release.
`;
    expect(takeRelease(changelog, '0.2.0')).toBe('### Features\n\n* filament decides');
  });
});

describe('releaseBody', () => {
  const english = takeRelease(releaseSection(notes, { ...release, language: 'en' }), '0.2.0');
  const ukrainian = takeRelease(releaseSection(notes, { ...release, language: 'uk' }), '0.2.0');
  const plain = '### Features\n\n* filament decides';
  const migrations = '## Database migrations\n\nNone.\n';

  it('folds both languages and the list, and ends with how to upgrade', () => {
    const body = releaseBody({ version: '0.2.0', english, ukrainian, plain, migrations });
    const order = [
      'needs an action before the upgrade',
      '<summary>🇬🇧 English</summary>',
      '<summary>🇺🇦 Українською</summary>',
      '<summary>All changes</summary>\n\n### Features',
      '## Database migrations',
      '## ⬆️ How to upgrade',
      'releases/download/v0.2.0/docker-compose.yml',
      'blob/v0.2.0/docs/user/uk/running-the-server/docker-compose.md#оновлення',
    ].map((text) => body.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('says nothing about an action when there is none', () => {
    const body = releaseBody({
      version: '0.2.0',
      english: 'Faster.',
      ukrainian: 'Швидше.',
      plain,
      migrations,
    });
    expect(body).not.toContain('before the upgrade');
  });

  it('leaves out a translation that failed', () => {
    const missing = untranslatedSection({ version: '0.2.0', date: '2027-01-10' });
    expect(missing).toContain('../en/releases.md#020-2027-01-10');
    const body = releaseBody({
      version: '0.2.0',
      english,
      ukrainian: takeRelease(missing, '0.2.0'),
      plain,
      migrations,
    });
    expect(body).toContain('🇬🇧');
    expect(body).not.toContain('🇺🇦');
  });

  it('shows the plain list as it is when no model wrote the text', () => {
    const section = plainSection({ ...release, language: 'en' });
    expect(section).toContain(`- filament decides ([#158](${PR}/158))`);
    const body = releaseBody({
      version: '0.2.0',
      english: takeRelease(section, '0.2.0'),
      ukrainian: null,
      plain,
      migrations,
    });
    expect(body.startsWith('### Features\n\n* filament decides')).toBe(true);
    expect(body).not.toContain('<details>');
    expect(body).toContain('## ⬆️ How to upgrade');
  });
});
