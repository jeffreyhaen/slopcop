import { spawnSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, matchesGlob, resolve } from 'node:path';

const diffArgs = ['diff','--no-ext-diff','--no-textconv','--no-color','--no-renames','--ignore-cr-at-eol','--unified=3','--submodule=short'];

function git(root, args, deadline, fd, diff = false) {
  const timeout = Math.ceil(deadline - performance.now());
  if (timeout <= 0) { throw new DOMException('Review deadline reached','TimeoutError'); }
  const result = spawnSync('git',['--no-pager','--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false',...args],{
    cwd:root, timeout, windowsHide:true, encoding:'utf8', maxBuffer:128 * 1024 * 1024,
    stdio:['ignore',fd ?? 'pipe','ignore'],
  });
  if (result.error?.code === 'ETIMEDOUT') { throw new DOMException('Review deadline reached','TimeoutError'); }
  if (result.error || (result.status !== 0 && !(diff && result.status === 1))) { throw new Error('Could not read the selected Git patch.'); }
  return result.stdout;
}

function* batches(paths) {
  let files = [], size = 0;
  for (const path of paths) {
    const length = path.length * 2 + 3;
    if (files.length && size + length > 24_000) { yield files; files = []; size = 0; }
    files.push(path);
    size += length;
  }
  if (files.length) { yield files; }
}

function checkedUntrackedPath(root,path) {
  const absolute = resolve(root,path);
  if (!lstatSync(absolute).isFile() || realpathSync(absolute) !== absolute) { throw new Error('Selected path is not a regular checkout file.'); }
  return path;
}

function diffFiles(root, revision, files, patchPath, deadline) {
  const untracked = new Set(git(root,['ls-files','--others','--exclude-standard','-z'],deadline).split('\0'));
  const fd = openSync(patchPath,'wx',0o600);
  try {
    for (const tracked of batches(files.filter(path => !untracked.has(path)))) {
      git(root,[...diffArgs,revision,'--',...tracked],deadline,fd);
    }
    for (const path of files.filter(path => untracked.has(path))) {
      git(root,[...diffArgs,'--no-index','--','/dev/null',checkedUntrackedPath(root,path)],deadline,fd,true);
    }
  } finally {
    closeSync(fd);
  }
}

export function scanEvidence({workspace,rule,scan}, directory, deadline) {
  const index = JSON.parse(readFileSync(scan.index,'utf8'));
  const files = Object.keys(index.files).filter(path => !scan.paths || scan.paths.some(glob => matchesGlob(path,glob)));
  const scope = new Set(files);
  if (!files.length || files.some(path => !path || isAbsolute(path) || path.split(/[\\/]/).some(part => part === '..' || part === '.'))) {
    throw new Error('Expected selected repo-relative files.');
  }
  const candidates = index.candidates[rule.id].filter(({path}) => scope.has(path)).map(({path,line}) => `${path}:${line}`);
  const scopePath = join(directory,'scope.json');
  writeFileSync(scopePath,JSON.stringify({files,candidates}),{mode:0o600});
  const patchPath = scan.kind === 'diff' ? join(directory,'changes.patch') : undefined;
  if (patchPath) { diffFiles(realpathSync(workspace.root),scan.revision,files,patchPath,deadline); }
  return {scan:scan.kind, revision:scan.revision, files:files.length, candidates:candidates.slice(0,20),
    candidateCount:candidates.length, scopePath, patchPath, budget:scan.budget};
}
