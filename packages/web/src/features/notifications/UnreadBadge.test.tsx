import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { UnreadBadge } from './UnreadBadge.tsx';

describe('UnreadBadge', () => {
  it('shows a short number but tells screen readers the whole count, past any page size', async () => {
    // The server pages notification lists by 500 at most; the count must not stop there.
    const fetch = fakeFetch((_, path) =>
      path === '/api/notifications/unread-count'
        ? { status: 200, body: { count: 1234 } }
        : { status: 404 },
    );
    renderInApp(<UnreadBadge placement="side" />, { clock: new FakeClock(TEST_NOW), fetch });
    expect(await screen.findByText('99+')).toBeInTheDocument();
    expect(screen.getByText(', 1,234 unread')).toHaveClass('sr-only');
  });
});
