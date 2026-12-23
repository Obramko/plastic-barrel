import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { ChannelLink } from './links.ts';
import { questionText } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Answers = paths['/api/channel-links/{channel}/{address}/proposals/{id}/answers']['post'];
type Answered = Answers['responses'][200]['content']['application/json'];

/** A question, a card or a result of a command, as the farm gives it (bot commands spec). */
export type Proposal = Omit<Answered, 'taken'>;

/** What a person answers to one: a button, or words. */
export type ProposalAnswer = NonNullable<Answers['requestBody']>['content']['application/json'];

/** The data of a proposal's button: the proposal, the revision it was shown in, and the choice. */
export const PROPOSAL_DATA = /^pb:do:([0-9a-f-]{36}):(\d+):(\w+)$/;

export interface ProposalButton {
  text: string;
  data: string;
  /** What its colour says, where a chat has colours: the farm's own pick, or no way back. */
  tone?: 'success' | 'danger';
}

/** A proposal as a chat shows it; the recommended answer carries a mark every chat can show. */
export function proposalMessage({ id, revision, text, rows }: Proposal): {
  text: string;
  rows: ProposalButton[][];
} {
  return {
    text,
    rows: rows.map((row) =>
      row.map(({ choice, label, recommended, tone }) => {
        const colour = tone ?? (recommended ? 'success' : null);
        return {
          text: recommended ? `✅ ${label}` : label,
          data: `pb:do:${id}:${revision}:${choice}`,
          ...(colour === null ? {} : { tone: colour }),
        };
      }),
    ),
  };
}

/**
 * Passes on what the person of a private chat answered to a proposal: how it stands then, or in the
 * chat's language why the farm did not take it, `gone` when it has no such proposal for them. Throws
 * when the farm did not answer.
 */
export async function answerProposal(
  client: Client,
  channel: string,
  chat: ChannelLink,
  id: string,
  body: ProposalAnswer,
): Promise<{ proposal: Answered } | { refused: string; gone: boolean }> {
  const { data, response } = await client.POST(
    '/api/channel-links/{channel}/{address}/proposals/{id}/answers',
    { params: { path: { channel, address: chat.address, id } }, body },
  );
  if (data !== undefined) return { proposal: data };
  const t = questionText(chat.language);
  if (response.status === 403) return { refused: t.mayNotCommand, gone: false };
  if (response.status === 404) return { refused: t.proposalGone, gone: true };
  throw new Error(`The farm answered ${response.status} to an answer about a proposal`);
}
