import { describe, expect, it } from 'vitest';
import { sidebarFromContents } from './sidebar.ts';

const README = `---
title: Caring for the cats
---

# Caring for the cats

Read these in order. [Українською](uk/README.md)

## Getting started

From a box to a purring farm.

1. [Meet the cats](en/getting-started/meet.md): who is who, and the
   words the other pages use.
2. [Feed Whiskers](en/getting-started/feed.md): the bowl.

## Running the house

- [Open the cat flap](en/house/flap.md): in and out.
`;

describe('the sidebar from a table of contents', () => {
  it('makes a group of each heading and a link of each list item, in order', () => {
    expect(sidebarFromContents(README, '')).toEqual([
      {
        text: 'Getting started',
        items: [
          { text: 'Meet the cats', link: '/getting-started/meet' },
          { text: 'Feed Whiskers', link: '/getting-started/feed' },
        ],
      },
      { text: 'Running the house', items: [{ text: 'Open the cat flap', link: '/house/flap' }] },
    ]);
  });

  it('takes the links of a README in a folder as relative to that folder', () => {
    const uk = '## Початок\n\n1. [Знайомство](getting-started/meet.md): хто є хто.\n';
    expect(sidebarFromContents(uk, 'uk/')).toEqual([
      { text: 'Початок', items: [{ text: 'Знайомство', link: '/uk/getting-started/meet' }] },
    ]);
  });

  it('leaves out links that sit in prose and lists before the first heading', () => {
    expect(
      sidebarFromContents('- [Elsewhere](elsewhere.md)\n\n## Empty\n\nNo list.\n', ''),
    ).toEqual([]);
  });
});
