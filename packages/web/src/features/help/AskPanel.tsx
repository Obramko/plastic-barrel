import { Launch } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { helpHref } from '../../app/HelpLink.tsx';
import { type QuestionUses, questionUsesQuery } from '../../app/questions.ts';
import { Button } from '../../ui/Button.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useAiFailureText } from '../settings/aiFailureText.ts';
import { AnswerText } from './AnswerText.tsx';
import { CamerasSeen } from './CamerasSeen.tsx';
import { QuestionPhoto } from './QuestionPhoto.tsx';
import { type Asked, type QuestionAnswer, type QuestionSubject, useQuestions } from './queries.ts';

/** The longest question the server takes. */
const QUESTION_MAX = 1000;

/** A page of the documentation, in a new tab. */
export function DocsLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
    >
      <span>
        {children}{' '}
        <span className="sr-only">
          <Trans>(opens in a new tab)</Trans>
        </span>
      </span>
      <Launch size={14} aria-hidden="true" className="shrink-0 text-muted" />
    </a>
  );
}

export interface AskPanelProps {
  /** The printer or the print the questions are about; the farm at large without it. */
  subject?: QuestionSubject;
  /** The label of the field. */
  label?: string;
  /** Whose camera may give a picture for a question. */
  printer?: PrinterView | undefined;
  /** A question asked as the panel opens, because the button that opened it stands for it. */
  opening?: { question: string; about: string };
  /** Whether the field takes the focus; not under a text to read first. */
  autoFocus?: boolean;
}

/**
 * Asks the farm in plain words and shows what it answered (ask-the-farm spec): about the farm at
 * large, or about one printer or print with a `subject`.
 */
export function AskPanel({ subject, label, printer, opening, autoFocus = true }: AskPanelProps) {
  const { t } = useLingui();
  const { data: uses } = useQuery(questionUsesQuery(useApi()));
  const { asked, ask, askOnce, askAgain } = useQuestions(subject);
  const [draft, setDraft] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [isPhotoComing, setPhotoComing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const last = asked.at(-1);
  const isAsking = last?.state === 'asking';

  // The newest answer and the field under it stay in sight as the exchange grows; an answer that
  // does not fit is read from its question down.
  const newest = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (last === undefined) return;
    form.current?.scrollIntoView?.({ block: 'end' });
    newest.current?.scrollIntoView?.({ block: 'nearest' });
  }, [last]);

  const start = useRef(() => {});
  start.current = () => {
    if (opening !== undefined) askOnce(opening.question, opening.about);
  };
  useEffect(() => start.current(), []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const question = draft.trim();
    if (question === '' || isAsking || isPhotoComing) return;
    setDraft('');
    setPhoto(null);
    void ask(question, photo);
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Always there, so a screen reader hears the first answer too. */}
      <div role="log" aria-label={t`Questions and answers`} className="flex flex-col gap-4">
        {asked.map((one) => (
          <div key={one.id} className="flex flex-col gap-1.5">
            <p
              ref={one === last ? newest : null}
              className="m-0 scroll-mt-4 break-words text-muted"
            >
              {one.question}
              {one.withPhoto && (
                <>
                  {' '}
                  <Trans>(with a photo)</Trans>
                </>
              )}
            </p>
            <Outcome
              state={one.state}
              onSubject={subject !== undefined}
              onAgain={() => void askAgain(one)}
              canAsk={!isAsking}
            />
          </div>
        ))}
      </div>
      <form ref={form} onSubmit={submit} className="flex flex-col gap-2">
        <div className="flex items-end gap-2">
          <div className="min-w-0 grow">
            <TextField
              label={label ?? t`Ask about the farm or how to do something`}
              labelSize="small"
              value={draft}
              onChange={setDraft}
              maxLength={QUESTION_MAX}
              autoComplete="off"
              autoFocus={autoFocus}
            />
          </div>
          <Button type="submit" variant="brass" isPending={isAsking || isPhotoComing}>
            <Trans>Ask</Trans>
          </Button>
        </div>
        {uses?.photos === true && uses.farm !== null && (
          <QuestionPhoto
            photo={photo}
            onChange={setPhoto}
            onComing={setPhotoComing}
            printer={printer}
            goesTo={uses.farm}
          />
        )}
        <Destination uses={uses} onSubject={subject !== undefined} />
      </form>
    </div>
  );
}

/** Says to which AI connections the questions go. */
function Destination({
  uses,
  onSubject,
}: {
  uses: QuestionUses | undefined;
  /** A question about a printer or a print goes to the farm's connection only. */
  onSubject: boolean;
}) {
  if (uses === undefined || (uses.farm === null && uses.docs === null)) return null;
  const { farm, docs } = uses;
  return (
    <p className="m-0 text-meta text-muted">
      {farm === docs || (onSubject && farm !== null) ? (
        <Trans>Questions go to {farm}.</Trans>
      ) : docs === null ? (
        <Trans>Questions about the farm go to {farm}.</Trans>
      ) : farm === null ? (
        <Trans>Questions about how to use the manager go to {docs}.</Trans>
      ) : (
        <Trans>
          Questions about the farm go to {farm}, about how to use the manager to {docs}.
        </Trans>
      )}
    </p>
  );
}

function Outcome({
  state,
  onSubject,
  canAsk,
  onAgain,
}: {
  state: Asked['state'];
  onSubject: boolean;
  canAsk: boolean;
  onAgain: () => void;
}) {
  const { t } = useLingui();
  const failureText = useAiFailureText();
  if (state === 'asking') {
    return (
      <p className="m-0 text-muted">
        <Trans>Asking…</Trans>
      </p>
    );
  }
  if ('answer' in state && state.answer.outcome !== 'failed') {
    return <Answer answer={state.answer} onSubject={onSubject} />;
  }
  const reason = 'answer' in state ? failureText(state.answer.reason ?? 'unreachable') : null;
  return (
    <>
      <p className="m-0">
        {reason !== null ? (
          <Trans>The AI did not answer: {reason}.</Trans>
        ) : (
          (('failed' in state ? state.failed : null) ??
          t`Could not reach the server. Try again in a moment.`)
        )}
      </p>
      <Button className="self-start" isDisabled={!canAsk} onPress={onAgain}>
        <Trans>Try again</Trans>
      </Button>
    </>
  );
}

function Answer({ answer, onSubject }: { answer: QuestionAnswer; onSubject: boolean }) {
  const { t, i18n } = useLingui();
  const dates = useDates();
  const now = useNow(60_000);
  const docs = helpHref(i18n.locale);
  const pages = answer.pages.map(({ title, path }) => (
    <DocsLink key={path} href={path}>
      {title}
    </DocsLink>
  ));
  const said = (text: string) => <p className="m-0 whitespace-pre-line break-words">{text}</p>;
  switch (answer.outcome) {
    case 'answered':
      return (
        <>
          {answer.answer !== null && <AnswerText parts={answer.answerParts} />}
          <CamerasSeen cameras={answer.cameras} />
          {pages}
          {answer.advice !== null && (
            <div className="flex flex-col gap-1">
              <p className="m-0 text-meta text-muted">
                {onSubject ? (
                  <Trans>General advice from the AI. It may be wrong.</Trans>
                ) : (
                  <Trans>General advice from the AI, not from your farm’s data</Trans>
                )}
              </p>
              <AnswerText parts={answer.adviceParts} />
            </div>
          )}
        </>
      );
    case 'off_topic':
      return said(
        t`I only answer questions about the farm, 3D printing and how to use the manager.`,
      );
    case 'farm_off':
      return said(
        t`Questions about the farm are switched off here. I can say how to use the manager.`,
      );
    case 'docs_off':
      return (
        <>
          {said(t`How to do that is in the documentation.`)}
          {pages.length > 0 ? (
            pages
          ) : (
            <DocsLink href={docs}>
              <Trans>Documentation</Trans>
            </DocsLink>
          )}
        </>
      );
    case 'limit': {
      const at = answer.retryAt === null ? now : new Date(answer.retryAt);
      const time =
        dates.day(at) === dates.day(now)
          ? dates.time(at)
          : `${dates.format(at, { day: 'numeric', month: 'short' })}, ${dates.time(at)}`;
      return said(t`Enough questions for now. Ask again after ${time}.`);
    }
    case 'secret':
      return said(
        t`Your question holds a password link or a token, so it did not go to the AI. Do not share it with anyone.`,
      );
    case 'not_used':
      return said(t`Questions are switched off on this farm.`);
    default:
      return (
        <>
          {said(t`I don’t know that.`)}
          <DocsLink href={docs}>
            <Trans>Look in the documentation</Trans>
          </DocsLink>
        </>
      );
  }
}
