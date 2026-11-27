import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessbridge-test-'));
process.env.HARNESSBRIDGE_DATA_DIR = dataDir;

const { CONFIG } = await import('../src/config.js');
const { buildHeadlessPatchYaml, parseDshEvents, dshClient } = await import('../src/dsh-client.js');
const { jobManager } = await import('../src/job-manager.js');
const { TOOLS, registerAllTools } = await import('../src/tools.js');

console.log('=== TEST SUITE: HARNESSBRIDGE MCP v1.1.0 ===');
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

  const parsed = parseDshEvents(
    [
      JSON.stringify({ type: 'session', sessionId: 'session-123', cwd: 'C:\\tmp' }),
      JSON.stringify({ type: 'thinking', text: 'Razonando...' }),
      JSON.stringify({ type: 'text', text: 'DSH_OK' }),
      JSON.stringify({
        type: 'status',
        phase: 'step_end',
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 110 }
      }),
      JSON.stringify({ type: 'final', sessionId: 'session-123', reason: { kind: 'completed' }, text: 'DSH_OK' })
    ].join('\n')
  );
  assert.strictEqual(parsed.sessionId, 'session-123');
  assert.strictEqual(parsed.text, 'DSH_OK');
  assert.strictEqual(parsed.usage.totalTokens, 110);
  console.log('  ✅ Patch YAML y parser NDJSON PASS.');
}

async function testPersistenceStatsAndMessages() {
  console.log('\n[TEST 2] Persistencia segregada, stats y lectura de mensajes...');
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
    steps: 2,
    usage: { inputTokens: 50, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 0, totalTokens: 75 },
    startedAt: Date.now() - 1000,
    completedAt: Date.now(),
    durationSeconds: 1
  });
  jobManager._saveJobs();

  const jobsRaw = fs.readFileSync(CONFIG.jobsFile, 'utf8');
  assert.ok(!jobsRaw.includes(bigPrompt));
  assert.ok(!jobsRaw.includes(bigResult));

  jobManager.jobs.clear();
  jobManager._loadJobs();
  const loaded = jobManager.getJob(id, true);
  assert.strictEqual(loaded.found, true);
  assert.strictEqual(loaded.response, bigResult);
  assert.strictEqual(loaded.thinking, 'Thinking interno');

  const msgs = jobManager.getSessionMessages({ sessionId: 'session-abc', includeThinking: true });
  assert.strictEqual(msgs.turnsCount, 1);
  assert.strictEqual(msgs.turns[0].prompt, bigPrompt);

  const stats = jobManager.getUsageStats({ days: 0 });
  assert.strictEqual(stats.totals.jobs, 1);
  assert.strictEqual(stats.totals.tokens.totalTokens, 75);
  console.log('  ✅ Persistencia, stats y mensajes PASS.');
}

async function testGitDiffAndNoRedundantPrompt() {
  console.log('\n[TEST 3] Git diff y optimización de tokens...');
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-git-'));
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'line1\n', 'utf8');
    execFileSync('git', ['add', 'a.txt'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'line1\nline2\n', 'utf8');

    const diffRes = await dshClient.getGitDiff(repoDir);
    assert.strictEqual(diffRes.isGitRepo, true);
    assert.ok(diffRes.diff.includes('+line2'));
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }

  let capturedPrompt = null;
  const origRun = dshClient.runTask;
  try {
    dshClient.runTask = (opts) => {
      capturedPrompt = opts.task;
      return { promise: new Promise(() => {}), cancel: () => {} };
    };
    const delegate = TOOLS.find((t) => t.name === 'harness_delegate_task');
    const res = await delegate.execute({ task: 'Analiza este codigo', read_only: true, timeout_seconds: 0.05 });
    assert.strictEqual(capturedPrompt, 'Analiza este codigo', 'No debe inyectar prefijo redundante');
    assert.strictEqual(res.isError, true);
    assert.ok(!res.content[0].text.includes('HANDOFF_TO_ASYNC'));
  } finally {
    dshClient.runTask = origRun;
  }
  console.log('  ✅ Git diff y optimización de tokens PASS.');
}

async function testToolsAndManifest() {
  console.log('\n[TEST 4] 10 herramientas MCP y manifiesto v1.1.0...');
  assert.strictEqual(TOOLS.length, 10);
  assert.strictEqual(typeof registerAllTools, 'function');
  const names = TOOLS.map((t) => t.name).sort();
  assert.deepStrictEqual(names, [
    'harness_cancel_task',
    'harness_check_task',
    'harness_delegate_task',
    'harness_get_diff',
    'harness_get_messages',
    'harness_list_active_tasks',
    'harness_list_sessions',
    'harness_start_task',
    'harness_status',
    'harness_usage_stats'
  ]);

  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
  const indexSrc = fs.readFileSync(path.join(root, 'src', 'index.js'), 'utf8');
  assert.strictEqual(pkg.version, '1.1.0');
  assert.strictEqual(plugin.version, '1.1.0');
  assert.ok(indexSrc.includes("version: '1.1.0'"));
  console.log('  ✅ 10 herramientas y manifiesto v1.1.0 PASS.');
}

async function run() {
  try {
    await testPatchAndNdjsonParser();
    await testPersistenceStatsAndMessages();
    await testGitDiffAndNoRedundantPrompt();
    await testToolsAndManifest();
    console.log('\n🎯 [100% PASS] HarnessBridge MCP v1.1.0 verificado.');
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
