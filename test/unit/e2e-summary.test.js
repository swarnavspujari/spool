// @ts-check
/**
 * Tests of the job summary of an e2e run (.github/scripts/e2e-summary.mjs), as CI runs it: one
 * project per job, or one shard of a project per job (`--shard`). The script runs as a child
 * process on a small Playwright JSON report in a temporary folder.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', '..', '.github', 'scripts', 'e2e-summary.mjs');

/** Folders that a test made, removed at the end. @type {string[]} */
const scratch = [];
after(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

/**
 * @param {string} status  Playwright's outcome of the test: expected, unexpected, flaky or skipped.
 * @param {string} title
 */
function testEntry(status, title) {
  const attempt = (/** @type {string} */ s) => ({ status: s, duration: 1000, retry: 0, errors: [] });
  const results =
    status === 'unexpected'
      ? [
          { ...attempt('failed'), error: { message: 'Error: boom' } },
          { ...attempt('failed'), retry: 1, error: { message: 'Error: boom' } },
        ]
      : status === 'flaky'
        ? [{ ...attempt('failed'), error: { message: 'Error: once' } }, { ...attempt('passed'), retry: 1 }]
        : [attempt(status === 'skipped' ? 'skipped' : 'passed')];
  return {
    title,
    file: 'a.spec.js',
    line: 1,
    tests: [{ projectName: 'scale-1', status, results, annotations: [] }],
  };
}

/**
 * Runs the script on a report and returns the summary, the step outputs and the workflow commands.
 * @param {Record<string, unknown>} report
 */
async function summarize(report) {
  const dir = await mkdtemp(path.join(tmpdir(), 'spool-e2e-summary-test-'));
  scratch.push(dir);
  const file = path.join(dir, 'results.json');
  const summary = path.join(dir, 'summary.md');
  const output = path.join(dir, 'output.txt');
  await writeFile(file, JSON.stringify(report));
  await writeFile(summary, '');
  await writeFile(output, '');
  const stdout = execFileSync(process.execPath, [SCRIPT, file, 'End-to-end tests, scale-1'], {
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output },
    encoding: 'utf8',
  });
  return { summary: await readFile(summary, 'utf8'), outputs: await readFile(output, 'utf8'), stdout };
}

describe('e2e-summary.mjs', () => {
  const specs = [
    testEntry('expected', 'one'),
    testEntry('flaky', 'two'),
    testEntry('unexpected', 'three'),
    testEntry('skipped', 'four'),
  ];

  it('names the shard of a sharded run in the heading and counts only its tests', async () => {
    const { summary, outputs, stdout } = await summarize({
      config: { shard: { current: 2, total: 3 }, workers: 3 },
      stats: { duration: 90_000 },
      suites: [{ specs, suites: [] }],
    });
    assert.match(summary, /^### End-to-end tests, scale-1, shard 2 of 3: FAILED$/m);
    assert.match(summary, /^\| 1 \| 1 \| 1 \| 1 \| 1m 30s \|/m);
    assert.equal(outputs, 'flaky=1\nfailed=1\ntotal=4\n');
    assert.match(stdout, /^::warning title=Flaky e2e test::scale-1 a\.spec\.js:1 "two"/m);
    assert.match(stdout, /^::error title=Failed e2e test::scale-1 a\.spec\.js:1 "three": Error: boom$/m);
  });

  it('keeps the plain heading for a run without shards', async () => {
    const { summary } = await summarize({
      config: { shard: null, workers: 3 },
      stats: { duration: 5000 },
      suites: [{ specs: [testEntry('expected', 'one')], suites: [] }],
    });
    assert.match(summary, /^### End-to-end tests, scale-1: passed$/m);
  });

  it('writes a note and exits 0 when the run left no report', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'spool-e2e-summary-test-'));
    scratch.push(dir);
    const stdout = execFileSync(process.execPath, [SCRIPT, path.join(dir, 'missing.json'), 'E2E'], {
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
      encoding: 'utf8',
    });
    assert.match(stdout, /No result file/);
  });
});
