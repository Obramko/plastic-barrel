import { screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * A dialog that loads its code on first opening (`LazyDialog`), once the code is in; until then a
 * stand-in with the same name says it is loading.
 */
export function loadedDialog(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog = screen.getByRole('dialog', { name });
    expect(within(dialog).queryByText('Loading…')).toBeNull();
    return dialog;
  });
}
