import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale, i18n } from '../../i18n/i18n.ts';
import { TEST_NOW } from '../../test/fixtures.ts';
import { NumberField } from '../../ui/NumberField.tsx';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { SettingLevels } from './SettingLevels.tsx';

function renderUi(ui: ReactNode) {
  return render(<I18nProvider i18n={i18n}>{ui}</I18nProvider>);
}

const NAME = 'Where this setting can be set';

describe('setting levels', () => {
  afterEach(async () => {
    await activateLocale('en');
  });

  it('explains in words, on keyboard focus, where a printer setting can be set', async () => {
    renderUi(<SettingLevels setting="coolingMin" editing="printer" />);
    const user = userEvent.setup();
    await user.tab();
    const trigger = screen.getByRole('button', { name: NAME });
    expect(trigger).toHaveFocus();
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(
      'Set for the whole farm, and differently for a printer model and a printer. This form sets the printer’s value.',
    );
    expect(trigger).toHaveAccessibleDescription(tooltip.textContent ?? '');
  });

  it('shows one icon per level, marking the one being edited by more than colour', () => {
    renderUi(<SettingLevels setting="coolingMin" editing="model" />);
    const trigger = screen.getByRole('button', { name: NAME });
    const marks = trigger.querySelectorAll('[data-level]');
    expect([...marks].map((mark) => mark.getAttribute('data-level'))).toEqual([
      'farm',
      'model',
      'printer',
    ]);
    const edited = trigger.querySelector('[data-editing]');
    expect(edited?.getAttribute('data-level')).toBe('model');
    expect(edited).toHaveClass('ring-1');
  });

  it('draws the icons at the size of the label text beside them', () => {
    renderUi(<SettingLevels setting="coolingMin" editing="farm" />);
    const icons = screen.getByRole('button', { name: NAME }).querySelectorAll('svg');
    expect(icons).toHaveLength(3);
    for (const icon of icons) expect(icon).toHaveAttribute('width', '20');
  });

  it('says a farm-only setting is set for the whole farm only', async () => {
    renderUi(<SettingLevels setting="telegramGroupS" editing="farm" />);
    await userEvent.setup().tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Set for the whole farm only. This form sets the farm value.',
    );
    expect(
      screen.getByRole('button', { name: NAME }).querySelectorAll('[data-level]'),
    ).toHaveLength(1);
  });

  it('speaks of yourself on your own settings and of each person on the farm’s', async () => {
    const { unmount } = renderUi(<SettingLevels setting="clearMinS" editing="user" />);
    const user = userEvent.setup();
    await user.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Set for the whole farm, and differently for yourself. This form sets your own value.',
    );
    unmount();
    renderUi(<SettingLevels setting="clearMinS" editing="farm" />);
    await user.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Set for the whole farm, and differently for each person.',
    );
  });

  it('opens with a press too, as a touch screen has no hover', async () => {
    renderUi(<SettingLevels setting="offlineNotifyMin" editing="farm" />);
    await userEvent.setup().click(screen.getByRole('button', { name: NAME }));
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
  });

  it('sits beside a field’s label without taking over its buttons', async () => {
    renderUi(
      <>
        <NumberField
          label="Cooling"
          value={5}
          onChange={() => {}}
          minValue={0}
          maxValue={120}
          incrementLabel="More"
          decrementLabel="Less"
          labelAside={<SettingLevels setting="coolingMin" editing="farm" />}
        />
        <TimeZoneField
          label="Time zone"
          value="UTC"
          onChange={() => {}}
          now={TEST_NOW}
          labelAside={<SettingLevels setting="timeZone" editing="farm" />}
        />
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Cooling' })).toHaveValue('5');
    expect(screen.getAllByRole('button', { name: NAME })).toHaveLength(2);
    const zone = screen.getByRole('combobox', { name: 'Time zone' });
    expect(zone).toBeInTheDocument();
    await userEvent.setup().click(screen.getAllByRole('button', { name: NAME })[1] as HTMLElement);
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('explains it in Ukrainian', async () => {
    await activateLocale('uk');
    renderUi(<SettingLevels setting="coolingMin" editing="farm" />);
    await userEvent.setup().tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Задається для всієї ферми, а окремо — для моделі принтера і принтера. Ця форма задає значення ферми.',
    );
  });
});
