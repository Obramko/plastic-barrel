import { useLingui } from '@lingui/react/macro';
import { PageHeader } from '../../app/PageHeader.tsx';
import { SignOutButton } from '../../app/SignOutButton.tsx';
import { can, useMe } from '../../app/session.ts';
import { MySettings } from '../settings/MySettings.tsx';
import { TelegramPanel } from './TelegramPanel.tsx';
import { TokensPanel } from './TokensPanel.tsx';

/** The signed-in user's own settings, then their Telegram links and API tokens. */
export function AccountView() {
  const { t } = useLingui();
  const me = useMe().data;
  if (me == null) return null;
  return (
    <>
      <PageHeader
        title={t`Your account`}
        summary={<span>{me.username}</span>}
        // On a phone the sidebar is gone, so signing out lives here.
        actions={<SignOutButton className="desk:hidden" />}
      />
      <div className="flex max-w-[62.5rem] flex-col gap-6">
        <MySettings />
        <TelegramPanel />
        {can(me, 'tokens.own') && <TokensPanel owned={me.permissions} />}
      </div>
    </>
  );
}
