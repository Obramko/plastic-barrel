/** Beyond this a count badge says "99+"; the text for screen readers still gives the whole count. */
const SHOWN_MAX = 99;

export interface CountBadgeProps {
  count: number;
  /** What the count means, said after the link's name: "Notifications, 3 unread". */
  text: string;
  /**
   * `side` sits at the end of a sidebar link, `corner` on the icon of a bottom-bar link. `dot` stands
   * for a page a closed menu hides and has no number (`HiddenBadges`).
   */
  placement: 'side' | 'corner' | 'dot';
}

/** A count on a navigation link, such as unread notifications; nothing when the count is zero. */
export function CountBadge({ count, text, placement }: CountBadgeProps) {
  if (count === 0) return null;
  if (placement === 'dot') {
    return (
      <>
        <span
          aria-hidden="true"
          className="col-start-1 row-start-1 size-2.5 rounded-full bg-check"
        />
        <span className="sr-only">, {text}</span>
      </>
    );
  }
  const position =
    placement === 'side'
      ? 'h-5 min-w-[22px] px-1.5 text-meta'
      : 'absolute top-1.5 left-[calc(50%+6px)] h-[18px] min-w-[18px] px-[5px] text-meta';
  return (
    <>
      <span
        aria-hidden="true"
        className={`mono inline-flex items-center justify-center rounded-full bg-check font-medium text-on-check ${position}`}
      >
        {count > SHOWN_MAX ? `${SHOWN_MAX}+` : count}
      </span>
      <span className="sr-only">, {text}</span>
    </>
  );
}
