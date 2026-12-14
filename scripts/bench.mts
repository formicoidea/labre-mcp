import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { readFileSync, readdirSync, statSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
console.log(process.version, pkg.packageManager, availableParallelism(), 'logical CPUs');
const tasks = {
  install: 'pnpm install --frozen-lockfile',
  typecheck: 'pnpm typecheck',
  build: 'pnpm build',
  test: 'pnpm test',
  lint: 'pnpm lint',
  format: 'pnpm format:check',
};
if (process.argv.slice(2).some((name) => !Object.hasOwn(tasks, name)))
  throw new Error('Expected one or more of ' + Object.keys(tasks).join(', '));
for (const [name, command] of Object.entries(tasks)) {
  if (!pkg.scripts[name === 'format' ? 'format:check' : name] && name !== 'install') continue;
  if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue;
  const samples: number[] = [];
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    const result = spawnSync(command, { shell: true, encoding: 'utf8', maxBuffer: 32 * 1024 ** 2 });
    if (result.status !== 0) throw result.error ?? new Error(result.stdout + result.stderr);
    samples.push(Math.round(performance.now() - start));
    console.log(name, samples.at(-1), 'ms');
    if (name.startsWith('test')) console.log(result.stdout.slice(-400));
  }
  console.log(name, 'median', samples.sort((a, b) => a - b)[1], 'ms');
  if (name === 'build') {
    const files = readdirSync('dist', { recursive: true }).filter((file) =>
      String(file).endsWith('.mjs'),
    );
    console.log(
      files.length,
      'modules',
      files.reduce((n, file) => n + statSync('dist/' + file).size, 0),
      'bytes',
    );
  }
}
