# AWM · Evidencia reutilizable y calidad verificable — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development`
> (recommended) or `executing-plans` to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reducir verificaciones y lecturas redundantes sin retirar revisores y conservar evidencia auditable por ejecución.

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

1. Localizar el ID de Drive en los dos mapas. Hay 67 propietarios únicos entre ambos, incluidos VAL y PEN. Cada fila de Evidence da el caso discriminante en su suite. Las referencias a otro slice indican consumo, nunca propiedad duplicada.
2. Contrastar el caso con el requisito del diseño. Marcar cubierto, parcial, ausente o contradictorio. Distinguir tener diseñada la prueba de haberla ejecutado. PEN-01 y PEN-02 son propuestas técnicas sujetas a revisión. PEN-03 conserva la dotación actual. No hay pantalla ni auditoría ejecutada por otro modelo.
3. Comprobar en especial los límites de la tabla siguiente. Ninguna afirmación de ahorro depende de un ciclo futuro.

| Integración | Productor del CLI | Consumidor en el registry | Prueba de frontera |
|---|---|---|---|
| Arranque y caminos alternativos | S1, S3, S4 | R1 | Comparar las dos entradas y la vía directa a TDD sin imponer plan. |
| Autoría | S2 | R2 | Eliminar el consumidor de un contrato y probar una aserción vacía por separado. |
| Contexto, medición y evidencia | S5–S8 | R3 | Una ejecución elegible, dos revisores y dos dictámenes sobre el candidato correcto. |
| Sello, documentación, retro y entrega | S9–S11 | R3, R4 | El árbol técnico queda congelado. La advertencia por telemetría ausente no equivale a perder la aprobación. |

**Preparación futura.** Conservar el diseño en la rama de ejecución. Validar el manifiesto de esta raíz antes de admitirlo. Preparar dependencias de `cli/` según la constitución y construir el binario del árbol cuando una prueba lo invoque. Usar raíces Git temporales, HOME y AWM_HOME aislados, herramientas de prueba locales y procesos que cuenten invocaciones fuera del árbol. Ejecutar npm desde la raíz con los argumentos del manifiesto. Las superficies `core/` y `commands/` son relativas a `cli/src/`. `src/index.ts` indica `cli/src/index.ts`. Las llaves enumeran archivos de una carpeta. (+) marca módulos nuevos.

**Despliegue posterior.** El protocolo nuevo se ofrece como capacidad explícita. Mantener el camino anterior para consumidores antiguos. Durante S4–S10, probar la capacidad en fixtures sin activarla por defecto. Habilitarla conjuntamente al terminar S11 y certificar el par de versiones desde el registry. La aceptación integrada de los roles y las instrucciones requiere R1–R4. El cierre del PR documental no libera ni activa la capacidad.

**Orden de cierre durante la implementación.** Ejecutar o satisfacer los comandos de cierre declarados y la suite de regresión del CLI según la política de la rama antes de aprobar QA. Una vez instalado el protocolo nuevo, el cierre administrativo solo compara los hechos sellados. El plan no autoriza ignorar los controles del CLI que lo está ejecutando.

**Estado al redactar.** El preflight estático estricto pasó en un entorno aislado con CLI 9.24.3, baseline v4.14.2 y personal v1.12.0. Se verificó el kernel del CLI, con 25 KB frente a 69 KB de presupuesto. `depcheck` carece de entradas efectivas, por lo que no podrá recibir un acierto hasta que se conozcan. Respetar esa incertidumbre en S7. El registry tiene una excepción local documentada en el anexo. Validar manifiestos aquí no acredita las pruebas futuras.

## Mapa de ejecución

| Slice | Resultado | Contexto | IDs de la base v1.10 |
|---|---|---|---|
| [S1](#slice-s1) | Vigencia y selección antes del diseño | `full-context` | ENT-02, ENT-03, VAL-01 |
| [S2](#slice-s2) | Política de autoría de planes compactos | `bounded` | PLN-01, PLN-02, PLN-04, VAL-02 |
| [S3](#slice-s3) | Índice histórico y variantes de ejecución | `bounded` | OBS-01, OBS-06, VAL-14 |
| [S4](#slice-s4) | Archivo de ejecución seguro y recuperable | `full-context` | LED-05, OBS-05, VAL-09, PEN-01 |
| [S5](#slice-s5) | Observación de roles, hallazgos y costos | `bounded` | EJE-02, LED-01, LED-02, LED-03, LED-04, OBS-02, OBS-04, VAL-08, VAL-12 |
| [S6](#slice-s6) | Contexto preciso y revisión de correcciones | `full-context` | EJE-01, EJE-06, VAL-03 |
| [S7](#slice-s7) | Equivalencia de resultados y alcance efectivo | `full-context` | CAC-01, CAC-03, CAC-04, VAL-05 |
| [S8](#slice-s8) | Reutilización entre roles, admisión y QA | `full-context` | CAC-02, CAC-05, EJE-05, OBS-03, QA-04, VAL-04, VAL-11 |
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
    {"id":"SRC-S7","path":"cli/src/commands/sensors/result-cache.ts","locator":"function computeSensorFingerprint(","fact":"La huella de sensor y la de entradas son componentes separados. Un resultado crudo no es una aprobación."},
    {"id":"SRC-D5","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 5. Política común de evidencia","fact":"Aplicar el contrato de política común de evidencia del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S8","path":"cli/src/core/admission/registry-contracts.ts","locator":"function admitRegistryPlan(","fact":"La admisión actual puede solicitar todos los sensores de solo lectura. Las garantías de no mutación se conservan."},
    {"id":"SRC-S9","path":"cli/src/core/changes/worktree.ts","locator":"function gitState(","fact":"El estado de Git ya distingue archivos rastreados y nuevos. No agregar un directorio entero a las exclusiones."},
    {"id":"SRC-D6","path":"docs/plans/2026-12-23-quality-evidence-design.md","locator":"## 6. Última frontera técnica","fact":"Aplicar el contrato de última frontera técnica del diseño v1.10, solo para los IDs del slice."},
    {"id":"SRC-S10","path":"cli/src/core/ledger/store.ts","locator":"function archiveLedger(","fact":"El archivo operativo por rama es distinto de la proyección versionada. Una operación sin hallazgos no prueba que un revisor terminó."},
    {"id":"SRC-S11","path":"cli/src/core/changes/receipt.ts","locator":"function filterLateFilesForReceipt(","fact":"La selección de cambios tardíos usa el recibo técnico. Se preservan sus controles de integridad y procedencia."}
  ],
  "commands": [
    {"id":"CMD-S1","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/preflight/preflight.test.ts","tests/core/currentness/check.test.ts","tests/core/context-kernel/inspect.test.ts"],"covers":["ENT-02","ENT-03","VAL-01"]},
    {"id":"CMD-S2","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/plan/validate.test.ts","tests/commands/plan/index.test.ts"],"covers":["PLN-01","PLN-02","PLN-04","VAL-02"]},
    {"id":"CMD-S3","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/process/model.test.ts","tests/core/process/discover.test.ts"],"covers":["OBS-01","OBS-06","VAL-14"]},
    {"id":"CMD-S4","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/ledger/store.test.ts","tests/core/ledger/gitignore.test.ts","tests/core/changes/worktree.test.ts"],"covers":["LED-05","OBS-05","VAL-09","PEN-01"]},
    {"id":"CMD-S5","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/ledger/store.test.ts","tests/commands/ledger/index.test.ts","tests/commands/job/gate.test.ts","tests/core/journal/store.test.ts"],"covers":["EJE-02","LED-01","LED-02","LED-03","LED-04","OBS-02","OBS-04","VAL-08","VAL-12"]},
    {"id":"CMD-S6","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/plan/validate.test.ts","tests/core/context-kernel/inspect.test.ts","tests/commands/job/verdict-determinism.test.ts"],"covers":["EJE-01","EJE-06","VAL-03"]},
    {"id":"CMD-S7","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/sensors/inputs-digest.test.ts","tests/commands/sensors/result-cache.test.ts","tests/commands/sensors/run-slice-cache-isolation.test.ts","tests/commands/evidence/verify.test.ts","tests/core/changes/receipt.test.ts"],"covers":["CAC-01","CAC-03","CAC-04","VAL-05"]},
    {"id":"CMD-S8","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/sensors/run-cache.test.ts","tests/commands/sensors/run-read-only.test.ts","tests/commands/sensors/run-slice.test.ts","tests/commands/preflight/preflight.test.ts","tests/core/admission/index.test.ts"],"covers":["CAC-02","CAC-05","EJE-05","OBS-03","QA-04","VAL-04","VAL-11"]},
    {"id":"CMD-S9","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/changes/worktree.test.ts","tests/core/changes/receipt.test.ts","tests/core/admission/index.test.ts","tests/commands/watch/plan-lifecycle.test.ts","tests/commands/job/gate.test.ts"],"covers":["QA-05","QA-06","CAC-06","DOC-03","RET-03","RET-04","VAL-13","PEN-02"]},
    {"id":"CMD-S10","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/ledger/store.test.ts","tests/commands/ledger/index.test.ts","tests/commands/watch/plan-lifecycle.test.ts","tests/core/evidence/store.test.ts"],"covers":["RET-01","RET-02","RET-06","VAL-07"]},
    {"id":"CMD-S11","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/commands/change/new.test.ts","tests/commands/change/validate.test.ts","tests/commands/change/validate-unmeasured.test.ts","tests/core/changes/record.test.ts","tests/structural/change-record-git-and-platform-conventions.test.ts"],"covers":["PRO-01","PRO-02","PRO-03","VAL-06"]}
  ],
  "slices": [
    {"id":"S1","title":"Vigencia y selección antes del diseño","requirements":["ENT-02","ENT-03","VAL-01"],"dependsOn":[],"sectionAnchor":"slice-s1","sources":["SRC-S1","SRC-D2","SRC-D3","SRC-D7"],"redCommands":["CMD-S1"],"greenCommands":["CMD-S1"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"S2","title":"Política de autoría de planes compactos","requirements":["PLN-01","PLN-02","PLN-04","VAL-02"],"dependsOn":["S1"],"sectionAnchor":"slice-s2","sources":["SRC-S2","SRC-D3"],"redCommands":["CMD-S2"],"greenCommands":["CMD-S2"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"S3","title":"Índice histórico y variantes de ejecución","requirements":["OBS-01","OBS-06","VAL-14"],"dependsOn":["S2"],"sectionAnchor":"slice-s3","sources":["SRC-S3","SRC-D4","SRC-D7"],"redCommands":["CMD-S3"],"greenCommands":["CMD-S3"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"S4","title":"Archivo de ejecución seguro y recuperable","requirements":["LED-05","OBS-05","VAL-09","PEN-01"],"dependsOn":["S3"],"sectionAnchor":"slice-s4","sources":["SRC-S4","SRC-D4","SRC-D9"],"redCommands":["CMD-S4"],"greenCommands":["CMD-S4"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["security-or-robustness"]},
    {"id":"S5","title":"Observación de roles, hallazgos y costos","requirements":["EJE-02","LED-01","LED-02","LED-03","LED-04","OBS-02","OBS-04","VAL-08","VAL-12"],"dependsOn":["S4"],"sectionAnchor":"slice-s5","sources":["SRC-S5","SRC-D4"],"redCommands":["CMD-S5"],"greenCommands":["CMD-S5"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"S6","title":"Contexto preciso y revisión de correcciones","requirements":["EJE-01","EJE-06","VAL-03"],"dependsOn":["S5"],"sectionAnchor":"slice-s6","sources":["SRC-S6","SRC-D3","SRC-D9"],"redCommands":["CMD-S6"],"greenCommands":["CMD-S6"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"S7","title":"Equivalencia de resultados y alcance efectivo","requirements":["CAC-01","CAC-03","CAC-04","VAL-05"],"dependsOn":["S6"],"sectionAnchor":"slice-s7","sources":["SRC-S7","SRC-D5"],"redCommands":["CMD-S7"],"greenCommands":["CMD-S7"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["security-or-robustness"]},
    {"id":"S8","title":"Reutilización entre roles, admisión y QA","requirements":["CAC-02","CAC-05","EJE-05","OBS-03","QA-04","VAL-04","VAL-11"],"dependsOn":["S7"],"sectionAnchor":"slice-s8","sources":["SRC-S8","SRC-D5"],"redCommands":["CMD-S8"],"greenCommands":["CMD-S8"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["uncertain-cross-cutting-impact"]},
    {"id":"S9","title":"Aprobación técnica y límites de escritura","requirements":["QA-05","QA-06","CAC-06","DOC-03","RET-03","RET-04","VAL-13","PEN-02"],"dependsOn":["S8"],"sectionAnchor":"slice-s9","sources":["SRC-S9","SRC-D6","SRC-D7","SRC-D9"],"redCommands":["CMD-S9"],"greenCommands":["CMD-S9"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["root-configuration"]},
    {"id":"S10","title":"Retrospectiva y archivo operativo idempotente","requirements":["RET-01","RET-02","RET-06","VAL-07"],"dependsOn":["S9"],"sectionAnchor":"slice-s10","sources":["SRC-S10","SRC-D6","SRC-D9"],"redCommands":["CMD-S10"],"greenCommands":["CMD-S10"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"S11","title":"Entrega y Change Record sobre la versión aprobada","requirements":["PRO-01","PRO-02","PRO-03","VAL-06"],"dependsOn":["S10"],"sectionAnchor":"slice-s11","sources":["SRC-S11","SRC-D6","SRC-D9"],"redCommands":["CMD-S11"],"greenCommands":["CMD-S11"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}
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

**Archivos** `core/currentness/entry.ts (+)`, `commands/preflight/{checks,index}.ts`, `core/context-kernel/inspect.ts`, `commands/plan/index.ts`.

#### Implementation

- [ ] **RED** Con dobles de latest y registries, cambiar el contrato cargado tras el preflight. Comprobar que una sesión sin recarga verificable no se presenta como vigente. Ejecutar CMD-S1.
- [ ] **Cambio** Devolver `entryIdentity` y `reloadRequired` en la salida estructurada. Combinar las versiones, commits y huellas consumidas. Reusar solo para la misma sesión e identidad. Separar el resultado remoto del acuse de recarga del adaptador. Reutilizar la política estricta existente al admitir. R1 enlaza la entrada por voz y las rutas directas.
- [ ] **GREEN** Repetir CMD-S1 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S1.

#### Edge cases

Probar origen caído, pin válido y pin desconocido, proveedor sin acuse, kernel antiguo, parcial y válido. Un cambio de versión exige una lectura nueva. Nunca escribir contexto. Espiar `runSensors` en las tres entradas.

#### Evidence

Fuentes SRC-S1, SRC-D2, SRC-D3, SRC-D7. Suites de CMD-S1 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/preflight/preflight.test.ts`
- T2 · `tests/core/currentness/check.test.ts`
- T3 · `tests/core/context-kernel/inspect.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| ENT-02 | `fresh session` · T2 | Instrucción sustituida invalida acuse anterior aunque el CLI sea el mismo. |
| ENT-03 | `kernel state` · T3 | Legado ofrece migración, índice parcial rechaza selección, ningún archivo se reescribe. |
| VAL-01 | `direct planning` · T1 | Entradas directas y orquestadas usan el mismo control estático sin procesos de sensores. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(startedSensors).toHaveLength(0)
expect(afterUpgrade.reloadRequired).toBe(true)
```

#### Fallback

`full-context` · El JSON de preflight lo consumen los orquestadores y adaptadores de proveedores. Revisar también el consumidor R1 al cambiar campos. Aplicar el protocolo común de enmienda y revisión.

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
- [ ] **Cambio** Extraer exclusivamente el bloque estructurado delimitado por `<!-- AWM:FLOW v1 -->` y `<!-- /AWM:FLOW -->` del skill seleccionado. Validar nodos `id, phase, after[], alternatives[], repeat, when, kind`, referencias y ciclos salvo repetición declarada. Resolver `plan.present, route.tdd, slice.created, ui.changed` por hechos tipados. Emitir reglas, huella, excepción y motivo tipado. R1 publica los bloques. S4 persiste la selección. Adoptar el esquema y el ejemplo del anexo R1. Las transiciones repetibles se representan con repeat y no con ciclos arbitrarios.
- [ ] **GREEN** Repetir CMD-S3 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S3.

#### Edge cases

Cubrir pasos ausentes del registro, condición desconocida, excepción de proyecto para otra versión y fuente no disponible. Devolver unknown sin inventar una ruta ni imponer el ciclo largo. Una revisión de índice posterior no muta el objeto ya serializado.

#### Evidence

Fuentes SRC-S3, SRC-D4, SRC-D7. Suites de CMD-S3 bajo `cli/`, en orden de argumentos.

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
```

#### Fallback

`bounded` · Si una extensión introduce condiciones ejecutables o resuelve permisos, detener esa extensión y revisar el límite del parser con R1. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s4"></a>
### Slice S4: Archivo de ejecución seguro y recuperable

#### Surfaces

La identidad, la escritura y la reanudación comparten la garantía de un único archivo. S3 aporta las expectativas.

**Responsabilidad** LED-05, OBS-05, VAL-09, PEN-01.

**Archivos** `core/ledger/{store,types}.ts`, `core/audit/{schema,store,cursor}.ts (+)`, `commands/cycle/index.ts (+)`, `src/index.ts`.

#### Implementation

- [ ] **RED** Abrir dos ejecuciones en la misma rama, interrumpir una escritura y reintentar el mismo evento concurrentemente. En una copia limpia debe haber un solo archivo por UUID y un solo evento por clave. Ejecutar CMD-S4.
- [ ] **Cambio** Registrar open, resume y observe del diseño §9. Reutilizar la convención JSONL del ledger y endurecer la escritura con las primitivas de archivo seguro sin cambiar su API. Validar UUID, enums y tamaños antes de crear rutas. Usar lock exclusivo local, escritor serial y cursor recuperable por prefijo, comparar identidad bigint antes de publicar. Establecer límite de 64 KiB por evento y 1 MiB por índice dividido en eventos numerados si precisa. Validar por atributos permitidos. `observe` externo solo emite origen agent. El cierre incluye explícitamente la ruta en Git.
- [ ] **GREEN** Repetir CMD-S4 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S4.

#### Edge cases

Intentar salida de raíz, enlaces, JSON truncado, secuencia repetida con otro contenido, permisos insuficientes, dos raíces y ramas idénticas. No incorporar prompt, secretos ni texto del diff. Ante rechazo, preservar original y emitir aviso sin información sensible por canal operativo. Probar evidencia de un ciclo sin plan ni journal.

#### Evidence

Fuentes SRC-S4, SRC-D4, SRC-D9. Suites de CMD-S4 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/ledger/store.test.ts`
- T2 · `tests/core/ledger/gitignore.test.ts`
- T3 · `tests/core/changes/worktree.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| LED-05 | `resume append` · T1 | Misma rama con dos ejecuciones no mezcla ni duplica líneas tras reanudar. |
| OBS-05 | `safe event` · T1 | Un secreto anidado, prompt o ruta absoluta no llegan al archivo ni al diagnóstico. |
| VAL-09 | `clean checkout` · T2 | Una copia limpia conserva exactamente un archivo rastreado por ejecución sin depender de estado local. |
| PEN-01 | `file contract` · T2 | Revisar ruta, esquema y separación entre archivo rastreado y estado local. Sin CI obligatoria nueva. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(new Set(events.map(e => e.eventId)).size).toBe(events.length)
expect(trackedAuditPaths).toHaveLength(1)
```

#### Fallback

`full-context` · La nueva escritura versionada cruza persistencia y límites de confianza. Revisar permisos, redacción y comportamiento en Windows antes de entregar. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s5"></a>
### Slice S5: Observación de roles, hallazgos y costos

#### Surfaces

Correlacionar un mismo intento desde el inicio del rol hasta su resultado sin cambiar la decisión del supervisor.

**Responsabilidad** EJE-02, LED-01, LED-02, LED-03, LED-04, OBS-02, OBS-04, VAL-08, VAL-12.

**Archivos** `core/audit/{events,usage}.ts (+)`, `commands/ledger/index.ts`, `core/ledger/types.ts`, `commands/job/{exec-wrapper,gate}.ts`, `commands/watch/apply.ts`, `commands/cycle/index.ts`.

#### Implementation

- [ ] **RED** Fijar un reloj y dos revisores sobre una versión común. Incluir salida limpia, interrupción, dos defectos en una línea y la misma causa hallada dos veces. Omitir tokens en un proveedor. La lectura histórica no debe inventar valores. Ejecutar CMD-S5.
- [ ] **Cambio** Conectar los productores a S4. Crear reviewId antes de observar, enlazar hallazgo y resolución por ID y conservar huella de exposición y ronda. Añadir modalidad nativa sin journal mediante observe. Tipar procedencia, requestedModel y observedModel. Emitir contadores por llamada con parentId y nivel de agregado, intervalos monotónicos, referencias de contexto, bytes y tiempo de captura. No sumar ni clasificar por LLM.
- [ ] **GREEN** Repetir CMD-S5 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S5.

#### Edge cases

La corrección entre revisores impide atribuir exclusividad al primero sin exposición común. Verificar lecturas sin autor, modelo no expuesto, coste cero real frente a ausente, duplicación controlador/hijo y reintento después de archivar. Simular un sumidero fallido sin cambiar el código de salida operativo.

#### Evidence

Fuentes SRC-S5, SRC-D4. Suites de CMD-S5 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/ledger/store.test.ts`
- T2 · `tests/commands/ledger/index.test.ts`
- T3 · `tests/commands/job/gate.test.ts`
- T4 · `tests/core/journal/store.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-02 | `model attribution` · T3 | Modelo solicitado difiere del observado y proveedor opaco queda desconocido. |
| LED-01 | `all rounds` · T2 | Estados limpios, incompletos y con hallazgos conservan rol, versión y ronda. |
| LED-02 | `same exposure` · T1 | Coincidencia exige causa y versión compartida. Dos errores en la misma línea siguen separados. |
| LED-03 | `accounting` · T4 | Un agregado no duplica hijos. Tiempo concurrente y tokens desconocidos se distinguen. |
| LED-04 | `historic data` · T1 | Ledger antiguo no genera autores supuestos. Nuevos eventos preservan bytes, IDs y motivos. |
| OBS-02 | `provenance` · T3 | Un evento de agente nunca se convierte en dictamen del proveedor ni impone un bloqueo. |
| OBS-04 | `capture overhead` · T4 | Captura registra duración con reloj inyectado y no añade llamadas, pasos ni sensores. |
| VAL-08 | `ledger timeline` · T1 | Correlacionar limpio, interrupción, duplicado y corrección intermedia antes y después del archivo. |
| VAL-12 | `no cost gate` · T3 | Sin precio o tokens expuestos el resultado funcional permanece igual y el dato es desconocido. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(native.observedModel).toBeNull()
expect(providerCallsAfter).toBe(providerCallsBefore)
expect(clean.findingCount).toBe(0)
```

#### Fallback

`bounded` · Ampliar al protocolo de custodia si registrar un evento cambia veredictos, reservas o la política del modelo. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s6"></a>
### Slice S6: Contexto preciso y revisión de correcciones

#### Surfaces

Construir una proyección efímera y enlazar su validez al candidato ya controlado, sin duplicar el protocolo del registry.

**Responsabilidad** EJE-01, EJE-06, VAL-03.

**Archivos** `core/evidence/capsule.ts (+)`, `commands/cycle/index.ts`, `core/context-kernel/inspect.ts`, `commands/job/reconcile.ts`.

#### Implementation

- [ ] **RED** Preparar dos roles y cambiar un archivo staged entre dictámenes sin mover HEAD. Un resultado previo debe quedar fuera de la segunda proyección. Retirar también una referencia necesaria. Ejecutar CMD-S6.
- [ ] **Cambio** Implementar capsule de §9 con caché efímera indexada según §3, fuentes resueltas en orden del plan y permisos del rol. Conservar campos de Evidence Capsule v1. Filtrar antes de serializar. En una corrección vincular causa, delta y consumidores afectados. Registrar solo IDs y decisiones en S5. R3 exige dos juicios separados. Resolver el primer NEEDS_CONTEXT en un único lote de IDs y permitir un reenvío al mismo rol. Una segunda petición activa full-context con second-context-request.
- [ ] **GREEN** Repetir CMD-S6 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S6.

#### Edge cases

Probar tarjeta inválida, fuentes cambiadas, acceso de un rol a otro, corrección con riesgo transversal y selección incierta. Ampliar ante incertidumbre, sin truncar un requisito ni exponer contenido ajeno. Rechazar identidades obsoletas aunque los bytes de la cápsula se parezcan.

#### Evidence

Fuentes SRC-S6, SRC-D3, SRC-D9. Suites de CMD-S6 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/plan/validate.test.ts`
- T2 · `tests/core/context-kernel/inspect.test.ts`
- T3 · `tests/commands/job/verdict-determinism.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-01 | `role isolation` · T2 | La misma base proporciona fuentes distintas por rol sin filtrar historial ajeno. |
| EJE-06 | `repair delta` · T3 | Cambio de dependencia exige renovar evidencia y ampliar el alcance afectado. |
| VAL-03 | `stale verdict` · T3 | Una fuente ausente o un candidato distinto impiden arrastrar el veredicto anterior. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(second.candidate).not.toBe(first.candidate)
expect(spec.sources).not.toContain("unrelated-history")
```

#### Fallback

`full-context` · La cápsula une CLI, delegación nativa y los revisores de R3. Contrastar campos y permisos del contrato normativo. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s7"></a>
### Slice S7: Equivalencia de resultados y alcance efectivo

#### Surfaces

Centralizar la regla de equivalencia usada por pruebas y sensores antes de añadir más consumidores.

**Responsabilidad** CAC-01, CAC-03, CAC-04, VAL-05.

**Archivos** `commands/sensors/{inputs-digest,result-cache,prepare,types}.ts`, `core/evidence/{mechanical-run,eligibility}.ts (eligibility nuevo)`, `core/changes/receipt.ts`.

#### Implementation

- [ ] **RED** Dar a `evidence verify` un recibo íntegro del comando esperado con salida 1. Mantener match pero rechazar su uso como éxito. Comparar una variante reducida, una prueba completa en slice y un control omitido. Ejecutar CMD-S7.
- [ ] **Cambio** Crear `decideReuse(request, candidate, receipt)` con etiqueta y razón cerradas. Separar selección de ejecución efectiva. Verificar `argv` y cwd normalizados, huella previa y posterior, garantías, resultado y cobertura. Comparar conjuntos de entradas, baselines, versiones y dependencias declaradas, incluyendo altas, bajas y renombres. Reutilizar resultados completos por obligación, sin relajar `isFullSelection` para el recibo de rama. Conservar por separado el resultado crudo y la decisión tras aplicar baseline. No cambiar el significado público de match.
- [ ] **GREEN** Repetir CMD-S7 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S7.

#### Edge cases

Comprobar fallo coincidente, señal, timeout, pasada vacía, raíz incorrecta, fallo de lectura UTF-8 y herramienta desconocida. Una identidad débil no concede éxito. Los recibos anteriores siguen siendo legibles, sin atribuirles garantías nuevas. Conservar mediciones aunque la caché esté desactivada.

#### Evidence

Fuentes SRC-S7, SRC-D5. Suites de CMD-S7 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/sensors/inputs-digest.test.ts`
- T2 · `tests/commands/sensors/result-cache.test.ts`
- T3 · `tests/commands/sensors/run-slice-cache-isolation.test.ts`
- T4 · `tests/commands/evidence/verify.test.ts`
- T5 · `tests/core/changes/receipt.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| CAC-01 | `effective inputs` · T1 | Lockfile, herramienta o fichero nuevo invalidan únicamente las obligaciones afectadas. |
| CAC-03 | `match failure` · T4 | match con salida 1 no otorga éxito. Un resultado sin garantía de lectura tampoco. |
| CAC-04 | `scope equality` · T3 | Dos variantes diferentes sobre los mismos paths no comparten aprobación. |
| VAL-05 | `invalid evidence` · T2 | Corrupción, cambio de dependencias, eliminación, señal y alcance insuficiente impiden el acierto. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(matchWithExitOne.reusable).toBe(false)
expect(partialForFull.reason).toBe("scope-mismatch")
```

#### Fallback

`full-context` · Una decisión errónea produciría una certificación falsa. Revisar también el lector, la preparación del comando y las rutas de recuperación. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s8"></a>
### Slice S8: Reutilización entre roles, admisión y QA

#### Surfaces

Los solicitantes deben resolver la misma obligación S7 y atribuir cada ejecución a un único productor. S5 conserva la decisión.

**Responsabilidad** CAC-02, CAC-05, EJE-05, OBS-03, QA-04, VAL-04, VAL-11.

**Archivos** `commands/sensors/{run,result-cache,read-only-observation}.ts`, `commands/preflight/checks.ts`, `core/admission/registry-contracts.ts`, `commands/evidence/index.ts`, `core/evidence/producer.ts (+)`.

#### Implementation

- [ ] **RED** Usar un proceso de prueba que incremente un contador externo al repo. Solicitar lo mismo desde implementación, revisión y QA. Introducir un README no consumido y luego incluirlo en inputs. Comprobar que solo este último cambio invalida. Ejecutar CMD-S8.
- [ ] **Cambio** Conectar `decideReuse` en cada entrada. Agrupar promesas por clave, reservar productor normal con lock local y releer tras la espera. Comparar huellas al terminar y publicar solo si se conservan. En solo lectura reutilizar exclusivamente una garantía equivalente de no mutación o ejecutar bajo la observación actual sin escribir. El controlador registra la decisión fuera de esa ventana. Recalcular el conjunto completo de QA por obligación.
- [ ] **GREEN** Repetir CMD-S8 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S8.

#### Edge cases

Simular concurrencia, muerte del productor, espera agotada, cambio durante la prueba y pérdida de acceso. El fallo de un productor nunca desbloquea con éxito. Contar bypass, hit y motivo. Introducir y retirar tres mutaciones locales en copias de prueba según VAL-11, conservando el fallo específico de cada caso.

#### Evidence

Fuentes SRC-S8, SRC-D5. Suites de CMD-S8 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/sensors/run-cache.test.ts`
- T2 · `tests/commands/sensors/run-read-only.test.ts`
- T3 · `tests/commands/sensors/run-slice.test.ts`
- T4 · `tests/commands/preflight/preflight.test.ts`
- T5 · `tests/core/admission/index.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-05 | `shared producer` · T1 | Segundo solicitante usa la misma prueba válida y conserva su dictamen independiente. |
| QA-04 | `full vs slice` · T3 | QA acepta la misma ejecución completa y rechaza una variante parcial o diferida. |
| CAC-02 | `single producer` · T1 | Dos solicitudes concurrentes elegibles comparten proceso y quedan trazadas. |
| CAC-05 | `read path` · T4 | Preflight y admisión conservan causa de bypass o acierto sin escribir en solo lectura. |
| OBS-03 | `origin receipt` · T2 | Se puede seguir el acierto hasta el productor y distinguirlo de una ejecución real. |
| VAL-04 | `readme counter` · T1 | Contador 1 tras README ajeno y 2 si cambia un README declarado. |
| VAL-11 | `mutation guards` · T1 | Cada una de las tres alteraciones del diseño rompe su caso propio. Restaurar reaprueba. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(spawns.afterUnrelatedCommit).toBe(1)
expect(spawns.afterRelevantEdit).toBe(2)
expect(readOnlyWrites).toEqual([])
```

#### Fallback

`full-context` · Se comparte resolución entre preflight, admisión, sensores y pruebas. Ampliar al journal y al contrato de no mutación antes de cambiar una garantía. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-s9"></a>
### Slice S9: Aprobación técnica y límites de escritura

#### Surfaces

La decisión de sellar y la comprobación posterior comparten la misma identidad y límites. Consumir S6 y S8.

**Responsabilidad** QA-05, QA-06, CAC-06, DOC-03, RET-03, RET-04, VAL-13, PEN-02.

**Archivos** `core/evidence/{approval,write-policy}.ts (+)`, `core/changes/{receipt,worktree}.ts`, `core/plan/identity.ts`, `commands/{cycle,plan}/index.ts`, `core/admission/{index,registry-contracts}.ts`, `commands/watch/supervisor.ts`.

#### Implementation

- [ ] **RED** Con un candidato limpio y dictámenes completos, modificar una guía autorizada, un archivo técnico staged, otro sin seguimiento y un marcador duplicado. Una línea de auditoría propia no puede ensuciar el candidato. Un cambio técnico tiene que impedir la entrega. Ejecutar CMD-S9.
- [ ] **Cambio** Implementar seal y apply del §9 y el esquema opcional de §7. Fijar aprobación operativa con recibo, plan, base, política y dictámenes verificados. Para progreso autorizado contrastar ejecución y delta exacto sin suplantar el digest actual. Verificar commits, índice y árbol de trabajo antes de escribir y entregar. Deducir la ruta posterior a QA de estado verificable, conservando controles de versión y journal incluso al reanudar. Limitar cada exclusión al delta atribuible según §9. Realizar esto para el productor local y la admisión de solo lectura. No excluir el directorio completo docs/awm/audit de gitState. Ante permisos ambiguos, rechazar antes de aplicar el parche.
- [ ] **GREEN** Repetir CMD-S9 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S9.

#### Edge cases

Ensayar pérdida de sello frente a caché borrada, symlink, sustitución de padre, path traversal, cambio de modo, reversión intermedia y ruta documental declarada técnica. Sin QA no crear sello desde declaraciones. Si el proveedor no permite restringir escrituras directas, detectar divergencias al cerrar y documentar el límite.

#### Evidence

Fuentes SRC-S9, SRC-D6, SRC-D7, SRC-D9. Suites de CMD-S9 bajo `cli/`, en orden de argumentos.

- T1 · `tests/core/changes/worktree.test.ts`
- T2 · `tests/core/changes/receipt.test.ts`
- T3 · `tests/core/admission/index.test.ts`
- T4 · `tests/commands/watch/plan-lifecycle.test.ts`
- T5 · `tests/commands/job/gate.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| QA-05 | `open blocker` · T5 | Un dictamen ausente o bloqueo sin resolver impide generar la aprobación técnica. |
| QA-06 | `bound approval` · T2 | La aprobación vincula árbol y recibo reales. Un marcador copiado no certifica. |
| DOC-03 | `local markdown` · T1 | La misma extensión se acepta en una guía declarada y se protege cuando es técnica. |
| RET-03 | `write boundary` · T1 | Rechazar enlace y ruta fuera de destino antes de cualquier mutación. |
| RET-04 | `marker authority` · T4 | El rol no edita plan libremente. Solo el CLI inserta el marcador exacto permitido. |
| CAC-06 | `frozen delta` · T3 | Perder caché conserva QA. Perder el sello detiene entrega sin ejecutar controles. |
| VAL-13 | `bypass delta` · T1 | Detectar cambios staged, sin seguimiento, revertidos y externos sin relanzar pruebas. |
| PEN-02 | `offline policy` · T3 | Comprobar política de rutas y cotejar con S1 sin conexión, S5 tiempo y S7 entradas opacas. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(afterCacheEviction.approved).toBe(true)
expect(withTechnicalDelta.canDeliver).toBe(false)
expect(postQaSpawns).toEqual([])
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

<a id="slice-s11"></a>
### Slice S11: Entrega y Change Record sobre la versión aprobada

#### Surfaces

Cerrar la misma versión de QA con o sin PR. El Change Record usa la advertencia de S10 y las pruebas de S9.

**Responsabilidad** PRO-01, PRO-02, PRO-03, VAL-06.

**Archivos** `commands/{cycle,change}/index.ts`, `core/changes/{receipt,derive,record-io,validate-shape}.ts`, `core/evidence/finish.ts (+)`, `README.md`.

#### Implementation

- [ ] **RED** En un repo temporal completar QA, editar guías, cerrar retro y preparar entrega. Vaciar caché y usar tres commits de progreso. Exigir verificación contra el commit técnico original sin recomputar suite ni sensores. Ejecutar CMD-S11.
- [ ] **Cambio** Implementar finish docs y close. Componer diagnóstico de divergencia y aprobación a partir del sello. Conservar `verification.commit` y `receipt_digest` originales. Validar descendencia y ruta exacta permitida sin relajar los recibos previos. Insertar aviso tipado una vez en `risks` si corresponde. Cerrar el archivo por ID antes de preparar la entrega y validar el conjunto. Describir alcance CLI y límite de integraciones externas. R4 actualiza el orden de los skills. En change new sustituir la lectura fija de HEAD solo si se acredita el sello. En change validate contrastar el mismo commit en checkVerifiedCommit, checkReceipt y lateFiles, verificando staged y no rastreados además de los commits. Mantener la ruta histórica intacta cuando no se use el protocolo nuevo.
- [ ] **GREEN** Repetir CMD-S11 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance S11.

#### Edge cases

Probar con y sin PR, exención de registro, reanudación, fallo al escribir último evento, historia divergente, instrucciones ejecutables en Markdown y registro que intenta cambiar el código. Con y sin journal comprobar que no se cae en la ruta de sensores si falla el sello. No tocar CI externa.

#### Evidence

Fuentes SRC-S11, SRC-D6, SRC-D9. Suites de CMD-S11 bajo `cli/`, en orden de argumentos.

- T1 · `tests/commands/change/new.test.ts`
- T2 · `tests/commands/change/validate.test.ts`
- T3 · `tests/commands/change/validate-unmeasured.test.ts`
- T4 · `tests/core/changes/record.test.ts`
- T5 · `tests/structural/change-record-git-and-platform-conventions.test.ts`

| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| PRO-01 | `close without rerun` · T2 | Cambiar guías y cerrar con y sin PR reutiliza la aprobación y conserva la validación documental. |
| PRO-02 | `warn once` · T1 | Con archivo ausente el Change Record conserva un aviso aunque se reanude. |
| PRO-03 | `scope boundary` · T5 | Revisión documental del alcance y diff sin reglas de CI nuevas, más prueba estructural de invocaciones Git. |
| VAL-06 | `all routes` · T3 | Variantes con y sin plan, excepción de proyecto y distintas custodias conservan su recorrido. |

Aserciones del caso con las observaciones de la fixture anterior.

```ts
expect(record.verification.commit).toBe(qaCommit)
expect(record.risks.filter(x => x === notice)).toHaveLength(1)
expect(postQaCommands).toEqual([])
```

#### Fallback

`full-context` · El recibo y Change Record son consumidos por validación, historial y herramientas externas. Revisar compatibilidad y regresiones históricas. Aplicar el protocolo común de enmienda y revisión.
