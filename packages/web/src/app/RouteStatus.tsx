import { Trans } from '@lingui/react/macro';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { isChunkError, isReloading, reloadAfterChunkError } from './build.ts';

/** Shown while a page that loads on demand is on its way. */
export function RoutePending() {
  return (
    <p role="status" className="m-0 text-muted">
      <Trans>Loading…</Trans>
    </p>
  );
}

/**
 * Shown when a page fails: its code did not load (offline, or a new version replaced it) or it broke
 * while drawing. Code that did not load reloads the page once by itself, which brings the current
 * version; the page says it is loading meanwhile. A second failure within a minute shows the error,
 * and the Reload button fetches the current version of the app.
 */
export function RouteError({ error }: Partial<Pick<ErrorComponentProps, 'error'>>) {
  const [reloading] = useState(
    () => isReloading() || (isChunkError(error) && reloadAfterChunkError()),
  );
  if (reloading) return <RoutePending />;
  return (
    <div className="flex flex-col items-start gap-4">
      <p role="alert" className="m-0 max-w-prose text-muted">
        <Trans>Could not open this page. Check the connection and reload it.</Trans>
      </p>
      <Button onPress={() => location.reload()}>
        <Trans>Reload</Trans>
      </Button>
    </div>
  );
}
