import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const rule = 'project.sample';
const sample = {id:rule,title:'Sample',why:'Review sample files',methods:['review'],question:'Ready?',boundary:'Samples only'};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'slopcop-profiles-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const home = join(dir,'home');
  const repo = join(dir,'repo');
  const env = {...process.env,HOME:home,USERPROFILE:home};
  const put = (path, data) => {
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof data === 'string' ? data : JSON.stringify(data));
  };
  mkdirSync(repo);
  execFileSync('git',['init','-q'],{cwd:repo,env});
  execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','base','--allow-empty'],{cwd:repo,env});
  const run = (...args) => spawnSync(process.execPath,[cli,...args],{cwd:repo,env,encoding:'utf8'});
  const scan = (...args) => run('check','diff','--base','HEAD','--json',...args);
  return {repo,home,env,put,run,scan,project:join(repo,'.slopcop','profile.json'),user:join(home,'.slopcop','profile.json')};
}

test('core-only checks require enabled rules; a declared bundle cannot silently disappear', t => {
  const {home,repo,env,put,project} = fixture(t);
  const core = join(home,'cli');
  mkdirSync(core,{recursive:true});
  for (const name of ['src','cli.mjs','defaults.json']) { cpSync(join(dirname(cli),name),join(core,name),{recursive:true}); }
  const manifest = join(core,'package.json');
  const scan = (...args) => spawnSync(process.execPath,[join(core,'cli.mjs'),'check','diff','--base','HEAD','--json',...args],{cwd:repo,env,encoding:'utf8'});
  put(manifest,{version:'1.0.0',slopcop:{bundledCheckers:'./checkers/'}});
  const missing = scan();
  assert.equal(missing.status,2);
  assert.match(missing.stderr,/configured checker bundle is missing/i);
  put(manifest,{version:'1.0.0'});
  const empty = scan();
  assert.equal(empty.status,2);
  assert.match(JSON.parse(empty.stdout).failures.join('\n'),/no active rules/i);
  const policy = {id:'notes',title:'Notes',why:'Review release notes',methods:['review'],question:'Ready?',boundary:'Release notes only',paths:['notes/*.md']};
  put(project,{version:1,extraRules:[policy]});
  const unmatched = scan('--config',project);
  assert.equal(unmatched.status,0,unmatched.stderr);
  assert.equal(JSON.parse(unmatched.stdout).files,0);
  put(project,{version:1,extraRules:[policy],rules:{notes:{enabled:false}}});
  assert.equal(scan('--config',project).status,2);
});

test('only the home profile can load a checker bundle, even for list', t => {
  const {home,project,user,put,run} = fixture(t);
  const checkerBundle = join(home,'bundle.mjs');
  const marker = join(home,'imported');
  put(checkerBundle,`import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)},'yes');
export const builtinRules = [${JSON.stringify({...sample,scope:['sample']})}];
export const builtinAnalyzers = [];`);
  put(project,{version:1,checkerBundle});
  const refused = run('list','--json');
  assert.equal(refused.status,2);
  assert.equal(existsSync(marker),false);
  put(user,{version:1,checkerBundle});
  put(project,{version:1,rules:{[rule]:{enabled:false}}});
  const listed = run('list','--json');
  assert.equal(listed.status,0,listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).map(r => [r.id,r.enabled]),[[rule,false]]);
});

const checker = (ext, file) => ({rule,paths:[`**/*.${ext}`],command:process.execPath,args:[file]});
const program = `import { readFileSync } from 'node:fs';
const {files} = JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(files.map(f => ({path:f.path,line:1,kind:'warning',message:f.text.trim()}))));`;

test('user and repository checkers share a rule; a repository override disables both', t => {
  const {repo,project,user,put,scan} = fixture(t);
  put(user,{version:1,extends:['./php/pack.json'],trustedRepositories:[repo]});
  const pack = join(dirname(user),'php');
  put(join(pack,'pack.json'),{version:1,extraRules:[sample],checkers:{php:checker('php','./names.mjs')}});
  put(join(pack,'names.mjs'),program);
  const local = {version:1,extraRules:[{...sample,id:'project.notes',paths:['notes/*.md']}],checkers:{java:checker('java','./names.mjs')}};
  put(project,local);
  put(join(dirname(project),'names.mjs'),program);
  put(join(repo,'sample.php'),'<?php $flag = true;');
  put(join(repo,'Sample.java'),'class Sample { boolean flag; }');
  const run = scan();
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).findings.map(f => [f.id,f.path]).sort(),[[rule,'Sample.java'],[rule,'sample.php']]);
  put(join(repo,'generated','sample.php'),'<?php $flag = false;');
  put(project,{...local,rules:{[rule]:{paths:['!generated/**','**/*.php']}}});
  const filtered = scan('--show-reviews');
  assert.equal(filtered.status,0,filtered.stderr);
  assert.deepEqual(JSON.parse(filtered.stdout).findings.map(f => [f.path,f.kind]),[['sample.php','warning']]);

  put(project,{...local,rules:{[rule]:{enabled:false}}});
  const disabled = scan();
  assert.equal(disabled.status,0,disabled.stderr);
  const result = JSON.parse(disabled.stdout);
  assert.deepEqual(result.findings,[]);
  assert.equal(result.rules.find(r => r.id === rule).status,'disabled');
});

test('an unchanged test outside the scan informs an agent verdict and its checkpoint', t => {
  const {home,repo,project,put,scan} = fixture(t);
  const adapter = join(home,'agent.mjs');
  put(adapter,`import { readFileSync } from 'node:fs'; import { join } from 'node:path';
const {workspace} = JSON.parse(readFileSync(0,'utf8'));
const path = 'tests/InvoiceTest.php';
const text = readFileSync(join(workspace.root,path),'utf8');
console.log(JSON.stringify({verdict:'clear',reason:path+':1: '+text}));`);
  const context = join(repo,'tests','InvoiceTest.php');
  put(context,'scope-marker');
  execFileSync('git',['add','tests'],{cwd:repo});
  execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','existing test'],{cwd:repo});
  put(join(repo,'src','Invoice.php'),'<?php $label = "scope-marker";');
  put(project,{version:1,include:['src/**'],exclude:['tests/**'],reviewBudget:{timeoutMs:1,toolCalls:1},modelAdapter:{command:process.execPath,args:[adapter]},
    extraRules:[{id:'invoice',title:'Review invoice',why:'Validate invoice changes',question:'Covered?',boundary:'Invoices only',methods:['review'],paths:['**/*.php'],model:{type:'agent',modelId:'local/test'}}]});
  const args = ['--config',project,'--mode','ai','--show-reviews','--checkpoint',join(home,'reviews.jsonl')];
  const run = scan(...args);
  assert.equal(run.status,0,run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.files,1);
  assert.equal(result.findings[0].assessment.reason,'tests/InvoiceTest.php:1: scope-marker');
  put(context,'changed expectation');
  const stale = scan(...args);
  assert.equal(stale.status,2);
  assert.match(stale.stderr,/checkpoint does not match/i);
});

const scanPolicy = trigger => ({...sample,id:'project.scan',review:{unit:'scan',trigger},model:{type:'agent',modelId:'local/test'}});

function commit(repo, message) {
  execFileSync('git',['add','.'],{cwd:repo});
  execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm',message],{cwd:repo});
}

test('AI levels select disjoint reviews, keep static findings and announce only deferred analyzer candidates', t => {
  const {home,repo,project,put,run,scan} = fixture(t);
  const adapter = join(home,'levels.mjs');
  put(join(repo,'change.txt'),'write');
  put(adapter,`import { readFileSync } from 'node:fs';
const {scan} = JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(scan ? {verdict:'concern',coverage:'complete',findings:[{path:'change.txt',line:1,reason:'Concern'}]} : {verdict:'concern'}));`);
  put(join(dirname(project),'hints.mjs'),`import { readFileSync } from 'node:fs';
const {rule} = JSON.parse(readFileSync(0,'utf8'));
const found = [{path:'change.txt',line:1,kind:'review',message:'Inspect write'}];
if (rule === 'project.scan') found.push({path:'change.txt',line:1,kind:'warning',message:'Static warning'});
console.log(JSON.stringify(found));`);
  const hint = checker('txt','./hints.mjs');
  put(project,{version:1,include:['*.txt'],modelAdapter:{command:process.execPath,args:[adapter]},
    extraRules:[{...sample,model:{type:'llm',modelId:'local/test'}},scanPolicy('candidates'),{...scanPolicy('always'),id:'project.paths',paths:['*.txt']}],
    checkers:{finding:hint,scan:{...hint,rule:'project.scan'}},
    rules:{'project.scan':{review:{level:'deep',budget:{toolCalls:3}}}}});
  const args = ['--config',project,'--mode','ai'];
  function reviewed(...options) {
    const result = scan(...args,...options);
    assert.equal(result.status,0,result.stderr);
    const report = JSON.parse(result.stdout);
    assert.ok(report.findings.some(f => f.message === 'Static warning'));
    const ids = report.findings.filter(f => f.source === 'ai-review').map(f => f.id);
    assert.equal(report.modelCalls,ids.length);
    return ids.sort();
  }
  assert.deepEqual(reviewed('--level','standard'),['project.paths',rule]);
  assert.deepEqual(reviewed('--level','deep'),['project.scan']);
  assert.deepEqual(reviewed(),['project.paths',rule,'project.scan']);
  const deep = run('check','checkout',...args,'--level','deep');
  assert.equal(deep.status,0,deep.stderr);
  assert.match(deep.stdout,/Deferred AI reviews \(standard\):\s+project\.sample\s+1 candidate/);
  assert.doesNotMatch(deep.stdout,/project\.paths/);
  assert.equal(scan('--config',project,'--mode','fast','--level','deep').status,2);
});

test('scan reviews consolidate hints, report distinct changed locations, and resume without another assessment', t => {
  const {home,repo,project,put,run,scan} = fixture(t);
  put(join(repo,'src','old.txt'),'Removed effect\n');
  put(join(repo,'src','unchanged.txt'),'Existing effect\n');
  commit(repo,'existing effects');
  rmSync(join(repo,'src','old.txt'));
  put(join(repo,'src','source.hint'), 'write\n'.repeat(20));
  put(join(repo,'src','related.txt'), 'effect\n'.repeat(9));
  const adapter = join(home,'scan.mjs');
  const evidence = new URL('../adapters/pi-native-adapter/src/evidence.mjs',import.meta.url).href;
  put(adapter,`import assert from 'node:assert/strict'; import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { scanEvidence } from ${JSON.stringify(evidence)};
const request = JSON.parse(readFileSync(0,'utf8'));
const dir = mkdtempSync(request.scan.index+'-');
try {
  const patch = readFileSync(scanEvidence(request,dir,performance.now()+10000).patchPath,'utf8');
  assert.match(patch,/^-Removed effect$/m);
  assert.ok(patch.includes('--- /dev/null') && patch.includes('+effect'));
} finally { rmSync(dir,{recursive:true}); }
const findings = Array.from({length:9},(_,i) => ({path:'src/related.txt',line:i+1,reason:'Incomplete write'}));
findings.push({path:'src/old.txt',line:1,side:'old',reason:'Removed recovery'});
findings.push(findings[0],{path:'src/unchanged.txt',line:1,reason:'Not a diff location'});
console.log(JSON.stringify({verdict:'concern',coverage:'complete',findings}));`);
  put(join(dirname(project),'hints.mjs'),`import { readFileSync } from 'node:fs';
const {files} = JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(files.flatMap(({path,ranges}) => ranges.flatMap(([first,last]) => Array.from({length:last-first+1},(_,i) =>
  ({path,line:first+i,kind:'review',message:'A write to inspect'})).slice(0,20)))));`);
  put(project,{version:1,include:['src/**'],extraRules:[scanPolicy('candidates')],modelAdapter:{command:process.execPath,args:[adapter]},
    checkers:{hints:{rule:'project.scan',paths:['**/*.hint'],command:process.execPath,args:['./hints.mjs']}}});
  const args = ['--config',project,'--mode','ai','--checkpoint',join(home,'scan.jsonl')];
  const first = scan(...args);
  assert.equal(first.status,0,first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.scanReviews.find(r => r.id === 'project.scan').candidates,20);
  assert.equal(report.modelCalls,1);
  assert.equal(report.rules.find(r => r.id === 'project.scan').reviewStats.reviews,1);
  assert.deepEqual(report.findings.map(({id,path,line,side,kind}) => [id,path,line,side,kind]),[
    ...Array.from({length:9},(_,i) => ['project.scan','src/related.txt',i+1,'new','warning']),
    ['project.scan','src/old.txt',1,'old','warning'],
  ]);
  assert.equal(report.scanReviews.find(r => r.id === 'project.scan').assessment.coverage,'partial');
  const resumed = scan(...args);
  assert.equal(resumed.status,0,resumed.stderr);
  const reused = JSON.parse(resumed.stdout);
  assert.equal(reused.modelCalls,0);
  assert.equal(reused.modelReused,1);
  assert.equal(reused.rules.find(r => r.id === 'project.scan').reviewStats,undefined);
  assert.deepEqual(reused.findings,report.findings);
  const text = run('check','diff','--base','HEAD',...args);
  assert.equal(text.status,0,text.stderr);
  assert.equal(text.stdout.match(/^WARNING project\.scan /gm)?.length,10);
  assert.match(text.stdout,/src\/old\.txt:1 \(old\)/);
  assert.match(text.stdout,/partial coverage/);

  rmSync(join(repo,'src','source.hint'));
  const noHints = scan('--config',project,'--mode','ai');
  assert.equal(noHints.status,0,noHints.stderr);
  assert.equal(JSON.parse(noHints.stdout).modelCalls,0);
});

test('analyzer-free scan reviews run on checkout by default, subject to mode, scope and rule settings', t => {
  const {home,repo,project,put,run,scan} = fixture(t);
  const adapter = join(home,'always.mjs');
  put(adapter,`console.log(JSON.stringify({verdict:'concern',coverage:'complete',findings:[{path:'notes/example.txt',line:1,reason:'Inspect this note'}]}));`);
  const profile = {version:1,extraRules:[{...scanPolicy('always'),paths:['notes/*.txt','!notes/draft.txt']}],modelAdapter:{command:process.execPath,args:[adapter]}};
  put(join(repo,'notes','example.txt'),'existing note');
  commit(repo,'existing note');
  put(project,profile);
  const checkout = (...args) => run('check','checkout','--config',project,'--json',...args);
  function read(result) {
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  }
  const full = read(checkout());
  assert.equal(full.modelCalls,1);
  assert.deepEqual(full.findings.map(({id,path,line,kind}) => [id,path,line,kind]),[['project.scan','notes/example.txt',1,'warning']]);
  assert.equal(read(scan('--config',project,'--mode','ai')).modelCalls,0);
  put(join(repo,'notes','draft.txt'),'not ready');
  assert.equal(read(scan('--config',project,'--mode','ai')).modelCalls,0);
  put(join(repo,'notes','example.txt'),'changed note');
  assert.equal(read(scan('--config',project)).modelCalls,0);
  assert.equal(read(scan('--config',project,'--mode','ai')).modelCalls,1);
  put(project,{...profile,rules:{'project.scan':{review:{unit:'scan',trigger:'always',scans:['diff']}}}});
  assert.equal(read(checkout()).modelCalls,0);
  put(project,{...profile,rules:{'project.scan':{model:null}}});
  assert.equal(read(checkout()).modelCalls,0);
  put(project,profile);
  put(adapter,`console.log(JSON.stringify({verdict:'clear'}));`);
  const oldAdapter = checkout();
  assert.equal(oldAdapter.status,2,oldAdapter.stderr);
  assert.equal(JSON.parse(oldAdapter.stdout).scanReviews.find(r => r.id === 'project.scan').assessment.status,'unavailable');
});

test('scan budgets merge by field and report only tool use that stopped a review', t => {
  const {home,repo,project,user,put,run,scan} = fixture(t);
  const paths = ['notes/*.txt'];
  const adapter = join(home,'budget.mjs');
  put(adapter,`import { readFileSync } from 'node:fs';
const {scan} = JSON.parse(readFileSync(0,'utf8'));
const [path] = Object.keys(JSON.parse(readFileSync(scan.index,'utf8')).files);
const limit = scan.budget.toolCalls;
console.log(JSON.stringify({verdict:'concern',coverage:'complete',findings:[{path,line:1,reason:'Inspect this note'}],
  budgetStop:limit < 2 ? 'tool-calls' : undefined,usage:{toolCalls:Math.min(limit,2)}}));`);
  put(join(repo,'notes','example.txt'),'Review related effects.');
  put(user,{version:1,reviewBudget:{toolCalls:2}});
  put(project,{
    version:1,reviewBudget:{timeoutMs:180_000},modelAdapter:{command:process.execPath,args:[adapter]},
    extraRules:[{...scanPolicy('always'),paths,reviewBudget:{timeoutMs:240_000,toolCalls:3}},
      {...scanPolicy('always'),paths,id:'project.default'}],
    rules:{'project.scan':{review:{budget:{toolCalls:1}}}},
  });
  const args = ['--config',project,'--mode','ai'];
  const checkpoint = join(home,'budget.jsonl');
  for (const result of [scan(...args,'--checkpoint',checkpoint),run('check','checkout','--json',...args)]) {
    assert.equal(result.status,0,result.stderr);
    const report = JSON.parse(result.stdout);
    const customized = report.scanReviews.find(r => r.id === 'project.scan');
    assert.deepEqual(customized.budget,{timeoutMs:240_000,toolCalls:1});
    assert.equal(customized.assessment.usage.toolCalls,1);
    assert.equal(customized.assessment.coverage,'partial');
    assert.equal(customized.assessment.budgetStop,'tool-calls');
    assert.equal(report.findings.filter(f => f.id === 'project.scan' && f.kind === 'warning').length,1);
    const defaults = report.scanReviews.find(r => r.id === 'project.default');
    assert.deepEqual(defaults.budget,{timeoutMs:180_000,toolCalls:2});
    assert.equal(defaults.assessment.usage.toolCalls,2);
    assert.equal(defaults.assessment.coverage,'complete');
    assert.equal(defaults.assessment.budgetStop,undefined);
  }
  const resumed = run('check','diff','--base','HEAD',...args,'--checkpoint',checkpoint);
  assert.equal(resumed.status,0,resumed.stderr);
  assert.match(resumed.stdout,/partial coverage.*tool call budget reached \(1\/1\).*reused/);
  put(user,{version:1,reviewBudget:{toolCalls:3}});
  const stale = scan(...args,'--checkpoint',checkpoint);
  assert.equal(stale.status,2,stale.stderr);
  assert.match(stale.stderr,/checkpoint does not match/i);
});

test('a scan deadline stops the configured review without retrying it', t => {
  const {home,repo,project,put,scan} = fixture(t);
  const adapter = join(home,'slow.mjs');
  put(adapter,`setTimeout(() => console.log(JSON.stringify({verdict:'clear',coverage:'complete',findings:[]})), 500);`);
  put(join(repo,'notes','example.txt'),'Review related effects.');
  put(project,{version:1,extraRules:[{...scanPolicy('always'),paths:['notes/*.txt'],reviewBudget:{timeoutMs:80}}],
    modelAdapter:{command:process.execPath,args:[adapter]}});
  const result = scan('--config',project,'--mode','ai');
  assert.equal(result.status,2,result.stderr);
  const report = JSON.parse(result.stdout);
  const review = report.scanReviews.find(r => r.id === 'project.scan');
  assert.equal(report.modelCalls,1);
  assert.equal(review.assessment.status,'unavailable');
  assert.equal(review.assessment.budgetStop,'timeout');
  assert.match(report.failures.join('\n'),/timed out after 80 ms/);
});

test('discovery cannot execute a checker; an explicitly trusted faulty checker cannot pass', t => {
  const {repo,project,put,scan} = fixture(t);
  put(project,{version:1,extraRules:[sample],checkers:{php:checker('php','./broken.mjs')}});
  const marker = join(dirname(project),'started');
  put(join(dirname(project),'broken.mjs'),`import { writeFileSync } from 'node:fs'; writeFileSync('started','yes'); console.log('{}');`);
  put(join(repo,'sample.php'),'<?php');
  const refused = scan();
  assert.equal(refused.status,2,refused.stderr);
  assert.match(refused.stderr,/not trusted/);
  assert.equal(existsSync(marker),false);
  const trusted = scan('--config',project);
  assert.equal(trusted.status,2,trusted.stderr);
  assert.equal(existsSync(marker),true);
  const result = JSON.parse(trusted.stdout);
  assert.equal(result.rules.find(r => r.id === rule).status,'incomplete');
  assert.match(result.failures.join('\n'),/checker php/);
});
