import { I18nProvider } from '@lingui/react';
import { FakeClock } from '@plastic-barrel/core';
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  type RouterHistory,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { renderInApp } from '../test/render.tsx';
import { Button } from './Button.tsx';
import { Modal } from './Modal.tsx';
import { TextField } from './TextField.tsx';
import { differs, useUnsavedChanges } from './unsavedChanges.tsx';

/** A form with one name; `save` decides whether saving works. */
function NameForm({
  save,
  onDone,
}: {
  save: (name: string) => Promise<boolean>;
  onDone?: () => void;
}) {
  const [loaded, setLoaded] = useState('Mittens');
  const [name, setName] = useState(loaded);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  async function submit() {
    const ok = await save(name);
    if (ok) setLoaded(name);
    setError(ok ? null : 'The cat refused the name.');
    return ok;
  }
  const unsaved = useUnsavedChanges({ isDirty: differs(name, loaded), onSave: submit, formRef });
  return (
    <>
      <Form
        ref={formRef}
        aria-label="Cat"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          label="Name"
          value={name}
          onChange={setName}
          validate={(value) => (value.trim() === '' ? 'Give the cat a name.' : null)}
        />
        {error !== null && <p role="alert">{error}</p>}
        {onDone !== undefined && (
          <Button onPress={() => unsaved.confirmLeave(onDone)}>Cancel</Button>
        )}
      </Form>
      {unsaved.dialog}
    </>
  );
}

/** A dialog that holds the name form. */
function RenameDialog() {
  const [open, setOpen] = useState(true);
  return (
    <Modal title="Rename the cat" isOpen={open} onOpenChange={setOpen}>
      <NameForm save={async () => true} />
    </Modal>
  );
}

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

function renderWithRoutes(
  save: (name: string) => Promise<boolean>,
  history: RouterHistory = createMemoryHistory({ initialEntries: ['/'] }),
) {
  const root = createRootRoute({
    component: () => (
      <>
        <Link to="/away">Laser mouse</Link>
        <Outlet />
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => <NameForm save={save} />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/away',
        component: () => <h1>Laser mouse</h1>,
      }),
    ]),
    history,
  });
  render(
    <I18nProvider i18n={i18n}>
      {/* biome-ignore lint/suspicious/noExplicitAny: a test router outside the app route tree */}
      <RouterProvider router={router as any} />
    </I18nProvider>,
  );
  return router;
}

async function editAndLeave() {
  const user = userEvent.setup();
  const field = await screen.findByLabelText('Name');
  await user.clear(field);
  await user.type(field, 'Socks');
  await user.click(screen.getByRole('link', { name: 'Laser mouse' }));
  return { user, dialog: await screen.findByRole('dialog', { name: 'You have unsaved changes' }) };
}

describe('useUnsavedChanges', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('lets the person leave a form without changes', async () => {
    renderWithRoutes(vi.fn());
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Laser mouse' }));
    expect(await screen.findByRole('heading', { name: 'Laser mouse' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before leaving changes, and Stay keeps them', async () => {
    const save = vi.fn();
    renderWithRoutes(save);
    const { user, dialog } = await editAndLeave();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Stay' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByLabelText('Name')).toHaveValue('Socks');
    expect(screen.queryByRole('heading', { name: 'Laser mouse' })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('leaves without saving on Discard', async () => {
    const save = vi.fn();
    renderWithRoutes(save);
    const { user, dialog } = await editAndLeave();
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));

    expect(await screen.findByRole('heading', { name: 'Laser mouse' })).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it('saves, then leaves, on Save', async () => {
    const save = vi.fn(async () => true);
    renderWithRoutes(save);
    const { user, dialog } = await editAndLeave();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('heading', { name: 'Laser mouse' })).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith('Socks');
  });

  it('does not ask after the person saved with Enter', async () => {
    const save = vi.fn(async () => true);
    renderWithRoutes(save);
    const user = userEvent.setup();
    const field = await screen.findByLabelText('Name');
    await user.clear(field);
    await user.type(field, 'Socks{Enter}');
    await waitFor(() => expect(save).toHaveBeenCalledWith('Socks'));

    await user.click(screen.getByRole('link', { name: 'Laser mouse' }));
    expect(await screen.findByRole('heading', { name: 'Laser mouse' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays on the form with its error when the save fails', async () => {
    renderWithRoutes(async () => false);
    const { user, dialog } = await editAndLeave();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The cat refused the name.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByLabelText('Name')).toHaveValue('Socks');
    expect(screen.queryByRole('heading', { name: 'Laser mouse' })).toBeNull();
  });

  it('does not save a form whose fields are invalid, and shows why', async () => {
    const save = vi.fn(async () => true);
    renderWithRoutes(save);
    const user = userEvent.setup();
    await user.clear(await screen.findByLabelText('Name'));
    await user.click(screen.getByRole('link', { name: 'Laser mouse' }));
    const dialog = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Give the cat a name.')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Laser mouse' })).toBeNull();
  });

  it('asks the browser to confirm closing the tab only while changes are unsaved', async () => {
    window.history.replaceState(null, '', '/');
    renderWithRoutes(vi.fn(), createBrowserHistory());
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const field = await screen.findByLabelText('Name');
    expect(unload()).toBe(false);

    await userEvent.setup().type(field, 'Socks');
    expect(unload()).toBe(true);
  });

  it('runs a leave at once without changes, and asks first with them', async () => {
    const onDone = vi.fn();
    renderInApp(<NameForm save={async () => true} onDone={onDone} />, { clock });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onDone).toHaveBeenCalledTimes(1);

    await user.type(screen.getByLabelText('Name'), 'Socks');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    await user.click(within(dialog).getByRole('button', { name: 'Discard' }));
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it('keeps a dialog with changes open on Escape until the person decides', async () => {
    renderInApp(<RenameDialog />, { clock });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Name'), 'Socks');
    await user.keyboard('{Escape}');

    const question = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    // Behind the question, so hidden from the accessibility tree, but still open.
    expect(
      screen.getByRole('dialog', { name: 'Rename the cat', hidden: true }),
    ).toBeInTheDocument();
    await user.click(within(question).getByRole('button', { name: 'Stay' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'You have unsaved changes' })).toBeNull(),
    );
    expect(screen.getByRole('dialog', { name: 'Rename the cat' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    const again = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    await user.click(within(again).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('differs', () => {
  it('compares values by content', () => {
    expect(
      differs({ name: 'Mittens', tags: ['tabby'] }, { name: 'Mittens', tags: ['tabby'] }),
    ).toBe(false);
    expect(differs({ name: 'Mittens' }, { name: 'Socks' })).toBe(true);
  });
});
