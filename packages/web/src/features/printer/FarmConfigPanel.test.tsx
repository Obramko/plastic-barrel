import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FarmConfigPanel } from './FarmConfigPanel.tsx';

const clock = new FakeClock(TEST_NOW);
type FarmConfig = NonNullable<PrinterView['farmConfig']>;
type Item = NonNullable<FarmConfig['items']>[number];

const fix = (state: Item['state'], extra: Partial<Item> = {}): Item => ({
  kind: 'quirk',
  id: 'boardFan',
  from: 'model',
  state,
  overridden: [],
  missing: [],
  differs: [],
  ...extra,
});

function mittens(farmConfig: FarmConfig) {
  renderInApp(<FarmConfigPanel printer={printer({ name: 'Mittens', farmConfig })} />, { clock });
}

describe('the farm’s Klipper config on the printer page', () => {
  it('asks once for the include line and lists what the file carries', async () => {
    mittens({
      state: 'not_included',
      leftAlone: [],
      needed: true,
      items: [
        {
          kind: 'runout',
          id: '',
          from: 'printer',
          state: 'pending',
          overridden: [],
          missing: [],
          differs: [],
        },
        fix('pending'),
      ],
    });
    const panel = await screen.findByRole('region', { name: 'Klipper config from the farm' });
    expect(within(panel).getAllByText('[include plastic-barrel.cfg]')).toHaveLength(1);
    expect(
      within(panel).getByText(/at the very end of printer\.cfg, before the SAVE_CONFIG block/),
    ).toBeInTheDocument();
    const rows = within(panel).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Print on after a runout');
    expect(rows[0]).toHaveTextContent('Set for this printer');
    expect(rows[1]).toHaveTextContent('The mainboard fan stops with the nozzle fan');
    expect(rows[1]).toHaveTextContent('From the model');
    expect(rows[1]).toHaveTextContent('Not running yet');
  });

  it('names a sensor the runout length does not apply to', async () => {
    const runout: Item = { ...fix('applied'), kind: 'runout', id: '' };
    mittens({ state: 'up_to_date', leftAlone: ['tower'], needed: true, items: [runout] });
    expect(await screen.findByText(/tower runs G-code of its own/)).toBeInTheDocument();
  });

  it('asks for a restart once the file changed', async () => {
    mittens({ state: 'restart_needed', leftAlone: [], needed: true, items: [fix('pending')] });
    expect(
      await screen.findByText(/plastic-barrel\.cfg changed\. Restart Klipper/),
    ).toBeInTheDocument();
  });

  it('says when a fix runs, and which options a later section overrides', async () => {
    mittens({
      state: 'up_to_date',
      leftAlone: [],
      needed: true,
      items: [
        fix('overridden', { overridden: [{ section: 'multi_pin heater_fans', option: 'pins' }] }),
        {
          kind: 'text',
          id: '',
          from: 'profile',
          state: 'applied',
          overridden: [],
          missing: [],
          differs: [],
        },
      ],
    });
    const rows = await screen.findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Overridden');
    expect(rows[0]).toHaveTextContent(
      'A section later in printer.cfg sets pins in [multi_pin heater_fans] to another value.',
    );
    expect(rows[1]).toHaveTextContent('Own Klipper config');
    expect(rows[1]).toHaveTextContent('From the profile');
    expect(rows[1]).toHaveTextContent('Applied');
    expect(screen.queryByText(/\[include plastic-barrel\.cfg\]/)).toBeNull();
  });

  it('names the sections a held-back fix needs', async () => {
    mittens({
      state: 'not_included',
      leftAlone: [],
      needed: false,
      items: [fix('held_back', { missing: ['temperature_fan soc_fan', 'fan_feedback'] })],
    });
    expect(await screen.findByText('Not written')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The printer’s config has no [temperature_fan soc_fan] or [fan_feedback], which the quirk changes.',
      ),
    ).toBeInTheDocument();
    // Nothing goes into the file for it, so there is no line to add.
    expect(screen.queryByText('[include plastic-barrel.cfg]')).toBeNull();
  });

  it('shows nothing while the file carries nothing', async () => {
    mittens({ state: 'not_included', leftAlone: [], needed: false, items: [] });
    expect(screen.queryByRole('region', { name: 'Klipper config from the farm' })).toBeNull();
  });
});
