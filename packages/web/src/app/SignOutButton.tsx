import { Logout } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { useSignOut } from './session.ts';

export function SignOutButton({ className = '' }: { className?: string }) {
  const signOut = useSignOut();
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="quiet"
      isPending={pending}
      onPress={() => {
        setPending(true);
        void signOut().finally(() => setPending(false));
      }}
      className={`px-1.5 text-cap ${className}`}
    >
      <Logout size={16} aria-hidden="true" />
      <Trans>Sign out</Trans>
    </Button>
  );
}
