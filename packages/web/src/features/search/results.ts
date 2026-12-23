import { otherLayout, SEARCH_MATCHES, type SearchResults } from '@plastic-barrel/core';
import type { NavItem } from '../../app/navItems.tsx';
import { findPages, type PageHit } from './pages.ts';
import type { SearchAnswer, SearchHit, SearchKind } from './searchQuery.ts';

/** Rows a section shows before "8 more", and rows it, or the one list, shows after or before that. */
export const SHOWN = 5;
export const LOADED = 20;

export type Kind = 'page' | SearchKind;

export type Found =
  | { kind: 'page'; item: NavItem }
  | { [K in SearchKind]: { kind: K; hit: SearchHit } }[SearchKind];

/** Rows under one heading, or all of them under none. */
export interface Group {
  kind: Kind | null;
  rows: Found[];
  /** How many more there are behind a "more" row; 0 when every row there is stands here. */
  more: number;
  /** All matches there are, for the line that asks for a longer text; null when nothing is missing. */
  tooMany: number | null;
}

/** What a text found: pages from the browser, the rest from the server. */
export interface Findings {
  /** The text that was searched, in the other keyboard layout when nothing matched as typed. */
  query: string;
  pages: PageHit[];
  sections: SearchAnswer['sections'];
}

/**
 * Puts the browser's pages and the server's answer together. The other keyboard layout counts only
 * when nothing at all matched as typed, a page included. `answer` is null when the server failed.
 */
export function findingsOf(
  text: string,
  items: readonly NavItem[],
  answer: SearchAnswer | null,
): Findings {
  const pages = findPages(text, items);
  const sections = answer?.sections ?? [];
  const asTyped = answer === null || answer.query === text ? sections : [];
  if (pages.length > 0 || asTyped.length > 0) return { query: text, pages, sections: asTyped };
  const other = otherLayout(text);
  if (other === null) return { query: text, pages: [], sections: [] };
  const otherPages = findPages(other, items);
  return otherPages.length === 0 && sections.length === 0
    ? { query: text, pages: [], sections: [] }
    : { query: other, pages: otherPages, sections };
}

interface Ranked {
  found: Found;
  rank: number;
  archived: boolean;
}

/**
 * The findings as the person chose to see them: a group per kind, or one list with the best match
 * first and what is archived last. `opened` holds the groups shown whole; the one list is `null`.
 */
export function arrange(
  { pages, sections }: Findings,
  view: SearchResults,
  opened: ReadonlySet<Kind | null>,
): Group[] {
  const groups = [
    {
      kind: 'page' as const,
      total: pages.length,
      rows: pages.map(
        ({ item, match }): Ranked => ({
          found: { kind: 'page', item },
          rank: SEARCH_MATCHES.indexOf(match),
          archived: false,
        }),
      ),
    },
    ...sections.map(({ kind, total, hits }) => ({
      kind,
      total,
      rows: hits.map(
        (hit): Ranked => ({
          found: { kind, hit } as Found,
          rank: SEARCH_MATCHES.indexOf(hit.match),
          archived: hit.archived,
        }),
      ),
    })),
  ].filter((group) => group.rows.length > 0);
  if (view === 'sections') {
    return groups.map(({ kind, total, rows }) => {
      return grouped(kind, rows, total, opened.has(kind) ? LOADED : SHOWN);
    });
  }
  // The sort keeps the sections' order between equals.
  const rows = groups
    .flatMap((group) => group.rows)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.rank - b.rank);
  if (rows.length === 0) return [];
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  return [grouped(null, rows, total, opened.has(null) ? rows.length : LOADED)];
}

function grouped(kind: Kind | null, rows: Ranked[], total: number, limit: number): Group {
  const shown = rows.slice(0, limit);
  const hidden = rows.length > shown.length;
  return {
    kind,
    rows: shown.map((row) => row.found),
    more: hidden ? total - shown.length : 0,
    tooMany: !hidden && total > shown.length ? total : null,
  };
}
