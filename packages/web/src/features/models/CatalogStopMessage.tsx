import { Launch } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { type CatalogStop, GITHUB_TOKEN_HELP } from '../../app/catalog.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';

/** How to create a token, on GitHub's own documentation. */
export function TokenHelpLink() {
  return (
    <a
      href={GITHUB_TOKEN_HELP}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1"
    >
      <Trans>How to create a GitHub token</Trans>
      <Launch size={12} aria-hidden="true" />
    </a>
  );
}

/** Where the farm's GitHub token is set. */
const TOKEN_SETTINGS = {
  to: '/settings',
  search: { tab: 'external-services', section: 'github' },
} as const;

/**
 * What happened when the printer database stopped answering, and what to do: wait until the limit
 * resets, add a GitHub token in Farm settings, or fix the token (spec 4.12.5).
 */
export function CatalogStopMessage({ stop }: { stop: CatalogStop }) {
  const dates = useDates();
  const me = useMe().data;
  const mayChangeSettings = me != null && can(me, 'settings.manage');
  if (stop.code === 'catalog_token_rejected') {
    return (
      <Alert tone="error">
        <p className="m-0">
          <Trans>GitHub refused the farm’s GitHub token, so nothing could be read.</Trans>{' '}
          {mayChangeSettings ? (
            <Trans>
              Replace or remove it in <Link {...TOKEN_SETTINGS}>Farm settings</Link>.
            </Trans>
          ) : (
            <Trans>Ask someone who manages the farm settings to replace or remove it.</Trans>
          )}
        </p>
      </Alert>
    );
  }
  if (stop.code !== 'catalog_rate_limited') {
    return (
      <Alert tone="error">
        <Trans>Could not reach the printer database. Try again in a moment.</Trans>
      </Alert>
    );
  }
  const time = stop.retryAt === null ? null : dates.time(new Date(stop.retryAt));
  return (
    <Alert tone="warning">
      <div className="flex flex-col gap-2">
        <p className="m-0 font-medium">
          <Trans>GitHub has stopped answering this server for now.</Trans>
        </p>
        <p className="m-0">
          {stop.tokenUsed ? (
            <Trans>
              GitHub limits how often a server may ask, even with the farm’s GitHub token, and this
              server has reached the limit.
            </Trans>
          ) : (
            <Trans>
              Without a token GitHub answers a server 60 times an hour, and an import of many models
              uses that up.
            </Trans>
          )}{' '}
          {time === null ? (
            <Trans>Try again later.</Trans>
          ) : (
            <Trans>You can try again after {time}.</Trans>
          )}
        </p>
        {!stop.tokenUsed && (
          <p className="m-0">
            {mayChangeSettings ? (
              <Trans>
                A GitHub token raises the limit to 5,000 an hour. Add one in{' '}
                <Link {...TOKEN_SETTINGS}>Farm settings</Link>.
              </Trans>
            ) : (
              <Trans>
                A GitHub token raises the limit to 5,000 an hour. Someone who manages the farm
                settings can add one.
              </Trans>
            )}{' '}
            <TokenHelpLink />
          </p>
        )}
      </div>
    </Alert>
  );
}
