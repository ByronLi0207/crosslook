import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import test from 'node:test';

const scratch = fileURLToPath(new URL('../coverage/', import.meta.url));

function runScan(cwd, ...args) {
  return spawnSync(process.execPath, ['scripts/check-release.mjs', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, CROSSLOOK_PRIVATE_TERMS: '' },
  });
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

function pngImage(pixels, metadata = []) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(pixels.length, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  const scanline = Buffer.concat([Buffer.of(0), pixels]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanline, { level: 0 })),
    ...metadata,
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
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
    commit: (message, name = 'ByronLi0207', email = ['noreply', 'example.com'].join('@')) => {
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

test('release scans cover Git refs and reachable annotated tags with redacted diagnostics', t => {
  const { git, commit, scan } = fixture(t);
  const placeholderEmail = ['noreply', 'example.com'].join('@');
  const tag = (name, message, target = 'HEAD', author = 'ByronLi0207', email = placeholderEmail) => {
    git('-c', `user.name=${author}`, '-c', `user.email=${email}`, '-c', 'tag.gpgsign=false',
      'tag', '-a', '-m', message, name, target);
  };
  commit('Add release fixture');
  tag('v1.0.0', 'Release fixture.');
  const clean = scan();
  assert.equal(clean.status, 0, clean.stderr + clean.stdout);

  const refName = ['home', 'fixture', 'snapshot'].join('/');
  const internalTagName = ['Volumes', 'fixture', 'tag-object'].join('/');
  const annotationPath = ['', 'Users', 'fixture', 'annotation'].join('/');
  const taggerPath = ['', 'home', 'fixture', 'identity'].join('/');
  const taggerEmail = ['tagger', 'example.invalid'].join('@');
  git('-c', 'tag.gpgsign=false', 'tag', refName);
  tag(internalTagName, `Draft at ${annotationPath}`, 'HEAD', taggerPath, taggerEmail);
  tag('outer-tag', 'Wrap the draft tag.', internalTagName);
  git('tag', '-d', internalTagName);

  for (const contributor of [false, true]) {
    const result = scan(...(contributor ? ['--contributor'] : []));
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 1, output);
    assert.match(result.stdout, new RegExp(`Local path matches: ${contributor ? 3 : 4}\\b`));
    assert.match(result.stdout, new RegExp(`Unexpected email matches: ${contributor ? 0 : 1}\\b`));
    assert.match(result.stderr, /flagged a Git ref name/);
    assert.match(result.stderr, /flagged an annotated tag name/);
    assert.match(result.stderr, /flagged an annotated tag message/);
    if (!contributor) {
      assert.match(result.stdout, /Unexpected tagger identities: 1\b/);
      assert.match(result.stderr, /flagged an annotated tag identity/);
    }
    for (const privateValue of [refName, internalTagName, annotationPath, taggerPath, taggerEmail]) {
      assert.ok(!output.includes(privateValue));
    }
  }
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

test('release scans redact home-relative paths and common credential formats in deleted blobs', t => {
  const { git, write, commit, scan } = fixture(t);
  const home = '$' + 'HOME';
  const bracedHome = '$' + '{HOME}';
  const userProfile = '%' + 'USERPROFILE' + '%';
  const powershellProfile = '$' + 'env:USERPROFILE';
  const paths = [
    ['~', 'Research', 'draft'].join('/'),
    ['~', '.ssh', 'config'].join('/'),
    [home, 'notes'].join('/'),
    [bracedHome, '.config', 'tool'].join('/'),
    [userProfile, 'Documents', 'draft'].join('\\'),
    [powershellProfile, 'Projects', 'draft'].join('\\'),
  ];
  const tokens = [
    ['sk', 'live', 'A'.repeat(24)].join('_'),
    ['rk', 'live', 'B'.repeat(32)].join('_'),
    ['sk', 'test', 'C'.repeat(24)].join('_'),
    'AI' + 'za' + 'D'.repeat(34) + '-',
    'npm' + '_' + 'E'.repeat(36),
    'glpat' + '-' + 'F'.repeat(19) + '_',
    'glpat' + '-' + 'G'.repeat(27) + '.' + 'a'.repeat(9),
  ];
  write('public.txt', [
    'https://example.invalid/' + ['~', 'about'].join('/'),
    home,
    bracedHome,
    userProfile,
    ['pk', 'live', 'A'.repeat(24)].join('_'),
    'AI' + 'za' + 'short',
    'npm' + '_' + 'config_registry',
  ].join('\n'));
  commit('Add public near misses');
  const clean = scan();
  assert.equal(clean.status, 0, clean.stderr + clean.stdout);

  write('draft.txt', [...paths, ...tokens].join('\n'));
  commit('Add local fixture');
  git('rm', '--quiet', 'draft.txt');
  commit('Delete local fixture');

  for (const mode of [[], ['--contributor']]) {
    const result = scan(...mode);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 1, output);
    assert.match(result.stdout, new RegExp(`Local path matches: ${paths.length}\\b`));
    assert.match(result.stdout, new RegExp(`Credential pattern matches: ${tokens.length}\\b`));
    assert.match(result.stderr, /flagged Git blob [a-f0-9]{12}\./);
    for (const value of [...paths, ...tokens]) assert.ok(!output.includes(value));
  }
});

test('PNG pixel compression does not mask checks of plain and compressed metadata', t => {
  const { write, commit, scan } = fixture(t);
  const privatePath = ['', 'home', 'fixture', 'image'].join('/');
  const pixels = Buffer.from(privatePath);
  const cleanImage = pngImage(pixels);
  assert.ok(cleanImage.includes(privatePath), 'The stored pixel stream must contain the byte pattern.');
  write('screenshot.png', cleanImage);
  commit('Add synthetic PNG pixels');

  const clean = scan();
  assert.equal(clean.status, 0, clean.stderr + clean.stdout);
  assert.match(clean.stdout, /Local path matches: 0\b/);

  const homePath = ['~', 'Pictures', 'fixture'].join('/');
  const token = 'npm' + '_' + 'A'.repeat(36);
  const translatedText = Buffer.from([privatePath + String.fromCodePoint(0x4e00), homePath, token].join('\n'));
  const metadata = [
    pngChunk('tEXt', Buffer.concat([Buffer.from('Origin\0'), pixels])),
    pngChunk('zTXt', Buffer.concat([Buffer.from('Source\0\0'), deflateSync(pixels)])),
    pngChunk('iTXt', Buffer.concat([Buffer.from('Note\0\x01\0en\0\0'), deflateSync(translatedText)])),
  ];
  write('screenshot.png', pngImage(pixels, metadata));
  commit('Add synthetic PNG metadata');

  const flagged = scan();
  assert.equal(flagged.status, 1, flagged.stderr + flagged.stdout);
  assert.match(flagged.stdout, /Local path matches: 4\b/);
  assert.match(flagged.stdout, /Credential pattern matches: 1\b/);
  assert.match(flagged.stdout, /CJK characters: 1\b/);
  for (const value of [privatePath, homePath, token]) {
    assert.ok(!(flagged.stdout + flagged.stderr).includes(value));
  }
});
