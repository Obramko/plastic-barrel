import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import type { RejectReasonKey } from '@plastic-barrel/core';
import type { paths } from '@plastic-barrel/sdk';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { ToggleButton } from 'react-aria-components';
import { type Api, useApi } from '../../app/api.ts';
import { Refused, read } from './queries.ts';

/** One reason of the farm's list, taken-off ones included. */
export type RejectReasonView =
  paths['/api/reject-reasons']['get']['responses'][200]['content']['application/json'][number];

export const REJECT_REASONS_KEY = ['reject-reasons'] as const;

export function rejectReasonsQuery(api: Api) {
  return queryOptions({
    queryKey: REJECT_REASONS_KEY,
    queryFn: () => read('GET /api/reject-reasons', api.GET('/api/reject-reasons')),
  });
}

/** Says why a print's parts were rejected; null takes the reason off. Throws `Refused`. */
export async function setRejectReason(
  api: Api,
  runId: string,
  reasonId: string | null,
): Promise<void> {
  const { data, error } = await api.PUT('/api/print-runs/{id}/reject-reason', {
    params: { path: { id: runId } },
    body: { reasonId },
  });
  if (data !== undefined) return;
  const { code = null, message = '' } = (error ?? {}) as { code?: string; message?: string };
  throw new Refused(code, message);
}

const NAMES: Record<RejectReasonKey, ReturnType<typeof msg>> = {
  off_bed: msg`Came off the bed`,
  stringing: msg`Stringing`,
  layer_shift: msg`Layer shift`,
  wrong_colour: msg`Wrong colour`,
  other: msg({ message: 'Other', context: 'a reason for rejects' }),
};

/** The name of a reason: the farm's own, or the translated one of a reason every farm starts with. */
export function useRejectReasonName(): (reason: Pick<RejectReasonView, 'key' | 'name'>) => string {
  const { i18n } = useLingui();
  return ({ key, name }) => name ?? (key === null ? '' : i18n._(NAMES[key]));
}

/** The name of a print's reason, taken off the list or not; null while it loads and for none. */
export function useReasonName(id: string | null): string | null {
  const reasons = useQuery({ ...rejectReasonsQuery(useApi()), enabled: id !== null }).data;
  const nameOf = useRejectReasonName();
  const reason = reasons?.find((one) => one.id === id);
  return reason === undefined ? null : nameOf(reason);
}

/**
 * "Why · optional" with the farm's reasons, one of which a tap picks and a second tap takes back
 * (reject reasons spec 3). A reason the print has stays offered after it left the list. Nothing
 * shows when the farm keeps no reasons.
 */
export function RejectReasonPicker({
  value,
  kept = null,
  onChange,
}: {
  value: string | null;
  /** The reason the print has already. */
  kept?: string | null;
  onChange: (reasonId: string | null) => void;
}) {
  const reasons = useQuery(rejectReasonsQuery(useApi())).data ?? [];
  const nameOf = useRejectReasonName();
  const offered = reasons.filter((reason) => !reason.archived || reason.id === kept);
  if (offered.length === 0) return null;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 border-rule border-t p-0 pt-3">
      <legend className="float-left p-0 font-medium">
        <Trans>
          Why they were rejected <span className="font-normal text-muted">· optional</span>
        </Trans>
      </legend>
      <div className="flex flex-wrap gap-2">
        {offered.map((reason) => (
          <ToggleButton
            key={reason.id}
            isSelected={reason.id === value}
            onChange={(on) => onChange(on ? reason.id : null)}
            className="min-h-11 min-w-0 cursor-pointer rounded-full border border-rule bg-transparent px-4 text-text outline-brass-hi [overflow-wrap:anywhere] hover:bg-surface-hover data-[selected]:border-brass/70 data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2"
          >
            {nameOf(reason)}
          </ToggleButton>
        ))}
      </div>
    </fieldset>
  );
}
