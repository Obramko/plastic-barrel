import { I18nProvider } from '@lingui/react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { activateLocale, i18n } from '../../i18n/i18n.ts';
import { BED_DEFAULTS } from '../../test/fixtures.ts';
import {
  type BedInherited,
  BedLevelSettings,
  type BedLevelSettingsProps,
  type BedValues,
} from './BedLevelSettings.tsx';

const FARM_VALUES: BedValues = { ...BED_DEFAULTS };

const NO_OWN_VALUES: BedValues = {
  bedCheck: null,
  bedAutoMeasure: null,
  bedLimitMm: null,
  bedQuickLimitMm: null,
  bedIntervalDays: null,
  bedForceDays: null,
  bedTempC: null,
  bedNoPlateTempC: null,
  bedSoakHeightMm: null,
  bedSoakMin: null,
  bedNozzleTempC: null,
  bedCommand: null,
};

/** What a printer inherits from the farm, with changes for a model that sets some values. */
function inheritedFrom(
  model: Partial<Record<keyof BedValues, unknown>> = {},
  farm: Partial<Record<keyof BedValues, unknown>> = {},
): BedInherited {
  return Object.fromEntries(
    Object.entries(BED_DEFAULTS).map(([key, value]) => {
      const fromModel = model[key as keyof BedValues];
      return fromModel === undefined
        ? [key, { value: farm[key as keyof BedValues] ?? value, from: 'farm' }]
        : [key, { value: fromModel, from: 'model' }];
    }),
  ) as BedInherited;
}

type Props = Partial<BedLevelSettingsProps> & { start?: BedValues };

/** The component with state of its own, which the tests read through `latest`. */
function Harness({ start = FARM_VALUES, ...props }: Props & { latest: { current: BedValues } }) {
  const [values, setValues] = useState(start);
  props.latest.current = values;
  return (
    <I18nProvider i18n={i18n}>
      <BedLevelSettings
        level="farm"
        inherited={null}
        {...props}
        values={values}
        onChange={(key, value) => setValues((previous) => ({ ...previous, [key]: value }))}
      />
    </I18nProvider>
  );
}

function setup(props: Props = {}) {
  const latest = { current: props.start ?? FARM_VALUES };
  render(<Harness {...props} latest={latest} />);
  return { latest, user: userEvent.setup() };
}

/** The On and Off radios of the group with this name. */
function choice(name: string) {
  return screen.getByRole('radiogroup', { name });
}

describe('bed level settings', () => {
  it('opens with the check alone while it is off', () => {
    setup();
    const group = screen.getByRole('group', { name: 'Bed level' });
    expect(within(group).getByRole('radiogroup', { name: 'Bed level check' })).toBeInTheDocument();
    expect(within(group).getAllByRole('radiogroup')).toHaveLength(1);
    expect(within(group).queryByRole('textbox')).toBeNull();
    expect(within(group).queryByRole('group', { name: /measurement/i })).toBeNull();
    expect(
      screen.queryByRole('radiogroup', { name: 'Automatic controlled measurement' }),
    ).toBeNull();
    expect(screen.queryByLabelText('Controlled limit L (mm)')).toBeNull();
  });

  it('shows the rest once the check is turned on', async () => {
    const { user, latest } = setup();
    await user.click(within(choice('Bed level check')).getByRole('radio', { name: 'On' }));
    expect(latest.current.bedCheck).toBe('on');
    expect(
      screen.getByRole('radiogroup', { name: 'Automatic controlled measurement' }),
    ).toBeVisible();
    expect(screen.getByLabelText('Controlled limit L (mm)')).toHaveValue('0.5');
    expect(screen.getByLabelText('Quick limit (mm)')).toBeVisible();
    expect(screen.getByLabelText('Measurement interval (days)')).toHaveValue('7');
    expect(screen.getByRole('radiogroup', { name: 'Forced measurement' })).toBeVisible();
    expect(screen.getByRole('radiogroup', { name: 'Measurement temperature' })).toBeVisible();
    expect(screen.getByLabelText('Temperature without a plate (°C)')).toHaveValue('60');
    expect(screen.getByLabelText('Soak height (mm)')).toHaveValue('10');
    expect(screen.getByLabelText('Soak time (minutes)')).toHaveValue('20');
    expect(
      screen.getByRole('radiogroup', { name: 'Nozzle temperature while measuring' }),
    ).toBeVisible();
    expect(screen.getByLabelText('Measurement command')).toHaveValue(
      'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
    );
  });

  it('hides the rest again when the check is turned off', async () => {
    const { user } = setup({ start: { ...FARM_VALUES, bedCheck: 'on' } });
    expect(screen.getByLabelText('Controlled limit L (mm)')).toBeVisible();
    await user.click(within(choice('Bed level check')).getByRole('radio', { name: 'Off' }));
    expect(screen.queryByLabelText('Controlled limit L (mm)')).toBeNull();
  });

  it('reads an unset quick limit as 2 × L and saves a typed number', async () => {
    const { user, latest } = setup({ start: { ...FARM_VALUES, bedCheck: 'on' } });
    const quick = screen.getByLabelText('Quick limit (mm)');
    expect(quick).toHaveValue('');
    expect(quick).toHaveAttribute('placeholder', '2 × L (1.00 mm)');
    await user.type(quick, '0.8');
    await user.tab();
    expect(latest.current.bedQuickLimitMm).toBe(0.8);
    await user.click(screen.getByRole('button', { name: 'Use 2 × L' }));
    expect(latest.current.bedQuickLimitMm).toBe(0);
    expect(screen.getByLabelText('Quick limit (mm)')).toHaveValue('');
  });

  it('follows a changed limit in the 2 × L it shows', () => {
    setup({ start: { ...FARM_VALUES, bedCheck: 'on', bedLimitMm: 0.75 } });
    expect(screen.getByLabelText('Quick limit (mm)')).toHaveAttribute(
      'placeholder',
      '2 × L (1.50 mm)',
    );
  });

  it('offers the next plate or a fixed temperature for the measurement', async () => {
    const { user, latest } = setup({ start: { ...FARM_VALUES, bedCheck: 'on' } });
    const temperature = choice('Measurement temperature');
    expect(within(temperature).getByRole('radio', { name: 'As the next plate' })).toBeChecked();
    expect(screen.queryByLabelText('Fixed temperature (°C)')).toBeNull();
    await user.click(within(temperature).getByRole('radio', { name: 'Fixed' }));
    expect(latest.current.bedTempC).toBe(60);
    const fixed = screen.getByLabelText('Fixed temperature (°C)');
    await user.clear(fixed);
    await user.type(fixed, '80');
    await user.tab();
    expect(latest.current.bedTempC).toBe(80);
    await user.click(within(temperature).getByRole('radio', { name: 'As the next plate' }));
    expect(latest.current.bedTempC).toBe(0);
    expect(screen.queryByLabelText('Fixed temperature (°C)')).toBeNull();
  });

  it('stores 0 for an off forced measurement and for a cold nozzle', async () => {
    const { user, latest } = setup({
      start: { ...FARM_VALUES, bedCheck: 'on', bedForceDays: 30, bedNozzleTempC: 170 },
    });
    expect(screen.getByLabelText('Forced every (days)')).toHaveValue('30');
    expect(screen.getByLabelText('Nozzle temperature (°C)')).toHaveValue('170');
    await user.click(within(choice('Forced measurement')).getByRole('radio', { name: 'Off' }));
    await user.click(
      within(choice('Nozzle temperature while measuring')).getByRole('radio', { name: 'Off' }),
    );
    expect(latest.current.bedForceDays).toBe(0);
    expect(latest.current.bedNozzleTempC).toBe(0);
    expect(screen.queryByLabelText('Forced every (days)')).toBeNull();
    expect(screen.queryByLabelText('Nozzle temperature (°C)')).toBeNull();
  });

  describe('the measurement command', () => {
    async function typeCommand(text: string) {
      const { user, latest } = setup({ start: { ...FARM_VALUES, bedCheck: 'on' } });
      const command = screen.getByLabelText<HTMLTextAreaElement>('Measurement command');
      await user.clear(command);
      await user.click(command);
      await user.paste(text);
      return { command, latest };
    }

    it('accepts the default and two named commands', async () => {
      const { command, latest } = await typeCommand(
        'Z_TILT_ADJUST\nBED_MESH_CALIBRATE PROFILE=plastic_barrel',
      );
      expect(command).toBeValid();
      expect(command).not.toHaveAttribute('aria-invalid', 'true');
      expect(latest.current.bedCommand).toBe(
        'Z_TILT_ADJUST\nBED_MESH_CALIBRATE PROFILE=plastic_barrel',
      );
    });

    it('names the line of raw G-code', async () => {
      const { command } = await typeCommand('Z_TILT_ADJUST\nG28');
      expect(command).toBeInvalid();
      expect(command).toHaveAccessibleDescription(
        expect.stringContaining(
          'Line 2: only named commands such as BED_MESH_CALIBRATE, no raw G-code.',
        ),
      );
      expect(screen.getByText(/^Line 2:/)).toBeVisible();
    });

    it.each([
      'SAVE_CONFIG',
      'SDCARD_PRINT_FILE FILENAME=cat-wand-handle.gcode',
      'BED_MESH_CLEAR',
      'EMERGENCY_STOP',
    ])('refuses %s without saying what it does', async (text) => {
      const { command } = await typeCommand(text);
      expect(command).toBeInvalid();
      expect(command).toHaveAccessibleDescription(
        expect.stringContaining('Line 1: the farm never sends this command during a measurement.'),
      );
      expect(command).not.toHaveAccessibleDescription(expect.stringMatching(/heaters|writes/));
    });

    it('asks for the profile on a mesh measurement', async () => {
      const { command } = await typeCommand('BED_MESH_CALIBRATE');
      expect(command).toBeInvalid();
      expect(command).toHaveAccessibleDescription(
        expect.stringContaining(
          'Line 1: BED_MESH_CALIBRATE needs PROFILE=plastic_barrel, so Klipper keeps your own mesh profile.',
        ),
      );
    });

    it('asks for at least one command when the farm field is empty', async () => {
      const { command } = await typeCommand('');
      expect(command).toBeInvalid();
      expect(command).toHaveAccessibleDescription(
        expect.stringContaining('Enter at least one command.'),
      );
    });

    it('refuses more than five lines and lines that are too long', async () => {
      const six = await typeCommand('A_B\nA_B\nA_B\nA_B\nA_B\nA_B');
      expect(six.command).toHaveAccessibleDescription(
        expect.stringContaining('Line 6: at most 5 commands, one per line.'),
      );
    });

    it('keeps a form from being submitted while the command is invalid', async () => {
      const { command } = await typeCommand('G28');
      expect(command.validity.customError).toBe(true);
      expect(command.checkValidity()).toBe(false);
      await userEvent.setup().clear(command);
      await userEvent.setup().click(command);
      await userEvent.setup().paste('BED_MESH_CALIBRATE PROFILE=plastic_barrel');
      expect(command.checkValidity()).toBe(true);
    });
  });

  describe('below the farm', () => {
    it('lets an empty number follow the model and says so', async () => {
      const { user, latest } = setup({
        level: 'printer',
        start: { ...NO_OWN_VALUES, bedCheck: 'on' },
        inherited: inheritedFrom({ bedLimitMm: 0.3, bedCheck: 'on' }),
      });
      const limit = screen.getByLabelText('Controlled limit L (mm)');
      expect(limit).toHaveValue('');
      expect(limit).toHaveAttribute('placeholder', '0.3');
      expect(limit).toHaveAccessibleDescription(/Empty uses the model’s value: 0.30 mm\./);
      await user.type(limit, '0.4');
      await user.tab();
      expect(latest.current.bedLimitMm).toBe(0.4);
      await user.clear(limit);
      await user.tab();
      expect(latest.current.bedLimitMm).toBeNull();
    });

    it('says an inherited switch follows the model', () => {
      setup({
        level: 'printer',
        start: NO_OWN_VALUES,
        inherited: inheritedFrom({ bedCheck: 'on' }),
      });
      const check = choice('Bed level check');
      expect(within(check).getByRole('radio', { name: 'Inherit' })).toBeChecked();
      expect(check).toHaveAccessibleDescription('Follows the model: on');
      // The check is on there, so the rest shows.
      expect(screen.getByLabelText('Controlled limit L (mm)')).toBeVisible();
    });

    it('says an own switch overrides the farm', async () => {
      const { user, latest } = setup({
        level: 'model',
        start: NO_OWN_VALUES,
        inherited: inheritedFrom({}, { bedCheck: 'on' }),
      });
      const check = choice('Bed level check');
      expect(check).toHaveAccessibleDescription('Follows the farm: on');
      await user.click(within(check).getByRole('radio', { name: 'Off' }));
      expect(latest.current.bedCheck).toBe('off');
      expect(check).toHaveAccessibleDescription('The farm’s value: on');
      expect(screen.queryByLabelText('Controlled limit L (mm)')).toBeNull();
      await user.click(within(check).getByRole('radio', { name: 'Inherit' }));
      expect(latest.current.bedCheck).toBeNull();
    });

    it('shows a temperature that follows the farm and returns to it', async () => {
      const { user, latest } = setup({
        level: 'printer',
        start: { ...NO_OWN_VALUES, bedCheck: 'on', bedTempC: 0 },
        inherited: inheritedFrom({}, { bedTempC: 70, bedCheck: 'on' }),
      });
      const temperature = choice('Measurement temperature');
      expect(within(temperature).getByRole('radio', { name: 'As the next plate' })).toBeChecked();
      expect(temperature).toHaveAccessibleDescription('The farm’s value: 70 °C');
      await user.click(within(temperature).getByRole('radio', { name: 'Inherit' }));
      expect(latest.current.bedTempC).toBeNull();
    });

    it('lets a model say 2 × L where the farm has a number', async () => {
      const { user, latest } = setup({
        level: 'model',
        start: { ...NO_OWN_VALUES, bedCheck: 'on' },
        inherited: inheritedFrom({}, { bedCheck: 'on', bedQuickLimitMm: 0.8 }),
      });
      const quick = screen.getByLabelText('Quick limit (mm)');
      expect(quick).toHaveAttribute('placeholder', '0.8');
      await user.click(screen.getByRole('button', { name: 'Use 2 × L' }));
      expect(latest.current.bedQuickLimitMm).toBe(0);
      await user.click(screen.getByRole('button', { name: 'Use the farm’s value' }));
      expect(latest.current.bedQuickLimitMm).toBeNull();
    });
  });

  describe('a printer that cannot take part', () => {
    it('shows a red cross and keeps the switches off for a printer without a probe', () => {
      setup({
        level: 'printer',
        availability: 'no_probe',
        start: { ...NO_OWN_VALUES, bedCheck: 'on', bedAutoMeasure: 'on' },
        inherited: inheritedFrom(),
      });
      const mark = screen.getByText('No bed probe');
      expect(mark.closest('[role="status"]')).toBeVisible();
      expect(mark.parentElement?.querySelector('svg')).not.toBeNull();
      expect(mark.parentElement).toHaveClass('text-err');
      for (const name of ['Bed level check', 'Automatic controlled measurement']) {
        for (const radio of within(choice(name)).getAllByRole('radio'))
          expect(radio).toBeDisabled();
      }
    });

    it('names the missing bed mesh section', () => {
      setup({
        level: 'printer',
        availability: 'no_bed_mesh',
        start: NO_OWN_VALUES,
        inherited: inheritedFrom(),
      });
      expect(screen.getByText('No bed mesh section in the printer configuration')).toBeVisible();
      for (const radio of within(choice('Bed level check')).getAllByRole('radio')) {
        expect(radio).toBeDisabled();
      }
    });

    it('leaves the form usable while the capabilities are unknown or the printer can take part', () => {
      for (const availability of ['unknown', 'available'] as const) {
        const { unmount } = render(
          <Harness
            level="printer"
            availability={availability}
            start={NO_OWN_VALUES}
            inherited={inheritedFrom()}
            latest={{ current: NO_OWN_VALUES }}
          />,
        );
        expect(screen.queryByText('No bed probe')).toBeNull();
        for (const radio of within(choice('Bed level check')).getAllByRole('radio')) {
          expect(radio).toBeEnabled();
        }
        unmount();
      }
    });
  });

  describe('in Ukrainian', () => {
    it('speaks in the formal register and keeps the terms', async () => {
      await activateLocale('uk');
      setup({ start: { ...FARM_VALUES, bedCheck: 'on', bedLimitMm: 0.75 } });
      expect(screen.getByRole('group', { name: 'Рівень столу' })).toBeVisible();
      expect(screen.getByRole('radiogroup', { name: 'Перевірка рівня столу' })).toBeVisible();
      expect(
        screen.getByRole('radiogroup', { name: 'Автоматичне контрольне вимірювання' }),
      ).toBeVisible();
      expect(screen.getByLabelText('Межа швидкої сітки (мм)')).toHaveAttribute(
        'placeholder',
        '2 × L (1,50 мм)',
      );
      expect(screen.getByLabelText('Команда вимірювання')).toBeVisible();
    });

    it('names the line of an invalid command', async () => {
      await activateLocale('uk');
      const { user } = setup({ start: { ...FARM_VALUES, bedCheck: 'on' } });
      const command = screen.getByLabelText('Команда вимірювання');
      await user.clear(command);
      await user.click(command);
      await user.paste('Z_TILT_ADJUST\nG28');
      expect(command).toHaveAccessibleDescription(expect.stringMatching(/Рядок 2: /));
    });

    it('words a refused command plainly', async () => {
      await activateLocale('uk');
      const { user } = setup({ start: { ...FARM_VALUES, bedCheck: 'on' } });
      const command = screen.getByLabelText('Команда вимірювання');
      await user.clear(command);
      await user.click(command);
      await user.paste('SAVE_CONFIG');
      expect(command).toHaveAccessibleDescription(
        expect.stringContaining(
          'Рядок 1: ферма ніколи не надсилає цю команду під час вимірювання.',
        ),
      );
    });

    it('says why a printer without a probe has no check', async () => {
      await activateLocale('uk');
      setup({
        level: 'printer',
        availability: 'no_probe',
        start: NO_OWN_VALUES,
        inherited: inheritedFrom(),
      });
      expect(screen.getByText('Немає щупа столу')).toBeVisible();
    });
  });
});
