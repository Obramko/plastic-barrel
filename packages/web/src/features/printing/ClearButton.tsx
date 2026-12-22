import {
  type CarbonIconType,
  Checkmark,
  ChevronDown,
  CloseOutline,
  Construction,
  Contrast,
  Repeat,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover, Separator, Text } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { HoldClearDialog } from '../../app/HoldClearDialog.tsx';
import { useHold } from '../../app/hold.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { useFarmStartsNext } from '../farm/ModeMark.tsx';
import {
  preloadClearingDialogs,
  useClearingHost,
  useClearProblem,
  usePlateClearing,
} from './clearing.tsx';
import { type ClearWay, plateRequest } from './queries.ts';
import { landedParts } from './runParts.ts';
import { useWaitingRunList } from './useOpenRuns.ts';

/** What the menu next to "Cleared" offers; the plain press is `good`. */
type Way = ClearWay | 'rejects' | 'repair';

export interface ClearButtonProps {
  printer: PrinterView;
  /** `brass` when clearing is the main action of its place, `plain` when something else leads. */
  variant?: 'brass' | 'plain';
  size?: 'md' | 'lg';
  /** Names the main button for a screen reader where the row must say which printer: "Mark Mittens as cleared". */
  label?: string;
  /** The id of a note that says why the plate should stay, such as the clearing hold's. */
  describedBy?: string;
  /** Reports what the server refused, for the page to show; null clears an earlier one. */
  onProblem?: (problem: string | null) => void;
  /** Called when the clearing hold's question opens and closes. */
  onAsking?: (asking: boolean) => void;
  /** Layout only. */
  className?: string;
}

/**
 * "Cleared" with a menu beside it for what became of the parts (M2c spec 4): all rejected, some
 * rejected (a dialog counts them) and cleared with the print repeated. A plain press clears with
 * every part good; "All rejected" clears first and then asks why (reject reasons spec 3). The menu offers only what applies: nothing for a print that made no parts, no
 * repeat without a plate version, a printer waiting for a check, or the permission to start. A
 * person without `prints.reject` gets only "Some rejected", which gives no numbers.
 * "Repair, all rejected…" sits at the bottom, under a rule, for whoever may reject, after a failed
 * print too: it opens a dialog that sends the printer to repair with the plate (clear-to-repair
 * spec 6.1).
 */
export function ClearButton({
  printer,
  variant = 'brass',
  size = 'md',
  label,
  describedBy,
  onProblem,
  onAsking,
  className = '',
}: ClearButtonProps) {
  const { t } = useLingui();
  const me = useMe().data;
  const hold = useHold();
  const { runs, loaded } = useWaitingRunList();
  const run = runs.get(printer.id);
  const clearing = usePlateClearing();
  const problemText = useClearProblem();
  const host = useClearingHost();
  const [asking, setAsking] = useState<Way | null>(null);
  // The farm starts the next plate itself, so a repeat would only take its place.
  const farmStartsNext = useFarmStartsNext(printer);
  const name = printer.name;

  const questionOpen = asking !== null && hold !== null;
  useEffect(() => {
    if (!questionOpen) setAsking(null);
    onAsking?.(questionOpen);
    return () => onAsking?.(false);
  }, [questionOpen, onAsking]);

  const delivered = run?.outcome === 'complete';
  const hasParts = delivered && landedParts(run).length > 0;
  const canReject = me != null && can(me, 'prints.reject');
  const canRepeat =
    !farmStartsNext &&
    delivered &&
    run.versionId !== null &&
    printer.needsCheck === null &&
    me != null &&
    can(me, 'prints.start');
  const ways: { way: Way; icon: CarbonIconType; name: string; hint: string }[] = [
    ...(hasParts && canReject
      ? [
          {
            way: 'all_rejected' as const,
            icon: CloseOutline,
            name: t`All rejected`,
            hint: t`no part goes on`,
          },
          {
            way: 'rejects' as const,
            icon: Contrast,
            name: t`Some rejected…`,
            hint: t`count them`,
          },
        ]
      : []),
    // Without the permission to count rejects a person can still say some were rejected; the
    // numbers wait for someone who may enter them.
    ...(hasParts && !canReject
      ? [
          {
            way: 'some_rejected' as const,
            icon: Contrast,
            name: t`Some rejected`,
            hint: t`someone counts them later`,
          },
        ]
      : []),
    ...(canRepeat
      ? [
          {
            way: 'repeat' as const,
            icon: Repeat,
            name: t`Cleared, repeat`,
            hint: t`prints again`,
          },
        ]
      : []),
  ];

  const repair = canReject
    ? {
        way: 'repair' as const,
        icon: Construction,
        name: t`Repair, all rejected…`,
        hint: t`${name} leaves work`,
      }
    : null;

  /** Does it; resolves to what the person should read when the server refused, or null. */
  async function perform(way: Way): Promise<string | null> {
    if (way === 'repair') {
      const parts = delivered ? landedParts(run).reduce((sum, [, count]) => sum + count, 0) : 0;
      host.askRepair({ id: printer.id, name }, run, parts);
      return null;
    }
    if (way === 'rejects') {
      if (run !== undefined) host.askRejects({ id: printer.id, name }, run);
      return null;
    }
    const refused = await clearing.clear([plateRequest(printer.id, run, way)]);
    if (refused !== null) return problemText(refused.code, name);
    if (way === 'all_rejected' && run !== undefined) host.askReason({ name }, run);
    return null;
  }

  function go(way: Way) {
    onProblem?.(null);
    if (hold !== null) {
      setAsking(way);
      return;
    }
    void perform(way).then((problem) => onProblem?.(problem));
  }

  const pending = clearing.pending.has(printer.id);
  const split = ways.length > 0 || repair !== null;
  const itemClass =
    'flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 py-2 text-text outline-none data-[focused]:bg-surface-hover';
  // The two halves share one edge: the brass one by a thin rule, the plain one by overlapping borders.
  const edge = variant === 'brass' ? 'border-l border-on-brass/30' : '-ml-px';
  return (
    <div className={`inline-flex items-stretch ${className}`}>
      <Button
        variant={variant}
        size={size}
        isPending={pending}
        // A press before the waiting runs are known would name no run and skip the stale check.
        isDisabled={!loaded}
        onPress={() => go('good')}
        {...(label === undefined ? {} : { 'aria-label': label })}
        {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
        className={`grow ${split ? 'rounded-r-none' : ''}`}
      >
        <Checkmark size={size === 'lg' ? 20 : 16} aria-hidden="true" />
        {t`Cleared`}
      </Button>
      {split && (
        // The menu leads to dialogs that load on first use: opening it starts loading them.
        <MenuTrigger onOpenChange={(open) => open && preloadClearingDialogs()}>
          <Button
            variant={variant}
            size="icon"
            isDisabled={pending || !loaded}
            aria-label={t`More ways to clear ${name}`}
            className={`h-auto rounded-l-none ${edge}`}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </Button>
          <Popover
            placement="bottom end"
            className="surface w-72 max-w-[calc(100vw-2rem)] p-1 shadow-surface"
          >
            <Menu className="outline-none" onAction={(key) => go(String(key) as Way)}>
              {[...ways, ...(repair === null ? [] : [repair])].map(
                ({ way, icon: Icon, name: wayName, hint }) => [
                  ...(way === 'repair' && ways.length > 0
                    ? [<Separator key="rule" className="my-1 border-rule border-t" />]
                    : []),
                  <MenuItem key={way} id={way} textValue={wayName} className={itemClass}>
                    <Icon size={16} aria-hidden="true" className="shrink-0 text-muted" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <Text slot="label" className="font-medium">
                        {wayName}
                      </Text>
                      <Text slot="description" className="text-meta text-muted">
                        {hint}
                      </Text>
                    </span>
                  </MenuItem>,
                ],
              )}
            </Menu>
          </Popover>
        </MenuTrigger>
      )}
      <HoldClearDialog
        hold={hold}
        isOpen={questionOpen}
        onClose={() => setAsking(null)}
        onConfirm={async () => (asking === null ? null : perform(asking))}
      />
    </div>
  );
}
