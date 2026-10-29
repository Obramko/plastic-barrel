import { Checkmark, ChevronDown } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { DISPLAY_STYLES, type DisplayStyle } from '@plastic-barrel/core';
import {
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Text,
} from 'react-aria-components';
import type { Device } from '../../app/device.ts';
import { Button } from '../../ui/Button.tsx';
import { useStyleTexts } from './display.ts';

export interface StyleMenuProps {
  style: DisplayStyle;
  device: Device;
  onChange: (style: DisplayStyle) => void;
}

/**
 * The style of the farm page as a quiet button beside "Places": its icon, its name and a menu of the
 * five styles. A choice is the person's own for this kind of screen and applies at once.
 */
export function StyleMenu({ style, device, onChange }: StyleMenuProps) {
  const { t } = useLingui();
  const texts = useStyleTexts();
  const Icon = texts[style].icon;
  return (
    <MenuTrigger>
      <Button variant="plain" className="px-3">
        <Icon size={16} aria-hidden="true" className="text-muted" />
        {texts[style].name}
        <ChevronDown size={16} aria-hidden="true" className="text-muted" />
      </Button>
      <Popover
        placement="bottom end"
        className="surface w-80 max-w-[calc(100vw-2rem)] p-1 shadow-surface"
      >
        <Menu
          className="outline-none"
          selectionMode="single"
          selectedKeys={[style]}
          disallowEmptySelection
          onSelectionChange={(keys) => {
            if (keys === 'all') return;
            const chosen = DISPLAY_STYLES.find((candidate) => keys.has(candidate));
            if (chosen !== undefined && chosen !== style) onChange(chosen);
          }}
        >
          <MenuSection>
            <Header className="px-3 pt-2 pb-1 text-meta text-muted">
              {device === 'computer' ? t`Your view on a computer` : t`Your view on a phone`}
            </Header>
            {DISPLAY_STYLES.map((id) => (
              <MenuItem
                key={id}
                id={id}
                textValue={texts[id].name}
                className="flex min-h-11 cursor-pointer items-start gap-2 rounded-control px-3 py-2 text-text outline-none data-[focused]:bg-surface-hover"
              >
                {({ isSelected }) => (
                  <>
                    <span className="mt-0.5 inline-flex size-4 shrink-0">
                      {isSelected && <Checkmark size={16} aria-hidden="true" />}
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <Text slot="label" className="font-medium">
                        {texts[id].name}
                      </Text>
                      <Text slot="description" className="text-meta text-muted">
                        {texts[id].hint}
                      </Text>
                    </span>
                  </>
                )}
              </MenuItem>
            ))}
          </MenuSection>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
