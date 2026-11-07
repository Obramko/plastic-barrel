import { Trans, useLingui } from '@lingui/react/macro';
import { BED_SETTING_KEYS, type ClosedMessages, type FileBackend } from '@plastic-barrel/core';
import { useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import type { SettingsBody } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LanguageSwitch } from '../../app/LanguageSwitch.tsx';
import { LIGHT_SETTING_KEYS } from '../../app/ownSettings.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { type FarmSettingsChanges, useSaveSettings, useSettings } from '../../app/settings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { LocationsPanel } from '../locations/LocationsPanel.tsx';
import { PowerSourcesPanel } from '../power/PowerSourcesPanel.tsx';
import { BedLevelSettings } from './BedLevelSettings.tsx';
import { ExternalServices } from './ExternalServices.tsx';
import { FarmFeaturesForm, FEATURE_KEYS } from './FeaturesForm.tsx';
import { FILES_TAB_KEYS, FilesSettings } from './FilesSettings.tsx';
import { GitHubTokenForm } from './GitHubTokenForm.tsx';
import { LightsTab } from './LightsTab.tsx';
import { FarmPersonalisation, PERSONALISATION_KEYS } from './Personalisation.tsx';
import { SCHEDULER_TAB_KEYS, SchedulerSettings } from './SchedulerSettings.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { FARM_SETTINGS_TABS, type FarmSettingsTab } from './settingsTabs.ts';
import { bounds, SCHEDULER_HELP, useSettingTexts } from './texts.ts';

type FarmSettings = SettingsBody['farm'];

/** The settings of the Print blocks page; the General form leaves them alone too. */
const BLOCK_SETTING_KEYS = ['blockMarginPct', 'blockMarginMin', 'blockedPrintsCall'] as const;

/** The settings on the Personalisation, Maintenance and Lights tabs; the General form leaves them alone. */
const ELSEWHERE: ReadonlySet<string> = new Set([
  ...FEATURE_KEYS,
  ...SCHEDULER_TAB_KEYS,
  ...BLOCK_SETTING_KEYS,
  ...PERSONALISATION_KEYS,
  ...BED_SETTING_KEYS,
  ...LIGHT_SETTING_KEYS,
  ...FILES_TAB_KEYS,
]);
const BED_KEYS: ReadonlySet<string> = new Set(BED_SETTING_KEYS);

/** The farm's own values that differ from what is stored and that `wanted` names, as a partial update. */
function changed(
  draft: FarmSettings,
  stored: FarmSettings,
  wanted: (key: string) => boolean,
): FarmSettingsChanges {
  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(draft) as (keyof FarmSettings)[]) {
    if (wanted(key) && draft[key] !== stored[key]) changes[key] = draft[key];
  }
  return changes as FarmSettingsChanges;
}

function FarmSettingsForm({ farm }: { farm: FarmSettings }) {
  const { i18n, t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const now = useNow(60 * 60 * 1000);
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');
  const storageOptions: SegmentedOption<FileBackend>[] = [
    { id: 'disk', label: texts.storageDisk },
    { id: 'database', label: texts.storageDatabase },
  ];

  const closedOptions: SegmentedOption<ClosedMessages>[] = [
    { id: 'leave', label: texts.closedLeave },
    { id: 'mark', label: texts.closedMark },
  ];

  function set<K extends keyof FarmSettings>(key: K, value: FarmSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }

  const changes = changed(draft, farm, (key) => !ELSEWHERE.has(key));

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes));
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={t`Farm settings`}
      submitLabel={t`Save farm settings`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={submit}
    >
      <LanguageSwitch
        value={draft.language}
        onChange={(language) => set('language', language)}
        description={t`For everyone who has not chosen their own, and for group chats.`}
        labelAside={<SettingLevels setting="language" editing="farm" />}
      />
      <TimeZoneField
        label={texts.timeZoneLabel}
        value={draft.timeZone}
        onChange={(zone) => set('timeZone', zone)}
        now={now}
        description={t`Times are shown in this zone to everyone who has not chosen their own.`}
        labelAside={<SettingLevels setting="timeZone" editing="farm" />}
      />
      <NumberField
        label={texts.toleranceLabel}
        value={draft.visitToleranceMin}
        onChange={(value) => set('visitToleranceMin', value)}
        {...bounds('visitToleranceMin')}
        labelAside={<SettingLevels setting="visitToleranceMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.toleranceHelp}
      />
      <NumberField
        label={texts.intervalLabel}
        value={draft.visitIntervalMin}
        onChange={(value) => set('visitIntervalMin', value)}
        {...bounds('visitIntervalMin')}
        labelAside={<SettingLevels setting="visitIntervalMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.intervalHelp}
      />
      <NumberField
        label={texts.idleLabel}
        value={draft.visitIdleAllowance}
        onChange={(value) => set('visitIdleAllowance', value)}
        {...bounds('visitIdleAllowance')}
        labelAside={<SettingLevels setting="visitIdleAllowance" editing="farm" />}
        incrementLabel={t`A printer more`}
        decrementLabel={t`A printer less`}
        description={texts.idleHelp}
      />
      <FieldGroup
        legend={texts.clearingLabel}
        description={texts.clearingHelp}
        legendAside={<SettingLevels setting="clearMinS" editing="farm" />}
      >
        <NumberField
          label={texts.clearMinLabel}
          value={draft.clearMinS}
          onChange={(value) => set('clearMinS', value)}
          {...bounds('clearMinS')}
          incrementLabel={t`A second more`}
          decrementLabel={t`A second less`}
          description={texts.clearMinHelp}
        />
        <NumberField
          label={texts.clearMaxLabel}
          value={draft.clearMaxS}
          onChange={(value) => set('clearMaxS', value)}
          {...bounds('clearMaxS')}
          incrementLabel={t`A second more`}
          decrementLabel={t`A second less`}
          description={texts.clearMaxHelp}
        />
      </FieldGroup>
      <NumberField
        label={texts.coolingLabel}
        value={draft.coolingMin}
        onChange={(value) => set('coolingMin', value)}
        {...bounds('coolingMin')}
        labelAside={<SettingLevels setting="coolingMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.coolingHelp}
      />
      <NumberField
        label={t`Bed pre-heat time (minutes)`}
        value={draft.preheatMin}
        onChange={(value) => set('preheatMin', value)}
        {...bounds('preheatMin')}
        labelAside={<SettingLevels setting="preheatMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={i18n._(SCHEDULER_HELP.preheatMin)}
      />
      <NumberField
        label={t`Start mesh time (minutes)`}
        value={draft.startMeshMin}
        onChange={(value) => set('startMeshMin', value)}
        {...bounds('startMeshMin')}
        labelAside={<SettingLevels setting="startMeshMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={i18n._(SCHEDULER_HELP.startMeshMin)}
      />
      <NumberField
        label={t`Start cost`}
        value={draft.startCost}
        onChange={(value) => set('startCost', value)}
        {...bounds('startCost')}
        labelAside={<SettingLevels setting="startCost" editing="farm" />}
        incrementLabel={t`A unit more`}
        decrementLabel={t`A unit less`}
        description={t`How much of its power source a printer takes while its bed heats; a big printer may take 2.`}
      />
      <NumberField
        label={texts.offlineLabel}
        value={draft.offlineNotifyMin}
        onChange={(value) => set('offlineNotifyMin', value)}
        {...bounds('offlineNotifyMin')}
        labelAside={<SettingLevels setting="offlineNotifyMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.offlineHelp}
      />
      <NumberField
        label={texts.leftOnLabel}
        value={draft.leftOnWarnMin}
        onChange={(value) => set('leftOnWarnMin', value)}
        {...bounds('leftOnWarnMin')}
        labelAside={<SettingLevels setting="leftOnWarnMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.leftOnHelp}
      />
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
        label={texts.onMyWayLabel}
        value={draft.onMyWayTimeoutMin}
        onChange={(value) => set('onMyWayTimeoutMin', value)}
        {...bounds('onMyWayTimeoutMin')}
        labelAside={<SettingLevels setting="onMyWayTimeoutMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.onMyWayHelp}
      />
      <NumberField
        label={texts.hostLimitLabel}
        value={draft.hostTemperatureLimitC}
        onChange={(value) => set('hostTemperatureLimitC', value)}
        {...bounds('hostTemperatureLimitC')}
        labelAside={<SettingLevels setting="hostTemperatureLimitC" editing="farm" />}
        incrementLabel={t`A degree more`}
        decrementLabel={t`A degree less`}
        description={texts.hostLimitHelp}
      />
      <NumberField
        label={texts.mcuLimitLabel}
        value={draft.mcuTemperatureLimitC}
        onChange={(value) => set('mcuTemperatureLimitC', value)}
        {...bounds('mcuTemperatureLimitC')}
        labelAside={<SettingLevels setting="mcuTemperatureLimitC" editing="farm" />}
        incrementLabel={t`A degree more`}
        decrementLabel={t`A degree less`}
        description={texts.mcuLimitHelp}
      />
      <NumberField
        label={texts.backupIntervalLabel}
        value={draft.configBackupIntervalH}
        onChange={(value) => set('configBackupIntervalH', value)}
        {...bounds('configBackupIntervalH')}
        labelAside={<SettingLevels setting="configBackupIntervalH" editing="farm" />}
        incrementLabel={t`An hour more`}
        decrementLabel={t`An hour less`}
        description={texts.backupIntervalHelp}
      />
      <NumberField
        label={texts.backupKeepLabel}
        value={draft.configBackupKeepVersions}
        onChange={(value) => set('configBackupKeepVersions', value)}
        {...bounds('configBackupKeepVersions')}
        labelAside={<SettingLevels setting="configBackupKeepVersions" editing="farm" />}
        incrementLabel={t`One version more`}
        decrementLabel={t`One version less`}
        description={texts.backupKeepHelp}
      />
      <FieldGroup legend={texts.storageLegend} description={texts.storageBackendHelp}>
        <SegmentedControl
          label={texts.storageImageLabel}
          layout="stacked"
          value={draft.fileBackendImage}
          onChange={(backend) => set('fileBackendImage', backend)}
          options={storageOptions}
          labelAside={<SettingLevels setting="fileBackendImage" editing="farm" />}
        />
        <SegmentedControl
          label={texts.storageConfigLabel}
          layout="stacked"
          value={draft.fileBackendConfig}
          onChange={(backend) => set('fileBackendConfig', backend)}
          options={storageOptions}
          labelAside={<SettingLevels setting="fileBackendConfig" editing="farm" />}
        />
        <NumberField
          label={texts.storageReserveLabel}
          value={draft.fileReserveMiB}
          onChange={(value) => set('fileReserveMiB', value)}
          {...bounds('fileReserveMiB')}
          labelAside={<SettingLevels setting="fileReserveMiB" editing="farm" />}
          incrementLabel={t`One MiB more`}
          decrementLabel={t`One MiB less`}
          description={texts.storageReserveHelp}
        />
      </FieldGroup>
    </SettingsForm>
  );
}

/** The farm's machine care settings: today the bed level check, with its own save. */
function FarmMaintenanceForm({ farm }: { farm: FarmSettings }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  const changes = changed(draft, farm, (key) => BED_KEYS.has(key));

  async function submit(): Promise<boolean> {
    setState('pending');
    const result = await runSave(() => save.farm(changes));
    setState(result);
    return result === 'saved';
  }

  return (
    <SettingsForm
      label={t`Maintenance settings`}
      submitLabel={t`Save maintenance settings`}
      state={state}
      isDirty={Object.keys(changes).length > 0}
      onSave={submit}
    >
      <BedLevelSettings
        level="farm"
        values={draft}
        inherited={null}
        onChange={(key, value) => {
          // The farm has no level above to follow, so a value is never empty here.
          if (value === null) return;
          setDraft((previous) => ({ ...previous, [key]: value }));
          setState('idle');
        }}
      />
    </SettingsForm>
  );
}

export interface FarmSettingsViewProps {
  /** The tab shown; the page keeps it in its address. Without it the view keeps its own. */
  tab?: FarmSettingsTab;
  onTabChange?: (tab: FarmSettingsTab) => void;
}

/**
 * The farm-wide defaults (`settings.manage`) in tabs: General, Maintenance for the care of
 * the machines, and Personalisation for how the app looks (spec 9.4a), and with `lights.manage` a
 * Lights tab for the camera light defaults and the shared lights. Each person may override
 * some on their account page. Maintenance sits between the other two: it changes what the farm
 * does, so it comes before the look of the app.
 */
export function FarmSettingsView({ tab, onTabChange }: FarmSettingsViewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const allowed = me != null && can(me, 'settings.manage');
  const lights = me != null && can(me, 'lights.manage');
  const settings = useSettings();
  const [ownTab, setOwnTab] = useState<FarmSettingsTab>('general');
  const wanted = tab ?? ownTab;
  // A link to the Lights tab opens General for someone who may not manage lights.
  const current = wanted === 'lights' && !lights ? 'general' : wanted;
  const changeTab = onTabChange ?? setOwnTab;

  return (
    <>
      <PageHeader title={t`Farm settings`} />
      {!allowed ? (
        <p className="m-0 text-muted">
          <Trans>Farm settings need the settings.manage permission.</Trans>
        </p>
      ) : settings.data === undefined ? (
        <p role={settings.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {settings.isError ? (
            <Trans>Could not load the settings.</Trans>
          ) : (
            <Trans>Loading the settings…</Trans>
          )}
        </p>
      ) : (
        <Tabs
          selectedKey={current}
          onSelectionChange={(key) => {
            const next = FARM_SETTINGS_TABS.find((name) => name === key);
            if (next !== undefined) changeTab(next);
          }}
          className="flex min-w-0 max-w-[62.5rem] flex-col gap-6"
        >
          <TabList aria-label={t`Farm settings`} className={PAGE_TAB_LIST_CLASS}>
            <Tab id="general" className={PAGE_TAB_CLASS}>
              <Trans>General</Trans>
            </Tab>
            <Tab id="maintenance" className={PAGE_TAB_CLASS}>
              <Trans>Maintenance</Trans>
            </Tab>
            <Tab id="personalisation" className={PAGE_TAB_CLASS}>
              <Trans>Personalisation</Trans>
            </Tab>
            {lights && (
              <Tab id="lights" className={PAGE_TAB_CLASS}>
                <Trans>Lights</Trans>
              </Tab>
            )}
            <Tab id="locations" className={PAGE_TAB_CLASS}>
              <Trans>Locations</Trans>
            </Tab>
            <Tab id="scheduler" className={PAGE_TAB_CLASS}>
              <Trans>Scheduler</Trans>
            </Tab>
            <Tab id="power" className={PAGE_TAB_CLASS}>
              <Trans>Power</Trans>
            </Tab>
            <Tab id="external-services" className={PAGE_TAB_CLASS}>
              <Trans>External services</Trans>
            </Tab>
            <Tab id="files" className={PAGE_TAB_CLASS}>
              <Trans>Files</Trans>
            </Tab>
          </TabList>
          <TabPanel id="general" className={PAGE_TAB_PANEL_CLASS}>
            <FarmSettingsForm farm={settings.data.farm} />
            <FarmFeaturesForm farm={settings.data.farm} />
            <GitHubTokenForm />
          </TabPanel>
          <TabPanel id="maintenance" className={PAGE_TAB_PANEL_CLASS}>
            <FarmMaintenanceForm farm={settings.data.farm} />
          </TabPanel>
          <TabPanel id="personalisation" className={PAGE_TAB_PANEL_CLASS}>
            <FarmPersonalisation settings={settings.data} />
          </TabPanel>
          {lights && (
            <TabPanel id="lights" className={PAGE_TAB_PANEL_CLASS}>
              <LightsTab farm={settings.data.farm} />
            </TabPanel>
          )}
          <TabPanel id="locations" className={PAGE_TAB_PANEL_CLASS}>
            <LocationsPanel farmZone={settings.data.farm.timeZone} />
          </TabPanel>
          <TabPanel id="scheduler" className={PAGE_TAB_PANEL_CLASS}>
            <SchedulerSettings farm={settings.data.farm} />
          </TabPanel>
          <TabPanel id="power" className={PAGE_TAB_PANEL_CLASS}>
            <PowerSourcesPanel />
          </TabPanel>
          <TabPanel id="external-services" className={PAGE_TAB_PANEL_CLASS}>
            <ExternalServices />
          </TabPanel>
          <TabPanel id="files" className={PAGE_TAB_PANEL_CLASS}>
            <FilesSettings farm={settings.data.farm} />
          </TabPanel>
        </Tabs>
      )}
    </>
  );
}
