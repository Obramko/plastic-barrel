import { Trans, useLingui } from '@lingui/react/macro';
import { BED_SETTING_KEYS, type ClosedMessages } from '@plastic-barrel/core';
import { lazy, Suspense, useState } from 'react';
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
import { TimeZoneField } from '../../ui/TimeZoneField.tsx';
import { LocationsPanel } from '../locations/LocationsPanel.tsx';
import { BedLevelSettings } from './BedLevelSettings.tsx';
import { CameraAccessField } from './CameraAccessField.tsx';
import { ExternalServices } from './ExternalServices.tsx';
import { FarmFeaturesForm, FEATURE_KEYS } from './FeaturesForm.tsx';
import { FILES_TAB_KEYS, FilesSettings } from './FilesSettings.tsx';
import { LightsTab } from './LightsTab.tsx';
import { FarmPersonalisation, PERSONALISATION_KEYS } from './Personalisation.tsx';
import { POWER_TAB_KEYS, PowerSettings } from './PowerSettings.tsx';
import { SCHEDULER_TAB_KEYS, SchedulerSettings } from './SchedulerSettings.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import {
  type ExternalServiceSection,
  FARM_SETTINGS_TABS,
  type FarmSettingsTab,
  type SystemSection,
} from './settingsTabs.ts';
import { SystemTab } from './system/SystemTab.tsx';
import { bounds, useSettingTexts } from './texts.ts';

/** The Kiosks tab loads when opened: only people who manage kiosks need it. */
const KiosksTab = lazy(() =>
  import('../kiosk/KiosksTab.tsx').then((module) => ({ default: module.KiosksTab })),
);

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
  ...LIGHT_SETTING_KEYS,
  ...FILES_TAB_KEYS,
  ...POWER_TAB_KEYS,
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
                <FarmSettingsForm farm={settings.data.farm} />
                <FarmFeaturesForm farm={settings.data.farm} />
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
                <PowerSettings farm={settings.data.farm} />
              </TabPanel>
              <TabPanel id="external-services" className={PAGE_TAB_PANEL_CLASS}>
                <ExternalServices initialSection={externalSection} />
              </TabPanel>
              <TabPanel id="files" className={PAGE_TAB_PANEL_CLASS}>
                <FilesSettings farm={settings.data.farm} />
              </TabPanel>
            </>
          )}
          {kiosks && (
            <TabPanel id="kiosks" className={PAGE_TAB_PANEL_CLASS}>
              <Suspense
                fallback={
                  <p role="status" className="m-0 text-muted">
                    <Trans>Loading the kiosks…</Trans>
                  </p>
                }
              >
                <KiosksTab />
              </Suspense>
            </TabPanel>
          )}
          {system && (
            <TabPanel id="system" className={PAGE_TAB_PANEL_CLASS}>
              <SystemTab
                section={systemSection}
                {...(onSystemSectionChange === undefined
                  ? {}
                  : { onSectionChange: onSystemSectionChange })}
                loading={
                  <p role="status" className="m-0 text-muted">
                    <Trans>Loading the system tab…</Trans>
                  </p>
                }
              />
            </TabPanel>
          )}
        </Tabs>
      )}
    </>
  );
}
