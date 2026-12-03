import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderInApp } from '../../test/render.tsx';
import { RepairDialog } from './RepairDialog.tsx';

const clock = new FakeClock(new Date('2026-12-01T14:20:00Z'));

describe('RepairDialog', () => {
  it('sends the ticked reasons in list order, and the note only with Other', async () => {
    const onSubmit = vi.fn(async () => null);
    const onClose = vi.fn();
    renderInApp(
      <RepairDialog printerName="Whiskers" parts={6} onClose={onClose} onSubmit={onSubmit} />,
      { clock },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Whiskers to repair' });
    expect(dialog).toHaveTextContent('All 6 parts go to rejects and Whiskers leaves work');
    const user = userEvent.setup();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Other' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Clogged nozzle' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'What happened' }), 'fan duct');
    await user.click(within(dialog).getByRole('button', { name: 'To repair' }));
    expect(onSubmit).toHaveBeenCalledWith({
      reasons: ['clogged_nozzle', 'other'],
      note: 'fan duct',
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('goes to repair with no reason ticked, and keeps the dialog open on a refusal', async () => {
    const onSubmit = vi.fn(async () => 'The plate changed since it was shown.');
    const onClose = vi.fn();
    renderInApp(
      <RepairDialog printerName="Whiskers" parts={0} onClose={onClose} onSubmit={onSubmit} />,
      { clock },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Whiskers to repair' });
    expect(dialog).toHaveTextContent('Whiskers leaves work');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'To repair' }));
    expect(onSubmit).toHaveBeenCalledWith({ reasons: [], note: null });
    expect(await within(dialog).findByText('The plate changed since it was shown.')).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });
});
