import { setTimeout as delay } from 'node:timers/promises';
import { evaluate } from './models.mjs';
import { reviewCheckpoint } from './review-checkpoint.mjs';
import { isScanReview, withScanIndex } from './scan-reviews.mjs';

const concurrency = 5;
const failureLimit = 3;
const cooldownMs = 5_000;
const transient = new Set(['provider','timeout','rate-limit']);

function addTotals(totals, values) {
  for (const [key, value] of Object.entries(values)) { totals[key] = (totals[key] ?? 0) + value; }
}

export function matchesLevel(rule, level) {
  return !level || rule.review.level === level;
}

function planReview(item, rule, options, scan) {
  const debug = options.debug ? (item.debug = {}) : undefined;
  if (item.kind === 'error' || !rule.model) {
    if (debug) { debug.skipped = item.kind === 'error' ? 'hard-finding' : 'no-model-assigned'; }
    return;
  }
  const { type, provider, modelId } = rule.route;
  const model = typeof rule.model === 'string' ? rule.model : `${provider}/${modelId}`;
  const selection = {model,...rule.route};
  if (!options.aiReview) {
    if (debug) { debug.skipped = 'models-not-enabled'; }
    item.assessment = {...selection,status:'not-requested'};
    return;
  }
  if (!matchesLevel(rule,options.level)) {
    if (debug) { debug.skipped = 'level-not-selected'; }
    if (scan) { item.skipped = 'level-not-selected'; }
    else { item.assessment = {...selection,status:'deferred',level:rule.review.level}; }
    return;
  }
  return {item, rule, debug, route:`${type}:${model}`, selection, scan};
}

function restoreReview(job, saved) {
  job.item.assessment = {...job.selection,status:'assessed',...saved};
  if (job.scan) { Object.assign(job.item,{reused:true,attempts:0}); }
  if (job.debug) { Object.assign(job.debug,{skipped:'checkpoint',answer:saved}); }
}

export async function assessFindings(findings, profile, workspace, options) {
  const rules = new Map(profile.rules.map(rule => [rule.id, rule]));
  const jobs = [];
  function schedule(item, rule, scan) {
    const job = planReview(item, rule, options, scan);
    if (job) { jobs.push(job); }
  }
  for (const item of findings) {
    const rule = rules.get(item.id);
    if (!isScanReview(rule)) { schedule(item, rule); }
  }
  for (const {item, rule, scan} of options.scanJobs ?? []) { schedule(item, rule, scan); }

  const checkpoint = options.checkpoint && jobs.length ? reviewCheckpoint(options.checkpoint,jobs,workspace,profile,options) : undefined;
  const providers = new Map();
  const statsByRule = new Map();
  for (const [index,job] of jobs.entries()) {
    const saved = checkpoint?.saved.get(index);
    if (saved) {
      restoreReview(job,saved);
      continue;
    }
    const { provider } = job.selection;
    if (!providers.has(provider)) { providers.set(provider, []); }
    providers.get(provider).push({...job,index});
  }
  const reused = checkpoint?.saved.size ?? 0;
  const failures = new Set();
  let checkpointFailed = false;
  let calls = 0;
  let processed = reused;
  const progress = () => options.onAiProgress?.(processed, jobs.length);
  if (jobs.length) { progress(); }
  function save(index,result) {
    if (!checkpoint || checkpointFailed) { return; }
    try { checkpoint.save(index,result); }
    catch (error) {
      checkpointFailed = true;
      failures.add(`Review checkpoint could not be updated: ${error.code ?? 'write failed'}`);
    }
  }
  async function runProvider(queue) {
    const priority = job => job.scan ? 1 : 0;
    queue.sort((a,b) => priority(b) - priority(a));
    const queued = performance.now();
    let next = 0;
    let resumeAt = 0;
    const streak = new Map();
    const unavailable = route => (streak.get(route) ?? 0) >= failureLimit;
    function claim() {
      if (next === queue.length) { return; }
      return {...queue[next++],usage:{},attempt:0,retryAt:0};
    }
    function shouldRetry(job,error) {
      job.failure = error;
      if (error.code === 'rate-limit') { resumeAt = performance.now() + cooldownMs; }
      if (job.attempt === 2 || !transient.has(error.code) || (job.scan && error.code === 'timeout')) { return false; }
      job.retryAt = performance.now() + 1_000;
      return true;
    }
    function recordFailure({item,selection,route,debug,failure,scan}) {
      item.assessment = {...selection,status:'unavailable'};
      if (!failure) {
        if (debug) { debug.skipped = 'route-failed-earlier'; }
        return;
      }
      const budgetTimeout = scan && failure.code === 'timeout';
      if (budgetTimeout) { item.assessment.budgetStop = 'timeout'; }
      if (!budgetTimeout && !unavailable(route)) {
        const count = (streak.get(route) ?? 0) + 1;
        streak.set(route,count);
        if (count === failureLimit) { failures.add(`Model ${route}: stopped after ${failureLimit} consecutive failed reviews.`); }
      }
      if (debug) { debug.error = failure.message; }
      failures.add(`Model ${route}: ${failure.message}`);
    }
    function finish(job,result) {
      const {index,item,debug,route,selection,attempt,started} = job;
      if (job.scan) { item.attempts = attempt; }
      if (attempt) {
        const timing = {attempts:attempt, queueMs:Math.round(started - queued), durationMs:Math.round(performance.now() - started)};
        if (debug) { Object.assign(debug,timing); }
        if (!statsByRule.has(item.id)) { statsByRule.set(item.id, {}); }
        addTotals(statsByRule.get(item.id), {reviews:1, ...timing, ...job.usage});
      }
      if (result) {
        if (!unavailable(route)) { streak.delete(route); }
        item.assessment = {...selection,status:'assessed',...result};
        save(index,result);
      } else {
        recordFailure(job);
      }
      processed++;
      progress();
    }
    async function worker() {
      let job = claim();
      while (job) {
        if (unavailable(job.route)) {
          finish(job);
          job = claim();
          continue;
        }
        const wait = Math.max(resumeAt,job.retryAt) - performance.now();
        if (wait > 0) { await delay(Math.ceil(wait)); continue; }
        job.started ??= performance.now();
        calls++;
        job.attempt++;
        let result;
        let retry = false;
        try { result = await evaluate(profile.modelByRule.get(job.rule.id),job.rule,job.item,workspace,job.debug,job.scan); }
        catch (error) { retry = shouldRetry(job,error); }
        const usage = (result ?? job.failure)?.usage;
        if (usage) { addTotals(job.usage, usage); }
        if (retry) { continue; }
        finish(job,result);
        job = claim();
      }
    }
    await Promise.all(Array.from({length:Math.min(concurrency,queue.length)}, worker));
  }
  const queues = [...providers.values()];
  const pendingScans = queues.flatMap(queue => queue.filter(job => job.scan));
  await withScanIndex(pendingScans, () => Promise.all(queues.map(runProvider)));
  return { calls, reused, statsByRule, failures:[...failures].sort() };
}
