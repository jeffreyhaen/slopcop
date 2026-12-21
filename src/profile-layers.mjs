import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const profilePath = root => join(root, '.slopcop', 'profile.json');

function matchesRoot(path, root) {
  if (relative(path, root) === '') { return true; }
  if (process.platform !== 'win32') { return false; }
  try {
    return relative(realpathSync(path), path) === '' && realpathSync.native(path) === root;
  } catch { return false; }
}

export function profileLayers(root, config, execute) {
  const user = profilePath(homedir());
  const project = root && profilePath(root);
  const explicit = config && realpathSync.native(config);
  const layers = [];
  const loaded = new Set();
  const visiting = new Set();
  let trusted = false;
  let checkerBundle;

  function load(file, userProfile = false) {
    const path = realpathSync.native(file);
    if (loaded.has(path)) { return; }
    if (visiting.has(path)) { throw Error(`Circular profile reference: ${path}`); }
    visiting.add(path);
    let profile;
    try { profile = JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) { throw Error(`${path}: ${error.message}`); }
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) { throw Error(`Expected profile object: ${path}`); }
    if (Object.hasOwn(profile, 'checkerBundle')) {
      if (!userProfile || typeof profile.checkerBundle !== 'string' || !isAbsolute(profile.checkerBundle)) {
        throw Error(`checkerBundle is only valid in the user profile and requires an absolute module path: ${path}`);
      }
      checkerBundle = profile.checkerBundle;
      delete profile.checkerBundle;
    }
    if (Object.hasOwn(profile, 'trustedRepositories')) {
      const entries = profile.trustedRepositories;
      if (!userProfile || !Array.isArray(entries) || !entries.every(p => typeof p === 'string' && isAbsolute(p))) {
        throw Error(`trustedRepositories is only valid in the user profile and requires absolute checkout roots: ${path}`);
      }
      trusted = root && entries.some(p => matchesRoot(p, root));
      delete profile.trustedRepositories;
    }
    if (Object.hasOwn(profile, 'extends')) {
      if (!Array.isArray(profile.extends) || !profile.extends.every(p => typeof p === 'string' && p.trim())) { throw Error(`Invalid extends: ${path}`); }
      for (const p of profile.extends) { load(resolve(dirname(path),p)); }
      delete profile.extends;
    }
    layers.push({path, profile});
    visiting.delete(path);
    loaded.add(path);
  }

  load(fileURLToPath(new URL('../defaults.json', import.meta.url)));
  if (lstatSync(user,{throwIfNoEntry:false})) { load(user, true); }
  if (project && lstatSync(project,{throwIfNoEntry:false})) {
    const path = realpathSync.native(project);
    if (execute && !trusted && explicit !== path && !loaded.has(path)) {
      throw Error(`Repository profile is not trusted: ${project}. Review it, then pass --config "${project}" or add the checkout root to trustedRepositories in ${user}.`);
    }
    load(project);
  }
  if (explicit) { load(explicit); }
  return {layers, checkerBundle};
}
