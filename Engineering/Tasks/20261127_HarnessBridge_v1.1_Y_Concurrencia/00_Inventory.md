# INVENTARIO ANATÓMICO: HARNESSBRIDGE v1.1.0 Y CONCURRENCIA DUAL

> **Fecha**: 2026-11-27  
> **Call-sign**: `AGENT-HARNESS-ARCHITECT` (El Arquitecto Auditor)  
> **Objetivo**: Cerrar las 4 brechas frente a OpenBridge (diffs Git, stats/historial, optimización de tokens y skill guía) y certificar ejecución simultánea real junto a OpenBridge sin colisiones.

---

## MICRO-PROBLEMAS

| ID | Micro-Problema | Archivos | Estado |
| :---: | :--- | :--- | :---: |
| **P01** | **Diffs Git (`harness_get_diff` + diff automático)** | `src/dsh-client.js`, `src/job-manager.js`, `src/tools.js` | `RESOLVED` |
| **P02** | **Telemetría y Mensajes (`harness_usage_stats`, `harness_get_messages`)** | `src/dsh-client.js`, `src/job-manager.js`, `src/tools.js` | `RESOLVED` |
| **P03** | **Optimización de Tokens + Skill + v1.1.0** | `src/job-manager.js`, `src/tools.js`, `skills/harness-delegator/SKILL.md`, `package.json`, `plugin.json`, `src/index.js`, `README.md` | `RESOLVED` |
| **P04** | **Prueba de Concurrencia Dual Real (OpenBridge + HarnessBridge)** | `test/test-dual-concurrent.js` | `RESOLVED` |
