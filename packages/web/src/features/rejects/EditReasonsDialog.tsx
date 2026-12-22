import { Add, ArrowDown, ArrowUp, Checkmark, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { Refused } from '../printing/queries.ts';
import {
  REJECT_REASONS_KEY,
  type RejectReasonView,
  useRejectReasonName,
} from '../printing/rejectReasons.tsx';
import { saveRejectReasons } from './queries.ts';

/** As the server takes them. */
const MAX_REASONS = 20;
const MAX_NAME = 40;

interface Row {
  /** Names the row while it has no id yet. */
  key: string;
  reason: RejectReasonView | null;
  text: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The farm's reasons for rejects as a list to rename, reorder, add to and remove from (reject reasons
 * spec 2). A reason every farm starts with keeps its translations until someone renames it.
 */
export function EditReasonsDialog({
  reasons,
  onClose,
}: {
  reasons: readonly RejectReasonView[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const nameOf = useRejectReasonName();
  const added = useRef(0);
  const [rows, setRows] = useState<Row[]>(() =>
    reasons
      .filter((reason) => !reason.archived)
      .map((reason) => ({ key: reason.id, reason, text: nameOf(reason) })),
  );
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function swap(index: number, by: -1 | 1) {
    const next = [...rows];
    const [one, two] = [next[index], next[index + by]];
    if (one === undefined || two === undefined) return;
    next[index] = two;
    next[index + by] = one;
    setRows(next);
  }

  function refusal(row: Row, index: number): string | null {
    if (row.text.trim() === '') return t`Name the reason or remove it.`;
    return rows.findIndex((other) => same(other.text, row.text)) < index
      ? t`This reason is on the list already.`
      : null;
  }
  const refused = rows.some((row, index) => refusal(row, index) !== null);

  async function save() {
    setPending(true);
    setProblem(null);
    try {
      const saved = await saveRejectReasons(
        api,
        rows.map(({ reason, text }) => ({
          ...(reason === null ? {} : { id: reason.id }),
          name: reason !== null && text.trim() === nameOf(reason) ? reason.name : text.trim(),
        })),
      );
      queryClient.setQueryData(REJECT_REASONS_KEY, saved);
      onClose();
    } catch (error) {
      setPending(false);
      setProblem(
        error instanceof Refused
          ? (errorMessage({ code: error.code, message: error.message }) ??
              t`The server did not take the list.`)
          : t`Could not reach the server. Try again in a moment.`,
      );
    }
  }

  return (
    <Modal title={t`Reasons for rejects`} isOpen onOpenChange={(open) => !open && onClose()}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          People pick one of these when they reject parts. A reason you remove stays on the prints
          that have it. With an empty list nobody is asked.
        </Trans>
      </p>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((row, index) => {
          const name = row.text.trim() === '' ? t`Reason ${index + 1}` : row.text.trim();
          return (
            <li key={row.key} className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <TextField
                  label={t`Reason ${index + 1}`}
                  labelHidden
                  maxLength={MAX_NAME}
                  value={row.text}
                  autoFocus={row.reason === null && row.text === ''}
                  isInvalid={refusal(row, index) !== null}
                  errorMessage={refusal(row, index)}
                  onChange={(text) =>
                    setRows(rows.map((one) => (one.key === row.key ? { ...one, text } : one)))
                  }
                />
              </div>
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Move ${name} up`}
                isDisabled={index === 0}
                onPress={() => swap(index, -1)}
              >
                <ArrowUp size={16} aria-hidden="true" />
              </Button>
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Move ${name} down`}
                isDisabled={index === rows.length - 1}
                onPress={() => swap(index, 1)}
              >
                <ArrowDown size={16} aria-hidden="true" />
              </Button>
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Remove ${name}`}
                onPress={() => setRows(rows.filter((one) => one.key !== row.key))}
              >
                <TrashCan size={16} aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      <Button
        className="self-start"
        isDisabled={rows.length >= MAX_REASONS}
        onPress={() => {
          added.current += 1;
          setRows([...rows, { key: `new-${added.current}`, reason: null, text: '' }]);
        }}
      >
        <Add size={16} aria-hidden="true" />
        <Trans>Add a reason</Trans>
      </Button>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          variant="brass"
          isPending={pending}
          isDisabled={refused}
          onPress={() => void save()}
        >
          {!pending && <Checkmark size={16} aria-hidden="true" />}
          <Trans>Save</Trans>
        </Button>
      </div>
    </Modal>
  );
}
