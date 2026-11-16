import { Logout } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { Brand } from './Brand.tsx';
import { useSignOut } from './session.ts';
import { useEffectiveLanguage } from './settings.ts';

/**
 * The only page of a person whom signing in with Google created, until an admin gives them a role
 * (Google spec 5.6). The admins see them on the Access tab.
 */
export function AwaitingRole({ username }: { username: string }) {
  const signOut = useSignOut();
  // The farm's language, or the person's own once they have one, as in the app.
  useEffectiveLanguage();
  const [pending, setPending] = useState(false);
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="flex w-full max-w-[360px] flex-col gap-6">
        <Brand height={32} animate="loop" />
        <section aria-labelledby="awaiting-role-title" className="surface flex flex-col gap-4 p-6">
          <h1 id="awaiting-role-title" className="m-0 font-semibold text-heading wrap-anywhere">
            <Trans>Welcome, {username}</Trans>
          </h1>
          <p className="m-0">
            <Trans>
              Your account is created. The farm’s admin has not given you a role yet, so there is
              nothing to see here. The admins have been told.
            </Trans>
          </p>
          <Button
            isPending={pending}
            className="w-full"
            onPress={() => {
              setPending(true);
              void signOut().finally(() => setPending(false));
            }}
          >
            <Logout size={16} aria-hidden="true" />
            <Trans>Sign out</Trans>
          </Button>
        </section>
      </div>
    </main>
  );
}
