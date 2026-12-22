import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../app/api.ts';
import { fakeFetch, filamentChange, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FilamentChangeLine } from './FilamentChangeLine.tsx';

function show(user: Me, change = filamentChange()) {
  const fetch = fakeFetch((_method, path) =>
    path === '/api/auth/me' ? { status: 200, body: user } : { status: 404 },
  );
  renderInApp(<FilamentChangeLine printer={printer({ filamentChange: change })} />, {
    clock: new FakeClock(TEST_NOW),
    fetch,
  });
}

const WORKER = me({ permissions: [...me().permissions, 'printers.maintain'] });

describe('FilamentChangeLine', () => {
  it('says what to do and opens the change again', async () => {
    show(WORKER);
    expect(
      await screen.findByText('Filament change: pull the old filament out'),
    ).toBeInTheDocument();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByRole('dialog', { name: 'Filament change on Mittens' }),
    ).toBeInTheDocument();
  });

  it('says when the printer works on it', async () => {
    show(WORKER, filamentChange({ step: 'load' }));
    expect(
      await screen.findByText('Filament change: the printer loads the new filament'),
    ).toBeInTheDocument();
  });

  it('only reads for someone who may not change filament', async () => {
    show(me());
    expect(
      await screen.findByText('Filament change: pull the old filament out'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
  });
});
