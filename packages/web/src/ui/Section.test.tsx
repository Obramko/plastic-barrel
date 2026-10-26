import { CheckmarkOutline } from '@carbon/icons-react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Section } from './Section.tsx';
import { StatusMark } from './StatusMark.tsx';

describe('Section', () => {
  it('is a region named by its heading, ruled off without a box', () => {
    render(
      <Section title="Toys">
        <p>Laser mouse</p>
      </Section>,
    );
    const region = screen.getByRole('region', { name: 'Toys' });
    expect(screen.getByRole('heading', { level: 2, name: 'Toys' })).toBeInTheDocument();
    expect(region).toHaveClass('border-t');
    expect(region.className).not.toMatch(/\bsurface\b|bg-/);
  });

  it('can start a page without a rule', () => {
    render(
      <Section title="Toys" divider={false}>
        <p>Laser mouse</p>
      </Section>,
    );
    expect(screen.getByRole('region', { name: 'Toys' })).not.toHaveClass('border-t');
  });
});

describe('StatusMark', () => {
  it('colours the icon and the label only', () => {
    render(<StatusMark icon={CheckmarkOutline} tone="text-done" label="Finished" />);
    const mark = screen.getByText('Finished').parentElement as HTMLElement;
    expect(mark).toHaveClass('text-done');
    expect(mark.className).not.toMatch(/bg-/);
  });

  it('can keep the label for screen readers only', () => {
    render(<StatusMark icon={CheckmarkOutline} tone="text-done" label="Finished" labelHidden />);
    expect(screen.getByText('Finished')).toHaveClass('sr-only');
  });
});
