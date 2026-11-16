import { Add, Link as LinkIcon, Renew, Unlink } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PROFILES_KEY } from '../../app/models.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { OrcaPlugin } from './orca-plugin/OrcaPlugin.tsx';

type Endpoint =
  paths['/api/slicer-endpoints']['get']['responses'][200]['content']['application/json'][number];

/** The full address a slicer is given: this server's origin and the endpoint's path. */
function addressOf(endpoint: Pick<Endpoint, 'address'>): string {
  return `${location.origin}${endpoint.address}`;
}

/** A read-only value with a "Copy" button beside it, such as the slicer address or its key. */
function CopyField({ label, value }: { label: string; value: string }) {
  const id = `copy-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold text-label">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="field mono min-h-11 min-w-0 flex-1 px-3 text-text desk:min-h-10"
        />
        <CopyButton text={value} />
      </div>
    </div>
  );
}

/**
 * The address and, right after it was made or replaced, the key of a profile's slicer endpoint
 * (frame `slicer-created`); the key is not shown again.
 */
function AddressDialog({
  profileName,
  shown,
  onClose,
}: {
  profileName: string;
  shown: { endpoint: Pick<Endpoint, 'address'>; key: string | null } | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <Modal
      title={t`Slicer address for ${profileName}`}
      isOpen={shown !== null}
      wide
      onOpenChange={(open) => !open && onClose()}
    >
      <p className="m-0 max-w-prose">
        {t`In your slicer, add a physical printer with host type Moonraker or Octo/Klipper and paste these two. Files sliced for ${profileName} then land in Files that need attention.`}
      </p>
      {shown !== null && <CopyField label={t`Address`} value={addressOf(shown.endpoint)} />}
      {shown?.key != null ? (
        <>
          <CopyField label={t`API key`} value={shown.key} />
          <Alert tone="warning">
            {t`The key is shown only now. If you lose it, replace it; the address stays the same.`}
          </Alert>
        </>
      ) : (
        <p className="m-0 text-meta text-muted">
          {t`The key was shown when the address was made. If no slicer has it any more, replace it.`}
        </p>
      )}
      {shown !== null && (
        <OrcaPlugin
          profileName={profileName}
          address={addressOf(shown.endpoint)}
          apiKey={shown.key}
        />
      )}
      <div className="flex justify-end">
        <Button variant="brass" onPress={onClose}>
          <Trans>Done</Trans>
        </Button>
      </div>
    </Modal>
  );
}

/**
 * A printer profile's slicer address on its row in Printer models (M2b spec 2.6, screens README 3):
 * whether it has one and when the last file came, with "Set up a slicer address", "Show the address"
 * and "Replace the key…", acting on the address of the person who uses them. Shown to people with
 * `files.upload` only.
 */
export function SlicerEndpoint({
  profile,
}: {
  profile: {
    id: string;
    name: string;
    slicerEndpoint: { id: string; lastFileAt: string | null } | null;
  };
}) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const queryClient = useQueryClient();
  const [shown, setShown] = useState<{
    endpoint: Pick<Endpoint, 'address'>;
    key: string | null;
  } | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const name = profile.name;
  const endpoint = profile.slicerEndpoint;

  async function create() {
    setProblem(null);
    const { data, error } = await api.POST('/api/slicer-endpoints', {
      body: { printerProfileId: profile.id },
    });
    if (data === undefined) {
      setProblem(errorMessage(error) ?? t`Could not set up the slicer address.`);
      return;
    }
    setShown({ endpoint: data.endpoint, key: data.key });
    await queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
  }

  async function show() {
    if (endpoint === null) return;
    setProblem(null);
    const { data, error } = await api.GET('/api/slicer-endpoints');
    const found = data?.find((entry) => entry.id === endpoint.id);
    if (found === undefined) {
      setProblem(errorMessage(error) ?? t`Could not read the slicer address.`);
      return;
    }
    setShown({ endpoint: found, key: null });
  }

  const lastFile =
    endpoint?.lastFileAt == null
      ? null
      : dates.format(new Date(endpoint.lastFileAt), {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        });

  return (
    <div className="flex flex-col items-start gap-1.5 desk:items-end">
      <span className="inline-flex items-center gap-1.5 text-meta text-muted">
        {endpoint === null ? (
          <>
            <Unlink size={14} aria-hidden="true" />
            {t`No slicer address yet.`}
          </>
        ) : (
          <>
            <LinkIcon size={14} aria-hidden="true" className="text-done" />
            {lastFile === null
              ? t`Slicer address set up. No file has come yet.`
              : t`Slicer address set up. Last file ${lastFile}.`}
          </>
        )}
      </span>
      <span className="flex flex-wrap gap-1">
        {endpoint === null ? (
          <Button onPress={() => void create()}>
            <Add size={16} aria-hidden="true" />
            <Trans>Set up a slicer address</Trans>
          </Button>
        ) : (
          <>
            <Button onPress={() => void show()}>
              <Trans>Show the address</Trans>
            </Button>
            <Button variant="quiet" onPress={() => setReplacing(true)}>
              <Renew size={16} aria-hidden="true" />
              <Trans>Replace the key…</Trans>
            </Button>
          </>
        )}
      </span>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <AddressDialog profileName={name} shown={shown} onClose={() => setShown(null)} />
      <ConfirmDialog
        title={t`Replace the key for ${name}?`}
        isOpen={replacing}
        onClose={() => setReplacing(false)}
        confirmLabel={t`Replace the key`}
        confirmIcon={Renew}
        onConfirm={async () => {
          if (endpoint === null) return null;
          const { data, error } = await api.POST('/api/slicer-endpoints/{id}/key', {
            params: { path: { id: endpoint.id } },
          });
          if (data === undefined) return errorMessage(error) ?? t`Could not replace the key.`;
          setShown({ endpoint: data.endpoint, key: data.key });
          return null;
        }}
      >
        {t`The old key for ${name} stops working at once. A slicer that still uses it gets refused until you paste the new one.`}
      </ConfirmDialog>
    </div>
  );
}
