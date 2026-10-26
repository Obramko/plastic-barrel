import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderInApp } from '../test/render.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

function show(onConfirm: () => Promise<string | null>, onClose = vi.fn()) {
  renderInApp(
    <ConfirmDialog
      title="Delete Scratching post?"
      isOpen
      onClose={onClose}
      confirmLabel="Delete post"
      onConfirm={onConfirm}
    >
      The post goes to the cat toy box.
    </ConfirmDialog>,
    { clock },
  );
  return onClose;
}

describe('ConfirmDialog', () => {
  it('runs the action, shows it is pending, then closes', async () => {
    let finish = (_: string | null) => {};
    const onClose = show(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Delete Scratching post?' });
    expect(dialog).toHaveTextContent('The post goes to the cat toy box.');
    const confirm = within(dialog).getByRole('button', { name: 'Delete post' });
    await userEvent.setup().click(confirm);
    expect(confirm).toHaveAttribute('data-pending', 'true');
    finish(null);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('stays open with the server’s message when the action fails', async () => {
    const onClose = show(async () => 'The post is still in use.');
    const dialog = await screen.findByRole('dialog');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Delete post' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The post is still in use.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says the server is out of reach when the request throws', async () => {
    show(async () => {
      throw new TypeError('Failed to fetch');
    });
    const dialog = await screen.findByRole('dialog');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Delete post' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not reach the server. Try again in a moment.',
    );
  });

  it('cancels without running the action', async () => {
    const onConfirm = vi.fn(async () => null);
    const onClose = show(onConfirm);
    const dialog = await screen.findByRole('dialog');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
