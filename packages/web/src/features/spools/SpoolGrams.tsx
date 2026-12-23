import { DataBase, Scales } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useEffect, useRef, useState } from 'react';
import { Dialog, Popover, Tooltip, TooltipTrigger } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';

/** The grams left on a spool as the farm counts them, and as Spoolman does. */
export interface GramsLeft {
  /** What is really left; null when unknown. */
  remainingG: number | null;
  /** What Spoolman shows; null or left out when there is no other number. */
  spoolmanG?: number | null;
  /** Why the two differ; null or left out when the farm shows Spoolman's number. */
  correction?: {
    printerId: string | null;
    printerName: string | null;
    share: number | null;
  } | null;
}

/** Whether a person sees another number than Spoolman's: a difference below a whole gram is none. */
export function isCorrected(spool: GramsLeft): boolean {
  const { remainingG, spoolmanG, correction } = spool;
  if (correction == null || remainingG === null || spoolmanG == null) return false;
  return Math.round(remainingG) !== Math.round(spoolmanG);
}

/** What a person looks at for one number: the corrected grams, or Spoolman's after a click. */
export interface ShownGrams {
  /** The number to show; null when unknown. */
  grams: number | null;
  /** Whether it is Spoolman's in place of a corrected one. */
  spoolman: boolean;
  toggle: () => void;
}

/** The switch of one number on the page. It lasts as long as the number is shown and is not stored. */
export function useShownGrams(spool: GramsLeft): ShownGrams {
  const [asked, setAsked] = useState(false);
  const spoolman = asked && isCorrected(spool);
  return {
    grams: spoolman ? (spool.spoolmanG ?? null) : spool.remainingG,
    spoolman,
    toggle: () => setAsked(!spoolman),
  };
}

function useSourceText(): (
  spool: GramsLeft,
  printerId: string | undefined,
  spoolman: boolean,
) => string {
  const { t, i18n } = useLingui();
  return (spool, printerId, spoolman) => {
    const left = i18n.number(Math.round(spool.remainingG ?? 0));
    const counted = i18n.number(Math.round(spool.spoolmanG ?? 0));
    const share = spool.correction?.share ?? null;
    const name = spool.correction?.printerName ?? null;
    const here = printerId !== undefined && spool.correction?.printerId === printerId;
    if (share === null || (!here && name === null)) {
      return spoolman
        ? t`Spoolman’s weight. Corrected for the printers it was on: ${left} g.`
        : t`Corrected for the printers it was on. Spoolman has ${counted} g.`;
    }
    if (spoolman) {
      return here
        ? t`Spoolman’s weight. Corrected for this printer: ${left} g.`
        : t`Spoolman’s weight. Corrected for ${name}: ${left} g.`;
    }
    const size = i18n.number(Math.abs(share) * 100, { maximumFractionDigits: 1 });
    // The number and its sign stay on one line.
    const percent = `${size}\u00a0%`;
    if (share < 0) {
      return here
        ? t`Corrected for this printer: it takes ${percent} less plastic than Spoolman counts. Spoolman has ${counted} g.`
        : t`Corrected for ${name}: it takes ${percent} less plastic than Spoolman counts. Spoolman has ${counted} g.`;
    }
    return here
      ? t`Corrected for this printer: it takes ${percent} more plastic than Spoolman counts. Spoolman has ${counted} g.`
      : t`Corrected for ${name}: it takes ${percent} more plastic than Spoolman counts. Spoolman has ${counted} g.`;
  };
}

/** The mark alone, for a number inside a link or a choice, which cannot hold a button. */
export function CorrectedMark({ text }: { text: string }) {
  const { t } = useLingui();
  return (
    <span className="inline-flex shrink-0 self-center align-text-bottom text-muted" title={text}>
      <Scales size={16} aria-hidden="true" />
      <span className="sr-only">{t`Corrected weight`}</span>
    </span>
  );
}

/**
 * Whose the grams beside it are, as an icon (corrected grams design): `Scales` for a number
 * corrected for the printers the spool was on, `DataBase` for Spoolman's. Hovering explains it; a
 * press switches the number and explains the one now shown. Nothing while both are the same.
 */
export function SpoolGramsSource({
  spool,
  printerId,
  shown,
}: {
  spool: GramsLeft;
  /** The printer the page is about, which the explanation calls "this printer". */
  printerId?: string | undefined;
  /** The switch of the number; without it the mark only explains itself through its title. */
  shown?: ShownGrams;
}) {
  const { t } = useLingui();
  const textOf = useSourceText();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  // The popover leaves the page usable, so that the next press reaches the icon and switches back.
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!button.current?.contains(target) && !popup.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  if (!isCorrected(spool)) return null;
  const text = textOf(spool, printerId, shown?.spoolman ?? false);
  if (shown === undefined) return <CorrectedMark text={text} />;
  const label = shown.spoolman ? t`Spoolman’s weight` : t`Corrected weight`;
  const Icon = shown.spoolman ? DataBase : Scales;
  return (
    <>
      <TooltipTrigger delay={300}>
        <Button
          ref={button}
          variant="quiet"
          size="icon"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onPress={() => {
            shown.toggle();
            setOpen(true);
          }}
          // The button keeps its 44 px target without making the line taller.
          className="-my-3 -mx-3.5"
        >
          <Icon size={16} aria-hidden="true" />
        </Button>
        <Tooltip
          offset={4}
          placement="top start"
          className="surface max-w-72 px-3 py-2 text-meta shadow-surface"
        >
          {text}
        </Tooltip>
      </TooltipTrigger>
      <Popover
        ref={popup}
        triggerRef={button}
        isOpen={open}
        onOpenChange={setOpen}
        isNonModal
        placement="top start"
        className="popup w-72 max-w-[calc(100vw-2rem)] p-3 text-meta"
      >
        <Dialog aria-label={label} className="outline-none">
          {text}
        </Dialog>
      </Popover>
    </>
  );
}
