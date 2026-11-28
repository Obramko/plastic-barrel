import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { OwnLevel } from '../../app/ownSettings.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { type QuirkInherited, QuirksSettings, type QuirkValues } from './QuirksSettings.tsx';

/** What Mittens, a K1C, inherits from her model. */
const FROM_MODEL: QuirkInherited = {
  quirkBoardFan: { value: 'on', from: 'model' },
  quirkScreenPrepares: { value: 'off', from: 'farm' },
  klipperConfigText: { value: '[fan_feedback]\nprint_delay_time: 2\n', from: 'model' },
};
const NOTHING: QuirkInherited = {
  quirkBoardFan: { value: 'off', from: 'farm' },
  quirkScreenPrepares: { value: 'off', from: 'farm' },
  klipperConfigText: { value: '', from: 'farm' },
};

function Form({
  level,
  inherited,
  onValues,
}: {
  level: OwnLevel;
  inherited: QuirkInherited;
  onValues: (values: QuirkValues) => void;
}) {
  const [values, setValues] = useState<QuirkValues>({
    quirkBoardFan: null,
    quirkScreenPrepares: null,
    klipperConfigText: null,
  });
  return (
    <QuirksSettings
      level={level}
      values={values}
      inherited={inherited}
      onChange={(key, value) => {
        const next = { ...values, [key]: value };
        setValues(next);
        onValues(next);
      }}
    />
  );
}

function renderFor(permissions: string[], level: OwnLevel, inherited: QuirkInherited) {
  const seen: QuirkValues[] = [];
  const fetch = fakeFetch((_method, path) =>
    path === '/api/auth/me' ? { status: 200, body: me({ permissions }) } : { status: 404 },
  );
  renderInApp(
    <Form level={level} inherited={inherited} onValues={(values) => seen.push(values)} />,
    { fetch, clock: new FakeClock(TEST_NOW) },
  );
  return seen;
}

const BOARD_FAN = /The mainboard fan stops with the nozzle fan/;

describe('quirks settings', () => {
  it('folds a group with nothing ticked and ticks a quirk on a model', async () => {
    const user = userEvent.setup();
    const seen = renderFor(['printers.manage'], 'model', NOTHING);
    const group = await screen.findByRole('button', { name: 'Creality K1' });
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox', { name: BOARD_FAN })).toBeNull();
    await user.click(group);
    await user.click(screen.getByRole('checkbox', { name: BOARD_FAN }));
    expect(seen.at(-1)?.quirkBoardFan).toBe('on');
    await user.click(screen.getByRole('checkbox', { name: BOARD_FAN }));
    expect(seen.at(-1)?.quirkBoardFan).toBeNull();
  });

  it('shows on a printer what its model ticked, and goes back to it', async () => {
    const user = userEvent.setup();
    const seen = renderFor(['printers.manage'], 'printer', FROM_MODEL);
    const box = await screen.findByRole('checkbox', { name: BOARD_FAN });
    expect(box).toBeChecked();
    expect(screen.getByText('From the model')).toBeInTheDocument();
    await user.click(box);
    expect(seen.at(-1)?.quirkBoardFan).toBe('off');
    await user.click(screen.getByRole('button', { name: 'As in the model' }));
    expect(seen.at(-1)?.quirkBoardFan).toBeNull();
    expect(screen.getByRole('checkbox', { name: BOARD_FAN })).toBeChecked();
  });

  it('says why the farm refuses own text, line by line', async () => {
    const user = userEvent.setup();
    const seen = renderFor(['printers.manage', 'printers.klipper_config'], 'printer', FROM_MODEL);
    const field = await screen.findByRole('textbox', { name: 'Own Klipper config' });
    expect(field).toHaveAttribute('placeholder', expect.stringContaining('From the model:'));
    await user.type(field, '[[fan_feedback]{enter}[[include laser-mouse.cfg]');
    expect(field).toHaveAccessibleDescription(/Line 2 includes another file/);
    await user.clear(field);
    await user.type(field, '[[fan_feedback]{enter}print_delay_time: 3');
    expect(field).not.toBeInvalid();
    expect(seen.at(-1)?.klipperConfigText).toBe('[fan_feedback]\nprint_delay_time: 3');
  });

  it('shows the text read-only without the permission to change it', async () => {
    renderFor(['printers.manage'], 'printer', FROM_MODEL);
    expect(
      await screen.findByText(/needs the permission to change own Klipper config/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Own Klipper config' })).toBeNull();
    expect(screen.getByText(/print_delay_time: 2/)).toBeInTheDocument();
  });
});
