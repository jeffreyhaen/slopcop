#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadProfile, version } from './src/profile.mjs';
import { check } from './src/check.mjs';
import { gitRoot } from './src/worktree.mjs';
import { isScanReview, scanKinds } from './src/scan-reviews.mjs';
import { reviewLevels } from './src/profile-schema.mjs';

const help = `slopcop ${version}
  list           [--repo PATH] [--config trusted.json] [--json]
  check checkout [check options]
  check diff     [--base REF] [check options]

checkout scans all supported tracked and nonignored files (default mode: ai).
diff scans changes from the merge base with REF through the working tree, including
nonignored untracked files (default mode: fast). REF defaults to local origin/HEAD or HEAD.

Check options:
  --repo PATH  --config trusted.json  --json  --mode fast|ai  --level standard|deep
  --verbose  --show-reviews  --debug  --commands  --checkpoint PATH

--mode fast skips AI review; --mode ai also runs configured model assessments and shows progress on stderr.
--level selects only that AI review level, not both. Omit it in AI mode to run all levels. Static checks always run.
--verbose adds per-rule status, coverage and AI review timings to the text report.
--show-reviews shows all finding questions and scan review statuses without changing AI review settings.
--debug shows all findings and model diagnostics without changing AI review settings.
--checkpoint PATH saves completed AI reviews and reuses them on the same scan.
--commands executes explicitly configured build, lint or behavior commands.

No rules, checkers or adapters are included. Define extraRules or load a trusted checkerBundle
in your user profile. Configure modelAdapter for provider/model reviews.
Loads .slopcop/profile.json from your home and the repository, then optional --config.
To run a discovered repository profile, trust its root in your user profile (trustedRepositories)
or explicitly select that profile with --config. Only scan trusted checkouts.

Exit 0: no blocking result; 1: hard finding or command failed; 2: execution failure.`;

function visibleReport(report, showReviews) {
  const hiddenReviewOutcomes = {clear:0, unknown:0, unassessed:0};
  const findings = showReviews ? report.findings : report.findings.filter(f => {
    const verdict = f.assessment?.verdict;
    if (f.kind !== 'review' || f.assessment?.status === 'unavailable') { return true; }
    hiddenReviewOutcomes[verdict === 'clear' || verdict === 'unknown' ? verdict : 'unassessed']++;
    return false;
  });
  return {...report,findings,hiddenReviews:report.findings.length - findings.length,hiddenReviewOutcomes};
}

function scanBudgetDetails({budget, assessment}, verbose) {
  if (!budget) { return ''; }
  switch (assessment?.budgetStop) {
    case 'timeout': return `; timeout after ${budget.timeoutMs / 1000} s`;
    case 'tool-calls': return `; tool call budget reached (${assessment.usage?.toolCalls ?? budget.toolCalls}/${budget.toolCalls})`;
    default: return verbose ? `; budget ${budget.timeoutMs / 1000} s, ${budget.toolCalls} tool calls` : '';
  }
}

function reviewStats(stats) {
  const time = ms => ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`;
  const parts = [`reviews: ${stats.reviews}`, `attempts: ${stats.attempts}`, `runtime: ${time(stats.durationMs)}`, `queued: ${time(stats.queueMs)}`];
  if (stats.modelMs !== undefined) { parts.push(`model: ${time(stats.modelMs)}`); }
  if (stats.toolMs !== undefined) { parts.push(`tools: ${time(stats.toolMs)}`); }
  if (stats.turns !== undefined) { parts.push(`turns: ${stats.turns}`); }
  if (stats.toolCalls !== undefined) { parts.push(`tool calls: ${stats.toolCalls}`); }
  if (stats.tokens !== undefined) { parts.push(`tokens: ${stats.tokens}`); }
  return parts.join(', ');
}

function outputRules(report) {
  console.log(`SlopCop ${version} | ${report.revision?.slice(0,10) ?? 'all files'} → working tree`);
  for (const r of report.rules) {
    console.log(`${r.id.padEnd(16)} ${r.status}${r.count ? ` (${r.count})` : ''}${r.unverified.length ? `; ${r.unverified.join(', ')} not verified` : ''}`);
    if (r.reviewStats) { console.log(`  AI: ${reviewStats(r.reviewStats)}`); }
  }
}

function outputDeferred(rules, verbose) {
  const deferred = rules.filter(r => r.deferred && (verbose || r.deferred.candidates));
  if (!deferred.length) { return; }
  console.log(`Deferred AI reviews (${deferred[0].deferred.level}):`);
  for (const {id, deferred:{candidates}} of deferred) {
    console.log(`  ${id}  ${candidates} candidate${candidates === 1 ? '' : 's'}`);
  }
}

function assessmentOutcome(assessment) {
  if (assessment?.status === 'not-requested') { return 'not assessed (AI review disabled)'; }
  if (assessment?.status === 'deferred') { return `deferred (${assessment.level})`; }
  return assessment?.verdict ?? assessment?.status;
}

function output(report, {verbose, aiReview, showReviews}) {
  const kinds = ['error', 'warning', 'review'];
  const findings = report.findings.toSorted((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
  for (const f of findings) {
    const a = f.assessment;
    const outcome = assessmentOutcome(a);
    const source = f.source === 'ai-review' ? 'AI review; ' : '';
    let model = '';
    if (a?.modelId) { model = `${a.provider}/${a.modelId}: `; }
    else if (a?.model) { model = `${a.model}: `; }
    const path = f.path.replace(/[\p{Cc}\p{Cf}]/gu, char => `\\u{${char.codePointAt(0).toString(16)}}`);
    const location = `${path}:${f.line}${f.side === 'old' ? ' (old)' : ''}`;
    console.log(`${f.kind.toUpperCase()} ${f.id} ${location}  ${f.message}${a ? ` [${source}${model}${outcome}${a.reason ? ': ' + a.reason : ''}]` : ''}`);
    if (f.remediation) { console.log(`  Remediation: ${f.remediation}`); }
    if (f.debug) { console.log(`  DEBUG ${JSON.stringify(f.debug)}`); }
  }
  for (const review of report.scanReviews ?? []) {
    const a = review.assessment;
    if (!(verbose || showReviews || a?.coverage === 'partial' || a?.verdict === 'unknown' || a?.status === 'unavailable')) { continue; }
    const status = a?.coverage === 'partial' ? `${a.verdict} (partial coverage)` : a?.verdict ?? a?.status ?? `not run (${review.skipped})`;
    console.log(`SCAN REVIEW ${review.id}: ${status}${scanBudgetDetails(review, verbose)}; ${review.candidates} candidate(s), ${review.count} finding(s)${review.reused ? '; reused' : ''}${a?.reason ? ` — ${a.reason}` : ''}`);
    if (review.debug) { console.log(`  DEBUG ${JSON.stringify(review.debug)}`); }
  }
  for (const c of report.commands) { console.log(`CHECK ${c.name}: ${c.status}${c.detail ? '\n'+c.detail : ''}`); }
  for (const error of report.failures) { console.error(`INCOMPLETE ${error}`); }
  if (verbose) { outputRules(report); }
  if (report.level) { outputDeferred(report.rules,verbose); }
  const summary = [];
  if (report.failures.length) { summary.push('Check incomplete'); }
  for (const kind of kinds) {
    const count = findings.filter(f => f.kind === kind).length;
    if (count) { summary.push(`${count} ${kind === 'review' ? 'review question' : kind}${count === 1 ? '' : 's'}`); }
  }
  if (!findings.length && !report.failures.length) {
    if (!report.files) { summary.push('No files checked'); }
    else if (report.hiddenReviews) { summary.push('No visible findings'); }
    else { summary.push('No findings'); }
  }
  summary.push(report.files ? `${report.files} ${report.files === 1 ? 'file' : 'files'} in scope` : 'no files matched the check scope');
  if (report.hiddenReviews) {
    const outcomes = Object.entries(report.hiddenReviewOutcomes).filter(([,count]) => count).map(([outcome,count]) => `${count} ${outcome}`).join(', ');
    summary.push(`review questions hidden: ${report.hiddenReviews} (${outcomes}; use --show-reviews to show)`);
  }
  if (report.level) { summary.push(`AI level: ${report.level}`); }
  if (aiReview || verbose) { summary.push(`model assessments attempted: ${report.modelCalls}`); }
  if (report.modelReused) { summary.push(`reused assessments: ${report.modelReused}`); }
  summary.push(`exit ${report.exit}`);
  console.log(summary.join(' · '));
}

async function listRules(v) {
  let root;
  if (v.repo) { root = gitRoot(v.repo); }
  else { try { root = gitRoot('.'); } catch {} }
  const profile = await loadProfile(v.config,{root});
  if (v.json) { console.log(JSON.stringify(profile.rules,null,2)); return; }
  for (const r of profile.rules) {
    const scan = isScanReview(r) && `per scan (${r.review.trigger}; ${(r.review.scans ?? scanKinds).join(', ')})`;
    const unit = scan || (r.route?.type === 'agent' ? 'per finding' : '');
    const route = r.route ? `${r.route.type}${unit ? ` · ${unit}` : ''}: ${r.route.provider ? `${r.route.provider}/${r.route.modelId}` : r.model}${r.route.thinkingLevel ? `, ${r.route.thinkingLevel}` : ''}` : scan && `${scan}: model off`;
    const level = r.review ? ` · level: ${r.review.level}` : '';
    console.log(`${r.id.padEnd(16)} ${r.enabled ? r.methods.join(' + ') : 'disabled'} | ${r.title}${route ? ` [${route}${level}]` : ''}`);
  }
}

async function main() {
  const {values:v,positionals:args} = parseArgs({allowPositionals:true,options:{repo:{type:'string'},base:{type:'string'},config:{type:'string'},mode:{type:'string'},level:{type:'string'},checkpoint:{type:'string'},verbose:{type:'boolean'},'show-reviews':{type:'boolean'},debug:{type:'boolean'},commands:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean',short:'h'}}});
  const [command, scope] = args;
  if (v.help || !args.length) { console.log(help); return; }
  if (command === 'list' && v.level !== undefined) { throw Error('--level is only valid for AI checks.'); }
  if (command === 'list' && args.length === 1) { return listRules(v); }
  if (command !== 'check' || args.length !== 2 || !['checkout','diff'].includes(scope)) { throw Error('Expected list, check checkout, or check diff. See --help.'); }
  const all = scope === 'checkout';
  if (all && v.base !== undefined) { throw Error('--base is only valid with check diff.'); }
  const mode = v.mode ?? (all ? 'ai' : 'fast');
  if (!['fast','ai'].includes(mode)) { throw Error('--mode must be fast or ai.'); }
  if (v.level !== undefined && !reviewLevels.includes(v.level)) { throw Error('--level must be standard or deep.'); }
  if (v.level !== undefined && mode !== 'ai') { throw Error('--level requires AI mode (--mode ai).'); }
  if (v.checkpoint !== undefined && (!v.checkpoint.trim() || mode !== 'ai')) { throw Error('--checkpoint needs a path and AI mode.'); }
  const root = gitRoot(v.repo ?? '.');
  const profile = await loadProfile(v.config,{root,execute:true});
  let lastProgress = -Infinity;
  const onAiProgress = (processed,total) => {
    const now = performance.now();
    if (processed !== 0 && processed !== total && now - lastProgress < 5000) { return; }
    console.error(`AI reviews: ${processed}/${total} processed`);
    lastProgress = now;
  };
  const report = await check(root,profile,{...v,all,aiReview:mode === 'ai',onAiProgress});
  const visible = visibleReport(report,v['show-reviews'] || v.debug);
  if (v.json) { console.log(JSON.stringify(visible,null,2)); } else { output(visible,{verbose:v.verbose || v.debug,aiReview:mode === 'ai',showReviews:v['show-reviews']}); }
  process.exitCode = report.exit;
}

try { await main(); } catch (error) { console.error(`SlopCop: ${error.message}`); process.exitCode = 2; }
