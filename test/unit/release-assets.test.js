// @ts-check
/**
 * The stable download link: release.yml must publish `spool.zip` next to the versioned zip and
 * keep its hardening, and the docs must use the one link. The workflow is read as text, because
 * the repository has no YAML parser and no runtime dependency.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const REPO = join(import.meta.dirname, '..', '..');
/** @param {string} path @returns {string} The file with LF line breaks. */
const read = (path) => readFileSync(join(REPO, path), 'utf8').replace(/\r\n/g, '\n');

const DOWNLOAD_URL = 'https://github.com/swarnavspujari/spool/releases/latest/download/spool.zip';
const workflow = read('.github/workflows/release.yml');

/**
 * @param {string} text Workflow text.
 * @param {string} name Job id, for example `publish`.
 * @returns {string} The lines of the job, up to the next job.
 */
function jobText(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** @param {string} text @returns {string[]} The text of each `run:` script. */
function runScripts(text) {
  const lines = text.split('\n');
  /** @type {string[]} */
  const scripts = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i] ?? '');
    if (!match) continue;
    const indent = (match[1] ?? '').length;
    if (match[2] !== '|') {
      scripts.push(match[2] ?? '');
      continue;
    }
    const body = [];
    while (i + 1 < lines.length) {
      const next = lines[i + 1] ?? '';
      if (next.trim() !== '' && next.search(/\S/) <= indent) break;
      body.push(next);
      i++;
    }
    scripts.push(body.join('\n'));
  }
  return scripts;
}

describe('release.yml: the stable-name asset', () => {
  const build = jobText(workflow, 'build');
  const publish = jobText(workflow, 'publish');

  it('copies the versioned zip to spool.zip in the build job, before the artifact upload', () => {
    const copy = build.indexOf('cp "dist/$zip" release-files/spool.zip');
    assert.notEqual(copy, -1);
    assert.ok(copy < build.indexOf('actions/upload-artifact@'));
  });

  it('expects spool.zip in the publish job and compares it byte by byte', () => {
    assert.match(publish, /printf '%s\\n' RELEASE_NOTES\.md "\$ZIP" "\$ZIP\.sha256" spool\.zip \|/);
    assert.match(publish, /cmp "\$ZIP" spool\.zip/);
    assert.match(publish, /echo "\$EXPECTED {2}spool\.zip" \| sha256sum --check -/);
  });

  it('uploads all three assets and the notes in the first release call', () => {
    const create = /gh release create [\s\S]*?--notes-file release-files\/RELEASE_NOTES\.md/.exec(publish);
    assert.ok(create);
    const call = create[0];
    assert.ok(call.includes('"release-files/$ZIP"'));
    assert.ok(call.includes('"release-files/$ZIP.sha256"'));
    assert.ok(call.includes('release-files/spool.zip'));
    assert.ok(call.includes('--draft'));
    assert.ok(publish.indexOf('--draft=false') > publish.indexOf('gh release create'));
  });

  it('keeps the attestation by digest on the versioned zip', () => {
    assert.match(publish, /actions\/attest@[0-9a-f]{40}/);
    assert.match(publish, /subject-path: release-files\/\$\{\{ needs\.build\.outputs\.zip \}\}/);
  });

  it('names the three assets in its header comment', () => {
    const header = workflow.slice(0, workflow.indexOf('\non:\n'));
    assert.match(header, /spool-<version>\.zip, spool-<version>\.zip\.sha256 and spool\.zip/);
    assert.ok(header.includes(DOWNLOAD_URL));
  });
});

describe('release.yml: the hardening stays', () => {
  it('has no permissions at the top and gives each job its own', () => {
    assert.match(workflow, /\npermissions: \{\}\n/);
    assert.equal(workflow.match(/^ {4}permissions:\n/gm)?.length, 3);
  });

  it('pins every action by a full commit hash', () => {
    const uses = [...workflow.matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((match) => match[1] ?? '');
    assert.ok(uses.length >= 8);
    for (const reference of uses) {
      assert.match(reference, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, reference);
    }
  });

  it('has no checkout and no npm in the publish job', () => {
    const publish = jobText(workflow, 'publish');
    const code = publish.replace(/(^|\s)#.*$/gm, '$1');
    assert.doesNotMatch(code, /actions\/checkout/);
    assert.doesNotMatch(code, /\bnpm\b|\bnpx\b|actions\/setup-node/);
  });

  it('keeps expressions out of the shell scripts: values go through env', () => {
    const scripts = runScripts(workflow);
    assert.ok(scripts.length >= 5);
    for (const script of scripts) assert.doesNotMatch(script, /\$\{\{/, script);
  });

  it('keeps the tag and CI checks, and does not use pull_request_target', () => {
    assert.match(workflow, /\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/);
    assert.match(workflow, /check_name=CI%20result/);
    assert.match(workflow, /git merge-base --is-ancestor "\$SHA" origin\/main/);
    assert.doesNotMatch(workflow, /pull_request_target/);
  });

  it('keeps the build job read-only and the write access in the publish job only', () => {
    assert.doesNotMatch(jobText(workflow, 'build'), /: write/);
    const publish = jobText(workflow, 'publish');
    assert.match(publish, /contents: write/);
    assert.match(publish, /id-token: write/);
    assert.match(publish, /attestations: write/);
  });
});

describe('the release notes template', () => {
  const template = read('.github/RELEASE_TEMPLATE.md');

  it('offers spool.zip first and says that both names are the same file', () => {
    assert.match(template, /Download `spool\.zip` \(or `\{\{zip\}\}`/);
    assert.match(template, /same file/);
    assert.match(template, /`spool\.zip` is the same file as `\{\{zip\}\}`/);
  });
});

describe('the install and update docs', () => {
  const files = ['README.md', 'docs/guides/install.md', 'docs/guides/update.md'];

  it('use the stable download link', () => {
    for (const file of files) assert.ok(read(file).includes(DOWNLOAD_URL), file);
  });

  it('do not send the reader to the Assets list to find a versioned zip', () => {
    for (const file of files) {
      assert.doesNotMatch(read(file), /Under\s+\*\*Assets\*\*/, file);
      assert.doesNotMatch(read(file), /click\s+`spool-<version>\.zip`/, file);
    }
  });

  it('say that spool.zip has the hash of spool-<version>.zip', () => {
    for (const file of files) {
      assert.match(read(file).replace(/\s+/g, ' '), /same SHA-256|same file as `spool-<version>\.zip`/, file);
    }
  });

  it('give the same PowerShell update block in the README and in the update guide', () => {
    /** @param {string} file @returns {string[]} */
    const blocks = (file) =>
      [...read(file).matchAll(/```powershell\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? '');
    const readme = blocks('README.md');
    const guide = blocks('docs/guides/update.md');
    assert.equal(readme.length, 1);
    assert.equal(guide.length, 1);
    assert.equal(readme[0], guide[0]);
  });

  it('has a block that keeps the folder, downloads the stable link and stops before it deletes', () => {
    const block = /```powershell\n([\s\S]*?)\n```/.exec(read('docs/guides/update.md'))?.[1] ?? '';
    assert.equal(block.split(DOWNLOAD_URL).length, 2);
    assert.ok(block.includes("[Environment]::GetFolderPath('MyDocuments')"));
    // Paste-safe: no blank line inside the block, because a console that has no line editor
    // ends a statement at a blank line.
    assert.doesNotMatch(block, /\n\s*\n/);
    // The folder is checked and the download is checked and unpacked before anything is removed.
    const removeOld = block.indexOf('Get-ChildItem $dir -Force | Remove-Item');
    assert.notEqual(removeOld, -1);
    assert.ok(block.indexOf('Expand-Archive') < removeOld);
    assert.ok(block.indexOf('manifest.json') < block.indexOf('Invoke-WebRequest'));
    assert.ok(block.lastIndexOf('$work\\new\\manifest.json') < removeOld);
    // The folder itself stays: only its contents go.
    assert.doesNotMatch(block, /Remove-Item\s+\$dir\b/);
  });

  it('tell the reader to click Reload after the update, and to keep the folder', () => {
    const update = read('docs/guides/update.md');
    assert.match(update, /click \*\*Reload\*\* on the Spool card/);
    assert.match(update, /you must keep the same folder/);
    assert.match(read('README.md'), /click \*\*Reload\*\* on the\s+Spool card/);
  });
});

describe('releasing.md', () => {
  const text = read('docs/guides/releasing.md').replace(/\s+/g, ' ');

  it('lists the third asset, the rule about the tag and the check of the direct link', () => {
    assert.ok(text.includes('`spool.zip`, a byte-identical copy'));
    assert.match(text, /stable-name asset must exist before the tag/);
    assert.match(text, /immutable release cannot get an asset after it is published/);
    assert.ok(text.includes(DOWNLOAD_URL));
    assert.match(text, /Check the direct link/);
  });
});
