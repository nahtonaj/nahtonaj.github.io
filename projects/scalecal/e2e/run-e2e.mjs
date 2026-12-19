import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const PORT = 4174;
const HOST = '127.0.0.1';
const URL = `http://${HOST}:${PORT}/`;

function waitForServer(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(URL, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          retry();
        }
      });
      req.on('error', retry);
      req.setTimeout(1500, () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() > deadline) {
        reject(new Error(`Timed out waiting for Vite server at ${URL}`));
      } else {
        setTimeout(attempt, 200);
      }
    };
    attempt();
  });
}

const viteBin = path.resolve('node_modules/.bin/vite');
const viteProc = spawn(viteBin, ['--port', String(PORT), '--host', HOST], {
  stdio: 'ignore',
  detached: false,
});

let exitCode = 1;
try {
  await waitForServer();
  const extraArgs = process.argv.slice(2);
  exitCode = await new Promise((resolve) => {
    const pwBin = path.resolve('node_modules/.bin/playwright');
    const pw = spawn(pwBin, ['test', ...extraArgs], {
      stdio: 'inherit',
    });
    pw.on('exit', (code) => resolve(code ?? 1));
  });
} finally {
  viteProc.kill('SIGTERM');
}

process.exit(exitCode);
