import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { useAiFailureText } from '../settings/aiFailureText.ts';

/** The AI's guess for some objects of a file. */
export type PartHint =
  paths['/api/uploads/{id}/part-suggestions']['post']['responses'][200]['content']['application/json']['suggestions'][number];

type Phase =
  | { phase: 'idle' }
  | { phase: 'asking' }
  | { phase: 'answered' }
  | { phase: 'failed'; reason: string };

/**
 * The AI's hints for a file's unknown objects (part suggestions spec): asked only when a person
 * presses the button, dropped with the dialog.
 */
export function usePartHints(uploadId: string) {
  const api = useApi();
  const [state, setState] = useState<Phase>({ phase: 'idle' });
  const [hints, setHints] = useState<readonly PartHint[]>([]);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function ask() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState({ phase: 'asking' });
    try {
      const { data } = await api.POST('/api/uploads/{id}/part-suggestions', {
        params: { path: { id: uploadId } },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (data?.ai.state === 'answered') {
        setHints(data.suggestions);
        setState({ phase: 'answered' });
      } else {
        setState({ phase: 'failed', reason: data?.ai.reason ?? 'unreachable' });
      }
    } catch {
      if (!controller.signal.aborted) setState({ phase: 'failed', reason: 'unreachable' });
    }
  }

  return {
    state,
    ask,
    /** The hint for a row: one that covers all of its objects. */
    hintFor: (names: readonly string[]): PartHint | null =>
      names.length === 0
        ? null
        : (hints.find((hint) => names.every((name) => hint.objects.includes(name))) ?? null),
  };
}

/** The button that asks, with who is asked, how long it takes and why there is no answer. */
export function AskPartAi({
  hints: { state, ask },
  connection,
}: {
  hints: ReturnType<typeof usePartHints>;
  connection: string;
}) {
  const { t } = useLingui();
  const failureText = useAiFailureText();
  const asking = state.phase === 'asking';
  const why = state.phase === 'failed' ? failureText(state.reason) : '';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button isPending={asking} onPress={() => void ask()}>
          <Trans>Ask AI</Trans>
        </Button>
        <span role="status" className="text-meta text-muted">
          {asking
            ? t`AI is thinking…`
            : state.phase === 'answered'
              ? t`The suggestions are below, under the objects.`
              : t`Suggests parts for the objects the farm does not know. Asks ${connection}.`}
        </span>
        {asking && <Seconds />}
      </div>
      {state.phase === 'failed' && (
        <Alert tone="warning">{t`AI did not answer (${connection}: ${why}).`}</Alert>
      )}
    </div>
  );
}

/** Counts the wait; kept out of the status line, which a screen reader would read every second. */
function Seconds() {
  const { t } = useLingui();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span aria-hidden="true" className="mono text-meta text-muted">{t`${seconds} s`}</span>;
}

/** The AI's guess under a row's field; the field changes only when the person takes it. */
export function PartHintLine({
  hint,
  partName,
  object,
  taken,
  onUse,
}: {
  hint: PartHint;
  /** The name of the part it names; undefined when the dialog does not know the part. */
  partName: string | undefined;
  /** The row's object, for the button's name. */
  object: string;
  /** The field says the same already. */
  taken: boolean;
  onUse: () => void;
}) {
  const { t } = useLingui();
  const name = hint.newPartName ?? '';
  const text =
    hint.kind === 'part' && partName !== undefined
      ? t`AI suggests: ${partName}`
      : hint.kind === 'new_part'
        ? t`AI suggests: new part “${name}”`
        : hint.kind === 'not_a_part'
          ? t`AI suggests: not a part`
          : null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="min-w-0 break-words text-meta text-muted">
        {text ?? t`AI has no suggestion`}
      </span>
      {text !== null && !taken && (
        <Button aria-label={t`Use it for ${object}`} onPress={onUse}>
          <Trans>Use it</Trans>
        </Button>
      )}
    </div>
  );
}
