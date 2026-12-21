import type { paths } from '@plastic-barrel/sdk';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage, useApi } from '../../app/api.ts';

type AskBody = NonNullable<
  paths['/api/questions']['post']['requestBody']
>['content']['application/json'];
/** What a question is about: a printer or a print. */
export type QuestionSubject = NonNullable<AskBody['subject']>;
export type QuestionAnswer =
  paths['/api/questions']['post']['responses'][200]['content']['application/json'];

/** A question and what came of it; `failed` when the server gave no answer, with its reason. */
export interface Asked {
  /** Its own number in this tab, never used again: a late answer finds only its own question. */
  id: number;
  question: string;
  state: 'asking' | { answer: QuestionAnswer } | { failed: string | null };
}

let lastId = 0;

/**
 * The questions asked about a subject, or about the farm at large, while the app is open. They live
 * in the query cache: an answer arrives after its dialog closed, and signing out forgets them.
 */
export function useQuestions(subject: QuestionSubject | undefined): {
  asked: readonly Asked[];
  ask: (question: string) => Promise<void>;
  askAgain: (one: Asked) => Promise<void>;
} {
  const api = useApi();
  const queryClient = useQueryClient();
  const queryKey = ['questions', 'asked', subject?.type ?? null, subject?.id ?? null];
  const { data: asked = [] } = useQuery<Asked[]>({
    queryKey,
    queryFn: skipToken,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });

  async function run({ id, question }: Pick<Asked, 'id' | 'question'>): Promise<void> {
    const put = (state: Asked['state']) =>
      queryClient.setQueryData<Asked[]>(queryKey, (previous) =>
        previous?.map((one) => (one.id === id ? { ...one, state } : one)),
      );
    put('asking');
    try {
      const { data, error } = await api.POST('/api/questions', {
        body: { question, ...(subject === undefined ? {} : { subject }) },
      });
      put(data === undefined ? { failed: errorMessage(error) } : { answer: data });
    } catch {
      put({ failed: null });
    }
  }

  return {
    asked,
    ask: (question) => {
      const before = queryClient.getQueryData<Asked[]>(queryKey) ?? [];
      lastId += 1;
      const one = { id: lastId, question, state: 'asking' as const };
      queryClient.setQueryData<Asked[]>(queryKey, [...before, one]);
      return run(one);
    },
    askAgain: run,
  };
}
