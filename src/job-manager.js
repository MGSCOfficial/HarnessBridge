import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { dshClient } from './dsh-client.js';
import { CONFIG } from './config.js';
import { createSandbox, cleanupSandbox } from './sandbox-manager.js';

class JobManager extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map();
    this.activeCancels = new Map();
    this._lastPayloadPrune = 0;
    this._loadJobs();
    this._markOrphanRunningJobsFailed();
  }

  _markOrphanRunningJobsFailed() {
    let changed = false;
    for (const job of this.jobs.values()) {
      if (job.status === 'RUNNING') {
        job.status = 'FAILED';
        job.completedAt = Date.now();
        job.durationSeconds = Math.round((job.completedAt - (job.startedAt || job.completedAt)) / 1000);
        job.error = 'Proceso MCP reiniciado mientras la ejecución headless estaba en curso.';
        changed = true;
      }
    }
    if (changed) this._saveJobs();
  }

  _ensurePayloadsDir() {
    if (CONFIG.payloadsDir && !fs.existsSync(CONFIG.payloadsDir)) {
      try {
        fs.mkdirSync(CONFIG.payloadsDir, { recursive: true });
      } catch {}
    }
  }

  _savePayload(jobId, payload) {
    if (!CONFIG.payloadsDir) return;
    try {
      this._ensurePayloadsDir();
      const filePath = path.join(CONFIG.payloadsDir, `${jobId}.json`);
      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch (err) {
      console.error(`[JobManager] Error al guardar payload para ${jobId}:`, err.message);
    }
  }

  _loadPayload(jobId) {
    if (!CONFIG.payloadsDir) return null;
    const filePath = path.join(CONFIG.payloadsDir, `${jobId}.json`);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
  }

  _prunePayloads() {
    if (!CONFIG.payloadsDir || !fs.existsSync(CONFIG.payloadsDir)) return;
    if (Date.now() - this._lastPayloadPrune < 10 * 60 * 1000) return;
    this._lastPayloadPrune = Date.now();
    try {
      const ttlMs = (CONFIG.payloadTtlDays || 7) * 24 * 60 * 60 * 1000;
      const now = Date.now();
      for (const file of fs.readdirSync(CONFIG.payloadsDir)) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(CONFIG.payloadsDir, file);
        try {
          const stat = fs.statSync(filePath);
          if (now - stat.mtimeMs > ttlMs) {
            const jobId = file.replace('.json', '');
            const job = this.jobs.get(jobId);
            if (!job || job.status !== 'RUNNING') {
              fs.unlinkSync(filePath);
            }
          }
        } catch {}
      }
    } catch {}
  }

  _pruneJobs() {
    const max = CONFIG.jobsRetention;
    if (!max || this.jobs.size <= max) return;
    const removable = Array.from(this.jobs.values())
      .filter((j) => j.status !== 'RUNNING')
      .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    for (const job of removable) {
      if (this.jobs.size <= max) break;
      this.jobs.delete(job.jobId);
    }
  }

  _saveJobs() {
    this._pruneJobs();
    this._prunePayloads();
    try {
      if (!CONFIG.jobsFile) return;
      const tmpFile = `${CONFIG.jobsFile}.tmp`;
      const lines = Array.from(this.jobs.values())
        .map((j) => {
          const hasLargePrompt = Boolean(j.promptText && j.promptText.length > 300);
          if (CONFIG.payloadsDir && (j.result || j.thinking || hasLargePrompt)) {
            const payloadPath = path.join(CONFIG.payloadsDir, `${j.jobId}.json`);
            if (!fs.existsSync(payloadPath)) {
              this._savePayload(j.jobId, {
                promptText: j.promptText,
                result: j.result,
                thinking: j.thinking || '',
                savedAt: Date.now()
              });
            }
          }
          const record = { ...j };
          if (hasLargePrompt) {
            record.promptPreview = record.promptText.slice(0, 300) + '...';
            delete record.promptText;
          }
          if (record.result && record.result.length > 300) {
            record.resultPreview = record.result.slice(0, 300) + '...';
            delete record.result;
          }
          delete record.thinking;
          return JSON.stringify(record);
        })
        .join('\n');
      fs.writeFileSync(tmpFile, lines, 'utf8');
      fs.renameSync(tmpFile, CONFIG.jobsFile);
    } catch (err) {
      console.error('[JobManager] Error al persistir jobs:', err.message);
    }
  }

  _loadJobs() {
    if (!CONFIG.jobsFile || !fs.existsSync(CONFIG.jobsFile)) return;
    try {
      const content = fs.readFileSync(CONFIG.jobsFile, 'utf8');
      for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
          const job = JSON.parse(line);
          if (job && job.jobId) {
            this.jobs.set(job.jobId, job);
          }
        } catch {}
      }
    } catch (err) {
      console.error('[JobManager] Error al cargar jobs:', err.message);
    }
  }

  startJob(options) {
    const {
      task,
      provider = CONFIG.defaultProvider,
      model = CONFIG.defaultModel,
      reasoning_effort = CONFIG.defaultReasoningEffort,
      session_id = null,
      working_dir = null,
      read_only = false,
      permission_mode = null,
      add_dirs = [],
      timeout_seconds = 600,
      call_depth = 0
    } = options;

    const declaredDepth = Number.isFinite(call_depth) && call_depth > 0 ? Math.floor(call_depth) : 0;
    if (declaredDepth > 0 && !CONFIG.allowNested) {
      throw new Error(
        '[NESTED_DELEGATION_DISABLED] La delegación anidada está deshabilitada por defecto. Activa HARNESSBRIDGE_ALLOW_NESTED=1 para habilitarla.'
      );
    }
    if (declaredDepth >= CONFIG.maxDepth) {
      throw new Error(
        `[RECURSION_LIMIT_EXCEEDED] Profundidad máxima de delegación alcanzada (${declaredDepth} >= ${CONFIG.maxDepth}).`
      );
    }

    const jobId = `dsh_${randomUUID().slice(0, 8)}`;
    const resumedSession = Boolean(session_id);
    const effectiveDir = working_dir || (read_only ? createSandbox(jobId) : process.cwd());
    const effectivePermission = permission_mode || (read_only ? 'read-only' : CONFIG.defaultPermissionMode);

    let promptText = task;
    if (read_only) {
      promptText = `[MODO SOLO LECTURA: NO MODIFIQUES NI CREES ARCHIVOS EN DISCO. DEVUELVE TU RESPUESTA EN TEXTO PLANO]\n\n${task}`;
    }

    const job = {
      jobId,
      sessionId: session_id || null,
      resumedSession,
      provider,
      model,
      reasoningEffort: reasoning_effort,
      permissionMode: effectivePermission,
      workingDir: effectiveDir,
      sandboxDir: !working_dir && read_only ? effectiveDir : null,
      callDepth: declaredDepth,
      task: task.slice(0, 100) + (task.length > 100 ? '...' : ''),
      promptText,
      status: 'RUNNING',
      startedAt: Date.now(),
      completedAt: null,
      durationSeconds: 0,
      steps: 0,
      usage: null,
      result: null,
      thinking: null,
      error: null
    };

    this.jobs.set(jobId, job);
    this._saveJobs();
    this.emit('task_started', job);

    const handle = dshClient.runTask({
      task: promptText,
      provider,
      model,
      reasoningEffort: reasoning_effort,
      sessionId: session_id,
      permissionMode: effectivePermission,
      approvalPolicy: 'never',
      addDirs: add_dirs,
      workingDir: effectiveDir,
      timeoutMs: (timeout_seconds || 600) * 1000,
      onSessionDetected: (sid) => {
        job.sessionId = sid;
        this._saveJobs();
      }
    });

    this.activeCancels.set(jobId, handle.cancel);

    handle.promise
      .then((res) => {
        job.status = 'COMPLETED';
        job.sessionId = res.sessionId || job.sessionId;
        job.completedAt = Date.now();
        job.durationSeconds = Math.round((job.completedAt - job.startedAt) / 1000);
        job.steps = res.steps;
        job.usage = res.usage;
        job.result = res.text;
        job.thinking = res.thinking || null;
        this._savePayload(job.jobId, {
          promptText: job.promptText,
          result: job.result,
          thinking: job.thinking,
          completedAt: job.completedAt
        });
        this.emit('task_completed', job);
      })
      .catch((err) => {
        if (job.status === 'CANCELLED') return;
        job.status = 'FAILED';
        job.sessionId = err.sessionId || job.sessionId;
        job.completedAt = Date.now();
        job.durationSeconds = Math.round((job.completedAt - job.startedAt) / 1000);
        job.error = err.message;
        job.dshError = err.dshError || null;
        this.emit('task_failed', job);
      })
      .finally(() => {
        this.activeCancels.delete(jobId);
        if (job.sandboxDir) {
          cleanupSandbox(job.jobId);
        }
        this._saveJobs();
      });

    return {
      jobId,
      sessionId: job.sessionId,
      resumedSession,
      provider,
      model,
      status: 'RUNNING',
      startedAt: new Date(job.startedAt).toISOString(),
      message: resumedSession
        ? `Continuando sesión ${session_id} en DeepSeek Harness`
        : 'Tarea iniciada en DeepSeek Harness'
    };
  }

  getJob(jobId, includeThinking = false) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { found: false, error: `No se encontró la tarea con ID ${jobId}` };
    }
    const payload = this._loadPayload(jobId);
    const effectiveResult = job.result || payload?.result || job.resultPreview || null;
    const effectiveThinking = includeThinking ? (job.thinking || payload?.thinking || null) : undefined;

    const currentDuration = job.completedAt
      ? job.durationSeconds
      : Math.round((Date.now() - job.startedAt) / 1000);

    return {
      found: true,
      jobId: job.jobId,
      sessionId: job.sessionId,
      resumedSession: Boolean(job.resumedSession),
      provider: job.provider,
      model: job.model,
      reasoningEffort: job.reasoningEffort,
      status: job.status,
      durationSeconds: currentDuration,
      steps: job.steps || 0,
      usage: job.usage,
      response: effectiveResult,
      ...(includeThinking ? { thinking: effectiveThinking } : {}),
      error: job.error,
      dshError: job.dshError || null
    };
  }

  listJobs(limit = 20) {
    const list = Array.from(this.jobs.values())
      .slice(-limit)
      .reverse()
      .map((j) => ({
        jobId: j.jobId,
        sessionId: j.sessionId,
        provider: j.provider,
        model: j.model,
        status: j.status,
        startedAt: new Date(j.startedAt).toISOString(),
        durationSeconds: j.completedAt
          ? j.durationSeconds
          : Math.round((Date.now() - j.startedAt) / 1000)
      }));

    return { total: this.jobs.size, jobs: list };
  }

  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { found: false, error: `Tarea ${jobId} no encontrada` };
    }

    const cancelFn = this.activeCancels.get(jobId);
    job.status = 'CANCELLED';
    job.completedAt = Date.now();
    job.durationSeconds = Math.round((job.completedAt - job.startedAt) / 1000);
    if (cancelFn) {
      cancelFn();
      this.activeCancels.delete(jobId);
    }
    if (job.sandboxDir) {
      cleanupSandbox(jobId);
    }
    this._saveJobs();

    return {
      found: true,
      jobId,
      sessionId: job.sessionId,
      status: 'CANCELLED',
      message: `Tarea ${jobId} cancelada correctamente`
    };
  }

  waitForJob(jobId, timeoutMs = 120000) {
    const job = this.jobs.get(jobId);
    if (!job) return Promise.reject(new Error(`Tarea ${jobId} no encontrada`));
    if (job.status === 'COMPLETED') return Promise.resolve({ done: true, job });
    if (job.status === 'FAILED') return Promise.reject(new Error(job.error || 'La tarea falló'));

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve({ handoff: true, job });
      }, timeoutMs);

      const onCompleted = (completedJob) => {
        if (completedJob.jobId === jobId) {
          cleanup();
          resolve({ done: true, job: completedJob });
        }
      };

      const onFailed = (failedJob) => {
        if (failedJob.jobId === jobId) {
          cleanup();
          reject(new Error(failedJob.error || 'La tarea falló'));
        }
      };

      const cleanup = () => {
        clearTimeout(timer);
        this.off('task_completed', onCompleted);
        this.off('task_failed', onFailed);
      };

      this.on('task_completed', onCompleted);
      this.on('task_failed', onFailed);
    });
  }
}

export const jobManager = new JobManager();
