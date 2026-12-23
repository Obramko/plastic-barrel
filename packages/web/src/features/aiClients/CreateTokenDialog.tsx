import { Trans, useLingui } from '@lingui/react/macro';
import type { paths } from '@plastic-barrel/sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { PartTicks } from './PartTicks.tsx';
import { AI_CLIENTS_KEY, type Part } from './queries.ts';

export type NewClientToken =
  paths['/api/ai-clients/tokens']['post']['responses'][201]['content']['application/json'];

interface CreateTokenProps {
  offered: Part[];
  onCreated: (token: NewClientToken) => void;
  onCancel: () => void;
}

function CreateToken({ offered, onCreated, onCancel }: CreateTokenProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState(offered);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: name !== '' || chosen.length !== offered.length,
    // The new token is shown once, on this page: after creating it the person stays to copy it.
    onSave: async () => {
      await submit();
      return false;
    },
    formRef,
  });

  async function submit() {
    if (chosen.length === 0) return;
    setPending(true);
    setError(null);
    try {
      const { data, error: refused } = await api.POST('/api/ai-clients/tokens', {
        body: { name: name.trim(), parts: chosen },
      });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not create the token.`);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: AI_CLIENTS_KEY });
      onCreated(data);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          label={t`Name`}
          name="name"
          autoFocus
          isRequired
          maxLength={100}
          description={t`Which program or computer uses it, such as Workshop laptop.`}
          value={name}
          onChange={setName}
          validate={(value) => (value.trim() === '' ? t`Give the token a name.` : null)}
        />
        <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
          <legend className="p-0 font-medium text-meta text-muted">
            <Trans>It will see</Trans>
          </legend>
          <PartTicks offered={offered} chosen={chosen} onChange={setChosen} />
        </fieldset>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onCancel)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            variant="brass"
            isPending={pending}
            isDisabled={chosen.length === 0}
          >
            <Trans>Create token</Trans>
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

/** Makes a token for an AI client that cannot open the farm's sign-in page (MCP design). */
export function CreateTokenDialog({ isOpen, ...form }: CreateTokenProps & { isOpen: boolean }) {
  const { t } = useLingui();
  return (
    <Modal
      title={t`Create token`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) form.onCancel();
      }}
    >
      <CreateToken {...form} />
    </Modal>
  );
}
