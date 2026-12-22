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
  /** The whole page, whose content fits itself to it and scrolls inside. */
  full?: boolean;
  /** A line under the title. */
  note?: ReactNode;
  /** Beside the close button, such as an emergency stop the dialog would cover. */
  actions?: ReactNode;
  children: ReactNode;
}

/**
 * A dialog over the page. Escape and a click outside close it; focus stays inside while it is open.
 * A form inside may hold the dialog open while it asks about unsaved changes.
 */
export function Modal({
  title,
  isOpen,
  onOpenChange,
  wide = false,
  full = false,
  note,
  actions,
  children,
}: ModalProps) {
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
      className={`fixed inset-0 z-20 flex justify-center bg-ground/80 p-0 ${full ? '' : 'items-end desk:items-center desk:p-6'}`}
    >
      <AriaModal
        className={
          full
            ? 'h-full w-full bg-surface pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]'
            : `surface max-h-[92dvh] w-full ${wide ? 'max-w-[60rem]' : 'max-w-[30rem]'} overflow-y-auto rounded-b-none shadow-surface desk:rounded-b-surface`
        }
      >
        <Dialog className={`flex flex-col outline-none ${full ? 'h-full' : 'gap-4 p-4 desk:p-6'}`}>
          {({ close }) => (
            <>
              <div
                className={`flex items-start justify-between gap-4 ${full ? 'px-4 pt-4 pb-3 desk:px-6' : ''}`}
              >
                <div className={`flex min-w-0 flex-col ${note == null ? 'pt-2' : ''}`}>
                  <Heading slot="title" className="m-0 break-words font-semibold text-heading">
                    {title}
                  </Heading>
                  {note != null && <p className="m-0 text-meta text-muted">{note}</p>}
                </div>
                <div className="-mt-1 -mr-2 flex shrink-0 items-center gap-2">
                  {actions}
                  <Button variant="quiet" size="icon" onPress={close} aria-label={t`Close`}>
                    <Close size={20} aria-hidden="true" />
                  </Button>
                </div>
              </div>
              <CloseGuardContext value={register}>{children}</CloseGuardContext>
            </>
          )}
        </Dialog>
      </AriaModal>
    </ModalOverlay>
  );
}
