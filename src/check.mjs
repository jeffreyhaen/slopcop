import { spawnSync } from 'node:child_process';
import { matchesGlob, resolve } from 'node:path';
import { assessFindings, matchesLevel } from './assessments.mjs';
import { analyzers } from './analyzers.mjs';
import { sources } from './worktree.mjs';
import { addScanFindings, isScanReview, planScanReviews, scanKinds } from './scan-reviews.mjs';
import { version } from './profile.mjs';
import { includedPaths, matchesRulePath } from './rule-scope.mjs';

const matches = (path, globs) => globs?.some(glob => matchesGlob(path, glob));

function isPathReview(rule) {
  return rule.paths && !rule.scope.length && !rule.checkers?.length && !isScanReview(rule);
}

function reviewFindings(rules, files) {
  const findings = [];
  for (const rule of rules) {
    for (const file of files.filter(file => matchesRulePath(rule, file.path))) {
      addFileReviews(findings, rule, file);
    }
  }
  return findings;
}

function addFileReviews(findings, rule, file) {
  const lines = file.text.split(/\r?\n/);
  for (const [line, end] of file.ranges) {
    const start = Math.max(0, line - 3);
    const context = lines.slice(start, Math.min(end + 2, line + 78))
      .map((text, index) => `${start + index + 1} | ${text}`).join('\n');
    findings.push({id: rule.id, path: file.path, line, kind: 'review', message: `Changed lines ${line}–${end}: ${rule.question}`, context});
  }
}

function runCommand(root, name, check, files, enabled, failures) {
  const result = {name, method: check.method, status: 'not-applicable'};
  if (!files.some(file => matches(file.path, check.paths))) { return result; }
  if (!enabled) { return {...result, status: 'not-run'}; }

  const run = spawnSync(check.command, check.args ?? [], {
    cwd: resolve(root, check.cwd ?? '.'), shell: false, timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  if (run.error || run.status === null) {
    failures.push(`${name}: ${run.error?.code ?? run.signal ?? 'could not execute'}`);
    return {...result, status: 'unavailable'};
  }
  if (run.status === 0) { return {...result, status: 'passed'}; }
  const detail = `${run.stderr || ''}\n${run.stdout || ''}`.trim().slice(-2000);
  return {...result, status: 'failed', detail};
}

function ruleStatus({enabled, applies, incomplete, commands, count}) {
  if (!enabled) { return 'disabled'; }
  if (!applies) { return 'not-applicable'; }
  if (incomplete || commands.some(c => c.status === 'unavailable')) { return 'incomplete'; }
  if (commands.some(c => c.status === 'failed')) { return 'command-failed'; }
  if (count) { return 'findings'; }
  if (commands.some(c => c.status === 'not-run')) { return 'command-not-run'; }
  if (commands.length) { return 'command-passed'; }
  return 'no-candidates';
}

function summarizeRule(rule, analysis, findings, commands, files, scanReview) {
  const relevant = commands.filter(c => rule.checks.includes(c.name) && c.status !== 'not-applicable');
  const applies = analysis.applicable.has(rule.id) || relevant.length > 0 || scanReview?.files > 0 ||
    (isPathReview(rule) && files.some(file => matchesRulePath(rule, file.path)));
  const matchesRule = findings.filter(f => f.id === rule.id);
  const count = matchesRule.length;
  const assessment = scanReview?.assessment;
  const incomplete = analysis.incomplete.has(rule.id) || assessment?.status === 'unavailable' || assessment?.coverage === 'partial';
  let status = ruleStatus({enabled: rule.enabled, applies, incomplete, commands: relevant, count});
  if (status === 'no-candidates' && scanReview) { status = assessment?.verdict ?? scanReview.skipped; }
  const unverified = rule.enabled && applies ? rule.methods.filter(method =>
    ['behavior', 'type-api'].includes(method) && !relevant.some(c => c.method === method && c.status === 'passed')) : [];
  const summary = {id: rule.id, status, count, checks: rule.checks, unverified};
  if (scanReview?.skipped === 'level-not-selected' || matchesRule.some(f => f.assessment?.status === 'deferred')) {
    const candidates = scanReview?.candidates ?? analysis.findings.filter(f => f.id === rule.id && f.assessment?.status === 'deferred').length;
    summary.deferred = {level:rule.review.level, candidates};
  }
  return summary;
}

function applyAssessments(findings, rules) {
  for (const finding of findings) {
    if (finding.kind === 'review' && finding.assessment?.verdict !== 'concern') { continue; }
    if (finding.kind === 'review') {
      finding.kind = 'warning';
      finding.source = 'ai-review';
    }
    const remediation = rules.find(rule => rule.id === finding.id)?.remediation;
    if (remediation) { finding.remediation = remediation; }
  }
}

function exitCode({failures, findings, commands}) {
  if (failures.length) { return 2; }
  if (findings.some(f => f.kind === 'error') || commands.some(c => c.status === 'failed')) { return 1; }
  return 0;
}

export async function check(root, profile, options) {
  const active = profile.rules.filter(rule => rule.enabled);
  const runtime = analyzers(root, profile, active, profile.builtinAnalyzers);
  const commandNames = [...new Set(active.flatMap(rule => rule.checks))];
  const inProfile = path => !matches(path, profile.exclude) && (!profile.include || matches(path, profile.include));
  const kind = options.all ? 'checkout' : 'diff';
  const pathRules = active.filter(isPathReview);
  const scanRules = active.filter(rule => isScanReview(rule) && (rule.review.scans ?? scanKinds).includes(kind));
  function select(path) {
    return inProfile(path) && (runtime.matches(path) || commandNames.some(name => matches(path, profile.checks[name].paths)) ||
      pathRules.some(rule => matchesRulePath(rule, path)));
  }
  const selectedRules = scanRules.filter(rule => includedPaths(rule) || rule.review.trigger === 'always' || (options.aiReview && rule.model && matchesLevel(rule,options.level)));
  const selectForReview = scanRules.length ? path => inProfile(path) && selectedRules.some(rule => matchesRulePath(rule, path)) : undefined;
  const {files, revision, review} = sources(root, options.base, options.all, select, runtime.acceptsDeletionOnly, selectForReview);
  const commandAndReviewFiles = files.filter(f => f.ranges.length || runtime.acceptsNativeDeletionOnly(f.path));

  const analysis = await runtime.run(files);
  const failures = [...analysis.failures];
  if (!active.length) { failures.push('No active rules. Configure or enable at least one rule.'); }
  const scanIds = new Set(active.filter(isScanReview).map(rule => rule.id));
  const findings = analysis.findings.filter(f => f.kind !== 'review' || !scanIds.has(f.id)).concat(reviewFindings(pathRules, commandAndReviewFiles));
  const commands = commandNames.map(name => runCommand(root, name, profile.checks[name], commandAndReviewFiles, options.commands, failures));
  const scan = {kind, revision, files:review};
  const {reports, jobs} = planScanReviews(profile, analysis.findings, analysis.incomplete, scan, options.aiReview);
  const assessments = await assessFindings(findings, profile, {root}, {...options, revision, scan, scanJobs:jobs});
  addScanFindings(findings, reports);
  applyAssessments(findings, active);
  for (const failure of assessments.failures) { failures.push(failure); }

  const rules = profile.rules.map(rule => summarizeRule(rule, analysis, findings, commands, commandAndReviewFiles, reports.find(report => report.id === rule.id)));
  for (const rule of rules) { rule.reviewStats = assessments.statsByRule.get(rule.id); }
  const report = {version, revision, files: Math.max(files.length, review.size), rules, commands, findings, failures, modelCalls: assessments.calls};
  if (options.level) { report.level = options.level; }
  if (reports.length) { report.scanReviews = reports; }
  if (options.checkpoint) { report.modelReused = assessments.reused; }
  report.exit = exitCode(report);
  return report;
}
