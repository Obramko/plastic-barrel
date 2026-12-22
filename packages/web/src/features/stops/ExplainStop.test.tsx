import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer, printRun, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { KlipperRestart } from '../printer/KlipperRestart.tsx';
import { RunHistory } from '../printing/RunHistory.tsx';
import { ExplainStop } from './ExplainStop.tsx';

const clock = new FakeClock(TEST_NOW);
const ENTRY = '00000000-0000-4000-8000-0000000000e1';
const LUNA = '00000000-0000-4000-8000-000000000021';
const PATH = `/api/printers/${LUNA}/log/${ENTRY}/explanation`;

const explanation = {
  cause: 'board_lost',
  message: "Lost communication with MCU 'mcu'",
  what: 'The printer lost contact with its control board.',
  together: {
    sentence: 'Tiger stopped at the same moment, so start with the power they share.',
    printers: [{ id: 'tiger', name: 'Tiger' }],
  },
  checks: ['Check the power to the printer.', 'Restart the firmware.'],
};

function open(answer: () => { status: number; body?: unknown }) {
  const queries: string[] = [];
  const fetch = fakeFetch((_method, path, _body, query) => {
    if (path !== PATH) return { status: 404 };
    queries.push(query.toString());
    return answer();
  });
  renderInApp(
    <ExplainStop subject={{ type: 'log', printerId: LUNA, entryId: ENTRY }} printerName="Luna" />,
    { clock, fetch },
  );
  return queries;
}

const press = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Explain why Luna stopped' }));
  // A stand-in shows until the dialog's code is there.
  await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
  return screen.findByRole('dialog', { name: 'Why Luna stopped' });
};

afterEach(() => activateLocale('en'));

describe('ExplainStop', () => {
  it('asks nothing before the press, then says what happened and what to check', async () => {
    const queries = open(() => ({ status: 200, body: explanation }));
    expect(await screen.findByText('Explain')).toBeInTheDocument();
    expect(queries).toEqual([]);

    const dialog = await press();
    expect(await within(dialog).findByText(explanation.what)).toBeInTheDocument();
    expect(queries).toEqual(['language=en']);
    expect(within(dialog).getByText(explanation.together.sentence)).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(explanation.checks);
    expect(within(dialog).getByText('Klipper’s message')).toBeInTheDocument();
    expect(within(dialog).getByText(explanation.message)).toBeInTheDocument();
  });

  it('asks for the texts in the language of the app', async () => {
    await activateLocale('uk');
    const queries = open(() => ({ status: 200, body: { ...explanation, together: null } }));
    await userEvent.click(await screen.findByRole('button'));
    await waitFor(() => expect(queries).toEqual(['language=uk']));
  });

  it('says when the stop is gone', async () => {
    open(() => ({ status: 404, body: { code: 'not_explained' } }));
    const dialog = await press();
    expect(
      await within(dialog).findByText('This stop is no longer in the log.'),
    ).toBeInTheDocument();
  });

  it('offers to try again when the server fails', async () => {
    let broken = true;
    open(() => (broken ? { status: 500 } : { status: 200, body: explanation }));
    const dialog = await press();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not load the explanation.',
    );
    broken = false;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByText(explanation.what)).toBeInTheDocument();
  });
});

describe('where Explain stands', () => {
  function stopped(message: string | null): PrinterView {
    const view = printer({ id: LUNA, name: 'Luna' });
    return {
      ...view,
      snapshot: { ...view.snapshot, klippy: 'shutdown' },
      warnings: [
        {
          id: ENTRY,
          condition: 'klipper_shutdown',
          subject: null,
          severity: 'critical',
          message,
          value: null,
          raisedAt: TEST_NOW.toISOString(),
        },
      ],
    };
  }
  const panel = (view: PrinterView, permissions: string[]) =>
    renderInApp(<KlipperRestart printer={view} />, {
      clock,
      fetch: fakeFetch((_method, path) =>
        path === '/api/auth/me' ? { status: 200, body: { ...me(), permissions } } : { status: 404 },
      ),
    });

  it('is on a stopped printer for someone who may not restart it', async () => {
    panel(stopped(explanation.message), ['printers.view']);
    expect(await screen.findByRole('button', { name: /^Explain/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restart/ })).not.toBeInTheDocument();
  });

  it('is absent for a stop the farm does not know', async () => {
    panel(stopped('Unhandled exception during run'), ['printers.view', 'printers.operate']);
    expect(await screen.findByRole('button', { name: 'Restart firmware' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Explain/ })).not.toBeInTheDocument();
  });

  it('is in the history of a failed print the farm can explain, and only there', async () => {
    const failed = printRun({ state: 'ended', outcome: 'error' });
    renderInApp(<RunHistory printerId={LUNA} />, {
      clock,
      fetch: fakeFetch((_method, path) => {
        if (path === '/api/auth/me') return { status: 200, body: me() };
        if (path === '/api/print-runs')
          return {
            status: 200,
            body: [
              {
                ...failed,
                id: 'run-1',
                reason: 'Extrude below minimum temp',
                stopCause: 'cold_extrude',
              },
              { ...failed, id: 'run-2', reason: 'another print replaced it' },
            ],
          };
        if (path === '/api/print-runs/run-1/explanation')
          return { status: 200, body: { ...explanation, together: null } };
        return { status: 404 };
      }),
    });
    const buttons = await screen.findAllByRole('button', {
      name: 'Explain why the print on Luna failed',
    });
    expect(buttons).toHaveLength(1);
    await userEvent.click(buttons[0] as HTMLElement);
    expect(await screen.findByText(explanation.what)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Why this print failed' })).toBeInTheDocument();
  });
});
