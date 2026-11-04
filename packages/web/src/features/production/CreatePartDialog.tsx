import { useLingui } from '@lingui/react/macro';
import { useEffect, useRef } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { NameDialog } from './NameDialog.tsx';
import { PARTS_KEY, type Part, useRefreshCatalog } from './queries.ts';

/**
 * Creates a part from its name, the same on the parts list and on a product; its colours are set on
 * its own page. `onCreated` takes the new part and resolves to a message when what follows failed;
 * trying again then reuses that part instead of creating a second one.
 */
export function CreatePartDialog({
  isOpen,
  onClose,
  title,
  submitLabel,
  onCreated,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  submitLabel: string;
  onCreated: (part: Part) => Promise<string | null> | null;
}) {
  const { t } = useLingui();
  const api = useApi();
  const refresh = useRefreshCatalog();
  const created = useRef<Part | null>(null);
  useEffect(() => {
    if (isOpen) created.current = null;
  }, [isOpen]);
  return (
    <NameDialog
      title={title}
      isOpen={isOpen}
      onClose={onClose}
      label={t`Name`}
      submitLabel={submitLabel}
      onSubmit={async (name) => {
        let part = created.current;
        if (part === null) {
          const { data, error } = await api.POST('/api/parts', { body: { name } });
          if (data === undefined) return errorMessage(error);
          part = data;
        } else if (part.name !== name) {
          const { data, error } = await api.PATCH('/api/parts/{id}', {
            params: { path: { id: part.id } },
            body: { name },
          });
          if (data === undefined) return errorMessage(error);
          part = data;
        }
        created.current = part;
        refresh(PARTS_KEY);
        return onCreated(part);
      }}
    />
  );
}
