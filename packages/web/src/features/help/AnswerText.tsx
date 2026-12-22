import { Launch } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useContext } from 'react';
import { OverlayTriggerStateContext } from 'react-aria-components';
import { PictureViewer } from '../../ui/PictureViewer.tsx';
import type { QuestionAnswer } from './queries.ts';

type Part = QuestionAnswer['answerParts'][number];
type Line = Exclude<Part, { kind: 'picture' }>;
type Shown = Extract<Part, { kind: 'picture' }>['picture'];

const LINK = 'text-text underline decoration-control-edge underline-offset-4 hover:decoration-text';

/** A line with the pictures under it, or pictures alone when an answer starts with one. */
interface Block {
  line: Line | null;
  pictures: Shown[];
}

/** Lines of one list together, each line with its pictures. */
function groups(parts: readonly Part[]): Block[][] {
  const made: Block[][] = [];
  for (const part of parts) {
    const last = made.at(-1);
    const above = last?.at(-1);
    if (part.kind === 'picture') {
      if (above === undefined) made.push([{ line: null, pictures: [part.picture] }]);
      else above.pictures.push(part.picture);
      continue;
    }
    const block = { line: part, pictures: [] };
    const goesOn =
      part.kind === 'bullet'
        ? above?.line?.kind === 'bullet'
        : part.kind === 'step' && above?.line?.kind === 'step' && part.number > above.line.number;
    if (goesOn) last?.push(block);
    else made.push([block]);
  }
  return made;
}

/** An answer of the AI as the server read it: lines, steps, bold words, links and pictures. */
export function AnswerText({ parts }: { parts: readonly Part[] }) {
  return (
    <div className="flex flex-col gap-3 break-words">
      {groups(parts).map((blocks, i) => {
        const key = `${i}`;
        const line = blocks[0]?.line;
        const items = () =>
          blocks.map((block, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: an answer never changes once it is here
            <li key={n} className="pl-1">
              <WithPictures pictures={block.pictures}>
                <Spans line={block.line} />
              </WithPictures>
            </li>
          ));
        if (line?.kind === 'step') {
          return (
            <ol
              key={key}
              start={line.number}
              className="m-0 flex list-decimal flex-col gap-2 pl-6 marker:text-muted"
            >
              {items()}
            </ol>
          );
        }
        if (line?.kind === 'bullet') {
          return (
            <ul key={key} className="m-0 flex list-disc flex-col gap-1 pl-6 marker:text-muted">
              {items()}
            </ul>
          );
        }
        return (
          <WithPictures key={key} pictures={blocks[0]?.pictures ?? []}>
            {line === null || line === undefined ? null : line.kind === 'heading' ? (
              <h3 className="m-0 font-semibold">
                <Spans line={line} />
              </h3>
            ) : (
              <p className="m-0">
                <Spans line={line} />
              </p>
            )}
          </WithPictures>
        );
      })}
    </div>
  );
}

function WithPictures({ pictures, children }: { pictures: readonly Shown[]; children: ReactNode }) {
  if (pictures.length === 0) return children;
  return (
    <div className="flex flex-col gap-2">
      {children === null ? null : <div>{children}</div>}
      {pictures.map(({ path, ...picture }) => (
        <PictureViewer key={path} picture={{ src: path, ...picture }} />
      ))}
    </div>
  );
}

function Spans({ line }: { line: Line | null }) {
  return line?.spans.map(({ text, bold, path }, i) => {
    const words = bold ? <strong className="font-semibold">{text}</strong> : text;
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: an answer never changes once it is here
      <span key={i}>{path === null ? words : <AnswerLink path={path}>{words}</AnswerLink>}</span>
    );
  });
}

/** The documentation opens in a new tab; a page of the app in this one, with the dialog closed. */
function AnswerLink({ path, children }: { path: string; children: ReactNode }) {
  const dialog = useContext(OverlayTriggerStateContext);
  if (path.startsWith('/docs/')) {
    return (
      <a href={path} target="_blank" rel="noopener" className={LINK}>
        {children}
        {/* The joiner keeps the icon on the line of the last word. */}
        {'\u2060'}
        <Launch size={14} aria-hidden="true" className="ml-1 inline text-muted" />
        <span className="sr-only">
          {' '}
          <Trans>(opens in a new tab)</Trans>
        </span>
      </a>
    );
  }
  return (
    <Link
      to={path}
      className={LINK}
      onClick={(event) => {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) dialog?.close();
      }}
    >
      {children}
    </Link>
  );
}
