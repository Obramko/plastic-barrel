import { Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';

export const SLICER_LINKS_KEY = ['slicer-links'] as const;

/**
 * A slicer plate as people read it: "plate 1 of Cat wand" for a plate known by its number, "“Clips”
 * of Cat wand" for one the person named in the slicer.
 */
export function useSlicerPlateLabel() {
  const { t } = useLingui();
  return (projectName: string, plateKey: string) => {
    const number = /^#(\d+)$/.exec(plateKey)?.[1];
    return number === undefined
      ? t`“${plateKey}” of ${projectName}`
      : t`plate ${number} of ${projectName}`;
  };
}

/**
 * The slicer plates linked to a plate (OrcaSlicer plugin design, release 2), as a line under the
 * plate's name; nothing when it has none. Someone who confirms files removes a link, and the next
 * send of that slicer plate asks again where it goes.
 */
export function SlicerLinks({ plateId, canRemove }: { plateId: string; canRemove: boolean }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const label = useSlicerPlateLabel();
  const [error, setError] = useState<string | null>(null);
  const links = useQuery({
    queryKey: [...SLICER_LINKS_KEY, plateId],
    queryFn: async () => {
      const { data } = await api.GET('/api/plates/{id}/slicer-links', {
        params: { path: { id: plateId } },
      });
      return data ?? [];
    },
  }).data;
  if (links === undefined || links.length === 0) return null;

  async function remove(id: string) {
    setError(null);
    try {
      const { error: refused, response } = await api.DELETE('/api/slicer-plate-links/{id}', {
        params: { path: { id } },
      });
      if (!response.ok) {
        setError(errorMessage(refused) ?? t`Could not remove the link.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: SLICER_LINKS_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        <Trans>Linked slicer plates:</Trans>
      </span>
      {links.map((link) => {
        const name = label(link.projectName, link.plateKey);
        return (
          <span key={link.id} className="inline-flex items-center gap-0.5 text-text">
            {name}
            {canRemove && (
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Remove the link of ${name}`}
                onPress={() => void remove(link.id)}
              >
                <Close size={16} aria-hidden="true" />
              </Button>
            )}
          </span>
        );
      })}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </span>
  );
}
