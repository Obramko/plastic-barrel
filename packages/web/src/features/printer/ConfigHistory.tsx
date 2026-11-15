import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Api, ApiError, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { useBytes } from '../../app/units.ts';
import { Button } from '../../ui/Button.tsx';
import { Select } from '../../ui/Select.tsx';
import { logKey } from './HealthPanel.tsx';

type Backups =
  paths['/api/printers/{id}/config-backups']['get']['responses'][200]['content']['application/json'];
type Version = Backups['files'][number]['versions'][number];
type DiffLine =
  paths['/api/printers/{id}/config-backups/diff']['get']['responses'][200]['content']['application/json']['hunks'][number]['lines'][number];

export function backupsKey(printerId: string) {
  return [...PRINTERS_KEY, printerId, 'config-backups'] as const;
}

export function backupsQuery(api: Api, printerId: string) {
  return queryOptions({
    queryKey: backupsKey(printerId),
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/config-backups', {
        params: { path: { id: printerId } },
      });
      if (data === undefined) throw new ApiError('GET config backups', response.status);
      return data;
    },
  });
}

function diffQuery(api: Api, printerId: string, from: number, to: number) {
  return queryOptions({
    queryKey: [...backupsKey(printerId), 'diff', from, to] as const,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/printers/{id}/config-backups/diff', {
        params: { path: { id: printerId }, query: { from, to } },
      });
      if (data === undefined) throw new ApiError('GET config diff', response.status);
      return data;
    },
    // Two versions never change, so their difference never does either.
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function useWhen(): (iso: string) => string {
  const dates = useDates();
  return (iso) =>
    dates.format(new Date(iso), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
}

/**
 * When the last backup ran and a button to run one now (spec 4.15), beside the panel title. Shown
 * only to someone who manages printers.
 */
export function BackUpNow({ printerId }: { printerId: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const when = useWhen();
  const backups = useQuery(backupsQuery(api, printerId));
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastRun = backups.data?.lastRun ?? null;

  async function backUp() {
    setPending(true);
    setFailed(false);
    try {
      const { data } = await api.POST('/api/printers/{id}/config-backups', {
        params: { path: { id: printerId } },
      });
      setFailed(data === undefined);
      void queryClient.invalidateQueries({ queryKey: backupsKey(printerId) });
      void queryClient.invalidateQueries({ queryKey: logKey(printerId) });
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  const time = lastRun === null ? null : when(lastRun.takenAt);
  const unread = (lastRun?.skipped ?? [])
    .filter((file) => file.reason === 'no_answer')
    .map((file) => file.path)
    .join(', ');
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {failed ? (
        <span role="alert" className="text-err text-meta">
          <Trans>The printer cannot be asked right now.</Trans>
        </span>
      ) : (
        time !== null && (
          <span className="text-meta text-muted">
            <Trans>Last backup {time}</Trans>
          </span>
        )
      )}
      {unread !== '' && (
        <span className="min-w-0 break-words text-check text-meta">
          <Trans>Not copied this time: {unread}. The last copies stay.</Trans>
        </span>
      )}
      <Button variant="plain" isPending={pending} onPress={() => void backUp()}>
        <Trans>Back up now</Trans>
      </Button>
    </div>
  );
}

const SIGNS = { added: '+', removed: '−', context: ' ' } as const;
const TONES = {
  added: 'bg-done/10 text-done',
  removed: 'bg-err/10 text-err',
  context: 'text-muted',
} as const;

function DiffView({ printerId, from, to }: { printerId: string; from: number; to: number }) {
  const { t } = useLingui();
  const diff = useQuery(diffQuery(useApi(), printerId, from, to));
  if (diff.data === undefined) {
    return (
      <p role={diff.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {diff.isError ? (
          diff.error instanceof ApiError && diff.error.status === 422 ? (
            <Trans>The two versions differ too much to compare here.</Trans>
          ) : (
            <Trans>Could not compare the versions.</Trans>
          )
        ) : (
          <Trans>Comparing…</Trans>
        )}
      </p>
    );
  }
  const lines = diff.data.hunks.flatMap((hunk) => hunk.lines);
  if (lines.length === 0) {
    return (
      <p className="m-0 text-muted">
        <Trans>The two versions are the same.</Trans>
      </p>
    );
  }
  const added = lines.filter((line) => line.kind === 'added').length;
  const removed = lines.filter((line) => line.kind === 'removed').length;
  const addedText = t({ message: plural(added, { one: '# line added', other: '# lines added' }) });
  const removedText = t({
    message: plural(removed, { one: '# line removed', other: '# lines removed' }),
  });
  // Unchanged lines go unannounced, so a screen reader names only what changed.
  const said: Record<DiffLine['kind'], string | null> = {
    added: t`Added:`,
    removed: t`Removed:`,
    context: null,
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-meta text-muted">{`${addedText}, ${removedText}`}</p>
      <ul
        aria-label={t`Changes`}
        className="mono m-0 max-h-[55dvh] list-none overflow-auto rounded-control bg-ground p-0 py-2 text-meta"
      >
        {diff.data.hunks.map((hunk) => {
          const before = hunk.oldStart;
          const after = hunk.newStart;
          return (
            <li key={`${before}-${after}`} className="pb-2 last:pb-0">
              <span className="block px-3 text-faint">
                <Trans>
                  Line {before} before, line {after} after
                </Trans>
              </span>
              <ul className="m-0 list-none p-0">
                {hunk.lines.map((line, index) => (
                  <li
                    // Lines repeat, so their place in the hunk is part of the key.
                    // biome-ignore lint/suspicious/noArrayIndexKey: the hunk never reorders
                    key={index}
                    className={`flex gap-2 whitespace-pre px-3 ${TONES[line.kind]}`}
                  >
                    <span aria-hidden="true" className="w-3 shrink-0 select-none">
                      {SIGNS[line.kind]}
                    </span>
                    {said[line.kind] !== null && (
                      <span className="sr-only">{said[line.kind]} </span>
                    )}
                    <span>{line.text}</span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The backed-up versions of one configuration file and what changed between two of them, the last
 * two by default (spec 4.15).
 */
export function ConfigHistory({ printerId, path }: { printerId: string; path: string }) {
  const { t } = useLingui();
  const when = useWhen();
  const bytes = useBytes();
  const backups = useQuery(backupsQuery(useApi(), printerId));
  const versions = backups.data?.files.find((file) => file.path === path)?.versions ?? [];
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null);

  if (backups.data === undefined) {
    return (
      <p role={backups.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {backups.isError ? (
          <Trans>Could not load the history.</Trans>
        ) : (
          <Trans>Loading the history…</Trans>
        )}
      </p>
    );
  }
  if (versions.length === 0) {
    return (
      <p className="m-0 text-muted">
        <Trans>No backup of this file yet.</Trans>
      </p>
    );
  }

  const label = (version: Version) => {
    const takenAt = when(version.takenAt);
    return version.removed ? t`${takenAt} (removed)` : takenAt;
  };
  const options = versions.map((version) => ({ id: String(version.id), label: label(version) }));
  const from = picked?.from ?? versions[1]?.id;
  const to = picked?.to ?? versions[0]?.id;

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-meta text-muted">
        <Trans>
          A version is kept each time the file changes. Config files may hold secrets such as API
          keys.
        </Trans>
      </p>
      <ul aria-label={t`Versions`} className="m-0 flex list-none flex-col p-0">
        {versions.map((version) => {
          const takenAt = when(version.takenAt);
          return (
            <li
              key={version.id}
              className="mono border-rule border-t py-1.5 text-meta first:border-t-0"
            >
              {version.removed
                ? t`${takenAt} · removed`
                : `${takenAt} · ${bytes(version.sizeBytes ?? 0)}`}
            </li>
          );
        })}
      </ul>
      {from === undefined || to === undefined ? (
        <p className="m-0 text-muted">
          <Trans>Only one version so far. A new one appears when the file changes.</Trans>
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <Select
              label={t`From`}
              options={options}
              value={String(from)}
              onChange={(value) => setPicked({ from: Number(value), to })}
            />
            <Select
              label={t`To`}
              options={options}
              value={String(to)}
              onChange={(value) => setPicked({ from, to: Number(value) })}
            />
          </div>
          <DiffView printerId={printerId} from={from} to={to} />
        </>
      )}
    </div>
  );
}
