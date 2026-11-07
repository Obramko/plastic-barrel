import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterSays } from './PrinterSays.tsx';

function show(view: PrinterView) {
  const fetch = fakeFetch((_method, path) =>
    path === '/api/auth/me' ? { status: 200, body: me() } : { status: 404 },
  );
  return renderInApp(<PrinterSays printer={view} />, { clock: new FakeClock(TEST_NOW), fetch });
}

function saying(view: PrinterView, job: string | null, display: string | null): PrinterView {
  const { snapshot } = view;
  return {
    ...view,
    snapshot: { ...snapshot, displayMessage: display, job: { ...snapshot.job, message: job } },
  };
}

describe('PrinterSays', () => {
  it('shows nothing when the printer says nothing', () => {
    const { container } = show(printer());
    expect(container.querySelector('[role="alert"], [role="status"]')).toBeNull();
  });

  it('keeps the printer’s words as they came', async () => {
    show(saying(printing(), null, 'Purring: wait'));
    expect(await screen.findByText('Purring: wait')).toBeInTheDocument();
  });

  it('a failed job is an error, and the same words show once', async () => {
    const view = saying(printer(), 'Probe samples exceed', 'Probe samples exceed');
    show({
      ...view,
      snapshot: { ...view.snapshot, job: { ...view.snapshot.job, state: 'error' } },
    });
    expect(await screen.findAllByText('Probe samples exceed')).toHaveLength(1);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('a printer out of sight says nothing, since its data is old', () => {
    const view = saying(printer(), 'Probe samples exceed', null);
    const { container } = show({
      ...view,
      snapshot: { ...view.snapshot, connection: 'unreachable' },
    });
    expect(container.querySelector('[role="alert"], [role="status"]')).toBeNull();
  });
});
