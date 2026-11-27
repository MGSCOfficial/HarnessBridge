# HarnessBridge MCP (v1.0.0)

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
 │                    HARNESSBRIDGE MCP (v1.0)                  │
 │  • Ejecución síncrona (auto-handoff 120s) y asíncrona        │
 │  • Overlay --patch automático para deepseek-account          │
 │  • Continuidad multi-turno via --session-id                  │
 │  • Persistencia JSONL + payloads segregados                  │
 └──────────────────────────────┬───────────────────────────────┘
                                │ dsh --profile headless --json
 ┌──────────────────────────────▼───────────────────────────────┐
 │                 DEEPSEEK HARNESS LOCAL (dsh)                 │
 └──────────────────────────────────────────────────────────────┘
```

---

## 🛠️ Herramientas MCP Expuestas (7)

| Herramienta | Modo | Descripción |
| :--- | :---: | :--- |
| `harness_delegate_task` | **Síncrono** | Ejecuta una tarea en `dsh headless` con auto-handoff preventivo a los 120s y soporte multi-turno (`session_id`). |
| `harness_start_task` | **Asíncrono** | Lanza un job en background retornando `jobId` inmediato sin bloquear el turno. |
| `harness_check_task` | **Consulta** | Consulta estado, respuesta, tokens y errores de un `jobId`. |
| `harness_cancel_task` | **Control** | Termina el proceso `dsh` activo de un `jobId`. |
| `harness_list_active_tasks` | **Control** | Lista los jobs recientes registrados localmente por HarnessBridge. |
| `harness_list_sessions` | **Sesiones** | Lista sesiones persistidas en `~/.dsh/storages/session_projcache/sessions`. |
| `harness_status` | **Diagnóstico** | Verifica binario `dsh`, directorio `~/.dsh`, defaults y tareas recientes. |

---

## 📋 Requisitos Previos

1. **Node.js**: Versión `>= 18.0.0`.
2. **DeepSeek Harness** instalado (con sesión iniciada en la app si usas `deepseek-account`, o `DEEPSEEK_API_KEY` si usas `deepseek-official`).

---

## 🚀 Instalación y Configuración

```bash
git clone https://github.com/MGSCOfficial/HarnessBridge.git
cd HarnessBridge
npm install
```

En `mcp_config.json` de Antigravity:

```json
{
  "mcpServers": {
    "harnessbridge": {
      "command": "node",
      "args": [
        "<RUTA_ABSOLUTA>/HarnessBridge/src/index.js"
      ]
    }
  }
}
```

### Variables de entorno opcionales

| Variable | Default | Efecto |
| :--- | :--- | :--- |
| `DSH_CLI_PATH` | autodetección Windows / `dsh` | Ruta al ejecutable `dsh.cmd` o `dsh` |
| `DSH_HOME` | `~/.dsh` | Directorio de perfiles, credenciales y sesiones de `dsh` |
| `DSH_PROVIDER` | `deepseek-account` | Proveedor por defecto (`deepseek-account` o `deepseek-official`) |
| `DSH_MODEL` | `deepseek-flash` | Modelo por defecto en DeepSeek Harness |
| `DSH_REASONING_EFFORT` | `high` | Esfuerzo de razonamiento (`low`, `medium`, `high`) |
| `DSH_PERMISSION_MODE` | `workspace-write` | Preset de permisos (`read-only`, `workspace-write`, `danger-full-access`) |
| `HARNESSBRIDGE_DATA_DIR` | `~/.harnessbridge` | Directorio para `jobs.jsonl`, `payloads/` y `patches/` |

---

## 🧪 Verificación

```bash
npm test       # Comprobación sintáctica + suite unitaria aislada
npm run test:live  # Prueba real extremo a extremo contra dsh headless (incluye resume)
```

---

## 👤 Autoría y Licencia

* **Desarrollo y Arquitectura**: **MGSC** ([@MGSCOfficial](https://github.com/MGSCOfficial))
* **Licencia**: MIT
