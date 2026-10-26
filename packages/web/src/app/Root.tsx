import { Trans } from '@lingui/react/macro';
import { Button } from '../ui/Button.tsx';
import { Shell } from './Shell.tsx';
import { SignIn } from './SignIn.tsx';
import { useMe } from './session.ts';

/** `GET /api/auth/me` decides between the app and the sign-in page; a 401 anywhere comes back here. */
export function Root() {
  const me = useMe();

  if (me.data === null) return <SignIn />;
  if (me.data !== undefined) return <Shell me={me.data} />;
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
  return (
    <main className="flex min-h-dvh items-center justify-center">
      <p role="status" className="m-0 text-muted">
        <Trans>Loading…</Trans>
      </p>
    </main>
  );
}
