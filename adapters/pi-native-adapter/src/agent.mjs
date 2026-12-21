const readTools = ['read','grep','find','ls'];
const scanTools = [...readTools,'bash'];

function track(session, usage, scan) {
  const active = new Set();
  let turnStart, batchStart;
  session.subscribe(event => {
    if (event.type === 'turn_start') {
      turnStart = performance.now();
      usage.turns++;
    } else if (event.type === 'message_end' && event.message.role === 'assistant') {
      usage.modelMs += performance.now() - turnStart;
      usage.tokens += event.message.usage?.totalTokens ?? 0;
    } else if (event.type === 'tool_execution_start') {
      if (!active.size) { batchStart = performance.now(); }
      active.add(event.toolCallId);
      if (!scan) { usage.toolCalls++; }
    } else if (event.type === 'tool_execution_end') {
      if (active.delete(event.toolCallId) && !active.size) { usage.toolMs += performance.now() - batchStart; }
      usage.textBytes += (event.result?.content ?? []).filter(block => block.type === 'text')
        .reduce((bytes,block) => bytes + Buffer.byteLength(block.text),0);
    }
  });
}

export async function nativeReview(sdk, modelRuntime, model, request, instructions, evidence, directory, deadline) {
  const {workspace:{root:cwd},scan,thinkingLevel} = request;
  const usage = {turns:0, toolCalls:0, modelMs:0, toolMs:0, tokens:0, textBytes:0};
  let budgetStop;
  const settingsManager = sdk.SettingsManager.inMemory({cacheWarming:'off', compaction:{enabled:false}, retry:{enabled:false}});
  settingsManager.setProjectTrusted(false);
  const resourceLoader = new sdk.DefaultResourceLoader({cwd, agentDir:directory, settingsManager,
    noExtensions:true, noSkills:true, noPromptTemplates:true, noThemes:true, noContextFiles:true,
    systemPrompt:instructions, appendSystemPrompt:[], extensionFactories:scan ? [pi => {
      pi.on('tool_call', () => {
        if (usage.toolCalls < scan.budget.toolCalls) { usage.toolCalls++; return; }
        budgetStop = 'tool-calls';
        return {block:true,reason:'Tool call budget exhausted. Finish with partial coverage and any supported findings.'};
      });
    }] : [],
  });
  await resourceLoader.reload();
  const {extensions,errors} = resourceLoader.getExtensions();
  if (errors.length || extensions.length !== (scan ? 1 : 0)) { return {error:'setup'}; }
  const tools = scan ? scanTools : readTools;
  const {session} = await sdk.createAgentSession({cwd, agentDir:directory, modelRuntime, model, thinkingLevel, tools, resourceLoader,
    sessionManager:sdk.SessionManager.inMemory(cwd), settingsManager});
  let timer, timedOut = false;
  try {
    const active = session.getActiveToolNames();
    if (active.length !== tools.length || active.some(name => !tools.includes(name))) { return {error:'setup'}; }
    if (scan && deadline <= performance.now()) { return {error:'timeout'}; }
    if (scan) {
      timer = setTimeout(() => {
        timedOut = true;
        session.abort().catch(() => {});
      },deadline - performance.now());
    }
    track(session,usage,scan);
    await session.prompt(JSON.stringify(evidence),{expandPromptTemplates:false}).catch(error => {
      if (!timedOut) { throw error; }
    });
    usage.modelMs = Math.round(usage.modelMs);
    usage.toolMs = Math.round(usage.toolMs);
    if (timedOut) { return {error:'timeout', usage}; }
    const last = session.messages.at(-1);
    return last?.role === 'assistant' ? {message:last, usage, budgetStop} : {error:'response', usage};
  } finally {
    clearTimeout(timer);
    session.dispose();
  }
}
