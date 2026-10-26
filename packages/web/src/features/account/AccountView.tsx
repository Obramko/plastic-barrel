import { useLingui } from '@lingui/react/macro';
import { LanguageSwitch } from '../../app/LanguageSwitch.tsx';
import { PageHeader } from '../../app/PageHeader.tsx';
import { SignOutButton } from '../../app/SignOutButton.tsx';
import { can, useMe } from '../../app/session.ts';
import { TelegramPanel } from './TelegramPanel.tsx';
import { TokensPanel } from './TokensPanel.tsx';

/** The signed-in user's own settings: Telegram links and API tokens. */
export function AccountView() {
  const { t } = useLingui();
  const me = useMe().data;
  if (me == null) return null;
  return (
    <>
      <PageHeader title={t`Your account`} summary={<span>{me.username}</span>} />
      {/* On a phone the sidebar is gone, so its language switch and sign out live here. */}
      <section
        aria-label={t`This device`}
        className="panel flex flex-wrap items-end justify-between gap-4 p-4 desk:hidden"
      >
        <LanguageSwitch />
        <SignOutButton />
      </section>
      <div className="grid max-w-[900px] items-start gap-4 min-[901px]:grid-cols-2">
        <TelegramPanel />
        {can(me, 'tokens.own') && <TokensPanel owned={me.permissions} />}
      </div>
    </>
  );
}
