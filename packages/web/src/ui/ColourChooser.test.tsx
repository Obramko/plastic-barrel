import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { parseColor } from 'react-aria-components';
import { describe, expect, it, vi } from 'vitest';
import { renderInApp } from '../test/render.tsx';
import { ColourChooser, type ColourSwatch, swatchGroups } from './ColourChooser.tsx';

const clock = new FakeClock(new Date('2026-11-05T10:00:00Z'));

const FARM: ColourSwatch[] = [
  { hex: '#e0b030', name: 'mustard' },
  { hex: '#111111', name: 'black' },
  // A Spoolman filament of the same colour as a named one, in another spelling.
  { hex: '111111', name: 'Furball PLA Black' },
  { hex: '#FFFFFF', name: 'Furball PLA Snow' },
];

function Harness({
  start,
  onChange,
}: {
  start: string | null;
  onChange: (hex: string | null) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <ColourChooser
      label="Colour"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      farmColours={FARM}
    />
  );
}

function show(start: string | null = null) {
  const onChange = vi.fn();
  renderInApp(<Harness start={start} onChange={onChange} />, { clock });
  return onChange;
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Colour/ }));
  return screen.findByRole('dialog', { name: 'Colour' });
}

describe('swatchGroups', () => {
  it('puts the farm’s colours first, once each, and leaves them out of the basic set', () => {
    const groups = swatchGroups(FARM, [
      { hex: '#ffffff', name: 'white' },
      { hex: '#000000', name: 'black' },
    ]);
    expect(groups.farm).toEqual([
      { hex: '#e0b030', name: 'mustard' },
      { hex: '#111111', name: 'black' },
      { hex: '#ffffff', name: 'Furball PLA Snow' },
    ]);
    expect(groups.basic).toEqual([{ hex: '#000000', name: 'black' }]);
  });
});

describe('ColourChooser', () => {
  it('shows the chosen colour by name and code on the button', async () => {
    show('#e0b030');
    expect(await screen.findByRole('button', { name: /^Colour/ })).toHaveTextContent(
      'mustard#e0b030',
    );
  });

  it('offers the farm’s colours before the basic set', async () => {
    const user = userEvent.setup();
    show();
    const dialog = await open(user);
    const groups = within(dialog).getAllByRole('listbox');
    expect(groups[0]).toHaveAccessibleName('This farm’s colours');
    expect(groups[1]).toHaveAccessibleName('Basic colours');
    const names = (group: HTMLElement) =>
      within(group)
        .getAllByRole('option')
        .map((option) => option.querySelector('[role="img"]')?.getAttribute('aria-label'));
    expect(names(groups[0] as HTMLElement)).toEqual(['mustard', 'black', 'Furball PLA Snow']);
    expect(names(groups[1] as HTMLElement)).toEqual([
      'black',
      'grey',
      'red',
      'orange',
      'yellow',
      'green',
      'blue',
      'purple',
      'pink',
      'brown',
    ]);
  });

  it('writes the colour of a clicked swatch and closes', async () => {
    const user = userEvent.setup();
    const onChange = show();
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('option', { name: 'mustard' }));
    expect(onChange).toHaveBeenLastCalledWith('#e0b030');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /^Colour/ })).toHaveTextContent('mustard');
  });

  it('moves through a swatch group with the arrow keys', async () => {
    const user = userEvent.setup();
    const onChange = show('#e0b030');
    const dialog = await open(user);
    within(dialog).getByRole('option', { name: 'mustard' }).focus();
    await user.keyboard('{ArrowRight}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('#111111');
  });

  it('writes the colour picked on the hue slider and in the shade area', async () => {
    const user = userEvent.setup();
    const onChange = show('#d03030');
    const dialog = await open(user);
    within(dialog).getByRole('slider', { name: 'Hue' }).focus();
    await user.keyboard('{ArrowRight}');
    const turned = parseColor('#d03030').toFormat('hsb').withChannelValue('hue', 1);
    expect(onChange).toHaveBeenLastCalledWith(turned.toString('hex').toLowerCase());

    const brightness = within(dialog)
      .getAllByRole('slider')
      .find((slider) => slider.getAttribute('aria-valuetext')?.includes('Brightness'));
    brightness?.focus();
    await user.keyboard('{ArrowDown}');
    // The area snaps to whole steps, so the new colour is only known to be darker.
    const last = String(onChange.mock.lastCall?.[0]);
    expect(last).toMatch(/^#[0-9a-f]{6}$/);
    expect(parseColor(last).toFormat('hsb').getChannelValue('brightness')).toBeLessThan(
      turned.getChannelValue('brightness'),
    );
  });

  it('keeps the hue of a grey while the slider moves', async () => {
    const user = userEvent.setup();
    const onChange = show('#808080');
    const dialog = await open(user);
    const hue = within(dialog).getByRole('slider', { name: 'Hue' });
    hue.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(hue).toHaveValue('2');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('takes an exact colour code, and an empty one clears the colour', async () => {
    const user = userEvent.setup();
    const onChange = show('#e0b030');
    const dialog = await open(user);
    const code = within(dialog).getByRole('textbox', { name: 'Colour code' });
    await user.clear(code);
    await user.type(code, '3070D0{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('#3070d0');
    await user.clear(code);
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
