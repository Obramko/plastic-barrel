import { CheckmarkFilled, Close, Renew, WarningAltFilled } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useDuration } from '../files/describe.tsx';
import { useSize } from '../files/VersionFiles.tsx';
import { REPACK_KEY, type RepackStatus, repackQuery } from './repackQuery.ts';

type Run = NonNullable<RepackStatus['run']>;

/** How the last run ended, with a mark: done, done with failed files, cancelled, or a full disk. */
function RunResult({ run }: { run: Run }) {
  const { t } = useLingui();
  const done = t({
    message: plural(run.doneFiles, { one: 'Repacked # file.', other: 'Repacked # files.' }),
  });
  if (run.stopped === 'storage_full') {
    const label = t`Stopped: the disk reached the free space to keep. ${done}`;
    return <StatusMark icon={WarningAltFilled} tone="text-err" label={label} truncate={false} />;
  }
  if (run.failedFiles > 0) {
    const failed = t({
      message: plural(run.failedFiles, {
        one: '# file could not be repacked and stays as it was.',
        other: '# files could not be repacked and stay as they were.',
      }),
    });
    const label = `${done} ${failed}`;
    return <StatusMark icon={WarningAltFilled} tone="text-check" label={label} truncate={false} />;
  }
  if (run.stopped === 'cancelled') {
    const label = t`Cancelled. ${done}`;
    return <StatusMark icon={Close} tone="text-muted" label={label} truncate={false} />;
  }
  return <StatusMark icon={CheckmarkFilled} tone="text-done" label={done} truncate={false} />;
}

/** A clean finish says nothing about files out of line since, as after a new level. */
function showsResult(run: Run, pendingFiles: number): boolean {
  return run.stopped !== 'finished' || run.failedFiles > 0 || pendingFiles === 0;
}

/** The files, the bytes and the time left of a run under way. */
function RunProgress({ run, cancelling }: { run: Run; cancelling: boolean }) {
  const { t } = useLingui();
  const size = useSize();
  const duration = useDuration();
  const left = (seconds: number) => {
    const time = seconds < 60 ? t`${seconds} s` : duration(seconds);
    return t`About ${time} left`;
  };
  const doneMegabytes = Math.round(run.doneBytes / 1_000_000);
  const total = size(run.totalBytes);
  const files = run.totalFiles;
  const done = run.doneFiles + run.failedFiles;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
        {cancelling ? (
          <span>
            <Trans>Stopping after this file</Trans>
          </span>
        ) : (
          <span>{t`${done} of ${files} files, ${doneMegabytes} of ${total}`}</span>
        )}
        {!cancelling && run.etaSeconds !== null && (
          <span className="text-muted">{left(run.etaSeconds)}</span>
        )}
      </div>
      <ProgressBar
        label={t`Repacking`}
        value={run.totalBytes === 0 ? 0 : run.doneBytes / run.totalBytes}
        size="medium"
      />
    </div>
  );
}

/**
 * The stored gcode files against the saved settings, and the button that brings them in line, with
 * its progress (gcode compression design, section 5).
 */
export function RepackPanel() {
  const { t } = useLingui();
  const api = useApi();
  const size = useSize();
  const queryClient = useQueryClient();
  const status = useQuery(repackQuery(api)).data;
  const [problem, setProblem] = useState<string | null>(null);

  async function start() {
    setProblem(null);
    const { data, error } = await api.POST('/api/files/repack');
    if (data === undefined) setProblem(errorMessage(error) ?? t`Could not start repacking.`);
    else queryClient.setQueryData(REPACK_KEY, data);
  }

  async function cancel() {
    await api.DELETE('/api/files/repack');
    await queryClient.invalidateQueries({ queryKey: REPACK_KEY });
  }

  if (status === undefined) return null;
  const { pending, run, state } = status;
  const busy = state !== 'idle' && run !== null;
  const bytes = size(pending.bytes);
  const needed = size(pending.neededBytes);
  const outOfLine = t({
    message: plural(pending.files, {
      one: `# file, ${bytes}, differs from these settings.`,
      other: `# files, ${bytes}, differ from these settings.`,
    }),
  });
  return (
    <section
      aria-label={t`Files already stored`}
      className="flex max-w-[40rem] flex-col gap-3 rounded-surface border border-rule bg-surface p-4"
    >
      <h4 className="m-0 font-medium text-body">
        <Trans>Files already stored</Trans>
      </h4>
      {busy ? (
        <>
          <RunProgress run={run} cancelling={state === 'cancelling'} />
          {state === 'running' && (
            <div>
              <Button variant="plain" onPress={() => void cancel()}>
                <Close size={16} aria-hidden="true" />
                <Trans>Cancel</Trans>
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          {run !== null && showsResult(run, pending.files) && <RunResult run={run} />}
          {pending.files === 0 ? (
            <p className="m-0">
              <Trans>All stored files match these settings.</Trans>
            </p>
          ) : (
            <>
              <p className="m-0">{outOfLine}</p>
              {pending.neededBytes > 0 && (
                <p className="m-0">
                  <Trans>Unpacking takes {needed} more disk.</Trans>
                </p>
              )}
              <p className="m-0 text-meta text-muted">
                <Trans>
                  Repacking runs in the background, one file at a time. Printing and uploads go on.
                </Trans>
              </p>
            </>
          )}
          <div>
            <Button variant="plain" isDisabled={pending.files === 0} onPress={() => void start()}>
              <Renew size={16} aria-hidden="true" />
              <Trans>Repack</Trans>
            </Button>
          </div>
        </>
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
    </section>
  );
}
