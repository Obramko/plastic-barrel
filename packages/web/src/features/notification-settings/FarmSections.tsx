import { ChevronDown } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  type ChatShelf,
  type ClosedMessages,
  type Delivery,
  quietFromStaffed,
  SHELF_SETTING_KEYS,
} from '@plastic-barrel/core';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Disclosure,
  DisclosurePanel,
  Heading,
  Button as TriggerButton,
} from 'react-aria-components';
import { errorMessage, type SettingsBody, useApi } from '../../app/api.ts';
import { hoursQuery, locationsQuery } from '../../app/locations.ts';
import { type FarmSettingsChanges, useSaveSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { chatName } from '../account/chatName.ts';
import { groupChatsQuery } from '../settings/LinkedGroups.tsx';
import { SettingLevels } from '../settings/SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from '../settings/SettingsForm.tsx';
import {
  type GroupChannel,
  type SpaceSettings,
  SpaceSettingsDialog,
} from '../settings/SpaceSettingsDialog.tsx';
import { SpoolRunoutFields } from '../settings/SpoolRunoutFields.tsx';
import { bounds, useSettingTexts } from '../settings/texts.ts';
import { CHANNEL_NAMES, useRunningChannels } from './channels.ts';
import { QuietModesList, QuietWeek, ReportSwitches } from './QuietSettings.tsx';
import { type OwnValues, Routing } from './Routing.tsx';
import { type Choice, KindsFold, NoChannels, ShelfTable } from './RoutingTable.tsx';
import { NOTIFICATION_GENERAL_KEYS } from './sections.ts';

type FarmSettings = SettingsBody['farm'];

/** A partial farm update from the keys of `keys` that differ from what is stored. */
function useFarmForm(farm: FarmSettings, keys: readonly (keyof FarmSettings)[]) {
  const save = useSaveSettings();
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');
  const changes: Record<string, unknown> = {};
  for (const key of keys) if (draft[key] !== farm[key]) changes[key] = draft[key];
  function set<K extends keyof FarmSettings>(key: K, value: FarmSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }
  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes as FarmSettingsChanges));
    setState(result);
    return result === 'saved';
  }
  return { draft, set, state, submit, isDirty: Object.keys(changes).length > 0 };
}

const DEFAULT_KEYS = [...SHELF_SETTING_KEYS, 'notifyKinds'] as const;

/** Farm > Defaults for people: what a person gets until they change it (release spec 5.3). */
export function FarmDefaults({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const form = useFarmForm(farm, DEFAULT_KEYS);
  return (
    <SettingsForm
      label={t`Defaults for people`}
      submitLabel={t`Save the defaults`}
      state={form.state}
      isDirty={form.isDirty}
      onSave={form.submit}
    >
      <p className="m-0 max-w-prose text-muted">
        {t`What reaches a person’s chats and devices until they change it under What and when. Group chats have their own settings.`}
      </p>
      <Routing
        farm={farm}
        draft={form.draft as OwnValues}
        set={(key, value) => form.set(key, value as never)}
        personal={false}
      />
    </SettingsForm>
  );
}

const GENERAL_KEYS = NOTIFICATION_GENERAL_KEYS;

type MinuteKey = Exclude<
  (typeof GENERAL_KEYS)[number],
  | 'closedMessages'
  | 'notificationGroupS'
  | 'deliveryLogDays'
  | 'spoolRunoutNotice'
  | 'spoolRunoutAway'
>;

/** Farm > General: when notifications go and how long they are kept. */
export function FarmGeneral({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const form = useFarmForm(farm, GENERAL_KEYS);
  const { draft, set } = form;
  const closedOptions: SegmentedOption<ClosedMessages>[] = [
    { id: 'leave', label: texts.closedLeave },
    { id: 'mark', label: texts.closedMark },
    { id: 'remove', label: texts.closedRemove },
  ];
  const minutes = (key: MinuteKey, label: string, help: string) => (
    <NumberField
      label={label}
      value={draft[key]}
      onChange={(value) => set(key, value)}
      {...bounds(key)}
      labelAside={<SettingLevels setting={key} editing="farm" />}
      incrementLabel={t`A minute more`}
      decrementLabel={t`A minute less`}
      description={help}
    />
  );
  return (
    <SettingsForm
      label={t`General notification settings`}
      submitLabel={t`Save farm settings`}
      state={form.state}
      isDirty={form.isDirty}
      onSave={form.submit}
    >
      {minutes('offlineNotifyMin', texts.offlineLabel, texts.offlineHelp)}
      <NumberField
        label={texts.groupLabel}
        value={draft.notificationGroupS}
        onChange={(value) => set('notificationGroupS', value)}
        {...bounds('notificationGroupS')}
        labelAside={<SettingLevels setting="notificationGroupS" editing="farm" />}
        incrementLabel={t`A second more`}
        decrementLabel={t`A second less`}
        description={texts.groupHelp}
      />
      <SegmentedControl
        label={texts.closedLabel}
        layout="stacked"
        value={draft.closedMessages}
        onChange={(choice) => set('closedMessages', choice)}
        options={closedOptions}
        description={texts.closedHelp}
        labelAside={<SettingLevels setting="closedMessages" editing="farm" />}
      />
      <NumberField
        label={texts.deliveryLogLabel}
        value={draft.deliveryLogDays}
        onChange={(value) => set('deliveryLogDays', value)}
        {...bounds('deliveryLogDays')}
        labelAside={<SettingLevels setting="deliveryLogDays" editing="farm" />}
        incrementLabel={t`A day more`}
        decrementLabel={t`A day less`}
        description={texts.deliveryLogHelp}
      />
      {minutes('shiftEndAskLeadMin', texts.shiftEndLabel, texts.shiftEndHelp)}
      {minutes('visitNoticeDelayMin', texts.noticeLabel, texts.noticeHelp)}
      <SpoolRunoutFields
        editing="farm"
        values={draft}
        farm={null}
        onNotice={(value) => value !== null && set('spoolRunoutNotice', value)}
        onAway={(value) => value !== null && set('spoolRunoutAway', value)}
      />
      {minutes('visitCallGatherMin', texts.gatherLabel, texts.gatherHelp)}
      {minutes('visitNextNearMin', texts.nearLabel, texts.nearHelp)}
      {minutes('visitCallTurnMin', texts.turnLabel, texts.turnHelp)}
      {minutes('freePrintersNoticeMin', texts.freeLabel, texts.freeHelp)}
    </SettingsForm>
  );
}

type Group = Awaited<
  ReturnType<NonNullable<ReturnType<typeof groupChatsQuery>['queryFn']>>
>[number];

/** One group chat: its shelves and single kinds, saved together; its day thread in a dialog. */
function GroupChat({ channel, group }: { channel: GroupChannel; group: Group }) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const settings = group.settings as SpaceSettings;
  const name = group.title ?? chatName(i18n, { ...group, channel });
  const [shelves, setShelves] = useState(settings.shelves);
  const [kinds, setKinds] = useState<Record<string, Delivery>>(settings.kinds);
  const [quiet, setQuiet] = useState(settings.quiet);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const columns = [{ id: group.address, label: name }];
  const changedKinds = Object.keys(kinds).length;
  const channelName = CHANNEL_NAMES[channel];
  const thread = settings.dayThread === 'on' ? t`day thread` : t`no day thread`;

  async function save() {
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const { data, error: refused } = await api.PUT(
        '/api/channel-links/{channel}/{address}/settings',
        {
          params: { path: { channel, address: group.address } },
          body: { ...settings, shelves, kinds, quiet },
        },
      );
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The settings were not saved.`);
        return;
      }
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ['channel-links'] });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Section
      title={name}
      aside={
        <Button onPress={() => setConfiguring(true)}>
          <Trans>Day thread and replies</Trans>
        </Button>
      }
    >
      <p className="m-0 -mt-3 text-meta text-muted">
        {channelName} · {thread}
      </p>
      <ShelfTable
        columns={columns}
        cell={(row) => ({ value: shelves[row as ChatShelf] })}
        onChange={(row, _column, choice: Choice) => {
          if (choice === 'shelf') return;
          setShelves((previous) => ({ ...previous, [row]: choice }));
          setSaved(false);
        }}
      />
      <KindsFold
        columns={columns}
        changed={changedKinds}
        cell={(row) => ({ value: kinds[row] ?? 'shelf' })}
        onChange={(row, _column, choice) => {
          setKinds((previous) => {
            const next = { ...previous };
            if (choice === 'shelf') delete next[row];
            else next[row] = choice;
            return next;
          });
          setSaved(false);
        }}
      />
      <GroupQuiet
        channelName={channelName}
        locationId={settings.locationId}
        quiet={quiet}
        onChange={(next) => {
          setQuiet(next);
          setSaved(false);
        }}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="brass"
          isPending={pending}
          onPress={() => void save()}
          aria-label={t`Save ${name}`}
        >
          <Trans>Save</Trans>
        </Button>
        {saved && (
          <span role="status" className="text-muted">
            <Trans>Saved.</Trans>
          </span>
        )}
      </div>
      <SpaceSettingsDialog
        channel={channel}
        name={name}
        address={group.address}
        settings={settings}
        isOpen={configuring}
        onClose={() => setConfiguring(false)}
      />
    </Section>
  );
}

type GroupQuietValue = SpaceSettings['quiet'];

/**
 * A group's own quiet hours (release spec 5.4, 5.5), in a fold: the week, which may be taken from the
 * staffed hours of the group's location, what each shelf does in it, and the two reports.
 */
function GroupQuiet({
  channelName,
  locationId,
  quiet,
  onChange,
}: {
  channelName: string;
  locationId: string | null;
  quiet: GroupQuietValue;
  onChange: (quiet: GroupQuietValue) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [staffedError, setStaffedError] = useState<string | null>(null);
  const days = quiet.weekly.length;
  const set = (patch: Partial<GroupQuietValue>) => onChange({ ...quiet, ...patch });

  async function fromStaffed() {
    setStaffedError(null);
    try {
      const locations = await queryClient.fetchQuery(locationsQuery(api));
      const id = locationId ?? (locations.length === 1 ? locations[0]?.id : undefined);
      if (id === undefined) {
        setStaffedError(t`Choose the group’s location under “Day thread and replies” first.`);
        return;
      }
      const hours = await queryClient.fetchQuery(hoursQuery(api, id));
      const weekly = quietFromStaffed(hours.weekly as Parameters<typeof quietFromStaffed>[0]);
      if (weekly.length === 0) {
        setStaffedError(t`The location has no staffed hours to take.`);
        return;
      }
      set({ weekly });
    } catch {
      setStaffedError(t`Could not reach the server. Try again in a moment.`);
    }
  }

  return (
    <Disclosure className="group flex flex-col">
      <Heading className="m-0">
        <TriggerButton
          slot="trigger"
          className="-ml-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 font-medium text-label text-text outline-brass-hi focus-visible:outline-2"
        >
          <ChevronDown
            size={16}
            aria-hidden="true"
            className="-rotate-90 text-muted group-data-[expanded]:rotate-0"
          />
          {t`Quiet hours`}
          <span className="font-normal text-meta text-muted">
            {days === 0 ? t`none` : plural(days, { one: '# day a week', other: '# days a week' })}
          </span>
        </TriggerButton>
      </Heading>
      <DisclosurePanel>
        <div className="flex flex-col gap-6 pt-2">
          <QuietWeek
            label={t`Quiet hours of the group every week`}
            weekly={quiet.weekly}
            onChange={(weekly) => set({ weekly })}
            fill={
              <Button variant="quiet" onPress={() => void fromStaffed()}>
                <Trans>From the staffed hours</Trans>
              </Button>
            }
          />
          {staffedError !== null && <Alert tone="error">{staffedError}</Alert>}
          <QuietModesList
            modes={quiet.modes}
            onChange={(modes) => set({ modes })}
            dangerRings={quiet.dangerRings}
            onDangerRings={(dangerRings) => set({ dangerRings })}
          />
          <ReportSwitches
            channels={[{ id: 'group', label: channelName }]}
            evening={quiet.evening ? ['group'] : []}
            morning={quiet.morning ? ['group'] : []}
            onChange={(kind, on) => set({ [kind]: on.length > 0 })}
          />
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}

/** Farm > Groups: every linked group chat, one under another (owner, 2026-12-01). */
export function FarmGroups() {
  const { t } = useLingui();
  const api = useApi();
  const channels = useRunningChannels();
  const running = (channels.data ?? []) as GroupChannel[];
  const lists = useQueries({ queries: running.map((channel) => groupChatsQuery(api, channel)) });
  if (
    channels.data === undefined ||
    lists.some((list) => list.data === undefined && !list.isError)
  ) {
    return channels.isError || lists.some((list) => list.isError) ? (
      <p role="alert" className="m-0 text-err">
        {t`Could not load the group chats.`}
      </p>
    ) : (
      <p role="status" className="m-0 text-muted">
        {t`Loading the group chats…`}
      </p>
    );
  }
  if (running.length === 0) return <NoChannels />;
  const groups = running.flatMap((channel, index) =>
    (lists[index]?.data ?? [])
      .filter((group) => group.settings !== null)
      .map((group) => ({ channel, group })),
  );
  if (groups.length === 0) {
    return <p className="m-0 max-w-prose text-muted">{t`No group chat is linked yet.`}</p>;
  }
  return (
    <div className="flex flex-col gap-6">
      <p className="m-0 max-w-prose text-muted">
        {t`What each group chat gets. Groups do not follow the defaults for people.`}
      </p>
      {groups.map(({ channel, group }) => (
        <GroupChat key={`${channel}:${group.address}`} channel={channel} group={group} />
      ))}
    </div>
  );
}
