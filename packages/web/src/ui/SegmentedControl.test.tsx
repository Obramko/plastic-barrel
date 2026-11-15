import { Grid, ListBulleted } from '@carbon/icons-react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from './SegmentedControl.tsx';

const OPTIONS = [
  { id: 'nap', label: 'Nap' },
  { id: 'play', label: 'Play' },
] as const;

describe('SegmentedControl', () => {
  it('is one labelled choice of several', async () => {
    const onChange = vi.fn();
    render(<SegmentedControl label="Mood" options={OPTIONS} value="nap" onChange={onChange} />);
    const group = screen.getByRole('radiogroup', { name: 'Mood' });
    expect(screen.getByRole('radio', { name: 'Nap' })).toBeChecked();
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Play' }));
    expect(onChange).toHaveBeenCalledWith('play');
    expect(group).toBeInTheDocument();
  });

  it('gives every segment a 44 px target and a visible edge', () => {
    render(<SegmentedControl label="Mood" options={OPTIONS} value="nap" onChange={() => {}} />);
    const radio = screen.getByRole('radio', { name: 'Play' });
    expect(radio.closest('label')).toHaveClass('min-h-11');
    expect(screen.getByRole('radiogroup').querySelector('.field')).not.toBeNull();
  });

  it('can show only the icons, keeping each label for screen readers', () => {
    render(
      <SegmentedControl
        label="View"
        options={[
          { id: 'list', label: 'List', icon: ListBulleted },
          { id: 'cards', label: 'Cards', icon: Grid },
        ]}
        value="list"
        onChange={() => {}}
        iconsOnly
      />,
    );
    const cards = screen.getByRole('radio', { name: 'Cards' });
    const segment = cards.closest('label');
    expect(segment).toHaveClass('min-w-11');
    expect(segment?.querySelector('.sr-only')).toHaveTextContent('Cards');
  });
});
