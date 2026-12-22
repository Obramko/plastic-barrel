import {
  Add,
  ConnectionSignal,
  ConnectionSignalOff,
  Edit,
  Link as LinkIcon,
  Screen,
  TouchInteraction,
  Unlink,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { KIOSK_SIZES, ON_OFF, type Settings } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { SETTINGS_KEY, useSettings } from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { usePlacesTexts, useStyleTexts } from '../farm/display.ts';
import { SettingLevels } from '../settings/SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';
import { CodeDialog } from './CodeDialog.tsx';
import { KioskDialog } from './KioskDialog.tsx';
import { isOnline, KIOSKS_KEY, type Kiosk, type KioskScreen, kiosksQuery } from './queries.ts';
import { useKioskSummary } from './texts.ts';

/** Farm settings → Kiosks (kiosk design, section 13), for people with `kiosks.manage`. */
export function KiosksTab() {
  return (
    <div className="grid items-start gap-6 desk:grid-cols-[minmax(0,1fr)_20rem]">
      <KioskList />
      <EveryKiosk />
    </div>
  );
}

function KioskList() {
  const { t } = useLingui();
  const kiosks = useQuery(kiosksQuery(useApi()));
  const [editing, setEditing] = useState<Kiosk | 'new' | null>(null);
  const [connecting, setConnecting] = useState<Kiosk | null>(null);
  return (
    <Section
      title={t`Kiosks`}
      divider={false}
      aside={
        <Button onPress={() => setEditing('new')}>
          <Add size={16} aria-hidden />
          <Trans>Add a kiosk</Trans>
        </Button>
      }
    >
      {kiosks.data === undefined ? (
        <p role={kiosks.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {kiosks.isError ? (
            <Trans>Could not load the kiosks.</Trans>
          ) : (
            <Trans>Loading the kiosks…</Trans>
          )}
        </p>
      ) : kiosks.data.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            No kiosks yet. A kiosk is a shared screen at the farm: a touch screen by the printers or
            a board on a wall.
          </Trans>
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {kiosks.data.map((kiosk) => (
            <KioskCard
              key={kiosk.id}
              kiosk={kiosk}
              onEdit={() => setEditing(kiosk)}
              onConnect={() => setConnecting(kiosk)}
            />
          ))}
        </ul>
      )}
      <KioskDialog kiosk={editing} onClose={() => setEditing(null)} />
      <CodeDialog kiosk={connecting} onClose={() => setConnecting(null)} />
    </Section>
  );
}

function KioskCard({
  kiosk,
  onEdit,
  onConnect,
}: {
  kiosk: Kiosk;
  onEdit: () => void;
  onConnect: () => void;
}) {
  const { t } = useLingui();
  const summary = useKioskSummary();
  const Icon = kiosk.kind === 'touch' ? TouchInteraction : Screen;
  const name = kiosk.name;
  return (
    <li className="surface flex flex-col">
      <div className="flex flex-col gap-3 p-4 desk:flex-row desk:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Icon size={20} aria-hidden className="shrink-0 text-muted" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-semibold text-label [overflow-wrap:anywhere]">{name}</span>
            <span className="text-meta text-muted">{summary(kiosk)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="quiet" onPress={onEdit} aria-label={t`Edit ${name}`}>
            <Edit size={16} aria-hidden />
            <Trans>Edit</Trans>
          </Button>
          <Button onPress={onConnect}>
            <LinkIcon size={16} aria-hidden />
            <Trans>Connect a screen</Trans>
          </Button>
        </div>
      </div>
      {kiosk.screens.length === 0 ? (
        <p className="m-0 border-rule border-t px-4 py-3 text-meta text-muted">
          <Trans>No screen is connected.</Trans>
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {kiosk.screens.map((screen) => (
            <ScreenRow key={screen.id} kiosk={kiosk} screen={screen} />
          ))}
        </ul>
      )}
    </li>
  );
}

function ScreenRow({ kiosk, screen }: { kiosk: Kiosk; screen: KioskScreen }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const dates = useDates();
  const now = useNow(30_000);
  const [renaming, setRenaming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const online = isOnline(screen, now);
  const name = screen.name;
  const by = screen.connectedBy;
  const when = dates.format(new Date(screen.connectedAt), { day: 'numeric', month: 'short' });
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-rule border-t px-4 py-2">
      {online ? (
        <ConnectionSignal size={16} aria-hidden className="shrink-0 text-done" />
      ) : (
        <ConnectionSignalOff size={16} aria-hidden className="shrink-0 text-off" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium [overflow-wrap:anywhere]">{name}</span>
        <span className="text-meta text-muted">
          <Trans>
            connected by {by}, {when}
          </Trans>
          {' · '}
          {online ? <Trans>online now</Trans> : <SeenAgo at={screen.lastSeenAt} now={now} />}
        </span>
      </div>
      <Button
        variant="quiet"
        size="icon"
        aria-label={t`Rename ${name}`}
        onPress={() => setRenaming(true)}
      >
        <Edit size={16} aria-hidden />
      </Button>
      <Button variant="quietDanger" onPress={() => setDisconnecting(true)}>
        <Unlink size={16} aria-hidden />
        <Trans>Disconnect</Trans>
      </Button>
      <RenameDialog
        isOpen={renaming}
        kioskId={kiosk.id}
        screen={screen}
        onClose={() => setRenaming(false)}
      />
      <ConfirmDialog
        title={t`Disconnect “${name}”?`}
        isOpen={disconnecting}
        onClose={() => setDisconnecting(false)}
        confirmLabel={t`Disconnect`}
        confirmIcon={Unlink}
        onConfirm={async () => {
          const { error, response } = await api.DELETE('/api/kiosks/{id}/screens/{screenId}', {
            params: { path: { id: kiosk.id, screenId: screen.id } },
          });
          if (response.status !== 204 && response.status !== 404) {
            return errorMessage(error) ?? t`The screen was not disconnected.`;
          }
          await queryClient.invalidateQueries({ queryKey: KIOSKS_KEY });
          return null;
        }}
      >
        <Trans>
          The screen shows the connect screen within seconds. It can be connected again with a new
          code.
        </Trans>
      </ConfirmDialog>
    </li>
  );
}

/** "seen 5 min ago", "seen 3 h ago", "seen 2 days ago". */
function SeenAgo({ at, now }: { at: string | null; now: Date }) {
  const { t } = useLingui();
  if (at === null) return <>{t`never seen`}</>;
  const minutes = Math.max(1, Math.round((now.getTime() - new Date(at).getTime()) / 60_000));
  if (minutes < 60) return <>{t`seen ${plural(minutes, { one: '# min', other: '# min' })} ago`}</>;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return <>{t`seen ${plural(hours, { one: '# hour', other: '# hours' })} ago`}</>;
  const days = Math.round(hours / 24);
  return <>{t`seen ${plural(days, { one: '# day', other: '# days' })} ago`}</>;
}

function RenameDialog({
  isOpen,
  kioskId,
  screen,
  onClose,
}: {
  isOpen: boolean;
  kioskId: string;
  screen: KioskScreen;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(screen.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.PATCH('/api/kiosks/{id}/screens/{screenId}', {
        params: { path: { id: kioskId, screenId: screen.id } },
        body: { name: name.trim() },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The screen was not renamed.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: KIOSKS_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal title={t`Rename the screen`} isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <TextField
          label={t`Screen name`}
          labelSize="small"
          value={name}
          onChange={setName}
          isRequired
          maxLength={60}
          autoFocus
          errorMessage={error}
        />
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </Form>
    </Modal>
  );
}

type FarmValues = Pick<
  Settings,
  | 'kioskSessionDays'
  | 'kioskSize'
  | 'kioskDisplayStyle'
  | 'kioskDisplayPlaces'
  | 'kioskBackToOverviewMin'
  | 'kioskScreenSaverMin'
  | 'kioskKeepAwake'
  | 'kioskCameraLight'
>;

/** "Every kiosk": the farm's kiosk values, which a kiosk follows unless it has its own. */
function EveryKiosk() {
  const farm = useSettings().data?.farm;
  if (farm === undefined) return null;
  return <EveryKioskForm farm={farm} />;
}

function EveryKioskForm({ farm }: { farm: FarmValues }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const styles = useStyleTexts();
  const placesTexts = usePlacesTexts();
  const [draft, setDraft] = useState<FarmValues>(farm);
  const [state, setState] = useState<SaveState>('idle');
  const changes = Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => farm[key as keyof FarmValues] !== value),
  );
  const set = <K extends keyof FarmValues>(key: K, value: FarmValues[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  };
  async function submit(): Promise<boolean> {
    setState('pending');
    const next = await runSave(async () => {
      const { data, error } = await api.PUT('/api/kiosks/settings', { body: changes });
      if (data === undefined) return { ok: false, error: errorMessage(error) };
      await queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      return { ok: true };
    });
    setState(next);
    return next === 'saved';
  }
  const levels = (setting: keyof FarmValues) => <SettingLevels setting={setting} editing="farm" />;
  const onOff = { on: t`On`, off: t`Off` };
  return (
    <SettingsForm
      label={t`Every kiosk`}
      submitLabel={t`Save`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={submit}
    >
      <div className="flex flex-col gap-1">
        <h3 className="m-0 font-semibold text-heading">
          <Trans>Every kiosk</Trans>
        </h3>
        <p className="m-0 text-meta text-muted">
          <Trans>The farm’s values. A kiosk can set its own.</Trans>
        </p>
      </div>
      <InGroupContext.Provider value={true}>
        <NumberField
          label={t`Stay signed in`}
          labelAside={levels('kioskSessionDays')}
          description={t`Days without contact before the screen has to be connected again.`}
          minValue={1}
          maxValue={365}
          value={draft.kioskSessionDays}
          onChange={(value) => set('kioskSessionDays', value)}
          incrementLabel={t`More`}
          decrementLabel={t`Less`}
        />
        <SegmentedControl
          label={t`Size`}
          layout="stacked"
          labelAside={levels('kioskSize')}
          value={draft.kioskSize}
          onChange={(value) => set('kioskSize', value)}
          options={KIOSK_SIZES.map((size) => ({ id: size, label: `${size} %` }))}
        />
        <Select
          label={t`Show printers as`}
          layout="stacked"
          labelAside={levels('kioskDisplayStyle')}
          value={draft.kioskDisplayStyle}
          onChange={(value) => {
            const style = (Object.keys(styles) as FarmValues['kioskDisplayStyle'][]).find(
              (id) => id === value,
            );
            if (style !== undefined) set('kioskDisplayStyle', style);
          }}
          options={Object.entries(styles).map(([id, text]) => ({ id, label: text.name }))}
        />
        <Select
          label={t`Places`}
          layout="stacked"
          labelAside={levels('kioskDisplayPlaces')}
          value={draft.kioskDisplayPlaces}
          onChange={(value) => {
            const open = (Object.keys(placesTexts) as FarmValues['kioskDisplayPlaces'][]).find(
              (id) => id === value,
            );
            if (open !== undefined) set('kioskDisplayPlaces', open);
          }}
          options={Object.entries(placesTexts).map(([id, label]) => ({ id, label }))}
        />
        <NumberField
          label={t`Back to the overview`}
          labelAside={levels('kioskBackToOverviewMin')}
          description={t`Minutes without a touch before a touch screen goes back to the overview; 0 means never.`}
          minValue={0}
          maxValue={60}
          value={draft.kioskBackToOverviewMin}
          onChange={(value) => set('kioskBackToOverviewMin', value)}
          incrementLabel={t`More`}
          decrementLabel={t`Less`}
        />
        <NumberField
          label={t`Screen saver`}
          labelAside={levels('kioskScreenSaverMin')}
          description={t`Minutes without a touch before the screen saver; 0 means never.`}
          minValue={0}
          maxValue={120}
          value={draft.kioskScreenSaverMin}
          onChange={(value) => set('kioskScreenSaverMin', value)}
          incrementLabel={t`More`}
          decrementLabel={t`Less`}
        />
        <SegmentedControl
          label={t`Keep the screen on`}
          layout="stacked"
          labelAside={levels('kioskKeepAwake')}
          description={t`Works only when the farm is opened over HTTPS.`}
          value={draft.kioskKeepAwake}
          onChange={(value) => set('kioskKeepAwake', value)}
          options={ON_OFF.map((id) => ({ id, label: onOff[id] }))}
        />
        <SegmentedControl
          label={t`Light the camera while it is on the screen`}
          layout="stacked"
          labelAside={levels('kioskCameraLight')}
          description={t`Where Auto light is off, no light comes on either way.`}
          value={draft.kioskCameraLight}
          onChange={(value) => set('kioskCameraLight', value)}
          options={ON_OFF.map((id) => ({ id, label: onOff[id] }))}
        />
      </InGroupContext.Provider>
    </SettingsForm>
  );
}
