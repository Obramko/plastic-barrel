/**
 * How much of a target is made and how much prints now, as two stretches of one track: made in the
 * done colour, printing in the busy colour. The numbers always stand beside it in words.
 */
export function SplitBar({
  made,
  printing,
  target,
  label,
}: {
  made: number;
  printing: number;
  target: number;
  /** Read by screen readers, such as "30 made, 10 printing of 66". */
  label: string;
}) {
  const share = (value: number) => (target <= 0 ? 0 : Math.min(100, (value / target) * 100));
  const doneShare = share(made);
  const printingShare = Math.min(100 - doneShare, share(printing));
  return (
    <span
      role="img"
      aria-label={label}
      className="flex h-1.5 w-full overflow-hidden rounded-full bg-field"
    >
      <span className="h-full bg-done" style={{ width: `${doneShare}%` }} />
      <span className="h-full bg-busy" style={{ width: `${printingShare}%` }} />
    </span>
  );
}
