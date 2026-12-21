import { spawnSync } from 'node:child_process';
import { matchesGlob } from 'node:path';

const kinds = new Set(['error', 'warning', 'review']);
const timeout = 30_000;
const maxBuffer = 8 * 1024 * 1024;

function findingsFrom(output, rule, files) {
  let findings;
  try { findings = JSON.parse(output); } catch {}
  if (findings?.status === 'not-applicable' && Object.keys(findings).length === 1) { return null; }
  if (!Array.isArray(findings)) { throw Error('expected findings array or not-applicable status on stdout'); }
  if (!findings.length) { return []; }
  const lines = new Map(files.map(({path, text}) => [path, text.split('\n').length]));
  return findings.map((value, index) => {
    const invalid = () => Error(`invalid finding ${index + 1} (expected a batch path, valid line, kind, message and optional text context)`);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) { throw invalid(); }
    const {path, line, kind, message, context} = value;
    const limit = lines.get(path);
    const clean = typeof message === 'string' ? message.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim() : '';
    if (limit === undefined || !Number.isSafeInteger(line) || line < 1 || line > limit ||
      !kinds.has(kind) || !clean || (context !== undefined && typeof context !== 'string')) { throw invalid(); }
    const finding = {id:rule, path, line, kind, message:clean};
    if (context !== undefined) { finding.context = context.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}]/gu, char => '\n\t'.includes(char) ? char : ''); }
    return finding;
  });
}

function runChecker(root, {rule, command, args, cwd}, files) {
  const run = spawnSync(command, args, {
    cwd, shell:false, timeout, killSignal:'SIGKILL', maxBuffer, encoding:'utf8',
    stdio:['pipe','pipe','pipe'], windowsHide:true, input:JSON.stringify({root, rule, files}),
  });
  if (run.error?.code === 'ETIMEDOUT') { throw Error(`timed out after ${timeout} ms`); }
  if (run.error?.code === 'ENOBUFS') { throw Error('output exceeded the capture limit'); }
  if (run.error) { throw Error(`could not execute (${run.error.code ?? 'unknown error'})`); }
  if (run.status !== 0) { throw Error(run.signal ? `terminated by ${run.signal}` : `exited with status ${run.status ?? 'unknown'}`); }
  return findingsFrom(run.stdout, rule, files);
}

export function processChecker(root, checker) {
  const matches = path => checker.paths.some(glob => matchesGlob(path, glob));
  return {
    matches,
    acceptsDeletionOnly: matches,
    batch(files) {
      const batch = files.filter(file => matches(file.path));
      if (!batch.length) { return; }
      return {label:`checker ${checker.id}`, rules:[checker.rule], run:() => runChecker(root, checker, batch)};
    },
  };
}
