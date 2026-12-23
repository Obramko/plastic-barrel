import { type CarbonIconType, Laptop, Mobile, Reset } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import {
  DISPLAY_STYLES,
  type DisplayStyle,
  ON_OFF,
  type OnOff,
  PLACES_OPEN,
  type PlacesOpen,
  SEARCH_RESULTS,
  type SearchResults,
  WALK_BUTTONS,
  type WalkButtons,
} from '@plastic-barrel/core';
import { useId, useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import type { SettingsBody } from '../../app/api.ts';
import type { Device } from '../../app/device.ts';
import { can, useMe } from '../../app/session.ts';
import {
  type FarmSettingsChanges,
  type MySettingsChanges,
  useSaveSettings,
} from '../../app/settings.ts';
import { Button } from '../../ui/Button.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { usePlacesTexts, useStyleTexts } from '../farm/display.ts';
import { useGroupLook } from '../farm/groupLooks.ts';
import { PERSONALISATION_KEYS } from './farmSettingsKeys.ts';
import { GroupOrderField } from './GroupOrderField.tsx';
import { WithSettings } from './MySettings.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { runSave, type SaveState, SettingsForm } from './SettingsForm.tsx';
import { TabIconExplainer } from './TabIconExplainer.tsx';

type Key = (typeof PERSONALISATION_KEYS)[number];
type Effective = SettingsBody['effective'];
/** A value per setting; at a person's level null follows the farm. */
type Draft = { [K in Key]: Effective[K] | null };
type Level = 'farm' | 'user';

/** The style and the open places of each kind of screen. */
const DEVICE_KEYS = {
  computer: { style: 'displayStyleComputer', places: 'displayPlacesComputer' },
  phone: { style: 'displayStylePhone', places: 'displayPlacesPhone' },
} as const;

/** How many neighbours "Light the neighbours" can be set to light on each side. */
const LIGHT_AHEAD = ['0', '1', '2'] as const;

/** Whether two setting values are the same; an order is a list, so it compares by content. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function storedDraft(settings: SettingsBody, level: Level): Draft {
  const source: Partial<Effective> = level === 'farm' ? settings.farm : settings.mine;
  return Object.fromEntries(PERSONALISATION_KEYS.map((key) => [key, source[key] ?? null])) as Draft;
}

/**
 * On a person's account: where a value comes from, the farm's value, and a way back to it once they
 * have their own. Nothing on the farm's own form.
 */
function FarmLine({
  own,
  farmValue,
  resetLabel,
  onReset,
}: {
  own: boolean;
  farmValue: string;
  resetLabel: string;
  onReset: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col items-start">
      <p className="m-0 text-meta text-muted">
        {own ? t`The farm’s value: ${farmValue}` : t`Follows the farm: ${farmValue}`}
      </p>
      {own && (
        <Button variant="quiet" onPress={onReset} className="-ml-4">
          <Reset size={16} aria-hidden="true" />
          {resetLabel}
        </Button>
      )}
    </div>
  );
}

/** One style as a radio card: its name, and a hint read as the radio's description. */
function StyleRadio({ id, name, hint }: { id: DisplayStyle; name: string; hint: string }) {
  const nameId = useId();
  const hintId = useId();
  return (
    <Radio
      value={id}
      aria-labelledby={nameId}
      aria-describedby={hintId}
      className="group flex min-h-14 cursor-pointer items-center gap-3 border-rule border-t px-3.5 py-2 outline-brass-hi first:border-t-0 hover:bg-surface-hover data-[selected]:bg-brass-tint data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2"
    >
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-control-edge bg-field group-data-[selected]:border-brass"
      >
        <span className="size-2.5 rounded-full bg-brass opacity-0 group-data-[selected]:opacity-100" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span id={nameId} className="font-medium text-text">
          {name}
        </span>
        <span id={hintId} className="text-meta text-muted">
          {hint}
        </span>
      </span>
    </Radio>
  );
}

interface DeviceDisplayProps {
  device: Device;
  level: Level;
  style: DisplayStyle;
  places: PlacesOpen;
  /** The farm's values, shown on a person's account. */
  farmStyle: DisplayStyle;
  farmPlaces: PlacesOpen;
  /** Whether the person has their own style or open places for this kind of screen. */
  own: boolean;
  onStyle: (style: DisplayStyle) => void;
  onPlaces: (places: PlacesOpen) => void;
  onReset: () => void;
}

const DEVICE_ICONS: Record<Device, CarbonIconType> = { computer: Laptop, phone: Mobile };

/** The style and the open places for one kind of screen. */
function DeviceDisplay(props: DeviceDisplayProps) {
  const { t, i18n } = useLingui();
  const styles = useStyleTexts();
  const placesTexts = usePlacesTexts();
  const headingId = useId();
  const hintId = useId();
  const Icon = DEVICE_ICONS[props.device];
  const heading = props.device === 'computer' ? t`On a computer` : t`On a phone`;
  const hint =
    props.device === 'computer'
      ? t`Wide screens: computers and tablets.`
      : t`Narrow screens: phones.`;
  // "Cards, all open": the place setting reads as the second half of one phrase.
  const placesWords = placesTexts[props.farmPlaces];
  const farmPlaces = `${placesWords.charAt(0).toLocaleLowerCase(i18n.locale)}${placesWords.slice(1)}`;
  const farmStyle = styles[props.farmStyle].name;
  const farmValue = props.farmStyle === 'table' ? farmStyle : t`${farmStyle}, ${farmPlaces}`;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="m-0 flex items-center gap-2 font-semibold text-label">
          <Icon size={16} aria-hidden="true" className="text-muted" />
          {heading}
        </h3>
        <p id={hintId} className="m-0 text-meta text-muted">
          {hint}
        </p>
      </div>
      {props.level === 'user' && (
        <FarmLine
          own={props.own}
          farmValue={farmValue}
          resetLabel={t`Use the farm’s display`}
          onReset={props.onReset}
        />
      )}
      <RadioGroup
        aria-labelledby={headingId}
        aria-describedby={hintId}
        value={props.style}
        onChange={(value) => {
          const chosen = DISPLAY_STYLES.find((style) => style === value);
          if (chosen !== undefined) props.onStyle(chosen);
        }}
        className="surface flex flex-col overflow-hidden"
      >
        {DISPLAY_STYLES.map((id) => (
          <StyleRadio key={id} id={id} name={styles[id].name} hint={styles[id].hint} />
        ))}
      </RadioGroup>
      {props.style === 'table' || props.style === 'tallTable' ? (
        <p className="m-0 text-meta text-muted">
          {props.style === 'table'
            ? t`One table has no places to fold: it is always shown in full.`
            : t`The tall table has no places to fold: it is always shown in full.`}
        </p>
      ) : (
        // The field belongs to the screen's heading above, so its label steps down.
        <InGroupContext.Provider value={true}>
          <Select
            label={t`Places`}
            layout="stacked"
            value={props.places}
            onChange={(value) => {
              const chosen = PLACES_OPEN.find((places) => places === value);
              if (chosen !== undefined) props.onPlaces(chosen);
            }}
            options={PLACES_OPEN.map((id) => ({ id, label: placesTexts[id] }))}
          />
        </InGroupContext.Provider>
      )}
    </div>
  );
}

interface DeviceWalkButtonsProps {
  device: Device;
  level: Level;
  value: WalkButtons;
  /** The farm's value, shown on a person's account. */
  farmValue: WalkButtons;
  own: boolean;
  onChange: (value: WalkButtons) => void;
  onReset: () => void;
}

/** Where the walk-through's buttons sit on one kind of screen. */
function DeviceWalkButtons(props: DeviceWalkButtonsProps) {
  const { t } = useLingui();
  const headingId = useId();
  const Icon = DEVICE_ICONS[props.device];
  const words: Record<WalkButtons, string> = {
    beside: t`Beside the camera`,
    above: t`Above the camera`,
    below: t`Below the camera`,
  };
  return (
    <fieldset aria-labelledby={headingId} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
      <h3 id={headingId} className="m-0 flex items-center gap-2 font-semibold text-label">
        <Icon size={16} aria-hidden="true" className="text-muted" />
        {props.device === 'computer' ? t`On a computer` : t`On a phone`}
      </h3>
      {props.level === 'user' && (
        <FarmLine
          own={props.own}
          farmValue={words[props.farmValue]}
          resetLabel={t`Use the farm’s buttons`}
          onReset={props.onReset}
        />
      )}
      <InGroupContext.Provider value={true}>
        <SegmentedControl
          label={t`Previous and next`}
          layout="stacked"
          value={props.value}
          onChange={props.onChange}
          options={WALK_BUTTONS.map((id) => ({ id, label: words[id] }))}
        />
      </InGroupContext.Provider>
    </fieldset>
  );
}

function PersonalisationForm({ settings, level }: { settings: SettingsBody; level: Level }) {
  const { t } = useLingui();
  const save = useSaveSettings();
  // The badge and the walk-through are for people who see the printers; to anyone else these
  // settings would mean nothing.
  const me = useMe().data;
  const seesPrinters = me != null && can(me, 'printers.view');
  const looks = useGroupLook();
  const stored = storedDraft(settings, level);
  const [draft, setDraft] = useState<Draft>(stored);
  const [state, setState] = useState<SaveState>('idle');
  const { farm } = settings;

  function set<K extends Key>(key: K, value: Draft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setState('idle');
  }
  // The farm has a value for every setting on this tab.
  const value = <K extends Key>(key: K): Effective[K] => (draft[key] ?? farm[key]) as Effective[K];

  const changed = PERSONALISATION_KEYS.filter((key) => !same(draft[key], stored[key]));
  async function submit(): Promise<boolean> {
    const changes: Record<string, unknown> = {};
    for (const key of changed) changes[key] = draft[key];
    setState('pending');
    const result = await runSave(() =>
      level === 'farm'
        ? save.farm(changes as FarmSettingsChanges)
        : save.mine(changes as MySettingsChanges),
    );
    setState(result);
    return result === 'saved';
  }

  const orderText = (order: Effective['attentionGroupOrder']) =>
    order.map((group) => looks[group].label).join(' → ');
  const orderLabel = t`Order of the “Needs you” groups`;
  const onOffWords: Record<OnOff, string> = { on: t`On`, off: t`Off` };
  const searchWords: Record<SearchResults, string> = {
    sections: t`By section`,
    list: t`One list`,
  };
  const lightAheadWords = (ahead: number) =>
    ahead === 0 ? t`Off` : ahead === 1 ? t`1 on each side` : t`2 on each side`;
  const farmInterval = farm.walkIntervalS;
  const device = (kind: Device) => {
    const keys = DEVICE_KEYS[kind];
    return (
      <DeviceDisplay
        device={kind}
        level={level}
        style={value(keys.style)}
        places={value(keys.places)}
        farmStyle={farm[keys.style]}
        farmPlaces={farm[keys.places]}
        own={draft[keys.style] !== null || draft[keys.places] !== null}
        onStyle={(style) => set(keys.style, style)}
        onPlaces={(places) => set(keys.places, places)}
        onReset={() => {
          set(keys.style, null);
          set(keys.places, null);
        }}
      />
    );
  };

  return (
    <SettingsForm
      label={t`Personalisation`}
      submitLabel={level === 'farm' ? t`Save farm settings` : t`Save my settings`}
      state={state}
      isDirty={changed.length > 0}
      onSave={submit}
      wide
    >
      <Section
        title={t`Show printers as`}
        divider={false}
        aside={<SettingLevels setting="displayStyleComputer" editing={level} />}
      >
        <div className="grid gap-8 desk:grid-cols-2">
          {device('computer')}
          {device('phone')}
        </div>
      </Section>
      <Section
        title={orderLabel}
        aside={<SettingLevels setting="attentionGroupOrder" editing={level} />}
      >
        <p className="m-0 max-w-prose text-meta text-muted">
          {t`The farm page lists the groups in this order. Drag a group by its handle, or move it with the arrows.`}
        </p>
        {level === 'user' && (
          <FarmLine
            own={draft.attentionGroupOrder !== null}
            farmValue={orderText(farm.attentionGroupOrder)}
            resetLabel={t`Use the farm’s order`}
            onReset={() => set('attentionGroupOrder', null)}
          />
        )}
        <GroupOrderField
          label={orderLabel}
          value={value('attentionGroupOrder')}
          onChange={(order) => set('attentionGroupOrder', order)}
        />
      </Section>
      <Section title={t`Animations`} aside={<SettingLevels setting="animations" editing={level} />}>
        <p className="m-0 max-w-prose text-meta text-muted">
          {t`The logo moves on the sign-in page, and in the sidebar while a printer prints. Off, or a system setting for less motion, shows the still logo and stops the other animations.`}
        </p>
        {level === 'user' && (
          <FarmLine
            own={draft.animations !== null}
            farmValue={onOffWords[farm.animations]}
            resetLabel={t`Use the farm’s animations`}
            onReset={() => set('animations', null)}
          />
        )}
        {/* The field belongs to the section's heading above, so its label steps down. */}
        <InGroupContext.Provider value={true}>
          <SegmentedControl
            label={t`Animations`}
            layout="stacked"
            value={value('animations')}
            onChange={(next) => set('animations', next)}
            options={ON_OFF.map((id) => ({ id, label: onOffWords[id] }))}
          />
        </InGroupContext.Provider>
      </Section>
      <Section
        title={t`Search results`}
        aside={<SettingLevels setting="searchResults" editing={level} />}
      >
        <p className="m-0 max-w-prose text-meta text-muted">
          {t`How the search shows what it found: printers, orders, plates and the rest each under a heading, or everything together with the best match first.`}
        </p>
        {level === 'user' && (
          <FarmLine
            own={draft.searchResults !== null}
            farmValue={searchWords[farm.searchResults]}
            resetLabel={t`Use the farm’s search results`}
            onReset={() => set('searchResults', null)}
          />
        )}
        <InGroupContext.Provider value={true}>
          <SegmentedControl
            label={t`Search results`}
            layout="stacked"
            value={value('searchResults')}
            onChange={(next) => set('searchResults', next)}
            options={SEARCH_RESULTS.map((id) => ({ id, label: searchWords[id] }))}
          />
        </InGroupContext.Provider>
      </Section>
      {seesPrinters && (
        <Section
          title={t`Badge on the tab icon`}
          aside={<SettingLevels setting="tabBadge" editing={level} />}
        >
          <p className="m-0 max-w-prose text-meta text-muted">
            {t`Shows a dot on the tab icon when the farm needs you.`}
          </p>
          {level === 'user' && (
            <FarmLine
              own={draft.tabBadge !== null}
              farmValue={onOffWords[farm.tabBadge]}
              resetLabel={t`Use the farm’s badge`}
              onReset={() => set('tabBadge', null)}
            />
          )}
          <InGroupContext.Provider value={true}>
            <SegmentedControl
              label={t`Badge on the tab icon`}
              layout="stacked"
              value={value('tabBadge')}
              onChange={(next) => set('tabBadge', next)}
              options={ON_OFF.map((id) => ({ id, label: onOffWords[id] }))}
            />
          </InGroupContext.Provider>
          <TabIconExplainer />
        </Section>
      )}
      {seesPrinters && (
        <>
          <Section
            title={t({ context: 'settings section', message: 'Walk-through' })}
            aside={<SettingLevels setting="walkButtonsComputer" editing={level} />}
          >
            <p className="m-0 max-w-prose text-meta text-muted">
              {t`Where the previous and next buttons sit on the walk-through screen.`}
            </p>
            <div className="grid gap-8 desk:grid-cols-2">
              <DeviceWalkButtons
                device="computer"
                level={level}
                value={value('walkButtonsComputer')}
                farmValue={farm.walkButtonsComputer}
                own={draft.walkButtonsComputer !== null}
                onChange={(next) => set('walkButtonsComputer', next)}
                onReset={() => set('walkButtonsComputer', null)}
              />
              <DeviceWalkButtons
                device="phone"
                level={level}
                value={value('walkButtonsPhone')}
                farmValue={farm.walkButtonsPhone}
                own={draft.walkButtonsPhone !== null}
                onChange={(next) => set('walkButtonsPhone', next)}
                onReset={() => set('walkButtonsPhone', null)}
              />
            </div>
          </Section>
          <Section
            title={t`Slideshow interval`}
            aside={<SettingLevels setting="walkIntervalS" editing={level} />}
          >
            <p className="m-0 max-w-prose text-meta text-muted">
              {t`How long the slideshow stays on each printer.`}
            </p>
            {level === 'user' && (
              <FarmLine
                own={draft.walkIntervalS !== null}
                farmValue={t`${farmInterval} s`}
                resetLabel={t`Use the farm’s interval`}
                onReset={() => set('walkIntervalS', null)}
              />
            )}
            <InGroupContext.Provider value={true}>
              <div className="max-w-40">
                <NumberField
                  label={t`Seconds per printer`}
                  value={value('walkIntervalS')}
                  minValue={3}
                  maxValue={120}
                  incrementLabel={t`More seconds`}
                  decrementLabel={t`Fewer seconds`}
                  onChange={(next) => set('walkIntervalS', next)}
                />
              </div>
            </InGroupContext.Provider>
          </Section>
          <Section
            title={t`Light the neighbours`}
            aside={<SettingLevels setting="walkLightAhead" editing={level} />}
          >
            <p className="m-0 max-w-prose text-meta text-muted">
              {t`Turns on the camera light of the printers on each side of the one on screen, so the next picture is already bright. Works only while Auto light is on.`}
            </p>
            {level === 'user' && (
              <FarmLine
                own={draft.walkLightAhead !== null}
                farmValue={lightAheadWords(farm.walkLightAhead)}
                resetLabel={t`Use the farm’s value`}
                onReset={() => set('walkLightAhead', null)}
              />
            )}
            <InGroupContext.Provider value={true}>
              <SegmentedControl
                label={t`Light the neighbours`}
                layout="stacked"
                value={String(value('walkLightAhead'))}
                onChange={(next) => set('walkLightAhead', Number(next))}
                options={LIGHT_AHEAD.map((id) => ({
                  id,
                  label: lightAheadWords(Number(id)),
                }))}
              />
            </InGroupContext.Provider>
          </Section>
        </>
      )}
    </SettingsForm>
  );
}

/** The farm's values of the Personalisation settings (`settings.manage`). */
export function FarmPersonalisation({ settings }: { settings: SettingsBody }) {
  return <PersonalisationForm settings={settings} level="farm" />;
}

/** The person's own Personalisation settings, each showing the farm's value it may override. */
export function MyPersonalisation() {
  return (
    <WithSettings>
      {(settings) => <PersonalisationForm settings={settings} level="user" />}
    </WithSettings>
  );
}
