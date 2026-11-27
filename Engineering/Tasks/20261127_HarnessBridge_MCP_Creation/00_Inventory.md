# INVENTARIO ANATÓMICO: HARNESSBRIDGE MCP (v1.0.0)

> **Fecha**: 2026-11-27  
> **Call-sign**: `AGENT-HARNESS-ARCHITECT` (El Arquitecto Auditor)  
> **Objetivo**: Puente MCP ligero y desacoplado entre Google Antigravity y DeepSeek Harness (`dsh --profile headless --json`), conectando únicamente con Antigravity en topología estrella.

---

## MICRO-PROBLEMAS

| ID | Micro-Problema | Archivos | Estado |
| :---: | :--- | :--- | :---: |
| **P01** | **Configuración y Cliente `dsh` Headless (`src/config.js`, `src/dsh-client.js`)**: Resolución automática de `dsh.cmd`/`dsh`, generación dinámica de `--patch` para habilitar `credentials` + `authorization` + `deepseek-account` en modo headless sin alterar perfiles del usuario, envío de prompt por `stdin` y parser NDJSON en tiempo real. | `src/config.js`, `src/dsh-client.js` | `RESOLVED` |
| **P02** | **Gestor de Jobs, Persistencia y Sandbox (`src/job-manager.js`, `src/sandbox-manager.js`)**: Ejecución síncrona con auto-handoff a 120s (respetando `timeout_seconds <= 120`), ejecución asíncrona paralela, cancelación real del proceso hijo, `jobs.jsonl` + `payloads/<id>.json` segregados y guardián de recursión. | `src/job-manager.js`, `src/sandbox-manager.js` | `RESOLVED` |
| **P03** | **Servidor MCP, Herramientas y Docs (`src/tools.js`, `src/index.js`, `plugin.json`, `mcp_config.json`, `README.md`)**: 7 herramientas `harness_*`, registro en Antigravity `mcp_config.json` y suite de pruebas unitarias + humo en vivo. | `src/tools.js`, `src/index.js`, `test/*.js`, `README.md` | `RESOLVED` |
