import { Trans } from '@lingui/react/macro';
import { useRouter } from '@tanstack/react-router';
import { useContext, useEffect } from 'react';
import { Button } from '../ui/Button.tsx';
import { BuildContext, reloadForBuild, useNewBuild } from './build.ts';

/**
 * A quiet line at the top of the page once the server serves a newer build of the app than this page
 * runs, with a button that reloads it. Nothing reloads by itself here: a person may be filling a
 * form. The next move to another page takes the new build (`useLoadNewBuildOnNavigation`).
 */
export function NewVersionLine() {
  const newBuild = useNewBuild();
  if (newBuild === null) return null;
  return (
    <p role="status" className="m-0 flex flex-wrap items-center gap-x-4 gap-y-2 text-muted">
      <Trans>A new version of the app is available.</Trans>
      <Button onPress={() => location.reload()}>
        <Trans>Reload</Trans>
      </Button>
    </p>
  );
}

/**
 * While the server serves a newer build, a move to another page loads that page in full, so the
 * person gets the new build on the way without losing anything. A change of tab or filter on the same
 * page stays in the app. The address may not have changed yet, so the page asked for is loaded by
 * its own address.
 */
export function useLoadNewBuildOnNavigation(): void {
  const router = useRouter();
  const watch = useContext(BuildContext);
  useEffect(
    () =>
      router.subscribe('onBeforeNavigate', (event) => {
        const newBuild = watch.newBuild();
        if (event.pathChanged && newBuild !== null) {
          reloadForBuild(newBuild, { href: event.toLocation.publicHref });
        }
      }),
    [router, watch],
  );
}
