import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ComboBox } from './ComboBox.tsx';

describe('ComboBox', () => {
  it('has a shield behind its open list, for a tap beside it on a kiosk', async () => {
    const user = userEvent.setup();
    render(
      <ComboBox
        label="Material"
        value=""
        onChange={() => {}}
        options={[{ id: 'PLA', label: 'PLA' }]}
      />,
    );
    expect(screen.queryByTestId('list-shield')).toBeNull();
    await user.click(screen.getByRole('combobox', { name: 'Material' }));
    expect(await screen.findByRole('option', { name: 'PLA' })).toBeInTheDocument();
    await user.click(screen.getByTestId('list-shield'));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(screen.queryByTestId('list-shield')).toBeNull();
  });
});
