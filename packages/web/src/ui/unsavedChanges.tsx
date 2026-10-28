import { Trans, useLingui } from '@lingui/react/macro';
import { useBlocker } from '@tanstack/react-router';
import {
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from './Button.tsx';
import { CloseGuardContext, Modal } from './Modal.tsx';

/** Whether a form's values differ from what it loaded, by content. */
export function differs(current: unknown, loaded: unknown): boolean {
  return JSON.stringify(current) !== JSON.stringify(loaded);
}

export interface UnsavedChangesOptions {
  /** Whether the form differs from what it loaded. */
  isDirty: boolean;
  /**
   * Saves the form and resolves to whether the person may go on. A failed save resolves to false
   * and the form shows why; so does a save whose result the person has to see first.
   */
  onSave: () => Promise<boolean>;
  /** The form, so Save checks its fields first and shows what is wrong instead of sending. */
  formRef?: RefObject<HTMLFormElement | null>;
}

export interface UnsavedChanges {
  /** Runs `leave` at once when nothing is unsaved; otherwise asks first, and runs it if allowed. */
  confirmLeave: (leave: () => void) => void;
  /** The question about unsaved changes; render it once, outside the form element. */
  dialog: ReactNode;
}

interface Question {
  proceed: () => void;
  stay: () => void;
}

/**
 * Guards a form with unsaved changes. Leaving it through the app (a link, Back, another tab of the
 * page), closing the dialog it sits in, or anything passed to `confirmLeave` asks first: Save,
 * Discard or Stay. Closing or reloading the browser tab gets the browser's own prompt, the only
 * one browsers allow there.
 */
export function useUnsavedChanges({
  isDirty,
  onSave,
  formRef,
}: UnsavedChangesOptions): UnsavedChanges {
  const dirty = useRef(isDirty);
  useLayoutEffect(() => {
    dirty.current = isDirty;
  }, [isDirty]);
  // A number field hands its value over only when it loses focus. Until then, typing in the form
  // counts as a change, so closing the tab or pressing another tab right after typing still asks.
  const typing = useRef(false);
  useEffect(() => {
    const form = formRef?.current;
    if (form == null) return;
    const typed = () => {
      typing.current = true;
    };
    const left = () => {
      typing.current = false;
    };
    form.addEventListener('input', typed);
    form.addEventListener('focusout', left);
    // Enter submits without leaving the field; the value is handed over by then.
    form.addEventListener('submit', left);
    return () => {
      form.removeEventListener('input', typed);
      form.removeEventListener('focusout', left);
      form.removeEventListener('submit', left);
    };
  }, [formRef]);
  const isDirtyNow = useCallback(() => dirty.current || typing.current, []);
  const blocker = useBlocker({
    shouldBlockFn: isDirtyNow,
    enableBeforeUnload: isDirtyNow,
    withResolver: true,
  });
  const [asked, setAsked] = useState<Question | null>(null);
  const [saving, setSaving] = useState(false);

  const confirmLeave = useCallback(
    (leave: () => void) => {
      if (isDirtyNow()) setAsked({ proceed: leave, stay: () => {} });
      else leave();
    },
    [isDirtyNow],
  );

  // The dialog around the form, if any, closes only through the question.
  const registerGuard = use(CloseGuardContext);
  useEffect(() => registerGuard?.(confirmLeave), [registerGuard, confirmLeave]);

  const question: Question | null =
    blocker.status === 'blocked' ? { proceed: blocker.proceed, stay: blocker.reset } : asked;

  function answer(go: boolean) {
    if (question === null) return;
    setAsked(null);
    if (go) question.proceed();
    else question.stay();
  }

  async function save() {
    const form = formRef?.current;
    // Shows the fields' own messages, as pressing the form's own button would.
    if (form != null && !form.reportValidity()) {
      answer(false);
      return;
    }
    setSaving(true);
    let saved = false;
    try {
      saved = await onSave();
    } catch {
      saved = false;
    }
    setSaving(false);
    answer(saved);
  }

  return {
    confirmLeave,
    dialog: (
      <UnsavedChangesDialog
        isOpen={question !== null}
        saving={saving}
        onSave={() => void save()}
        onDiscard={() => answer(true)}
        onStay={() => answer(false)}
      />
    ),
  };
}

function UnsavedChangesDialog({
  isOpen,
  saving,
  onSave,
  onDiscard,
  onStay,
}: {
  isOpen: boolean;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onStay: () => void;
}) {
  const { t } = useLingui();
  return (
    <Modal
      title={t`You have unsaved changes`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !saving) onStay();
      }}
    >
      <p className="m-0 text-muted">
        <Trans>If you leave without saving, the changes are lost.</Trans>
      </p>
      {/* Stay comes first, so focus lands on the choice that loses nothing. */}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onStay} isDisabled={saving}>
          <Trans>Stay</Trans>
        </Button>
        <Button variant="danger" onPress={onDiscard} isDisabled={saving}>
          <Trans>Discard</Trans>
        </Button>
        <Button variant="brass" onPress={onSave} isPending={saving}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </Modal>
  );
}
