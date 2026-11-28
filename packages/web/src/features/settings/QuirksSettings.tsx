import { ChevronDown, ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  type KlipperTextReason,
  klipperConfigProblem,
  PRINTER_QUIRKS,
  type PrinterQuirk,
  type QuirkGroup,
  type QuirkSetting,
} from '@plastic-barrel/core';
import { useState } from 'react';
import type { OwnInherited, OwnLevel, OwnValues, QuirkSettingKey } from '../../app/ownSettings.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { TextAreaField } from '../../ui/TextAreaField.tsx';
import { useQuirkTexts } from './quirkTexts.ts';
import { SettingLevels } from './SettingLevels.tsx';

export type QuirkValues = Pick<OwnValues, QuirkSettingKey>;
export type QuirkInherited = Pick<OwnInherited, QuirkSettingKey>;

export interface QuirksSettingsProps {
  level: OwnLevel;
  values: QuirkValues;
  inherited: QuirkInherited;
  onChange: <K extends QuirkSettingKey>(key: K, value: QuirkValues[K]) => void;
}

/** The groups in the order the tab lists them. */
const GROUPS: readonly QuirkGroup[] = ['creality-k1'];

function useReason() {
  const { t } = useLingui();
  return (reason: KlipperTextReason, line: number): string => {
    switch (reason) {
      case 'outside_section':
        return t`Line ${line} comes before the first section. Start with a section, such as [fan_feedback].`;
      case 'not_an_option':
        return t`Line ${line} is not an option. Write it as name: value, or indent it to continue the line above.`;
      case 'include':
        return t`Line ${line} includes another file. The farm writes only its own file.`;
      case 'save_config':
        return t`Line ${line} belongs to Klipper’s SAVE_CONFIG block, which stays in printer.cfg.`;
      case 'farm_macro':
        return t`Line ${line} is a section of the farm’s own macros (_PB_), which the farm writes itself.`;
    }
  };
}

/**
 * One quirk as a checkbox (F213 design 7.11). A model's checkbox sets the quirk or clears it; a
 * profile's or a printer's shows what applies, where it comes from, and a button that drops its own
 * value once it has one.
 */
function QuirkBox({
  quirk,
  level,
  own,
  above,
  onChange,
}: {
  quirk: PrinterQuirk;
  level: OwnLevel;
  own: 'on' | 'off' | null;
  above: QuirkInherited[QuirkSetting];
  onChange: (value: 'on' | 'off' | null) => void;
}) {
  const { t } = useLingui();
  const { quirks } = useQuirkTexts();
  const text = quirks[quirk.id] ?? { name: quirk.id, description: '' };
  const on = (own ?? above.value) === 'on';
  const where =
    level === 'model' || own !== null
      ? null
      : above.from === 'profile'
        ? t`From the profile`
        : above.from === 'model'
          ? t`From the model`
          : null;
  return (
    <li className="flex flex-col gap-1">
      <Checkbox
        isSelected={on}
        onChange={(checked) =>
          onChange(level === 'model' ? (checked ? 'on' : null) : checked ? 'on' : 'off')
        }
      >
        <span className="flex flex-col">
          <span>{text.name}</span>
          <span className="text-meta text-muted">{text.description}</span>
          {where !== null && <span className="text-meta text-muted">{where}</span>}
        </span>
      </Checkbox>
      {level !== 'model' && own !== null && (
        <Button variant="quiet" className="self-start" onPress={() => onChange(null)}>
          {above.from === 'profile' ? (
            <Trans>As in the profile</Trans>
          ) : (
            <Trans>As in the model</Trans>
          )}
        </Button>
      )}
    </li>
  );
}

function QuirkGroupList({ group, props }: { group: QuirkGroup; props: QuirksSettingsProps }) {
  const { groups } = useQuirkTexts();
  const quirks = PRINTER_QUIRKS.filter((quirk) => quirk.group === group);
  const isOn = (quirk: PrinterQuirk) =>
    (props.values[quirk.setting] ?? props.inherited[quirk.setting].value) === 'on';
  // Opens once a quirk in it shows ticked, as the values may load after the first render, and
  // stays open when it is unticked; a press on the group's name decides from then on.
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [seenTicked, setSeenTicked] = useState(false);
  const ticked = quirks.some(isOn);
  if (ticked && !seenTicked) setSeenTicked(true);
  const open = toggled ?? (ticked || seenTicked);
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="quiet"
        className="self-start font-semibold"
        aria-expanded={open}
        onPress={() => setToggled(!open)}
      >
        {open ? (
          <ChevronDown size={16} aria-hidden="true" />
        ) : (
          <ChevronRight size={16} aria-hidden="true" />
        )}
        {groups[group]}
      </Button>
      {open && (
        <ul className="m-0 flex list-none flex-col gap-3 p-0 pl-6">
          {quirks.map((quirk) => (
            <QuirkBox
              key={quirk.id}
              quirk={quirk}
              level={props.level}
              own={props.values[quirk.setting]}
              above={props.inherited[quirk.setting]}
              onChange={(value) => props.onChange(quirk.setting, value)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The quirks of a model, a profile or a printer and its own Klipper config (F213 design 7.2, 7.3,
 * 7.11): every group of quirks the farm knows, a group with a ticked quirk open, and under them the
 * own text, which needs `printers.klipper_config`; without it the text shows read-only.
 */
export function QuirksSettings(props: QuirksSettingsProps) {
  const { level, values, inherited, onChange } = props;
  const { t } = useLingui();
  const me = useMe().data;
  const mayText = me != null && can(me, 'printers.klipper_config');
  const reason = useReason();
  const [text, setText] = useState(values.klipperConfigText ?? '');
  const found = klipperConfigProblem(text);
  const above = inherited.klipperConfigText;
  const fromAbove =
    above.from === 'profile'
      ? t`From the profile:`
      : above.from === 'model'
        ? t`From the model:`
        : t`From the farm:`;
  const own = values.klipperConfigText;
  const shown = own ?? above.value;

  return (
    <div className="flex max-w-[40rem] flex-col gap-6">
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          Things one kind of printer does that the farm has to know about. A quirk is on only where
          you tick it. Changes to Klipper config go into plastic-barrel.cfg on each printer and take
          effect once printer.cfg includes the file and Klipper restarts; the printer page says
          where each printer stands.
        </Trans>
      </p>
      <div className="flex flex-col gap-4">
        {GROUPS.map((group) => (
          <QuirkGroupList key={group} group={group} props={props} />
        ))}
      </div>
      <div className="flex flex-col gap-4 border-rule border-t pt-6">
        {mayText ? (
          <TextAreaField
            label={t`Own Klipper config`}
            value={text}
            rows={8}
            onChange={(next) => {
              setText(next);
              onChange('klipperConfigText', next.trim() === '' ? null : next);
            }}
            placeholder={
              above.value.trim() === ''
                ? t`Empty: nothing of your own`
                : `${fromAbove}\n${above.value}`
            }
            problem={found === null ? null : reason(found.reason, found.line)}
            description={t`Klipper sections the farm puts last in the file, for a change no quirk covers; they win over the quirks. A wrong value can keep Klipper from starting after the next restart. An empty field follows the level above, and a level’s text replaces the one above it as a whole.`}
            labelAside={<SettingLevels setting="klipperConfigText" editing={level} />}
          />
        ) : (
          <>
            <h2 className="m-0 font-semibold text-heading">{t`Own Klipper config`}</h2>
            <p className="m-0 max-w-prose text-meta text-muted">
              <Trans>
                Changing it needs the permission to change own Klipper config, as a mistake there
                can keep Klipper from starting.
              </Trans>
            </p>
            {shown.trim() === '' ? (
              <p className="m-0 text-muted">
                <Trans>None.</Trans>
              </p>
            ) : (
              <>
                {own === null && <p className="m-0 text-meta text-muted">{fromAbove}</p>}
                <pre className="mono m-0 overflow-auto whitespace-pre rounded-control bg-ground p-3 text-meta">
                  {shown}
                </pre>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
