import { useLingui } from '@lingui/react/macro';
import type { ComponentType } from 'react';
import { Dialog, DialogTrigger, Popover, Tooltip, TooltipTrigger } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { STALE_LOOK, useIsStale } from '../../app/LastKnown.tsx';
import { Button } from '../../ui/Button.tsx';
import {
  type DrawnIconProps,
  SpoolEmptyIcon,
  SpoolLoadedIcon,
  SpoolNeededIcon,
  SpoolOffIcon,
  SpoolUnknownIcon,
} from '../../ui/heaterIcons.tsx';
import { useLackingHeads } from '../scheduler/queries.ts';
import {
  FILAMENT_STATE_ORDER,
  type FilamentSign,
  type FilamentState,
  filamentSigns,
} from './filamentSigns.ts';

const LOOKS: Record<FilamentState, { icon: ComponentType<DrawnIconProps>; tone: string }> = {
  loaded: { icon: SpoolLoadedIcon, tone: 'text-done' },
  empty: { icon: SpoolEmptyIcon, tone: 'text-muted' },
  needed: { icon: SpoolNeededIcon, tone: 'text-check' },
  stuck: { icon: SpoolNeededIcon, tone: 'text-check' },
  still: { icon: SpoolUnknownIcon, tone: 'text-faint' },
  off: { icon: SpoolOffIcon, tone: 'text-faint' },
  unknown: { icon: SpoolUnknownIcon, tone: 'text-faint' },
};

/** In rem, so a kiosk's size scales the mark with the name it stands beside. */
const SIZES = { sm: 'size-4', md: 'size-5', lg: 'size-7' } as const;

/** What each state of the filament sensors is called. */
function useStateWords(): (state: FilamentState) => string {
  const { t } = useLingui();
  return (state) =>
    ({
      loaded: () => t`Filament present`,
      empty: () => t`No filament`,
      needed: () => t`No filament, load some to print`,
      stuck: () => t`Filament not moving`,
      still: () => t`Filament not moving, nothing prints`,
      off: () => t`Filament sensor off in Klipper`,
      unknown: () => t`Filament unknown, the printer does not answer`,
    })[state]();
}

/** The signs of a printer's filament sensors, an empty head being needed where the player waits for it. */
export function useFilamentSigns(): (printer: PrinterView) => FilamentSign[] {
  const lacking = useLackingHeads();
  return (printer) => filamentSigns(printer, lacking.get(printer.id));
}

/** Which head a sign is about, on a printer with several; null where there is nothing to tell apart. */
function useHeadWords(): (printer: PrinterView, sign: FilamentSign) => string | null {
  const { t } = useLingui();
  return (printer, { tool }) => {
    if ((printer.tools ?? []).length < 2) return null;
    return tool === null ? t`Whole printer` : `T${tool}`;
  };
}

/**
 * The signs in words, "T0: Filament present; T1: No filament", for the description of a link that
 * holds the mark; null for a printer without sensors.
 */
export function useFilamentWords(): (printer: PrinterView) => string | null {
  const signsOf = useFilamentSigns();
  const say = useSignWords();
  return (printer) => {
    const signs = signsOf(printer);
    return signs.length === 0 ? null : say(printer, signs);
  };
}

function useSignWords(): (printer: PrinterView, signs: readonly FilamentSign[]) => string {
  const words = useStateWords();
  const headOf = useHeadWords();
  return (printer, signs) =>
    signs
      .map((sign) => {
        const head = headOf(printer, sign);
        return head === null ? words(sign.state) : `${head}: ${words(sign.state)}`;
      })
      .join('; ');
}

/** Where the line of a printer's name (`@container/name`) has no room for the name and every head. */
const NARROW_NAME = '@max-[13rem]/name:hidden';

/** The sign that stands for all of them: the first a person has to see to. */
function worstOf(signs: readonly FilamentSign[]): FilamentSign | undefined {
  const rank = ({ state }: FilamentSign) => FILAMENT_STATE_ORDER.indexOf(state);
  return [...signs].sort((a, b) => rank(a) - rank(b))[0];
}

function Signs({
  signs,
  size,
  heads = 'all',
}: {
  signs: readonly FilamentSign[];
  size: keyof typeof SIZES;
  heads?: 'all' | 'fold' | 'worst';
}) {
  const worst = worstOf(signs);
  const alike = signs.length > 1 && signs.every(({ state }) => state === worst?.state);
  const shown = signs.filter((sign) => heads !== 'worst' || sign === worst);
  return shown.map((sign) => {
    const { tool, state } = sign;
    const { icon: Icon, tone } = LOOKS[state];
    const fold = heads === 'fold' && sign !== worst ? NARROW_NAME : '';
    // One sign for heads that are all alike is about every one of them.
    const foldHead = heads === 'fold' && alike ? NARROW_NAME : '';
    return (
      <span
        key={tool ?? 'printer'}
        data-filament={state}
        className={`inline-flex shrink-0 items-center gap-1 ${tone} ${fold}`}
      >
        {tool !== null && !(heads === 'worst' && alike) && (
          <span
            aria-hidden="true"
            className={`mono text-muted ${foldHead} ${size === 'lg' ? 'text-label' : 'text-meta'}`}
          >
            {`T${tool}`}
          </span>
        )}
        <Icon className={SIZES[size]} />
      </span>
    );
  });
}

export interface FilamentMarkProps {
  printer: PrinterView;
  /** The sign of this head's own sensors only. */
  tool?: number;
  /**
   * Which heads of a printer with several to show: every one, the `worst` alone, or `fold`, which
   * goes from the first to the second while the `@container/name` around it is narrow. The words
   * always name every head.
   */
  heads?: 'all' | 'fold' | 'worst';
  size?: keyof typeof SIZES;
  /** Layout only, such as lifting the mark above a row's link. */
  className?: string;
}

/**
 * What a printer's filament sensors see, as a spool in the colour and the shape of the state, with
 * the head beside it when a sensor watches one. It has no room for a word, so its words are its title
 * and its text for screen readers. Nothing for a printer without a sensor. It holds no control, so it
 * fits inside a link; `FilamentMarkButton` explains itself on a tap.
 */
export function FilamentMark({
  printer,
  tool,
  heads = 'all',
  size = 'md',
  className = '',
}: FilamentMarkProps) {
  const all = useFilamentSigns()(printer);
  const say = useSignWords();
  const signs = tool === undefined ? all : all.filter((sign) => sign.tool === tool);
  if (signs.length === 0) return null;
  const words = say(printer, signs);
  return (
    <span title={words} className={`inline-flex shrink-0 items-center gap-2 ${className}`}>
      <Signs signs={signs} size={size} heads={heads} />
      <span className="sr-only">{words}</span>
    </span>
  );
}

/**
 * The mark beside a printer's name at the top of its page. Hovering says its words; a tap lists every
 * head with its state and the sensors that say it, by the printer's own names.
 */
export function FilamentMarkButton({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const signs = useFilamentSigns()(printer);
  const say = useSignWords();
  const words = useStateWords();
  const headOf = useHeadWords();
  const stale = useIsStale();
  if (signs.length === 0) return null;
  const label = say(printer, signs);
  return (
    <DialogTrigger>
      <TooltipTrigger delay={300}>
        <Button
          variant="quiet"
          aria-label={label}
          className={`-mx-2 min-w-11 shrink-0 gap-3 px-2 ${stale ? STALE_LOOK : ''}`}
        >
          <Signs signs={signs} size="lg" />
        </Button>
        <Tooltip offset={4} className="surface max-w-72 px-3 py-2 text-meta shadow-surface">
          {label}
        </Tooltip>
      </TooltipTrigger>
      <Popover placement="bottom" className="popup max-w-[calc(100vw-2rem)] p-4 text-body">
        <Dialog
          aria-label={signs.length === 1 ? t`Filament sensor` : t`Filament sensors`}
          className="outline-none"
        >
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {signs.map((sign) => {
              const { icon: Icon, tone } = LOOKS[sign.state];
              const head = headOf(printer, sign);
              return (
                <li key={sign.tool ?? 'printer'} className="flex items-start gap-2">
                  <Icon className={`size-5 shrink-0 ${tone}`} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap gap-x-2">
                      {head !== null && (
                        <span className={`text-muted ${sign.tool === null ? '' : 'mono'}`}>
                          {head}
                        </span>
                      )}
                      <span className={`font-medium ${tone}`}>{words(sign.state)}</span>
                    </span>
                    <span className="text-meta text-muted [overflow-wrap:anywhere]">
                      {sign.sensors.map(({ name }) => name).join(', ')}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
