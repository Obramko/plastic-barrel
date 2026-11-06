import { ChevronLeft, ChevronRight } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';

export interface WalkMoves {
  previous: PrinterView;
  next: PrinterView;
  onPrevious: () => void;
  onNext: () => void;
}

interface MoveProps {
  printer: PrinterView;
  direction: 'previous' | 'next';
  onPress: () => void;
}

/** The button's accessible name; the printer page's links read the same. */
function useMoveLabel({ printer, direction }: Pick<MoveProps, 'printer' | 'direction'>): string {
  const { t } = useLingui();
  const { name } = printer;
  return direction === 'previous' ? t`Previous printer: ${name}` : t`Next printer: ${name}`;
}

/** A tall quiet strip beside the camera: the whole strip is the target. */
export function BesideButton({ printer, direction, onPress }: MoveProps) {
  const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
  return (
    <Button
      variant="quiet"
      onPress={onPress}
      aria-label={useMoveLabel({ printer, direction })}
      className="flex h-full w-20 flex-col items-center justify-center gap-1 self-stretch rounded-control text-center hover:bg-surface-hover"
    >
      <Icon size={24} aria-hidden="true" />
      <span className="max-w-18 truncate text-meta">{printer.name}</span>
    </Button>
  );
}

/** A button with the neighbour's name in a row of two. */
function RowButton({ printer, direction, onPress, size }: MoveProps & { size: 'md' | 'lg' }) {
  const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
  const icon = <Icon size={16} aria-hidden="true" className="shrink-0" />;
  const name = <span className="min-w-0 truncate">{printer.name}</span>;
  return (
    <Button
      variant="plain"
      size={size}
      onPress={onPress}
      aria-label={useMoveLabel({ printer, direction })}
      className="min-w-0"
    >
      {direction === 'previous' ? icon : name}
      {direction === 'previous' ? name : icon}
    </Button>
  );
}

/** The row above or below the picture on a computer. */
export function ButtonRow({ previous, next, onPrevious, onNext }: WalkMoves) {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Other printers`} className="flex justify-between gap-4">
      <RowButton printer={previous} direction="previous" onPress={onPrevious} size="md" />
      <RowButton printer={next} direction="next" onPress={onNext} size="md" />
    </nav>
  );
}

/** The bar on a phone: over the body, or at the bottom in reach of a thumb. */
export function PhoneButtons({
  previous,
  next,
  onPrevious,
  onNext,
  place,
}: WalkMoves & { place: 'above' | 'below' }) {
  const { t } = useLingui();
  return (
    <nav
      aria-label={t`Other printers`}
      className={`grid shrink-0 grid-cols-2 gap-2 bg-chrome px-4 pt-2 ${
        place === 'below'
          ? 'pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[inset_0_1px_0_var(--color-rule)]'
          : 'pb-2'
      }`}
    >
      <RowButton printer={previous} direction="previous" onPress={onPrevious} size="lg" />
      <RowButton printer={next} direction="next" onPress={onNext} size="lg" />
    </nav>
  );
}

function OverlayButton({ printer, direction, onPress }: MoveProps) {
  const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
  return (
    <Button
      variant="plain"
      size="icon"
      onPress={onPress}
      aria-label={useMoveLabel({ printer, direction })}
      className={`absolute top-1/2 -translate-y-1/2 bg-chrome/80 ${direction === 'previous' ? 'left-2' : 'right-2'}`}
    >
      <Icon size={20} aria-hidden="true" />
    </Button>
  );
}

/** On a phone with the buttons beside the camera: they lie over the picture's edges. */
export function OverlayButtons({ previous, next, onPrevious, onNext }: WalkMoves) {
  return (
    <>
      <OverlayButton printer={previous} direction="previous" onPress={onPrevious} />
      <OverlayButton printer={next} direction="next" onPress={onNext} />
    </>
  );
}
