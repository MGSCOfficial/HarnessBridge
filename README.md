# HarnessBridge MCP (v1.1.0)

> **⚠️ AVISO DE ESTADO: PROYECTO EN FASE BETA Y DESARROLLO ACTIVO**  
> Puente ligero bajo **Model Context Protocol (MCP)** que conecta **Google Antigravity** directamente con **DeepSeek Harness (`dsh`)** en modo `headless --json`, en topología estrella sin intermediarios.

---

## 🎯 Arquitectura

```
 ┌──────────────────────────────────────────────────────────────┐
 │                GOOGLE ANTIGRAVITY (Orquestador)              │
 └──────────────────────────────┬───────────────────────────────┘
                                │ JSON-RPC (MCP sobre stdio)
 ┌──────────────────────────────▼───────────────────────────────┐
 │                    HARNESSBRIDGE MCP (v1.1)                  │
 │  • Ejecución síncrona (auto-handoff 120s) y asíncrona        │
 │  • Overlay --patch automático para deepseek-account          │
 │  • Continuidad multi-turno via --session-id                  │
 │  • Captura de git diff, telemetría y payloads segregados     │
 └──────────────────────────────┬───────────────────────────────┘
                                │ dsh --profile headless --json
 ┌──────────────────────────────▼───────────────────────────────┐
 │                 DEEPSEEK HARNESS LOCAL (dsh)                 │
 └──────────────────────────────────────────────────────────────┘
```

---

## 🛠️ Herramientas MCP Expuestas (10)

| Herramienta | Modo | Descripción |
| :--- | :---: | :--- |
| `harness_delegate_task` | **Síncrono** | Ejecuta una tarea en `dsh headless` con auto-handoff preventivo a los 120s, soporte multi-turno (`session_id`) y captura automática de `git diff`. |
| `harness_start_task` | **Asíncrono** | Lanza un job en background retornando `jobId` inmediato sin bloquear el turno. |
| `harness_check_task` | **Consulta** | Consulta estado, respuesta, `diffSummary`, tokens y errores de un `jobId`. |
| `harness_cancel_task` | **Control** | Termina el proceso `dsh` activo de un `jobId`. |
| `harness_list_active_tasks` | **Control** | Lista los jobs recientes registrados localmente por HarnessBridge. |
| `harness_list_sessions` | **Sesiones** | Lista sesiones persistidas en `~/.dsh/storages/session_projcache/sessions`. |
| `harness_get_messages` | **Sesiones** | Lee turnos registrados de un `session_id` o `task_id` junto a la metadata de `~/.dsh`. |
| `harness_get_diff` | **Auditoría** | Obtiene `git status` y `git diff` acotado del `working_dir`. |
| `harness_usage_stats` | **Consumo** | Agrega tokens consumidos por modelo, sesiones y errores recientes. |
| `harness_status` | **Diagnóstico** | Verifica binario `dsh`, directorio `~/.dsh`, defaults y tareas recientes. |

---

## 🧠 Skill Incluida (`/skills`)

- **`harness-delegator`**: Guía de uso y buenas prácticas de ahorro de tokens (`skills/harness-delegator/SKILL.md`).

---

## 📋 Requisitos Previos

1. **Node.js**: Versión `>= 18.0.0`.
2. **DeepSeek Harness** instalado (con sesión iniciada en la app si usas `deepseek-account`, o `DEEPSEEK_API_KEY` si usas `deepseek-official`).

---

## 🧪 Verificación

```bash
npm test            # Comprobación sintáctica + suite unitaria aislada
npm run test:live   # Prueba real extremo a extremo contra dsh headless (incluye resume)
```

---

## 👤 Autoría y Licencia

* **Desarrollo y Arquitectura**: **MGSC** ([@MGSCOfficial](https://github.com/MGSCOfficial))
* **Licencia**: MIT
