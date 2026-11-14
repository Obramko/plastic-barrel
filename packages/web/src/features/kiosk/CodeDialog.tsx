import { Renew } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { CodeRing } from './CodeRing.tsx';
import type { Kiosk } from './queries.ts';

const CODE_MS = 10 * 60_000;

export interface CodeDialogProps {
  /** The kiosk a new screen signs in as; null closes the dialog. */
  kiosk: Pick<Kiosk, 'id' | 'name'> | null;
  onClose: () => void;
}

/**
 * "Connect a screen" on the Kiosks tab (kiosk design, section 3): 8 digits to type on the kiosk's
 * keypad, good once for 10 minutes. "New code" gets another; earlier codes still work until they
 * expire.
 */
export function CodeDialog({ kiosk, onClose }: CodeDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const now = useNow(1_000);
  const [code, setCode] = useState<{ code: string; expiresAt: Date } | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const id = kiosk?.id ?? null;

  useEffect(() => {
    if (id === null || round < 0) return;
    let alive = true;
    setCode(null);
    setFailed(false);
    (async () => {
      try {
        const { data } = await api.POST('/api/kiosks/{id}/codes', { params: { path: { id } } });
        if (!alive) return;
        if (data === undefined) throw new Error('No code');
        setCode({ code: data.code, expiresAt: new Date(data.expiresAt) });
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, id, round]);

  const name = kiosk?.name ?? '';
  const expired = code !== null && code.expiresAt.getTime() <= now.getTime();
  return (
    <Modal
      title={t`A new screen for “${name}”`}
      isOpen={kiosk !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-muted">
          <Trans>Type this code on the kiosk. It works once, for 10 minutes.</Trans>
        </p>
        <div className="flex min-h-24 items-center justify-center gap-4 rounded-control border border-rule bg-field px-4">
          {code !== null && !expired ? (
            <>
              <span className="mono text-clock" aria-hidden>
                {code.code.slice(0, 4)} {code.code.slice(4)}
              </span>
              {/* Read digit by digit, as it is typed. */}
              <span className="sr-only">{code.code.split('').join(' ')}</span>
              <CodeRing
                expiresAt={code.expiresAt}
                lifetimeMs={CODE_MS}
                now={now}
                className="size-8"
              />
            </>
          ) : failed ? (
            <Alert tone="error">{t`Could not get a code. Try again in a moment.`}</Alert>
          ) : expired ? (
            <p className="m-0 text-muted">
              <Trans>This code has expired. Get a new one.</Trans>
            </p>
          ) : (
            <p role="status" className="m-0 text-muted">
              <Trans>Getting a code…</Trans>
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={() => setRound((n) => n + 1)}>
            <Renew size={16} aria-hidden />
            <Trans>New code</Trans>
          </Button>
          <Button variant="brass" onPress={onClose}>
            <Trans>Done</Trans>
          </Button>
        </div>
      </div>
    </Modal>
  );
}
