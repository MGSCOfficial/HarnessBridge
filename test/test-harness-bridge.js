import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessbridge-test-'));
process.env.HARNESSBRIDGE_DATA_DIR = dataDir;

const { CONFIG } = await import('../src/config.js');
const { buildHeadlessPatchYaml, parseDshEvents, dshClient } = await import('../src/dsh-client.js');
const { jobManager } = await import('../src/job-manager.js');
const { TOOLS, registerAllTools } = await import('../src/tools.js');

console.log('=== TEST SUITE: HARNESSBRIDGE MCP v1.0.0 ===');
console.log(`dataDir aislado: ${dataDir}\n`);

async function testPatchAndNdjsonParser() {
  console.log('[TEST 1] Generación de --patch y parser NDJSON...');
  const yaml = buildHeadlessPatchYaml({
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'high'
  });
  assert.ok(yaml.includes('- id: credentials\n  disabled: false'));
  assert.ok(yaml.includes('- id: authorization\n  disabled: false'));
  assert.ok(yaml.includes('- id: deepseek-account\n  disabled: false'));
  assert.ok(yaml.includes('provider: deepseek-account'));

  const ndjson = [
    JSON.stringify({ type: 'session', sessionId: 'session-123', cwd: 'C:\\tmp' }),
    JSON.stringify({ type: 'thinking', text: 'Razonando...' }),
    JSON.stringify({ type: 'text', text: 'DSH_' }),
    JSON.stringify({ type: 'text', text: 'OK' }),
    JSON.stringify({
      type: 'status',
      phase: 'step_end',
      usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 110 }
    }),
    JSON.stringify({ type: 'final', sessionId: 'session-123', reason: { kind: 'completed' }, text: 'DSH_OK' })
  ].join('\n');

  const parsed = parseDshEvents(ndjson);
  assert.strictEqual(parsed.sessionId, 'session-123');
  assert.strictEqual(parsed.text, 'DSH_OK');
  assert.strictEqual(parsed.thinking, 'Razonando...');
  assert.strictEqual(parsed.usage.totalTokens, 110);
  assert.strictEqual(parsed.steps, 1);

  const errNdjson = JSON.stringify({
    type: 'final',
    sessionId: 'session-err',
    reason: { kind: 'error', error: { code: 'ACCOUNT_SIGN_IN_REQUIRED', message: 'Sign in required' } },
    text: ''
  });
  const parsedErr = parseDshEvents(errNdjson);
  assert.strictEqual(parsedErr.reasonKind, 'error');
  assert.strictEqual(parsedErr.error.code, 'ACCOUNT_SIGN_IN_REQUIRED');
  console.log('  ✅ Patch YAML y parser NDJSON PASS.');
}

async function testPersistenceAndRecursionGuard() {
  console.log('\n[TEST 2] Persistencia segregada y guardián de recursión...');
  assert.throws(
    () => jobManager.startJob({ task: 'nested', call_depth: 1 }),
    /NESTED_DELEGATION_DISABLED/
  );

  const id = `dsh_persist_${Date.now()}`;
  const bigPrompt = 'Prompt largo ' + 'A'.repeat(400);
  const bigResult = 'Resultado largo ' + 'B'.repeat(400);
  jobManager.jobs.set(id, {
    jobId: id,
    sessionId: 'session-abc',
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    status: 'COMPLETED',
    promptText: bigPrompt,
    result: bigResult,
    thinking: 'Thinking interno',
    startedAt: Date.now() - 1000,
    completedAt: Date.now(),
    durationSeconds: 1
  });
  jobManager._saveJobs();

  const jobsRaw = fs.readFileSync(CONFIG.jobsFile, 'utf8');
  assert.ok(!jobsRaw.includes(bigPrompt), 'promptText largo no debe duplicarse en jobs.jsonl');
  assert.ok(!jobsRaw.includes(bigResult), 'result largo no debe duplicarse en jobs.jsonl');

  jobManager.jobs.clear();
  jobManager._loadJobs();
  const loaded = jobManager.getJob(id, true);
  assert.strictEqual(loaded.found, true);
  assert.strictEqual(loaded.response, bigResult);
  assert.strictEqual(loaded.thinking, 'Thinking interno');
  console.log('  ✅ Persistencia segregada y guardián PASS.');
}

async function testToolsAndManifest() {
  console.log('\n[TEST 3] Herramientas MCP y coherencia de versión...');
  assert.strictEqual(TOOLS.length, 7);
  assert.strictEqual(typeof registerAllTools, 'function');
  const names = TOOLS.map((t) => t.name).sort();
  assert.deepStrictEqual(names, [
    'harness_cancel_task',
    'harness_check_task',
    'harness_delegate_task',
    'harness_list_active_tasks',
    'harness_list_sessions',
    'harness_start_task',
    'harness_status'
  ]);

  const origRun = dshClient.runTask;
  try {
    dshClient.runTask = () => ({
      promise: new Promise(() => {}),
      cancel: () => {}
    });
    const delegate = TOOLS.find((t) => t.name === 'harness_delegate_task');
    const res = await delegate.execute({ task: 'timeout corto', timeout_seconds: 0.05 });
    assert.strictEqual(res.isError, true);
    assert.ok(!res.content[0].text.includes('HANDOFF_TO_ASYNC'));
  } finally {
    dshClient.runTask = origRun;
  }

  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
  const mcpCfg = fs.readFileSync(path.join(root, 'mcp_config.json'), 'utf8');
  assert.strictEqual(pkg.version, '1.0.0');
  assert.strictEqual(plugin.version, '1.0.0');
  assert.ok(!mcpCfg.includes('C:/Users/'));
  console.log('  ✅ Herramientas MCP y manifiesto PASS.');
}

async function run() {
  try {
    await testPatchAndNdjsonParser();
    await testPersistenceAndRecursionGuard();
    await testToolsAndManifest();
    console.log('\n🎯 [100% PASS] HarnessBridge MCP v1.0.0 verificado.');
    process.exitCode = 0;
  } catch (err) {
    console.error('\n❌ TEST FAIL:', err);
    process.exitCode = 1;
  } finally {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  }
}

await run();
