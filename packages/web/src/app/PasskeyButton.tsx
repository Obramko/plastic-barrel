import { FingerprintRecognition } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { errorMessage, useApi } from './api.ts';
import { signWithPasskey } from './passkeySupport.ts';
import { ME_KEY } from './session.ts';

/**
 * Signs in with a passkey (accounts spec 5.3): the device offers the ones it has for the farm, and
 * the server finds the person by the one they pick. On success the session query switches to the app.
 */
export function PasskeyButton() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  async function signIn(): Promise<typeof message> {
    try {
      const options = await api.POST('/api/auth/passkey/options');
      if (options.data === undefined) {
        const text = errorMessage(options.error) ?? t`The server did not sign you in.`;
        return { tone: 'error', text };
      }
      const answer = await signWithPasskey(options.data);
      const { data, error } = await api.POST('/api/auth/passkey', { body: answer });
      if (data !== undefined) {
        queryClient.setQueryData(ME_KEY, data);
        return null;
      }
      const text =
        error?.code === 'user_blocked'
          ? t`This account is blocked. Ask whoever looks after the farm to unblock it.`
          : (errorMessage(error) ?? t`The server did not sign you in.`);
      return { tone: 'error', text };
    } catch (failure) {
      // A request that got no answer fails with a TypeError; anything else comes from the device.
      return failure instanceof TypeError
        ? { tone: 'error', text: t`Could not reach the server. Try again in a moment.` }
        : { tone: 'info', text: t`No passkey was used. Try again, or sign in another way.` };
    }
  }

  return (
    <>
      <Button
        className="w-full"
        isPending={pending}
        onPress={async () => {
          setPending(true);
          setMessage(null);
          setMessage(await signIn());
          setPending(false);
        }}
      >
        <FingerprintRecognition size={20} aria-hidden className="shrink-0" />
        <Trans>Sign in with a passkey</Trans>
      </Button>
      {message !== null && <Alert tone={message.tone}>{message.text}</Alert>}
    </>
  );
}
