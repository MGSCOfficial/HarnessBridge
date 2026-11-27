import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Aislar stores de ambos puentes para la prueba concurrente
const obDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-ob-'));
const hbDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-hb-'));
process.env.OPENBRIDGE_DATA_DIR = obDataDir;
process.env.HARNESSBRIDGE_DATA_DIR = hbDataDir;

// Copiar el token de ~/.openbridge si existe para que OpenBridge autentique con el daemon activo
const realToken = path.join(os.homedir(), '.openbridge', 'token');
if (fs.existsSync(realToken)) {
  fs.copyFileSync(realToken, path.join(obDataDir, 'token'));
}

const { jobManager: obJobs } = await import('../../openbridge/src/job-manager.js');
const { jobManager: hbJobs } = await import('../src/job-manager.js');

async function run() {
  console.log('=== PRUEBA CONCURRENTE REAL: OPENBRIDGE + HARNESSBRIDGE EN PARALELO ===');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-cwd-'));
  const t0 = Date.now();

  try {
    const [obStart, hbStart] = await Promise.all([
      obJobs.startJob({
        task: 'Responde exactamente OPENBRIDGE_DUAL_OK sin texto adicional.',
        model: 'opencode/deepseek-v4.1-flash-free',
        read_only: true,
        timeout_seconds: 90
      }),
      Promise.resolve(
        hbJobs.startJob({
          task: 'Responde exactamente HARNESS_DUAL_OK sin usar herramientas.',
          read_only: true,
          working_dir: workDir,
          timeout_seconds: 90
        })
      )
    ]);

    console.log('Disparados en paralelo:', {
      openbridgeJob: obStart.jobId,
      harnessJob: hbStart.jobId,
      dispatchMs: Date.now() - t0
    });

    const [obDone, hbDone] = await Promise.all([
      obJobs.waitForJob(obStart.jobId, 90000),
      hbJobs.waitForJob(hbStart.jobId, 90000)
    ]);

    const obRes = obJobs.getJob(obStart.jobId);
    const hbRes = hbJobs.getJob(hbStart.jobId);

    console.log('Resultado OpenBridge:', {
      status: obRes.status,
      durationSeconds: obRes.durationSeconds,
      tokens: obRes.tokens,
      response: obRes.response?.trim()
    });
    console.log('Resultado HarnessBridge:', {
      status: hbRes.status,
      durationSeconds: hbRes.durationSeconds,
      usage: hbRes.usage,
      response: hbRes.response?.trim()
    });

    assert.strictEqual(obDone.done, true);
    assert.strictEqual(hbDone.done, true);
    assert.strictEqual(obRes.status, 'COMPLETED');
    assert.strictEqual(hbRes.status, 'COMPLETED');
    assert.ok(obRes.response.includes('OPENBRIDGE_DUAL_OK'));
    assert.ok(hbRes.response.includes('HARNESS_DUAL_OK'));

    console.log(`\n✅ [DUAL CONCURRENT PASS] Ambos MCPs ejecutaron en paralelo en ${Math.round((Date.now() - t0) / 1000)}s sin choques.`);
    process.exitCode = 0;
  } catch (err) {
    console.error('\n❌ [DUAL CONCURRENT FAIL]:', err);
    process.exitCode = 1;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
      fs.rmSync(obDataDir, { recursive: true, force: true });
      fs.rmSync(hbDataDir, { recursive: true, force: true });
    } catch {}
  }
}

await run();
