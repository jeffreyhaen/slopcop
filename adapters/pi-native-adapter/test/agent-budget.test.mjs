import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as sdk from '@earendil-works/pi-coding-agent';
import { nativeReview } from '../src/agent.mjs';

test('native Bash does not execute after the scan tool budget is spent', async t => {
  const root = mkdtempSync(join(tmpdir(),'pi-native-budget-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'seed.txt'),'permitted evidence');
  const authPath = join(root,'auth.json');
  writeFileSync(authPath,JSON.stringify({openai:{type:'api_key',key:'offline-test'}}));
  const runtime = await sdk.ModelRuntime.create({authPath,modelsPath:null,refreshOnCreate:false});
  const model = runtime.getModelOfType('chat','openai','gpt-4.1-mini');
  assert.ok(model);
  let results;
  t.mock.method(runtime,'streamSimple',(_model,{messages}) => {
    results = messages.filter(message => message.role === 'toolResult');
    const stopReason = results.length ? 'stop' : 'toolUse';
    const content = results.length ? [{type:'text',text:'{"verdict":"unknown","coverage":"partial","findings":[]}'}] : [
      {type:'toolCall',id:'read-first',name:'read',arguments:{path:'seed.txt'}},
      {type:'toolCall',id:'bash-second',name:'bash',arguments:{command:'printf out-of-budget'}},
    ];
    const usage = {input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
    const message = {role:'assistant',api:model.api,provider:model.provider,model:model.id,content,usage,stopReason,timestamp:Date.now()};
    return { async *[Symbol.asyncIterator]() { yield {type:'done',reason:stopReason,message}; }, result:async () => message };
  });
  const request = {workspace:{root},scan:{budget:{toolCalls:1}}};
  const result = await nativeReview(sdk,runtime,model,request,'Inspect this checkout without changing it.',{},root,performance.now()+30_000);
  assert.equal(result.error,undefined);
  assert.equal(result.usage.toolCalls,1);
  assert.equal(result.budgetStop,'tool-calls');
  const read = results.find(message => message.toolCallId === 'read-first');
  assert.ok(read.content.some(block => block.text?.includes('permitted evidence')));
  const blocked = results.find(message => message.toolCallId === 'bash-second');
  assert.equal(blocked.isError,true);
  assert.ok(blocked.content.some(block => block.text?.includes('Tool call budget exhausted')));
  assert.ok(!blocked.content.some(block => block.text?.includes('out-of-budget')));
});
