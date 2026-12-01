import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const scratch = fileURLToPath(new URL('../coverage/', import.meta.url));

function runScan(cwd, ...args) {
  return spawnSync(process.execPath, ['scripts/check-release.mjs', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, CROSSLOOK_PRIVATE_TERMS: '' },
  });
}

function fixture(t) {
  mkdirSync(scratch, { recursive: true });
  const cwd = mkdtempSync(join(scratch, 'release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, {
    cwd, stdio: ['ignore', 'pipe', 'pipe'],
  });
  git('init', '--quiet', '-b', 'main');
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(new URL('../scripts/check-release.mjs', import.meta.url), join(cwd, 'scripts/check-release.mjs'));
  return {
    cwd,
    git,
    write: (path, contents) => writeFileSync(join(cwd, path), contents),
    commit: (message, name = '{{AUTHOR}}', email = ['noreply', 'example.com'].join('@')) => {
      git('add', '--all');
      git('-c', `user.name=${name}`, '-c', `user.email=${email}`,
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=scripts',
        'commit', '--quiet', '-m', message);
    },
    scan: (...args) => runScan(cwd, ...args),
  };
}

test('contributor scans allow ordinary commit identities and retain strict release mode', t => {
  const { write, commit, scan } = fixture(t);
  write('sample.txt', 'An external URL: https://example.invalid/home/reference\n');
  commit('Add fixture', 'Example Contributor', ['person', 'example.invalid'].join('@'));
  const contributor = scan('--contributor');
  assert.equal(contributor.status, 0, contributor.stderr + contributor.stdout);
  assert.equal(scan().status, 1);
});

test('strict release scans require full history and contributor scans allow shallow checkouts', t => {
  const { cwd, git, write, commit, scan } = fixture(t);
  write('example.txt', 'First version.\n');
  commit('Add first fixture');
  write('example.txt', 'Second version.\n');
  commit('Update fixture');

  const shallow = mkdtempSync(join(scratch, 'release-shallow-'));
  t.after(() => rmSync(shallow, { recursive: true, force: true }));
  git('clone', '--quiet', '--depth=1', pathToFileURL(cwd).href, shallow);

  const strict = runScan(shallow);
  assert.equal(strict.status, 2, strict.stderr + strict.stdout);
  assert.equal(strict.stdout, '');
  assert.match(strict.stderr, /full Git history.+shallow checkout/);
  for (const location of [cwd, shallow, pathToFileURL(cwd).href]) {
    assert.ok(!strict.stderr.includes(location));
  }

  const partial = runScan(shallow, '--contributor');
  assert.equal(partial.status, 0, partial.stderr + partial.stdout);
  assert.match(partial.stdout, /Reachable historical blobs scanned: 2\b/);
  const full = scan();
  assert.equal(full.status, 0, full.stderr + full.stdout);
  assert.match(full.stdout, /Reachable historical blobs scanned: 3\b/);
});

test('the release scan finds deleted blobs and historical names without repeating or printing secrets', t => {
  const { cwd, write, commit, scan } = fixture(t);
  const token = 'ghp' + '_' + 'A'.repeat(36);
  const unixPath = ['', 'home', 'example', 'archive'].join('/');
  const windowsPath = ['C:', 'Users', 'example', 'archive'].join('\\');
  const oldName = `old-${String.fromCodePoint(0x4e00)}.txt`;
  write('draft.txt', [token, unixPath, windowsPath].join('\n'));
  commit('Add draft fixture');
  renameSync(join(cwd, 'draft.txt'), join(cwd, oldName));
  commit('Rename fixture');
  rmSync(join(cwd, oldName));
  commit('Delete draft fixture');
  const result = scan('--contributor');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /CJK characters: 1\b/);
  assert.match(result.stdout, /Local path matches: 2\b/);
  assert.match(result.stdout, /Credential pattern matches: 1\b/);
  for (const privateValue of [token, unixPath, windowsPath, oldName]) {
    assert.ok(!(result.stdout + result.stderr).includes(privateValue));
  }
});

test('scans index bytes even when a later worktree edit removes them', t => {
  const { git, write, commit, scan } = fixture(t);
  commit('Add scanner fixture');
  write('draft.txt', ['person', 'example.invalid'].join('@'));
  git('add', 'draft.txt');
  write('draft.txt', 'Clean worktree copy.');
  const result = scan('--contributor');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Unexpected email matches: 1\b/);
});
