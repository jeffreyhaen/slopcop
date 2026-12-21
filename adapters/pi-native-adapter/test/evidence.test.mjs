import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanEvidence } from '../src/evidence.mjs';

test('the review patch compares against the scan base and contains only selected paths', t => {
  const directory = mkdtempSync(join(tmpdir(),'pi-native-evidence-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const root = join(directory,'repo');
  mkdirSync(root);
  mkdirSync(join(root,'src'));
  const put = (path, text) => writeFileSync(join(root,path),text);
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const commit = message => git('-c','user.name=Test','-c','user.email=test@example.test','-c','commit.gpgsign=false','commit','-qm',message);
  git('init','-q');
  git('config','core.autocrlf','false');
  put('src/feature.txt','Base contract\n');
  put('outside.txt','Outside old\n');
  git('add','.');
  commit('base');
  const revision = git('rev-parse','HEAD');
  put('src/feature.txt','Committed intermediate\n');
  git('add','.');
  commit('branch');
  put('src/feature.txt','Working contract\n');
  put('src/new.txt','Untracked note\n');
  put('outside.txt','Outside changed\n');
  const index = join(directory,'index.json');
  writeFileSync(index,JSON.stringify({files:{'src/feature.txt':{},'src/new.txt':{},'outside.txt':{}},
    candidates:{policy:[{path:'src/feature.txt',line:1},{path:'outside.txt',line:1}]}}));
  const evidence = scanEvidence({workspace:{root},rule:{id:'policy'},
    scan:{index,kind:'diff',revision,paths:['src/**'],budget:{toolCalls:40,timeoutMs:120_000}}},directory,performance.now()+30_000);
  const patch = readFileSync(evidence.patchPath,'utf8');
  assert.match(patch,/^-Base contract$/m);
  assert.match(patch,/^\+Working contract$/m);
  assert.match(patch,/^\+Untracked note$/m);
  assert.doesNotMatch(patch,/Committed intermediate|outside\.txt/);
  assert.deepEqual(evidence.candidates,['src/feature.txt:1']);
});
