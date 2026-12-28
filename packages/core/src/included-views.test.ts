import { describe, expect, it } from 'vitest';
import { INCLUDED_VIEWS, includedBy, includersOf, withIncludedViews } from './included-views.ts';

describe('included views', () => {
  it('each permission that changes a production page also shows it', () => {
    expect(INCLUDED_VIEWS).toEqual({
      'orders.manage': 'orders.view',
      'queues.manage': 'queues.view',
      'queues.rows': 'queues.view',
      'catalog.manage': 'catalog.view',
      'catalog.merge': 'catalog.view',
      'prints.reject': 'rejects.view',
      'presence.manage': 'presence.view',
      'presence.report': 'presence.view',
      'teams.manage': 'presence.view',
    });
  });

  it('adds the views the held permissions include, once and sorted', () => {
    expect(
      withIncludedViews(['catalog.manage', 'printers.view', 'catalog.view', 'orders.manage']),
    ).toEqual(['catalog.manage', 'catalog.view', 'orders.manage', 'orders.view', 'printers.view']);
  });

  it('leaves a list without such permissions as it is, sorted', () => {
    expect(withIncludedViews(['printers.view', 'lights.use'])).toEqual([
      'lights.use',
      'printers.view',
    ]);
  });

  it('names the permission that includes a view, or null', () => {
    expect(includedBy('catalog.view')).toBe('catalog.manage');
    expect(includedBy('printers.view')).toBeNull();
  });

  it('lists every permission that includes a view', () => {
    expect(includersOf('presence.view')).toEqual([
      'presence.manage',
      'presence.report',
      'teams.manage',
    ]);
    expect(includersOf('printers.view')).toEqual([]);
  });
});
