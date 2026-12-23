import { Dashboard } from '@carbon/icons-react';
import { describe, expect, it } from 'vitest';
import type { NavItem } from '../../app/navItems.tsx';
import { findPages, PAGE_NAMES } from './pages.ts';
import { arrange, type Findings, type Found, findingsOf, type Kind } from './results.ts';
import type { SearchHit } from './searchQuery.ts';

const item = (to: NavItem['to']): NavItem => ({
  to,
  label: PAGE_NAMES[to][0] ?? '',
  icon: Dashboard,
});
const MENU = [item('/'), item('/orders'), item('/calendar')];

const hit = (name: string, match: SearchHit['match'] = 'start', archived = false): SearchHit => ({
  id: name,
  name,
  match,
  archived,
  aside: null,
});
const many = (count: number, match: SearchHit['match'] = 'word') =>
  Array.from({ length: count }, (_, n) => hit(`Mouse ${n + 1}`, match));

const names = (rows: Found[]) =>
  rows.map((row) => (row.kind === 'page' ? row.item.to : row.hit.name));
const none = new Set<Kind | null>();

describe('findPages', () => {
  it('finds a page by its name in either language, only among those in the menu', () => {
    for (const text of ['orders', 'ORD', 'замовлення', 'Замов']) {
      expect(
        findPages(text, MENU).map((page) => page.item.to),
        text,
      ).toEqual(['/orders']);
    }
    expect(findPages('queues', MENU)).toEqual([]);
  });
});

describe('findingsOf', () => {
  const answer = (query: string, found: SearchHit[]) => ({
    query,
    sections: [{ kind: 'printer' as const, total: found.length, hits: found }],
  });

  it('takes the other layout only when no page matches as typed either', () => {
    expect(findingsOf('кал', MENU, answer('rfk', [hit('Rfk')]))).toMatchObject({
      query: 'кал',
      pages: [{ item: { to: '/calendar' } }],
      sections: [],
    });
    expect(findingsOf('ьщгіу', MENU, answer('mouse', [hit('Mouse')]))).toMatchObject({
      query: 'mouse',
      pages: [],
      sections: [{ kind: 'printer' }],
    });
    expect(findingsOf('rfktylfh', MENU, { query: 'rfktylfh', sections: [] })).toMatchObject({
      query: 'календар',
      pages: [{ item: { to: '/calendar' } }],
    });
  });

  it('still finds pages when the server failed', () => {
    expect(findingsOf('orders', MENU, null).pages).toHaveLength(1);
    expect(findingsOf('mouse', MENU, null)).toEqual({ query: 'mouse', pages: [], sections: [] });
  });
});

describe('arrange', () => {
  const findings: Findings = {
    query: 'mouse',
    pages: [{ item: item('/orders'), match: 'inside' }],
    sections: [
      { kind: 'printer', total: 1, hits: [hit('Mouse', 'start')] },
      {
        kind: 'part',
        total: 2,
        hits: [hit('Button of a mouse', 'word'), hit('Mouse old', 'start', true)],
      },
      { kind: 'plate', total: 57, hits: many(20, 'word') },
    ],
  };

  it('by section: five rows of each, the rest behind "more", up to twenty', () => {
    const groups = arrange(findings, 'sections', none);
    expect(
      groups.map(({ kind, rows, more, tooMany }) => [kind, rows.length, more, tooMany]),
    ).toEqual([
      ['page', 1, 0, null],
      ['printer', 1, 0, null],
      ['part', 2, 0, null],
      ['plate', 5, 52, null],
    ]);
    expect(arrange(findings, 'sections', new Set<Kind | null>(['plate'])).at(-1)).toMatchObject({
      more: 0,
      tooMany: 57,
      rows: { length: 20 },
    });
  });

  it('one list: the best match first, equals in the order of the sections, archived last', () => {
    const [list, ...others] = arrange(findings, 'list', none);
    expect(others).toEqual([]);
    expect(names(list?.rows ?? []).slice(0, 3)).toEqual(['Mouse', 'Button of a mouse', 'Mouse 1']);
    expect(list).toMatchObject({ kind: null, more: 41, tooMany: null, rows: { length: 20 } });
    const [whole] = arrange(findings, 'list', new Set([null]));
    expect(names(whole?.rows ?? []).slice(-2)).toEqual(['/orders', 'Mouse old']);
    expect(whole).toMatchObject({ more: 0, tooMany: 61 });
  });

  it('shows nothing for nothing', () => {
    const empty = { query: 'x', pages: [], sections: [] };
    expect(arrange(empty, 'sections', none)).toEqual([]);
    expect(arrange(empty, 'list', none)).toEqual([]);
  });
});
