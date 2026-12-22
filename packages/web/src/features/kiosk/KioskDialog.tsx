import { Trans, useLingui } from '@lingui/react/macro';
import {
  DISPLAY_STYLES,
  KIOSK_SIZES,
  type KioskOwnSettings,
  LANGUAGES,
  ON_OFF,
  PLACES_OPEN,
} from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { AUTONYMS } from '../../app/LanguageSwitch.tsx';
import { locationsQuery } from '../../app/locations.ts';
import { placesQuery, printersQuery } from '../../app/printers.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useRoleLabel } from '../access/labels.ts';
import { rolesQuery } from '../access/queries.ts';
import { usePlacesTexts, useStyleTexts } from '../farm/display.ts';
import { KIOSKS_KEY, type Kiosk, type KioskShows, kioskSettingsQuery } from './queries.ts';
import { useKindTexts } from './texts.ts';

type Own = { [K in keyof KioskOwnSettings]: KioskOwnSettings[K] | null };
const NO_OWN: Own = {
  language: null,
  timeZone: null,
  animations: null,
  kioskSessionDays: null,
  kioskSize: null,
  kioskDisplayStyle: null,
  kioskDisplayPlaces: null,
  kioskBackToOverviewMin: null,
  kioskScreenSaverMin: null,
  kioskKeepAwake: null,
  kioskCameraLight: null,
};
/** The value of a choice that follows the farm. */
const FARM = '';

export interface KioskDialogProps {
  /** The kiosk to change, `'new'` to add one, or null when closed. */
  kiosk: Kiosk | 'new' | null;
  onClose: () => void;
}

/**
 * The kiosk dialog of Farm settings → Kiosks (kiosk design, section 13): name, kind, roles, what it
 * shows and its own settings, each empty one following the farm's. A role with the admin flag is
 * never offered: a kiosk cannot hold one.
 */
export function KioskDialog({ kiosk, onClose }: KioskDialogProps) {
  const { t } = useLingui();
  const title = kiosk === 'new' ? t`Add a kiosk` : kiosk === null ? '' : t`Kiosk “${kiosk.name}”`;
  return (
    <Modal
      title={title}
      wide
      isOpen={kiosk !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {kiosk !== null && (
        <KioskForm key={kiosk === 'new' ? 'new' : kiosk.id} kiosk={kiosk} onClose={onClose} />
      )}
    </Modal>
  );
}

function KioskForm({ kiosk, onClose }: { kiosk: Kiosk | 'new'; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const existing = kiosk === 'new' ? null : kiosk;
  const roles = useQuery(rolesQuery(api));
  const roleLabel = useRoleLabel();
  const kinds = useKindTexts();
  const own = useQuery({
    ...kioskSettingsQuery(api, existing?.id ?? ''),
    enabled: existing !== null,
  });
  const [name, setName] = useState(existing?.name ?? '');
  const [kind, setKind] = useState<Kiosk['kind']>(existing?.kind ?? 'touch');
  const [chosenRoles, setChosenRoles] = useState<string[] | null>(existing?.roles ?? null);
  const [shows, setShows] = useState<KioskShows | null>(existing?.shows ?? null);
  const [draft, setDraft] = useState<Partial<Own>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const offered = (roles.data ?? []).filter((role) => !role.isAdmin);
  // A new kiosk starts with the built-in kiosk role ticked, while the farm still has it.
  const roleNames = chosenRoles ?? (offered.some((role) => role.name === 'kiosk') ? ['kiosk'] : []);
  const stored: Own = { ...NO_OWN, ...(own.data?.own ?? {}) };
  const values: Own = { ...stored, ...draft };

  async function save() {
    setPending(true);
    setError(null);
    try {
      const body = { name: name.trim(), kind, roles: roleNames, shows };
      const saved =
        existing === null
          ? await api.POST('/api/kiosks', { body })
          : await api.PATCH('/api/kiosks/{id}', { params: { path: { id: existing.id } }, body });
      if (saved.data === undefined) {
        setError(errorMessage(saved.error) ?? t`The server did not save the kiosk.`);
        return;
      }
      const changes = Object.fromEntries(
        Object.entries(draft).filter(([key, value]) => stored[key as keyof Own] !== value),
      );
      if (Object.keys(changes).length > 0) {
        const settings = await api.PUT('/api/kiosks/{id}/settings', {
          params: { path: { id: saved.data.id } },
          body: changes,
        });
        if (settings.data === undefined) {
          setError(errorMessage(settings.error) ?? t`The server did not save the settings.`);
          return;
        }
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
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <TextField
        label={t`Name`}
        labelSize="small"
        placeholder={t`Farm screen`}
        value={name}
        onChange={setName}
        isRequired
        maxLength={60}
        validate={(value) => (value.trim() === '' ? t`Give the kiosk a name.` : null)}
      />
      <ChoiceCards
        label={t`Kind`}
        columns={2}
        value={kind}
        onChange={setKind}
        options={(['touch', 'board'] as const).map((id) => ({
          id,
          label: kinds[id].label,
          description: kinds[id].hint,
        }))}
      />
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-1.5 p-0 font-medium text-label">
          <Trans>Roles</Trans>
        </legend>
        {roles.data === undefined ? (
          <p role={roles.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {roles.isError ? (
              <Trans>Could not load the roles.</Trans>
            ) : (
              <Trans>Loading the roles…</Trans>
            )}
          </p>
        ) : (
          offered.map((role) => (
            <Checkbox
              key={role.name}
              isSelected={roleNames.includes(role.name)}
              onChange={(on) =>
                setChosenRoles(
                  on ? [...roleNames, role.name] : roleNames.filter((name) => name !== role.name),
                )
              }
            >
              {roleLabel(role)}
            </Checkbox>
          ))
        )}
        <Alert tone="info">
          <Trans>
            On a kiosk only these permissions work: see printers, work with printers, read
            notifications. A display board can only see.
          </Trans>
        </Alert>
      </fieldset>
      <ShowsField value={shows} onChange={setShows} />
      <OwnSettings
        values={values}
        onChange={(key, value) => setDraft((d) => ({ ...d, [key]: value }))}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {existing !== null && (
          <Button variant="quietDanger" onPress={() => setDeleting(true)} className="mr-auto">
            <Trans>Delete the kiosk</Trans>
          </Button>
        )}
        <Button variant="quiet" onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {existing === null ? <Trans>Add the kiosk</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
      {existing !== null && (
        <ConfirmDialog
          title={t`Delete the kiosk “${existing.name}”?`}
          isOpen={deleting}
          onClose={() => setDeleting(false)}
          confirmLabel={t`Delete the kiosk`}
          onConfirm={async () => {
            const { error: refused, response } = await api.DELETE('/api/kiosks/{id}', {
              params: { path: { id: existing.id } },
            });
            if (response.status !== 204)
              return errorMessage(refused) ?? t`The kiosk was not deleted.`;
            await queryClient.invalidateQueries({ queryKey: KIOSKS_KEY });
            onClose();
            return null;
          }}
        >
          <Trans>Its screens are signed out at once and show the connect screen.</Trans>
        </ConfirmDialog>
      )}
    </Form>
  );
}

/** "Shows": every printer, or chosen locations, places and single printers (kiosk design, 13a). */
function ShowsField({
  value,
  onChange,
}: {
  value: KioskShows | null;
  onChange: (value: KioskShows | null) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const locations = useQuery(locationsQuery(api));
  const places = useQuery(placesQuery(api));
  const printers = useQuery(printersQuery(api));
  const toggle = (group: keyof KioskShows, id: string, on: boolean) => {
    const current = value ?? { locations: [], places: [], printers: [] };
    const list = current[group].filter((item) => item !== id);
    onChange({ ...current, [group]: on ? [...list, id] : list });
  };
  const group = (title: string, key: keyof KioskShows, items: { id: string; name: string }[]) =>
    items.length === 0 ? null : (
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 p-0 text-meta text-muted">{title}</legend>
        <div className="grid gap-2 desk:grid-cols-2">
          {items.map((item) => (
            <Checkbox
              key={item.id}
              isSelected={value?.[key].includes(item.id) ?? false}
              onChange={(on) => toggle(key, item.id, on)}
            >
              {item.name}
            </Checkbox>
          ))}
        </div>
      </fieldset>
    );
  return (
    <InGroupContext.Provider value={true}>
      <div className="flex flex-col gap-3">
        <SegmentedControl
          label={t`Shows`}
          layout="stacked"
          value={value === null ? 'all' : 'chosen'}
          onChange={(next) =>
            onChange(next === 'all' ? null : { locations: [], places: [], printers: [] })
          }
          options={[
            { id: 'all', label: t`All places` },
            { id: 'chosen', label: t`Chosen ones` },
          ]}
        />
        {value !== null && (
          <>
            <p className="m-0 text-meta text-muted">
              <Trans>
                A location shows every printer in it, a place every printer on it. Notifications are
                not narrowed.
              </Trans>
            </p>
            {(locations.data ?? []).length > 1 &&
              group(t`Locations`, 'locations', locations.data ?? [])}
            {group(t`Places`, 'places', places.data ?? [])}
            {group(
              t`Single printers`,
              'printers',
              [...(printers.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
            )}
          </>
        )}
      </div>
    </InGroupContext.Provider>
  );
}

/** A kiosk's own settings; an empty one says the farm's value it follows. */
function OwnSettings({
  values,
  onChange,
}: {
  values: Own;
  onChange: <K extends keyof Own>(key: K, value: Own[K]) => void;
}) {
  const { t } = useLingui();
  const farm = useSettings().data?.farm;
  const styles = useStyleTexts();
  const placesTexts = usePlacesTexts();
  if (farm === undefined) return null;
  const onOff = { on: t`On`, off: t`Off` };
  const farmOption = (text: string) => ({ id: FARM, label: t`Farm: ${text}` });
  const number = (
    key: 'kioskSessionDays' | 'kioskBackToOverviewMin' | 'kioskScreenSaverMin',
    label: string,
    min: number,
    max: number,
  ) => (
    <NumberField
      label={label}
      labelSize="small"
      minValue={min}
      maxValue={max}
      value={values[key]}
      onChange={(value: number | null) => onChange(key, value)}
      placeholder={String(farm[key])}
      description={t`Farm: ${farm[key]}`}
      incrementLabel={t`More`}
      decrementLabel={t`Less`}
    />
  );
  return (
    <InGroupContext.Provider value={true}>
      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-1.5 p-0 font-medium text-label">
          <Trans>Own settings</Trans>
        </legend>
        <div className="grid gap-3 desk:grid-cols-2">
          {number('kioskSessionDays', t`Stay signed in, days`, 1, 365)}
          <Select
            label={t`Size`}
            layout="stacked"
            labelSize="small"
            value={values.kioskSize ?? FARM}
            onChange={(value) =>
              onChange('kioskSize', KIOSK_SIZES.find((s) => s === value) ?? null)
            }
            options={[
              farmOption(`${farm.kioskSize} %`),
              ...KIOSK_SIZES.map((size) => ({ id: size, label: `${size} %` })),
            ]}
          />
          <Select
            label={t`Show printers as`}
            layout="stacked"
            labelSize="small"
            value={values.kioskDisplayStyle ?? FARM}
            onChange={(value) =>
              onChange('kioskDisplayStyle', DISPLAY_STYLES.find((s) => s === value) ?? null)
            }
            options={[
              farmOption(styles[farm.kioskDisplayStyle].name),
              ...DISPLAY_STYLES.map((style) => ({ id: style, label: styles[style].name })),
            ]}
          />
          <Select
            label={t`Places`}
            layout="stacked"
            labelSize="small"
            value={values.kioskDisplayPlaces ?? FARM}
            onChange={(value) =>
              onChange('kioskDisplayPlaces', PLACES_OPEN.find((s) => s === value) ?? null)
            }
            options={[
              farmOption(placesTexts[farm.kioskDisplayPlaces]),
              ...PLACES_OPEN.map((open) => ({ id: open, label: placesTexts[open] })),
            ]}
          />
          {number('kioskBackToOverviewMin', t`Back to the overview, min`, 0, 60)}
          {number('kioskScreenSaverMin', t`Screen saver, min`, 0, 120)}
          <Select
            label={t`Keep the screen on`}
            layout="stacked"
            labelSize="small"
            value={values.kioskKeepAwake ?? FARM}
            onChange={(value) =>
              onChange('kioskKeepAwake', ON_OFF.find((s) => s === value) ?? null)
            }
            options={[
              farmOption(onOff[farm.kioskKeepAwake]),
              ...ON_OFF.map((id) => ({ id, label: onOff[id] })),
            ]}
          />
          <Select
            label={t`Light the camera while it is on the screen`}
            layout="stacked"
            labelSize="small"
            value={values.kioskCameraLight ?? FARM}
            onChange={(value) =>
              onChange('kioskCameraLight', ON_OFF.find((s) => s === value) ?? null)
            }
            options={[
              farmOption(onOff[farm.kioskCameraLight]),
              ...ON_OFF.map((id) => ({ id, label: onOff[id] })),
            ]}
          />
          <Select
            label={t`Language`}
            layout="stacked"
            labelSize="small"
            value={values.language ?? FARM}
            onChange={(value) => onChange('language', LANGUAGES.find((s) => s === value) ?? null)}
            options={[
              farmOption(AUTONYMS[farm.language]),
              ...LANGUAGES.map((id) => ({ id, label: AUTONYMS[id] })),
            ]}
          />
          <Select
            label={t`Animations`}
            layout="stacked"
            labelSize="small"
            value={values.animations ?? FARM}
            onChange={(value) => onChange('animations', ON_OFF.find((s) => s === value) ?? null)}
            options={[
              farmOption(onOff[farm.animations]),
              ...ON_OFF.map((id) => ({ id, label: onOff[id] })),
            ]}
          />
        </div>
        <p className="m-0 text-meta text-muted">
          <Trans>0 minutes means never. Keeping the screen on works only over HTTPS.</Trans>
        </p>
      </fieldset>
    </InGroupContext.Provider>
  );
}
