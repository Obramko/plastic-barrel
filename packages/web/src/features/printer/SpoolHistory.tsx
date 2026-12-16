import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import {
  filamentProfilesQuery,
  namedColoursQuery,
  type SpoolmanFilament,
  spoolmanFilamentsQuery,
} from '../production/queries.ts';
import { SpoolSwatch } from '../spools/SpoolSwatch.tsx';
import { type LabelSpool, labelSpoolOfRow, useSpoolLabel } from '../spools/spoolLabel.ts';
import { listLines, useListText } from './untracked.ts';

type Stretch =
  paths['/api/spool-history']['get']['responses'][200]['content']['application/json'][number];
type Cause = Stretch['loadedBy'];

/** How many stretches show at first, and how many more each "Show more" adds. */
const PAGE = 20;

export function spoolHistoryQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: ['spool-history', printerId],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/spool-history', {
        params: { query: { printerId } },
      });
      if (data === undefined) throw new ApiError('GET /api/spool-history', response.status);
      return data;
    },
  });
}

/**
 * Which spools stood on the printer, from when to when (spec 4.5.13, F161), the newest first: on
 * the printer's History tab, under its prints.
 */
export function SpoolHistory({ printerId }: { printerId: string }) {
  const { t } = useLingui();
  const api = useApi();
  const history = useQuery(spoolHistoryQuery(api, printerId));
  const stretches = history.data ?? [];
  // Only a Spoolman spool needs the filaments, for its name and colour.
  const filaments = useQuery({
    ...spoolmanFilamentsQuery(api),
    enabled: stretches.some((stretch) => stretch.filamentId !== null),
  });
  // A stretch without tracking names its list's profiles and colours (untracked filament 10.4).
  const untracked = stretches.some((stretch) => (stretch.untracked ?? null) !== null);
  const profiles = useQuery({ ...filamentProfilesQuery(api), enabled: untracked });
  const named = useQuery({ ...namedColoursQuery(api), enabled: untracked });
  const listText = useListText();
  const listOf = (stretch: Stretch) =>
    stretch.untracked == null
      ? null
      : profiles.data === undefined || named.data === undefined
        ? ''
        : listText(listLines(stretch.untracked, profiles.data, named.data));
  const [shown, setShown] = useState(PAGE);
  const newest = [...stretches].reverse();
  const tools = stretches.some(
    (stretch) => stretch.tool !== null && stretch.loadedBy !== 'history',
  );
  const byId = new Map((filaments.data?.filaments ?? []).map((f) => [f.id, f]));
  return (
    <Section title={t`Spools`}>
      {history.isPending ? (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading the spools…</Trans>
        </p>
      ) : history.isError ? (
        <p role="alert" className="m-0">
          <Trans>Could not load the spools.</Trans>
        </p>
      ) : newest.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No spools recorded on this printer yet.</Trans>
        </p>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col p-0">
            {newest.slice(0, shown).map((stretch) => (
              <StretchRow
                key={`${stretch.tool}/${stretch.loadedAt}/${stretch.spoolId}`}
                stretch={stretch}
                filament={stretch.filamentId === null ? undefined : byId.get(stretch.filamentId)}
                list={listOf(stretch)}
                showTool={tools}
              />
            ))}
          </ul>
          {newest.length > shown && (
            <Button
              variant="quiet"
              className="self-start"
              onPress={() => setShown((count) => count + PAGE)}
            >
              <Trans>Show more</Trans>
            </Button>
          )}
        </>
      )}
    </Section>
  );
}

function StretchRow({
  stretch,
  filament,
  list,
  showTool,
}: {
  stretch: Stretch;
  filament: SpoolmanFilament | undefined;
  /** The list of a stretch without tracking, in words; null for a spool or a filament by hand. */
  list: string | null;
  showTool: boolean;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const look = useSpoolLabel();
  const on = useCauseOn();
  const off = useCauseOff();
  const when = (at: string) =>
    dates.format(new Date(at), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  const from = when(stretch.loadedAt);
  const to = stretch.unloadedAt === null ? t`now` : when(stretch.unloadedAt);
  // A spool reads by its label's first line, as everywhere else (spool label design).
  const spool: LabelSpool | null =
    list !== null
      ? null
      : stretch.manual !== null
        ? {
            source: 'manual',
            id: null,
            filamentId: null,
            material: stretch.manual.material,
            colour: stretch.manual.colour,
            filamentName: null,
            vendor: null,
            multiColourHexes: null,
            multiColourKind: null,
            comment: null,
          }
        : filament !== undefined
          ? labelSpoolOfRow({ id: stretch.spoolId ?? '', filament })
          : null;
  const drawn = spool === null ? null : look(spool);
  const title =
    list !== null ? t`Not tracked` : (drawn?.parts.title ?? t`Spool №${stretch.spoolId ?? ''}`);
  const what =
    list !== null
      ? list === ''
        ? null
        : list
      : stretch.manual !== null
        ? t`Entered by hand`
        : filament !== undefined
          ? `№${stretch.spoolId ?? ''}`
          : null;
  const tool = showTool && stretch.tool !== null ? t`Tool T${stretch.tool}` : null;
  // A filament entered by hand is always a person's doing.
  const put = stretch.manual !== null ? t`Entered in the manager` : on(stretch.loadedBy);
  const how =
    stretch.loadedBy === 'history'
      ? t`From the printer’s job history: the first and the last print with it`
      : stretch.unloadedBy === null
        ? put
        : t`${put} · ${off(stretch.unloadedBy)}`;
  return (
    <li className="flex items-start gap-3 border-rule border-t py-2 first:border-t-0">
      <span className="mt-1 flex shrink-0">
        <SpoolSwatch hexes={drawn?.hexes ?? []} kind={drawn?.kind ?? null} size="tile" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="[overflow-wrap:anywhere] font-medium">{title}</span>
        <span className="text-meta">
          {[tool, what, `${from} – ${to}`].filter((part) => part !== null).join(' · ')}
        </span>
        <span className="text-meta text-muted">{how}</span>
      </span>
    </li>
  );
}

/** What put a spool on, as a person reads it. */
function useCauseOn(): (cause: Cause) => string {
  const { t } = useLingui();
  const words: Record<Cause, string> = {
    printer: t`Set on the printer`,
    picked: t`Picked in the manager`,
    replaced: t`“Spool replaced”`,
    taken: t`Taken from another printer`,
    archived: t`Printer archived`,
    history: t`From the printer’s job history`,
    unlinked: t`Unlinked in the manager`,
  };
  return (cause) => words[cause];
}

/** What took a spool off, as a person reads it. */
function useCauseOff(): (cause: Cause) => string {
  const { t } = useLingui();
  const words: Record<Cause, string> = {
    printer: t`changed on the printer`,
    picked: t`changed in the manager`,
    replaced: t`replaced by “Spool replaced”`,
    taken: t`taken to another printer`,
    archived: t`printer archived`,
    history: t`from the printer’s job history`,
    unlinked: t`unlinked`,
  };
  return (cause) => words[cause];
}
