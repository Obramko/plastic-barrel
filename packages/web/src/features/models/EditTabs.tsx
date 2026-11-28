import { Trans } from '@lingui/react/macro';
import {
  type FormEvent,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components';
import { FieldColumns } from '../../ui/FieldGroup.tsx';
import { PAGE_TAB_CLASS, PAGE_TAB_LIST_CLASS, PAGE_TAB_PANEL_CLASS } from '../../ui/pageTabs.ts';

/** The tabs of a model's or a profile's settings. */
export type EditTab = 'main' | 'maintenance' | 'quirks' | 'service' | 'lights';

/** Lets the form show a tab, such as the one with a value the save refused. */
export interface EditTabsHandle {
  show: (tab: EditTab) => void;
}

export interface EditTabsProps {
  /** The dialog's title, read as the name of the tab list. */
  label: string;
  /** The name of the first tab: "Model" or "Profile". */
  mainLabel: string;
  main: ReactNode;
  maintenance: ReactNode;
  /** The printers' quirks and own Klipper config (F213 design 7). */
  quirks: ReactNode;
  service: ReactNode;
  lights: ReactNode;
  /** Cancel, Save and the error, kept in sight under the panels. */
  footer: ReactNode;
  ref?: Ref<EditTabsHandle>;
}

/** On a computer the panels keep one height, so the dialog does not jump when the tab changes. */
const PANEL_CLASS = `${PAGE_TAB_PANEL_CLASS} desk:min-h-[40rem] data-[inert]:hidden`;

/**
 * The settings of an existing model or profile over tabs, in two columns on a computer. Every panel
 * stays in the form, so one Save sends them all. When the browser refuses the submit over a field on
 * a tab not shown, that tab opens and the field takes focus.
 */
export function EditTabs({
  label,
  mainLabel,
  main,
  maintenance,
  quirks,
  service,
  lights,
  footer,
  ref,
}: EditTabsProps) {
  const [selected, setSelected] = useState<EditTab>('main');
  // A refused submit fires `invalid` on every bad field; only the first one opens its tab.
  const opening = useRef(false);
  useImperativeHandle(ref, () => ({ show: setSelected }), []);

  function openRefused(event: FormEvent) {
    if (opening.current) return;
    const field = event.target as HTMLElement;
    const tab = field.closest<HTMLElement>('[data-edit-tab]')?.dataset.editTab as
      | EditTab
      | undefined;
    if (tab === undefined) return;
    opening.current = true;
    requestAnimationFrame(() => {
      opening.current = false;
    });
    if (tab === selected) return;
    setSelected(tab);
    // The panel shows once React has rendered the new tab.
    requestAnimationFrame(() => field.focus());
  }

  const panel = (id: EditTab, content: ReactNode) => (
    <TabPanel id={id} shouldForceMount data-edit-tab={id} className={PANEL_CLASS}>
      <FieldColumns>{content}</FieldColumns>
    </TabPanel>
  );

  return (
    <div className="flex flex-col gap-4" onInvalidCapture={openRefused}>
      <Tabs
        selectedKey={selected}
        onSelectionChange={(key) => setSelected(key as EditTab)}
        className="flex flex-col gap-6"
      >
        <TabList aria-label={label} className={PAGE_TAB_LIST_CLASS}>
          <Tab id="main" className={PAGE_TAB_CLASS}>
            {mainLabel}
          </Tab>
          <Tab id="maintenance" className={PAGE_TAB_CLASS}>
            <Trans>Maintenance</Trans>
          </Tab>
          <Tab id="quirks" className={PAGE_TAB_CLASS}>
            <Trans>Quirks</Trans>
          </Tab>
          <Tab id="service" className={PAGE_TAB_CLASS}>
            <Trans>Service files</Trans>
          </Tab>
          <Tab id="lights" className={PAGE_TAB_CLASS}>
            <Trans>Lights</Trans>
          </Tab>
        </TabList>
        {panel('main', main)}
        {panel('maintenance', maintenance)}
        {panel('quirks', quirks)}
        {panel('service', service)}
        {panel('lights', lights)}
      </Tabs>
      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-col gap-4 border-rule border-t bg-surface px-4 py-3 desk:-mx-6 desk:-mb-6 desk:px-6">
        {footer}
      </div>
    </div>
  );
}
