import { FakeClock } from '@plastic-barrel/core';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../app/api.ts';
import { HelpLink } from '../../app/HelpLink.tsx';
import type { QuestionUses } from '../../app/questions.ts';
import { ME_KEY, signedOut } from '../../app/session.ts';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { AskPanel } from './AskPanel.tsx';
import type { QuestionAnswer, QuestionSubject } from './queries.ts';

const ASKING: Me = me({ permissions: ['printers.view', 'questions.ask'] });
const ON: QuestionUses = { farm: 'Whisker mini', docs: 'Whisker mini', photos: false };

const answer = (over: Partial<QuestionAnswer>): QuestionAnswer => ({
  outcome: 'answered',
  answer: null,
  advice: null,
  pages: [],
  retryAt: null,
  reason: null,
  ...over,
});
const page = {
  title: 'Connect Spoolman',
  heading: 'Add Spoolman',
  path: '/docs/getting-started/spoolman#add',
};

const MIA: QuestionSubject = { type: 'printer', id: '7d0f6a4e-0d5e-4c57-9a0a-2f0f2d1f7a11' };

type Reply = { status: number; body?: unknown };

function farm(options: { uses?: QuestionUses; replies?: (Reply | Promise<Reply>)[] } = {}) {
  const asked: unknown[] = [];
  const replies = [...(options.replies ?? [])];
  let usesRead = 0;
  const known = fakeFetch((_method, path) => {
    if (path === '/api/questions') {
      usesRead += 1;
      return { status: 200, body: options.uses ?? ON };
    }
    return { status: 404 };
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== 'POST' || !request.url.endsWith('/api/questions')) {
      return known(request);
    }
    asked.push(await request.json());
    const reply = (await replies.shift()) ?? { status: 500, body: {} };
    return Response.json(reply.body ?? {}, { status: reply.status });
  };
  return { fetch, asked, usesRead: () => usesRead };
}
const says = (over: Partial<QuestionAnswer>): Reply => ({ status: 200, body: answer(over) });
const clock = () => new FakeClock(TEST_NOW);

async function openHelp(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Help' }));
  // The dialog's code loads the first time, with a stand-in until it is there.
  await screen.findByRole('textbox');
  return screen.getByRole('dialog', { name: 'Help' });
}
const field = () => screen.getByRole('textbox', { name: /^Ask about the farm/ });

describe('Help in the menu', () => {
  it('stays a link while nobody answers questions, or without the permission to ask', async () => {
    const off = farm({ uses: { farm: null, docs: null, photos: false } });
    renderInApp(<HelpLink placement="side" me={ASKING} />, { fetch: off.fetch, clock: clock() });
    await waitFor(() => expect(off.usesRead()).toBe(1));
    expect(screen.getByRole('link', { name: /^Help/ })).toHaveAttribute('href', '/docs/');

    const on = farm();
    renderInApp(<HelpLink placement="row" me={me()} />, { fetch: on.fetch, clock: clock() });
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^Help/ })).toHaveLength(2));
    expect(on.usesRead()).toBe(0);
  });

  it('opens a dialog that asks, answers with the page and keeps the exchange', async () => {
    const user = userEvent.setup();
    const late = Promise.withResolvers<Reply>();
    const { fetch, asked } = farm({ replies: [late.promise] });
    renderInApp(<HelpLink placement="side" me={ASKING} />, { fetch, clock: clock() });
    const dialog = await openHelp(user);
    expect(field()).toHaveFocus();
    expect(within(dialog).getByText('Questions go to Whisker mini.')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: /^Open the documentation/ })).toHaveAttribute(
      'href',
      '/docs/',
    );

    await user.keyboard('   {Enter}');
    expect(asked).toEqual([]);
    await user.clear(field());
    await user.keyboard('how do I connect Spoolman?{Enter}');
    expect(field()).toHaveValue('');
    const log = within(dialog).getByRole('log');
    expect(within(log).getByText('how do I connect Spoolman?')).toBeInTheDocument();
    expect(within(log).getByText('Asking…')).toBeInTheDocument();

    // The answer arrives while the dialog is closed.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    late.resolve(says({ answer: 'Press Add Spoolman.', pages: [page] }));
    await openHelp(user);
    expect(await screen.findByText('Press Add Spoolman.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Connect Spoolman/ })).toHaveAttribute(
      'href',
      page.path,
    );
    expect(asked).toEqual([{ question: 'how do I connect Spoolman?' }]);
  });
});

describe('AskPanel', () => {
  async function askOnce(reply: Reply, uses?: QuestionUses, subject: QuestionSubject | null = MIA) {
    const user = userEvent.setup();
    const { fetch, asked } = farm({ replies: [reply], ...(uses === undefined ? {} : { uses }) });
    const { queryClient } = renderInApp(<AskPanel {...(subject === null ? {} : { subject })} />, {
      fetch,
      clock: clock(),
    });
    await user.type(await screen.findByRole('textbox'), 'why the gaps?');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.queryByText('Asking…')).not.toBeInTheDocument());
    return { user, asked, queryClient };
  }

  it('asks about its subject and labels general advice, also without an answer', async () => {
    const { asked } = await askOnce(says({ advice: 'Dry the filament first.' }));
    expect(asked).toEqual([
      {
        question: 'why the gaps?',
        subject: MIA,
      },
    ]);
    expect(screen.getByText('General advice from the AI. It may be wrong.')).toBeInTheDocument();
    expect(screen.getByText('Dry the filament first.')).toBeInTheDocument();
  });

  it.each([
    [{ outcome: 'off_topic' }, /^I only answer questions about the farm, 3D printing/],
    [{ outcome: 'farm_off' }, /^Questions about the farm are switched off here/],
    [{ outcome: 'docs_off' }, 'How to do that is in the documentation.'],
    [{ outcome: 'unknown' }, 'I don’t know that.'],
    [{ outcome: 'not_used' }, 'Questions are switched off on this farm.'],
    [{ outcome: 'secret' }, /^Your question holds a password link or a token/],
    [
      { outcome: 'limit', retryAt: new Date(TEST_NOW.getTime() + 60_000).toISOString() },
      /^Enough questions for now\. Ask again after \d\d:\d\d\.$/,
    ],
    [
      { outcome: 'limit', retryAt: new Date(TEST_NOW.getTime() + 86_400_000).toISOString() },
      /^Enough questions for now\. Ask again after .*\w+.*, \d\d:\d\d\.$/,
    ],
  ] satisfies [Partial<QuestionAnswer>, string | RegExp][])('says why: %j', async (over, text) => {
    await askOnce(says(over));
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('gives a late answer only to its own question, not to the next person’s', async () => {
    const user = userEvent.setup();
    const late = Promise.withResolvers<Reply>();
    const { fetch } = farm({ replies: [late.promise, new Promise<Reply>(() => {})] });
    const { queryClient } = renderInApp(<AskPanel />, { fetch, clock: clock() });
    await user.type(await screen.findByRole('textbox'), 'who cleared Tiger?{Enter}');
    // Signing out forgets the questions; someone else asks on the same screen.
    cleanup();
    queryClient.removeQueries({ queryKey: ['questions', 'asked'] });
    renderInApp(<AskPanel />, { fetch, clock: clock(), queryClient });
    await user.type(await screen.findByRole('textbox'), 'what is free?{Enter}');
    late.resolve(says({ answer: 'Socks did.' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('Asking…')).toBeInTheDocument();
    expect(screen.queryByText('Socks did.')).not.toBeInTheDocument();
  });

  it('offers to try again when the AI or the server failed', async () => {
    const user = userEvent.setup();
    const { fetch, asked } = farm({
      replies: [
        says({ outcome: 'failed', reason: 'rate_limited' }),
        { status: 500, body: {} },
        says({ answer: 'Mia is free.' }),
      ],
    });
    renderInApp(<AskPanel />, { fetch, clock: clock() });
    await user.type(await screen.findByRole('textbox'), 'what is free?{Enter}');
    expect(
      await screen.findByText('The AI did not answer: too many requests.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/^Could not reach the server/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Mia is free.')).toBeInTheDocument();
    expect(screen.getAllByText('what is free?')).toHaveLength(1);
    expect(asked).toHaveLength(3);
  });

  it('names both connections when they differ, and forgets the questions on sign-out', async () => {
    const { queryClient } = await askOnce(
      says({ answer: 'Mia is free.' }),
      { farm: 'Attic model', docs: 'Whisker mini', photos: false },
      null,
    );
    expect(
      screen.getByText(
        'Questions about the farm go to Attic model, about how to use the manager to Whisker mini.',
      ),
    ).toBeInTheDocument();
    signedOut(queryClient);
    expect(queryClient.getQueryData(ME_KEY)).toBeNull();
    expect(queryClient.getQueryCache().findAll({ queryKey: ['questions', 'asked'] })).toHaveLength(
      0,
    );
  });
});
