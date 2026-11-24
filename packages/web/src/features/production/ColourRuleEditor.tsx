import { Add, Checkmark, Close, Copy } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Checkbox,
  CheckboxGroup,
  Dialog,
  DialogTrigger,
  FieldError,
  Label,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Slider,
  SliderOutput,
  SliderThumb,
  SliderTrack,
  Text,
} from 'react-aria-components';
import { useApi } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { hexOf, makerAndMaterial, SearchBox, Swatch } from './bits.tsx';
import { FarmColourChooser } from './FarmColourChooser.tsx';
import type { ColourRule, NamedColour, RuleMode } from './queries.ts';
import { spoolmanFilamentsQuery } from './queries.ts';
import { RulePreview } from './RulePreview.tsx';

/** The materials every farm prints; the farm's filament profiles add their own. */
export const BASE_MATERIALS = ['PLA', 'PETG', 'ABS', 'TPU'] as const;
const ANY = '*';
const HEX = /^#?[0-9a-f]{6}$/i;

/**
 * A colour rule while it is edited: `materials` is null for "Any material" and empty while none is
 * chosen yet, which the order cannot be saved with.
 */
export type RuleDraft = Omit<ColourRule, 'materials'> & { materials: string[] | null };

export function newRule(roleId: string): RuleDraft {
  return { roleId, materials: [], mode: 'named', values: [], mixing: false };
}

/** The `#rrggbb` form of what the person typed, or null when it is not a colour. */
export function normalHex(value: string): string | null {
  const trimmed = value.trim();
  if (!HEX.test(trimmed)) return null;
  return `#${trimmed.replace('#', '').toLowerCase()}`;
}

export type RuleProblem = 'material' | 'colour' | 'hex' | 'filament';

/** What keeps a rule from being saved, if anything. */
export function ruleProblem(rule: RuleDraft): RuleProblem | null {
  if (rule.mode !== 'filament' && rule.materials !== null && rule.materials.length === 0) {
    return 'material';
  }
  if (rule.mode === 'named' && rule.values.length === 0) return 'colour';
  if (rule.mode === 'hex' && (rule.values.length === 0 || rule.values.some((v) => !normalHex(v)))) {
    return 'hex';
  }
  if (rule.mode === 'filament' && rule.values.length === 0) return 'filament';
  return null;
}

/** The rule the API takes; the exact-filaments mode stores no materials. */
export function ruleBody(rule: RuleDraft): ColourRule {
  return {
    roleId: rule.roleId,
    materials: rule.mode === 'filament' ? null : rule.materials,
    mode: rule.mode,
    values:
      rule.mode === 'hex' ? rule.values.map((value) => normalHex(value) ?? value) : rule.values,
    mixing: rule.mixing,
  };
}

export interface ColourDistance {
  value: number;
  /** The farm's `colourMatchDeltaE`. */
  farm: number;
  /** Whether the person moved it; only then does the preview send it. */
  touched: boolean;
  onChange: (value: number) => void;
}

export interface ColourRuleEditorProps {
  /** "Laser mouse, body": the part and its colour. */
  title: string;
  rule: RuleDraft;
  onChange: (rule: RuleDraft) => void;
  materials: readonly string[];
  named: readonly NamedColour[];
  distance: ColourDistance;
  orderId: string | undefined;
  /** Shown on the first block when the order has more than one. */
  onCopyToAll?: (() => void) | undefined;
  /** Shows what keeps the rule from being saved, after a save was tried. */
  showProblem: boolean;
  /**
   * Drawn inside a dialog, which is a surface already: no surface of its own, and no tolerance
   * slider, since the tolerance belongs to an order and the farm, not to a queue row.
   */
  plain?: boolean;
}

/**
 * The colour rule of one colour of a part (spec 2.6, decision 8): the materials it needs, how it
 * picks filaments, the values, mixing, and a live preview of what it accepts.
 */
export function ColourRuleEditor({
  title,
  rule,
  onChange,
  materials,
  named,
  distance,
  orderId,
  onCopyToAll,
  showProblem,
  plain = false,
}: ColourRuleEditorProps) {
  const { t } = useLingui();
  const problem = ruleProblem(rule);
  const modes: { id: RuleMode; label: string; hint: string }[] = [
    { id: 'any', label: t`Any filament`, hint: t`Every filament is accepted.` },
    { id: 'named', label: t`Named colours`, hint: t`The farm’s colour words. The default.` },
    {
      id: 'hex',
      label: t`Close to a colour`,
      hint: t`Filaments whose colour is within a tolerance of a hex value.`,
    },
    { id: 'filament', label: t`Exact filaments`, hint: t`Only the Spoolman filaments you tick.` },
  ];
  const problemText: Record<RuleProblem, string> = {
    material: t`Choose at least one material, or Any material.`,
    colour: t`Add at least one colour.`,
    hex: t`Choose a colour.`,
    filament: t`Add at least one filament.`,
  };

  return (
    <section
      aria-label={title}
      className={
        plain
          ? 'flex flex-col gap-4'
          : 'flex flex-col gap-4 rounded-surface border border-rule bg-surface p-4'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="m-0 font-semibold text-label">{title}</h3>
        {onCopyToAll !== undefined && (
          <Button onPress={onCopyToAll}>
            <Copy size={16} aria-hidden="true" />
            <Trans>Copy to all parts</Trans>
          </Button>
        )}
      </div>
      {rule.mode === 'filament' ? (
        <p className="m-0 text-meta text-muted">
          <Trans>With exact filaments the material is theirs.</Trans>
        </p>
      ) : (
        <MaterialChips
          materials={materials}
          value={rule.materials}
          onChange={(next) => onChange({ ...rule, materials: next })}
          error={showProblem && problem === 'material' ? problemText.material : null}
        />
      )}
      <SegmentedControl
        label={t`Which filaments`}
        labelHidden
        options={modes.map(({ id, label }) => ({ id, label }))}
        value={rule.mode}
        onChange={(mode) => onChange({ ...rule, mode, values: [] })}
        description={modes.find((mode) => mode.id === rule.mode)?.hint ?? ''}
      />
      {rule.mode === 'named' && (
        <NamedValues
          named={named}
          values={rule.values}
          onChange={(values) => onChange({ ...rule, values })}
        />
      )}
      {rule.mode === 'hex' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <FarmColourChooser
            label={t`Colour`}
            value={normalHex(rule.values[0] ?? '')}
            onChange={(hex) => onChange({ ...rule, values: hex === null ? [] : [hex] })}
            labelSize="small"
          />
          {!plain && <DistanceSlider distance={distance} />}
        </div>
      )}
      {rule.mode === 'filament' && (
        <FilamentValues values={rule.values} onChange={(values) => onChange({ ...rule, values })} />
      )}
      {showProblem && problem !== null && problem !== 'material' && (
        <p role="alert" className="m-0 text-err text-meta">
          {problemText[problem]}
        </p>
      )}
      <RulePreview
        rule={problem === null ? ruleBody(rule) : null}
        deltaE={rule.mode === 'hex' && distance.touched ? distance.value : undefined}
        orderId={orderId}
        named={named}
      />
      <div className="flex flex-col gap-1">
        <Switch isSelected={rule.mixing} onChange={(mixing) => onChange({ ...rule, mixing })}>
          <Trans>Allow mixing colours during a print</Trans>
        </Switch>
        <p className="m-0 text-meta text-muted">
          {rule.mixing
            ? rule.mode === 'any'
              ? t`A print may continue on any filament when a spool runs out.`
              : t`A print may continue on another accepted colour when a spool runs out. Parts that come out mixed are kept as mixed.`
            : t`Each accepted colour is its own group: a black print may move to another black filament when a spool runs out, but not to grey.`}
        </p>
      </div>
    </section>
  );
}

const CHIP =
  'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-rule px-3 text-text outline-brass-hi data-[selected]:border-brass/60 data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1';

/** Materials as chips: several at once, or "Any material", which clears the others. */
function MaterialChips({
  materials,
  value,
  onChange,
  error,
}: {
  materials: readonly string[];
  value: string[] | null;
  onChange: (value: string[] | null) => void;
  error: string | null;
}) {
  const { t } = useLingui();
  const selected = value === null ? [ANY] : value;
  return (
    <CheckboxGroup
      value={selected}
      onChange={(next) => {
        if (next.includes(ANY) && value !== null) onChange(null);
        else onChange(next.filter((material) => material !== ANY));
      }}
      isInvalid={error !== null}
      className="flex flex-col gap-2"
    >
      <Label className="font-medium">
        <Trans>Material</Trans>
      </Label>
      <div className="flex flex-wrap gap-2">
        {[...materials, ANY].map((material) => (
          <Checkbox key={material} value={material} className={CHIP}>
            {({ isSelected }) => (
              <>
                {isSelected && <Checkmark size={16} aria-hidden="true" />}
                {material === ANY ? t`Any material` : material}
              </>
            )}
          </Checkbox>
        ))}
      </div>
      <Text slot="description" className="text-meta text-muted">
        <Trans>
          Only plates sliced for this material, and only spools of it, are used. Required.
        </Trans>
      </Text>
      <FieldError className="text-err text-meta">{error}</FieldError>
    </CheckboxGroup>
  );
}

/** A value of a rule as a chip with a button that removes it. */
function ValueChip({
  label,
  detail,
  hexes,
  onRemove,
}: {
  label: string;
  /** A quieter line beside the label, such as a filament's maker and material. */
  detail?: string | undefined;
  hexes: string[];
  onRemove: () => void;
}) {
  const { t } = useLingui();
  return (
    <li className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-rule pl-3">
      <Swatch hexes={hexes} />
      {label}
      {detail !== undefined && <span className="text-meta text-muted">{detail}</span>}
      <Button
        variant="quiet"
        size="icon"
        aria-label={t`Remove ${label}`}
        onPress={onRemove}
        className="rounded-full"
      >
        <Close size={16} aria-hidden="true" />
      </Button>
    </li>
  );
}

function NamedValues({
  named,
  values,
  onChange,
}: {
  named: readonly NamedColour[];
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const { t } = useLingui();
  const left = named.filter((colour) => !values.includes(colour.id));
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 font-medium">
        <Trans>Accepted colours</Trans>
      </p>
      <ul aria-label={t`Accepted colours`} className="m-0 flex list-none flex-wrap gap-2 p-0">
        {values.map((id) => {
          const colour = named.find((candidate) => candidate.id === id);
          const hex = hexOf(colour?.hex ?? null);
          return (
            <ValueChip
              key={id}
              label={colour?.name ?? '?'}
              hexes={hex === null ? [] : [hex]}
              onRemove={() => onChange(values.filter((value) => value !== id))}
            />
          );
        })}
        <li>
          <MenuTrigger>
            <Button variant="quiet" isDisabled={left.length === 0}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add a colour</Trans>
            </Button>
            <Popover
              placement="bottom start"
              className="surface max-h-80 w-64 max-w-[calc(100vw-2rem)] overflow-y-auto p-1 shadow-surface"
            >
              <Menu className="outline-none" onAction={(key) => onChange([...values, String(key)])}>
                {left.map((colour) => {
                  const hex = hexOf(colour.hex);
                  return (
                    <MenuItem
                      key={colour.id}
                      id={colour.id}
                      textValue={colour.name}
                      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover"
                    >
                      <Swatch hexes={hex === null ? [] : [hex]} />
                      {colour.name}
                    </MenuItem>
                  );
                })}
              </Menu>
            </Popover>
          </MenuTrigger>
        </li>
      </ul>
    </div>
  );
}

/** Spoolman filaments by id, picked from a searched list. */
function FilamentValues({
  values,
  onChange,
}: {
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const [search, setSearch] = useState('');
  const all = useQuery(spoolmanFilamentsQuery(api));
  const found = useQuery(spoolmanFilamentsQuery(api, { search: search.trim() }));
  const byId = (id: string) => all.data?.filaments.find((filament) => filament.id === id);
  const offered = (found.data?.filaments ?? []).filter((filament) => !values.includes(filament.id));
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 font-medium">
        <Trans>Accepted filaments</Trans>
      </p>
      <ul aria-label={t`Accepted filaments`} className="m-0 flex list-none flex-wrap gap-2 p-0">
        {values.map((id) => {
          const filament = byId(id);
          const hex = hexOf(filament?.colourHex ?? null);
          return (
            <ValueChip
              key={id}
              label={filament?.name ?? `#${id}`}
              detail={filament === undefined ? undefined : makerAndMaterial(filament)}
              hexes={hex === null ? [] : [hex]}
              onRemove={() => onChange(values.filter((value) => value !== id))}
            />
          );
        })}
        <li>
          <DialogTrigger>
            <Button variant="quiet">
              <Add size={16} aria-hidden="true" />
              <Trans>Add a filament</Trans>
            </Button>
            <Popover
              placement="bottom start"
              className="surface w-96 max-w-[calc(100vw-2rem)] p-2 shadow-surface"
            >
              <Dialog aria-label={t`Add a filament`} className="flex flex-col gap-2 outline-none">
                <SearchBox
                  label={t`Search Spoolman filaments`}
                  value={search}
                  onChange={setSearch}
                />
                <ul className="m-0 flex max-h-72 list-none flex-col overflow-y-auto p-0">
                  {offered.map((filament) => {
                    const hex = hexOf(filament.colourHex);
                    return (
                      <li key={filament.id}>
                        <Button
                          variant="quiet"
                          className="w-full justify-start text-text"
                          onPress={() => onChange([...values, filament.id])}
                        >
                          <Swatch hexes={hex === null ? [] : [hex]} />
                          <span className="truncate">{filament.name}</span>
                          <span className="ml-auto shrink-0 text-meta text-muted">
                            {makerAndMaterial(filament)}
                          </span>
                        </Button>
                      </li>
                    );
                  })}
                  {found.data !== undefined && offered.length === 0 && (
                    <li className="px-3 py-2 text-muted">
                      <Trans>No filament matches the search.</Trans>
                    </li>
                  )}
                </ul>
              </Dialog>
            </Popover>
          </DialogTrigger>
        </li>
      </ul>
    </div>
  );
}

/** How close a filament must be to the hex value, as a colour distance (ΔE). */
function DistanceSlider({ distance }: { distance: ColourDistance }) {
  const farm = distance.farm;
  return (
    <Slider
      minValue={1}
      maxValue={30}
      step={1}
      value={distance.value}
      onChange={(next) => distance.onChange(Array.isArray(next) ? (next[0] ?? farm) : next)}
      className="flex flex-col gap-1"
    >
      <div className="flex items-baseline gap-2">
        <Label className="font-medium">
          <Trans>How close</Trans>
        </Label>
        <SliderOutput className="mono text-brass-hi">
          {({ state }) => `ΔE ${state.values[0]}`}
        </SliderOutput>
      </div>
      <SliderTrack className="relative h-11 w-full">
        {({ state }) => (
          <>
            <div className="absolute top-5 h-1 w-full rounded-full border border-rule bg-field" />
            <div
              className="absolute top-5 h-1 rounded-full bg-brass"
              style={{ width: `${state.getThumbPercent(0) * 100}%` }}
            />
            <SliderThumb className="top-3 size-5 rounded-full border-2 border-ground bg-brass-hi outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2" />
          </>
        )}
      </SliderTrack>
      <p className="m-0 text-meta text-muted">
        <Trans>
          1 is barely visible, 10 is a clearly different shade. The farm’s value is {farm}.
        </Trans>{' '}
        {distance.value !== farm && (
          <Button
            variant="quiet"
            className="min-h-0 px-0 align-baseline text-brass-hi"
            onPress={() => distance.onChange(farm)}
          >
            <Trans>Back to {farm}</Trans>
          </Button>
        )}
      </p>
    </Slider>
  );
}
