// @ts-check
/**
 * The e2e matrix of ci.yml: every Playwright project runs in CI, the shards of scale-1 cover the
 * whole project, "CI result" still waits for every e2e job, and the hardening stays. The workflow
 * is read as text, because the repository has no YAML parser and no runtime dependency.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const REPO = join(import.meta.dirname, '..', '..');
/** @param {string} path @returns {string} The file with LF line breaks. */
const read = (path) => readFileSync(join(REPO, path), 'utf8').replace(/\r\n/g, '\n');

const workflow = read('.github/workflows/ci.yml');

/**
 * @param {string} name Job id, for example `e2e`.
 * @returns {string} The lines of the job, up to the next job.
 */
function jobText(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** @returns {Promise<string[]>} The project names of playwright.config.js. */
async function configProjects() {
  const config = (await import('../../playwright.config.js')).default;
  return (config.projects ?? []).map((p) => String(p.name));
}

describe('ci.yml: the e2e matrix', () => {
  const e2e = jobText('e2e');
  const projectLine = /^ {8}project: \[(.*)\]$/m.exec(e2e);
  const plain = (projectLine?.[1] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  const shards = [...e2e.matchAll(/^ {10}- \{ project: ([\w.-]+), shard: (\d+), shards: (\d+) \}$/gm)].map(
    (m) => ({ project: String(m[1]), shard: Number(m[2]), shards: Number(m[3]) }),
  );

  it('runs every project of playwright.config.js, and the expected list names the same ones', async () => {
    assert.ok(projectLine, 'the matrix has a project list');
    const inMatrix = new Set([...plain, ...shards.map((s) => s.project)]);
    const projects = await configProjects();
    assert.deepEqual([...inMatrix].sort(), [...projects].sort());
    const expected = /SPOOL_E2E_EXPECTED_PROJECTS: (.*)$/m.exec(e2e)?.[1]?.trim();
    assert.equal(expected, projects.join(','));
  });

  it('lists every shard 1..N of a sharded project once, with one N, and runs it with --shard', () => {
    assert.ok(shards.length > 0, 'scale-1 is sharded');
    for (const project of new Set(shards.map((s) => s.project))) {
      const list = shards.filter((s) => s.project === project);
      assert.ok(!plain.includes(project), `${project} is not also a plain matrix entry`);
      const total = list[0]?.shards ?? 0;
      assert.ok(total >= 2, `${project}: at least two shards`);
      assert.ok(list.every((s) => s.shards === total), `${project}: one shard count`);
      assert.deepEqual(
        list.map((s) => s.shard).sort((a, b) => a - b),
        Array.from({ length: total }, (_, i) => i + 1),
        `${project}: shards 1..${total}, each once`,
      );
    }
    assert.match(e2e, /--shard="\$SHARD"/);
    assert.match(e2e, /SHARD: \$\{\{ matrix\.shard && format\('\{0\}\/\{1\}', matrix\.shard, matrix\.shards\) \|\| '' \}\}/);
    // A failed shard must not stop the others, so every failure is reported in one run.
    assert.match(e2e, /^ {6}fail-fast: false$/m);
  });

  it('keeps one artifact name per job', () => {
    assert.match(
      e2e,
      /name: playwright-report-\$\{\{ matrix\.project \}\}\$\{\{ matrix\.shard && format\('-shard-\{0\}-of-\{1\}', matrix\.shard, matrix\.shards\) \|\| '' \}\}/,
    );
  });
});

describe('ci.yml: the required check and the hardening', () => {
  it('"CI result" always runs, needs every job, and passes only when all succeeded', () => {
    const gate = jobText('gate');
    assert.match(gate, /^ {4}name: CI result$/m);
    assert.match(gate, /^ {4}if: always\(\)$/m);
    assert.match(gate, /^ {4}needs: \[verify, e2e\]$/m);
    assert.match(gate, /RESULTS: \$\{\{ join\(needs\.\*\.result, ' '\) \}\}/);
    assert.match(gate, /if \[ "\$result" != success \]; then/);
  });

  it('grants no permission at the top and pins every action by full commit hash', () => {
    assert.match(workflow, /^permissions: \{\}$/m);
    const uses = [...workflow.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => String(m[1]));
    assert.ok(uses.length > 0);
    for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, ref);
  });
});
