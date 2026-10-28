import { I18nProvider } from '@lingui/react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { TEST_NOW } from '../test/fixtures.ts';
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
