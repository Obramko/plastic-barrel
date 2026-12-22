import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Select } from './Select.tsx';

describe('Select', () => {
  it('groups options under section headings and shows a second line in the list only', async () => {
    const user = userEvent.setup();
    render(
      <Select
        label="Queue"
        value="day"
        onChange={() => {}}
        options={[
          { id: 'manual', label: 'Manual', section: 'Cat room', line: 'first free printer' },
          { id: 'day', label: 'Day', section: 'Cat room' },
          { id: 'printers', label: 'Manual queues of printers', section: 'Printers' },
        ]}
      />,
    );
    const field = screen.getByRole('button', { name: /Queue/ });
    expect(field).toHaveTextContent('Day');
    await user.click(field);
    const list = await screen.findByRole('listbox');
    const groups = within(list).getAllByRole('group');
    expect(groups.map((group) => group.getAttribute('aria-labelledby') !== null)).toEqual([
      true,
      true,
    ]);
    expect(within(groups[0] as HTMLElement).getByText('Cat room')).toBeInTheDocument();
    expect(within(list).getByRole('option', { name: 'Manual' })).toHaveAccessibleDescription(
      'first free printer',
    );
  });

  it('shows the option’s label alone in the field', () => {
    render(
      <Select
        label="Queue"
        value="manual"
        onChange={() => {}}
        options={[{ id: 'manual', label: 'Manual', line: 'first free printer' }]}
      />,
    );
    expect(screen.getByRole('button', { name: /Queue/ })).toHaveTextContent(/^Manual$/);
  });

  it('shows a longer text in the field than in the list when an option has one', async () => {
    const user = userEvent.setup();
    render(
      <Select
        label="Part"
        value="lid"
        onChange={() => {}}
        options={[{ id: 'lid', label: 'Lid', fieldText: 'Lid · Cat wand' }]}
      />,
    );
    const field = screen.getByRole('button', { name: /Part/ });
    expect(field).toHaveTextContent('Lid · Cat wand');
    // The end of the text is what tells two options apart, so it wraps instead of being cut.
    expect(within(field).getByText('Lid · Cat wand')).not.toHaveClass('truncate');
    await user.click(field);
    expect(await screen.findByRole('option')).toHaveTextContent(/^Lid$/);
  });
});
