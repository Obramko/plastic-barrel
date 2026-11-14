import { Link as LinkIcon } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { kiosksQuery } from './queries.ts';
import { useKioskSummary } from './texts.ts';

export interface PairViewProps {
  /** The code from the QR address, or undefined when the address has none. */
  code: string | undefined;
}

type Outcome = { screen: string; kiosk: string } | null;

/**
 * What an administrator's phone shows after scanning a kiosk's QR code (kiosk design, section 3):
 * which kiosk the screen works as and its name, then "Connect".
 */
export function PairView({ code }: PairViewProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const allowed = me != null && can(me, 'kiosks.manage');
  const summary = useKioskSummary();
  const kiosks = useQuery({ ...kiosksQuery(api), enabled: allowed });
  const pairing = useQuery({
    queryKey: ['kiosk-pairing', code],
    enabled: allowed && code !== undefined,
    retry: false,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/kiosk/pairings/{code}', {
        params: { path: { code: code ?? '' } },
      });
      if (response.status === 404) return null;
      if (data === undefined) throw new Error(`GET pairing ${response.status}`);
      return data;
    },
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Outcome>(null);

  const list = kiosks.data ?? [];
  const kioskId = chosen ?? list[0]?.id ?? null;
  const kiosksLink = (
    <Link to="/settings" search={{ tab: 'kiosks' }} className="text-brass-hi underline">
      <Trans>Settings → Kiosks</Trans>
    </Link>
  );

  async function connect() {
    if (kioskId === null || code === undefined) return;
    setPending(true);
    setError(null);
    try {
      const { error: refused, response } = await api.POST('/api/kiosk/pairings/{code}/approve', {
        params: { path: { code } },
        body: { kioskId, ...(name.trim() === '' ? {} : { screenName: name.trim() }) },
      });
      if (response.status === 204) {
        const kiosk = list.find((item) => item.id === kioskId)?.name ?? '';
        setDone({ screen: name.trim() === '' ? t`The screen` : name.trim(), kiosk });
      } else {
        setError(errorMessage(refused) ?? t`The server did not connect the screen.`);
      }
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  let body: React.ReactNode;
  if (!allowed) {
    body = (
      <p className="m-0 text-muted">
        <Trans>Only people allowed to manage kiosks can connect a screen.</Trans>
      </p>
    );
  } else if (code === undefined || pairing.data === null) {
    body = (
      <p role="alert" className="m-0 max-w-prose text-muted">
        <Trans>
          This code has expired or was used. Show a new one on the screen, or type a code from{' '}
          {kiosksLink}.
        </Trans>
      </p>
    );
  } else if (done !== null) {
    const { screen, kiosk } = done;
    body = (
      <div className="flex flex-col gap-3">
        <h2 className="m-0 font-semibold text-heading">
          <Trans>Screen connected</Trans>
        </h2>
        <p className="m-0 max-w-prose">
          <Trans>
            “{screen}” now works as “{kiosk}”. You can disconnect it in {kiosksLink}.
          </Trans>
        </p>
      </div>
    );
  } else if (kiosks.data === undefined || pairing.data === undefined) {
    body = (
      <p role={kiosks.isError || pairing.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {kiosks.isError || pairing.isError ? (
          <Trans>Could not load the kiosks.</Trans>
        ) : (
          <Trans>Loading the kiosks…</Trans>
        )}
      </p>
    );
  } else if (list.length === 0) {
    body = (
      <p className="m-0 max-w-prose text-muted">
        <Trans>No kiosks yet. Add one in {kiosksLink}, then scan the code again.</Trans>
      </p>
    );
  } else {
    body = (
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <p className="m-0 max-w-prose text-muted">
          <Trans>A screen asks to sign in. Choose the kiosk it works as.</Trans>
        </p>
        <ChoiceCards
          label={t`Kiosk`}
          labelHidden
          columns={1}
          value={kioskId ?? ''}
          onChange={setChosen}
          options={list.map((kiosk) => ({
            id: kiosk.id,
            label: kiosk.name,
            description: summary(kiosk),
          }))}
        />
        <TextField
          label={t`Screen name`}
          placeholder={t`By the rack`}
          value={name}
          onChange={setName}
          maxLength={60}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <Button type="submit" variant="brass" size="lg" isPending={pending} className="w-full">
          <LinkIcon size={20} aria-hidden />
          <Trans>Connect</Trans>
        </Button>
      </Form>
    );
  }

  return (
    <div className="flex max-w-[30rem] flex-col gap-4">
      <PageHeader title={t`Connect a screen`} />
      {body}
      {done !== null && (
        <Link to="/settings" search={{ tab: 'kiosks' }} className={buttonClass('plain')}>
          <Trans>Open the kiosks</Trans>
        </Link>
      )}
    </div>
  );
}
