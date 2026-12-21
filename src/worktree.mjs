import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export const gitDiffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-cr-at-eol', '--no-color'];

function git(cwd, args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore','pipe','pipe'] });
}

export function gitRoot(repo) {
  return realpathSync(git(repo, ['rev-parse', '--show-toplevel']).trimEnd());
}

function ref(root, value) {
  return git(root, ['rev-parse', '--verify', '--end-of-options', `${value}^{commit}`]).trim();
}

function diffSource(file, patch, previous) {
  const hunks = [];
  for (const [, from, removed = '1', start, count = '1'] of patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const line = Number(start);
    hunks.push([Number(from), Number(removed), line, Number(count)]);
    if (count === '0') {
      file.deletions.push(line);
    } else {
      file.ranges.push([line, line + Number(count) - 1]);
    }
  }
  if (hunks.length && !/^--- \/dev\/null$/m.test(patch.split('\n@@ ', 1)[0])) {
    Object.defineProperties(file, {hunks: {value: hunks}, previous: {value: previous}});
  }
  return hunks;
}

function mergeBase(root, base) {
  if (!base) {
    try { base = ref(root, 'origin/HEAD'); } catch { base = 'HEAD'; }
  }
  return git(root, ['merge-base', 'HEAD', ref(root, base)]).trim();
}

function sourceText(root, path, absolute, check) {
  const actual = relative(root, realpathSync(absolute));
  if (actual.startsWith(`..${sep}`) || isAbsolute(actual)) { throw Error(`Source outside repository: ${path}`); }
  const bytes = readFileSync(absolute);
  if (!check && (!isUtf8(bytes) || bytes.includes(0))) { return; }
  const text = bytes.toString('utf8');
  if (text.includes('\0')) { throw Error(`Unsupported binary or UTF-16 source: ${path}`); }
  return text;
}

export function sources(root, base, all, select, acceptsDeletionOnly = () => true, selectForReview) {
  const revision = all ? null : mergeBase(root, base);
  const paths = args => git(root, args).split('\0').filter(Boolean);
  const filter = selectForReview ? '--diff-filter=AMDT' : '--diff-filter=AMT';
  const tracked = all ? paths(['ls-files', '-z', '--cached']) : paths([...gitDiffArgs, filter, '--name-only', '-z', revision, '--']);
  const added = new Set(paths(['ls-files', '--others', '--exclude-standard', '-z']));
  const files = [];
  const review = new Map();
  for (const path of new Set([...tracked, ...added])) {
    const check = select(path);
    if (!check && !selectForReview?.(path)) { continue; }
    const absolute = resolve(root, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    const text = stat?.isFile() ? sourceText(root, path, absolute, check) : undefined;
    if (text === undefined && (stat || all || !selectForReview)) { continue; }

    const file = {path, text:text ?? '', ranges:[], deletions:[]};
    const {ranges, deletions} = file;
    const untracked = !all && added.has(path);
    let hunks = [];
    if (all || untracked) {
      ranges.push([1, file.text.split('\n').length]);
    } else {
      const previous = () => git(root, ['show', `${revision}:${path}`]);
      hunks = diffSource(file, git(root, [...gitDiffArgs, '--unified=0', revision, '--', path]), previous);
    }
    if (check && stat && (ranges.length || (deletions.length && acceptsDeletionOnly(path)))) { files.push(file); }
    if (selectForReview && (ranges.length || hunks.length)) {
      const removed = hunks.filter(([, count]) => count).map(([line, count]) => [line, line + count - 1]);
      review.set(path, {ranges, removed, deletions, ...(untracked && {untracked})});
    }
  }
  return {revision, files, review};
}
