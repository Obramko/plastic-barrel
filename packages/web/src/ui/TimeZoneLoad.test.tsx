import { I18nProvider } from '@lingui/react';
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { i18n } from '../i18n/i18n.ts';
import { TEST_NOW } from '../test/fixtures.ts';
import { TimeZoneField } from './TimeZoneField.tsx';

// The zone database arrives only when the test lets it: a slow connection, held still.
const connection = vi.hoisted(() => {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrived, arrive: () => arrive() };
});
vi.mock('countries-and-timezones', async (original) => {
  await connection.arrived;
  return original();
});

it('shows the stored zone while the zone list is on the way, then under its current name', async () => {
  render(
    <I18nProvider i18n={i18n}>
      <TimeZoneField label="Time zone" value="Asia/Saigon" onChange={() => {}} now={TEST_NOW} />
    </I18nProvider>,
  );
  const input = screen.getByRole('combobox', { name: 'Time zone' });
  expect(input).toHaveValue('Asia/Saigon');

  connection.arrive();
  await waitFor(() => expect(input).toHaveValue('Asia/Ho Chi Minh'));
});
