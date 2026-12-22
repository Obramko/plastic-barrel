import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ConsoleTab } from './ConsoleTab.tsx';
import { type ConsoleState, withAnswer } from './queries.ts';

const ID = printer().id;
const ADMIN = me({
  roles: ['admin'],
  permissions: [...me().permissions, 'printers.console', 'printers.operate'],
});
const LINES: ConsoleState['lines'] = [
  { time: 1, kind: 'command', text: 'G1 X10' },
  { time: 2, kind: 'response', text: '!! Must home axis first' },
  { time: 3, kind: 'response', text: '// Mesh saved\n// for this session' },
];
const COMMANDS = [
  { name: 'PID_CALIBRATE', help: 'Run PID calibration test' },
  { name: 'STATUS', help: 'Report the printer status' },
];

interface Answer {
  status: number;
  body?: unknown;
}

function open(
  view: PrinterView = printer({ mode: 'manual' }),
  answer: Partial<ConsoleState> = {},
  post: () => Answer | 'never' = () => ({ status: 204 }),
) {
  const sent: string[] = [];
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/me') return { status: 200, body: ADMIN };
    if (path === `/api/printers/${ID}/console/commands`) return { status: 200, body: COMMANDS };
    if (path !== `/api/printers/${ID}/console`) return { status: 404 };
    if (method === 'POST') {
      sent.push((body as { script: string }).script);
      const answer = post();
      if (answer !== 'never') return answer;
      return { status: 200, body: 'never' };
    }
    const state = { online: true, refusal: null };
    return { status: 200, body: { lines: LINES, reset: true, ...state, ...answer } };
  });
  const held: typeof globalThis.fetch = async (...request) => {
    const answer = await fetch(...request);
    return (await answer.clone().text()) === '"never"' ? new Promise(() => {}) : answer;
  };
  renderInApp(<ConsoleTab printer={view} />, { clock: new FakeClock(TEST_NOW), fetch: held });
  return { sent };
}
const field = () => screen.findByRole('textbox', { name: 'G-code command' });

beforeEach(() => localStorage.clear());

describe('the lines a page keeps', () => {
  const state = { online: true, refusal: null };

  it('adds the new ones, starts over after a reset and keeps the array when nothing is new', () => {
    const first = withAnswer(undefined, { ...state, lines: LINES, reset: true });
    const more = withAnswer(first, {
      ...state,
      lines: [{ time: 4, kind: 'command', text: 'G28' }],
      reset: false,
    });
    expect(more.lines.map((line) => line.time)).toEqual([1, 2, 3, 4]);
    expect(withAnswer(more, { ...state, lines: [], reset: false }).lines).toBe(more.lines);
    expect(withAnswer(more, { ...state, lines: [], reset: true }).lines).toEqual([]);
  });
});

describe('ConsoleTab', () => {
  it('shows commands, errors and remarks without Klipper’s marks', async () => {
    open();
    const log = await screen.findByRole('log', { name: 'What the printer says' });
    const lines = within(log)
      .getAllByRole('listitem')
      .map((line) => line.textContent);
    expect(lines[0]).toContain('Command: G1 X10');
    expect(lines[1]).toContain('Error: Must home axis first');
    expect(lines[2]).toContain('Mesh saved\nfor this session');
  });

  it('sends the line on Enter and brings it back with the arrow', async () => {
    const { sent } = open();
    const input = await field();
    await userEvent.type(input, 'M105{Enter}');
    await waitFor(() => expect(sent).toEqual(['M105']));
    expect(input).toHaveValue('');
    await userEvent.type(input, 'G28{ArrowUp}');
    expect(input).toHaveValue('M105');
    await userEvent.type(input, '{ArrowDown}');
    expect(input).toHaveValue('G28');
  });

  it('starts a line with Shift and Enter and sends them all at once', async () => {
    const { sent } = open();
    const input = await field();
    await userEvent.type(input, 'G91{Shift>}{Enter}{/Shift}G1 Z1{Enter}');
    await waitFor(() => expect(sent).toEqual(['G91\nG1 Z1']));
  });

  it('walks the history only from the first and the last line of the text', async () => {
    open();
    const input = await field();
    await userEvent.type(input, 'M105{Enter}');
    await userEvent.type(input, 'G91{Shift>}{Enter}{/Shift}G90{ArrowUp}');
    expect(input).toHaveValue('G91\nG90');
    (input as HTMLTextAreaElement).setSelectionRange(1, 1);
    await userEvent.keyboard('{ArrowUp}');
    expect(input).toHaveValue('M105');
  });

  it('gives the printer’s own answer when Klipper refused the command', async () => {
    open(undefined, {}, () => ({
      status: 502,
      body: { code: 'command_failed', error: 'Move out of range: 400.000 [X]' },
    }));
    const input = await field();
    await userEvent.type(input, 'G1 X400{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Move out of range: 400.000 [X]');
    await userEvent.type(input, '{ArrowUp}');
    expect(input).toHaveValue('G1 X400');
  });

  it('puts a command of the list into the field', async () => {
    open();
    await userEvent.type(await screen.findByLabelText('Search the commands'), 'calib');
    expect(screen.queryByRole('button', { name: /STATUS/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /PID_CALIBRATE/ }));
    expect(await field()).toHaveValue('PID_CALIBRATE ');
    expect(await field()).toHaveFocus();
  });

  it('takes everything during a print', async () => {
    const { sent } = open(printing());
    expect(await screen.findByRole('button', { name: /PID_CALIBRATE/ })).toBeVisible();
    await userEvent.type(await field(), 'M104 S205{Enter}');
    await waitFor(() => expect(sent).toEqual(['M104 S205']));
  });

  it('sends the next command while the one before has no answer', async () => {
    const { sent } = open(undefined, {}, () => 'never');
    const input = await field();
    await userEvent.type(input, 'PID_CALIBRATE HEATER=extruder TARGET=220{Enter}');
    await userEvent.type(input, 'M105{Enter}');
    await waitFor(() => expect(sent).toEqual(['PID_CALIBRATE HEATER=extruder TARGET=220', 'M105']));
  });

  it('takes nothing while the printer is offline', async () => {
    open(undefined, { online: false, refusal: 'offline' });
    expect(await field()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});
