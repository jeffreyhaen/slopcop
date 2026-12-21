import { processChecker } from './process-checker.mjs';
import { excludedPath, matchesRulePath } from './rule-scope.mjs';

export function analyzers(root, profile, rules, builtinAnalyzers = []) {
  const byId = new Map(rules.map(rule => [rule.id,rule]));
  const native = builtinAnalyzers.map(create => create({root, profile, rules}));
  const custom = (profile.checkers ?? []).filter(checker => byId.has(checker.rule)).map(checker => processChecker(root, checker));
  const registered = [...native, ...custom];
  const acceptsDeletionOnly = (adapters, path) => adapters.some(analyzer => analyzer.acceptsDeletionOnly?.(path));
  return {
    matches: path => registered.some(analyzer => analyzer.matches(path)),
    acceptsDeletionOnly: path => acceptsDeletionOnly(registered, path),
    acceptsNativeDeletionOnly: path => acceptsDeletionOnly(native, path),
    async run(files) {
      const applicable = new Set();
      const incomplete = new Set();
      const findings = [];
      const failures = [];
      const fail = (rules, label, error) => {
        for (const id of rules) { incomplete.add(id); }
        failures.push(`${label}: ${error.message}`);
      };
      function collectFindings(found) {
        if (found === null) { return false; }
        for (const item of found) {
          const rule = byId.get(item.id);
          if (!rule || !matchesRulePath(rule, item.path)) { continue; }
          if (item.callerPaths?.every(path => excludedPath(rule, path))) { continue; }
          findings.push(item);
        }
        return true;
      }
      for (const analyzer of registered) {
        const batch = analyzer.batch(files);
        if (!batch) { continue; }
        let applies = true;
        try {
          applies = collectFindings(await batch.run(fail));
        } catch (error) {
          fail(batch.rules, batch.label, error);
        }
        if (!applies) { continue; }
        const inScope = id => !byId.get(id)?.paths || files.some(file => analyzer.matches(file.path) && matchesRulePath(byId.get(id), file.path));
        for (const id of batch.rules.filter(inScope)) { applicable.add(id); }
      }
      return {applicable, incomplete, findings, failures};
    },
  };
}
