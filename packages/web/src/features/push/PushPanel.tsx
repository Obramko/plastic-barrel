import { MobileAdd } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import {
  deviceName,
  NoWorkerError,
  pushSupport,
  subscribe,
  subscribed,
  unsubscribe,
} from './browser.ts';
import { PUSH_KEY, pushQuery } from './devices.ts';

/**
 * Push on the person's own devices (Web Push spec 8): turns it on in this browser, or says what stands
 * in the way, and lists every device it is on in.
 */
export function PushPanel() {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const push = useQuery(pushQuery(api));
  const [support, setSupport] = useState(pushSupport);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const devices = push.data?.devices ?? [];
  const here = devices.some((device) => device.current);

  async function turnOn(publicKey: string) {
    setPending(true);
    setError(null);
    try {
      // Asked first, while the press still counts: browsers show the question only then.
      const answer = await Notification.requestPermission();
      setSupport(pushSupport());
      if (answer !== 'granted') {
        if (answer === 'default') setError(t`The browser did not get your permission. Try again.`);
        return;
      }
      const subscription = await subscribe(publicKey);
      const { data, error: failure } = await api.POST('/api/push/devices', {
        body: { ...subscribed(subscription), name: deviceName() },
      });
      if (data === undefined) {
        await subscription.unsubscribe();
        setError(errorMessage(failure) ?? t`The server did not turn push on.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: PUSH_KEY });
    } catch (failure) {
      setError(
        failure instanceof NoWorkerError
          ? t`The app has not finished loading here. Reload the page and try again.`
          : t`The browser could not turn push on. Check the connection and try again.`,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Section
      title={
        <span className="inline-flex items-center gap-2">
          <MobileAdd size={20} aria-hidden="true" />
          <Trans>Push notifications</Trans>
        </span>
      }
    >
      {push.data === undefined ? (
        push.isError ? (
          <p role="alert" className="m-0 text-err">
            <Trans>Could not load your devices.</Trans>
          </p>
        ) : (
          <p role="status" className="m-0 text-muted">
            <Trans>Loading your devices…</Trans>
          </p>
        )
      ) : (
        <>
          <p className="m-0 max-w-prose text-muted">
            <Trans>
              This app shows notifications on the device while it is closed. A tap opens the page it
              is about.
            </Trans>
          </p>
          {!here &&
            (support === 'ready' ? (
              <Button
                isPending={pending}
                onPress={() => void turnOn(push.data.publicKey)}
                className="self-start"
              >
                <Trans>Turn on push on this device</Trans>
              </Button>
            ) : (
              <Obstacle support={support} httpsUrl={push.data.httpsUrl} />
            ))}
          {error !== null && <Alert tone="error">{error}</Alert>}
          <div className="flex flex-col gap-1">
            <span className="font-medium text-meta text-muted">
              <Trans>Your devices</Trans>
            </span>
            {devices.length === 0 ? (
              <p className="m-0 text-muted">
                <Trans>Push is not on anywhere yet.</Trans>
              </p>
            ) : (
              <ul className="m-0 list-none p-0">
                {devices.map((device) => (
                  <PushDevice key={device.id} device={device} />
                ))}
              </ul>
            )}
          </div>
          <p className="m-0 max-w-prose text-meta text-muted">
            <Trans>
              Messages go through the push service of the browser’s maker (Google, Apple, Mozilla or
              Microsoft), encrypted. They name the printer and what happened, never people, notes or
              files. Signing out turns push off on that device.
            </Trans>
          </p>
        </>
      )}
    </Section>
  );
}

/** Why push cannot be turned on here, and what the person can do about it. */
function Obstacle({
  support,
  httpsUrl,
}: {
  support: Exclude<ReturnType<typeof pushSupport>, 'ready'>;
  httpsUrl: string | null;
}) {
  const texts: Record<typeof support, ReactNode> = {
    insecure:
      httpsUrl === null ? (
        <Trans>
          Browsers allow push only over HTTPS, and this page is open without it. Ask whoever runs
          the farm’s server for an HTTPS address.
        </Trans>
      ) : (
        <Trans>
          Browsers allow push only over HTTPS. Open the farm at{' '}
          <a
            href={`${httpsUrl}/notification-settings?section=channels`}
            className="wrap-anywhere text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
          >
            {httpsUrl}
          </a>{' '}
          and turn push on there.
        </Trans>
      ),
    'home-screen': (
      <Trans>
        On an iPhone or iPad push works only in the installed app. Press Share, then Add to Home
        Screen, open Plastic Barrel from there and come back to this page.
      </Trans>
    ),
    denied: (
      <Trans>
        Notifications from this site are blocked in the browser. Allow them in the site’s settings
        next to the address, or for an installed app in the phone’s settings, then reload the page.
      </Trans>
    ),
    none: (
      <Trans>
        This browser has no push notifications. Use a current Chrome, Edge, Firefox or Safari.
      </Trans>
    ),
  };
  return <Alert tone="info">{texts[support]}</Alert>;
}

interface Device {
  id: string;
  name: string;
  createdAt: string;
  current: boolean;
}

function PushDevice({ device }: { device: Device }) {
  const { t } = useLingui();
  const dates = useDates();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { name } = device;
  const date = dates.format(new Date(device.createdAt), { day: 'numeric', month: 'short' });

  async function remove() {
    setPending(true);
    setError(null);
    try {
      const { response, error: failure } = await api.DELETE('/api/push/devices/{id}', {
        params: { path: { id: device.id } },
      });
      if (!response.ok && response.status !== 404) {
        setError(errorMessage(failure) ?? t`The server did not remove the device.`);
        return;
      }
      if (device.current) await unsubscribe().catch(() => {});
      await queryClient.invalidateQueries({ queryKey: PUSH_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="flex flex-col gap-1 border-rule border-t py-2">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="wrap-anywhere">{name}</span>
          <span className="text-meta text-muted">
            {device.current ? (
              <Trans>This device, on since {date}</Trans>
            ) : (
              <Trans>On since {date}</Trans>
            )}
          </span>
        </span>
        <Button
          isPending={pending}
          onPress={() => void remove()}
          aria-label={t`Remove ${name} from your devices`}
        >
          <Trans>Remove</Trans>
        </Button>
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
    </li>
  );
}
