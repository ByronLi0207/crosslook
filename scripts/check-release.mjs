import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const files = new Set(git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
  .split('\0').filter(Boolean));
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff00-\uffef]/gu;
const privatePath = /\/(?:Users|home)\//g;
const email = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
const allowedCommitEmail = ['noreply', 'example.com'].join('@');
const terms = (process.env.CROSSLOOK_PRIVATE_TERMS ?? '')
  .split(/\r?\n/).map(term => term.trim().toLowerCase()).filter(Boolean);
const decoder = new TextDecoder('utf-8', { fatal: true });
const totals = { cjk: 0, paths: 0, emails: 0, names: 0, identities: 0 };

function scan(label, text, history = false) {
  const lower = text.toLowerCase();
  const hits = {
    cjk: [...text.matchAll(cjk)].length,
    paths: [...text.matchAll(privatePath)].length,
    emails: [...text.matchAll(email)]
      .filter(match => !(history && match[0] === allowedCommitEmail)).length,
    names: terms.filter(term => lower.includes(term)).length,
  };
  for (const [kind, count] of Object.entries(hits)) totals[kind] += count;
  if (Object.values(hits).some(Boolean)) console.error(`Release scan flagged ${label}.`);
}

for (const file of files) {
  scan('a tracked or visible file name', file);
  const content = readFileSync(new URL(file.split('/').map(encodeURIComponent).join('/'),
    new URL('../', import.meta.url)));
  if (content.includes(0)) {
    // Scan ASCII disclosures in binary assets without inventing CJK characters from image bytes.
    scan('a binary asset', content.toString('latin1'));
  } else {
    scan('a text file', decoder.decode(content));
  }
}

if (git(['rev-list', '--all', '--count']).trim() !== '0') {
  scan('commit messages', git(['log', '--all', '--format=%B']));
  const identities = git(['log', '--all', '--format=%an%x09%ae%x09%cn%x09%ce']).trim().split('\n');
  const allowed = ['{{AUTHOR}}', allowedCommitEmail, '{{AUTHOR}}', allowedCommitEmail].join('\t');
  totals.identities = identities.filter(identity => identity !== allowed).length;
  scan('commit identities', identities.join('\n'), true);
}

console.log(`Files scanned: ${files.size}`);
console.log(`CJK characters: ${totals.cjk}`);
console.log(`Local path matches: ${totals.paths}`);
console.log(`Unexpected email matches: ${totals.emails}`);
console.log(`Private-term matches (${terms.length} supplied): ${totals.names}`);
console.log(`Unexpected commit identities: ${totals.identities}`);
if (Object.values(totals).some(Boolean)) process.exitCode = 1;
