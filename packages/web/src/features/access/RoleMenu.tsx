import { Edit, OverflowMenuVertical, Reset, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import { useRoleLabel } from './labels.ts';
import type { Role } from './queries.ts';

export const MENU_ITEM =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover';

export interface RoleMenuProps {
  role: Role;
  onEdit: () => void;
  /** Brings a built-in role back to its defaults; the entry shows for built-in roles other than admin. */
  onRestore?: () => void;
  onDelete: () => void;
}

/** The actions of one role, in its column header. The admin role cannot be restored or deleted. */
export function RoleMenu({ role, onEdit, onRestore, onDelete }: RoleMenuProps) {
  const { t } = useLingui();
  const label = useRoleLabel()(role);
  const canRestore = onRestore !== undefined && role.builtin && !role.isAdmin;
  return (
    <MenuTrigger>
      <Button variant="quiet" size="icon" aria-label={t`Actions for ${label}`}>
        <OverflowMenuVertical size={16} aria-hidden="true" />
      </Button>
      <Popover placement="bottom end" className="surface min-w-48 p-1 shadow-surface">
        <Menu
          className="outline-none"
          onAction={(key) => {
            if (key === 'edit') onEdit();
            else if (key === 'restore') onRestore?.();
            else if (key === 'delete') onDelete();
          }}
        >
          <MenuItem id="edit" textValue={t`Edit labels`} className={MENU_ITEM}>
            <Edit size={16} aria-hidden="true" className="text-muted" />
            <Trans>Edit labels</Trans>
          </MenuItem>
          {canRestore && (
            <MenuItem id="restore" textValue={t`Restore defaults`} className={MENU_ITEM}>
              <Reset size={16} aria-hidden="true" className="text-muted" />
              <Trans>Restore defaults</Trans>
            </MenuItem>
          )}
          {!role.isAdmin && (
            <MenuItem id="delete" textValue={t`Delete`} className={`${MENU_ITEM} text-err`}>
              <TrashCan size={16} aria-hidden="true" />
              <Trans>Delete</Trans>
            </MenuItem>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
