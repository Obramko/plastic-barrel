import { ChevronDown } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import {
  ComboBox as AriaComboBox,
  Button,
  Collection,
  Header,
  Input,
  type Key,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
  Text,
  useFilter,
} from 'react-aria-components';
import { FieldLabel } from '../../ui/FieldLabel.tsx';

export interface PlateOption {
  id: string;
  name: string;
  /** The version the file becomes; null for "A new plate". */
  next: number | null;
  /** Said beside a choice that is no version, such as "no plate, no parts". */
  note?: string;
}

export interface PlateSection {
  id: string;
  title: string;
  plates: PlateOption[];
}

/** The plate of a file, by hand: a searchable list, the plates with this file's parts first. */
export function PlateCombo({
  label,
  sections,
  value,
  selectedLabel,
  onChange,
  description,
}: {
  label: string;
  sections: PlateSection[];
  value: string;
  /** What the field says for the chosen plate. */
  selectedLabel: string;
  onChange: (id: string) => void;
  description?: string | undefined;
}) {
  const { t } = useLingui();
  const { contains } = useFilter({ sensitivity: 'base' });
  const [search, setSearch] = useState<string | null>(null);
  const shown = sections
    .map((section) => ({
      ...section,
      plates: section.plates.filter(
        (plate) => search === null || search === '' || contains(plate.name, search),
      ),
    }))
    .filter((section) => section.plates.length > 0);
  return (
    <AriaComboBox
      menuTrigger="focus"
      selectedKey={value}
      inputValue={search ?? selectedLabel}
      onInputChange={(text) => setSearch(text === selectedLabel ? null : text)}
      onSelectionChange={(key: Key | null) => {
        if (key !== null) onChange(String(key));
        setSearch(null);
      }}
      onOpenChange={(open) => {
        if (!open) setSearch(null);
      }}
      items={shown}
      validationBehavior="aria"
      className="flex min-w-0 flex-col gap-1.5"
    >
      <FieldLabel>{label}</FieldLabel>
      <div className="field flex w-full items-center outline-brass-hi focus-within:outline-2">
        <Input
          spellCheck={false}
          autoComplete="off"
          className="min-h-11 min-w-0 grow border-0 bg-transparent px-3 text-label text-text outline-none desk:min-h-10 desk:text-body"
        />
        <Button
          aria-label={t`Show the plates`}
          className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-muted desk:size-10"
        >
          <ChevronDown size={16} aria-hidden="true" />
        </Button>
      </div>
      {description !== undefined && (
        <Text slot="description" className="max-w-prose text-meta text-muted">
          {description}
        </Text>
      )}
      <Popover className="surface max-h-80 min-w-(--trigger-width) overflow-auto p-1 shadow-surface">
        <ListBox<PlateSection> className="outline-none">
          {(section) => (
            <ListBoxSection id={section.id}>
              {section.title !== '' && (
                <Header className="px-3 py-1.5 text-meta text-muted">{section.title}</Header>
              )}
              <Collection items={section.plates}>
                {(plate) => {
                  const next = plate.next;
                  const aside = [
                    ...(plate.note === undefined ? [] : [plate.note]),
                    ...(next === null ? [] : [t`becomes version ${next}`]),
                  ].join(' · ');
                  return (
                    <ListBoxItem
                      id={plate.id}
                      textValue={plate.name}
                      className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-x-3 rounded-control px-3 py-1.5 text-text outline-none data-[focused]:bg-surface-hover data-[selected]:bg-brass-tint data-[selected]:text-brass-hi"
                    >
                      <span className="min-w-0 break-words font-medium">{plate.name}</span>
                      {aside !== '' && (
                        <span className="shrink-0 text-meta text-muted">{aside}</span>
                      )}
                    </ListBoxItem>
                  );
                }}
              </Collection>
            </ListBoxSection>
          )}
        </ListBox>
      </Popover>
    </AriaComboBox>
  );
}
