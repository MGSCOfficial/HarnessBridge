import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const winAppRoot = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'DeepSeek Harness');
const winExePath = path.join(winAppRoot, 'DeepSeek Harness.exe');
const winCliJsPath = path.join(
  winAppRoot,
  'resources',
  'app.asar',
  'dsh',
  'node_modules',
  '@deepseek-ai',
  'dsh-desktop-host',
  'lib',
  'cli.js'
);
const winDshPath = path.join(winAppRoot, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');

function resolveDshLaunch() {
  if (process.env.DSH_CLI_PATH) {
    return { mode: 'cli', command: process.env.DSH_CLI_PATH, baseArgs: [], env: {} };
  }
  if (process.platform === 'win32' && fs.existsSync(winExePath) && fs.existsSync(path.join(winAppRoot, 'resources', 'app.asar'))) {
    return {
      mode: 'electron-node',
      command: winExePath,
      baseArgs: ['--expose-internals', winCliJsPath],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    };
  }
  if (process.platform === 'win32' && fs.existsSync(winDshPath)) {
    return { mode: 'cli', command: winDshPath, baseArgs: [], env: {} };
  }
  return { mode: 'cli', command: process.platform === 'win32' ? 'dsh.cmd' : 'dsh', baseArgs: [], env: {} };
}

function resolveDataDir() {
  const custom = process.env.HARNESSBRIDGE_DATA_DIR;
  const dir = custom || path.join(os.homedir(), '.harnessbridge');
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {}
  }
  return dir;
}

const dataDir = resolveDataDir();
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const dshLaunch = resolveDshLaunch();

export const CONFIG = {
  dshPath: dshLaunch.command,
  dshLaunch,
  dshHome,
  dshSessionsDir: path.join(dshHome, 'storages', 'session_projcache', 'sessions'),
  dshCredentialsFile: path.join(dshHome, '.credentials.yaml'),
  defaultProvider: process.env.DSH_PROVIDER || 'deepseek-account',
  defaultModel: process.env.DSH_MODEL || 'deepseek-flash',
  defaultReasoningEffort: process.env.DSH_REASONING_EFFORT || 'high',
  defaultPermissionMode: process.env.DSH_PERMISSION_MODE || 'workspace-write',
  requestTimeoutMs: parseInt(process.env.DSH_TIMEOUT_MS || '600000', 10),
  dataDir,
  patchesDir: path.join(dataDir, 'patches'),
  jobsFile: path.join(dataDir, 'jobs.jsonl'),
  payloadsDir: path.join(dataDir, 'payloads'),
  payloadTtlDays: parseInt(process.env.HARNESSBRIDGE_PAYLOAD_TTL_DAYS || '7', 10),
  jobsRetention: parseInt(process.env.HARNESSBRIDGE_JOBS_RETENTION || '200', 10),
  allowNested: process.env.HARNESSBRIDGE_ALLOW_NESTED === '1',
  maxDepth: parseInt(process.env.HARNESSBRIDGE_MAX_DEPTH || '2', 10)
};
