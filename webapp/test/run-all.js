#!/usr/bin/env node
/* Runner único de la batería Node de ConsuTasas — `node webapp/test/run-all.js`.
 *
 * Descubre todas las suites `webapp/test/*.js` (solo se excluye este runner; los
 * `.py` de Playwright quedan fuera porque no son Node) y añade las suites de
 * los Workers (rates-worker y sync-worker). Cada archivo corre en su propio proceso con `spawnSync` y timeout de
 * 120 s, así una suite colgada no bloquea al resto. Una suite cuenta como OK solo
 * si el exit code es 0, no expiró y su salida no trae ningún «✗».
 *
 * Agrega los checks «✓»/«✗» de la salida e imprime una tabla alineada; si algo
 * falla, muestra el tail (últimas 15 líneas) de esa suite para diagnosticar.
 * Termina siempre con `process.exit(fallos ? 1 : 0)`: es el gate de
 * `.github/workflows/ci.yml`.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WEBAPP_TEST_DIR = __dirname;
const RATES_WORKER_TEST = path.join(REPO_ROOT, 'workers', 'rates-worker', 'test', 'worker-tests.js');
const SYNC_WORKER_TEST = path.join(REPO_ROOT, 'workers', 'sync-worker', 'test', 'worker-tests.js');
const EXCLUDED = new Set(['run-all.js']);
const SUITE_TIMEOUT_MS = 120000;
const TAIL_LINES = 15;

function discoverSuites() {
  const suites = fs.readdirSync(WEBAPP_TEST_DIR)
    .filter(function (name) { return name.endsWith('.js') && !EXCLUDED.has(name); })
    .sort()
    .map(function (name) { return path.join(WEBAPP_TEST_DIR, name); });
  suites.push(RATES_WORKER_TEST);
  suites.push(SYNC_WORKER_TEST);
  return suites;
}

function repoPath(file) {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/');
}

function countChecks(output, mark) {
  const matches = output.match(new RegExp(mark, 'g'));
  return matches ? matches.length : 0;
}

function tail(output) {
  const lines = output.replace(/\s+$/, '').split('\n');
  return lines.slice(-TAIL_LINES);
}

function runSuite(file) {
  const label = repoPath(file);
  const started = Date.now();
  const result = spawnSync(process.execPath, [file], {
    cwd: REPO_ROOT,
    timeout: SUITE_TIMEOUT_MS,
    encoding: 'utf8'
  });
  const elapsedMs = Date.now() - started;
  const output = (result.stdout || '') + (result.stderr || '');
  const timedOut = !!(result.error && result.error.code === 'ETIMEDOUT');
  const exit = (result.status == null) ? null : result.status;
  const ok = countChecks(output, '✓');
  const failed = countChecks(output, '✗');
  const passed = exit === 0 && !timedOut && failed === 0;
  return {
    label: label,
    exit: exit,
    signal: result.signal || null,
    elapsedMs: elapsedMs,
    ok: ok,
    failed: failed,
    passed: passed,
    timedOut: timedOut,
    error: result.error ? result.error.message : null,
    output: output
  };
}

function buildTable(results) {
  const nameWidth = results.reduce(function (w, r) { return Math.max(w, r.label.length); }, 'SUITE'.length);
  const header = 'SUITE'.padEnd(nameWidth) +
    'EXIT'.padStart(5) +
    '✓'.padStart(6) +
    '✗'.padStart(6) +
    'TIEMPO'.padStart(9) +
    '   ESTADO';
  const lines = results.map(function (r) {
    const state = r.timedOut ? 'TIMEOUT' : (r.passed ? 'OK' : 'FALLO');
    const exit = (r.exit == null) ? '—' : String(r.exit);
    return r.label.padEnd(nameWidth) +
      exit.padStart(5) +
      String(r.ok).padStart(6) +
      String(r.failed).padStart(6) +
      ((r.elapsedMs / 1000).toFixed(1) + 's').padStart(9) +
      '   ' + state;
  });
  return { header: header, lines: lines, separator: '─'.repeat(header.length) };
}

function main() {
  const results = discoverSuites().map(runSuite);
  const table = buildTable(results);

  console.log(table.header);
  table.lines.forEach(function (line) { console.log(line); });

  const failures = results.filter(function (r) { return !r.passed; });
  failures.forEach(function (r) {
    const reason = r.timedOut
      ? 'timeout de ' + (SUITE_TIMEOUT_MS / 1000) + ' s (signal ' + (r.signal || '—') + ')'
      : (r.error ? r.error : 'exit ' + (r.exit == null ? '—' : r.exit));
    console.log('\n── FALLO: ' + r.label + ' · ' + reason + ' ──');
    tail(r.output).forEach(function (line) { console.log('  ' + line); });
  });

  const totalOk = results.reduce(function (n, r) { return n + r.ok; }, 0);
  const totalFailed = results.reduce(function (n, r) { return n + r.failed; }, 0);

  console.log(table.separator);
  console.log('TOTAL: ' + results.length + ' suites · ' + totalOk + ' ✓ · ' +
    totalFailed + ' ✗ · ' + failures.length + ' fallidas');

  process.exit(failures.length ? 1 : 0);
}

main();
