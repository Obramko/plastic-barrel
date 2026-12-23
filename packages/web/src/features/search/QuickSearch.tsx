import { Close, Search } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  createContext,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import type { Me } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { isMac, isSearchShortcut } from './shortcut.ts';

const SearchResults = lazy(() =>
  import('./SearchResults.tsx').then((module) => ({ default: module.SearchResults })),
);

/** The list the field works, as assistive technology is told of it. */
export interface FieldList {
  listId: string;
  /** The chosen row; null while there is none. */
  activeId: string | null;
}

const QuickSearchContext = createContext<{ open(): void }>({ open() {} });

/** Opens the search over the page. */
export function useQuickSearch(): { open(): void } {
  return useContext(QuickSearchContext);
}

/**
 * The search over the whole farm and its shortcut (quick search spec). It is part of the frame, so
 * the field opens at once; what finds and lists things loads the first time it opens.
 */
export function QuickSearchProvider({ me, children }: { me: Me; children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (!isSearchShortcut(event)) return;
      // Always, or the browser would take the keys for its own search.
      event.preventDefault();
      if (event.repeat) return;
      setOpen((open) => {
        if (open) return false;
        // A form half filled in stays where it is.
        return document.querySelector('[role="dialog"], [role="alertdialog"]') === null;
      });
    }
    // Before the dialog and its field, which keep key presses to themselves.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  const value = useMemo(() => ({ open: () => setOpen(true) }), []);
  return (
    <QuickSearchContext value={value}>
      {children}
      {isOpen && <SearchFrame me={me} onClose={() => setOpen(false)} />}
    </QuickSearchContext>
  );
}

function SearchFrame({ me, onClose }: { me: Me; onClose: () => void }) {
  const { t } = useLingui();
  const [text, setText] = useState('');
  const [list, setList] = useState<FieldList | null>(null);
  // The results take the keys that move among them; until they are here, Enter waits for them.
  const keys = useRef<((event: KeyboardEvent) => void) | null>(null);
  const [enteredEarly, setEnteredEarly] = useState(false);
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && onClose()}
      isDismissable
      className="fixed inset-0 z-20 flex items-start justify-center bg-ground/80 desk:p-6 desk:pt-[12dvh]"
    >
      <Modal className="flex h-(--visual-viewport-height) w-full flex-col overflow-hidden bg-surface pt-[env(safe-area-inset-top)] desk:h-auto desk:max-h-[70dvh] desk:max-w-[40rem] desk:rounded-surface desk:border desk:border-rule desk:pt-0 desk:shadow-surface">
        <Dialog aria-label={t`Search`} className="flex min-h-0 flex-1 flex-col outline-none">
          <div className="flex min-h-14 shrink-0 items-center gap-3 border-rule border-b pr-1.5 pl-4">
            <Search size={20} aria-hidden="true" className="shrink-0 text-muted" />
            <input
              autoFocus
              type="text"
              role="combobox"
              aria-label={t`Search`}
              aria-autocomplete="list"
              aria-expanded={list !== null}
              aria-controls={list?.listId}
              aria-activedescendant={list?.activeId ?? undefined}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setEnteredEarly(false);
              }}
              onKeyDown={(event) => {
                if (keys.current !== null) keys.current(event);
                else if (event.key === 'Enter') setEnteredEarly(true);
              }}
              maxLength={100}
              enterKeyHint="go"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className="min-h-14 min-w-0 grow border-0 bg-transparent text-label text-text outline-none"
            />
            <Button variant="quiet" size="icon" onPress={onClose} aria-label={t`Close`}>
              <Close size={20} aria-hidden="true" />
            </Button>
          </div>
          <Suspense
            fallback={
              <p role="status" className="m-0 p-4 text-muted">
                <Trans>Loading…</Trans>
              </p>
            }
          >
            <SearchResults
              me={me}
              text={text}
              keys={keys}
              enteredEarly={enteredEarly}
              onList={setList}
              onClose={onClose}
            />
          </Suspense>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The search in the sidebar, drawn as a field; the keys in it are how a person learns them. */
export function SideSearch() {
  const { open } = useQuickSearch();
  return (
    <button
      type="button"
      onClick={open}
      aria-keyshortcuts={isMac() ? 'Meta+K' : 'Control+K'}
      aria-haspopup="dialog"
      className="field flex min-h-11 shrink-0 cursor-pointer items-center gap-2.5 px-2.5 text-left text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-brass-hi focus-visible:outline-offset-2"
    >
      <Search size={16} aria-hidden="true" className="shrink-0" />
      <span className="grow">
        <Trans>Search</Trans>
      </span>
      <span
        aria-hidden="true"
        className="rounded-control border border-rule px-1.5 font-medium font-sans text-meta"
      >
        {isMac() ? '⌘ K' : 'Ctrl K'}
      </span>
    </button>
  );
}

/** The search in the phone's bottom bar. */
export function BottomSearch() {
  const { open } = useQuickSearch();
  return (
    <button
      type="button"
      onClick={open}
      aria-haspopup="dialog"
      className="flex min-h-15 flex-auto cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0 font-medium text-meta text-muted focus-visible:outline-2 focus-visible:outline-brass-hi"
    >
      <Search size={20} aria-hidden="true" />
      <span>
        <Trans>Search</Trans>
      </span>
    </button>
  );
}
