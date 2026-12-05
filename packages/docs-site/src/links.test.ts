import { describe, expect, it } from 'vitest';
import { siteHref, sitePath } from './links.ts';

const ROOT = '/repo/docs/user';
const page = `${ROOT}/en/running-the-server/file-storage.md`;

describe('addresses on the docs site', () => {
  it('gives a page and its translation the same address but for /uk/', () => {
    expect(sitePath('en/daily-work/clear-plates.md')).toBe('/daily-work/clear-plates');
    expect(sitePath('uk/daily-work/clear-plates.md')).toBe('/uk/daily-work/clear-plates');
  });

  it('makes each README the home page of its language', () => {
    expect(sitePath('README.md')).toBe('/');
    expect(sitePath('uk/README.md')).toBe('/uk/');
  });
});

describe('links on the docs site', () => {
  it('points a link to another page at its address', () => {
    expect(siteHref('../getting-started/install.md#settings', page, ROOT)).toBe(
      '/getting-started/install#settings',
    );
    expect(siteHref('getting-started/install.md', `${ROOT}/uk/README.md`, ROOT)).toBe(
      '/uk/getting-started/install',
    );
    expect(siteHref('en/getting-started/install.md', `${ROOT}/README.md`, ROOT)).toBe(
      '/getting-started/install',
    );
  });

  it('points a table of contents at the home page it becomes', () => {
    expect(siteHref('../../README.md', page, ROOT)).toBe('/');
    expect(siteHref('../README.md#start', `${ROOT}/uk/getting-started/install.md`, ROOT)).toBe(
      '/uk/#start',
    );
  });

  it('sends a link out of the docs to the file in the repository', () => {
    expect(siteHref('../../../adr/0014-file-storage-layer.md', page, ROOT)).toBe(
      'https://github.com/Obramko/plastic-barrel/blob/main/docs/adr/0014-file-storage-layer.md',
    );
    expect(siteHref('../../../../deploy/nginx/plastic-barrel.conf', page, ROOT)).toBe(
      'https://github.com/Obramko/plastic-barrel/blob/main/deploy/nginx/plastic-barrel.conf',
    );
  });

  it('leaves other sites, anchors, addresses and pictures alone', () => {
    for (const href of [
      'https://example.com/cat',
      '#feeding',
      'mailto:whiskers@example.com',
      '../../screenshots/en/farm-phone.png',
    ]) {
      expect(siteHref(href, page, ROOT)).toBe(href);
    }
  });
});
