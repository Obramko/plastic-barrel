import { Trans } from '@lingui/react/macro';
import { lazy, Suspense } from 'react';
import { Button } from '../ui/Button.tsx';
import { SignIn } from './SignIn.tsx';
import { useMe } from './session.ts';

/** The signed-in frame loads on its own, so the sign-in page does not wait for it. */
const loadShell = () => import('./Shell.tsx');
const Shell = lazy(() => loadShell().then((module) => ({ default: module.Shell })));

/** `GET /api/auth/me` decides between the app and the sign-in page; a 401 anywhere comes back here. */
export function Root() {
  const me = useMe();
  const loading = (
    <main className="flex min-h-dvh items-center justify-center">
      <p role="status" className="m-0 text-muted">
        <Trans>Loading…</Trans>
      </p>
    </main>
  );

  if (me.data === null) return <SignIn />;
  if (me.data !== undefined) {
    return (
      <Suspense fallback={loading}>
        <Shell me={me.data} />
      </Suspense>
    );
  }
  if (me.isError) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-4 text-center">
        <p role="alert" className="m-0 text-muted">
          <Trans>Could not reach the server.</Trans>
        </p>
        <Button onPress={() => void me.refetch()} isPending={me.isFetching}>
          <Trans>Try again</Trans>
        </Button>
      </main>
    );
  }
  // Most visits are signed in, so the shell downloads while the server answers who is signed in.
  void loadShell();
  return loading;
}
