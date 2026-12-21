import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

function isCanonical(path) {
  try {
    if (realpathSync.native(path) === path) { return true; }
  } catch {}
  return realpathSync(path) === path;
}

export function reviewSources({root}) {
  const cwd = realpathSync(root);
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {cwd, encoding:'utf8', maxBuffer:128*1024*1024});
  const paths = new Set(listed.split('\0').filter(Boolean));
  function readablePath(path) {
    if (!paths.has(path)) { return; }
    const absolute = resolve(cwd,path);
    const stat = lstatSync(absolute,{throwIfNoEntry:false});
    if (stat?.isFile() && stat.size <= 1024*1024 && isCanonical(absolute)) { return absolute; }
  }
  function lines(path) {
    const absolute = readablePath(path);
    if (!absolute) { return; }
    const text = readFileSync(absolute,'utf8');
    if (!text.includes('\0')) { return text.split(/\r?\n/); }
  }
  return { paths, lines, readable:path => Boolean(readablePath(path)) };
}
