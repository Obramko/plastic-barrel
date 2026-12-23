import {
  type CarbonIconType,
  Industry,
  ListNumbered,
  Location,
  Printer,
  Product,
  Receipt,
  Screen,
  SettingsAdjust,
  Table,
  User,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { SETTINGS, type SettingKey, type SettingScope } from '@plastic-barrel/core';
import { useState } from 'react';
import { Button, ButtonContext, Provider, Tooltip, TooltipTrigger } from 'react-aria-components';

const ORDER: readonly SettingScope[] = [
  'farm',
  'location',
  'place',
  'model',
  'profile',
  'printer',
  'order',
  'queue',
  'user',
  'kiosk',
];

const ICONS: Record<SettingScope, CarbonIconType> = {
  farm: Industry,
  location: Location,
  place: Table,
  model: Product,
  profile: SettingsAdjust,
  printer: Printer,
  order: Receipt,
  queue: ListNumbered,
  user: User,
  kiosk: Screen,
};

export interface SettingLevelsProps {
  setting: SettingKey;
  /** The level the form around it sets, marked among the icons. */
  editing: SettingScope;
}

/**
 * The levels a setting can be set at, read from the settings registry, as a row of icons beside its
 * label: farm, location, place, printer model, printer profile, printer, order,
 * queue, person, kiosk (spec 9.4b). The level the form sets has a frame, not
 * only another colour. Hover, keyboard focus or a press (touch screens have no hover) shows a
 * tooltip that says it in words.
 */
export function SettingLevels({ setting, editing }: SettingLevelsProps) {
  const { t, i18n } = useLingui();
  const [isOpen, setOpen] = useState(false);
  const levels = ORDER.filter((level) => SETTINGS[setting].scopes.includes(level));
  // Words of the sentence below; some languages put them in another case there.
  const names: Record<Exclude<SettingScope, 'farm'>, string> = {
    location: t({ context: 'set for', message: 'a location' }),
    place: t({ context: 'set for', message: 'a place' }),
    model: t({ context: 'set for', message: 'a printer model' }),
    profile: t({ context: 'set for', message: 'a printer profile' }),
    printer: t({ context: 'set for', message: 'a printer' }),
    order: t({ context: 'set for', message: 'an order' }),
    queue: t({ context: 'set for', message: 'a queue' }),
    user:
      editing === 'user'
        ? t({ context: 'set for', message: 'yourself' })
        : t({ context: 'set for', message: 'each person' }),
    kiosk:
      editing === 'kiosk'
        ? t({ context: 'set for', message: 'this kiosk' })
        : t({ context: 'set for', message: 'each kiosk' }),
  };
  const others = levels.flatMap((level) => (level === 'farm' ? [] : [names[level]]));
  const list = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(others);
  const where =
    others.length === 0
      ? t`Set for the whole farm only.`
      : t`Set for the whole farm, and differently for ${list}.`;
  const here: Record<SettingScope, string> = {
    farm: t`This form sets the farm value.`,
    location: t`This form sets the location’s value.`,
    place: t`This form sets the place’s value.`,
    model: t`This form sets the model’s value.`,
    profile: t`This form sets the profile’s value.`,
    printer: t`This form sets the printer’s value.`,
    order: t`This form sets the order’s value.`,
    queue: t`This form sets the queue’s value.`,
    user: t`This form sets your own value.`,
    kiosk: t`This form sets the kiosk’s value.`,
  };
  return (
    // A field's own buttons (a number's steps, a list's opener) come from its context; this one is
    // not one of them.
    <Provider values={[[ButtonContext, null]]}>
      <TooltipTrigger isOpen={isOpen} onOpenChange={setOpen} delay={300} shouldCloseOnPress={false}>
        <Button
          aria-label={t`Where this setting can be set`}
          // An invisible frame grows the 24 px row of icons to at least 44 x 44 px for a finger.
          // The margin keeps the 10 px it reaches above and below inside the label row and the
          // 6 px gap under it, so it ends where the field begins. A mouse has opened it by hovering already, so a click keeps it open; a touch or a key
          // toggles it.
          onPress={(event) =>
            event.pointerType === 'mouse' ? setOpen(true) : setOpen((open) => !open)
          }
          className="relative my-1 inline-flex min-h-6 cursor-help items-center gap-1 rounded-control border-0 bg-transparent px-1 text-faint outline-brass-hi hover:text-muted data-[focus-visible]:outline-2 before:absolute before:-inset-x-1.5 before:-inset-y-2.5 before:content-['']"
        >
          {levels.map((level) => {
            const Icon = ICONS[level];
            const isEditing = level === editing;
            return (
              <span
                key={level}
                data-level={level}
                {...(isEditing ? { 'data-editing': '' } : {})}
                className={`inline-flex rounded-[0.25rem] p-0.5 ${isEditing ? 'text-text ring-1 ring-current' : ''}`}
              >
                <Icon size={20} aria-hidden="true" />
              </span>
            );
          })}
        </Button>
        <Tooltip
          offset={6}
          className="surface max-w-72 px-3 py-2 text-body text-text shadow-surface"
        >
          {where} {here[editing]}
        </Tooltip>
      </TooltipTrigger>
    </Provider>
  );
}
