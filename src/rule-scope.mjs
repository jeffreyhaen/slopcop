import { matchesGlob } from 'node:path';

const exclusion = glob => glob.startsWith('!') && !glob.startsWith('!(');

export function includedPaths(rule) {
  const paths = rule.paths?.filter(glob => !exclusion(glob));
  return paths?.length ? paths : undefined;
}

export function excludedPath(rule, path) {
  return rule.paths?.some(glob => exclusion(glob) && matchesGlob(path, glob.slice(1)));
}

export function matchesRulePath(rule, path) {
  if (!rule.paths) { return true; }
  const include = includedPaths(rule);
  return (!include || include.some(glob => matchesGlob(path, glob))) && !excludedPath(rule, path);
}
