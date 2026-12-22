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
  /** Whether a photo went with it, and the photo itself while the question may have to go again. */
  withPhoto: boolean;
  photo: string | null;
  /** What it was asked about by itself, on a press of "Explain", such as one stop of a printer. */
  about: string | null;
  state: 'asking' | { answer: QuestionAnswer } | { failed: string | null };
}

let lastId = 0;

const isAnswered = (state: Asked['state']) =>
  typeof state === 'object' && 'answer' in state && state.answer.outcome !== 'failed';

/**
 * The questions asked about a subject, or about the farm at large, while the app is open. They live
 * in the query cache: an answer arrives after its dialog closed, and signing out forgets them.
 */
export function useQuestions(subject: QuestionSubject | undefined): {
  asked: readonly Asked[];
  ask: (question: string, photo?: string | null) => Promise<void>;
  /** Asks what a button stands for, unless it was asked about the same thing already. */
  askOnce: (question: string, about: string) => void;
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

  async function run({ id, question, photo }: Asked): Promise<void> {
    const put = (state: Asked['state']) =>
      queryClient.setQueryData<Asked[]>(queryKey, (previous) =>
        previous?.map((one) =>
          one.id === id ? { ...one, state, photo: isAnswered(state) ? null : one.photo } : one,
        ),
      );
    put('asking');
    try {
      const { data, error } = await api.POST('/api/questions', {
        body: {
          question,
          ...(subject === undefined ? {} : { subject }),
          ...(photo === null ? {} : { photo: photo.slice(photo.indexOf(',') + 1) }),
        },
      });
      put(data === undefined ? { failed: errorMessage(error) } : { answer: data });
    } catch {
      put({ failed: null });
    }
  }

  const before = () => queryClient.getQueryData<Asked[]>(queryKey) ?? [];
  function add(question: string, photo: string | null, about: string | null): Promise<void> {
    lastId += 1;
    const one: Asked = {
      id: lastId,
      question,
      photo,
      withPhoto: photo !== null,
      about,
      state: 'asking',
    };
    queryClient.setQueryData<Asked[]>(queryKey, [...before(), one]);
    return run(one);
  }

  return {
    asked,
    ask: (question, photo = null) => add(question, photo, null),
    askOnce: (question, about) => {
      if (!before().some((one) => one.about === about)) void add(question, null, about);
    },
    askAgain: run,
  };
}
