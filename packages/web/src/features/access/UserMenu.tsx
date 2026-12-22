import { Link, Locked, OverflowMenuVertical, TrashCan, Unlocked } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import type { User } from './queries.ts';
import { MENU_ITEM } from './RoleMenu.tsx';

export interface UserMenuProps {
  user: User;
  onResetLink: () => void;
  onBlock: () => void;
  onUnblock: () => void;
  onDelete: () => void;
}

/** What to do about another person's account, in their row. */
export function UserMenu({ user, onResetLink, onBlock, onUnblock, onDelete }: UserMenuProps) {
  const { t } = useLingui();
  const name = user.username;
  const blocked = user.blockedAt != null;
  return (
    <MenuTrigger>
      <Button variant="quiet" size="icon" aria-label={t`Actions for ${name}`}>
        <OverflowMenuVertical size={16} aria-hidden="true" />
      </Button>
      <Popover placement="bottom end" className="surface min-w-48 p-1 shadow-surface">
        <Menu
          className="outline-none"
          onAction={(key) => {
            if (key === 'reset') onResetLink();
            else if (key === 'block') onBlock();
            else if (key === 'unblock') onUnblock();
            else if (key === 'delete') onDelete();
          }}
        >
          {!blocked && (
            <MenuItem id="reset" textValue={t`Password link`} className={MENU_ITEM}>
              <Link size={16} aria-hidden="true" className="text-muted" />
              <Trans>Password link</Trans>
            </MenuItem>
          )}
          {blocked ? (
            <MenuItem id="unblock" textValue={t`Unblock`} className={MENU_ITEM}>
              <Unlocked size={16} aria-hidden="true" className="text-muted" />
              <Trans>Unblock</Trans>
            </MenuItem>
          ) : (
            <MenuItem id="block" textValue={t`Block`} className={MENU_ITEM}>
              <Locked size={16} aria-hidden="true" className="text-muted" />
              <Trans>Block</Trans>
            </MenuItem>
          )}
          <MenuItem id="delete" textValue={t`Delete`} className={`${MENU_ITEM} text-err`}>
            <TrashCan size={16} aria-hidden="true" />
            <Trans>Delete</Trans>
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
