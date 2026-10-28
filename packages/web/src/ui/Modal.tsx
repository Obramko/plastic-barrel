import { Close } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { createContext, type ReactNode, useCallback, useRef } from 'react';
import { Modal as AriaModal, Dialog, Heading, ModalOverlay } from 'react-aria-components';
import { Button } from './Button.tsx';

/** Decides whether a dialog may close: runs `close` now, later or never. */
export type CloseGuard = (close: () => void) => void;

/**
 * Lets something inside a dialog, such as a form with unsaved changes, stand between the dialog and
 * Escape, a click outside or the close button. Registering returns the way to unregister.
 */
export const CloseGuardContext = createContext<((guard: CloseGuard) => () => void) | null>(null);

export interface ModalProps {
  title: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Room for wide content such as a text file; narrow by default. */
  wide?: boolean;
  children: ReactNode;
}

/**
 * A dialog over the page. Escape and a click outside close it; focus stays inside while it is open.
 * A form inside may hold the dialog open while it asks about unsaved changes.
 */
export function Modal({ title, isOpen, onOpenChange, wide = false, children }: ModalProps) {
  const { t } = useLingui();
  const guard = useRef<CloseGuard | null>(null);
  const register = useCallback((next: CloseGuard) => {
    guard.current = next;
    return () => {
      if (guard.current === next) guard.current = null;
    };
  }, []);
  function change(open: boolean) {
    if (!open && guard.current !== null) guard.current(() => onOpenChange(false));
    else onOpenChange(open);
  }
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={change}
      isDismissable
      className="fixed inset-0 z-20 flex items-end justify-center bg-ground/80 p-0 desk:items-center desk:p-6"
    >
      <AriaModal
        className={`surface max-h-[92dvh] w-full ${wide ? 'max-w-[60rem]' : 'max-w-[30rem]'} overflow-y-auto rounded-b-none shadow-surface desk:rounded-b-surface`}
      >
        <Dialog className="flex flex-col gap-4 p-4 outline-none desk:p-6">
          {({ close }) => (
            <>
              <div className="flex items-start justify-between gap-4">
                <Heading slot="title" className="m-0 pt-2 font-semibold text-heading">
                  {title}
                </Heading>
                <Button
                  variant="quiet"
                  size="icon"
                  onPress={close}
                  aria-label={t`Close`}
                  className="-mt-1 -mr-2"
                >
                  <Close size={20} aria-hidden="true" />
                </Button>
              </div>
              <CloseGuardContext value={register}>{children}</CloseGuardContext>
            </>
          )}
        </Dialog>
      </AriaModal>
    </ModalOverlay>
  );
}
