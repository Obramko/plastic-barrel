import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkUserDocs, gitBlobId, stampTranslation } from './check.ts';

function tree(files: Record<string, string | Uint8Array>): string {
  const root = mkdtempSync(join(tmpdir(), 'pb-user-docs-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function en(body = '', title = 'Add a printer'): string {
  return `---\ntitle: ${title}\ndescription: How to add one.\n---\n\n# ${title}\n\n${body}\n`;
}

function uk(english: string, body = '', translates = gitBlobId(Buffer.from(english))): string {
  return `---\ntitle: Додати принтер\ndescription: Як додати.\ntranslates: ${translates}\n---\n\n${body}\n`;
}

/** A page pair with fresh stamps, ready to drop into `tree`. */
function pair(path: string, enBody = '', ukBody = ''): Record<string, string> {
  const english = en(enBody);
  return { [`en/${path}`]: english, [`uk/${path}`]: uk(english, ukBody) };
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe('gitBlobId', () => {
  it('matches git hash-object', () => {
    expect(gitBlobId(Buffer.from('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('hashes the bytes as they are, line endings included', () => {
    expect(gitBlobId(Buffer.from('hello\r\n'))).not.toBe(gitBlobId(Buffer.from('hello\n')));
  });
});

describe('checkUserDocs', () => {
  it('passes a clean tree', async () => {
    const root = tree(pair('getting-started/printers.md'));
    expect(await checkUserDocs(root, { shots: null })).toEqual([]);
  });

  it('reports an English page without a Ukrainian twin', async () => {
    const root = tree({ 'en/getting-started/printers.md': en() });
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toEqual([
      expect.objectContaining({ level: 'error', file: 'en/getting-started/printers.md' }),
    ]);
    expect(findings[0]?.message).toContain('uk/getting-started/printers.md');
  });

  it('reports a Ukrainian page without an English one', async () => {
    const root = tree({ 'uk/getting-started/printers.md': uk(en()) });
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toEqual([
      expect.objectContaining({ level: 'error', file: 'uk/getting-started/printers.md' }),
    ]);
    expect(findings[0]?.message).toContain('en/getting-started/printers.md');
  });

  it('pairs the table of contents with uk/README.md', async () => {
    const english = en();
    expect(
      await checkUserDocs(tree({ 'README.md': english, 'uk/README.md': uk(english) }), {
        shots: null,
      }),
    ).toEqual([]);
    expect(await checkUserDocs(tree({ 'README.md': english }), { shots: null })).toEqual([
      expect.objectContaining({ level: 'error', file: 'README.md' }),
    ]);
  });

  it('reports a stale translation with both ids and the diff command', async () => {
    const english = en('New text.');
    const old = gitBlobId(Buffer.from(en('Old text.')));
    const root = tree({ 'en/a.md': english, 'uk/a.md': uk(english, '', old) });
    const now = gitBlobId(Buffer.from(english));
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ level: 'error', file: 'uk/a.md' });
    expect(findings[0]?.message).toContain(old);
    expect(findings[0]?.message).toContain(now);
    expect(findings[0]?.message).toContain(`git diff ${old} ${now}`);
  });

  it('computes the stamp from the bytes on disk, Windows line endings included', async () => {
    const english = en('Text.').replaceAll('\n', '\r\n');
    const root = tree({ 'en/a.md': english, 'uk/a.md': uk(english) });
    expect(await checkUserDocs(root, { shots: null })).toEqual([]);
  });

  it('reports a Ukrainian page without a stamp', async () => {
    const root = tree({
      'en/a.md': en(),
      'uk/a.md': '---\ntitle: А\ndescription: Б.\n---\n',
    });
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toEqual([expect.objectContaining({ level: 'error', file: 'uk/a.md' })]);
    expect(findings[0]?.message).toContain('translates');
  });

  it('reports a missing title or description', async () => {
    const english = '---\ntitle: Only a title\n---\n\nText.\n';
    const root = tree({
      'en/a.md': english,
      'uk/a.md': `---\ndescription: Лише опис.\ntranslates: ${gitBlobId(Buffer.from(english))}\n---\n`,
    });
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toEqual([
      expect.objectContaining({
        level: 'error',
        file: 'en/a.md',
        message: expect.stringContaining('description'),
      }),
      expect.objectContaining({
        level: 'error',
        file: 'uk/a.md',
        message: expect.stringContaining('title'),
      }),
    ]);
  });

  it('reports a page without front matter', async () => {
    const root = tree({ 'en/a.md': '# A\n', 'uk/a.md': '# А\n' });
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings.map((f) => f.file)).toEqual(['en/a.md', 'uk/a.md']);
  });

  it('reports a link to a missing file', async () => {
    const root = tree(pair('a.md', '[x](missing.md)'));
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toEqual([
      expect.objectContaining({
        level: 'error',
        file: 'en/a.md',
        message: expect.stringContaining('missing.md'),
      }),
    ]);
  });

  it('resolves the file part of a link with an anchor or a query', async () => {
    const root = tree({ ...pair('a.md', '[x](b.md#https) [y](b.md?plain=1)'), ...pair('b.md') });
    expect(await checkUserDocs(root, { shots: null })).toEqual([]);
  });

  it('skips external links, anchors on the same page and links inside code', async () => {
    const body = [
      '[x](https://example.com) [m](mailto:cat@example.com) [here](#top)',
      '`[x](not-a-link.md)`',
      '```',
      '[x](also-not-a-link.md)',
      '```',
    ].join('\n');
    const root = tree(pair('a.md', body));
    expect(await checkUserDocs(root, { shots: null })).toEqual([]);
  });

  it('checks links that leave docs/user', async () => {
    const root = tree(pair('getting-started/a.md', '[r](../../../there.md) [g](../../../gone.md)'));
    const there = `${basename(root)}-there.md`;
    writeFileSync(
      join(root, 'en/getting-started/a.md'),
      en(`[r](../../../${there}) [g](../../../gone.md)`),
    );
    writeFileSync(join(dirname(root), there), 'x');
    const english = readFileSync(join(root, 'en/getting-started/a.md'));
    writeFileSync(join(root, 'uk/getting-started/a.md'), uk(english.toString()));
    expect(await checkUserDocs(root, { shots: null })).toEqual([
      expect.objectContaining({
        file: 'en/getting-started/a.md',
        message: expect.stringContaining('gone.md'),
      }),
    ]);
  });

  it('checks reference-style link definitions', async () => {
    const root = tree(pair('a.md', '[x][1]\n\n[1]: gone.md'));
    expect(await checkUserDocs(root, { shots: null })).toEqual([
      expect.objectContaining({ file: 'en/a.md', message: expect.stringContaining('gone.md') }),
    ]);
  });

  it('reports a missing image', async () => {
    const root = tree(pair('getting-started/a.md', '![Luna](../../screenshots/en/luna.png)'));
    expect(await checkUserDocs(root, { shots: null })).toEqual([
      expect.objectContaining({
        file: 'en/getting-started/a.md',
        message: expect.stringContaining('luna.png'),
      }),
    ]);
  });

  it('reports an image of the other language', async () => {
    const root = tree({
      ...pair(
        'getting-started/a.md',
        '![Luna](../../screenshots/uk/luna.png)',
        '![Luna](../../screenshots/en/luna.png)',
      ),
      'screenshots/en/luna.png': png,
      'screenshots/uk/luna.png': png,
    });
    const findings = await checkUserDocs(root, { shots: null });
    expect(findings).toEqual([
      expect.objectContaining({
        file: 'en/getting-started/a.md',
        message: expect.stringContaining('screenshots/uk/'),
      }),
      expect.objectContaining({
        file: 'uk/getting-started/a.md',
        message: expect.stringContaining('screenshots/en/'),
      }),
    ]);
  });

  describe('with a shot list', () => {
    it('passes when every shot has both files', async () => {
      const root = tree({ 'screenshots/en/a.png': png, 'screenshots/uk/a.png': png });
      expect(await checkUserDocs(root, { shots: ['a'] })).toEqual([]);
    });

    it('reports a shot without both files', async () => {
      const root = tree({ 'screenshots/en/a.png': png });
      expect(await checkUserDocs(root, { shots: ['a'] })).toEqual([
        expect.objectContaining({ level: 'error', file: 'screenshots/uk/a.png' }),
      ]);
    });

    it('reports a file that no shot takes', async () => {
      const root = tree({
        'screenshots/en/a.png': png,
        'screenshots/uk/a.png': png,
        'screenshots/en/b.png': png,
      });
      expect(await checkUserDocs(root, { shots: ['a'] })).toEqual([
        expect.objectContaining({ level: 'error', file: 'screenshots/en/b.png' }),
      ]);
    });

    it('warns about a shot over 400 KB', async () => {
      const root = tree({
        'screenshots/en/a.png': new Uint8Array(400 * 1024 + 1),
        'screenshots/uk/a.png': png,
      });
      expect(await checkUserDocs(root, { shots: ['a'] })).toEqual([
        expect.objectContaining({ level: 'warning', file: 'screenshots/en/a.png' }),
      ]);
    });

    it('skips the shot rules without a list', async () => {
      const root = tree({ 'screenshots/en/b.png': png });
      expect(await checkUserDocs(root, { shots: null })).toEqual([]);
    });
  });
});

describe('stampTranslation', () => {
  it('replaces the stamp with the blob id of the English page', async () => {
    const english = en('New.');
    const root = tree({ 'en/a.md': english, 'uk/a.md': uk(english, 'Текст.', 'f'.repeat(40)) });
    const id = await stampTranslation(join(root, 'uk/a.md'));
    expect(id).toBe(gitBlobId(Buffer.from(english)));
    expect(readFileSync(join(root, 'uk/a.md'), 'utf8')).toBe(uk(english, 'Текст.'));
  });

  it('adds a missing stamp at the end of the front matter', async () => {
    const english = en();
    const root = tree({
      'en/a.md': english,
      'uk/a.md': '---\ntitle: А\ndescription: Б.\n---\n\nТекст.\n',
    });
    const id = await stampTranslation(join(root, 'uk/a.md'));
    expect(readFileSync(join(root, 'uk/a.md'), 'utf8')).toBe(
      `---\ntitle: А\ndescription: Б.\ntranslates: ${id}\n---\n\nТекст.\n`,
    );
  });

  it('stamps uk/README.md from the table of contents', async () => {
    const english = en();
    const root = tree({ 'README.md': english, 'uk/README.md': uk(english, '', '0'.repeat(40)) });
    expect(await stampTranslation(join(root, 'uk/README.md'))).toBe(
      gitBlobId(Buffer.from(english)),
    );
  });

  it('refuses a page outside uk/', async () => {
    const root = tree(pair('a.md'));
    await expect(stampTranslation(join(root, 'en/a.md'))).rejects.toThrow(/uk\//);
  });
});

describe('the releases pages', () => {
  const page = (language: string, ...versions: string[]) =>
    `---\ntitle: ${language}\ndescription: ${language}.\n---\n\n${versions
      .map((version) => `## ${version} (2026-12-22)\n\nCats.\n`)
      .join('\n')}`;

  it('need no stamp', async () => {
    const root = tree({
      'en/releases.md': page('en', '0.2.0', '0.1.0'),
      'uk/releases.md': page('uk', '0.2.0', '0.1.0'),
    });
    expect(await checkUserDocs(root, { shots: null })).toEqual([]);
  });

  it('list the same releases', async () => {
    const root = tree({
      'en/releases.md': page('en', '0.2.0', '0.1.0'),
      'uk/releases.md': page('uk', '0.1.0'),
    });
    const [finding] = await checkUserDocs(root, { shots: null });
    expect(finding).toMatchObject({ level: 'error', file: 'uk/releases.md' });
    expect(finding?.message).toContain('0.2.0');
  });
});
