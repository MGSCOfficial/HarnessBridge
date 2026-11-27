import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessbridge-live-'));
process.env.HARNESSBRIDGE_DATA_DIR = dataDir;

const { dshClient } = await import('../src/dsh-client.js');

async function run() {
  console.log('[TEST-LIVE] Verificando salud de DeepSeek Harness...');
  const health = dshClient.checkHealth();
  console.log('[TEST-LIVE] Health:', health);
  assert.strictEqual(health.ok, true, 'dsh CLI y ~/.dsh deben existir');

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-cwd-'));
  try {
    console.log('[TEST-LIVE] Turno 1: enviando prompt read-only a dsh headless...');
    const t1 = await dshClient.runTask({
      task: 'Memoriza el codigo SECRETO_ALPHA_42 y responde exactamente LISTO_1 sin usar herramientas.',
      permissionMode: 'read-only',
      workingDir: workDir,
      timeoutMs: 60000
    }).promise;

    console.log('[TEST-LIVE] Turno 1 OK:', { sessionId: t1.sessionId, text: t1.text, usage: t1.usage });
    assert.ok(t1.sessionId?.startsWith('session-'), 'Debe retornar sessionId válido');
    assert.ok(t1.text.includes('LISTO_1'), 'Debe responder LISTO_1');

    console.log('[TEST-LIVE] Turno 2: continuando misma sesion con --session-id...');
    const t2 = await dshClient.runTask({
      task: '¿Cual era el codigo secreto que te di en el turno anterior? Responde solo el codigo.',
      sessionId: t1.sessionId,
      permissionMode: 'read-only',
      workingDir: workDir,
      timeoutMs: 60000
    }).promise;

    console.log('[TEST-LIVE] Turno 2 OK:', { sessionId: t2.sessionId, text: t2.text, usage: t2.usage });
    assert.ok(t2.text.includes('SECRETO_ALPHA_42'), 'Debe recordar el contexto de la sesión resumida');

    console.log('\n✅ [LIVE PASS] DeepSeek Harness headless + multi-turn resume verificado en vivo.');
    process.exitCode = 0;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  }
}

run().catch((err) => {
  console.error('❌ [LIVE FAIL]:', err);
  process.exit(1);
});
