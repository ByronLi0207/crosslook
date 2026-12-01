import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const git = (args, options = {}) => execFileSync('git', ['--no-replace-objects', ...args], {
  cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 128 * 1024 ** 2,
  ...options,
});
const nulFields = value => value.split('\0').filter(Boolean);
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/gu;
const privatePaths = [
  /(?<![A-Z0-9._/-])(?:file:\/\/)?\/(?:Users|home|root|Volumes|(?:private\/)?var\/folders)\//gi,
  /(?<![A-Z0-9_])[A-Z]:[\\/]+[A-Z0-9_.-]/gi,
  /\\\\[A-Z0-9_.-]+[\\/]+[A-Z0-9_.$-]+/gi,
  // A preceding path separator usually makes these a URL or path segment.
  /(?<![\w./\\$-])~[\\/]+(?=[\p{L}\p{N}_.-])/gu,
  /(?<![\w./\\$-])(?:\$(?:(?:env:)?(?:HOME|USERPROFILE)|\{(?:HOME|USERPROFILE)\})|%USERPROFILE%)[\\/]+(?=[\p{L}\p{N}_.-])/giu,
];
const email = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
const credentials = [
  /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{82})\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\b/g,
  /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bglpat-(?:[A-Za-z0-9_-]{27,300}\.[0-9a-z]{9}|[A-Za-z0-9_-]{20})(?![A-Za-z0-9_-])/g,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
];
const placeholderEmail = ['noreply', 'example.com'].join('@');
const terms = (process.env.CROSSLOOK_PRIVATE_TERMS ?? '')
  .split(/\r?\n/).map(term => term.trim().toLowerCase()).filter(Boolean);
const utf8 = new TextDecoder('utf-8', { fatal: true });
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const pngDepths = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);
const pngIntegerMax = 0x7fffffff;
const maxInflatedPngText = 1024 * 1024;
const totals = { cjk: 0, paths: 0, emails: 0, names: 0, credentials: 0, identities: 0, taggerIdentities: 0 };
const seenBlobs = new Set();
const seenNames = new Set();

function scan(label, text, placeholderEmailAllowed = false) {
  const lower = text.toLowerCase();
  const hits = {
    cjk: [...text.matchAll(cjk)].length,
    paths: privatePaths.reduce((count, pattern) => count + [...text.matchAll(pattern)].length, 0),
    emails: [...text.matchAll(email)]
      .filter(match => !(placeholderEmailAllowed && match[0] === placeholderEmail)).length,
    names: terms.filter(term => lower.includes(term)).length,
    credentials: credentials.reduce((count, pattern) => count + [...text.matchAll(pattern)].length, 0),
  };
  for (const [kind, count] of Object.entries(hits)) totals[kind] += count;
  if (Object.values(hits).some(Boolean)) console.error(`Release scan flagged ${label}.`);
}

function decodeBlobText(contents) {
  if ((contents[0] === 0xff && contents[1] === 0xfe)
    || (contents[0] === 0xfe && contents[1] === 0xff)) {
    const encoding = contents[0] === 0xff ? 'utf-16le' : 'utf-16be';
    return new TextDecoder(encoding).decode(contents);
  }
  try {
    return contents.includes(0) ? contents.toString('latin1') : utf8.decode(contents);
  } catch {
    return contents.toString('latin1');
  }
}

function validPngHeader(data) {
  if (data.length !== 13) return false;
  const width = data.readUInt32BE(0);
  const height = data.readUInt32BE(4);
  return width > 0 && width <= pngIntegerMax && height > 0 && height <= pngIntegerMax
    && pngDepths.get(data[9])?.includes(data[8]) && data[10] === 0 && data[11] === 0 && data[12] <= 1;
}

// Only exclude IDAT from a structurally framed PNG. Other bytes still follow the generic scan.
function pngMetadata(contents) {
  if (!contents.subarray(0, pngSignature.length).equals(pngSignature)) return null;
  const chunks = [];
  let pixelBytes = 0;
  let pixelsEnded = false;
  for (let start = pngSignature.length; start + 12 <= contents.length;) {
    const size = contents.readUInt32BE(start);
    const end = start + size + 12;
    if (size > pngIntegerMax || end > contents.length) return null;
    const type = contents.toString('latin1', start + 4, start + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) return null;
    const data = contents.subarray(start + 8, end - 4);
    if (start === pngSignature.length) {
      if (type !== 'IHDR' || !validPngHeader(data)) return null;
    } else if (type === 'IHDR') return null;

    if (type === 'IEND') return size === 0 && pixelBytes > 0 && end === contents.length ? chunks : null;
    if (type === 'IDAT') {
      if (pixelsEnded) return null;
      pixelBytes += size;
    } else {
      if (pixelBytes > 0) pixelsEnded = true;
      chunks.push([type, data]);
    }
    start = end;
  }
  return null;
}

function pngMetadataText(chunks) {
  let remaining = maxInflatedPngText;
  function inflateText(data) {
    const bytes = inflateSync(data, { maxOutputLength: Math.max(1, remaining) });
    remaining -= bytes.length;
    if (remaining < 0) throw new Error('PNG metadata exceeds its expansion limit.');
    return bytes;
  }

  return chunks.map(([type, data]) => {
    if (type === 'tEXt') return data.toString('latin1');
    if (type !== 'zTXt' && type !== 'iTXt') return decodeBlobText(data);
    const keywordEnd = data.indexOf(0);
    if (keywordEnd < 1 || keywordEnd > 79) throw new Error('Invalid PNG text keyword.');
    const keyword = data.toString('latin1', 0, keywordEnd);
    if (type === 'zTXt') {
      if (data[keywordEnd + 1] !== 0) throw new Error('Invalid PNG text compression method.');
      return keyword + '\0' + inflateText(data.subarray(keywordEnd + 2)).toString('latin1');
    }

    const flag = data[keywordEnd + 1];
    if ((flag !== 0 && flag !== 1) || (flag === 1 && data[keywordEnd + 2] !== 0)) {
      throw new Error('Invalid international PNG text compression.');
    }
    const languageEnd = data.indexOf(0, keywordEnd + 3);
    const translationEnd = data.indexOf(0, languageEnd + 1);
    if (languageEnd < 0 || translationEnd < 0) throw new Error('Invalid international PNG text fields.');
    const translation = data.toString('utf8', languageEnd + 1, translationEnd);
    const value = data.subarray(translationEnd + 1);
    return [keyword, data.toString('latin1', keywordEnd + 3, languageEnd), translation,
      (flag === 1 ? inflateText(value) : value).toString('utf8')].join('\0');
  }).join('\0');
}

function scanBlob(label, id, contents) {
  if (seenBlobs.has(id)) return;
  seenBlobs.add(id);
  const metadata = pngMetadata(contents);
  scan(label, metadata === null ? decodeBlobText(contents) : pngMetadataText(metadata));
}

function scanName(name) {
  if (seenNames.has(name)) return;
  seenNames.add(name);
  scan('a file name', name);
}

function scanGitBlob(id) {
  if (!seenBlobs.has(id)) {
    scanBlob(`Git blob ${id.slice(0, 12)}`, id, git(['cat-file', 'blob', id], { encoding: null }));
  }
}

function scanAnnotatedTag(id, contributor) {
  const contents = git(['cat-file', 'tag', id]);
  const separator = contents.indexOf('\n\n');
  if (separator < 0) throw new Error('Invalid annotated tag headers.');
  const headers = contents.slice(0, separator).split('\n');
  const name = headers.find(line => line.startsWith('tag '));
  if (!name) throw new Error('Missing annotated tag name.');
  scan('an annotated tag name', '/' + name.slice(4));
  scan('an annotated tag message', contents.slice(separator + 2));
  if (contributor) return;

  const tagger = headers.find(line => line.startsWith('tagger '));
  const identity = tagger?.slice(7).replace(/ -?\d+ [+-]\d{4}$/, '') ?? '';
  if (identity !== `ByronLi0207 <${placeholderEmail}>`) totals.taggerIdentities++;
  scan('an annotated tag identity', identity, true);
}

function scanHistory(contributor) {
  const refs = git(['for-each-ref', '--format=%(refname)']).trim().split('\n').filter(Boolean);
  for (const ref of refs) {
    // A ref cannot start with a slash. Recognize path-shaped names after the Git namespace.
    const name = ref.replace(/^refs\/(?:(?:heads|tags|remotes|notes|replace)\/)?/, '/');
    scan('a Git ref name', name);
  }
  const objects = git(['rev-list', '--objects', '--no-object-names', '--all']).trim();
  let historicalBlobs = 0;
  if (objects) {
    const types = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: objects + '\n' });
    for (const entry of types.trim().split('\n')) {
      const [id, type] = entry.split(' ');
      if (type === 'blob') {
        historicalBlobs++;
        scanGitBlob(id);
      } else if (type === 'tag') {
        scanAnnotatedTag(id, contributor);
      }
    }
  }

  // Every root tree can record another name for an already-seen blob.
  const trees = new Set(git(['log', '--all', '--format=%T']).trim().split('\n').filter(Boolean));
  for (const tree of trees) {
    for (const name of nulFields(git(['ls-tree', '-r', '-z', '--name-only', tree]))) scanName(name);
  }
  scan('commit messages', git(['log', '--all', '--format=%B']));
  if (!contributor) {
    const identities = git(['log', '--all', '--format=%an%x09%ae%x09%cn%x09%ce']).trim()
      .split('\n').filter(Boolean);
    const allowed = ['ByronLi0207', placeholderEmail, 'ByronLi0207', placeholderEmail].join('\t');
    totals.identities = identities.filter(identity => identity !== allowed).length;
    scan('commit identities', identities.join('\n'), true);
  }
  return historicalBlobs;
}

function scanWorktree() {
  for (const entry of nulFields(git(['ls-files', '--stage', '-z']))) {
    const [mode, id] = entry.slice(0, entry.indexOf('\t')).split(' ');
    if (mode !== '160000') scanGitBlob(id);
  }

  const algorithm = git(['rev-parse', '--show-object-format']).trim();
  const files = new Set(nulFields(git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])));
  for (const file of files) {
    scanName(file);
    const path = join(root, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() && !stat?.isSymbolicLink()) continue;
    const parent = relative(root, realpathSync(dirname(path)));
    if (parent.split(/[\\/]/)[0] === '..' || isAbsolute(parent)) continue;
    const bytes = stat.isSymbolicLink() ? readlinkSync(path, { encoding: 'buffer' }) : readFileSync(path);
    const id = createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    scanBlob('a working file', id, bytes);
  }
  return files.size;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--contributor')) {
    console.error('Usage: npm run check:release -- [--contributor]');
    return 2;
  }
  const contributor = args[0] === '--contributor';
  if (!contributor && git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    console.error('Release scan requires full Git history. Use a full checkout or run git fetch --unshallow from the shallow checkout.');
    return 2;
  }
  const historicalBlobs = scanHistory(contributor);
  const fileCount = scanWorktree();
  console.log(`Files scanned: ${fileCount}`);
  console.log(`Reachable historical blobs scanned: ${historicalBlobs}`);
  console.log(`CJK characters: ${totals.cjk}`);
  console.log(`Local path matches: ${totals.paths}`);
  console.log(`Unexpected email matches: ${totals.emails}`);
  console.log(`Private-term matches (${terms.length} supplied): ${totals.names}`);
  console.log(`Credential pattern matches: ${totals.credentials}`);
  console.log(contributor ? 'Commit identity check: skipped in contributor mode.'
    : `Unexpected commit identities: ${totals.identities}`);
  console.log(contributor ? 'Tagger identity check: skipped in contributor mode.'
    : `Unexpected tagger identities: ${totals.taggerIdentities}`);
  return Object.values(totals).some(Boolean) ? 1 : 0;
}

try {
  process.exitCode = main();
} catch {
  console.error('Release scan could not read the complete Git or working-tree data.');
  process.exitCode = 2;
}
