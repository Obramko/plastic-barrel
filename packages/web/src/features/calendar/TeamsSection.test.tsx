import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { TeamsSection } from './TeamsSection.tsx';

const BARSIK = '00000000-0000-4000-8000-0000000000b1';
const MURKA = '00000000-0000-4000-8000-0000000000b2';
const GONE = '00000000-0000-4000-8000-0000000000b9';
const PEOPLE = [
  { userId: BARSIK, name: 'Barsik', colour: 'var(--color-series-1)' },
  { userId: MURKA, name: 'Murka', colour: 'var(--color-series-2)' },
];
const owner = { kind: 'location', id: '00000000-0000-4000-8000-0000000000a1' };
const EVENING = {
  id: '00000000-0000-4000-8000-0000000000f1',
  name: 'Evening',
  userIds: [GONE, BARSIK],
  queues: [
    { id: 'q1', name: null, preset: 'night', owner, ownerName: 'Cat tower' },
    { id: 'q2', name: null, preset: 'night', owner, ownerName: 'Attic' },
    { id: 'q3', name: 'Late mice', preset: null, owner, ownerName: 'Attic' },
  ],
};

function show(permissions: string[], teams: object[], refusal?: object) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/teams' && method === 'GET') return { status: 200, body: teams };
    if (refusal !== undefined && method !== 'GET') return { status: 409, body: refusal };
    if (method === 'DELETE') return { status: 204 };
    if (method === 'POST' || method === 'PATCH') return { status: 200, body: EVENING };
    return { status: 200, body: [] };
  });
  renderInApp(<TeamsSection people={PEOPLE} />, { clock: new FakeClock(TEST_NOW), fetch });
  return fetch;
}

describe('the teams under the people’s weeks (teams spec)', () => {
  it('shows a team’s people and how many queues name it; a reader has no buttons', async () => {
    show(['presence.view'], [EVENING]);
    const section = await screen.findByRole('region', { name: 'Teams' });
    const row = within(section).getByRole('listitem');
    expect(row).toHaveTextContent('Eveningin 3 queuesBarsikno account');
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('is not there for a reader while there are no teams', async () => {
    const fetch = show(['presence.view'], []);
    await waitFor(() => expect(fetch.calls.some((c) => c.path === '/api/teams')).toBe(true));
    expect(screen.queryByRole('region', { name: 'Teams' })).toBeNull();
  });

  it('makes a team once it has a name and a person', async () => {
    const user = userEvent.setup();
    const fetch = show(['presence.view', 'teams.manage'], []);
    await user.click(await screen.findByRole('button', { name: 'New team' }));
    const dialog = await screen.findByRole('dialog', { name: 'New team' });
    const add = within(dialog).getByRole('button', { name: 'Add the team' });
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Weekend');
    expect(add).toBeDisabled();
    expect(within(dialog).getByText('Choose at least one person.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Murka' }));
    await user.click(add);
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/teams',
        body: { name: 'Weekend', userIds: [MURKA] },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says which queues follow a change, and keeps the dialog open on a refusal', async () => {
    const user = userEvent.setup();
    show(['presence.view', 'teams.manage'], [EVENING], { code: 'team_exists', error: 'Taken' });
    await user.click(await screen.findByRole('button', { name: 'Change the team Evening' }));
    const dialog = await screen.findByRole('dialog', { name: 'Team Evening' });
    expect(
      within(dialog).getByText(/Night \(Cat tower\), Night \(Attic\), Late mice/),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: 'no account' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/Another team has this name/)).toBeInTheDocument();
  });

  it('asks before deleting, naming the people who take the team’s place', async () => {
    const user = userEvent.setup();
    const fetch = show(['presence.view', 'teams.manage'], [EVENING]);
    await user.click(await screen.findByRole('button', { name: 'Change the team Evening' }));
    await user.click(await screen.findByRole('button', { name: 'Delete the team' }));
    const question = await screen.findByRole('dialog', { name: 'Delete the team “Evening”?' });
    expect(question).toHaveTextContent(/take its place in their conditions: Barsik, no account/);
    await user.click(within(question).getByRole('button', { name: 'Delete the team' }));
    await waitFor(() =>
      expect(fetch.calls.some((c) => c.method === 'DELETE' && c.path.endsWith(EVENING.id))).toBe(
        true,
      ),
    );
  });
});
