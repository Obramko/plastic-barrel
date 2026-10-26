import { Trans } from '@lingui/react/macro';
import { Button } from '../ui/Button.tsx';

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
 * while drawing. Reloading fetches the current version of the app.
 */
export function RouteError() {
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
