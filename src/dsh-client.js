import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';

function sanitizeYamlScalar(val) {
  return String(val).replace(/[\r\n"'`]/g, '').trim();
}

/**
 * Genera un overlay YAML --patch para el perfil headless de dsh, habilitando
 * credentials/authorization/deepseek-account cuando se usa la cuenta de escritorio.
 */
export function buildHeadlessPatchYaml({
  provider = CONFIG.defaultProvider,
  model = CONFIG.defaultModel,
  reasoningEffort = CONFIG.defaultReasoningEffort
} = {}) {
  const safeProvider = sanitizeYamlScalar(provider);
  const safeModel = sanitizeYamlScalar(model);
  const safeEffort = sanitizeYamlScalar(reasoningEffort);

  const lines = [];
  if (safeProvider === 'deepseek-account') {
    lines.push('- id: credentials', '  disabled: false');
    lines.push('- id: authorization', '  disabled: false');
    lines.push('- id: deepseek-account', '  disabled: false');
  }
  lines.push(
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    `    provider: ${safeProvider}`,
    `    model: ${safeModel}`
  );
  if (safeEffort) {
    lines.push(`    reasoningEffort: ${safeEffort}`);
  }
  return lines.join('\n') + '\n';
}

export function ensurePatchFile(options = {}) {
  if (!fs.existsSync(CONFIG.patchesDir)) {
    fs.mkdirSync(CONFIG.patchesDir, { recursive: true });
  }
  const provider = sanitizeYamlScalar(options.provider || CONFIG.defaultProvider);
  const model = sanitizeYamlScalar(options.model || CONFIG.defaultModel);
  const reasoningEffort = sanitizeYamlScalar(options.reasoningEffort || CONFIG.defaultReasoningEffort);
  const key = `${provider}_${model}_${reasoningEffort}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const patchPath = path.join(CONFIG.patchesDir, `${key}.yml`);
  const content = buildHeadlessPatchYaml({ provider, model, reasoningEffort });
  fs.writeFileSync(patchPath, content, 'utf8');
  return patchPath;
}

/**
 * Parsea la salida NDJSON emitida por `dsh --profile headless --json`.
 */
export function parseDshEvents(ndjsonText) {
  let sessionId = null;
  let cwd = null;
  let thinking = '';
  let text = '';
  let finalText = null;
  let error = null;
  let reasonKind = null;
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0
  };
  let steps = 0;

  for (const rawLine of String(ndjsonText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      continue;
    }

    if (evt.type === 'session') {
      sessionId = evt.sessionId || sessionId;
      cwd = evt.cwd || cwd;
    } else if (evt.type === 'thinking' && evt.text) {
      thinking += evt.text;
    } else if (evt.type === 'text' && evt.text) {
      text += evt.text;
    } else if (evt.type === 'status' && evt.phase === 'step_end') {
      steps += 1;
      if (evt.usage) {
        usage.inputTokens += evt.usage.inputTokens || 0;
        usage.outputTokens += evt.usage.outputTokens || 0;
        usage.cacheReadTokens += evt.usage.cacheReadTokens || 0;
        usage.cacheWriteTokens += evt.usage.cacheWriteTokens || 0;
        usage.totalTokens += evt.usage.totalTokens || 0;
      }
    } else if (evt.type === 'status' && evt.phase === 'turn_end' && evt.reason) {
      reasonKind = evt.reason.kind || reasonKind;
      if (evt.reason.kind === 'error' && evt.reason.error) {
        error = evt.reason.error;
      }
    } else if (evt.type === 'final') {
      sessionId = evt.sessionId || sessionId;
      if (typeof evt.text === 'string' && evt.text.length > 0) {
        finalText = evt.text;
      }
      if (evt.reason) {
        reasonKind = evt.reason.kind || reasonKind;
        if (evt.reason.kind === 'error' && evt.reason.error) {
          error = evt.reason.error;
        }
      }
    }
  }

  return {
    sessionId,
    cwd,
    thinking: thinking.trim(),
    text: (finalText !== null ? finalText : text).trim(),
    usage,
    steps,
    reasonKind: reasonKind || (error ? 'error' : 'completed'),
    error
  };
}

class DshClient {
  checkHealth() {
    const cliExists =
      fs.existsSync(CONFIG.dshPath) ||
      CONFIG.dshPath === 'dsh' ||
      CONFIG.dshPath === 'dsh.cmd';
    const dshHomeExists = fs.existsSync(CONFIG.dshHome);
    const hasCredentialsFile = fs.existsSync(CONFIG.dshCredentialsFile);
    const sessionsCount = fs.existsSync(CONFIG.dshSessionsDir)
      ? fs.readdirSync(CONFIG.dshSessionsDir).filter((f) => f.endsWith('.json')).length
      : 0;

    return {
      ok: cliExists && dshHomeExists,
      dshPath: CONFIG.dshPath,
      cliFound: fs.existsSync(CONFIG.dshPath),
      dshHome: CONFIG.dshHome,
      dshHomeExists,
      hasCredentialsFile,
      persistedSessionsCount: sessionsCount,
      defaultProvider: CONFIG.defaultProvider,
      defaultModel: CONFIG.defaultModel,
      defaultReasoningEffort: CONFIG.defaultReasoningEffort
    };
  }

  listSessions(limit = 20) {
    if (!fs.existsSync(CONFIG.dshSessionsDir)) return [];
    const files = fs
      .readdirSync(CONFIG.dshSessionsDir)
      .filter((f) => f.startsWith('session-') && f.endsWith('.json'))
      .map((f) => {
        const fullPath = path.join(CONFIG.dshSessionsDir, f);
        try {
          const stat = fs.statSync(fullPath);
          return { file: f, fullPath, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, limit);

    return files.map(({ file, fullPath, mtimeMs }) => {
      try {
        const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const rec = data?.record || {};
        const rows = rec.rows || {};
        return {
          sessionId: file.replace(/\.json$/, ''),
          title: rows.title?.val || null,
          cwd: rows.workingDirectory?.val || rec.identity?.cwd || null,
          model: rows.modelSelection?.val || null,
          sandboxMode: rows.sandboxMode?.val || null,
          tokenUsage: rows.tokenUsage?.val || null,
          createdAt: rec.identity?.createdAt ? new Date(rec.identity.createdAt).toISOString() : null,
          updatedAt: new Date(mtimeMs).toISOString()
        };
      } catch {
        return {
          sessionId: file.replace(/\.json$/, ''),
          updatedAt: new Date(mtimeMs).toISOString()
        };
      }
    });
  }

  /**
   * Ejecuta una tarea en `dsh --profile headless --json`, retornando una promesa
   * junto con un handle `cancel()` que termina limpiamente el proceso hijo.
   */
  runTask(options = {}) {
    const {
      task,
      provider = CONFIG.defaultProvider,
      model = CONFIG.defaultModel,
      reasoningEffort = CONFIG.defaultReasoningEffort,
      sessionId = null,
      permissionMode = CONFIG.defaultPermissionMode,
      approvalPolicy = 'never',
      addDirs = [],
      workingDir = process.cwd(),
      timeoutMs = CONFIG.requestTimeoutMs,
      onSessionDetected = null
    } = options;

    const patchPath = ensurePatchFile({ provider, model, reasoningEffort });
    const args = [
      '--profile',
      'headless',
      '--patch',
      patchPath,
      '--json',
      '--permission-mode',
      permissionMode,
      '--approval-policy',
      approvalPolicy
    ];

    if (sessionId) {
      args.push('--session-id', sessionId);
    }
    if (Array.isArray(addDirs)) {
      for (const dir of addDirs) {
        if (dir) args.push('--add-dir', dir);
      }
    }
    args.push('-'); // Leer el prompt desde stdin para evitar escaping / límites de argv

    const launch = CONFIG.dshLaunch || { command: CONFIG.dshPath, baseArgs: [], env: {} };
    const fullArgs = [...launch.baseArgs, ...args];
    const useShell = launch.command.endsWith('.cmd') || launch.command.endsWith('.bat');
    const spawnCmd = useShell && launch.command.includes(' ') ? `"${launch.command}"` : launch.command;
    let child = null;
    let cancelled = false;
    let timedOut = false;

    const promise = new Promise((resolve, reject) => {
      const startTime = Date.now();
      child = spawn(spawnCmd, fullArgs, {
        cwd: workingDir || process.cwd(),
        env: { ...process.env, ...launch.env, DSH_HOME: CONFIG.dshHome },
        shell: useShell,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      let stdoutBuf = '';
      let stderrBuf = '';
      let lineRemainder = '';
      let detectedSid = sessionId || null;

      const timer = setTimeout(() => {
        timedOut = true;
        if (child && !child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {}
        }
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        const str = chunk.toString('utf8');
        stdoutBuf += str;
        lineRemainder += str;
        const lines = lineRemainder.split(/\r?\n/);
        lineRemainder = lines.pop() || '';
        for (const l of lines) {
          const trimmed = l.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const evt = JSON.parse(trimmed);
            if (evt.type === 'session' && evt.sessionId && !detectedSid) {
              detectedSid = evt.sessionId;
              if (typeof onSessionDetected === 'function') {
                onSessionDetected(detectedSid);
              }
            }
          } catch {}
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`Error lanzando DeepSeek Harness (${CONFIG.dshPath}): ${err.message}`));
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (cancelled) {
          reject(new Error('Tarea cancelada por el usuario'));
          return;
        }
        if (timedOut) {
          reject(new Error(`Timeout tras ${Math.round(timeoutMs / 1000)}s esperando respuesta de DeepSeek Harness`));
          return;
        }

        const parsed = parseDshEvents(stdoutBuf);
        if (parsed.error || parsed.reasonKind === 'error') {
          const errCode = parsed.error?.code ? `[${parsed.error.code}] ` : '';
          const errMsg = parsed.error?.message || stderrBuf.trim() || `dsh finalizó con código ${code}`;
          const err = new Error(`${errCode}${errMsg}`);
          err.dshError = parsed.error || { message: errMsg };
          err.sessionId = parsed.sessionId || detectedSid;
          reject(err);
          return;
        }

        if (code !== 0 && !parsed.text) {
          reject(new Error(stderrBuf.trim() || `DeepSeek Harness salió con código ${code}`));
          return;
        }

        resolve({
          sessionId: parsed.sessionId || detectedSid,
          cwd: parsed.cwd || workingDir,
          provider,
          model,
          reasoningEffort,
          text: parsed.text,
          thinking: parsed.thinking,
          usage: parsed.usage,
          steps: parsed.steps,
          durationMs: Date.now() - startTime
        });
      });

      child.stdin.write(String(task || ''));
      child.stdin.end();
    });

    return {
      promise,
      cancel: () => {
        cancelled = true;
        if (child && !child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {}
        }
      }
    };
  }
}

export const dshClient = new DshClient();
