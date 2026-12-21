import { dirname, resolve } from 'node:path';

export const reviewLevels = ['standard', 'deep'];
const methods = ['lint', 'signal', 'type-api', 'review', 'behavior'];
const reasoningLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const nonEmptyString = value => typeof value === 'string' && value.length > 0;
const stringList = value => Array.isArray(value) && value.length > 0 && value.every(nonEmptyString);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function allowKeys(value, names, field) {
  if (!isObject(value)) { throw Error(`Expected object: ${field}`); }
  for (const key of Object.keys(value)) {
    if (!names.includes(key)) { throw Error(`Unknown ${field} key: ${key}`); }
  }
}

function checkReviewBudget(value, field) {
  if (value === undefined) { return; }
  const limits = {timeoutMs:600_000, toolCalls:200};
  allowKeys(value, Object.keys(limits), field);
  for (const [key, count] of Object.entries(value)) {
    if (!Number.isInteger(count) || count < 1 || count > limits[key]) {
      throw Error(`Expected an integer from 1 to ${limits[key]}: ${field}.${key}`);
    }
  }
}

function checkGlobs(value, field) {
  if (!stringList(value)) { throw Error(`Expected a non-empty array of glob patterns: ${field}`); }
}

function checkArgs(value, field) {
  if (value === undefined) { return; }
  if (!Array.isArray(value) || !value.every(arg => typeof arg === 'string')) { throw Error(`Expected an array of strings: ${field}`); }
}

function namedEntries(value, field, parse) {
  if (value === undefined) { return []; }
  if (!isObject(value)) { throw Error(`Expected object: ${field}`); }
  return Object.entries(value).map(([name, entry]) => [name, parse(entry, `${field}.${name}`, name)]);
}

export function parseModel(model, field, inline = false) {
  if (!isObject(model)) { throw Error(`Expected object: ${field}`); }
  if (!['decision', 'llm', 'agent'].includes(model.type)) { throw Error(`Expected decision, llm or agent: ${field}.type`); }
  if (model.thinkingLevel !== undefined && (model.type === 'decision' || !reasoningLevels.includes(model.thinkingLevel))) {
    throw Error(`Expected a supported reasoning level for an LLM or agent: ${field}.thinkingLevel`);
  }
  if (!inline && !('provider' in model || 'modelId' in model)) {
    if (model.type === 'agent') { throw Error(`Agent needs a provider/model ID: ${field}`); }
    if (typeof model.command !== 'string' || !model.command.trim()) { throw Error(`Expected a non-blank command: ${field}.command`); }
    return model;
  }

  allowKeys(model, ['type', 'provider', 'modelId', 'thinkingLevel', 'env', 'timeoutMs', 'maxContextChars'], field);
  let {provider, modelId} = model;
  if (provider === undefined && typeof modelId === 'string') {
    const slash = modelId.indexOf('/');
    if (slash > 0) { [provider, modelId] = [modelId.slice(0, slash), modelId.slice(slash + 1)]; }
  }
  if (typeof modelId !== 'string' || !/^\S+$/.test(modelId)) { throw Error(`Expected a model ID without whitespace: ${field}.modelId`); }
  if (typeof provider !== 'string' || !/^\S+$/.test(provider)) { throw Error(`Expected a provider or provider/modelId shorthand: ${field}.provider`); }
  return {...model, provider, modelId};
}

function parseCheck(check, field) {
  allowKeys(check, ['command', 'args', 'cwd', 'paths', 'method'], field);
  if (!nonEmptyString(check.command)) { throw Error(`Expected a non-empty string: ${field}.command`); }
  checkGlobs(check.paths, `${field}.paths`);
  if (!['lint', 'behavior', 'type-api'].includes(check.method)) { throw Error(`Expected lint, behavior or type-api: ${field}.method`); }
  if (check.cwd !== undefined && typeof check.cwd !== 'string') { throw Error(`Expected a string: ${field}.cwd`); }
  checkArgs(check.args, `${field}.args`);
  return check;
}

function parseChecker(checker, field, id, cwd) {
  allowKeys(checker, ['rule', 'paths', 'command', 'args'], field);
  if (!id.trim()) { throw Error(`Expected a non-blank checker name: ${field}`); }
  if (!nonEmptyString(checker.rule)) { throw Error(`Expected a non-empty rule ID: ${field}.rule`); }
  if (!nonEmptyString(checker.command)) { throw Error(`Expected a command: ${field}.command`); }
  checkGlobs(checker.paths, `${field}.paths`);
  checkArgs(checker.args, `${field}.args`);
  const command = /[\\/]/.test(checker.command) ? resolve(cwd, checker.command) : checker.command;
  return {...checker, id, command, args: checker.args ?? [], cwd};
}

function checkReviewOptions(review, field) {
  allowKeys(review, ['unit', 'trigger', 'scans', 'level', 'budget'], field);
  if (review.level !== undefined && !reviewLevels.includes(review.level)) {
    throw Error(`Expected standard or deep: ${field}.level`);
  }
  if (review.unit !== undefined && !['finding', 'scan'].includes(review.unit)) {
    throw Error(`Expected finding or scan: ${field}.unit`);
  }
  checkReviewBudget(review.budget, `${field}.budget`);
}

function normalizeReview(rule, field) {
  if (rule.review !== undefined) { checkReviewOptions(rule.review, `${field}.review`); }
  if (rule.reviewBudget === undefined) { return rule; }
  const {reviewBudget, review, ...rest} = rule;
  if (review?.budget !== undefined) { throw Error(`Use either ${field}.review.budget or ${field}.reviewBudget, not both.`); }
  checkReviewBudget(reviewBudget, `${field}.reviewBudget`);
  return {...rest, review:{...review, budget:reviewBudget}};
}

export function validateReview(rule) {
  const {id, review, paths} = rule;
  if (paths !== undefined) {
    checkGlobs(paths, `${id}.paths`);
    if (paths.includes('!')) { throw Error(`Expected a glob after ! in ${id}.paths`); }
    if (!rule.scope.length && !rule.checkers?.length && !rule.methods.includes('review')) {
      throw Error(`${id}.paths requires a checker or the review method`);
    }
  }
  if (review === undefined) { return; }
  const field = `${id}.review`;
  checkReviewOptions(review, field);
  if (review.unit !== 'scan') {
    if (review.trigger !== undefined || review.scans !== undefined || review.budget !== undefined) {
      throw Error(`${field}.trigger, scans and budget require unit "scan"`);
    }
    return;
  }
  if (!rule.methods.includes('review')) { throw Error(`${field} requires the review method`); }
  if (!['candidates', 'always'].includes(review.trigger)) { throw Error(`Expected candidates or always: ${field}.trigger`); }
  if (review.scans !== undefined && (!stringList(review.scans) || !review.scans.every(scan => ['diff', 'checkout'].includes(scan)))) {
    throw Error(`Expected a non-empty array of diff or checkout: ${field}.scans`);
  }
  if (review.trigger === 'always' && !paths) { throw Error(`${field}.trigger "always" requires paths`); }
  if (review.trigger === 'candidates' && !rule.scope.length && !rule.checkers?.length) {
    throw Error(`${field}.trigger "candidates" requires a checker`);
  }
}

function parseExtraRule(rule, index) {
  const field = `extraRules[${index}]`;
  allowKeys(rule, ['id', 'title', 'paths', 'methods', 'why', 'question', 'boundary', 'remediation', 'model', 'checks', 'review', 'reviewBudget'], field);
  for (const key of ['id', 'title', 'question', 'boundary', 'why']) {
    if (typeof rule[key] !== 'string' || !rule[key].trim()) { throw Error(`Expected a non-blank string: ${field}.${key}`); }
  }
  if (!stringList(rule.methods) || !rule.methods.every(method => methods.includes(method))) {
    throw Error(`Expected one or more of ${methods.join(', ')} in an array: ${field}.methods`);
  }
  if (rule.checks !== undefined && !stringList(rule.checks)) { throw Error(`Expected a non-empty array of command check names: ${field}.checks`); }
  return [rule.id, {...normalizeReview(rule,field), scope: [], enabled: true, checks: rule.checks ?? []}];
}

function parseOverride(override, field) {
  allowKeys(override, ['enabled', 'model', 'checks', 'paths', 'review', 'reviewBudget'], field);
  return normalizeReview(override,field);
}

function parseSettings(profile) {
  const settings = {};
  checkReviewBudget(profile.reviewBudget, 'reviewBudget');
  if (profile.reviewBudget !== undefined) { settings.reviewBudget = profile.reviewBudget; }
  for (const field of ['include', 'exclude']) {
    if (profile[field] === undefined) { continue; }
    checkGlobs(profile[field], field);
    settings[field] = profile[field];
  }
  if (profile.modelAdapter !== undefined) {
    const adapter = profile.modelAdapter;
    allowKeys(adapter, ['command', 'args'], 'modelAdapter');
    if (typeof adapter.command !== 'string' || !adapter.command.trim()) { throw Error('Expected a non-blank modelAdapter.command'); }
    checkArgs(adapter.args, 'modelAdapter.args');
    settings.modelAdapter = adapter;
  }
  if (profile.frontendWorkspace !== undefined) {
    if (typeof profile.frontendWorkspace !== 'string') { throw Error('Expected a string: frontendWorkspace'); }
    settings.frontendWorkspace = profile.frontendWorkspace;
  }
  return settings;
}

export function parseLayer({path, profile}, version) {
  try {
    allowKeys(profile, ['version', 'requires', 'frontendWorkspace', 'include', 'exclude', 'rules', 'extraRules', 'models', 'modelAdapter', 'checks', 'checkers', 'reviewBudget'], 'profile');
    if (profile.version !== 1 || (profile.requires && profile.requires !== version)) {
      throw Error(`Incompatible profile version or CLI requirement (installed ${version})`);
    }
    const settings = parseSettings(profile);
    const extras = profile.extraRules ?? [];
    if (!Array.isArray(extras)) { throw Error('Expected an array: extraRules'); }
    const cwd = dirname(path);
    return {
      path, settings,
      models: namedEntries(profile.models, 'models', (entry, field) => parseModel(entry, field)),
      checks: namedEntries(profile.checks ?? {}, 'checks', parseCheck),
      checkers: namedEntries(profile.checkers, 'checkers', (entry, field, id) => parseChecker(entry, field, id, cwd)),
      extraRules: extras.map(parseExtraRule),
      overrides: namedEntries(profile.rules, 'rules', parseOverride),
    };
  } catch (error) {
    throw Error(`${path}: ${error.message}`);
  }
}
