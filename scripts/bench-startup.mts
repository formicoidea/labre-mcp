import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const loader = pkg.devDependencies['vite-plus'] ? 'vite-plus/register' : 'tsx';
const samples: number[] = [];
for (let i = 0; i < 4; i++) {
  const start = performance.now();
  const child = spawn(
    process.execPath,
    ['--import', loader, '--conditions', 'labre-mcp-dev', 'src/core/transport/labre-daemon.mts'],
    {
      env: {
        ...process.env,
        LABRE_HTTP_HOST: '127.0.0.1',
        LABRE_HTTP_PORT: '17687',
        LABRE_AUTH: 'none',
        POSTHOG_API_KEY: '',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  const exit = once(child, 'exit');
  const timeout = setTimeout(() => child.kill(), 60000);
  try {
    let output = '';
    for await (const chunk of child.stderr) {
      output += chunk;
      if (!output.includes('HTTP server listening')) continue;
      const response = await fetch('http://127.0.0.1:17687/health', {
        signal: AbortSignal.timeout(5000),
      });
      const body = await response.json();
      if (
        !response.ok ||
        !body ||
        typeof body !== 'object' ||
        !('status' in body) ||
        body.status !== 'ok'
      )
        throw new Error('Bad health response');
      const elapsed = Math.round(performance.now() - start);
      console.log(i === 0 ? 'first' : 'warm', elapsed, 'ms');
      if (i) samples.push(elapsed);
      break;
    }
    if (!output.includes('HTTP server listening')) throw new Error(output || 'Startup timed out');
  } finally {
    clearTimeout(timeout);
    child.kill();
    await exit;
  }
}
console.log('warm median', samples.sort((a, b) => a - b)[1], 'ms');
