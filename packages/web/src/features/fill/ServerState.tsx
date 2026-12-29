import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import type { FillJob } from './job.ts';
import type { ServerFill } from './useServerFill.ts';

/** How the search on the server is, where that is more than its printers say. */
export function ServerState({
  server,
  mayChoose,
}: {
  server: ServerFill;
  /** The person may compute in the browser instead. */
  mayChoose: boolean;
}) {
  const { t } = useLingui();
  const { job, refused, elsewhere, retry, more } = server;
  if (refused !== null) {
    return (
      <Alert tone="error">
        <div className="flex flex-wrap items-center gap-x-3">
          {refused}
          <Button variant="quiet" onPress={retry}>
            <Trans>Try again</Trans>
          </Button>
        </div>
      </Alert>
    );
  }
  if (elsewhere) {
    return (
      <Alert tone="info">
        <Trans>This search was changed in another window. Reload the page to see it.</Trans>
      </Alert>
    );
  }
  switch (job?.state) {
    case 'waiting':
    case 'running':
      return (
        <p role="status" className="m-0 text-muted">
          {job.before > 0
            ? t({
                message: plural(job.before, {
                  one: 'The server works on one search at a time: # is before yours. You can leave this page and come back.',
                  other:
                    'The server works on one search at a time: # are before yours. You can leave this page and come back.',
                }),
              })
            : t`The server is searching. You can leave this page and come back.`}
        </p>
      );
    case 'interrupted':
      return (
        <Alert tone="warning">
          <div className="flex flex-wrap items-center gap-x-3">
            <Trans>
              The search on the server stopped before its end. The beds found so far are here.
            </Trans>
            <Button variant="quiet" onPress={() => more()}>
              <Trans context="continues an interrupted search">Go on</Trans>
            </Button>
          </div>
        </Alert>
      );
    case 'failed':
      return (
        <Alert tone="error">
          <Failure problem={job.problem} mayChoose={mayChoose} />
        </Alert>
      );
    default:
      return null;
  }
}

function Failure({ problem, mayChoose }: { problem: FillJob['problem']; mayChoose: boolean }) {
  switch (problem) {
    case 'memory':
      return mayChoose ? (
        <Trans>
          This project needs more memory than the server gives a search. Compute in the browser
          instead.
        </Trans>
      ) : (
        <Trans>This project needs more memory than the server gives a search.</Trans>
      );
    case 'silent':
    case 'died':
      return (
        <Trans>The search ended with an error on the server. “Search more” starts it again.</Trans>
      );
    case 'too_large':
      return <Trans>The project is too large: unpacked, it takes more than 512 MB.</Trans>;
    default:
      return (
        <Trans>The server cannot read this version’s project any more. Reload the page.</Trans>
      );
  }
}
