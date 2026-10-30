import { ChevronDown } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { CSSProperties } from 'react';
import { Button, Disclosure, DisclosurePanel, Heading } from 'react-aria-components';
import { BADGE_LEVELS, type BadgeLevel } from '../../app/badgeLevel.ts';
import { BADGE_COLORS, RING_COLOR } from '../../app/tabIcon.ts';

/** The barrel at tab size with the level's dot over it, placed as `drawBadge` places it (64 units). */
function TabIconPicture({ level }: { level: BadgeLevel }) {
  const dot: CSSProperties | null =
    level === 'quiet'
      ? null
      : {
          left: `${((47 - 14) / 64) * 100}%`,
          top: `${((47 - 14) / 64) * 100}%`,
          width: `${(28 / 64) * 100}%`,
          height: `${(28 / 64) * 100}%`,
          backgroundColor: BADGE_COLORS[level],
          // The ring is 4 of 64 units wide.
          boxShadow: `0 0 0 0.125rem ${RING_COLOR}`,
        };
  return (
    <span aria-hidden="true" className="relative inline-block size-8 shrink-0">
      <img src="/favicon.svg" alt="" className="size-8" />
      {dot !== null && <span className="absolute rounded-full" style={dot} data-dot={level} />}
    </span>
  );
}

/**
 * "What is this icon?": a collapsible block under the tab badge setting that shows the four levels
 * with a small picture of each, what they mean and an example (favicon badge spec 5).
 */
export function TabIconExplainer() {
  const { t } = useLingui();
  const names: Record<BadgeLevel, string> = {
    quiet: t`Nothing to do`,
    canGo: t`Can go`,
    timeToGo: t({ context: 'tab badge', message: 'Time to go' }),
    trouble: t({ context: 'tab badge', message: 'Trouble' }),
  };
  const lines: Record<BadgeLevel, string> = {
    quiet: t`No dot. Nobody has to go yet.`,
    canGo: t`A green dot. You can go to the printers now, but nobody is calling you yet.`,
    timeToGo: t`An orange dot, and “Time to go” in the tab title. It is time to go.`,
    trouble: t`A red dot, and “Trouble” in the title. A printer in service is in error.`,
  };
  return (
    <Disclosure className="group flex max-w-prose flex-col">
      <Heading className="m-0">
        <Button
          slot="trigger"
          className="-ml-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-1 font-medium text-label text-text outline-brass-hi focus-visible:outline-2"
        >
          <ChevronDown
            size={16}
            aria-hidden="true"
            className="-rotate-90 text-muted group-data-[expanded]:rotate-0"
          />
          {t`What is this icon?`}
        </Button>
      </Heading>
      <DisclosurePanel>
        <div className="flex flex-col gap-4 pt-2 pb-1">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {BADGE_LEVELS.map((level) => (
              <li key={level} className="flex items-center gap-3">
                <TabIconPicture level={level} />
                <span className="flex min-w-0 flex-col">
                  <span data-level-name className="font-semibold">
                    {names[level]}
                  </span>
                  <span className="text-meta text-muted">{lines[level]}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="m-0 text-meta text-muted">
            {t`Mittens waits for her plate: the dot is green until it is time, then orange.`}
          </p>
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}
