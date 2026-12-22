import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Modal } from '../../ui/Modal.tsx';
import type { User } from './queries.ts';

/** Makes a one-time link with which a person sets a new password themselves (accounts spec 4.3). */
export function ResetLinkDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const { t } = useLingui();
  const name = user?.username ?? '';
  return (
    <Modal
      title={t`Password link for ${name}`}
      isOpen={user !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {user !== null && <ResetLink user={user} onClose={onClose} />}
    </Modal>
  );
}

function ResetLink({ user, onClose }: { user: User; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  // Held only here: once the dialog closes, nobody can see the link again.
  const [link, setLink] = useState<{ url: string; ownAddress: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function make() {
    setPending(true);
    setError(null);
    try {
      const { data, error } = await api.POST('/api/users/{id}/password-reset', {
        params: { path: { id: user.id } },
      });
      if (data === undefined) setError(errorMessage(error) ?? t`The server did not make a link.`);
      else {
        setLink({
          url: data.url ?? `${location.origin}${data.path}`,
          ownAddress: data.url === null,
        });
      }
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  if (link === null) {
    return (
      <>
        <p className="m-0 text-muted">
          <Trans>
            With this link they set a new password themselves, and you never see it. It works once,
            for an hour. Until they use it, their current password keeps working.
          </Trans>
        </p>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button variant="brass" onPress={() => void make()} isPending={pending}>
            <Trans>Make a link</Trans>
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="field mono break-all px-3 py-2.5 text-meta">{link.url}</div>
      <p className="m-0 text-muted">
        <Trans>
          Send it to them alone: whoever opens it first sets the password. After you close this,
          nobody can see the link again.
        </Trans>
      </p>
      {link.ownAddress && (
        <p className="m-0 text-muted">
          <Trans>
            The farm has no public address, so the link starts with the address you opened it at. It
            may not open from elsewhere.
          </Trans>
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>
          <Trans>Done</Trans>
        </Button>
        <CopyButton
          variant="brass"
          text={link.url}
          label={t`Copy link`}
          aria-label={t`Copy link`}
        />
      </div>
    </>
  );
}
