# AWM · Evidencia reutilizable y calidad verificable — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development`
> (recommended) or `executing-plans` to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reducir lecturas redundantes y ejecuciones posteriores al sello sin retirar revisores y conservar evidencia auditable por ejecución.

**Architecture:** El CLI prepara contexto, evalúa equivalencia y mantiene una proyección de auditoría separada de la autoridad de QA. El registry consume estas capacidades en una entrega dependiente.

**Tech Stack:** Node.js, TypeScript, Commander, Jest y Git.

**Change Record:** `quality-evidence-cli`

**Criterios de aceptación:**
- ninguno — Los casos funcionales se verifican en repositorios temporales antes de entregar. El ahorro observado en futuros desarrollos queda fuera del cierre.

**Modo de ejecución:** interactivo

**Modo de despacho:** proveedor-nativo

---

**Estado** · Propuesta para auditoría de diseño y plan. Ningún slice está ejecutado. [Diseño](2026-12-23-quality-evidence-design.md) · [Anexo de ejecución del registry](registry/2026-12-23-quality-evidence-skills-plan.md).

## Cómo revisar el conjunto

Hay un diseño y dos manifiestos seriales porque el validador exige que cada fuente esté contenida en su propia raíz. S1–S11 pertenecen a `Kodria/agentic-workflow` desde `adaea71`. R1–R4 pertenecen a `Kodria/awm-baseline-registry` desde `9b02dcb`. El anexo viaja en este PR solo para auditarlo. No realizar operaciones en un segundo repositorio desde un slice del CLI. Ningún cambio de software, release o instalación está autorizado por la mera presencia de estos documentos.

1. Localizar el ID de Drive en los dos mapas. Hay 68 IDs entre ambos, incluidos VAL y PEN, con un único slice responsable de cada uno. Cada fila de Evidence da el caso discriminante en su suite. Las referencias a otro slice indican consumo, nunca propiedad duplicada.
2. Contrastar el caso con el requisito del diseño. Marcar cubierto, parcial, ausente o contradictorio. Distinguir tener diseñada la prueba de haberla ejecutado. En PEN-01 y PEN-02 distinguir los parámetros técnicos de las cuatro decisiones ya cerradas del 23-12-2026. PEN-03 conserva la dotación actual. No hay pantalla ni auditoría ejecutada por otro modelo.
3. Comprobar en especial los límites de la tabla siguiente. Ninguna afirmación de ahorro depende de un ciclo futuro.

| Integración | Productor del CLI | Consumidor en el registry | Prueba de frontera |
|---|---|---|---|
| Arranque y caminos alternativos | S1, S3, S4 | R1 | Comparar las dos entradas y la vía directa a TDD sin imponer plan. |
| Autoría | S2 | R2 | Eliminar el consumidor de un contrato y probar una aserción vacía por separado. |
| Contexto, medición y evidencia | S5–S8 | R3 | Cada control ejecutado con su causa registrada, dos revisores y dos dictámenes sobre el candidato correcto. |
| Sello, documentación, retro y entrega | S9–S11 | R3, R4 | El árbol técnico queda congelado. La advertencia por telemetría ausente no equivale a perder la aprobación. |

**Preparación futura.** Conservar el diseño en la rama de ejecución. Validar el manifiesto de esta raíz antes de admitirlo. Preparar dependencias de `cli/` según la constitución y construir el binario del árbol cuando una prueba lo invoque. Usar raíces Git temporales, HOME y AWM_HOME aislados, herramientas de prueba locales y procesos que cuenten invocaciones fuera del árbol. Ejecutar npm desde la raíz con los argumentos del manifiesto. Las superficies `core/` y `commands/` son relativas a `cli/src/`. `src/index.ts` indica `cli/src/index.ts`. Las llaves enumeran archivos de una carpeta. (+) marca módulos nuevos.

**Activación y reversión.** S11 negocia la capacidad y fija la generación por ejecución, S9 verifica el estado, R1 anuncia compatibilidad y R4 valida la instalación. Probar los cambios intermedios con fixtures. No activar hasta disponer del par compatible. Ante una reversión intermedia conservar el ciclo suspendido y restaurar el par para reanudar. No ejecutar la vía antigua sobre un ciclo nuevo congelado.

**Orden de cierre durante la implementación.** Ejecutar o satisfacer los comandos de cierre declarados y la suite de regresión del CLI según la política de la rama antes de aprobar QA. Una vez instalado el protocolo nuevo, el cierre administrativo solo compara los hechos sellados. El plan no autoriza ignorar los controles del CLI que lo está ejecutando.

**Estado al redactar.** El preflight estático estricto pasó en un entorno aislado con CLI 9.24.3, baseline v4.14.2 y personal v1.12.0. Se verificó el kernel del CLI, con 25 KB frente a 69 KB de presupuesto. `depcheck` carece de entradas efectivas, por lo que no podrá recibir un acierto hasta que se conozcan. Respetar esa incertidumbre en S7. El registry tiene una excepción local documentada en el anexo. Validar manifiestos aquí no acredita las pruebas futuras.

## Enmiendas de auditoría sobre e987d84, 21f35b3 y ece08e8 · 23-12-2026

Las cuatro decisiones del propietario están en el diseño. Se conservan 53 IDs en el CLI y 15 en el registry (EJE-07 se agregó el 25-12), con un único slice responsable por ID. La matriz siguiente identifica además las dependencias de entrega. Cada caso se especifica en la sección del slice y se ejecutará durante la implementación. Las rutas son relativas a `cli/src/` salvo indicación de registry o raíz.

| Punto | Requisitos afectados | Responsable y archivos críticos | Comprobación discriminante |
|---|---|---|---|
| B1 | ENT-02, VAL-01 | S1 `core/currentness/entry.ts` y R1 hooks de sesión | Sesión anterior y texto del agente fallan. Nueva sesión con paquete vigente pasa. |
| B2 | PRO-02, VAL-09 | S4 `core/audit/binding.ts` y R1 `using-git-worktrees` | Cambio de raíz, corte y reanudación dejan una historia en la rama destino. |
| B3 | QA-05, EJE-04, EJE-06, VAL-03 | S4 localización, S5 `core/evidence/native-verdict.ts`, S6 consumo, S9 sello y R3 roles | T6 Claude y T8 Cursor por hooks reales, sin journal. Distinguir retraso, conflicto, otro despacho y autoría. Verificar el recorrido instalado. |
| B4 | CAC-06, VAL-06 | S9 `core/evidence/phase-state.ts`, S11 `core/admission/registry-contracts.ts` y R1/R4 | Matriz 2×2, marcador anterior, pérdida de sello y reversión en curso. |
| B5 | QA-06, DOC-01, DOC-03, PRO-01, PEN-02, VAL-13 | S9 `core/evidence/write-policy.ts`, S11 `commands/change/index.ts`, R1 y S9 política, R3 Stitch, R4 documentación | Cierre con y sin autorización, pantalla completada y pantalla pendiente. Sin falsos cambios técnicos. |
| B6 | QA-06, PRO-01 | S9 `core/evidence/approval.ts` y S11 `core/evidence/finish.ts` | Sin recibo, opt-out y native-gate explícitos cierran limitados. Sensores aplicables bloquean. |
| B7 | RET-02, DOC-02, PRO-01, VAL-06, VAL-13 | S8 `commands/sensors/install.ts` y S9 lector de fase | Ejecutar hook instalado en estado activo y congelado. Contar uno y cero procesos. |
| B8 | DOC-01, DOC-02, RET-05, VAL-10 | R3/R4 `tests/installed-admission-acceptance.mjs` y `.github/workflows/validate.yml` | CMD-INSTALLED en CI falla al pedir admisión empírica tras retro. |
| I1 | PRO-01, VAL-09 | S11 `commands/change/index.ts` | Clon sin recibo conserva lectura, no certificación estricta. |
| I2 | OBS-01, OBS-06, VAL-14 | S3 `core/process/flow-index.ts` y R1 `systematic-debugging` | Una corrección exige TDD en ambas rutas. |
| I3 | PRO-01, PRO-02 | S11 `core/changes/git.ts` y `derive.ts` | Commit de auditoría previo a derivación. Validación sin tree-dirty ni derived-mismatch. |
| I4 | LED-05 | S4 `core/audit/schema.ts` | Rama en cada evento, incluidas transferencia y reanudación. |
| I5 | QA-01 | R3 `skills/requesting-code-review/code-reviewer.md` | La revisión general detecta repetición costosa entre slices. |

## Enmienda · 24-12-2026 · reutilización retirada (desviación de S7)

**Hallazgo.** S7 mostró que la equivalencia no puede demostrarse: para comandos arbitrarios no se conocen las entradas y para sensores los patrones declarados dejan huecos. Se reprodujo un éxito viejo desde caché en un proyecto en la raíz (un `tsconfig` que hereda de un archivo fuera del repositorio).

**Decisión del propietario.** «apruebo A estricta para S7 y el alcance reducido de S8». Restricciones: nunca reutilizar sin equivalencia demostrable, sin configuración manual como requisito, sin dependencia de proveedor, cero pruebas y sensores tras el sello, revisores independientes, sin ampliar alcance sin aprobación.

**Cambios.** Diseño: enmienda del 24-12, §5, §8 y las filas EJE-05, CAC-01, CAC-02, CAC-04, CAC-05, OBS-03, VAL-04, VAL-05, VAL-11. Plan: secciones S7 y S8, fuente SRC-S7. Los IDs y sus dueños no cambian.

**Efectos a tratar en su slice.** S9 ata los recibos a corrida y fase. S11 debe juzgar los commits posteriores al sello por las rutas autorizadas, incluida la auditoría: con recibos estrictos un commit de auditoría, documentación o retro posterior a la verificación cuenta como tardío. R3 y R4 deben revisarse antes de ejecutarse donde esperen reutilización.

**Precisiones tras la revisión de S8.** Decididas por el controlador sin ampliar alcance; quedan para la auditoría.

- Diseño §6.2: qué plan gobierna un checkout (ver la precisión fechada).
- `hook-fast` congelado informa la omisión con motivo y sale con 0, para no mostrar un error del host en cada edición. La salida nunca dice `pass`.
- S9 asume también `commands/sensors/run.ts` y `commands/preflight/checks.ts`: tras el sello, ninguna entrada de AWM lanza sensores, incluidas `sensors run`, `--all` y `preflight --verify-sensors`. Su escritor de estado sigue el formato que lee `core/evidence/phase-state.ts`.
- S11 debe cerrar la corrida con `closeRun`: hasta entonces los últimos hechos de solicitudes quedan solo en el directorio Git común.

**Precisiones tras la revisión de S9.** Pendientes de auditoría.

- El sello exige dictámenes vigentes de QA reservados con los roles `fidelity` y `quality-lens` o `security`. R3 debe reservar con esos nombres.
- Diseño §6.3: `cycle seal` escribe además `L/worktree.json`.
- Aplazado, falla cerrado: en checkouts parciales o con archivos `skip-worktree` distintos, `sensors run` no emite recibo. Requiere aceptación del propietario.

## Enmienda · 25-12-2026 · certificación solo con sello (A1)

Decisión del propietario sobre los hallazgos `ebb17a114836`, `bac3dd99ca20`, `ecf57f66db99`, `965e15e5a9c3`, `7b944226d4e2`, `6440844d3aa3` y `0fab467ebaba`, más `773de7262e4b` (elevado a importante). Los nueve puntos normativos están en la enmienda A1 del diseño. Corrige entregas de S9 y S11; no añade requisitos ni slices, los 67 requisitos conservan su propietario, y el resto de hallazgos diferidos sigue sin aceptar.

Superficies: `cli/src/core/evidence/{finish,abandon,approval,freeze}*`, `cli/src/core/evidence/run-hold.ts` (se elimina), `cli/src/commands/{change,cycle}/`, `cli/src/core/audit/`, `docs/cli-reference.md`.

Pruebas de aceptación (cada una falla sin la corrección):

- Rama creada después de `bind`, otro worktree, y rebase, squash y cherry-pick sin sello aplicable: no hay registro certificado.
- Sello ajeno seguido de cambios técnicos propios: se rechaza.
- `change new` y `change new --refresh` con la misma garantía.
- `Change-Record: none`: exime solo según el punto 6, nunca oculta una ejecución limitada, incompleta o no entregable.
- Registro existente en la rama base.
- Cambio o desaparición del registry durante una ejecución.
- Checkout movido, renombrado, eliminado o inaccesible.
- Ejecución abandonada que intenta continuar.
- Flujo legítimo de `systematic-debugging`, sellado y cerrado sin las fases del ciclo completo.
- Convivencia de proyectos históricos y protocolo activo.
- Permiso de ejecución cambiado tras el sello.
- Cero ejecuciones de sensores o pruebas después del sello de QA.

Verificación local: pruebas afectadas, CMD-S9, CMD-S11 y sensores; la suite completa la corre la CI. El PR sigue en borrador.

## Mapa de ejecución

| Slice | Resultado | Contexto | IDs de la base v1.10 |
|---|---|---|---|
| [S1](#slice-s1) | Vigencia y selección antes del diseño | `full-context` | ENT-02, ENT-03, VAL-01 |
| [S2](#slice-s2) | Política de autoría de planes compactos | `bounded` | PLN-01, PLN-02, PLN-04, VAL-02 |
| [S3](#slice-s3) | Índice histórico y variantes de ejecución | `full-context` | OBS-01, OBS-06, VAL-14 |
| [S4](#slice-s4) | Archivo de ejecución seguro y recuperable | `full-context` | LED-05, OBS-05, VAL-09, PEN-01 |
| [S5](#slice-s5) | Observación de roles, hallazgos y costos | `full-context` | EJE-02, LED-01, LED-02, LED-03, LED-04, OBS-02, OBS-04, VAL-08, VAL-12 |
| [S6](#slice-s6) | Contexto preciso y revisión de correcciones | `full-context` | EJE-01, EJE-06, VAL-03 |
| [S7](#slice-s7) | Equivalencia de resultados y alcance efectivo | `full-context` | CAC-01, CAC-03, CAC-04, VAL-05 |
| [S8](#slice-s8) | Causa de cada ejecución y protección posterior al sello | `full-context` | CAC-02, CAC-05, EJE-05, OBS-03, QA-04, VAL-04, VAL-11 |
| [S9](#slice-s9) | Aprobación técnica y límites de escritura | `full-context` | QA-05, QA-06, CAC-06, DOC-03, RET-03, RET-04, VAL-13, PEN-02 |
| [S10](#slice-s10) | Retrospectiva y archivo operativo idempotente | `bounded` | RET-01, RET-02, RET-06, VAL-07 |
| [S11](#slice-s11) | Entrega y Change Record sobre la versión aprobada | `full-context` | PRO-01, PRO-02, PRO-03, VAL-06 |

## Contrato compacto

<details>
<summary>Manifiesto v1 con fuentes, comandos y propiedad de requisitos</summary>

<!-- AWM:COMPACT-SLICES:START v1 -->
{
  "schema": "compact-slices/v1",
  "planId": "quality-evidence-cli",
  "requirements": ["ENT-02","ENT-03","VAL-01","PLN-01","PLN-02","PLN-04","VAL-02","OBS-01","OBS-06","VAL-14","LED-05","OBS-05","VAL-09","PEN-01","EJE-02","LED-01","LED-02","LED-03","LED-04","OBS-02","OBS-04","VAL-08","VAL-12","EJE-01","EJE-06","VAL-03","CAC-01","CAC-03","CAC-04","VAL-05","CAC-02","CAC-05","EJE-05","OBS-03","QA-04","VAL-04","VAL-11","QA-05","QA-06","CAC-06","DOC-03","RET-03","RET-04","VAL-13","PEN-02","RET-01","RET-02","RET-06","VAL-07","PRO-01","PRO-02","PRO-03","VAL-06"],
  "sources": [
    {"id":"SRC-S1","path":"cli/src/core/currentness/check.ts","locator":"function checkCurrentness(","fact":"El estado remoto se calcula por CLI y por origen del registry. El kernel se inspecciona por separado."},
    {"id":"SRC-D2","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 2. Límites y arquitectura","fact":"Aplicar el contrato de límites y arquitectura del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-D3","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 3. Entrada y preparación del trabajo","fact":"Aplicar el contrato de entrada y preparación del trabajo del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-D7","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 7. Decisiones técnicas para el auditor","fact":"Aplicar el contrato de decisiones técnicas para el auditor del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S2","path":"cli/src/core/plan/validate.ts","locator":"function validatePlanSnapshot(","fact":"Las claves permitidas en el JSON son exactas. Los localizadores deben existir en archivos regulares contenidos."},
    {"id":"SRC-S3","path":"cli/src/core/process/types.ts","locator":"interface ProcessRoutingRow","fact":"El proceso actual expresa rutas. No asumir que todos los skills de desarrollo son modelos de proceso."},
    {"id":"SRC-D4","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 4. Índice de flujos y archivo único","fact":"Aplicar el contrato de índice de flujos y archivo único del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S4","path":"cli/src/core/ledger/store.ts","locator":"function addEntry(","fact":"El ledger vigente se organiza por rama y se archiva. Su ciclo de vida no alcanza al cierre de la entrega."},
    {"id":"SRC-D9","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 9. Interfaz propuesta entre CLI y registry","fact":"Aplicar el contrato de interfaz propuesta entre cli y registry del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S5","path":"cli/src/core/ledger/store.ts","locator":"function resolveById(","fact":"Las resoluciones se vinculan por ID. Se mantienen los lectores de entradas antiguas."},
    {"id":"SRC-S6","path":"cli/src/core/plan/identity.ts","locator":"function executionPlanDigest(","fact":"El progreso normalizado difiere del digest completo que vincula la admisión."},
    {"id":"SRC-S7","path":"cli/src/core/evidence/eligibility.ts","locator":"export function decideReuse(","fact":"Regla única de causa: ningún resultado anterior es reutilizable. Un resultado crudo no es una aprobación."},
    {"id":"SRC-D5","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 5. Política común de evidencia","fact":"Aplicar el contrato de política común de evidencia del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S8","path":"cli/src/core/admission/registry-contracts.ts","locator":"function admitRegistryPlan(","fact":"La admisión actual puede solicitar todos los sensores de solo lectura. Las garantías de no mutación se conservan."},
    {"id":"SRC-S9","path":"cli/src/core/changes/worktree.ts","locator":"function gitState(","fact":"El estado de Git ya distingue archivos rastreados y nuevos. No agregar un directorio entero a las exclusiones."},
    {"id":"SRC-D6","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 6. Última frontera técnica","fact":"Aplicar el contrato de última frontera técnica del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S10","path":"cli/src/core/ledger/store.ts","locator":"function archiveLedger(","fact":"El archivo operativo por rama es distinto de la proyección versionada. Una operación sin hallazgos no prueba que un revisor terminó."},
    {"id":"SRC-S11","path":"cli/src/commands/change/index.ts","locator":"function lateFiles(","fact":"Desde S7 todo cambio posterior al commit verificado fuera de docs/changes/ cuenta como tardío. Se preservan la integridad y procedencia del recibo."},
    {"id":"SRC-OWN","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## Decisiones del propietario","fact":"Decisiones de permisos, autoridad, dictamen nativo y alcance de CI del 23-12-2026."},
    {"id":"SRC-HOOK","path":"cli/src/commands/sensors/install.ts","locator":"const LEGACY_SENSOR_CMD = 'awm sensors run --fast'","fact":"El hook de edición instalado ejecuta el comando rápido. Migrar también el matcher de instalaciones anteriores."},
    {"id":"SRC-GIT","path":"cli/src/core/changes/git.ts","locator":"function isDirtyOutside(","fact":"El árbol sucio incluye rutas no rastreadas. Sellar la auditoría en Git antes de derivar el registro."},
    {"id":"SRC-VERIFY","path":"cli/src/commands/change/index.ts","locator":"function checkReceipt(","fact":"La validación estricta exige un recibo local de pass. Un clon sin él no certifica."},
    {"id":"SRC-HOST","path":"cli/src/commands/hooks/claude.ts","locator":"function routingCommand(","fact":"Instalar también el canal de dictamen y conservar hooks de terceros."},
    {"id":"SRC-ENTRY","path":"cli/src/commands/model-policy/index.ts","locator":"command.command('hook-event')","fact":"La captura debe preceder a los retornos tempranos de política, mapeos y nombre del agente."},
    {"id":"SRC-PAIR","path":"cli/src/core/model-policy/claude-hook-events.ts","locator":"function readClaudeHookPair(","fact":"La pareja actual solo resuelve ciclo de vida y ruta. Separar el resultado de la política de modelos."},
    {"id":"SRC-CURSOR-HOOK","path":"cli/src/commands/hooks/cursor.ts","locator":"function awmCursorEntry(","fact":"Las entradas actuales apuntan a scripts del registry. Gestionar el comando directo de subagentStop por separado."},
    {"id":"SRC-HOOK-CLI","path":"cli/src/commands/hooks/index.ts","locator":"function registerHooksCommand(","fact":"Registrar la entrada real del evento de Cursor en el grupo hooks."},
    {"id":"SRC-THREAD","path":"cli/src/core/model-policy/native-codex.ts","locator":"function queryCodexChildThreadObservation(","fact":"Reutilizar la lectura del hilo, discriminando el turno exacto de revisión."},
    {"id":"SRC-NATIVE","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"### 3.2 Dictamen nativo sin journal","fact":"Una reserva más un retorno observado por el controlador vinculan el dictamen. Un hook aislado es insuficiente."},
    {"id":"SRC-ACT","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"### 6.2 Estado de fase y hook","fact":"Activación por par negociado, distinción entre estado previo, histórico y perdido."},
    {"id":"SRC-FLOW-V1","path":"docs/plans/registry/2026-12-23-quality-evidence-skills-plan.md","locator":"**Gramática del índice histórico","fact":"El anexo del PR contiene la gramática cerrada y la bifurcación que exige TDD al corregir, con plan y sin él."}
  ],
  "commands": [
    {"id":"CMD-S1","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/preflight/preflight.test.ts","tests/core/currentness/check.test.ts","tests/core/context-kernel/inspect.test.ts","tests/commands/hooks/install.test.ts"],"covers":["ENT-02","ENT-03","VAL-01"]},
    {"id":"CMD-S2","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/plan/validate.test.ts","tests/commands/plan/index.test.ts"],"covers":["PLN-01","PLN-02","PLN-04","VAL-02"]},
    {"id":"CMD-S3","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/process/model.test.ts","tests/core/process/discover.test.ts"],"covers":["OBS-01","OBS-06","VAL-14"]},
    {"id":"CMD-S4","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/ledger/store.test.ts","tests/core/ledger/gitignore.test.ts","tests/core/changes/worktree.test.ts","tests/core/changes/git.test.ts"],"covers":["LED-05","OBS-05","VAL-09","PEN-01"]},
    {"id":"CMD-S5","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/ledger/store.test.ts","tests/commands/ledger/index.test.ts","tests/core/evidence/command.test.ts","tests/core/journal/store.test.ts","tests/core/evidence/store.test.ts","tests/commands/model-policy/claude-hook-flow.test.ts","tests/core/model-policy/native-codex.test.ts","tests/commands/hooks/cursor.test.ts","tests/commands/hooks/install.test.ts"],"covers":["EJE-02","LED-01","LED-02","LED-03","LED-04","OBS-02","OBS-04","VAL-08","VAL-12"]},
    {"id":"CMD-S6","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/plan/validate.test.ts","tests/core/context-kernel/inspect.test.ts","tests/commands/job/verdict-determinism.test.ts","tests/core/evidence/store.test.ts"],"covers":["EJE-01","EJE-06","VAL-03"]},
    {"id":"CMD-S7","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/sensors/inputs-digest.test.ts","tests/commands/sensors/result-cache.test.ts","tests/commands/sensors/run-slice-cache-isolation.test.ts","tests/commands/evidence/verify.test.ts","tests/core/changes/receipt.test.ts"],"covers":["CAC-01","CAC-03","CAC-04","VAL-05"]},
    {"id":"CMD-S8","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/sensors/run-cache.test.ts","tests/commands/sensors/run-read-only.test.ts","tests/commands/sensors/run-slice.test.ts","tests/commands/preflight/preflight.test.ts","tests/core/admission/index.test.ts","tests/commands/sensors/install.test.ts"],"covers":["CAC-02","CAC-05","EJE-05","OBS-03","QA-04","VAL-04","VAL-11"]},
    {"id":"CMD-S9","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/changes/worktree.test.ts","tests/core/changes/receipt.test.ts","tests/core/admission/index.test.ts","tests/commands/watch/plan-lifecycle.test.ts","tests/core/evidence/store.test.ts","tests/commands/sensors/install.test.ts","tests/core/changes/git.test.ts"],"covers":["QA-05","QA-06","CAC-06","DOC-03","RET-03","RET-04","VAL-13","PEN-02"]},
    {"id":"CMD-S10","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/ledger/store.test.ts","tests/commands/ledger/index.test.ts","tests/commands/watch/plan-lifecycle.test.ts","tests/core/evidence/store.test.ts"],"covers":["RET-01","RET-02","RET-06","VAL-07"]},
    {"id":"CMD-S11","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/change/new.test.ts","tests/commands/change/validate.test.ts","tests/commands/change/validate-unmeasured.test.ts","tests/core/changes/record.test.ts","tests/structural/change-record-git-and-platform-conventions.test.ts","tests/core/changes/git.test.ts","tests/core/changes/derive.test.ts","tests/core/admission/index.test.ts"],"covers":["PRO-01","PRO-02","PRO-03","VAL-06"]}
  ],
  "slices": [
    {"id":"S1","title":"Vigencia y selección antes del diseño","requirements":["ENT-02","ENT-03","VAL-01"],"dependsOn":[],"sectionAnchor":"slice-s1","sources":["SRC-S1","SRC-D2","SRC-D3","SRC-D7","SRC-OWN"],"redCommands":["CMD-S1"],"greenCommands":["CMD-S1"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"S2","title":"Política de autoría de planes compactos","requirements":["PLN-01","PLN-02","PLN-04","VAL-02"],"dependsOn":["S1"],"sectionAnchor":"slice-s2","sources":["SRC-S2","SRC-D3"],"redCommands":["CMD-S2"],"greenCommands":["CMD-S2"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"S3","title":"Índice histórico y variantes de ejecución","requirements":["OBS-01","OBS-06","VAL-14"],"dependsOn":["S2"],"sectionAnchor":"slice-s3","sources":["SRC-S3","SRC-D4","SRC-D7","SRC-OWN","SRC-FLOW-V1"],"redCommands":["CMD-S3"],"greenCommands":["CMD-S3"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"S4","title":"Archivo de ejecución seguro y recuperable","requirements":["LED-05","OBS-05","VAL-09","PEN-01"],"dependsOn":["S3"],"sectionAnchor":"slice-s4","sources":["SRC-S4","SRC-D4","SRC-D9","SRC-OWN","SRC-GIT"],"redCommands":["CMD-S4"],"greenCommands":["CMD-S4"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["security-or-robustness"]},
    {"id":"S5","title":"Observación de roles, hallazgos y costos","requirements":["EJE-02","LED-01","LED-02","LED-03","LED-04","OBS-02","OBS-04","VAL-08","VAL-12"],"dependsOn":["S4"],"sectionAnchor":"slice-s5","sources":["SRC-S5","SRC-D4","SRC-OWN","SRC-NATIVE","SRC-HOST","SRC-ENTRY","SRC-PAIR","SRC-THREAD","SRC-CURSOR-HOOK","SRC-HOOK-CLI"],"redCommands":["CMD-S5"],"greenCommands":["CMD-S5"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["security-or-robustness"]},
    {"id":"S6","title":"Contexto preciso y revisión de correcciones","requirements":["EJE-01","EJE-06","VAL-03"],"dependsOn":["S5"],"sectionAnchor":"slice-s6","sources":["SRC-S6","SRC-D3","SRC-D9","SRC-OWN","SRC-NATIVE"],"redCommands":["CMD-S6"],"greenCommands":["CMD-S6"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"S7","title":"Equivalencia de resultados y alcance efectivo","requirements":["CAC-01","CAC-03","CAC-04","VAL-05"],"dependsOn":["S6"],"sectionAnchor":"slice-s7","sources":["SRC-S7","SRC-D5"],"redCommands":["CMD-S7"],"greenCommands":["CMD-S7"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["security-or-robustness"]},
    {"id":"S8","title":"Causa de cada ejecución y protección posterior al sello","requirements":["CAC-02","CAC-05","EJE-05","OBS-03","QA-04","VAL-04","VAL-11"],"dependsOn":["S7"],"sectionAnchor":"slice-s8","sources":["SRC-S8","SRC-D5","SRC-OWN","SRC-HOOK","SRC-ACT"],"redCommands":["CMD-S8"],"greenCommands":["CMD-S8"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["uncertain-cross-cutting-impact"]},
    {"id":"S9","title":"Aprobación técnica y límites de escritura","requirements":["QA-05","QA-06","CAC-06","DOC-03","RET-03","RET-04","VAL-13","PEN-02"],"dependsOn":["S8"],"sectionAnchor":"slice-s9","sources":["SRC-S9","SRC-D6","SRC-D7","SRC-D9","SRC-OWN","SRC-HOOK","SRC-VERIFY","SRC-NATIVE","SRC-ACT"],"redCommands":["CMD-S9"],"greenCommands":["CMD-S9"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["root-configuration"]},
    {"id":"S10","title":"Retrospectiva y archivo operativo idempotente","requirements":["RET-01","RET-02","RET-06","VAL-07"],"dependsOn":["S9"],"sectionAnchor":"slice-s10","sources":["SRC-S10","SRC-D6","SRC-D9"],"redCommands":["CMD-S10"],"greenCommands":["CMD-S10"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"S11","title":"Entrega y Change Record sobre la versión aprobada","requirements":["PRO-01","PRO-02","PRO-03","VAL-06"],"dependsOn":["S10"],"sectionAnchor":"slice-s11","sources":["SRC-S11","SRC-D6","SRC-D9","SRC-OWN","SRC-GIT","SRC-VERIFY","SRC-ACT"],"redCommands":["CMD-S11"],"greenCommands":["CMD-S11"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}
  ],
  "closureCommands": ["CMD-S1","CMD-S2","CMD-S3","CMD-S4","CMD-S5","CMD-S6","CMD-S7","CMD-S8","CMD-S9","CMD-S10","CMD-S11"]
}
<!-- AWM:COMPACT-SLICES:END v1 -->

</details>

## Protocolo común de los slices

- Aplicar @writing-plans y el contrato vigente de admisión al iniciar o reanudar. Un cambio de diseño, límite o comando exige enmienda duradera y nueva validación antes de seguir. Ejecutar solo un slice admitido. Cada uno depende de su predecesor en el manifiesto.
- En cada matriz, añadir o reforzar un caso con el nombre indicado en la suite declarada. Los fragmentos muestran las aserciones sobre los valores obtenidos por la fixture, sin sustituir la preparación del caso. Primero demostrar RED por la conducta prevista, después implementar y comprobar GREEN. Inspecciones semánticas o de alcance marcadas como revisión se registran por separado del resultado mecánico.
- Para aceptar cada slice, contrastar IDs, fuentes, archivos y pruebas con la identidad actual del plan y del cambio. Conservar la evidencia de sensores aplicables y los dictámenes independientes de especificación y calidad, en orden. No acreditar cobertura a partir de `covers`. Ante una fuente ambigua, riesgo de seguridad o efecto transversal, ampliar el contexto pertinente y revalidar cualquier enmienda. Una aprobación obsoleta no sirve.
- Al integrar, cubrir los comandos de cierre antes de la aprobación definitiva y conservar revisión global y QA. El criterio de ahorro es evitar trabajo redundante demostrado con casos controlados. No ejecutar ciclos pagados para comparar proyectos.

<a id="slice-s1"></a>
### Slice S1: Vigencia y selección antes del diseño

#### Surfaces

La misma sesión puede entrar por varias puertas. El diagnóstico estático y su procedencia se exponen a los tres adaptadores.

**Responsabilidad** ENT-02, ENT-03, VAL-01.

**Archivos** `core/currentness/entry.ts (+)`, `commands/preflight/{checks,index}.ts`, `core/context-kernel/inspect.ts`, `commands/plan/index.ts`, `commands/hooks/{claude,codex,cursor}.ts`.

#### Implementation

- [ ] **RED** En T1 y T4 simular un host que entrega la huella A, cambiar una instrucción a B y solicitar admisión en la misma sesión. Actualmente falta una prueba de entrega ligada a esa sesión. Ejecutar CMD-S1.
- [ ] **Cambio** Conectar los adaptadores del host y el lanzador a core/currentness/entry.ts. Emitir y comprobar el recibo de la sección 3.1 por launchId, sesión y paquete entregado. Solo el controlador recibe el acuse del canal de arranque. Cotejar `CLAUDE_CODE_SESSION_ID` con `session_id`, `thread/started.thread.id` de Codex y `sessionStart.conversation_id` de Cursor, cada uno en su adaptador. En T4 cambiar la identidad activa y demostrar que ni reanudar ni exportar una variable renueva el recibo. Contrastar la vigencia en entrada directa, orquestador y admisión. R1 actualiza el arranque y los consumidores.
- [ ] **GREEN** CMD-S1 debe rechazar la identidad anterior y el texto del agente. Otra sesión con B observada es válida. Conservar el resultado de contexto sin sensores y registrar el cambio S1.

#### Edge cases

Probar origen caído, pin válido y pin desconocido, proveedor sin acuse, kernel antiguo, parcial y válido. Un cambio de versión exige una lectura nueva. Nunca escribir contexto. Espiar `runSensors` en las tres entradas.

#### Evidence

Fuentes SRC-S1, SRC-D2, SRC-D3, SRC-D7, SRC-OWN. Suites de CMD-S1 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/preflight/preflight.test.ts`
- T2 · `tests/core/currentness/check.test.ts`
- T3 · `tests/core/context-kernel/inspect.test.ts`
- T4 · `tests/commands/hooks/install.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| ENT-02 | `fresh session` · T2, T4 | Rechazar misma sesión tras editar instrucciones, acuse copiado y declaración del agente. Aceptar la nueva sesión observada. |
| ENT-03 | `kernel state` · T3 | Legado ofrece migración, índice parcial rechaza selección, ningún archivo se reescribe. |
| VAL-01 | `direct planning` · T1 | Entradas directas y orquestadas usan el mismo control estático sin procesos de sensores. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(startedSensors).toHaveLength(0)
expect(afterUpgrade.reloadRequired).toBe(true)
expect(sameSessionAfterEdit.accepted).toBe(false)
expect(agentAck.accepted).toBe(false)
expect(freshHostSession.accepted).toBe(true)
```

#### Fallback

`full-context` · El JSON de preflight lo consumen los orquestadores y adaptadores de proveedores. Revisar también el consumidor R1 al cambiar campos. Aplicar el protocolo común de enmienda y revisión.

**Enmienda de implementación S1 (24-12-2026).** Rige «Límites observados al implementar S1» del diseño §3.1. Solo Claude Code puede obtener `current`. Codex detecta obsolescencia y nunca acredita. Cursor queda `unverified`. El adaptador de Codex es su hook `SessionStart`, no `thread/started`.

<a id="slice-s2"></a>
### Slice S2: Política de autoría de planes compactos

#### Surfaces

Agrupar el análisis de las dos líneas de autoría con la validación del manifiesto a partir del mismo snapshot.

**Responsabilidad** PLN-01, PLN-02, PLN-04, VAL-02.

**Archivos** `core/plan/authoring.ts (+)`, `core/plan/validate.ts`, `commands/plan/index.ts`.

#### Implementation

- [ ] **RED** Crear variantes v1 y v2 con marca `<!-- AWM:AUTHORING v1 -->` y riesgo público sin consumidor, fuente ausente o prueba apuntando a un comando ajeno. Hoy la motivación no se verifica. Ejecutar CMD-S2.
- [ ] **Cambio** Analizar la marca una vez fuera de cercas. Exigir una línea Impacto y una línea Prueba por requisito con la gramática del diseño §3. Cruzar comando y cobertura con el slice. Conservar el digest del original y validar igual el archivo y el snapshot. La UI de errores usa ID, sección y causa. R2 cubre la utilidad real del caso.
- [ ] **GREEN** Repetir CMD-S2 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S2.

#### Edge cases

Probar duplicados, marca dentro de código, URL externa, symlink, plan sin marca, perfiles v2 y fallback de alcance justificado. Conservar el comportamiento de planes históricos. Una aserción vacía formalmente válida pasa a revisión semántica, nunca se declara eficaz automáticamente.

#### Evidence

Fuentes SRC-S2, SRC-D3. Suites de CMD-S2 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/plan/validate.test.ts`
- T2 · `tests/commands/plan/index.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| PLN-01 | `risk rationale` · T1 | Riesgo público sin consumidores falla, cambio interno delimitado es válido. |
| PLN-02 | `source drift` · T1 | Una fuente borrada o con localizador ausente invalida el plan. |
| PLN-04 | `command owner` · T2 | Rechazar cobertura declarada por comando que el slice no ejecuta. |
| VAL-02 | `three negatives` · T1 | Cruzar referencia, riesgo y prueba vacía con el caso de revisión manual de R2. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(invalid.diagnostics[0].code).toBe("PLAN_IMPACT")
expect(legacy.state).toBe("valid")
```

#### Fallback

`bounded` · Ampliar a identidad y admisión si el parser altera los bytes de planes sin marca. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s3"></a>
### Slice S3: Índice histórico y variantes de ejecución

#### Surfaces

Mantener la resolución del flujo como función pura, independiente del almacenamiento y del bloqueo de admisión.

**Responsabilidad** OBS-01, OBS-06, VAL-14.

**Archivos** `core/process/flow-index.ts (+)`, `core/process/flow-selection.ts (+)`, `core/orchestrators.ts`, `core/registries.ts`.

#### Implementation

- [ ] **RED** Preparar dos revisiones de flujo y un recorrido directo a TDD. Cambiar la definición instalada después de abrir el ciclo. El auditor sin snapshot perdería la alternativa original. Ejecutar CMD-S3.
- [ ] **Cambio** Extraer únicamente bloques entre `<!-- AWM:FLOW v1 -->` y `<!-- /AWM:FLOW -->`. Validar IDs, referencias, aristas y repetición declarada. Adoptar la gramática cerrada de R1 con all, any y not, tres valores, versiones y motivos. Proyectar la obligación TDD desde la necesidad de corrección, independientemente de que exista plan. Conservar el snapshot original para S4.
- [ ] **GREEN** Repetir CMD-S3 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S3.

#### Edge cases

Cubrir pasos ausentes del registro, condición desconocida, excepción de proyecto para otra versión y fuente no disponible. Devolver unknown sin inventar una ruta ni imponer el ciclo largo. Una revisión de índice posterior no muta el objeto ya serializado.

**I2.** En T1 y T2 cruzar corrección con plan, corrección directa, diagnóstico sin cambio y decisión aún desconocida. Verificar respectivamente TDD requerido, requerido, no aplicable e incierto. Rechazar ciclos arbitrarios y operadores fuera del contrato.

#### Evidence

Fuentes SRC-S3, SRC-D4, SRC-D7, SRC-OWN, SRC-FLOW-V1. Suites de CMD-S3 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/process/model.test.ts`
- T2 · `tests/core/process/discover.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| OBS-01 | `expected steps` · T2 | Un paso previsto sigue en la referencia aunque no tenga evento. |
| OBS-06 | `flow graph` · T1 | Un bloque con referencia rota produce estado desconocido. R1 contrasta aristas con las instrucciones. |
| VAL-14 | `historic replay` · T2 | Cambiar versión instalada no reinterpreta pasos antiguos, opcionales o indeterminados. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(oldFlow.steps.map(s => s.id)).toContain("spec")
expect(tddWithoutPlan.plan).toBe("not-applicable")
expect([planned.tdd, direct.tdd]).toEqual(["required", "required"])
```

#### Fallback

`full-context` · El índice es un contrato público compartido por los skills de R1 y el lector de S3. Enmendar ambos extremos si cambia la gramática.

<a id="slice-s4"></a>
### Slice S4: Archivo de ejecución seguro y recuperable

#### Surfaces

La identidad, la escritura y la reanudación comparten la garantía de un único archivo. S3 aporta las expectativas.

**Responsabilidad** LED-05, OBS-05, VAL-09, PEN-01.

**Archivos** `core/ledger/{store,types}.ts`, `core/audit/{schema,store,cursor}.ts (+)`, `commands/cycle/index.ts (+)`, `src/index.ts`, `core/audit/binding.ts (+)`.

#### Implementation

- [ ] **RED** En T2 y T3 abrir en el checkout principal antes de crear el worktree de ejecución. Tras crearlo, transferir, interrumpir la confirmación de custodia y reanudar desde el destino. Sin bind, la nueva raíz no puede retomar el runId. Ejecutar CMD-S4.
- [ ] **Cambio** Registrar open, resume y observe del diseño §9. Reutilizar la convención JSONL del ledger y endurecer la escritura con las primitivas de archivo seguro sin cambiar su API. Validar UUID, enums y tamaños antes de crear rutas. Usar lock exclusivo local, escritor serial y cursor recuperable por prefijo, comparar identidad bigint antes de publicar. Establecer límite de 64 KiB por evento y 1 MiB por índice dividido en eventos numerados si precisa. Validar por atributos permitidos. `observe` externo solo emite origen agent. El cierre incluye explícitamente la ruta en Git en el commit H, antes de change new.
- [ ] **GREEN** Repetir CMD-S4 y contrastar los resultados de la matriz. Verificar la custodia después de cada punto de corte. Registrar el cambio en un commit de alcance S4.

#### Edge cases

Intentar salida de raíz, enlaces, JSON truncado, secuencia repetida con otro contenido, permisos insuficientes, dos raíces y ramas idénticas. No incorporar prompt, secretos ni texto del diff. Ante rechazo, preservar original y emitir aviso sin información sensible por canal operativo. Probar evidencia de un ciclo sin plan ni journal.

**B2 e I4.** Implementar bind, reserva en `git-common-dir`, cola provisional y transacción `pending → moving → bound` de la sección 4. Solo el escritor de la generación vigente puede anexar. El sobre incluye `branch` en cada evento. T1 comprueba ramas de origen y destino sin reescribirlas, y HEAD separado con rama nula y commit. T3 rechaza raíz ajena, doble transferencia divergente y escritura del checkout anterior. En `core/audit/binding.ts` resolver por proveedor y sesión en el índice Git común del diseño, sección 4. Actualizar o retirar el puntero con su generación. T3, desde el checkout inicial, resuelve solo el destino bound. Probar ambigüedad, cambio de generación, sesión ajena, transferencia incompleta y clon separado sin autorizar escritura. La resolución interna de un hook no concede resume al origen. Inyectar cortes antes y después de materializar el prefijo. T2 confirma con Git un único archivo en destino, ninguno en origen y el mismo runId al clonar. S11 dispone su incorporación al historial.

#### Evidence

Fuentes SRC-S4, SRC-D4, SRC-D9, SRC-OWN, SRC-GIT. Suites de CMD-S4 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/ledger/store.test.ts`
- T2 · `tests/core/ledger/gitignore.test.ts`
- T3 · `tests/core/changes/worktree.test.ts`
- T4 · `tests/core/changes/git.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| LED-05 | `resume append` · T1 | Misma rama con dos ejecuciones no mezcla ni duplica líneas tras reanudar. |
| OBS-05 | `safe event` · T1 | Un secreto anidado, prompt o ruta absoluta no llegan al archivo ni al diagnóstico. |
| VAL-09 | `clean checkout` · T2 y T3 | Una copia limpia conserva exactamente un archivo rastreado por ejecución sin depender de estado local. |
| PEN-01 | `file contract` · T2 | Revisar ruta, esquema y separación entre archivo rastreado y estado local. Sin CI obligatoria nueva. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(new Set(events.map(e => e.eventId)).size).toBe(events.length)
expect(trackedAuditPaths).toHaveLength(1)
expect(sourceAuditPaths).toEqual([])
expect(resumed.runId).toBe(opened.runId)
expect(events.every(e => Object.hasOwn(e, "branch"))).toBe(true)
```

#### Fallback

`full-context` · La nueva escritura versionada cruza persistencia y límites de confianza. Revisar permisos, redacción y comportamiento en Windows antes de entregar. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s5"></a>
### Slice S5: Observación de roles, hallazgos y costos

#### Surfaces

Correlacionar un mismo intento desde el inicio del rol hasta su resultado sin cambiar la decisión del supervisor.

**Responsabilidad** EJE-02, LED-01, LED-02, LED-03, LED-04, OBS-02, OBS-04, VAL-08, VAL-12.

**Archivos** `core/audit/{events,usage}.ts (+)`, `commands/ledger/index.ts`, `core/ledger/types.ts`, `commands/job/{exec-wrapper,gate}.ts`, `commands/watch/apply.ts`, `commands/cycle/index.ts`, `core/evidence/native-verdict.ts (+)`, `commands/hooks/claude.ts`, `commands/model-policy/index.ts`, `core/model-policy/claude-hook-events.ts`, `core/model-policy/native-claude-transcript.ts`, `core/model-policy/native-codex.ts`, `commands/hooks/cursor.ts`, `commands/hooks/index.ts`, `core/audit/binding.ts` y `core/evidence/cursor-verdict.ts (+)`.

#### Implementation

- [ ] **RED** Añadir T6 y T8 por las entradas binarias descritas abajo. El positivo de Claude falla si la captura exige un transcript ya completo. El de Cursor falla si el adaptador ignora un retorno válido. Para aislar el defecto en T8, verificar primero la instalación y la entrega por stdin. Una caída de instalación no prueba un fallo de correlación. En T5 rechazar una simple afirmación. Ejecutar `npm --prefix cli run build` antes de cada RED y GREEN de CMD-S5 para que el proceso hijo use el CLI recién compilado. Mantener en T1 y T2 las rondas vacías, hallazgos coincidentes y pérdidas de consumo. Ejecutar CMD-S5.
- [ ] **Cambio** Conectar los productores a S4. Crear reviewId antes de observar, enlazar hallazgo y resolución por ID y conservar huella de exposición y ronda. Sin journal, usar `cycle observe` solo para telemetría declarada. Para dictámenes conectar las entradas de proveedor de B3 al escritor privado. Tipar procedencia, requestedModel y observedModel. Emitir contadores por llamada con parentId y nivel de agregado, intervalos monotónicos, referencias de contexto, bytes y tiempo de captura. No sumar ni clasificar por LLM.
- [ ] **GREEN** Repetir CMD-S5 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S5.

#### Edge cases

La corrección entre revisores impide atribuir exclusividad al primero sin exposición común. Verificar lecturas sin autor, modelo no expuesto, coste cero real frente a ausente, duplicación controlador/hijo y reintento después de archivar. Simular un sumidero fallido sin cambiar el código de salida operativo.

**B3 · captura nativa de la sección 3.2.** En `commands/cycle/index.ts` registrar la identidad del implementador, generar cabecera para implementación delegada y reservar cada revisión por separado. S6 conserva la cabecera de S5 en cada encargo. El evento del implementador nunca produce un dictamen. `core/evidence/native-verdict.ts` valida el bloque terminal `AWM-VERDICT/1`, compara el vínculo del host y escribe solo los campos validados. No usar `job/gate` para demostrar el RED nativo ni depender de `durable-custody`. T5 separa el bloque antes de interpretar el cuerpo de cada rol y comprueba que el JSON de QA siga siendo válido. Rechaza un clean contradictorio y mantiene `NEEDS_CONTEXT` pendiente. Cubre duplicado, conflicto, sobre de más de 4096 bytes, claves duplicadas, referencias ajenas y ausencia de texto privado en disco, stdout y errores.

1. En `commands/hooks/claude.ts` instalar, comprobar y retirar `SubagentStart`, `SubagentStop` y `PostToolUse` con matcher `^SubagentHandback$` para este último, sin duplicar entradas ni alterar el sensor PostToolUse. T9 verifica la instalación sin política y el respeto de las otras entradas.
2. En `commands/model-policy/index.ts` admitir `hook-event --event start|stop|handback`. Leer una vez con `hookStdin` antes de cualquier salida por política ausente, mapeo no único o tipo sin prefijo `awm-`. Procesar primero la reserva del ciclo. Mantener esos filtros exclusivamente para routing. En `core/model-policy/claude-hook-events.ts` emparejar sesión e hijo sin exigir clave de routing. Validar `last_assistant_message` o `tool_input.message` según el evento, usándolos como fuente. En `native-claude-transcript.ts` exigir el encargo inicial ligado al hijo y distinguir fin aún ausente, fin concordante y conflicto ya visible. La ausencia del evento de retorno no se suple leyendo el archivo. Sin reserva no se emite recibo.
3. **T6, sin journal.** Preparar una reserva nueva, sesión y transcript temporal del hijo por caso. Usar `spawnSync` de `dist/src/index.js model-policy hook-event` con `--cwd` y JSON por stdin. Ejecutar con `--event start` y después `--event stop`, con `agent_type=general-purpose` sin política. Solo el primer caso acredita la obligación al consultar el almacén real del controlador.

| SubagentStop en T6 | Resultado |
|---|---|
| Hijo reservado, encargo cotejado y bloque clean vigente en el evento | Un recibo `local-bound` para esa obligación |
| Mismo tipo de hijo sin dictamen ni Handback | `presence-only`, cero aprobaciones |
| Retorno con otro dispatchId | Rechazo aunque el resto coincida |
| Identidad del implementador | Rechazo aunque el bloque sea válido |

**T6 · escritura diferida.** Repetir el positivo con política y tipo genérico para aislar el filtro de nombre. En reservas nuevas enviar el mismo tipo de `SubagentStop` con `last_assistant_message` válido, variando únicamente el transcript. Con el encargo inicial verificado y sin última línea debe acreditarse en la primera llamada. También con una herramienta intermedia al final del prefijo. Con un final inequívoco del mismo despacho que indique `changes-requested` en vez de `clean`, exigir rechazo. Sin encargo inicial o con hijo ajeno, no acreditar. Probar el positivo con `--event handback` y `tool_name=SubagentHandback` antes de stop sin texto y con informe normalizado. Exigir cero aprobaciones antes de stop, una al coincidir y ninguna ante conflicto. Mantener el routing previo y contar cero nuevos despachos durante la captura.

**T6 · cierre posterior al Handback (enmienda de implementación, 24-12-2026).** Con encargo inicial verificado, enviar un `--event handback` válido y después un `--event stop` cuyo `last_assistant_message` sea un texto de cierre sin bloque `AWM-VERDICT/1`. Debe quedar acreditado exactamente una vez. La ausencia de bloque en el cierre no es una contradicción. Un bloque terminal distinto del recibido por Handback sí lo es y no acredita. Origen: observación no bloqueante de la re-auditoría de `092b49f` en el PR #257.

4. **T7, Codex.** En `native-codex.ts` leer padre e hijo por App Server al recoger la revisión sin depender de política. Resolver despacho, hilo y turno mediante `collabAgentToolCall` y `thread/read` según el diseño. Probar dos turnos con resultados distintos, otro padre, salida parcial y estado interrumpido. Solo el mensaje terminal del turno reservado y completo acredita. Añadir un `SubagentStop.last_assistant_message` correcto sin vínculo padre-hijo. Debe quedar sin recibo. El diseño 3.2 explica por qué se conserva App Server.
5. **T8, Cursor IDE.** En `commands/hooks/cursor.ts` gestionar en instalación, estado y retiro una entrada de comando directo `awm hooks cursor-subagent-stop` para `subagentStop` con protocolo v1 activo. Mantenerla separada de los scripts de reanclaje de `SCRIPT_BY_EVENT` para no exigir un archivo del registry ni depender de `disableDeferredReanchor`. Conservar entradas ajenas, evitar duplicados y comprobar compatibilidad con protocolo anterior. Registrar el subcomando en `commands/hooks/index.ts`, consumir stdin JSON acotado una vez, delegar a `core/evidence/cursor-verdict.ts` y devolver `{}` sin `followup_message`. No instalar un SDK.

**T8 · entrada efectiva.** En `tests/commands/hooks/cursor.test.ts` instalar en un HOME temporal, verificar el comando de `hooks.json` y ejecutarlo con el binario compilado y argumentos separados mediante `spawnSync`. Pasar por stdin `hook_event_name=subagentStop`, `conversation_id`, `task`, `status=completed`, `summary` y `agent_transcript_path` sin ID de subagente. Preparar sesión, reserva nueva y archivo de hijo por caso. Leer el almacén del controlador con el consumidor real, sin fabricar el recibo.

| Caso en Cursor IDE | Resultado esperado |
|---|---|
| `task` y encargo inicial coinciden con la reserva, hijo independiente y respuesta final válida. `summary` abreviado sin bloque | Un recibo `local-bound` y obligación satisfecha |
| Sin bloque final en la respuesta del hijo, incluso si `summary` dice clean | Ninguna aprobación |
| Otro `dispatchId` en `task` o en el bloque de respuesta, por separado | Rechazo |
| Transcript del implementador previamente registrado con su despacho | Rechazo por identidad, aun cuando el nuevo bloque sea correcto |

Aislar el último negativo fijando la identidad de archivo ya asociada al implementador y un encargo de revisión válido. Probar además archivo del padre, alias, sustitución, ruta ausente, versión desconocida, `status=error` y bloque contradictorio en `summary`. Ninguno acredita. Si se retrasa el final, completar el mismo transcript y consumir de nuevo la reserva. Debe quedar un recibo sin otra llamada al modelo. Repetir con reemplazo de archivo, cambio de prefijo o candidato distinto y exigir cero aprobaciones. Contrastar con un evento y transcript anonimizados del host objetivo antes de anunciar compatibilidad. Para el canal SDK separado conservar las pruebas de `sdk_message` con `result.status=finished` e IDs cruzados.

**T6 y T8 · origen del hook.** Tras `bind` ejecutar ambos procesos desde el checkout principal, sin `--cwd` ni `AWM_RUN_ID`. Resolver la sesión mediante S4 y contrastar el candidato en el worktree vinculado, incluso cuando los árboles difieren. Comprobar exactamente un recibo en destino y ninguno en origen. Repetir desde otro clon y con índice ambiguo o caducado. No debe aparecer otro recibo.

**Enmienda de implementación S5 (24-12-2026).** Originada en la revisión de especificación.

- **Instalación en Cursor (ítem 5).** La entrada `subagentStop` se instala con el CLI compatible, no según el protocolo de un ciclo: `hooks.json` existe antes de cualquier ciclo y el protocolo se fija por ejecución. Sin reserva v1 el comando no escribe nada.
- **Versión desconocida (T8).** Ningún host de Cursor está verificado todavía, así que no existe lista de versiones admitidas. Se trata como desconocida la versión ausente o mal formada en `cursor_version`, y el formato de transcript no reconocido. Ninguno acredita. La versión observada queda registrada para exigir más adelante una lista respaldada por pares evento y transcript reales. No se anuncia compatibilidad.

#### Evidence

Fuentes SRC-S5, SRC-D4, SRC-OWN, SRC-NATIVE, SRC-HOST, SRC-ENTRY, SRC-PAIR, SRC-THREAD, SRC-CURSOR-HOOK, SRC-HOOK-CLI. Suites de CMD-S5 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/ledger/store.test.ts`
- T2 · `tests/commands/ledger/index.test.ts`
- T3 · `tests/core/evidence/command.test.ts`
- T4 · `tests/core/journal/store.test.ts`
- T5 · `tests/core/evidence/store.test.ts`
- T6 · `tests/commands/model-policy/claude-hook-flow.test.ts`
- T7 · `tests/core/model-policy/native-codex.test.ts`
- T8 · `tests/commands/hooks/cursor.test.ts`
- T9 · `tests/commands/hooks/install.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-02 | `model attribution` · T3 | Modelo solicitado difiere del observado y proveedor opaco queda desconocido. |
| LED-01 | `all rounds` · T2 | Estados limpios, incompletos y con hallazgos conservan rol, versión y ronda. |
| LED-02 | `same exposure` · T1 | Coincidencia exige causa y versión compartida. Dos errores en la misma línea siguen separados. |
| LED-03 | `accounting` · T4 | Un agregado no duplica hijos. Tiempo concurrente y tokens desconocidos se distinguen. |
| LED-04 | `historic data` · T1 | Ledger antiguo no genera autores supuestos. Nuevos eventos preservan bytes, IDs y motivos. |
| OBS-02 | `provenance` · T3, T6, T7 y T8 | Contrastar el origen por proveedor y despacho. Un evento de agente nunca se convierte en dictamen del proveedor ni impone un bloqueo. |
| OBS-04 | `capture overhead` · T4 | Captura registra duración con reloj inyectado y no añade llamadas, pasos ni sensores. |
| VAL-08 | `ledger timeline` · T1 | Correlacionar limpio, interrupción, duplicado y corrección intermedia antes y después del archivo. |
| VAL-12 | `no cost gate` · T3 | Sin precio o tokens expuestos el resultado funcional permanece igual y el dato es desconocido. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(native.observedModel).toBeNull()
expect(providerCallsAfter).toBe(providerCallsBefore)
expect(clean.findingCount).toBe(0)
expect(claudeStopWithVerdict.acceptedAsVerdict).toBe(true)
expect(claudeStopWithoutVerdictOrHandback.acceptedAsVerdict).toBe(false)
expect(claudeStopOtherDispatch.acceptedAsVerdict).toBe(false)
expect(claudeStopImplementer.acceptedAsVerdict).toBe(false)
expect(claudeDelayedTranscript.acceptedAsVerdict).toBe(true)
expect(claudeConflictingFinal.acceptedAsVerdict).toBe(false)
expect(cursorStops.map(item => item.acceptedAsVerdict)).toEqual([true, false, false, false])
```

#### Fallback

`full-context` · La atribución de dictámenes cruza la frontera entre el agente y el controlador. Revisar el consumidor de S6 y la autoridad del sello S9.

<a id="slice-s6"></a>
### Slice S6: Contexto preciso y revisión de correcciones

#### Surfaces

Construir una proyección efímera y enlazar su validez al candidato ya controlado, sin duplicar el protocolo del registry.

**Responsabilidad** EJE-01, EJE-06, VAL-03.

**Archivos** `core/evidence/capsule.ts (+)`, `commands/cycle/index.ts`, `core/context-kernel/inspect.ts`, `commands/job/reconcile.ts`, `core/evidence/native-verdict.ts`.

#### Implementation

- [ ] **RED** Preparar dos roles y cambiar un archivo staged entre dictámenes sin mover HEAD. Un resultado previo debe quedar fuera de la segunda proyección. Retirar también una referencia necesaria. Ejecutar CMD-S6.
- [ ] **Cambio** Implementar capsule de §9 con caché efímera indexada según §3, fuentes resueltas en orden del plan y permisos del rol. Conservar campos de Evidence Capsule v1. Filtrar antes de serializar. En una corrección vincular causa, delta y consumidores afectados. Registrar solo IDs y decisiones en S5. R3 exige dos juicios separados. Resolver el primer NEEDS_CONTEXT en un único lote de IDs y permitir un reenvío al mismo rol. Una segunda petición activa full-context con second-context-request.
- [ ] **GREEN** Repetir CMD-S6 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S6.

#### Edge cases

Probar tarjeta inválida, fuentes cambiadas, acceso de un rol a otro, corrección con riesgo transversal y selección incierta. Ampliar ante incertidumbre, sin truncar un requisito ni exponer contenido ajeno. Rechazar identidades obsoletas aunque los bytes de la cápsula se parezcan.

**B3.** En T4 entrar por la ruta nativa sin journal. Conservar también en la implementación delegada la cabecera propia de S5. Verificar en el encargo de revisión la cabecera `AWM-DISPATCH/1` de S5 y generar el recibo por la misma entrada que S5 T6, sin depender de archivos de otra suite. Rechazar recibo ausente, escrito por el agente, del implementador o de otro candidato. Repetir con un resultado válido de cada rol, cambiar un archivo sin mover HEAD y comprobar que el recibo antiguo deja de servir. T3 solo contrasta el camino con journal.

#### Evidence

Fuentes SRC-S6, SRC-D3, SRC-D9, SRC-OWN, SRC-NATIVE. Suites de CMD-S6 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/plan/validate.test.ts`
- T2 · `tests/core/context-kernel/inspect.test.ts`
- T3 · `tests/commands/job/verdict-determinism.test.ts`
- T4 · `tests/core/evidence/store.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-01 | `role isolation` · T2 | La misma base proporciona fuentes distintas por rol sin filtrar historial ajeno. |
| EJE-06 | `repair delta` · T3 | Cambio de dependencia exige renovar evidencia y ampliar el alcance afectado. |
| VAL-03 | `stale verdict` · T4 | Rechazar los cuatro negativos nativos sin depender de job gate. Un retorno controlador válido sobre el candidato actual sí sirve. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(second.candidate).not.toBe(first.candidate)
expect(spec.sources).not.toContain("unrelated-history")
expect([absent, selfReported, fromImplementer, stale].map(r => r.accepted)).toEqual([false, false, false, false])
```

#### Fallback

`full-context` · La cápsula une CLI, delegación nativa y los revisores de R3. Contrastar campos y permisos del contrato normativo. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s7"></a>
### Slice S7: Equivalencia de resultados y alcance efectivo

#### Surfaces

Retirar toda reutilización de resultados y dejar una sola regla que declare la causa (enmienda 24-12-2026, A estricta).

**Responsabilidad** CAC-01, CAC-03, CAC-04, VAL-05.

**Archivos** `commands/sensors/{inputs-digest,result-cache,result,run,prepare,types}.ts`, `commands/sensors/index` si expone opciones, `commands/evidence/index.ts`, `core/evidence/{mechanical-run,eligibility}.ts`, `core/changes/receipt.ts`, `commands/change/index.ts`. Los avisos de `commands/sensors/status.ts` y `commands/preflight/checks.ts` que piden declarar inputs para reutilizar se retiran: son falsos y piden configuración manual.

#### Implementation

- [ ] **RED** Repetir un sensor sin cambios, cambiar un archivo no vigilado por sus patrones y pedirlo de nuevo, y añadir un commit posterior a un recibo verificado. Hoy responden desde caché o aceptan el recibo. Ejecutar CMD-S7.
- [ ] **Cambio** Cada solicitud ejecuta y el resultado declara `reusable: false` con causa y detalle cerrados mediante `decideReuse`. Retirar la lectura y escritura de la caché de resultados y la relajación por mediciones al juzgar commits tardíos. Los recibos nuevos deben juzgarse estrictos también por un CLI anterior. Eliminar el código que quede sin uso, incluidas las observaciones de reutilización mecánica. Mantener `--no-cache` aceptada, el significado de `match` y el rechazo de ejecuciones inacabadas.
- [ ] **GREEN** Repetir CMD-S7. Registrar el cambio en un commit de alcance S7.

#### Edge cases

Comprobar fallo coincidente, señal, timeout, pasada vacía y herramienta desconocida: ninguno concede éxito. Los recibos anteriores siguen legibles y se juzgan estrictos. Una caché dejada en disco por una versión anterior se ignora sin fallar.

#### Evidence

Fuentes SRC-S7, SRC-D5. Suites de CMD-S7 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/sensors/inputs-digest.test.ts`
- T2 · `tests/commands/sensors/result-cache.test.ts`
- T3 · `tests/commands/sensors/run-slice-cache-isolation.test.ts`
- T4 · `tests/commands/evidence/verify.test.ts`
- T5 · `tests/core/changes/receipt.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| CAC-01 | `never reused` · T2 | Repetir sin cambios, o tras cambiar algo fuera de los patrones, ejecuta de nuevo y declara la causa. |
| CAC-03 | `match failure` · T4 | match con salida 1 no otorga éxito. |
| CAC-04 | `full set` · T3 | Una ejecución de slice no responde a una petición completa. |
| VAL-05 | `strict late commit` · T5 | Cualquier commit posterior fuera de `docs/changes/` deja el recibo sin valor, con o sin mediciones anteriores. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(second.spawned).toBe(true)
expect(second.reuse).toEqual({ reusable: false, reason: "unknown-inputs", detail: "inputs-not-enumerable" })
expect(lateAfterVerified).toContain("banned.json")
```

#### Fallback

`full-context` · Una decisión errónea produciría una certificación falsa. Revisar también el lector, la preparación del comando y las rutas de recuperación. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s8"></a>
### Slice S8: Causa de cada ejecución y protección posterior al sello

#### Surfaces

Registrar de cada solicitud su ejecución y su causa, y proteger el período posterior al sello (enmienda 24-12-2026, alcance reducido). Sin productor único, sin lectura de caché y sin compartir resultados.

**Responsabilidad** CAC-02, CAC-05, EJE-05, OBS-03, QA-04, VAL-04, VAL-11.

**Archivos** `commands/sensors/{run,read-only-observation}.ts`, `commands/preflight/checks.ts`, `core/admission/registry-contracts.ts`, `commands/evidence/index.ts`, `commands/sensors/{install,index}.ts`, `core/evidence/phase-state.ts (+, lector básico)`, `core/audit/{events,schema}.ts`.

#### Implementation

- [ ] **RED** Usar un proceso de prueba que incremente un contador externo al repo. Solicitar lo mismo desde implementación, revisión y QA: el contador marca tres y no hay registro de causa. Ejecutar CMD-S8.
- [ ] **Cambio** Registrar en la auditoría de la corrida, por solicitud, causa, detalle, origen y si hubo proceso, también para preflight y admisión; en solo lectura el controlador registra fuera de la ventana observada. La admisión ligada a generación declara su causa sin cambiar su comportamiento. Recalcular el conjunto completo de QA por obligación.
- [ ] **GREEN** Repetir CMD-S8 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S8.

#### Edge cases

Simular cambio durante la prueba, pérdida de acceso y auditoría no escribible: un fallo nunca se convierte en éxito. Introducir y retirar tres mutaciones locales en copias de prueba según VAL-11, conservando el fallo específico de cada caso.

**B7.** Definir el lector inicial de congelación con los estados de la sección 6.2. S9 completa la publicación y recuperación del estado. Migrar solo el comando PostToolUse propiedad de AWM a `awm sensors hook-fast`. Mantener protegida la ruta anterior `awm sensors run --fast` antes de preparar cualquier comando. En T6 instalar en settings temporal y lanzar el comando de la entrada real con un sensor contador. Primero reproducir el proceso tras el sello. Después exigir una ejecución antes de QA, cero con sello, cero en recuperación y cero al invocar el comando antiguo durante congelación. Repetir desde un subdirectorio y sin AWM_RUN_ID. Mantener hooks ajenos.

#### Evidence

Fuentes SRC-S8, SRC-D5, SRC-OWN, SRC-HOOK, SRC-ACT. Suites de CMD-S8 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/sensors/run-cache.test.ts`
- T2 · `tests/commands/sensors/run-read-only.test.ts`
- T3 · `tests/commands/sensors/run-slice.test.ts`
- T4 · `tests/commands/preflight/preflight.test.ts`
- T5 · `tests/core/admission/index.test.ts`
- T6 · `tests/commands/sensors/install.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-05 | `information only` · T1 | La evidencia de otro rol no satisface la obligación del segundo solicitante. |
| QA-04 | `full vs slice` · T3 | QA ejecuta completo; una variante parcial o diferida no lo sustituye. |
| CAC-02 | `two requests` · T1 | Dos solicitudes iguales lanzan dos procesos y quedan trazadas. |
| CAC-05 | `read path` · T4 | Preflight y admisión conservan la causa sin escribir en solo lectura. |
| OBS-03 | `origin record` · T2 | Cada solicitud permite localizar su ejecución real y su causa. |
| VAL-04 | `counter` · T1 | Contador 2 tras dos peticiones, cada una con causa. |
| VAL-11 | `mutation guards` · T1 | Cada una de las tres alteraciones del diseño rompe su caso propio. Restaurar reaprueba. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(spawns.afterTwoRequests).toBe(2)
expect(records.map((r) => r.detail)).toEqual(["inputs-not-enumerable", "inputs-not-enumerable"])
expect(readOnlyWrites).toEqual([])
expect(fastHookSpawns).toEqual({ active: 1, sealed: 0, recovery: 0 })
expect(legacyFastWhileSealed).toBe(0)
```

#### Fallback

`full-context` · Se comparte resolución entre preflight, admisión, sensores y pruebas. Ampliar al journal y al contrato de no mutación antes de cambiar una garantía. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s9"></a>
### Slice S9: Aprobación técnica y límites de escritura

#### Surfaces

La decisión de sellar y la comprobación posterior comparten la misma identidad y límites. Consumir S6 y S8.

**Responsabilidad** QA-05, QA-06, CAC-06, DOC-03, RET-03, RET-04, VAL-13, PEN-02.

**Archivos** `core/evidence/{approval,write-policy}.ts (+)`, `core/changes/{receipt,worktree}.ts`, `core/plan/identity.ts`, `commands/{cycle,plan}/index.ts`, `core/admission/{index,registry-contracts}.ts`, `commands/watch/supervisor.ts`, `core/evidence/{phase-state,native-verdict}.ts`, `commands/sensors/index.ts`, `core/journal/{store,paths}.ts`, `docs/awm/workflow.json` en la raíz del CLI solo tras aprobación. Además `commands/sensors/run.ts` y `commands/preflight/checks.ts` para que ninguna entrada lance sensores tras el sello (precisión 24-12-2026).

#### Implementation

- [ ] **RED** En T5 abrir una ejecución nativa sin journal y solicitar sello sin retorno acreditado. En T3 comparar opt-out reconocido, native-gate y proyecto con sensores sin recibo. En T1 modificar una guía sin política. En T6 lanzar PostToolUse después del sello. Los controles existentes de job gate no constituyen RED para estos casos. Ejecutar CMD-S9.
- [ ] **Cambio** Completar el lector de S8 y las transiciones active, sealing, sealed y closed. Implementar los dos tipos de sello del diseño 6.1 y el inventario exacto de 6.3. Emitir el marcador de QA solo después del sello. Proponer workflow.json para el CLI antes de QA y crear su versión aprobada mediante policy accept. Sin aprobación no escribir. Incluir los adaptadores de journal y la ruta sin journal. Conservar la identidad de ejecución en los marcadores autorizados sin sustituir el digest de admisión.
- [ ] **GREEN** Repetir CMD-S9 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S9.

#### Edge cases

Ensayar pérdida de sello frente a caché borrada, symlink, sustitución de padre, path traversal, cambio de modo, reversión intermedia y ruta documental declarada técnica. Sin QA no crear sello desde declaraciones. Si el proveedor no permite restringir escrituras directas, detectar divergencias al cerrar y documentar el límite.

**B3.** En T5 consumir el recibo de S5 por la ruta real de seal sin journal. Ausente, autoafirmado, identidad del implementador, candidato antiguo, presencia sin dictamen, canal no acreditable incluso con opt-out o hallazgo bloqueante no permiten sellar. Repetir con dos identidades válidas y devolución verificada. Incluir un recibo de Claude con transcript demorado y otro de Cursor IDE con resumen abreviado y fin literal válido. Inyectar un conflicto tardío observado antes del sello y exigir rechazo. Dejar la comprobación del journal en T4.

**B4 y B7.** T3, T4 y T6 distinguen ciclo ordinario antes de QA, marcador de un ciclo histórico comprobado, sello vigente y sello perdido en protocolo nuevo. Simular interrupción después de persistir el sello pero antes del marcador. Recuperar sin sensor. Ante estado incoherente, detener la entrega sin tomar la vía histórica. Verificar por contador el hook real en cada estado.

**B5 y B6.** En T1 y T7 intentar guía sin política, patrón implícito, enlace, destino técnico, marcador duplicado y edición directa del código. Conceder permisos solo en fixture de aprobación explícita y repetir con guía permitida, destinos de retro y marcador exacto. Probar Q tras retiro autorizado de Stitch. En T2 y T3 ejercitar el lector de admisión y el estado reanudado con `declared-limited`, conservando `r8-registry-opt-out` cuando corresponda. Verificar `certified` con recibo completo y `limited` con referencia nula solo por declaración explícita. Alterar el modo después del sello, eliminar el recibo exigible o dejar un sensor aplicable en un registry debe impedir el cierre. R8 se mantiene.

**Custodia.** Antes de fijar el digest del plan nuevo, el escritor R2 declara `<!-- AWM:PROTOCOL quality-evidence/v1 -->` bajo negociación positiva de S11. Para un plan ya admitido, usar la reserva operativa sin reescribir el plan. No derivar la generación de un marcador aislado. En T4 simular protocolo cambiado y reapertura explícita de una generación nueva.

#### Evidence

Fuentes SRC-S9, SRC-D6, SRC-D7, SRC-D9, SRC-OWN, SRC-HOOK, SRC-VERIFY, SRC-NATIVE, SRC-ACT. Suites de CMD-S9 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/changes/worktree.test.ts`
- T2 · `tests/core/changes/receipt.test.ts`
- T3 · `tests/core/admission/index.test.ts`
- T4 · `tests/commands/watch/plan-lifecycle.test.ts`
- T5 · `tests/core/evidence/store.test.ts`
- T6 · `tests/commands/sensors/install.test.ts`
- T7 · `tests/core/changes/git.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| QA-05 | `native seal` · T5 | Sin journal, un dictamen no ligado a la reserva o un bloqueo abierto impiden sellar. |
| QA-06 | `bound approval` · T2, T3, T4 | Vincular Q con certificación o limitación explícita. Un marcador copiado nunca decide modalidad. |
| DOC-03 | `local markdown` · T1 | Solo una guía autorizada en workflow.json se edita. Otra ruta de la misma extensión declarada técnica se protege. |
| RET-03 | `write boundary` · T1 | Rechazar enlace y ruta fuera de destino antes de cualquier mutación. |
| RET-04 | `marker authority` · T4 | El rol no edita plan libremente. Solo el CLI inserta el marcador exacto permitido. |
| CAC-06 | `frozen delta` · T3 | Perder caché conserva QA. Perder el sello detiene entrega sin ejecutar controles. |
| VAL-13 | `bypass delta` · T1, T6, T7 | Intentar cambios staged, nuevos, revertidos y externos. Contrastar guía aprobada y hook después de QA. |
| PEN-02 | `offline policy` · T3 | Comprobar política de rutas y cotejar con S1 sin conexión, S5 tiempo y S7 entradas opacas. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(afterCacheEviction.approved).toBe(true)
expect(withTechnicalDelta.canDeliver).toBe(false)
expect(postQaSpawns).toEqual([])
expect(noPolicy.writableGuides).toEqual([])
expect(limited.overall).toBe("not_certified")
expect(limited.receipt).toBeNull()
expect(missingRequiredReceipt.canSeal).toBe(false)
expect(lostSeal.launchSensors).toBe(false)
```

#### Fallback

`full-context` · Política de raíz y permisos de escritura afectan admisión y certificación. Revisar Git, seguridad de archivos y custodia juntos. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s10"></a>
### Slice S10: Retrospectiva y archivo operativo idempotente

#### Surfaces

Administrar la transición exacta que une archivo, marcador y aviso usando los permisos de S9.

**Responsabilidad** RET-01, RET-02, RET-06, VAL-07.

**Archivos** `core/ledger/retro.ts (+)`, `core/ledger/store.ts`, `commands/cycle/index.ts`, `commands/evidence/index.ts`, `core/evidence/store.ts`.

#### Implementation

- [ ] **RED** Interrumpir entre archivar y poner marcador. Reintentar la misma operación. Probar por separado ausencia de auditoría y fallo del archivado operativo con hallazgos reales. Ejecutar CMD-S10.
- [ ] **Cambio** En finish retro, consultar por metadatos seguros el archivo antes de añadir eventos. Persistir `audit-missing, audit-empty, audit-unavailable` como aviso operativo único para S11. Resumir hechos del ledger. Registrar intención, archivar si corresponde con clave estable, confirmar éxito y solo después aplicar el marcador autorizado. En reanudación reconciliar estado con el archivo ya creado. Usar el historial S5 sin reescribir el archivo versionado.
- [ ] **GREEN** Repetir CMD-S10 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S10.

#### Edge cases

Un archivo no vacío de texto arbitrario satisface únicamente la comprobación de presencia. Probar falta de plan, sin journal, con journal, permisos insuficientes, error de archivo operativo y escrituras no permitidas. Cero parseos del archivo para comprobar presencia y cero procesos de sensores o pruebas incluso indirectos.

#### Evidence

Fuentes SRC-S10, SRC-D6, SRC-D9. Suites de CMD-S10 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/ledger/store.test.ts`
- T2 · `tests/commands/ledger/index.test.ts`
- T3 · `tests/commands/watch/plan-lifecycle.test.ts`
- T4 · `tests/core/evidence/store.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| RET-01 | `clean vs missing` · T1 | Distinguir ronda limpia de inexistente al leer ledger previo al archivo. |
| RET-02 | `no retro processes` · T3 | Contador externo permanece a cero también con journal y regla propuesta. |
| RET-06 | `archive retry` · T2 | Fallo de archivo no añade marcador, reintento posterior lo añade una vez. |
| VAL-07 | `warning vs error` · T4 | Archivo vacío informa sin bloquear, fallo real de archivo operativo impide el marcador. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(missingAudit.warnings).toEqual(["audit-missing"])
expect(archiveError.retroComplete).toBe(false)
expect(retry.archiveCount).toBe(1)
```

#### Fallback

`bounded` · La operación usa los permisos cerrados de S9. Si requiere aumentar destinos o privilegios, volver a S9 y revisar ese cambio antes de continuar. Aplicar el protocolo común de enmienda y revisión.

Precisión del 25-12-2026 (pendiente de auditoría): la revisión de S9 que pide este fallback cambia `cycle reopen`, que retira las marcas de QA, docs y retro de la ronda reabierta (diseño §6.2).

<a id="slice-s11"></a>
### Slice S11: Entrega y Change Record sobre la versión aprobada

#### Surfaces

Cerrar la misma versión de QA con o sin PR. El Change Record usa la advertencia de S10 y las pruebas de S9.

**Responsabilidad** PRO-01, PRO-02, PRO-03, VAL-06.

**Archivos** `commands/{cycle,change}/index.ts`, `core/changes/{receipt,derive,record-io,validate-shape}.ts`, `core/evidence/finish.ts (+)`, `README.md`, `core/changes/git.ts`, `core/admission/{index,registry-contracts}.ts`, `core/evidence/phase-state.ts`, `commands/sensors/install.ts`.

#### Implementation

- [ ] **RED** En T1 a T3 crear Q con recibo válido. Cerrar docs y retro con más commits y un JSONL nuevo. Reproducir tree-dirty con la auditoría aún sin commit y derived-mismatch si se añade después de derivar. Repetir con sello limitado y sin recibo. Ejecutar CMD-S11.
- [ ] **Cambio** Negociar el protocolo al abrir el ciclo y fijar la pareja de versiones. Implementar finish docs y close. Seguir el orden Q → progreso permitido → commit de auditoría H → change new → narrativa autorizada → commit exclusivo del registro → change validate --strict. Ampliar core/changes/git.ts para verificar ascendencia y delta. H es la base de derivación y Q la referencia de verificación. En checkVerifiedCommit, checkReceipt y lateFiles verificar la misma identidad. La variante limitada muestra not_certified y omite el registro certificado. Documentar el límite local y externo en README.
- [ ] **GREEN** Repetir CMD-S11 y contrastar los resultados de la matriz. Exigir salida no cero y receipt-missing en el clon sin evidencia local. Registrar el cambio en un commit de alcance S11.

#### Edge cases

Probar con y sin PR, exención de registro, reanudación, fallo al escribir último evento, historia divergente, instrucciones ejecutables en Markdown y registro que intenta cambiar el código. Con y sin journal comprobar que no se cae en la ruta de sensores si falla el sello. No tocar CI externa.

**B4.** T8 cubre las cuatro parejas de CLI y registry del diseño 7. Probar negociación, cierre histórico con marcador anterior, inicio sin QA, pérdida de sello, presencia de journal y reversión de cada componente después de sellar. En la reversión, conservar custodia, no despachar ni ejecutar sensores. Al restaurar el par, reanudar por el mismo runId. R4 prueba los consumidores instalados.

**B5, B6 e I3.** T1, T2, T6 y T7 comprueban la secuencia de Git en repositorios temporales con y sin política, con y sin journal y con pantallas retiradas antes de Q. Al cierre certificado verificar registro limpio sin tree-dirty ni derived-mismatch y aviso único en risks cuando falta JSONL. Intentar modificar verification mediante apply record y rechazarlo. Inyectar después de H un archivo ajeno o un cambio del JSONL y bloquear. En opt-out y native-gate mostrar not_certified sin generar recibo ni Change Record certificado. No insertar el trailer de exención para ocultar la ausencia. Una ejecución con sensores sin recibo no usa esta salida.

**I1.** En T2 clonar la rama final en un directorio sin estado local. La auditoría es legible. Ejecutar `change validate --strict` sobre la misma base y registro, exigir salida no cero y `receipt-missing` sin sensores. El origen sí valida. No trasladar recibos al clon ni prometer bloquear merges externos.

#### Evidence

Fuentes SRC-S11, SRC-D6, SRC-D9, SRC-OWN, SRC-GIT, SRC-VERIFY, SRC-ACT. Suites de CMD-S11 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/change/new.test.ts`
- T2 · `tests/commands/change/validate.test.ts`
- T3 · `tests/commands/change/validate-unmeasured.test.ts`
- T4 · `tests/core/changes/record.test.ts`
- T5 · `tests/structural/change-record-git-and-platform-conventions.test.ts`
- T6 · `tests/core/changes/git.test.ts`
- T7 · `tests/core/changes/derive.test.ts`
- T8 · `tests/core/admission/index.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| PRO-01 | `close without rerun` · T2, T6, T7 | Comparar Q y H, validación local y clon sin recibo. Distinguir límite explícito de recibo obligatorio perdido. |
| PRO-02 | `warn once` · T1 | Con archivo ausente el Change Record conserva un aviso aunque se reanude. |
| PRO-03 | `scope boundary` · T5 | Revisión documental del alcance y diff sin reglas de CI nuevas, más prueba estructural de invocaciones Git. |
| VAL-06 | `all routes` · T3, T8 | Matriz de versiones, reversión parcial y custodia con o sin journal. No añadir fases a recorridos legítimos. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(record.verification.commit).toBe(qaCommit)
expect(record.risks.filter(x => x === notice)).toHaveLength(1)
expect(postQaSensorAndTestCommands).toEqual([])
expect(recordBase).toBe(auditCommit)
expect(sourceValidation.exitCode).toBe(0)
expect(cloneValidation.diagnostics).toContainEqual(expect.objectContaining({ code: "receipt-missing" }))
expect(limitedClosure.overall).toBe("not_certified")
```

#### Fallback

`full-context` · El recibo y Change Record son consumidos por validación, historial y herramientas externas. Revisar compatibilidad y regresiones históricas. Aplicar el protocolo común de enmienda y revisión.
