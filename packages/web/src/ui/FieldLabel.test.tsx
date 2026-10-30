import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { TEST_NOW } from '../test/fixtures.ts';
import { FieldGroup } from './FieldGroup.tsx';
import { NumberField } from './NumberField.tsx';
import { SegmentedControl } from './SegmentedControl.tsx';
import { Select } from './Select.tsx';
import { TextField } from './TextField.tsx';
import { TimeZoneField } from './TimeZoneField.tsx';

/** The red mark after a required field's label: seen, not read, since the field says it is required. */
function asterisk(label: string): Element | null {
  const mark = screen.getByText(label).nextElementSibling;
  return mark?.getAttribute('aria-hidden') === 'true' ? mark : null;
}

describe('field labels', () => {
  it('sets a label apart from the field and the description under it, like a section heading', () => {
    render(<TextField label="Cat name" description="As the cat answers to it" />);
    const label = screen.getByText('Cat name');
    expect(label).toHaveClass('text-heading', 'font-semibold', 'text-text');
    expect(label).not.toHaveClass('text-meta', 'text-muted', 'text-brass');
  });
});

describe('small field labels', () => {
  it('can set a label smaller, and leaves the other labels at the heading size', () => {
    render(
      <>
        <TextField label="Username" labelSize="small" isRequired />
        <TextField label="Cat name" />
      </>,
    );
    const small = screen.getByText('Username');
    expect(small).toHaveClass('text-meta', 'font-medium', 'text-muted');
    expect(small).not.toHaveClass('text-heading');
    expect(asterisk('Username')).toHaveClass('text-meta');
    expect(screen.getByText('Cat name')).toHaveClass('text-heading');
  });
});

describe('fields in a group', () => {
  it('labels them smaller than the group, so the size shows which name is above which', () => {
    render(
      <FieldGroup legend="Nap length">
        <TextField label="Shortest" />
        <TextField label="Longest" />
      </FieldGroup>,
    );
    expect(screen.getByText('Nap length').closest('legend')).toHaveClass('text-heading');
    for (const label of ['Shortest', 'Longest']) {
      const element = screen.getByText(label);
      expect(element, label).toHaveClass('text-label', 'font-semibold');
      expect(element, label).not.toHaveClass('text-heading');
    }
  });
});

describe('required fields', () => {
  it('marks a required text field with a red asterisk the screen reader skips', () => {
    render(<TextField label="Cat name" isRequired />);
    const field = screen.getByRole('textbox', { name: 'Cat name' });
    expect(field).toBeRequired();
    const mark = asterisk('Cat name');
    expect(mark).toHaveTextContent('*');
    expect(mark).toHaveClass('text-err');
  });

  it('leaves an optional field unmarked', () => {
    render(<TextField label="Nickname" />);
    expect(asterisk('Nickname')).toBeNull();
  });

  it('marks the other field components too', () => {
    render(
      <I18nProvider i18n={i18n}>
        <NumberField
          label="Whiskers"
          value={12}
          onChange={() => {}}
          minValue={0}
          maxValue={40}
          incrementLabel="More whiskers"
          decrementLabel="Fewer whiskers"
          isRequired
        />
        <Select
          label="Toy"
          options={[{ id: 'mouse', label: 'Laser mouse' }]}
          value="mouse"
          onChange={() => {}}
          isRequired
        />
        <TimeZoneField label="Nap zone" value="UTC" onChange={() => {}} now={TEST_NOW} isRequired />
        <SegmentedControl
          label="Mood"
          options={[{ id: 'nap', label: 'Nap' }]}
          value="nap"
          onChange={() => {}}
          isRequired
        />
      </I18nProvider>,
    );
    for (const label of ['Whiskers', 'Toy', 'Nap zone', 'Mood']) {
      expect(asterisk(label), label).toHaveTextContent('*');
    }
    expect(screen.getByRole('radiogroup', { name: 'Mood' })).toBeRequired();
  });
});
