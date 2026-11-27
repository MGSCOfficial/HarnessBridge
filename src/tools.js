import { z } from 'zod';
import { CONFIG } from './config.js';
import { dshClient } from './dsh-client.js';
import { jobManager } from './job-manager.js';

export const TOOLS = [
  {
    name: 'harness_delegate_task',
    description: 'Delega una tarea a DeepSeek Harness (dsh headless) con auto-handoff preventivo a los 120s. Soporta sesiones multi-turno con session_id y captura automatica de diffs Git.',
    parameters: {
      task: z.string().describe('Instruccion o prompt para DeepSeek Harness'),
      model: z.string().optional().default(CONFIG.defaultModel).describe('Modelo objetivo (por defecto deepseek-flash)'),
      provider: z.string().optional().default(CONFIG.defaultProvider).describe('Ruta de proveedor en dsh (ej. deepseek-account, deepseek-official)'),
      reasoning_effort: z.string().optional().default(CONFIG.defaultReasoningEffort).describe('Nivel de razonamiento (low, medium, high)'),
      session_id: z.string().optional().describe('ID de sesion existente (session-...) para continuar una conversacion multi-turno'),
      working_dir: z.string().optional().describe('Directorio de trabajo absoluto para dsh'),
      read_only: z.boolean().optional().default(false).describe('Si es true, ejecuta con --permission-mode read-only nativo sin modificar archivos'),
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
                text: JSON.stringify({
                  jobId: j.jobId,
                  sessionId: j.sessionId,
                  resumedSession: Boolean(j.resumedSession),
                  provider: j.provider,
                  model: j.model,
                  reasoningEffort: j.reasoningEffort,
                  steps: j.steps,
                  usage: j.usage,
                  durationSeconds: j.durationSeconds,
                  ...(j.diffSummary ? { diffSummary: j.diffSummary } : {}),
                  ...(j.diff ? { diff: j.diff } : {}),
                  ...(args.include_thinking && j.thinking ? { thinking: j.thinking } : {}),
                  response: j.result
                })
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
              text: JSON.stringify({
                status: 'HANDOFF_TO_ASYNC',
                jobId: jobInfo.jobId,
                sessionId: jobInfo.sessionId,
                provider: jobInfo.provider,
                model: jobInfo.model,
                elapsedSeconds: Math.round(syncWindowMs / 1000),
                message: 'La tarea excedio 120s y paso a segundo plano. Consulta o recolecta el resultado con harness_check_task.'
              })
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
      read_only: z.boolean().optional().default(false).describe('Modo solo lectura nativo'),
      permission_mode: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional().describe('Preset de permisos de dsh'),
      add_dirs: z.array(z.string()).optional().describe('Directorios fisicos adicionales permitidos'),
      timeout_seconds: z.number().optional().default(600).describe('Tiempo maximo en segundos'),
      call_depth: z.number().optional().default(0).describe('Profundidad de recursion agentica')
    },
    execute: async (args) => {
      try {
        const job = jobManager.startJob(args);
        return { content: [{ type: 'text', text: JSON.stringify(job) }] };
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
    description: 'Consulta el estado, resultado, diffs, tokens y errores de una tarea iniciada con harness_start_task.',
    parameters: {
      task_id: z.string().describe('Identificador del job (dsh_xxxxxxxx)'),
      include_thinking: z.boolean().optional().default(false).describe('Si es true, incluye el bloque de razonamiento si fue capturado')
    },
    execute: async ({ task_id, include_thinking }) => {
      try {
        const res = jobManager.getJob(task_id, include_thinking);
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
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
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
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
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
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
        return { content: [{ type: 'text', text: JSON.stringify({ total: sessions.length, sessions }) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al listar sesiones de dsh: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_get_messages',
    description: 'Lee el historial de turnos (prompt, respuesta, tokens y metadata de ~/.dsh) asociados a un session_id o task_id.',
    parameters: {
      session_id: z.string().optional().describe('ID de sesion de DeepSeek Harness (session-...)'),
      task_id: z.string().optional().describe('ID de job de HarnessBridge (dsh_xxxxxxxx)'),
      include_thinking: z.boolean().optional().default(false).describe('Si es true, incluye bloques de pensamiento interno')
    },
    execute: async ({ session_id, task_id, include_thinking }) => {
      try {
        if (!session_id && !task_id) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Debes indicar session_id o task_id.' }]
          };
        }
        const res = jobManager.getSessionMessages({
          sessionId: session_id,
          taskId: task_id,
          includeThinking: include_thinking
        });
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al leer mensajes: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_get_diff',
    description: 'Obtiene git status y git diff del directorio de trabajo donde opero DeepSeek Harness para auditar cambios antes de commitear.',
    parameters: {
      working_dir: z.string().describe('Ruta absoluta del repositorio o directorio de trabajo'),
      max_bytes: z.number().optional().default(12000).describe('Limite maximo de bytes del diff devuelto')
    },
    execute: async ({ working_dir, max_bytes }) => {
      try {
        const res = await dshClient.getGitDiff(working_dir, max_bytes);
        return { content: [{ type: 'text', text: JSON.stringify(res) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al obtener diff: ${err.message}` }]
        };
      }
    }
  },
  {
    name: 'harness_usage_stats',
    description: 'Agrega tokens consumidos por modelo, sesiones y errores recientes registrados por HarnessBridge.',
    parameters: {
      days: z.number().optional().default(0).describe('Ventana en dias hacia atras (0 = hoy)'),
      all: z.boolean().optional().default(false).describe('Si es true, devuelve el acumulado historico completo')
    },
    execute: async ({ days, all }) => {
      try {
        const stats = jobManager.getUsageStats({ days, all });
        return { content: [{ type: 'text', text: JSON.stringify(stats) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error al consultar estadisticas: ${err.message}` }]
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
              text: JSON.stringify({
                status: health.ok ? 'ONLINE' : 'UNAVAILABLE',
                ...health,
                recentJobsCount: active.total
              })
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
