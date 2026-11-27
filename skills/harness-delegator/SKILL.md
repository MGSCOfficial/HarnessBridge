---
name: harness-delegator
description: Puente MCP ligero para delegar tareas a DeepSeek Harness (dsh headless) desde Antigravity, con sandbox nativo, sesiones multi-turno y lectura de diffs/estadísticas.
---

# HARNESSBRIDGE DELEGATOR GUIDE (v1.1)

> 🔗 **Repositorio Oficial**: [https://github.com/MGSCOfficial/HarnessBridge](https://github.com/MGSCOfficial/HarnessBridge)  
> 👤 **Autor**: MGSCO ([@MGSCOfficial](https://github.com/MGSCOfficial))

HarnessBridge conecta **Google Antigravity** directamente con **DeepSeek Harness (`dsh`)** en topología estrella (sin pasar por OpenCode), ideal para trabajar en paralelo con OpenBridge.

---

## 1. HERRAMIENTAS DEL PUENTE (10 TOOLS)

- **`harness_delegate_task`**: Ejecución síncrona con auto-handoff preventivo a los `120s`. Usa `read_only: true` para análisis sin escritura (impone `--permission-mode read-only` nativo) y `session_id` para continuar conversaciones aprovechando *prompt caching*.
- **`harness_start_task`**: Disparo asíncrono inmediato (`<50ms`) para paralelizar tareas.
- **`harness_check_task`**: Recolecta estado, respuesta, tokens y resumen de cambios (`diffSummary`) de un `jobId`.
- **`harness_cancel_task`**: Termina el proceso `dsh` de un `jobId`.
- **`harness_list_active_tasks`**: Lista jobs recientes en HarnessBridge.
- **`harness_list_sessions`**: Lista sesiones persistidas en `~/.dsh`.
- **`harness_get_messages`**: Lee turnos registrados para un `session_id` o `task_id` junto a la metadata de `~/.dsh`.
- **`harness_get_diff`**: Obtiene `git status` y `git diff` del `working_dir` donde trabajó `dsh`.
- **`harness_usage_stats`**: Agrega tokens consumidos por modelo, sesiones y errores recientes de cuota.
- **`harness_status`**: Salud del binario `dsh` y configuración activa.

---

## 2. BUENAS PRÁCTICAS DE AHORRO DE TOKENS

1. Mantén `include_thinking: false` salvo que necesites depurar razonamiento.
2. Reutiliza `session_id` en seguimientos sobre el mismo problema para aprovechar `cacheReadTokens`.
3. Audita cambios con `harness_get_diff` antes de leer archivos completos.
