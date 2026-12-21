import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pkg from '../package.json' with {type: 'json'};
import { profileLayers } from './profile-layers.mjs';
import { parseLayer, parseModel, validateReview } from './profile-schema.mjs';

export const version = pkg.version;

function mergeEntries(target, entries, kind, path) {
  for (const [id, value] of entries) {
    if (target.has(id)) { throw Error(`${path}: Duplicate ${kind}: ${id}`); }
    target.set(id, value);
  }
}

function mergeConfig(target, {reviewBudget, review, ...fields}) {
  Object.assign(target, fields);
  if (reviewBudget) { target.reviewBudget = {...target.reviewBudget, ...reviewBudget}; }
  if (review) {
    const budget = target.review?.budget;
    target.review = {...target.review, ...review};
    if (review.budget) { target.review.budget = {...budget, ...review.budget}; }
  }
}

function applyOverrides(rules, layer) {
  for (const [id, override] of layer.overrides) {
    const rule = rules.get(id);
    if (!rule) { throw Error(`${layer.path}: Unknown rule: ${id}`); }
    mergeConfig(rule, override);
  }
}

function mergeLayers(layers, builtinRules) {
  const rules = new Map(builtinRules.map(rule => [rule.id, {...rule, enabled: true, checks: rule.checks ?? []}]));
  const models = new Map();
  const checks = new Map();
  const checkers = new Map();
  const settings = {frontendWorkspace: '.'};

  for (const layer of layers) {
    mergeEntries(models, layer.models, 'model', layer.path);
    mergeEntries(checks, layer.checks, 'command check', layer.path);
    mergeEntries(checkers, layer.checkers, 'checker', layer.path);
    mergeEntries(rules, layer.extraRules, 'rule ID', layer.path);
    applyOverrides(rules, layer);
    mergeConfig(settings, layer.settings);
  }
  return {rules, models, checks, checkers, settings};
}

function resolveModel(rule, models) {
  if (typeof rule.model === 'object' && !Array.isArray(rule.model)) {
    return parseModel(rule.model, `${rule.id}.model`, true);
  }
  if (!models.has(rule.model)) { throw Error(`Unknown model profile for ${rule.id}: ${rule.model}`); }
  return models.get(rule.model);
}

function validateRule(rule, checks) {
  if (typeof rule.enabled !== 'boolean') { throw Error(`Expected a boolean: ${rule.id}.enabled`); }
  if (!Array.isArray(rule.checks)) { throw Error(`Expected an array of command check names: ${rule.id}.checks`); }
  for (const name of rule.checks) {
    if (!checks.has(name)) { throw Error(`Unknown command check in ${rule.id}.checks: ${name}`); }
  }
  validateReview(rule);
  if (rule.enabled && !rule.scope.length && !rule.paths && !rule.checks.length && !rule.checkers) {
    throw Error(`Rule ${rule.id} needs a checker, command check or review paths`);
  }
  if (rule.remediation !== undefined && (typeof rule.remediation !== 'string' || !rule.remediation.trim())) {
    throw Error(`Expected non-empty remediation for ${rule.id}`);
  }
}

function resolveReferences({rules, models, checks, checkers, settings}) {
  for (const checker of checkers.values()) {
    const rule = rules.get(checker.rule);
    if (!rule) { throw Error(`Checker ${checker.id} references unknown rule: ${checker.rule}`); }
    (rule.checkers ??= []).push(checker.id);
  }

  const modelByRule = new Map();
  for (const rule of rules.values()) {
    validateRule(rule, checks);
    const selected = rule.model == null ? undefined : resolveModel(rule, models);
    if (selected || rule.review) { rule.review = {unit:'finding', level:'standard', ...rule.review}; }
    if (rule.review?.unit === 'scan' && rule.model !== null && selected?.type !== 'agent') {
      throw Error(`${rule.id}.review requires an agent model or explicit model: null`);
    }
    if (!selected) { continue; }
    const {type, provider, modelId, thinkingLevel} = selected;
    const adapter = settings.modelAdapter;
    modelByRule.set(rule.id, provider && adapter
      ? {...selected, command:adapter.command, args:[...(adapter.args ?? []), provider, modelId]}
      : selected);
    rule.route = provider ? {type, provider, modelId, thinkingLevel} : {type, thinkingLevel};
  }
  return {version: 1, rules: [...rules.values()], modelByRule, checks: Object.fromEntries(checks), checkers: [...checkers.values()], ...settings};
}

async function loadBundle(checkerBundle) {
  const bundled = pkg.slopcop?.bundledCheckers;
  if (!checkerBundle && !bundled) { return {builtinRules:[], builtinAnalyzers:[]}; }
  const entry = checkerBundle ? pathToFileURL(checkerBundle) : new URL('index.mjs',new URL(bundled,new URL('../',import.meta.url)));
  if (!existsSync(entry)) { throw Error(`Configured checker bundle is missing: ${entry.href}`); }
  const {builtinRules, builtinAnalyzers} = await import(entry.href);
  if (!Array.isArray(builtinRules) || !Array.isArray(builtinAnalyzers) || !builtinAnalyzers.every(create => typeof create === 'function')) {
    throw Error(`Expected builtinRules and builtinAnalyzers arrays in checker bundle: ${entry.href}`);
  }
  return {builtinRules, builtinAnalyzers};
}

export async function loadProfile(path, {root, execute = false} = {}) {
  const {layers, checkerBundle} = profileLayers(root, path, execute);
  const parsed = layers.map(layer => parseLayer(layer, version));
  const {builtinRules, builtinAnalyzers} = await loadBundle(checkerBundle);
  return {...resolveReferences(mergeLayers(parsed, builtinRules)), builtinAnalyzers};
}
