import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';
import { renderInApp } from '../test/render.tsx';
import { LiveContext, type LiveState } from './events.ts';
import { LiveIndicator } from './LiveIndicator.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

function show(state: LiveState) {
  renderInApp(
    <LiveContext value={state}>
      <LiveIndicator />
    </LiveContext>,
    { clock },
  );
  return screen.findByRole('status');
}

describe('LiveIndicator', () => {
  it('says it is connecting before the stream has opened once', async () => {
    expect(await show({ status: 'connecting', lastMessageAt: null })).toHaveTextContent(
      'connecting…',
    );
  });

  it('says so in Ukrainian too', async () => {
    activateLocale('uk');
    try {
      expect(await show({ status: 'connecting', lastMessageAt: null })).toHaveTextContent(
        'підключення…',
      );
    } finally {
      activateLocale('en');
    }
  });

  it('says it is reconnecting after the stream dropped', async () => {
    expect(await show({ status: 'reconnecting', lastMessageAt: clock.now() })).toHaveTextContent(
      'reconnecting…',
    );
  });
});
