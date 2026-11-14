import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { type Me, tooManyAttemptsText, useApi } from '../../app/api.ts';
import { Brand } from '../../app/Brand.tsx';
import { useClock, useNow } from '../../app/clock.ts';
import { ME_KEY } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { QrCode } from '../../ui/QrCode.tsx';
import { CodeRing } from './CodeRing.tsx';
import { CODE_LENGTH, Keypad } from './Keypad.tsx';
import { useKioskSize } from './kioskSize.ts';

/** How long a pairing works, as the server sets it (kiosk design, section 3). */
const PAIRING_MS = 10 * 60_000;
/** How long to wait before asking again after the server could not be reached. */
const RETRY_MS = 5_000;

interface Pairing {
  code: string;
  secret: string;
  expiresAt: Date;
}

export interface ConnectScreenProps {
  /** Leaves kiosk mode for the password sign-in. */
  onPassword: () => void;
  /** How often the screen asks whether its QR code was approved. */
  pollMs?: number;
}

/**
 * Signs this screen in as a kiosk without a keyboard (kiosk design, section 3): a QR code an
 * administrator scans with a phone, or the 8 digits from Farm settings → Kiosks typed on the keypad.
 * It always draws at 150 %, since it runs before the kiosk's size is known.
 */
export function ConnectScreen({ onPassword, pollMs = 2_000 }: ConnectScreenProps) {
  const { t } = useLingui();
  const api = useApi();
  const clock = useClock();
  const now = useNow(1_000);
  const queryClient = useQueryClient();
  useKioskSize('150');
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [round, setRound] = useState(0);
  const [digits, setDigits] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const digitsRef = useRef('');

  // A new pairing at the start and whenever the last one ran out or could not be had.
  useEffect(() => {
    // Each round asks for a fresh pairing.
    if (round < 0) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const { data } = await api.POST('/api/kiosk/pairings');
        if (!alive) return;
        if (data === undefined) throw new Error('No pairing');
        const expiresAt = new Date(data.expiresAt);
        setPairing({ code: data.code, secret: data.secret, expiresAt });
        setUnreachable(false);
        const left = Math.max(1_000, expiresAt.getTime() - clock.now().getTime());
        timer = setTimeout(() => setRound((n) => n + 1), left);
      } catch {
        if (!alive) return;
        setUnreachable(true);
        timer = setTimeout(() => setRound((n) => n + 1), RETRY_MS);
      }
    })();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, clock, round]);

  // Asks whether the phone approved the code; the approved claim brings the session.
  const secret = pairing?.secret ?? null;
  useEffect(() => {
    if (secret === null) return;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const { data, response } = await api.POST('/api/kiosk/pairings/claim', {
          body: { secret },
        });
        if (response.status === 200 && data !== undefined && 'id' in data) {
          queryClient.setQueryData(ME_KEY, data as Me);
        } else if (response.status === 404) {
          setRound((n) => n + 1);
        }
      } catch {
        // The next ask tries again; the QR code stays as it is.
      } finally {
        busy = false;
      }
    }, pollMs);
    return () => clearInterval(timer);
  }, [api, queryClient, secret, pollMs]);

  async function redeem(code: string) {
    setSending(true);
    try {
      const { data, error, response } = await api.POST('/api/kiosk/redeem', { body: { code } });
      if (response.status === 200 && data !== undefined) {
        queryClient.setQueryData(ME_KEY, data);
        return;
      }
      digitsRef.current = '';
      setDigits('');
      setInvalid(true);
      if (response.status === 429) {
        const seconds = error !== undefined && 'retryAfterSec' in error ? error.retryAfterSec : 60;
        setCodeError(tooManyAttemptsText(seconds));
      } else {
        setCodeError(t`Wrong code. Ask for a new one in Settings → Kiosks.`);
      }
    } catch {
      digitsRef.current = '';
      setDigits('');
      setCodeError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setSending(false);
    }
  }

  function type(next: string) {
    // Keys can come faster than the screen draws; the ref holds what was typed already.
    digitsRef.current = next;
    setDigits(next);
    if (next.length > 0) {
      setInvalid(false);
      setCodeError(null);
    }
    if (next.length === CODE_LENGTH) void redeem(next);
  }

  // A screen with a keyboard after all: digits and Backspace type the code as well.
  const typeRef = useRef(type);
  typeRef.current = type;
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.target instanceof HTMLInputElement) return;
      const current = digitsRef.current;
      if (/^[0-9]$/.test(event.key) && current.length < CODE_LENGTH)
        typeRef.current(current + event.key);
      else if (event.key === 'Backspace') typeRef.current(current.slice(0, -1));
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pairAddress =
    pairing === null ? null : `${window.location.origin}/pair?code=${pairing.code}`;

  return (
    <main className="flex min-h-dvh flex-col gap-6 px-6 py-4">
      <header className="flex items-center justify-between gap-4">
        <Brand height={24} animate="loop" />
        <Button onPress={onPassword}>
          <Trans>Sign in with a password</Trans>
        </Button>
      </header>
      <h1 className="m-0 text-center font-semibold text-title">
        <Trans>Connect this screen</Trans>
      </h1>
      <div className="grid flex-1 items-start gap-6 desk:grid-cols-[1fr_auto_1fr]">
        <section aria-label={t`QR code`} className="flex flex-col items-center gap-4">
          {pairing !== null && pairAddress !== null ? (
            <>
              <div data-value={pairAddress}>
                <QrCode
                  value={pairAddress}
                  label={t`QR code to connect this screen`}
                  className="size-52"
                />
              </div>
              <p className="m-0 flex items-center gap-2 text-label">
                <CodeRing expiresAt={pairing.expiresAt} lifetimeMs={PAIRING_MS} now={now} />
                <Trans>Scan with the phone of an administrator</Trans>
              </p>
            </>
          ) : (
            <p role={unreachable ? 'alert' : 'status'} className="m-0 text-muted">
              {unreachable ? (
                <Trans>Could not reach the server. The screen asks again in a moment.</Trans>
              ) : (
                <Trans>Loading the QR code…</Trans>
              )}
            </p>
          )}
        </section>
        <div className="flex items-center gap-3 text-meta text-muted desk:h-full desk:flex-col">
          <span className="h-px flex-1 bg-rule desk:h-auto desk:w-px" />
          <Trans>or</Trans>
          <span className="h-px flex-1 bg-rule desk:h-auto desk:w-px" />
        </div>
        <section aria-labelledby="kiosk-code-title" className="flex flex-col items-center gap-4">
          <h2 id="kiosk-code-title" className="m-0 text-center font-medium text-label">
            <Trans>Or type the code from the farm settings</Trans>
          </h2>
          <Keypad value={digits} onChange={type} invalid={invalid} isDisabled={sending} />
          {codeError !== null && (
            <p role="alert" className="m-0 max-w-prose text-center text-err">
              {codeError}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
