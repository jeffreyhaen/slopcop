import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync, realpathSync, truncateSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { version } from './profile.mjs';
import { reviewSources } from './review-sources.mjs';
import { scanReviewResult, usageFields } from './scan-reviews.mjs';

function readRecord(record, jobCount) {
  let entry;
  try { entry = JSON.parse(record); } catch {}
  if (!Number.isSafeInteger(entry?.index) || entry.index < 0 || entry.index >= jobCount ||
      !['clear','concern','unknown'].includes(entry.verdict) || (entry.reason !== undefined && typeof entry.reason !== 'string')) {
    throw Error('Invalid review checkpoint record.');
  }
  return entry;
}

export function reviewCheckpoint(path, jobs, workspace, profile, options) {
  const absolute = resolve(path);
  const file = join(realpathSync(dirname(absolute)), basename(absolute));
  const rel = relative(workspace.root, file);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) { throw Error('Review checkpoint must be outside the scanned checkout.'); }
  const hash = createHash('sha256');
  const add = value => hash.update(JSON.stringify(value)).update('\n');
  add([version,workspace,options.all,options.revision]);
  if (options.level) { add(options.level); }
  const hasScan = jobs.some(job => job.scan);
  if (hasScan) { add([...options.scan.files]); }
  for (const {item,rule,scan} of jobs) {
    const {debug,...evidence} = item;
    add([evidence,rule,profile.modelByRule.get(rule.id)]);
    if (scan) { add([scan.request,scan.candidates]); }
  }
  if (jobs.some(job => job.selection.type === 'agent')) {
    const { paths, lines } = reviewSources(workspace);
    for (const path of paths) { add([path,lines(path)]); }
  }
  const header = JSON.stringify({version:hasScan ? 2 : 1,scan:hash.digest('hex')});
  const saved = new Map();
  const existing = lstatSync(file,{throwIfNoEntry:false});
  if (!existing) {
    writeFileSync(file,`${header}\n`,{flag:'wx',mode:0o600});
  } else {
    if (!existing.isFile()) { throw Error('Expected a regular review checkpoint file.'); }
    const bytes = readFileSync(file);
    const end = bytes.lastIndexOf(10) + 1;
    const [stored,...records] = bytes.subarray(0,end).toString('utf8').trimEnd().split('\n');
    if (stored !== header) { throw Error('Review checkpoint does not match this scan. Use a new --checkpoint path.'); }
    for (const record of records) {
      const entry = readRecord(record,jobs.length);
      const {index,verdict,reason} = entry;
      const {scan} = jobs[index];
      saved.set(index,scan ? scanReviewResult(entry,scan) : {verdict,reason,...usageFields(entry.usage)});
    }
    if (end < bytes.length) { truncateSync(file,end); }
  }
  return {
    saved,
    save(index,result) { appendFileSync(file,`${JSON.stringify({index,...result})}\n`); },
  };
}
