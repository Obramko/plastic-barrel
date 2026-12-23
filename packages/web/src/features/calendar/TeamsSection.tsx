import { Add, Edit } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { Swatch } from './DayList.tsx';
import { TeamDialog, type TeamPerson } from './TeamDialog.tsx';
import { byName, type TeamWithQueues, teamsQuery } from './teams.ts';

/**
 * The farm's teams under the people's weeks (teams spec): their people, how many queues name each,
 * and for `teams.manage` a dialog to change them. Not there for a reader while there are no teams.
 */
export function TeamsSection({ people }: { people: TeamPerson[] }) {
  const { t } = useLingui();
  const api = useApi();
  const teams = useQuery(teamsQuery(api));
  const me = useMe().data;
  const manage = me != null && can(me, 'teams.manage');
  const [editing, setEditing] = useState<TeamWithQueues | 'new' | null>(null);
  if (!manage && (teams.data ?? []).length === 0) return null;
  return (
    <Section title={<Trans>Teams</Trans>}>
      <p className="m-0 max-w-[65ch] text-muted">
        <Trans>
          A set of people that a queue’s conditions can name in place of each person. Change the
          team, and every queue that names it follows.
        </Trans>
      </p>
      {teams.data === undefined ? (
        <p role={teams.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {teams.isError ? (
            <Trans>Could not load the teams.</Trans>
          ) : (
            <Trans>Loading the teams…</Trans>
          )}
        </p>
      ) : (
        <>
          {teams.data.length > 0 && (
            <ul className="m-0 flex list-none flex-col p-0">
              {teams.data.map((team) => {
                const name = team.name;
                return (
                  <li
                    key={team.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-rule border-t py-2.5 desk:grid-cols-[11rem_minmax(0,1fr)_auto]"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="break-words font-semibold">{name}</span>
                      {team.queues.length > 0 && (
                        <span className="text-meta text-muted">
                          {plural(team.queues.length, { one: 'in # queue', other: 'in # queues' })}
                        </span>
                      )}
                    </span>
                    <span className="col-span-2 row-start-2 flex min-w-0 flex-wrap gap-x-4 gap-y-1 desk:col-span-1 desk:row-start-auto">
                      {byName(team.userIds, people).map((userId) => {
                        const person = people.find((one) => one.userId === userId);
                        return person === undefined ? (
                          <span key={userId} className="text-muted">
                            <Trans>no account</Trans>
                          </span>
                        ) : (
                          <span key={userId} className="inline-flex min-w-0 items-center gap-2">
                            <Swatch colour={person.colour} />
                            <span className="break-words">{person.name}</span>
                          </span>
                        );
                      })}
                    </span>
                    {manage ? (
                      <Button
                        aria-label={t`Change the team ${name}`}
                        onPress={() => setEditing(team)}
                      >
                        <Edit size={16} aria-hidden="true" />
                        <span aria-hidden="true">
                          <Trans>Change</Trans>
                        </span>
                      </Button>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {manage && (
            <span>
              <Button onPress={() => setEditing('new')}>
                <Add size={16} aria-hidden="true" />
                <Trans>New team</Trans>
              </Button>
            </span>
          )}
        </>
      )}
      {editing !== null && (
        <TeamDialog
          team={editing === 'new' ? null : editing}
          people={people}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  );
}
