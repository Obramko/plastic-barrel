import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { TEST_NOW } from '../test/fixtures.ts';
import { TimeZoneField } from './TimeZoneField.tsx';

function Field({ initial, onChange }: { initial: string; onChange: (zone: string) => void }) {
  const [zone, setZone] = useState(initial);
  return (
    <I18nProvider i18n={i18n}>
      <TimeZoneField
        label="Time zone"
        value={zone}
        onChange={(next) => {
          setZone(next);
          onChange(next);
        }}
        now={TEST_NOW}
      />
      <button type="button">Elsewhere</button>
    </I18nProvider>
  );
}

function setup(initial = 'UTC') {
  const onChange = vi.fn();
  render(<Field initial={initial} onChange={onChange} />);
  const user = userEvent.setup();
  const input = screen.getByRole('combobox', { name: 'Time zone' });
  return { user, input, onChange };
}

// Typing into a list of several hundred zones is slow in jsdom when every worker is busy.
describe('TimeZoneField', { timeout: 15_000 }, () => {
  it('finds a renamed zone by its former name and stores the current one', async () => {
    const { user, input, onChange } = setup();
    await user.clear(input);
    await user.type(input, 'Calcutta');
    const option = await screen.findByRole('option', { name: /Asia\/Kolkata/ });
    expect(option).toHaveTextContent('Asia/Calcutta');
    expect(screen.queryByRole('option', { name: /^Asia\/Calcutta/ })).toBeNull();
    await user.click(option);
    expect(onChange).toHaveBeenLastCalledWith('Asia/Kolkata');
    expect(input).toHaveValue('Asia/Kolkata');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('lists a zone under its current name only', async () => {
    const { user, input } = setup();
    await user.clear(input);
    await user.type(input, 'Asia/Ho');
    expect(await screen.findByRole('option', { name: /^Asia\/Ho Chi Minh/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Saigon/ })).toBeNull();
  });

  it('shows a zone stored under its former name by the current one', async () => {
    const { input } = setup('Asia/Saigon');
    await waitFor(() => expect(input).toHaveValue('Asia/Ho Chi Minh'));
  });

  it('takes a typed former place name without opening the list', async () => {
    const { user, input, onChange } = setup();
    await user.clear(input);
    await user.type(input, 'saigon');
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith('Asia/Ho_Chi_Minh');
    expect(input).toHaveValue('Asia/Ho Chi Minh');
  });

  it('takes any area and place the browser knows, even outside the list', async () => {
    const { user, input, onChange } = setup();
    await user.clear(input);
    await user.type(input, 'etc/gmt-14');
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith('Etc/GMT-14');
    expect(input).toHaveValue('Etc/GMT-14');
  });

  it('refuses a name the browser does not know and keeps the zone', async () => {
    const { user, input, onChange } = setup('Europe/Paris');
    await user.clear(input);
    await user.type(input, 'Catland/Purrville');
    await user.tab();
    expect(onChange).not.toHaveBeenCalled();
    expect(await screen.findByText(/does not know the time zone Catland\/Purrville/)).toBeVisible();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});
