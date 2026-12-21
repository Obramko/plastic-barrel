import { useLingui } from '@lingui/react/macro';

/** Why an AI gave no usable answer, in words a person can act on (colour suggestions spec). */
export function useAiFailureText(): (reason: string) => string {
  const { t } = useLingui();
  return (reason) => {
    switch (reason) {
      case 'timeout':
        return t`no answer within the time limit`;
      case 'rate_limited':
        return t`too many requests`;
      case 'key_rejected':
        return t`the provider rejected the key`;
      case 'refused':
        return t`the provider refused the request`;
      case 'bad_answer':
        return t`an answer the farm cannot read`;
      default:
        return t`the provider could not be reached`;
    }
  };
}
