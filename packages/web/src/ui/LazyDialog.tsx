import { type ReactNode, Suspense, useState } from 'react';
import { LoadingModal } from './LoadingModal.tsx';

export interface LazyDialogProps {
  isOpen: boolean;
  /** The dialog's own title, for the stand-in shown while its code is on the way. */
  title: string;
  onClose: () => void;
  /** The dialog, made with `React.lazy`, given the same `isOpen`. */
  children: ReactNode;
}

/**
 * Holds a dialog whose code loads the first time it opens, so a page does not carry dialogs few
 * people open. Until the code arrives a stand-in with the dialog's title says it is coming; after
 * that the dialog stays mounted and opens and closes as any dialog does.
 */
export function LazyDialog({ isOpen, title, onClose, children }: LazyDialogProps) {
  const [wanted, setWanted] = useState(isOpen);
  if (isOpen && !wanted) setWanted(true);
  if (!wanted) return null;
  return (
    <Suspense fallback={isOpen ? <LoadingModal title={title} onClose={onClose} /> : null}>
      {children}
    </Suspense>
  );
}
