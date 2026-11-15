// Runs the plugin's tests with Python's own unittest. OrcaSlicer embeds Python 3.12, so that is the
// version to develop with; the tests need no package beyond the standard library.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const python = process.env.PYTHON ?? 'python3';
const run = spawnSync(python, ['-I', '-m', 'unittest', 'discover', '-s', 'tests', '-t', 'tests'], {
  cwd: here,
  stdio: 'inherit',
  env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
});
if (run.error !== undefined) {
  console.error(
    `The OrcaSlicer plugin tests need Python 3.12 or newer as "${python}" (set PYTHON to another one): ${run.error.message}`,
  );
  process.exit(1);
}
process.exit(run.status ?? 1);
