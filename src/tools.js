import { z } from 'zod';
import { CONFIG } from './config.js';
import { dshClient } from './dsh-client.js';
import { jobManager } from './job-manager.js';

export const TOOLS = [
  {
    name: 'harness_delegate_task',
    description: 'Delega una tarea a DeepSeek Harness (dsh headless) con auto-handoff preventivo a los 120s. Soporta sesiones multi-turno con session_id.',
    parameters: {
      task: z.string().describe('Instruccion o prompt para DeepSeek Harness'),
      model: z.string().optional().default(CONFIG.defaultModel).describe('Modelo objetivo (por defecto deepseek-flash)'),
      provider: z.string().optional().default(CONFIG.defaultProvider).describe('Ruta de proveedor en dsh (ej. deepseek-account, deepseek-official)'),
      reasoning_effort: z.string().optional().default(CONFIG.defaultReasoningEffort).describe('Nivel de razonamiento (low, medium, high)'),
      session_id: z.string().optional().describe('ID de sesion existente (session-...) para continuar una conversacion multi-turno'),
      working_dir: z.string().optional().describe('Directorio de trabajo absoluto para dsh'),
      read_only: z.boolean().optional().default(false).describe('Si es true, ejecuta en modo read-only sin modificar archivos en disco'),
      permission_mode: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional().describe('Preset de permisos de dsh'),
      add_dirs: z.array(z.string()).optional().describe('Directorios fisicos adicionales permitidos'),
      timeout_seconds: z.number().optional().default(600).describe('Tiempo maximo total de espera en segundos'),
      include_thinking: z.boolean().optional().default(false).describe('Si es true, incluye el bloque de pensamiento interno en la respuesta'),
      call_depth: z.number().optional().default(0).describe('Profundidad de recursion agentica')
    },
    execute: async (args) => {
      try {
        const jobInfo = jobManager.startJob(args);
        const totalTimeoutMs = (args.timeout_seconds || 600) * 1000;
        const syncWindowMs = 120000;
        const waitMs = totalTimeoutMs <= syncWindowMs ? totalTimeoutMs + 1000 : syncWindowMs;
        const outcome = await jobManager.waitForJob(jobInfo.jobId, waitMs);

        if (outcome.done) {
          const j = outcome.job;
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    jobId: j.jobId,
                    sessionId: j.sessionId,
                    resumedSession: Boolean(j.resumedSession),
                    provider: j.provider,
                    model: j.model,
                    reasoningEffort: j.reasoningEffort,
                    steps: j.steps,
                    usage: j.usage,
                    durationSeconds: j.durationSeconds,
                    ...(args.include_thinking && j.thinking ? { thinking: j.thinking } : {}),
                    response: j.result
                  },
                  null,
                  2
                )
              }
            ]
          };
        }

        if (totalTimeoutMs <= syncWindowMs) {
          jobManager.cancelJob(jobInfo.jobId);
          throw new Error(`Timeout tras ${args.timeout_seconds}s esperando respuesta de DeepSeek Harness.`);
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'HANDOFF_TO_ASYNC',
                  jobId: jobInfo.jobId,
                  sessionId: jobInfo.sessionId,
                  provider: jobInfo.provider,
                  model: jobInfo.model,
                  elapsedSeconds: Math.round(syncWindowMs / 1000),
                  message: 'La tarea excedio 120s y paso a segundo plano. Consulta o recolecta el resultado con harness_check_task.'
                },
                null,
                2
              )
            }
          ]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error en DeepSeek Harness: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_start_task',
    description: 'Lanza una tarea asincrona en segundo plano en DeepSeek Harness y retorna un jobId inmediato sin bloquear el turno.',
    parameters: {
      task: z.string().describe('Instruccion o prompt para DeepSeek Harness'),
      model: z.string().optional().default(CONFIG.defaultModel).describe('Modelo objetivo (por defecto deepseek-flash)'),
      provider: z.string().optional().default(CONFIG.defaultProvider).describe('Ruta de proveedor en dsh'),
      reasoning_effort: z.string().optional().default(CONFIG.defaultReasoningEffort).describe('Nivel de razonamiento (low, medium, high)'),
      session_id: z.string().optional().describe('ID de sesion existente (session-...) para continuar una conversacion multi-turno'),
      working_dir: z.string().optional().describe('Directorio de trabajo absoluto'),
      read_only: z.boolean().optional().default(false).describe('Modo solo lectura'),
      permission_mode: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional().describe('Preset de permisos de dsh'),
      add_dirs: z.array(z.string()).optional().describe('Directorios fisicos adicionales permitidos'),
      timeout_seconds: z.number().optional().default(600).describe('Tiempo maximo en segundos'),
      call_depth: z.number().optional().default(0).describe('Profundidad de recursion agentica')
    },
    execute: async (args) => {
      try {
        const job = jobManager.startJob(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(job, null, 2) }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al iniciar tarea en DeepSeek Harness: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_check_task',
    description: 'Consulta el estado, resultado, tokens y errores de una tarea iniciada con harness_start_task.',
    parameters: {
      task_id: z.string().describe('Identificador del job (dsh_xxxxxxxx)'),
      include_thinking: z.boolean().optional().default(false).describe('Si es true, incluye el bloque de razonamiento si fue capturado')
    },
    execute: async ({ task_id, include_thinking }) => {
      try {
        const res = jobManager.getJob(task_id, include_thinking);
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al consultar tarea: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_cancel_task',
    description: 'Cancela e interrumpe el proceso headless de una tarea activa en HarnessBridge.',
    parameters: {
      task_id: z.string().describe('Identificador del job a cancelar (dsh_xxxxxxxx)')
    },
    execute: async ({ task_id }) => {
      try {
        const res = jobManager.cancelJob(task_id);
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al cancelar tarea: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_list_active_tasks',
    description: 'Lista los jobs recientes registrados localmente por HarnessBridge.',
    parameters: {
      limit: z.number().optional().default(20).describe('Cantidad maxima de jobs a listar')
    },
    execute: async ({ limit }) => {
      try {
        const res = jobManager.listJobs(limit);
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al listar tareas: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_list_sessions',
    description: 'Lista las sesiones persistidas en ~/.dsh/storages/session_projcache/sessions para inspeccionarlas o reanudarlas con session_id.',
    parameters: {
      limit: z.number().optional().default(20).describe('Cantidad maxima de sesiones a listar')
    },
    execute: async ({ limit }) => {
      try {
        const sessions = dshClient.listSessions(limit);
        return {
          content: [{ type: 'text', text: JSON.stringify({ total: sessions.length, sessions }, null, 2) }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al listar sesiones de dsh: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_status',
    description: 'Verifica la disponibilidad del binario dsh, directorio ~/.dsh, defaults configurados y tareas en curso.',
    parameters: {},
    execute: async () => {
      try {
        const health = dshClient.checkHealth();
        const active = jobManager.listJobs(5);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: health.ok ? 'ONLINE' : 'UNAVAILABLE',
                  ...health,
                  recentJobsCount: active.total
                },
                null,
                2
              )
            }
          ]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al verificar estado: ${err.message}` }]
        };
      }
    }
  }
];

export function registerAllTools(server) {
  for (const tool of TOOLS) {
    server.tool(tool.name, tool.description, tool.parameters, tool.execute);
  }
}
