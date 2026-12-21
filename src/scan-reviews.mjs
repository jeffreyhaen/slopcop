import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { includedPaths, matchesRulePath } from './rule-scope.mjs';

export const scanKinds = ['diff', 'checkout'];
export const isScanReview = rule => rule.review?.unit === 'scan';
const inRanges = (line, ranges) => ranges.some(([first, last]) => line >= first && line <= last);

function budgetFor(profile, rule) {
  const timeoutMs = profile.modelByRule.get(rule.id)?.timeoutMs;
  return {...profile.reviewBudget, ...(timeoutMs !== undefined && {timeoutMs}), ...rule.review.budget};
}

export function planScanReviews(profile, hints, incomplete, scan, aiReview) {
  const reports = [];
  const jobs = [];
  for (const rule of profile.rules.filter(isScanReview)) {
    const {trigger, scans = scanKinds} = rule.review;
    const report = {id:rule.id, scan:scan.kind, trigger, files:0, candidates:0, count:0};
    reports.push(report);
    if (!rule.enabled || !scans.includes(scan.kind)) {
      report.skipped = rule.enabled ? 'scan-not-enabled' : 'rule-disabled';
      continue;
    }
    const files = rule.paths ? new Map([...scan.files].filter(([path]) => matchesRulePath(rule, path))) : scan.files;
    const candidates = hints.filter(hint => hint.id === rule.id && hint.kind === 'review').filter(({path, line}) => {
      const file = files.get(path);
      return file && (inRanges(line, file.ranges) || file.deletions.some(anchor => Math.max(1, anchor) === line));
    }).map(({path, line, message}) => ({path, line, message}));
    Object.assign(report, {files:files.size, candidates:candidates.length});
    if (!aiReview) { report.skipped = 'models-not-enabled'; }
    else if (!rule.model) { report.skipped = 'no-model-assigned'; }
    else if (trigger === 'candidates' && incomplete.has(rule.id)) { report.skipped = 'checker-failed'; }
    else if (!files.size) { report.skipped = 'no-matching-files'; }
    else if (trigger === 'candidates' && !candidates.length) { report.skipped = 'no-candidates'; }
    else {
      const budget = report.budget = budgetFor(profile, rule);
      const request = {kind:scan.kind, revision:scan.revision, trigger, paths:includedPaths(rule), files:files.size, candidates:candidates.length, budget};
      jobs.push({item:report, rule, scan:{files, candidates, request}});
    }
  }
  return {reports, jobs};
}

export async function withScanIndex(jobs, run) {
  if (!jobs.length) { return run(); }
  const dir = mkdtempSync(join(tmpdir(), 'slopcop-scan-'));
  try {
    const groups = Map.groupBy(jobs, job => JSON.stringify(job.rule.paths));
    for (const [i,group] of [...groups.values()].entries()) {
      const index = join(dir, `${i}.json`);
      const files = Object.fromEntries(group[0].scan.files);
      const candidates = Object.fromEntries(group.map(job => [job.rule.id, job.scan.candidates]));
      writeFileSync(index, JSON.stringify({files,candidates}), {mode:0o600});
      group.forEach(job => { job.scan.request.index = index; });
    }
    return await run();
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}

function clean(value) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 480) : '';
}

export function usageFields(usage) {
  const keys = ['toolCalls', 'textBytes', 'tokens', 'turns', 'modelMs', 'toolMs'];
  const valid = keys.filter(key => Number.isSafeInteger(usage?.[key]) && usage[key] >= 0);
  return valid.length ? {usage:Object.fromEntries(valid.map(key => [key, usage[key]]))} : {};
}

export function scanReviewResult(result, scan) {
  const invalid = () => Error('Invalid scan review response. Expected verdict, coverage and findings with valid scan locations.');
  if (!['clear', 'concern', 'unknown'].includes(result?.verdict) || !['complete', 'partial'].includes(result.coverage) ||
      !Array.isArray(result.findings) || (result.reason !== undefined && typeof result.reason !== 'string') ||
      (result.verdict === 'concern') !== (result.findings.length > 0)) { throw invalid(); }

  const {budgetStop} = result;
  if (budgetStop !== undefined && budgetStop !== 'tool-calls') {
    throw Error('Invalid scan review budgetStop. Expected "tool-calls".');
  }
  const diff = scan.request.kind === 'diff';
  const unique = new Map();
  let rejected = 0;
  for (const finding of result.findings) {
    const {path, line, side, reason} = finding ?? {};
    const file = scan.files.get(path);
    const message = clean(reason);
    if (!file || !message || !Number.isSafeInteger(line) ||
        (side !== undefined && !(diff && ['old', 'new'].includes(side))) ||
        !inRanges(line, side === 'old' ? file.removed : file.ranges)) {
      rejected++;
      continue;
    }
    const location = diff ? {path, line, side:side ?? 'new'} : {path, line};
    const entry = {...location, reason:message};
    unique.set(JSON.stringify(entry), entry);
  }
  const findings = [...unique.values()];
  if (result.findings.length && !findings.length) { throw invalid(); }
  const coverage = rejected || budgetStop ? 'partial' : result.coverage;
  const verdict = coverage === 'partial' && !findings.length ? 'unknown' : result.verdict;
  const reason = clean(result.reason);
  const detail = [rejected ? `${rejected} out-of-scope or invalid finding(s) discarded.` : '', reason].filter(Boolean).join(' ').slice(0, 480);
  return {verdict, coverage, findings, ...(detail && {reason:detail}), ...(budgetStop && {budgetStop}), ...usageFields(result.usage)};
}

export function addScanFindings(findings, reports) {
  for (const report of reports) {
    if (!report.assessment?.findings) { continue; }
    const {findings: reviewed, ...assessment} = report.assessment;
    const {coverage, usage, reason, budgetStop, ...selection} = assessment;
    for (const {reason:message, ...location} of reviewed) {
      findings.push({id:report.id, ...location, kind:'warning', source:'ai-review', message, assessment:{...selection, verdict:'concern'}});
    }
    report.count = reviewed.length;
    report.assessment = assessment;
  }
}
