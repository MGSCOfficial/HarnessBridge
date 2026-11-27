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
          if (CONFIG.payloadsDir && (j.result || j.thinking || j.diff || hasLargePrompt)) {
            const payloadPath = path.join(CONFIG.payloadsDir, `${j.jobId}.json`);
            if (!fs.existsSync(payloadPath)) {
              this._savePayload(j.jobId, {
                promptText: j.promptText,
                result: j.result,
                thinking: j.thinking || '',
                diff: j.diff || '',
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
          delete record.diff;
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

    // No inyectar prefijo redundante cuando dsh ya impone --permission-mode read-only nativo.
    const promptText = task;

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
      diffSummary: null,
      diff: null,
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
      .then(async (res) => {
        job.status = 'COMPLETED';
        job.sessionId = res.sessionId || job.sessionId;
        job.completedAt = Date.now();
        job.durationSeconds = Math.round((job.completedAt - job.startedAt) / 1000);
        job.steps = res.steps;
        job.usage = res.usage;
        job.result = res.text;
        job.thinking = res.thinking || null;

        if (!job.sandboxDir && effectivePermission !== 'read-only' && working_dir) {
          const gitInfo = await dshClient.getGitDiff(working_dir).catch(() => null);
          if (gitInfo?.isGitRepo) {
            job.diffSummary = {
              status: gitInfo.status,
              stat: gitInfo.stat,
              truncated: gitInfo.truncated
            };
            job.diff = gitInfo.diff;
          }
        }

        this._savePayload(job.jobId, {
          promptText: job.promptText,
          result: job.result,
          thinking: job.thinking,
          diff: job.diff || '',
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
    const effectiveDiff = job.diff || payload?.diff || null;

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
      diffSummary: job.diffSummary || null,
      ...(effectiveDiff ? { diff: effectiveDiff } : {}),
      response: effectiveResult,
      ...(includeThinking ? { thinking: effectiveThinking } : {}),
      error: job.error,
      dshError: job.dshError || null
    };
  }

  getSessionMessages({ sessionId = null, taskId = null, includeThinking = false } = {}) {
    let targetSid = sessionId;
    if (!targetSid && taskId) {
      targetSid = this.jobs.get(taskId)?.sessionId || null;
    }

    const matching = Array.from(this.jobs.values())
      .filter((j) => (targetSid ? j.sessionId === targetSid : j.jobId === taskId))
      .sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));

    const turns = matching.map((j) => {
      const payload = this._loadPayload(j.jobId);
      return {
        jobId: j.jobId,
        status: j.status,
        model: `${j.provider}/${j.model}`,
        prompt: j.promptText || payload?.promptText || j.promptPreview || j.task,
        response: j.result || payload?.result || j.resultPreview || null,
        ...(includeThinking ? { thinking: j.thinking || payload?.thinking || null } : {}),
        usage: j.usage,
        error: j.error,
        startedAt: j.startedAt ? new Date(j.startedAt).toISOString() : null
      };
    });

    const dshMeta = targetSid ? dshClient.getSessionMeta(targetSid) : null;
    return {
      sessionId: targetSid,
      dshMeta,
      turnsCount: turns.length,
      turns
    };
  }

  getUsageStats({ days = 0, all = false } = {}) {
    const now = Date.now();
    let fromMs = 0;
    let mode = 'all_time';
    if (!all) {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      if (days > 0) d.setDate(d.getDate() - days);
      fromMs = d.getTime();
      mode = days === 0 ? 'today' : `last_${days}_days`;
    }

    const totals = {
      jobs: 0,
      completed: 0,
      failed: 0,
      steps: 0,
      tokens: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0
      }
    };
    const byModelMap = new Map();
    const recentErrors = [];

    for (const job of this.jobs.values()) {
      if (!all && (job.startedAt || 0) < fromMs) continue;
      totals.jobs += 1;
      if (job.status === 'COMPLETED') totals.completed += 1;
      if (job.status === 'FAILED') {
        totals.failed += 1;
        recentErrors.push({
          jobId: job.jobId,
          sessionId: job.sessionId,
          model: `${job.provider}/${job.model}`,
          error: job.error,
          dshError: job.dshError || null,
          at: job.completedAt ? new Date(job.completedAt).toISOString() : null
        });
      }
      totals.steps += job.steps || 0;
      if (job.usage) {
        totals.tokens.inputTokens += job.usage.inputTokens || 0;
        totals.tokens.outputTokens += job.usage.outputTokens || 0;
        totals.tokens.cacheReadTokens += job.usage.cacheReadTokens || 0;
        totals.tokens.cacheWriteTokens += job.usage.cacheWriteTokens || 0;
        totals.tokens.totalTokens += job.usage.totalTokens || 0;

        const key = `${job.provider}/${job.model}`;
        const m = byModelMap.get(key) || {
          model: key,
          jobs: 0,
          steps: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          totalTokens: 0
        };
        m.jobs += 1;
        m.steps += job.steps || 0;
        m.inputTokens += job.usage.inputTokens || 0;
        m.outputTokens += job.usage.outputTokens || 0;
        m.cacheReadTokens += job.usage.cacheReadTokens || 0;
        m.totalTokens += job.usage.totalTokens || 0;
        byModelMap.set(key, m);
      }
    }

    return {
      period: { mode, from: fromMs ? new Date(fromMs).toISOString() : null, to: new Date(now).toISOString() },
      totals,
      byModel: Array.from(byModelMap.values()),
      recentErrors: recentErrors.slice(-5).reverse()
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
