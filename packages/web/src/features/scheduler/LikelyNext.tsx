import { Trans } from '@lingui/react/macro';
import { useAt, usePlateName } from './decisionText.tsx';
import { decisionOf, useSchedulerDecisions } from './queries.ts';

/**
 * "then likely Scratching post base until 08:20" under a printer the next visit clears: the plate the
 * scheduler expects to give it after the clear, or the one it decided once the printer is free.
 * Nothing when it expects none. Marked as likely, never as a promise.
 */
export function LikelyNext({ printerId }: { printerId: string }) {
  const plateName = usePlateName();
  const at = useAt();
  const decision = decisionOf(useSchedulerDecisions().data, printerId);
  if (decision?.mode !== 'on' || decision.start == null) return null;
  const { plate } = decision.start;
  const name = plateName(plate.plateName);
  const until = at(plate.endsAt);
  return (
    <span className="col-span-full -mt-1 text-meta text-muted desk:mt-0.5">
      <Trans>
        then likely <span className="text-text">{name}</span> until{' '}
        <span className="mono">{until}</span>
      </Trans>
    </span>
  );
}
