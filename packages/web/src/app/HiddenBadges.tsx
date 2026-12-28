import { Fragment } from 'react';
import { flatItems, type NavItem } from './navItems.tsx';

/**
 * One dot for the badges of pages that a closed menu hides, such as a folded group's: counts of
 * different things do not add up, so their dots lie on one another, and a screen reader hears each
 * badge's words. Every badge a page has shows here by itself; nothing shows while all are empty.
 */
export function HiddenBadges({ items, className = '' }: { items: NavItem[]; className?: string }) {
  return (
    <span className={`grid ${className}`}>
      {flatItems(items).map((item) => (
        <Fragment key={item.to}>{item.badge?.('dot')}</Fragment>
      ))}
    </span>
  );
}
