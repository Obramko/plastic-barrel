import { ArrowDown } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, type KeyboardEvent, memo, useLayoutEffect, useRef, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { TextAreaField } from '../../ui/TextAreaField.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useControlRequest } from '../control/queries.ts';
import { usePrinterRefusalText } from '../control/refusals.ts';
import {
  type ConsoleLine,
  type ConsoleState,
  consoleCommandsQuery,
  consoleQuery,
} from './queries.ts';
import { rememberCommand, sentCommands } from './sentCommands.ts';

/** The most lines the field grows to; more of them scroll. */
const MAX_ROWS = 8;

/** What Klipper puts before an error and before a remark, on every line of the message. */
const ERROR_MARK = /^!! ?/;
const REMARK_MARK = /^\/\/ ?/gm;

const Line = memo(function Line({ line }: { line: ConsoleLine }) {
  const { format } = useDates();
  const at = format(new Date(line.time * 1000), {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const failed = line.kind === 'response' && ERROR_MARK.test(line.text);
  const text =
    line.kind === 'command'
      ? line.text
      : line.text.replace(ERROR_MARK, '').replace(REMARK_MARK, '');
  return (
    <li className="flex gap-3">
      <span className="shrink-0 text-faint">{at}</span>
      <span
        className={`min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] ${
          line.kind === 'command' ? 'font-medium text-text' : failed ? 'text-err' : 'text-muted'
        }`}
      >
        {line.kind === 'command' && (
          <>
            <span aria-hidden="true">{'> '}</span>
            <span className="sr-only">
              <Trans context="before a command on the console">Command:</Trans>{' '}
            </span>
          </>
        )}
        {failed && (
          <>
            <Trans context="before an error on the console">Error:</Trans>{' '}
          </>
        )}
        {text}
      </span>
    </li>
  );
});

/** The lines, following the newest one until the person scrolls up. */
function Output({ lines }: { lines: ConsoleLine[] }) {
  const { t } = useLingui();
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new lines move the newest one down.
  useLayoutEffect(() => {
    if (following && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, following]);
  return (
    <div className="relative">
      <div
        ref={box}
        role="log"
        aria-label={t`What the printer says`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take the keyboard.
        tabIndex={0}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) =>
          setFollowing(scrollHeight - scrollTop - clientHeight < 24)
        }
        className="field mono relative h-[35dvh] min-h-64 overflow-y-auto p-3 text-meta outline-brass-hi focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {lines.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>The printer has said nothing since its Moonraker started.</Trans>
          </p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {lines.map((line) => (
              <Line key={line.time} line={line} />
            ))}
          </ol>
        )}
      </div>
      {!following && (
        <div className="absolute right-4 bottom-3 rounded-control bg-ground">
          <Button onPress={() => setFollowing(true)}>
            <ArrowDown size={16} aria-hidden="true" />
            <Trans>To the newest</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}

interface CommandsProps {
  printerId: string;
  onPick: (name: string) => void;
}

/** The commands the printer describes, with a search; a press puts one into the field. */
function Commands({ printerId, onPick }: CommandsProps) {
  const { t } = useLingui();
  const commands = useQuery(consoleCommandsQuery(useApi(), printerId));
  const [wanted, setWanted] = useState('');
  const words = wanted.trim().toLowerCase();
  const found = (commands.data ?? []).filter(({ name, help }) =>
    `${name} ${help}`.toLowerCase().includes(words),
  );
  return (
    <Section title={<Trans>Commands of this printer</Trans>} divider={false}>
      {commands.isPending ? (
        <p role="status" className="m-0 text-muted">
          <Trans>Loading the commands…</Trans>
        </p>
      ) : commands.isError ? (
        <p role="alert" className="m-0 text-muted">
          <Trans>Could not load the commands. The printer lists them while Klipper runs.</Trans>
        </p>
      ) : (
        <>
          <TextField
            label={t`Search the commands`}
            labelSize="small"
            value={wanted}
            onChange={setWanted}
          />
          {found.length === 0 ? (
            <p className="m-0 text-muted">
              <Trans>No command fits.</Trans>
            </p>
          ) : (
            <ul className="m-0 max-h-[50dvh] list-none overflow-y-auto p-0">
              {found.map(({ name, help }) => (
                <li key={name} className="border-rule border-b last:border-b-0">
                  <button
                    type="button"
                    onClick={() => onPick(name)}
                    className="flex min-h-11 w-full cursor-pointer flex-col justify-center gap-0.5 bg-transparent px-1 py-2 text-left outline-brass-hi hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2"
                  >
                    <span className="mono [overflow-wrap:anywhere] text-text">{name}</span>
                    {help !== '' && <span className="text-meta text-muted">{help}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Section>
  );
}

/** Why the console takes no command now, or what the next one changes. */
function Notice({ printer, state }: { printer: PrinterView; state: ConsoleState }) {
  const refusalText = usePrinterRefusalText();
  const job = printer.snapshot.job.state;
  const name = printer.name;
  const refused = refusalText(state.refusal);
  if (refused !== null) return <Alert tone="warning">{refused}</Alert>;
  if (!state.online) {
    return (
      <Alert tone="warning">
        <Trans>The printer does not answer, so these are the last lines it gave.</Trans>
      </Alert>
    );
  }
  if (printer.mode === 'auto' && job !== 'printing' && job !== 'paused') {
    return (
      <Alert tone="info">
        <Trans>
          {name} is in auto. A command that does more than ask switches it to manual: the scheduler
          gives it no print until you return it to Auto.
        </Trans>
      </Alert>
    );
  }
  return null;
}

/**
 * The Console tab of a printer (console design): what the printer says, a field for G-code and the
 * printer's commands. It sends whatever is typed, as the printer's own web interface does. A chunk of
 * its own, loaded when the tab opens.
 */
export function ConsoleTab({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const state = useQuery(consoleQuery(useApi(), printer.id));
  const { send, errors } = useControlRequest(printer.id);
  const [script, setScript] = useState('');
  const [sent, setSent] = useState(sentCommands);
  /** How far back the arrows went: 0 is the text being typed, 1 the last command sent. */
  const [back, setBack] = useState(0);
  const typed = useRef('');
  const form = useRef<HTMLFormElement>(null);

  if (state.data === undefined) {
    return state.isError ? (
      <p role="alert" className="m-0 text-muted">
        <Trans>Could not load the console.</Trans>
      </p>
    ) : (
      <p role="status" className="m-0 text-muted">
        <Trans>Loading the console…</Trans>
      </p>
    );
  }
  const change = (next: string) => {
    setScript(next);
    setBack(0);
  };
  const walk = (event: KeyboardEvent, step: 1 | -1) => {
    const next = back + step;
    if (next < 0 || next > sent.length) return;
    event.preventDefault();
    if (back === 0) typed.current = script;
    setBack(next);
    setScript(next === 0 ? typed.current : (sent.at(-next) ?? ''));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      form.current?.requestSubmit();
    }
    // Between the lines of a longer text the arrows move the caret, as in any text field.
    if (selectionStart !== selectionEnd) return;
    if (event.key === 'ArrowUp' && !value.slice(0, selectionStart).includes('\n')) walk(event, 1);
    if (event.key === 'ArrowDown' && !value.slice(selectionEnd).includes('\n')) walk(event, -1);
  };
  const offline = state.data.refusal !== null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = script.trim();
    if (text === '' || offline) return;
    setSent(rememberCommand(sent, text));
    change('');
    void send('console', (api) =>
      api.POST('/api/printers/{id}/console', {
        params: { path: { id: printer.id } },
        body: { script: text },
      }),
    );
  };

  return (
    <div className="grid items-start gap-6 desk:grid-cols-3 desk:gap-x-8">
      <div className="flex min-w-0 flex-col gap-4 desk:col-span-2">
        <Notice printer={printer} state={state.data} />
        <Output lines={state.data.lines} />
        <form ref={form} onSubmit={submit} className="flex flex-col gap-2">
          <div className="flex items-end gap-2">
            <div className="min-w-0 grow">
              <TextAreaField
                label={t`G-code command`}
                labelSize="small"
                value={script}
                onChange={change}
                rows={Math.min(script.split('\n').length, MAX_ROWS)}
                isDisabled={offline}
                enterKeyHint="send"
                onKeyDown={onKeyDown}
              />
            </div>
            <Button type="submit" variant="brass" isDisabled={offline || script.trim() === ''}>
              <Trans>Send</Trans>
            </Button>
          </div>
          <p className="m-0 text-meta text-muted">
            <Trans>
              Shift+Enter starts a new line. The up and down arrows bring back commands sent from
              this browser. The printer's log keeps who sent each one.
            </Trans>
          </p>
        </form>
        {errors.console !== undefined && <Alert tone="error">{errors.console}</Alert>}
      </div>
      <Commands
        printerId={printer.id}
        onPick={(name) => {
          change(`${name} `);
          form.current?.querySelector('textarea')?.focus();
        }}
      />
    </div>
  );
}
