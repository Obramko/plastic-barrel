import { ArrowRight, CircleDash, View, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { Forecast, useAt, usePlateName, useServedText, useWaitText } from './decisionText.tsx';
import type { Decision } from './queries.ts';

export interface NextPrintPanelProps {
  /** The printer's decision; undefined when the scheduler has none for it. */
  decision: Decision | undefined;
  /** The answer is still on its way. */
  loading: boolean;
  /** The answer could not be read. */
  failed: boolean;
  /** Opens the Print tab, where the decision is explained and another plate can be chosen. */
  onDetails: () => void;
}

/**
 * "Next print" beside the current or last print on a printer's overview: the plate the scheduler
 * decided, the plate it likely gives the printer once its print is cleared, or why it waits. The
 * reasons and the plates it compared are on the Print tab.
 */
export function NextPrintPanel({ decision, loading, failed, onDetails }: NextPrintPanelProps) {
  const { t } = useLingui();
  const served = useServedText();
  const plateName = usePlateName();
  const waitText = useWaitText();
  const at = useAt();

  const details = (
    <Button variant="quiet" onPress={onDetails} className="-mx-4 self-start">
      {t({ message: 'Details', context: 'a link to the printer’s Print tab' })}
      <ArrowRight size={16} aria-hidden="true" />
    </Button>
  );
  const nothing = (
    <p className="m-0 text-muted">{t`The scheduler has nothing planned for this printer.`}</p>
  );

  let body: ReactNode = nothing;
  if (failed) {
    body = (
      <p role="alert" className="m-0 text-muted">
        {t`Could not load the scheduler’s decision.`}
      </p>
    );
  } else if (loading) {
    body = (
      <p role="status" className="m-0 text-muted">
        {t`Loading the scheduler’s decision…`}
      </p>
    );
  } else if (decision?.start != null) {
    const { start, likely } = decision;
    const awaits =
      start.awaitsConfirmation && start.confirmation === null && !likely && decision.mode === 'on';
    body = (
      <div className="flex flex-col gap-3">
        {awaits && (
          <StatusMark
            icon={WarningAlt}
            tone="text-check"
            label={t`Waits for a start confirmation`}
            truncate={false}
          />
        )}
        <div className="flex flex-col gap-0.5">
          {likely && (
            <span className="text-meta text-muted">
              {t({ message: 'Likely', context: 'the plate a printer likely prints next' })}
            </span>
          )}
          <span className="font-semibold">{plateName(start.plate.plateName)}</span>
          {!likely && <span className="text-muted">{served(start.plate)}</span>}
        </div>
        <Forecast plate={start.plate} short={likely} />
        {likely && (
          <p className="m-0 max-w-prose text-muted">
            {t`The scheduler decides when the current plate is cleared; until then the choice can change.`}
          </p>
        )}
        {details}
      </div>
    );
  } else if (decision?.wait != null) {
    const { wait } = decision;
    body = (
      <div className="flex flex-col gap-1.5">
        <p className="m-0 inline-flex flex-wrap items-baseline gap-x-1.5">
          <StatusMark icon={CircleDash} tone="text-muted" label={t`Waits:`} truncate={false} />{' '}
          <span>{waitText(wait)}</span>
        </p>
        {wait.text !== null && <p className="m-0 max-w-prose text-muted">{wait.text}</p>}
        {details}
      </div>
    );
  } else if (decision?.measure != null) {
    const measureFrom = at(decision.measure.at);
    const measureTo = at(decision.measure.endsAt);
    body = (
      <div className="flex flex-col gap-1.5">
        <p className="m-0">{t`Measures its bed from ${measureFrom} to ${measureTo}.`}</p>
        {details}
      </div>
    );
  }

  const aside =
    decision?.mode === 'shadow' ? (
      <StatusMark
        icon={View}
        tone="text-muted"
        label={t`Shadow mode: starts nothing`}
        truncate={false}
      />
    ) : null;

  return (
    <Section title={t`Next print`} aside={aside}>
      {body}
    </Section>
  );
}
