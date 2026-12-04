import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ExcludeObjectDialog, type PrintObjectsView } from './ExcludeObjectDialog.tsx';

const clock = new FakeClock(TEST_NOW);
const ID = printer().id;

/** A cat wand print: three handles in a row, the first printing now, the third without an outline. */
function wand(changes: Partial<PrintObjectsView> = {}): PrintObjectsView {
  return {
    bed: { minX: 0, minY: 0, maxX: 220, maxY: 220 },
    objects: [
      {
        name: 'HANDLE_1',
        center: [70, 80],
        polygon: [
          [60, 70],
          [80, 70],
          [80, 90],
          [60, 90],
        ],
      },
      {
        name: 'HANDLE_2',
        center: [100, 80],
        polygon: [
          [90, 70],
          [110, 70],
          [110, 90],
          [90, 90],
        ],
      },
      { name: 'HANDLE_3', center: [130, 80], polygon: null },
    ],
    excluded: [],
    current: 'HANDLE_1',
    ...changes,
  };
}

function open(answer: () => { status: number; body?: unknown }, objects = wand()) {
  let shown = objects;
  const fetch = fakeFetch((method, path, body) => {
    if (method === 'GET' && path === `/api/printers/${ID}/print-objects`) {
      return { status: 200, body: shown };
    }
    if (method === 'POST' && path === `/api/printers/${ID}/exclude-object`) {
      const reply = answer();
      if (reply.status === 204) {
        const { name } = body as { name: string };
        shown = { ...shown, excluded: [...shown.excluded, name] };
      }
      return reply;
    }
    return { status: 404 };
  });
  renderInApp(<ExcludeObjectDialog printer={printer()} onClose={() => {}} />, { clock, fetch });
  return fetch;
}

describe('excluding an object on the picture of the bed', () => {
  it('numbers the objects and marks the one printing now', async () => {
    open(() => ({ status: 204 }));
    const list = await screen.findByRole('listbox', { name: 'Objects of the print' });
    const options = within(list).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      '1HANDLE_1Printing now',
      '2HANDLE_2',
      '3HANDLE_3',
    ]);
    expect(screen.getByText('Pick the object to exclude on the bed or in the list.')).toBeTruthy();
  });

  it('excludes the object picked in the list after the press', async () => {
    const user = userEvent.setup();
    const fetch = open(() => ({ status: 204 }));
    await user.click(await screen.findByRole('option', { name: /HANDLE_2/ }));
    expect(
      screen.getByText(
        'The printer skips object 2 for the rest of the print. This cannot be undone, and its parts count as rejects.',
      ),
    ).toBeTruthy();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Exclude object 2' }));
    expect(fetch.calls.find((call) => call.method === 'POST')?.body).toEqual({ name: 'HANDLE_2' });
    const excluded = await screen.findByRole('option', { name: /HANDLE_2.*Excluded/ });
    expect(excluded.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('button', { name: /Exclude object/ })).toBeNull();
  });

  it('picks an object by a click on the bed', async () => {
    const user = userEvent.setup();
    open(() => ({ status: 204 }));
    await screen.findByRole('listbox');
    const shapes = document.body.querySelectorAll('svg polygon, svg rect');
    expect(shapes).toHaveLength(3);
    const second = [...shapes].find((shape) => shape.getAttribute('points')?.startsWith('90,'));
    if (second === undefined) throw new Error('No outline of the second handle');
    await user.click(second);
    expect(screen.getByRole('button', { name: 'Exclude object 2' })).toBeTruthy();
    expect(screen.getByRole('option', { name: /HANDLE_2/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('says why when the printer refuses the last object', async () => {
    const user = userEvent.setup();
    open(
      () => ({ status: 409, body: { code: 'last_object', message: 'HANDLE_3 is the last' } }),
      wand({ excluded: ['HANDLE_1', 'HANDLE_2'], current: 'HANDLE_3' }),
    );
    await user.click(await screen.findByRole('option', { name: /HANDLE_3/ }));
    await user.click(screen.getByRole('button', { name: 'Exclude object 3' }));
    await waitFor(() =>
      expect(
        screen.getByText('This is the last object still printing. Cancel the print instead.'),
      ).toBeTruthy(),
    );
  });

  it('says so when the print defines no objects', async () => {
    open(() => ({ status: 204 }), wand({ objects: [], current: null }));
    expect(
      await screen.findByText(
        'This print defines no objects, so the printer cannot skip one. Turn on labelling objects in the slicer for the next prints.',
      ),
    ).toBeTruthy();
  });
});
