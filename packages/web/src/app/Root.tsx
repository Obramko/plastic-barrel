import { Trans } from '@lingui/react/macro';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useState } from 'react';
import {
  forgetKioskDevice,
  isKioskDevice,
  markKioskDevice,
} from '../features/kiosk/kioskDevice.ts';
import { Button } from '../ui/Button.tsx';
import { AwaitingRole } from './AwaitingRole.tsx';
import { RESET_PATH } from './resetPath.ts';
import { takeReturnPath } from './returnPath.ts';
import { SignIn } from './SignIn.tsx';
import { useMe } from './session.ts';

/** The signed-in frame loads on its own, so the sign-in page does not wait for it. */
const loadShell = () => import('./Shell.tsx');
const Shell = lazy(() => loadShell().then((module) => ({ default: module.Shell })));
/** A kiosk screen's parts load only on a kiosk, so nobody else downloads them. */
const loadKiosk = () => import('../features/kiosk/screens.ts');
const ConnectScreen = lazy(() => loadKiosk().then((module) => ({ default: module.ConnectScreen })));
const KioskShell = lazy(() => loadKiosk().then((module) => ({ default: module.KioskShell })));

/** Few people ever open a reset link, so its page loads on its own. */
const ResetPassword = lazy(() =>
  import('./ResetPassword.tsx').then((module) => ({ default: module.ResetPassword })),
);

/** `GET /api/auth/me` decides between the app and the sign-in page; a 401 anywhere comes back here. */
export function Root() {
  const me = useMe();
  // A kiosk screen whose session ended or was disconnected shows the connect screen again, never the
  // password sign-in (kiosk design, section 4).
  const [kioskDevice, setKioskDevice] = useState(isKioskDevice);
  const kiosk = me.data?.kiosk ?? null;
  useEffect(() => {
    if (kiosk !== null) {
      markKioskDevice();
      setKioskDevice(true);
    }
  }, [kiosk]);
  // Signed in through another site, the person comes back to the page they opened before.
  const router = useRouter();
  const signedIn = me.data != null && kiosk === null;
  useEffect(() => {
    if (!signedIn) return;
    const path = takeReturnPath();
    if (path !== null) router.history.replace(path);
  }, [signedIn, router]);
  const resetting = useRouterState({ select: (state) => state.location.pathname }) === RESET_PATH;
  const loading = (
    <main className="flex min-h-dvh items-center justify-center">
      <p role="status" className="m-0 text-muted">
        <Trans>Loading…</Trans>
      </p>
    </main>
  );

  // A reset link works for whoever holds it, whoever is signed in here.
  if (resetting) {
    return (
      <Suspense fallback={loading}>
        <ResetPassword />
      </Suspense>
    );
  }
  if (me.data === null) {
    if (!kioskDevice) {
      return (
        <SignIn
          onKioskMode={() => {
            markKioskDevice();
            setKioskDevice(true);
          }}
        />
      );
    }
    return (
      <Suspense fallback={loading}>
        <ConnectScreen
          onPassword={() => {
            forgetKioskDevice();
            setKioskDevice(false);
          }}
        />
      </Suspense>
    );
  }
  if (me.data !== undefined) {
    const data = me.data;
    // Signing in with Google made this person; there is nothing for them until an admin gives a role.
    if (data.kiosk == null && data.roles.length === 0 && data.awaitingRoleSince != null) {
      return <AwaitingRole username={data.username} />;
    }
    return (
      <Suspense fallback={loading}>
        {data.kiosk != null ? (
          <KioskShell me={{ ...data, kiosk: data.kiosk }} />
        ) : (
          <Shell me={data} />
        )}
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
