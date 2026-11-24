/**
 * Dev supervisor for the API.
 *
 * Replaces `node --watch-path=dist`, which on Windows fires spurious change events for `dist/`
 * and force-kills the server even when nothing was rebuilt. Each phantom restart left port 4000
 * dead for 7-100+ seconds, which the web app's /api/v1 proxy surfaced as a 500 and the admin UI
 * rendered as "The admin service is unavailable".
 *
 * This watcher restarts only when the compiled output actually changes: every filesystem event is
 * debounced, then checked against a fingerprint (path + size + mtime) of the emitted .js files.
 * No change in the fingerprint means no restart.
 */
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(apiRoot, 'dist');
const entry = join(distDir, 'main.js');

const DEBOUNCE_MS = 400;
const MIN_RESTART_INTERVAL_MS = 1000;
const SHUTDOWN_GRACE_MS = 3000;

/** path+size+mtime of every emitted .js file, so we can tell a real rebuild from a phantom event. */
async function fingerprint(dir) {
  const parts = [];
  async function walk(current) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of entries) {
      const full = join(current, dirent.name);
      if (dirent.isDirectory()) await walk(full);
      else if (dirent.name.endsWith('.js')) {
        try {
          const { size, mtimeMs } = await stat(full);
          parts.push(`${full}:${size}:${mtimeMs}`);
        } catch {
          /* file vanished mid-rebuild */
        }
      }
    }
  }
  await walk(dir);
  return parts.sort().join('|');
}

let child = null;
let lastPrint = '';
let lastRestart = 0;
let timer = null;
let restarting = false;

function start() {
  child = spawn(
    process.execPath,
    ['--env-file-if-exists=../../.env', '--env-file-if-exists=.env', 'dist/main.js'],
    { cwd: apiRoot, stdio: 'inherit' },
  );
  const started = child;
  child.on('exit', (code, signal) => {
    if (started !== child || restarting) return; // superseded by a restart
    if (signal) console.log(`[dev-watch] API terminated by ${signal}`);
    else console.log(`[dev-watch] API exited with code ${code}; waiting for the next rebuild`);
    child = null;
  });
}

async function stop() {
  const target = child;
  if (!target || target.exitCode !== null) return;
  await new Promise((done) => {
    const force = setTimeout(() => target.kill('SIGKILL'), SHUTDOWN_GRACE_MS);
    target.once('exit', () => {
      clearTimeout(force);
      done();
    });
    target.kill('SIGTERM');
  });
}

async function maybeRestart() {
  const next = await fingerprint(distDir);
  if (next === lastPrint) return; // phantom event: nothing was actually rebuilt
  if (Date.now() - lastRestart < MIN_RESTART_INTERVAL_MS) {
    timer = setTimeout(() => void maybeRestart(), MIN_RESTART_INTERVAL_MS);
    return;
  }
  lastPrint = next;
  lastRestart = Date.now();
  restarting = true;
  console.log('[dev-watch] compiled output changed; restarting API');
  await stop();
  restarting = false;
  start();
}

async function waitForEntry() {
  for (;;) {
    try {
      await stat(entry);
      return;
    } catch {
      console.log('[dev-watch] waiting for dist/main.js (first compile)…');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

await waitForEntry();
lastPrint = await fingerprint(distDir);
start();

watch(distDir, { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => void maybeRestart(), DEBOUNCE_MS);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(signal, () => {
    restarting = true; // suppress the exit notice while shutting down
    void stop().then(() => process.exit(0));
  });
}
