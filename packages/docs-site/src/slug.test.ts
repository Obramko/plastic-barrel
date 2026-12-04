import { describe, expect, it } from 'vitest';
import { githubSlug } from './slug.ts';

describe('heading anchors', () => {
  it('match the anchors GitHub gives the same headings, so links between pages work on both', () => {
    expect(githubSlug("4. Прив'яжіть свій чат")).toBe('4-привяжіть-свій-чат');
    expect(githubSlug('Куди йде плита')).toBe('куди-йде-плита');
    expect(githubSlug('Сторінка «Ферма»')).toBe('сторінка-ферма');
    expect(githubSlug('Feed Whiskers: the bowl, the mat & the time')).toBe(
      'feed-whiskers-the-bowl-the-mat--the-time',
    );
    expect(githubSlug('The `cat_toy` macro')).toBe('the-cat_toy-macro');
  });
});
