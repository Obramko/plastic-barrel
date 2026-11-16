// Runs the plugin's window in happy-dom for test_print_once.py: reads { html, steps } as JSON on
// stdin, plays the steps ("click" a selector, "submit" the form) and prints what shows, the send
// button and what the window answered. The first argument is happy-dom's entry file.
import { pathToFileURL } from 'node:url';

const { Window } = await import(pathToFileURL(process.argv[2]).href);
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { html, steps } = JSON.parse(input);

const window = new Window();
const { document } = window;
let answer = null;
window.orca = {
  close() {},
  submit(value) {
    answer = value;
  },
};
const scripts = [];
document.write(
  html.replace(/<script>([\s\S]*?)<\/script>/g, (_, code) => {
    scripts.push(code);
    return '';
  }),
);
for (const code of scripts) window.eval(code);

for (const [action, selector] of steps) {
  if (action === 'click') {
    const node = document.querySelector(selector);
    if (node === null) throw new Error(`nothing matches ${selector}`);
    node.click();
  } else if (action === 'submit') {
    document.getElementById('where').requestSubmit();
  }
}

function shown(node) {
  for (let at = node; at !== null; at = at.parentElement) if (at.hidden) return false;
  return true;
}
const ids = [
  'boxes',
  'auto-row',
  'remember-row',
  'other-sub',
  'new-sub',
  'once-sub',
  'service-row',
];
const send = document.getElementById('send');
process.stdout.write(
  JSON.stringify({
    visible: ids.filter(
      (id) => document.getElementById(id) !== null && shown(document.getElementById(id)),
    ),
    send: send.textContent,
    sendDisabled: send.disabled,
    choices: [...document.querySelectorAll('input[name=choice]')].map((input) => input.value),
    printers: [...document.querySelectorAll('input[name=printer]')].map((input) => ({
      value: input.value,
      disabled: input.disabled,
      checked: input.checked,
    })),
    answer,
  }),
);
await window.happyDOM.close();
