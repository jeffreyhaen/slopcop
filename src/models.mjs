import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanReviewResult, usageFields } from './scan-reviews.mjs';

const adapterCwd = fileURLToPath(new URL('..', import.meta.url));
const baseEnv = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'];
const verdicts = ['clear', 'concern', 'unknown'];
const responseLimit = 16 * 1024;
const ruleLimits = { id: 256, title: 512, question: 2_000, boundary: 4_000 };
const findingLimits = { id: 256, path: 1_024, kind: 128, message: 2_000 };
const adapterErrors = new Map([
  ['setup', 'Model adapter setup failed. Check its arguments and installed dependencies.'],
  ['model', 'Model is not registered for the requested type. Check the provider, model ID, and adapter version.'],
  ['provider', 'Model request failed. Check provider credentials, account access, and service availability.'],
  ['rate-limit', 'Model provider rate limited the request.'],
  ['response', 'Model returned no usable assessment. Check that the backend supports the requested output.'],
]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pickText(source, limits, label, strict = false) {
  return Object.fromEntries(Object.entries(limits).map(([key, limit]) => {
    const value = source[key];
    if (typeof value !== 'string' || !value.length || (strict && (value.length > limit || !value.trim()))) {
      throw new Error(`Model ${label}.${key} must be a non-empty string${strict ? ` of at most ${limit} characters` : ''}.`);
    }
    if (key === 'path' && win32.isAbsolute(value)) { return [key, win32.basename(value).slice(0, limit)]; }
    return [key, value.slice(0, limit)];
  }));
}

function makeRequest({type, thinkingLevel}, rule, finding, maxContextChars, workspace) {
  if (!isObject(rule) || !isObject(finding)) { throw new Error('Model assessment needs a rule and finding.'); }
  const evidence = pickText(finding, findingLimits, 'finding');
  if (finding.line != null) {
    if (!Number.isSafeInteger(finding.line) || finding.line < 1) { throw new Error('Model finding.line must be a positive integer.'); }
    evidence.line = finding.line;
  }
  if (maxContextChars && finding.context != null) {
    if (typeof finding.context !== 'string') { throw new Error('Model finding.context must be a string.'); }
    if (finding.context.length) { evidence.context = finding.context.slice(0, maxContextChars); }
    if (finding.context.length > maxContextChars) { evidence.contextTruncated = true; }
  }
  return { version: 1, type, thinkingLevel, workspace: type === 'agent' ? workspace : undefined, rule: pickText(rule, ruleLimits, 'rule', true), finding: evidence };
}

function runAdapter(command, args, env, input, timeoutMs, limit) {
  return new Promise((resolve, reject) => {
    const startError = 'Could not start model adapter. Check the executable path and arguments.';
    let child;
    try {
      child = spawn(command, args, { cwd: adapterCwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      reject(new Error(startError));
      return;
    }
    let done = false;
    let size = 0;
    const chunks = [];
    const timer = setTimeout(() => finish(`Model adapter timed out after ${timeoutMs} ms. Check the backend or increase timeoutMs.`, undefined, 'timeout'), timeoutMs);
    function finish(message, output, code) {
      if (done) { return; }
      done = true;
      clearTimeout(timer);
      if (message) {
        try { child.kill('SIGKILL'); } catch {}
        child.stdin.destroy();
        child.stdout.destroy();
        child.unref();
        const error = new Error(message);
        error.code = code;
        reject(error);
      } else {
        resolve(output);
      }
    }
    child.on('error', () => finish(startError));
    child.stdin.on('error', () => finish('Could not send input to model adapter. Check that it reads stdin.'));
    child.stdout.on('error', () => finish('Could not read model adapter output. Check that it writes to stdout.'));
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { finish(`Model adapter output exceeds ${limit / 1024} KiB. Return one bounded JSON object.`); }
      else { chunks.push(chunk); }
    });
    child.once('close', (code) => {
      if (done) { return; }
      if (code !== 0) { finish('Model adapter exited unsuccessfully. Check its setup and provider access.'); }
      else { finish(null, Buffer.concat(chunks, size).toString('utf8')); }
    });
    child.stdin.end(input);
  });
}

export async function evaluate(profile, rule, finding, workspace, debug, scan) {
  if (!isObject(profile) || !['decision', 'llm', 'agent'].includes(profile.type)) {
    throw new Error('Model profile type must be "decision", "llm" or "agent".');
  }
  const { type, env = [], timeoutMs = type === 'agent' ? 120_000 : 30_000, maxContextChars = 4_000 } = profile;
  const { command, args = [] } = profile;
  if (profile.provider && !command) {
    throw new Error('No model adapter configured. Set modelAdapter in a trusted profile to run AI reviews.');
  }
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) {
    throw new Error('Model profile command must be an executable path or name.');
  }
  if (!Array.isArray(args) || ![...args].every((arg) => typeof arg === 'string' && !arg.includes('\0'))) {
    throw new Error('Model profile args must be an array of strings.');
  }
  if (!Array.isArray(env) || ![...env].every((name) => typeof name === 'string' && /^[a-z_][a-z_0-9]*$/i.test(name))) {
    throw new Error('Model profile env must list environment variable names, not values.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('Model profile timeoutMs must be an integer from 1 to 120000.');
  }
  if (!Number.isInteger(maxContextChars) || maxContextChars < 0 || maxContextChars > 12_000) {
    throw new Error('Model profile maxContextChars must be an integer from 0 to 12000.');
  }
  const childEnv = Object.create(null);
  for (const name of [...baseEnv, ...env]) {
    if (process.env[name] !== undefined) { childEnv[name] = process.env[name]; }
  }
  const input = scan ? {version:2, type, thinkingLevel:profile.thinkingLevel, workspace, rule:pickText(rule, ruleLimits, 'rule', true), scan:scan.request}
    : makeRequest(profile, rule, finding, maxContextChars, workspace);
  if (debug) {
    const {index, ...scope} = input.scan ?? {};
    debug.input = scan ? {rule:input.rule, scan:scope} : {rule:input.rule, finding:input.finding};
    if (profile.provider) { input.debug = true; }
  }
  const deadlineMs = scan?.request.budget.timeoutMs ?? timeoutMs;
  const output = await runAdapter(command, args, childEnv, `${JSON.stringify(input)}\n`, deadlineMs, scan ? 128 * 1024 : responseLimit);
  let result;
  try { result = JSON.parse(output); } catch {}
  if (debug && input.debug && isObject(result?.debug)) { debug.adapter = result.debug; }
  if (isObject(result) && Object.hasOwn(result, 'error')) {
    const error = new Error(adapterErrors.get(result.error) ?? 'Model adapter reported a failure. Check its setup and provider access.');
    error.code = result.error;
    Object.assign(error,usageFields(result.usage));
    throw error;
  }
  if (scan) {
    const answer = scanReviewResult(result, scan);
    if (debug) { debug.answer = answer; }
    return answer;
  }
  if (!isObject(result) || !verdicts.includes(result.verdict) || (type !== 'decision' && result.reason !== undefined && typeof result.reason !== 'string')) {
    throw new Error('Invalid model adapter response. Return a JSON object with verdict "clear", "concern", or "unknown" and an optional string reason.');
  }
  const verdict = result.verdict;
  if (debug) { debug.answer = {verdict, reason:type === 'decision' ? undefined : result.reason}; }
  const reason = type !== 'decision' && result.reason?.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 480);
  return {verdict, ...(reason && {reason}), ...usageFields(result.usage)};
}
