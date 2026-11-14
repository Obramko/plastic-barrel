import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FieldColumns, FieldGroup } from './FieldGroup.tsx';

describe('FieldGroup', () => {
  it('stays one column outside FieldColumns', () => {
    render(
      <FieldGroup legend="Cat toys" description="What the cats play with.">
        <p>Laser mouse</p>
      </FieldGroup>,
    );
    const group = screen.getByRole('group', { name: 'Cat toys' });
    expect(group).toHaveClass('flex', 'flex-col');
    expect(group).not.toHaveClass('grid');
    expect(screen.getByText('What the cats play with.')).not.toHaveClass('desk:col-span-2');
  });

  it('lays its fields out in two columns inside FieldColumns', () => {
    render(
      <FieldColumns>
        <FieldGroup legend="Cat toys" description="What the cats play with.">
          <p>Laser mouse</p>
        </FieldGroup>
      </FieldColumns>,
    );
    const group = screen.getByRole('group', { name: 'Cat toys' });
    expect(group).toHaveClass('grid', 'desk:grid-cols-2');
    expect(group).not.toHaveClass('flex-col');
    expect(screen.getByText('What the cats play with.')).toHaveClass('desk:col-span-2');
  });

  it('keeps a group inside a group in one column', () => {
    render(
      <FieldColumns>
        <FieldGroup legend="Cat toys">
          <FieldGroup legend="Feather clips">
            <p>Long feather</p>
          </FieldGroup>
        </FieldGroup>
      </FieldColumns>,
    );
    const inner = screen.getByRole('group', { name: 'Feather clips' });
    expect(inner).toHaveClass('flex-col');
    expect(inner).not.toHaveClass('grid');
  });
});
