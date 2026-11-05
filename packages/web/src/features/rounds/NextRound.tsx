import { ChevronDown, ChevronUp, Renew, User, Warning } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useHold } from '../../app/hold.ts';
import { locationsQuery } from '../../app/locations.ts';
import { printersQuery } from '../../app/printers.ts';
import { type RoundForecast, roundsQuery } from '../../app/rounds.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';

type LocationRounds = RoundForecast['locations'][number];

/** The browser key that keeps a person's choice to fold the round card (README decision 5). */
function storageKey(userId: string): string {
  return `pb-round-folded:${userId}`;
}

function readFolded(userId: string): boolean {
  try {
    return localStorage.getItem(storageKey(userId)) === '1';
  } catch {
    return false;
  }
}

function writeFolded(userId: string, folded: boolean): void {
  try {
    if (folded) localStorage.setItem(storageKey(userId), '1');
    else localStorage.removeItem(storageKey(userId));
  } catch {
    // A browser that keeps nothing folds the card for this page only.
  }
}

/** Usernames by id, from who is present at the location (`GET /api/presence`). */
function usePeople(locationId: string): ReadonlyMap<string, string> {
  const api = useApi();
  const presence = useQuery({
    queryKey: ['presence', locationId],
    queryFn: async () => {
      const { data } = await api.GET('/api/presence', { params: { query: { locationId } } });
      return data ?? [];
    },
  });
  return new Map(
    (presence.data ?? []).flatMap((stretch) =>
      stretch.userId === null || stretch.username === null
        ? []
        : [[stretch.userId, stretch.username]],
    ),
  );
}

function RoundCard({
  entry,
  name,
  named,
  onHold,
  folded,
  onFold,
}: {
  entry: LocationRounds;
  name: string;
  named: boolean;
  onHold: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const hold = useHold();
  const bodyId = useId();
  const titleId = useId();
  const people = usePeople(entry.locationId);
  const printers = useQuery(printersQuery(api)).data ?? [];
  const advice = useQuery(roundsQuery(api)).data?.advice ?? {};
  const [round, after] = entry.rounds;
  const names = (ids: string[]) => ids.map((id) => people.get(id) ?? '…').join(', ');
  const printerName = (id: string) => printers.find((printer) => printer.id === id)?.name ?? '…';

  let body: React.ReactNode;
  if (onHold) {
    const until = hold?.endsAt == null ? null : dates.time(new Date(hold.endsAt));
    body = (
      <p className="m-0 text-muted">
        {until === null ? (
          <Trans>Nobody is called to the farm until the hold ends</Trans>
        ) : (
          <Trans>Nobody is called to the farm until {until}</Trans>
        )}
      </p>
    );
  } else if (round === undefined) {
    body = (
      <div className="flex flex-col gap-1">
        <p className="m-0 font-medium">
          <Trans>No rounds planned</Trans>
        </p>
        <p className="m-0 text-meta text-muted">
          <Trans>
            Nobody is scheduled here, so the scheduler cannot tell when plates get cleared.
          </Trans>{' '}
          <Link to="/settings" search={{ tab: 'locations' }} className="font-medium text-brass-hi">
            <Trans>Set staffed hours</Trans>
          </Link>
        </p>
      </div>
    );
  } else {
    const count = round.printers.length;
    const time = dates.time(new Date(round.at));
    body = (
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <p className="m-0 flex flex-wrap items-baseline gap-x-3">
            <span className="mono font-semibold text-title">{time}</span>
            <span>
              {count === 0
                ? t`No printer is ready for it yet`
                : t({
                    message: plural(count, {
                      one: '# printer in the order you walk them',
                      other: '# printers in the order you walk them',
                    }),
                  })}
            </span>
          </p>
          <p className="m-0 text-meta text-muted">
            <Trans>
              When the scheduler expects the plates to be cleared. Your visit, on the left, may come
              a little earlier.
            </Trans>
          </p>
        </div>
        {count > 0 && (
          <ol className="m-0 flex list-none flex-col p-0">
            {round.printers.map((stop, index) => {
              const own = advice[stop.printerId];
              const runout =
                own?.advice === 'change_now' && own.runoutAt !== null
                  ? dates.time(new Date(own.runoutAt))
                  : null;
              const ready = dates.time(new Date(stop.readyAt));
              return (
                <li
                  key={stop.printerId}
                  className="flex items-start gap-3 border-rule border-t py-2.5"
                >
                  <span
                    aria-hidden="true"
                    className="mono flex size-7 shrink-0 items-center justify-center rounded-full border border-control-edge text-meta"
                  >
                    {index + 1}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold">{printerName(stop.printerId)}</span>
                      {stop.action === 'spool_change' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-check/15 px-2 py-0.5 text-meta text-check">
                          <Renew size={12} aria-hidden="true" />
                          <Trans>Change spool</Trans>
                        </span>
                      ) : (
                        <span className="text-muted">
                          <Trans>Clear the plate</Trans>
                        </span>
                      )}
                      <span className="text-meta text-muted">
                        <Trans>ready {ready}</Trans>
                      </span>
                    </span>
                    {runout !== null && (
                      <span className="inline-flex items-start gap-1 text-meta text-check">
                        <Warning size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
                        <Trans>Change the spool now: it runs out at about {runout}.</Trans>
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {after !== undefined && (
          <p className="m-0 border-rule border-t pt-2.5 text-meta text-muted">
            {after.userIds.length === 0
              ? t`The round after that: ${dates.time(new Date(after.at))}`
              : t`The round after that: ${dates.time(new Date(after.at))}, ${names(after.userIds)}`}
          </p>
        )}
      </div>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-3 rounded-surface border border-rule bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={titleId} className="m-0 grow text-meta text-muted">
          {named ? t`Next round · ${name}` : t`Next round`}
        </h2>
        {round !== undefined && round.userIds.length > 0 && !onHold && (
          <span className="inline-flex items-center gap-1.5 text-meta">
            <User size={14} aria-hidden="true" className="text-muted" />
            {names(round.userIds)}
          </span>
        )}
        <Button
          variant="quiet"
          aria-expanded={!folded}
          aria-controls={bodyId}
          onPress={() => onFold(!folded)}
        >
          {folded ? <Trans>Show</Trans> : <Trans>Hide</Trans>}
          {folded ? (
            <ChevronDown size={16} aria-hidden="true" />
          ) : (
            <ChevronUp size={16} aria-hidden="true" />
          )}
        </Button>
      </div>
      <div id={bodyId} hidden={folded}>
        {!folded && body}
      </div>
    </section>
  );
}

/**
 * The next round of each location (plan Task 3.3): when the scheduler expects the plates to be
 * cleared, the printers in walk order with what each needs, the people on shift and the round after
 * that. A card folds, and the fold is kept in the browser per person. "Then likely" lines wait for
 * the scheduler's decisions (plan Phase 7).
 */
export function NextRounds() {
  const api = useApi();
  const me = useMe().data;
  const allowed = me != null && can(me, 'printers.view');
  const forecast = useQuery({ ...roundsQuery(api), enabled: allowed }).data;
  const locations = useQuery({ ...locationsQuery(api), enabled: allowed }).data ?? [];
  useNow(60_000);
  const [folded, setFolded] = useState<boolean | null>(null);
  if (!allowed || me == null || forecast === undefined) return null;
  const shownFolded = folded ?? readFolded(me.id);
  const fold = (next: boolean) => {
    writeFolded(me.id, next);
    setFolded(next);
  };
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {forecast.locations.map((entry) => (
        <RoundCard
          key={entry.locationId}
          entry={entry}
          name={locations.find((location) => location.id === entry.locationId)?.name ?? ''}
          named={forecast.locations.length > 1}
          onHold={forecast.onHold}
          folded={shownFolded}
          onFold={fold}
        />
      ))}
    </div>
  );
}
