import { ChevronDown, ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { profilesQuery } from '../../app/models.ts';
import type {
  MaintenanceSettingKey,
  OwnInherited,
  OwnLevel,
  OwnValues,
} from '../../app/ownSettings.ts';
import { printersQuery } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ComboBox } from '../../ui/ComboBox.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Section } from '../../ui/Section.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { macroCandidatesQuery } from '../control/queries.ts';
import { ColdPullFields, type ControlNumberKey } from './ColdPullFields.tsx';
import { ScrewToleranceField } from './ScrewToleranceField.tsx';

export type MaintenanceValues = Pick<OwnValues, MaintenanceSettingKey>;
export type MaintenanceInherited = Pick<OwnInherited, MaintenanceSettingKey>;
type BindingKey = Exclude<
  MaintenanceSettingKey,
  'allowedMacros' | 'screwsToleranceMm' | ControlNumberKey
>;
type Binding = NonNullable<OwnValues[BindingKey]>;

/** A macro a printer lists, with the description Klipper gives it. */
export interface MacroCandidate {
  name: string;
  description: string | null;
}

/** What a printer runs for an action when nothing is bound (`GET …/control`, `bindings`). */
export type PrinterDefaults = Partial<Record<BindingKey, string | null>>;

const NAME = /^[A-Za-z0-9_]{1,64}$/;

/**
 * The macros the printers of a model or a profile list, each once, for its allow-list: a model or a
 * profile has no printer of its own to ask.
 */
export function useCandidatesOf(owner: {
  kind: 'model' | 'profile';
  id: string;
}): MacroCandidate[] {
  const api = useApi();
  // Lists only: an answer of another shape counts as none.
  const listed = <T,>(data: T[] | undefined): T[] => (Array.isArray(data) ? data : []);
  const printers = listed(useQuery(printersQuery(api)).data);
  const profiles = listed(useQuery(profilesQuery(api)).data);
  const ids = printers
    .filter((printer) =>
      owner.kind === 'profile'
        ? printer.profileId === owner.id
        : profiles.some(
            (profile) => profile.id === printer.profileId && profile.modelId === owner.id,
          ),
    )
    .map((printer) => printer.id);
  const answers = useQueries({ queries: ids.map((id) => macroCandidatesQuery(api, id)) });
  const byName = new Map<string, MacroCandidate>();
  for (const answer of answers) {
    for (const macro of listed(answer.data)) {
      const key = macro.name.toUpperCase();
      if (!byName.has(key) || byName.get(key)?.description == null) byName.set(key, macro);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface MaintenanceSettingsProps {
  level: OwnLevel;
  values: MaintenanceValues;
  inherited: MaintenanceInherited;
  onChange: <K extends MaintenanceSettingKey>(key: K, value: MaintenanceValues[K]) => void;
  /** The macros the printer, or the printers of this model or profile, list. */
  candidates: readonly MacroCandidate[];
  /** What the printer itself has for each action; only a printer's page knows. */
  printerDefaults?: PrinterDefaults;
  /** The printer's, the model's or the profile's name, for "The list is set for Simba". */
  ownerName: string;
}

function BindingRow({
  name,
  value,
  placeholder,
  withParams,
  options,
  onChange,
}: {
  name: string;
  value: Binding | null;
  placeholder: string;
  withParams: boolean;
  options: readonly MacroCandidate[];
  onChange: (value: Binding | null) => void;
}) {
  const { t } = useLingui();
  const [text, setText] = useState(value?.command ?? '');
  const hasParams = value?.tempParam !== undefined || value?.toolParam !== undefined;
  const [open, setOpen] = useState(hasParams);
  const invalid = text !== '' && !NAME.test(text);
  const param = (key: 'tempParam' | 'toolParam', next: string) => {
    if (value === null) return;
    const { [key]: _, ...rest } = value;
    onChange(next === '' ? rest : { ...rest, [key]: next });
  };
  return (
    <li className="flex flex-col gap-3 border-rule border-t pt-4 first:border-t-0 first:pt-0">
      <ComboBox
        label={name}
        value={text}
        mono
        placeholder={placeholder}
        options={options.map((macro) => ({ id: macro.name, label: macro.name }))}
        optionsLabel={t`The printer's macros`}
        errorMessage={invalid ? t`Letters, digits and _ only, as Klipper names a macro.` : null}
        onChange={(next) => {
          setText(next);
          if (next === '') onChange(null);
          else if (NAME.test(next)) onChange({ ...(value ?? {}), command: next });
        }}
      />
      {withParams && (
        <>
          <Button
            variant="quiet"
            className="self-start"
            aria-expanded={open}
            onPress={() => setOpen(!open)}
          >
            {open ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
            <Trans>Macro parameters</Trans>
          </Button>
          {open && (
            <div className="flex flex-wrap gap-4">
              <TextField
                label={t`Temperature parameter`}
                labelSize="small"
                value={value?.tempParam ?? ''}
                isDisabled={value === null}
                placeholder={t`none: the app heats first`}
                onChange={(next) => param('tempParam', next)}
              />
              <TextField
                label={t`Tool parameter`}
                labelSize="small"
                value={value?.toolParam ?? ''}
                isDisabled={value === null}
                placeholder={t`none`}
                onChange={(next) => param('toolParam', next)}
              />
            </div>
          )}
        </>
      )}
    </li>
  );
}

/**
 * The maintenance macros of a printer, a model or a profile (printer control spec 6.1, 7.1, 12.11):
 * which macro each action of the Control tab runs, and which macros people may run there. An empty
 * field and an unset list follow the level above.
 */
export function MaintenanceSettings({
  level,
  values,
  inherited,
  onChange,
  candidates,
  printerDefaults,
  ownerName,
}: MaintenanceSettingsProps) {
  const { t } = useLingui();
  const actions: Array<{ key: BindingKey; name: string; withParams: boolean }> = [
    {
      key: 'loadFilamentMacro',
      name: t({ message: 'Load filament', context: 'a maintenance action' }),
      withParams: true,
    },
    {
      key: 'unloadFilamentMacro',
      name: t({ message: 'Unload filament', context: 'a maintenance action' }),
      withParams: true,
    },
    {
      key: 'levelMacro',
      name: t({ message: 'Level the gantry', context: 'a maintenance action' }),
      withParams: false,
    },
    {
      key: 'screwsTiltMacro',
      name: t({ message: 'Bed screws', context: 'a maintenance action' }),
      withParams: false,
    },
    {
      key: 'bedMeshMacro',
      name: t({ message: 'Bed mesh', context: 'a maintenance action' }),
      withParams: false,
    },
    { key: 'coldPullMacro', name: 'Cold pull', withParams: true },
  ];
  const placeholder = (key: BindingKey): string => {
    const above = inherited[key];
    if (above.value !== null) {
      const command = above.value.command;
      switch (above.from) {
        case 'profile':
          return t`From the profile: ${command}`;
        case 'model':
          return t`From the model: ${command}`;
        default:
          return t`From the farm: ${command}`;
      }
    }
    if (key === 'coldPullMacro') return t`None: the app guides step by step`;
    if (printerDefaults === undefined) return t`What each printer has`;
    const own = printerDefaults[key];
    return own == null ? t`None: the action has no button` : t`What the printer has: ${own}`;
  };

  const ownList = values.allowedMacros;
  const list = ownList ?? inherited.allowedMacros.value;
  const known = new Set(candidates.map((macro) => macro.name.toUpperCase()));
  const missing = list.filter((name) => !known.has(name.toUpperCase()));
  const toggle = (name: string, on: boolean) => {
    const rest = list.filter((entry) => entry.toUpperCase() !== name.toUpperCase());
    onChange('allowedMacros', on ? [...rest, name] : rest);
  };
  const isOn = (name: string) => list.some((entry) => entry.toUpperCase() === name.toUpperCase());
  const from = inherited.allowedMacros.from;
  const whose =
    ownList !== null
      ? level === 'printer'
        ? t`The list is set for ${ownerName} and replaces the model’s.`
        : t`The list is set for ${ownerName}.`
      : from === 'model'
        ? t`It follows the model’s list.`
        : from === 'profile'
          ? t`It follows the profile’s list.`
          : t`It follows the farm’s list, empty unless someone set it.`;

  return (
    <div className="flex max-w-[40rem] flex-col gap-6">
      <ScrewToleranceField
        level={level}
        value={values.screwsToleranceMm}
        inherited={inherited.screwsToleranceMm}
        onChange={(value) => onChange('screwsToleranceMm', value)}
      />
      <ColdPullFields
        level={level}
        values={values}
        inherited={inherited}
        onChange={(key, value) => onChange(key, value)}
      />
      <Section title={t`Macros for actions`}>
        <p className="m-0 max-w-prose text-meta text-muted">
          <Trans>
            Which macro each action on the Control tab runs. An empty field takes the value above,
            and without one what the printer has. The temperature parameter gets the spool’s
            temperature; without it the app heats the nozzle first.
          </Trans>
        </p>
        <InGroupContext.Provider value={true}>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {actions.map((action) => (
              <BindingRow
                key={action.key}
                name={action.name}
                value={values[action.key]}
                placeholder={placeholder(action.key)}
                withParams={action.withParams}
                options={candidates}
                onChange={(value) => onChange(action.key, value)}
              />
            ))}
          </ul>
        </InGroupContext.Provider>
      </Section>
      <Section title={t`Allowed macros`}>
        <p className="m-0 max-w-prose text-meta text-muted">
          <Trans>
            These macros can be run from the Control tab, by people with the permission to run
            macros and never from a kiosk. Internal macros (starting with “_”, PRINT_START, PAUSE
            and the like) are not listed.
          </Trans>{' '}
          {whose}
        </p>
        {candidates.length === 0 && missing.length === 0 ? (
          <p className="m-0 text-muted">
            {level === 'printer' ? (
              <Trans>The printer lists no macros for this, or it cannot be asked now.</Trans>
            ) : (
              <Trans>
                No printer of this kind lists macros for this, or none can be asked now.
              </Trans>
            )}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {candidates.map((macro) => (
              <li key={macro.name}>
                <Checkbox isSelected={isOn(macro.name)} onChange={(on) => toggle(macro.name, on)}>
                  <span className="flex flex-col">
                    <span className="mono">{macro.name}</span>
                    <span className="text-meta text-muted">
                      {macro.description ?? t`No description in Klipper`}
                    </span>
                  </span>
                </Checkbox>
              </li>
            ))}
            {missing.map((name) => (
              <li key={name}>
                <Checkbox isSelected onChange={(on) => toggle(name, on)}>
                  <span className="flex flex-col">
                    <span className="mono text-muted">{name}</span>
                    <span className="text-meta text-muted">
                      {level === 'printer' ? (
                        <Trans>Not on the printer; stays listed until unticked</Trans>
                      ) : (
                        <Trans>No printer of this kind lists it; stays listed until unticked</Trans>
                      )}
                    </span>
                  </span>
                </Checkbox>
              </li>
            ))}
          </ul>
        )}
        {ownList !== null && (
          <Button
            variant="quiet"
            className="self-start"
            onPress={() => onChange('allowedMacros', null)}
          >
            {from === 'profile' ? (
              <Trans>Use the profile’s list again</Trans>
            ) : from === 'model' ? (
              <Trans>Use the model’s list again</Trans>
            ) : (
              <Trans>Use the farm’s list again</Trans>
            )}
          </Button>
        )}
      </Section>
    </div>
  );
}

/** The maintenance macros of a model or a profile, with the macros its printers list. */
export function OwnerMaintenance({
  owner,
  name,
  ...props
}: Omit<MaintenanceSettingsProps, 'candidates' | 'level' | 'ownerName' | 'printerDefaults'> & {
  owner: { kind: 'model' | 'profile'; id: string };
  name: string;
}) {
  const candidates = useCandidatesOf(owner);
  return (
    <MaintenanceSettings {...props} level={owner.kind} candidates={candidates} ownerName={name} />
  );
}
