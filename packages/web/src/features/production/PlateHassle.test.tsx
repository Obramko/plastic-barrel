import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PlateDetail } from './PlateDetail.tsx';

const PLATE = '00000000-0000-4000-8000-00000000dddd';

function serve(permissions: string[]) {
  const plate = {
    id: PLATE,
    name: 'Feather clips x10',
    printerProfileId: '00000000-0000-4000-8000-00000000ffff',
    requiredTags: [],
    hassle: 'normal',
    archived: false,
    versions: [],
  };
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/plates') return { status: 200, body: [plate] };
    if (method === 'PATCH' && path === `/api/plates/${PLATE}`) {
      return { status: 200, body: { ...plate, ...(body as object) } };
    }
    if (path === '/api/print-runs') return { status: 200, body: [] };
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

describe('a plate’s hassle level (scheduler spec 17.3)', () => {
  it('a person with catalog.manage sets it with a three-way choice', async () => {
    const fetch = serve(['plates.view', 'catalog.manage']);
    const user = userEvent.setup();
    renderInApp(<PlateDetail plateId={PLATE} />, { fetch, clock: new FakeClock(TEST_NOW) });
    const group = await screen.findByRole('radiogroup', { name: 'Hassle' });
    expect(screen.getByRole('radio', { name: 'Normal' })).toBeChecked();
    expect(group).toHaveTextContent('Calm');
    await user.click(screen.getByRole('radio', { name: 'Hassle' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/plates/${PLATE}`,
        body: { hassle: 'hassle' },
      }),
    );
    expect(await screen.findByRole('radio', { name: 'Hassle' })).toBeChecked();
  });

  it('someone who cannot manage the catalog reads it', async () => {
    renderInApp(<PlateDetail plateId={PLATE} />, {
      fetch: serve(['plates.view']),
      clock: new FakeClock(TEST_NOW),
    });
    expect(await screen.findByText('Hassle')).toBeInTheDocument();
    expect(screen.getByText('Normal')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});
