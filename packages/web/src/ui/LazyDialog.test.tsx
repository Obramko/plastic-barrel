import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentType, lazy, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { LazyDialog } from './LazyDialog.tsx';
import { Modal } from './Modal.tsx';

function WandDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <Modal title="Wand for Mittens" isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <p>Feathers ready</p>
    </Modal>
  );
}

/** A dialog whose code arrives only when the test lets it: a slow connection, held still. */
function slowDialog() {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const load = vi.fn(async () => {
    await arrived;
    return { default: WandDialog };
  });
  return { Dialog: lazy(load), load, arrive: () => arrive() };
}

function Host({ Dialog }: { Dialog: ComponentType<{ isOpen: boolean; onClose: () => void }> }) {
  const [open, setOpen] = useState(false);
  return (
    <I18nProvider i18n={i18n}>
      <button type="button" onClick={() => setOpen(true)}>
        Open the wand
      </button>
      <LazyDialog isOpen={open} title="Wand for Mittens" onClose={() => setOpen(false)}>
        <Dialog isOpen={open} onClose={() => setOpen(false)} />
      </LazyDialog>
    </I18nProvider>
  );
}

it('loads the dialog on its first opening and shows it coming meanwhile', async () => {
  const slow = slowDialog();
  render(<Host Dialog={slow.Dialog} />);
  expect(slow.load).not.toHaveBeenCalled();

  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open the wand' }));
  const loading = await screen.findByRole('dialog', { name: 'Wand for Mittens' });
  expect(within(loading).getByRole('status')).toHaveTextContent('Loading…');

  slow.arrive();
  expect(await screen.findByText('Feathers ready')).toBeVisible();
  expect(screen.queryByRole('status')).toBeNull();
});

it('closes the stand-in like a dialog, and opens the arrived dialog at once the next time', async () => {
  const slow = slowDialog();
  render(<Host Dialog={slow.Dialog} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Open the wand' }));
  await screen.findByRole('status');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  slow.arrive();
  await user.click(screen.getByRole('button', { name: 'Open the wand' }));
  expect(await screen.findByText('Feathers ready')).toBeVisible();
  expect(slow.load).toHaveBeenCalledTimes(1);
});
