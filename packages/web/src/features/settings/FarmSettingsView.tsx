import { Trans, useLingui } from '@lingui/react/macro';
import { BED_SETTING_KEYS, type ClosedMessages, isPublicUrl } from '@plastic-barrel/core';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import type { SettingsBody } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LanguageSwitch } from '../../app/LanguageSwitch.tsx';
import { LIGHT_SETTING_KEYS } from '../../app/ownSettings.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { type FarmSettingsChanges, useSaveSettings, useSettings } from '../../app/settings.ts';
import { NumberField } from '../../ui/NumberField.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';
import { SegmentedControl, type SegmentedOption } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { CameraAccessField } from './CameraAccessField.tsx';
import { FarmFeaturesForm, FEATURE_KEYS } from './FeaturesForm.tsx';
import {
  FARM_MAINTENANCE_KEYS,
  FILES_TAB_KEYS,
  GOOGLE_SETTING_KEYS,
  PERSONALISATION_KEYS,
  POWER_TAB_KEYS,
  SCHEDULER_TAB_KEYS,
} from './farmSettingsKeys.ts';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import {
  type ExternalServiceSection,
  FARM_SETTINGS_TABS,
  type FarmSettingsTab,
  type SystemSection,
} from './settingsTabs.ts';
import { bounds, stepOf, useSettingTexts } from './texts.ts';

/**
 * Every tab but General loads when the first of them is opened, so the page shows sooner. They load
 * together: one chunk instead of one per tab keeps the build from splitting the code the other pages
 * share into more, smaller files.
 */
const loadOtherTabs = () => import('./otherTabs.ts');
const FarmMaintenanceForm = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.FarmMaintenanceForm })),
);
const FarmPersonalisation = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.FarmPersonalisation })),
);
const LightsTab = lazy(() => loadOtherTabs().then((module) => ({ default: module.LightsTab })));
const LocationsPanel = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.LocationsPanel })),
);
const SchedulerSettings = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.SchedulerSettings })),
);
const PowerSettings = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.PowerSettings })),
);
const ExternalServices = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.ExternalServices })),
);
const FilesSettings = lazy(() =>
  loadOtherTabs().then((module) => ({ default: module.FilesSettings })),
);
const KiosksTab = lazy(() => loadOtherTabs().then((module) => ({ default: module.KiosksTab })));
const SystemTab = lazy(() => loadOtherTabs().then((module) => ({ default: module.SystemTab })));

/** Says the tab's code is on its way while it loads. */
function TabLoading({ children, message }: { children: ReactNode; message?: ReactNode }) {
  return (
    <Suspense
      fallback={
        <p role="status" className="m-0 text-muted">
          {message ?? <Trans>Loading the tab…</Trans>}
        </p>
      }
    >
      {children}
    </Suspense>
  );
}

type FarmSettings = SettingsBody['farm'];

/** The settings of the Print blocks page; the General form leaves them alone too. */
const BLOCK_SETTING_KEYS = ['blockMarginPct', 'blockMarginMin', 'blockedPrintsCall'] as const;

/** The settings on the other tabs and pages; the General form leaves them alone. */
const ELSEWHERE: ReadonlySet<string> = new Set([
  ...FEATURE_KEYS,
  ...SCHEDULER_TAB_KEYS,
  ...BLOCK_SETTING_KEYS,
  ...PERSONALISATION_KEYS,
  ...BED_SETTING_KEYS,
  ...FARM_MAINTENANCE_KEYS,
  ...LIGHT_SETTING_KEYS,
  ...FILES_TAB_KEYS,
  ...POWER_TAB_KEYS,
  ...GOOGLE_SETTING_KEYS,
]);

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

function FarmSettingsForm({
  farm,
  fromEnvironment,
}: {
  farm: FarmSettings;
  /** The settings the server's environment sets: shown, not changed here. */
  fromEnvironment: readonly string[];
}) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const save = useSaveSettings();
  const now = useNow(60 * 60 * 1000);
  const [draft, setDraft] = useState(farm);
  const [state, setState] = useState<SaveState>('idle');

  const closedOptions: SegmentedOption<ClosedMessages>[] = [
    { id: 'leave', label: texts.closedLeave },
    { id: 'mark', label: texts.closedMark },
  ];

  function set<K extends keyof FarmSettings>(key: K, value: FarmSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }

  const changes = changed(
    draft,
    farm,
    (key) => !ELSEWHERE.has(key) && !fromEnvironment.includes(key),
  );
  const publicUrlFixed = fromEnvironment.includes('publicUrl');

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
      <TextField
        label={t`Public address`}
        type="url"
        value={draft.publicUrl}
        onChange={(value) => set('publicUrl', value.trim())}
        maxLength={200}
        isDisabled={publicUrlFixed}
        description={
          publicUrlFixed
            ? t`The server’s environment sets this address (PB_WEB_URL). To change it, change PB_WEB_URL and restart the server.`
            : t`The address people open the farm at, such as https://farm.catfarm.example. Sign in with Google, Google Chat and links in bot messages need it.`
        }
        labelAside={<SettingLevels setting="publicUrl" editing="farm" />}
        validate={(value) =>
          isPublicUrl(value.trim())
            ? null
            : t`Write the whole address with https:// and no slash at the end.`
        }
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
        label={texts.linkLossIdleLabel}
        value={draft.linkLossIdleS}
        onChange={(value) => set('linkLossIdleS', value)}
        {...bounds('linkLossIdleS')}
        labelAside={<SettingLevels setting="linkLossIdleS" editing="farm" />}
        incrementLabel={t`A second more`}
        decrementLabel={t`A second less`}
        description={texts.linkLossIdleHelp}
      />
      <NumberField
        label={texts.linkLossPrintingLabel}
        value={draft.linkLossPrintingMin}
        onChange={(value) => set('linkLossPrintingMin', value)}
        {...bounds('linkLossPrintingMin')}
        labelAside={<SettingLevels setting="linkLossPrintingMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.linkLossPrintingHelp}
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
      <Select
        label={texts.pausedHotLabel}
        layout="stacked"
        value={draft.pausedHotNozzle}
        onChange={(value) => set('pausedHotNozzle', value as 'warn' | 'off')}
        options={[
          { id: 'warn', label: texts.pausedHotWarn },
          { id: 'off', label: texts.pausedHotOff },
        ]}
        description={texts.pausedHotHelp}
        labelAside={<SettingLevels setting="pausedHotNozzle" editing="farm" />}
      />
      <SegmentedControl
        label={texts.visitHeatLabel}
        layout="stacked"
        value={draft.visitNozzleHeat}
        onChange={(choice) => set('visitNozzleHeat', choice)}
        options={[
          { id: 'on', label: texts.on },
          { id: 'off', label: texts.off },
        ]}
        description={texts.visitHeatHelp}
        labelAside={<SettingLevels setting="visitNozzleHeat" editing="farm" />}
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
        label={texts.deliveryLogLabel}
        value={draft.deliveryLogDays}
        onChange={(value) => set('deliveryLogDays', value)}
        {...bounds('deliveryLogDays')}
        labelAside={<SettingLevels setting="deliveryLogDays" editing="farm" />}
        incrementLabel={t`A day more`}
        decrementLabel={t`A day less`}
        description={texts.deliveryLogHelp}
      />
      <NumberField
        label={texts.shiftEndLabel}
        value={draft.shiftEndAskLeadMin}
        onChange={(value) => set('shiftEndAskLeadMin', value)}
        {...bounds('shiftEndAskLeadMin')}
        labelAside={<SettingLevels setting="shiftEndAskLeadMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.shiftEndHelp}
      />
      <NumberField
        label={texts.colourToleranceLabel}
        value={draft.colourMatchDeltaE}
        onChange={(value) => set('colourMatchDeltaE', value)}
        {...bounds('colourMatchDeltaE')}
        step={stepOf('colourMatchDeltaE')}
        labelAside={<SettingLevels setting="colourMatchDeltaE" editing="farm" />}
        incrementLabel={t`Half a unit more`}
        decrementLabel={t`Half a unit less`}
        description={texts.colourToleranceHelp}
      />
      <NumberField
        label={texts.noticeLabel}
        value={draft.visitNoticeDelayMin}
        onChange={(value) => set('visitNoticeDelayMin', value)}
        {...bounds('visitNoticeDelayMin')}
        labelAside={<SettingLevels setting="visitNoticeDelayMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.noticeHelp}
      />
      <NumberField
        label={texts.gatherLabel}
        value={draft.visitCallGatherMin}
        onChange={(value) => set('visitCallGatherMin', value)}
        {...bounds('visitCallGatherMin')}
        labelAside={<SettingLevels setting="visitCallGatherMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.gatherHelp}
      />
      <NumberField
        label={texts.nearLabel}
        value={draft.visitNextNearMin}
        onChange={(value) => set('visitNextNearMin', value)}
        {...bounds('visitNextNearMin')}
        labelAside={<SettingLevels setting="visitNextNearMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.nearHelp}
      />
      <NumberField
        label={texts.turnLabel}
        value={draft.visitCallTurnMin}
        onChange={(value) => set('visitCallTurnMin', value)}
        {...bounds('visitCallTurnMin')}
        labelAside={<SettingLevels setting="visitCallTurnMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.turnHelp}
      />
      <NumberField
        label={texts.freeLabel}
        value={draft.freePrintersNoticeMin}
        onChange={(value) => set('freePrintersNoticeMin', value)}
        {...bounds('freePrintersNoticeMin')}
        labelAside={<SettingLevels setting="freePrintersNoticeMin" editing="farm" />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={texts.freeHelp}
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
      <CameraAccessField
        editing="farm"
        value={draft.cameraAccess}
        inherited={null}
        onChange={(value) => {
          if (value !== null) set('cameraAccess', value);
        }}
      />
    </SettingsForm>
  );
}

export interface FarmSettingsViewProps {
  /** The tab shown; the page keeps it in its address. Without it the view keeps its own. */
  tab?: FarmSettingsTab;
  onTabChange?: (tab: FarmSettingsTab) => void;
  /** The section the External services tab opens on, when the address names one. */
  externalSection?: ExternalServiceSection | undefined;
  /** The section the System tab shows, when the address names one. */
  systemSection?: SystemSection | undefined;
  /** Hears a change of the System tab's section, so the page keeps it in its address. */
  onSystemSectionChange?: (section: SystemSection) => void;
}

/**
 * The farm-wide defaults (`settings.manage`) in tabs: General, Maintenance for the care of
 * the machines, and Personalisation for how the app looks (spec 9.4a), and with `lights.manage` a
 * Lights tab for the camera light defaults and the shared lights. Each person may override
 * some on their account page. Maintenance sits between the other two: it changes what the farm
 * does, so it comes before the look of the app.
 */
export function FarmSettingsView({
  tab,
  onTabChange,
  externalSection,
  systemSection,
  onSystemSectionChange,
}: FarmSettingsViewProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const farmWide = me != null && can(me, 'settings.manage');
  const kiosks = me != null && can(me, 'kiosks.manage');
  const system =
    me != null &&
    (can(me, 'system.view') ||
      can(me, 'logs.manage') ||
      can(me, 'farm.backup') ||
      can(me, 'farm.restore'));
  const allowed = farmWide || kiosks || system;
  const lights = me != null && can(me, 'lights.manage');
  const settings = useSettings();
  const [ownTab, setOwnTab] = useState<FarmSettingsTab>('general');
  const wanted = tab ?? ownTab;
  const usable = (name: FarmSettingsTab): boolean => {
    if (name === 'kiosks') return kiosks;
    if (name === 'system') return system;
    if (name === 'lights') return farmWide && lights;
    return farmWide;
  };
  // A link to a tab the person may not use opens one they may: General, else Kiosks, else System.
  const current: FarmSettingsTab = usable(wanted)
    ? wanted
    : farmWide
      ? 'general'
      : kiosks
        ? 'kiosks'
        : 'system';
  const changeTab = onTabChange ?? setOwnTab;

  return (
    <>
      <PageHeader title={t`Farm settings`} />
      {!allowed ? (
        <p className="m-0 text-muted">
          <Trans>
            Farm settings need the settings.manage, kiosks.manage, system.view, logs.manage,
            farm.backup or farm.restore permission.
          </Trans>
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
            {farmWide && (
              <>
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
              </>
            )}
            {kiosks && (
              <Tab id="kiosks" className={PAGE_TAB_CLASS}>
                <Trans>Kiosks</Trans>
              </Tab>
            )}
            {system && (
              <Tab id="system" className={PAGE_TAB_CLASS}>
                <Trans>System</Trans>
              </Tab>
            )}
          </TabList>
          {farmWide && (
            <>
              <TabPanel id="general" className={PAGE_TAB_PANEL_CLASS}>
                <FarmSettingsForm
                  farm={settings.data.farm}
                  // A server older than the page answers without it while an upgrade rolls out.
                  fromEnvironment={settings.data.fromEnvironment ?? []}
                />
                <FarmFeaturesForm farm={settings.data.farm} />
              </TabPanel>
              <TabPanel id="maintenance" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <FarmMaintenanceForm farm={settings.data.farm} />
                </TabLoading>
              </TabPanel>
              <TabPanel id="personalisation" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <FarmPersonalisation settings={settings.data} />
                </TabLoading>
              </TabPanel>
              {lights && (
                <TabPanel id="lights" className={PAGE_TAB_PANEL_CLASS}>
                  <TabLoading>
                    <LightsTab farm={settings.data.farm} />
                  </TabLoading>
                </TabPanel>
              )}
              <TabPanel id="locations" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <LocationsPanel farmZone={settings.data.farm.timeZone} />
                </TabLoading>
              </TabPanel>
              <TabPanel id="scheduler" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <SchedulerSettings farm={settings.data.farm} />
                </TabLoading>
              </TabPanel>
              <TabPanel id="power" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <PowerSettings farm={settings.data.farm} />
                </TabLoading>
              </TabPanel>
              <TabPanel id="external-services" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <ExternalServices initialSection={externalSection} />
                </TabLoading>
              </TabPanel>
              <TabPanel id="files" className={PAGE_TAB_PANEL_CLASS}>
                <TabLoading>
                  <FilesSettings farm={settings.data.farm} />
                </TabLoading>
              </TabPanel>
            </>
          )}
          {kiosks && (
            <TabPanel id="kiosks" className={PAGE_TAB_PANEL_CLASS}>
              <TabLoading message={<Trans>Loading the kiosks…</Trans>}>
                <KiosksTab />
              </TabLoading>
            </TabPanel>
          )}
          {system && (
            <TabPanel id="system" className={PAGE_TAB_PANEL_CLASS}>
              <TabLoading message={<Trans>Loading the system tab…</Trans>}>
                <SystemTab
                  section={systemSection}
                  {...(onSystemSectionChange === undefined
                    ? {}
                    : { onSectionChange: onSystemSectionChange })}
                />
              </TabLoading>
            </TabPanel>
          )}
        </Tabs>
      )}
    </>
  );
}
