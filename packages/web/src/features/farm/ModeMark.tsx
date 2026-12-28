import { Automatic, Tools } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import {
  needsLinks,
  useConfirmationFix,
  useConfirmationShort,
  useNothingWhy,
} from '../scheduler/decisionText.tsx';
import { LinkFilamentsLink } from '../scheduler/LinkFilamentsGroup.tsx';
import {
  type Decision,
  type SchedulerModeState,
  useSchedulerMode,
  useSchedulerNext,
} from '../scheduler/queries.ts';

/**
 * Who starts a printer's next print. The farm: `farm`, or `farm_later` once a queue's conditions
 * let it, which time does by itself. A person: `confirm` a start that waits for one, `nothing` when
 * the queues give the printer nothing, `empty` when nothing is loaded (untracked filament design
 * 6.2), `manual`, or `off` while auto starts are off.
 */
export type Starter = 'farm' | 'farm_later' | 'confirm' | 'nothing' | 'empty' | 'manual' | 'off';

/**
 * Who starts a printer's next print, from the switch of auto starts, the printer's mode and what
 * the schedulers would start on it next (`GET /api/scheduler/next`, the tiles' "Next"). Null for a
 * printer out of service, which starts nothing, and while the answer is not known yet.
 */
export function nextStarter(
  scheduler: SchedulerModeState['mode'] | undefined,
  printer: PrinterView['mode'],
  next: Decision | undefined,
  nextKnown: boolean,
  empty = false,
): Starter | null {
  if (scheduler === undefined || printer === 'out_of_service') return null;
  if (printer === 'manual') return 'manual';
  if (scheduler === 'off') return 'off';
  if (empty) return 'empty';
  if (!nextKnown) return null;
  // A free printer the schedulers have not decided for yet: they decide once it is ready.
  if (next === undefined) return 'farm';
  if (next.start !== null) return next.start.awaitsConfirmation.length > 0 ? 'confirm' : 'farm';
  // A cleared printer waiting for the rest of its visit chooses within minutes (spec 7.3a).
  if (next.nothing?.why === 'together') return 'farm';
  return next.nothing?.why === 'conditions' ? 'farm_later' : 'nothing';
}

/**
 * Whether the farm itself starts this printer's next print, now or once a queue's conditions allow:
 * exactly when its name shows the `Automatic` mark. "Cleared, repeat" hides then (clear-to-repair
 * spec 10). False while that is not known yet.
 */
export function useFarmStartsNext(printer: PrinterView): boolean {
  const scheduler = useSchedulerMode().data?.mode;
  const answer = useSchedulerNext().data;
  const next = answer?.find((decision) => decision.printerId === printer.id);
  const starter = nextStarter(
    scheduler,
    printer.mode,
    next,
    answer !== undefined,
    printer.empty != null,
  );
  return starter === 'farm' || starter === 'farm_later';
}

/**
 * Who starts the printer's next print, and the words that say it with the player's reason; `links`
 * when linking filaments to the plate's profile is what the start needs.
 */
function useStarter(
  printer: PrinterView,
): { starter: Starter; words: string; links: boolean } | null {
  const { t } = useLingui();
  const nothingWhy = useNothingWhy();
  const confirmShort = useConfirmationShort();
  const confirmFix = useConfirmationFix();
  const scheduler = useSchedulerMode().data?.mode;
  const answer = useSchedulerNext().data;
  const next = answer?.find((decision) => decision.printerId === printer.id);
  const starter = nextStarter(
    scheduler,
    printer.mode,
    next,
    answer !== undefined,
    printer.empty != null,
  );
  if (starter === null) return null;
  const start = next?.start ?? null;
  const words: Record<Starter, () => string> = {
    farm: () => t`Auto: the farm starts the next print here by itself`,
    farm_later: () => t`Auto: the farm starts the next print here once a queue’s conditions allow`,
    confirm: () => {
      const reason = start === null ? '' : confirmShort(start);
      const fix = start === null ? null : confirmFix(start);
      const why = t`A person confirms the next start here: ${reason}`;
      return fix === null ? why : `${why}. ${fix}`;
    },
    // The player's reason is a sentence of its own, shared with the printer page's panel.
    nothing: () =>
      `${t`A person starts the next print here.`} ${next === undefined ? '' : nothingWhy(next)}`,
    empty: () =>
      `${t`A person starts the next print here.`} ${t`${printer.name} is empty: choose a spool or say what is loaded.`}`,
    manual: () => t`Manual: a person starts the prints here`,
    off: () => t`Auto starts are off: a person starts the prints here`,
  };
  const links = starter === 'confirm' && start !== null && needsLinks(start);
  return { starter, words: words[starter](), links };
}

/** The farm's mark in `done`, a person's in `check` (the owner's colours, 16 November). */
function looks(starter: Starter) {
  return starter === 'farm' || starter === 'farm_later'
    ? { icon: Automatic, tone: 'text-done' }
    : { icon: Tools, tone: 'text-check' };
}

export interface ModeMarkProps {
  printer: PrinterView;
  size?: 14 | 16;
  /** Layout only, such as lifting the mark above a row's link. */
  className?: string;
}

/**
 * A small mark at the end of a printer's name line that says who starts its next print (scheduler
 * switch spec 6). It has no room for a word, so its words, with the player's reason, are its title
 * and its text for screen readers. None while auto starts are off, which the farm page's switch says
 * for every printer, and none for a printer out of service, whose tile says so (spec 6.1).
 */
export function ModeMark({ printer, size = 16, className = '' }: ModeMarkProps) {
  const scheduler = useSchedulerMode().data?.mode;
  const said = useStarter(printer);
  if (said === null || scheduler === 'off') return null;
  const { icon: Icon, tone } = looks(said.starter);
  return (
    <span title={said.words} className={`inline-flex shrink-0 items-center ${tone} ${className}`}>
      <Icon size={size} aria-hidden="true" />
      <span className="sr-only">{said.words}</span>
    </span>
  );
}

/**
 * The same answer in words under the printer page's mode, where there is room for them, the switch
 * of auto starts included, since the printer page does not show it. A start that waits for links has
 * the way to them, for a person who may link filaments.
 */
export function NextStarterLine({ printer }: { printer: PrinterView }) {
  const said = useStarter(printer);
  if (said === null) return null;
  const { icon: Icon, tone } = looks(said.starter);
  return (
    <div className="flex max-w-full items-start gap-1.5 text-meta text-muted desk:max-w-sm">
      <Icon size={14} aria-hidden="true" className={`mt-0.5 shrink-0 ${tone}`} />
      <div className="flex min-w-0 flex-col items-start">
        <p className="m-0">{said.words}</p>
        {said.links && <LinkFilamentsLink />}
      </div>
    </div>
  );
}
