# AWM · Skills y recorridos de calidad — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development`
> (recommended) or `executing-plans` to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Aplicar el contrato del CLI en los recorridos de desarrollo, depuración, revisión y cierre preservando la independencia de los roles.

**Architecture:** Los skills declaran rutas y consumen el CLI compatible. El registry prueba instrucciones, excepciones y contratos de instalación sin reproducir el motor de decisión.

**Tech Stack:** Markdown de skills, JSON, Node.js y `node:test`.

**Change Record:** `quality-evidence-skills`

**Criterios de aceptación:**
- ninguno — Los casos funcionales se verifican en repositorios temporales antes de entregar. El ahorro observado en futuros desarrollos queda fuera del cierre.

**Modo de ejecución:** interactivo

**Modo de despacho:** proveedor-nativo

---

**Destino** · `Kodria/awm-baseline-registry`. Este manifiesto se entrega en el PR del CLI para auditar el conjunto antes de ejecutar. Para la implementación futura, trasladar sin alterar el contenido a `docs/plans/2026-12-23-quality-evidence-skills-plan.md` en una rama propia del registry. Validar y admitir desde esa raíz. No resolver rutas pasando por directorios padre. El archivo no es un plan ejecutable desde la raíz del CLI.

## Dependencia de entrega y contratos incorporados

Base del registry `9b02dcb`. Requiere la entrega compatible de S1–S11 descrita en el diseño `2026-12-23-quality-evidence-design.md` de Kodria/agentic-workflow. Las siguientes obligaciones quedan incorporadas para evitar depender de un checkout vecino.

- **R1.** Preflight de vigencia sin sensores en todas las entradas. Se preservan voz, alternativas y aprobación. Tras actualizar una instrucción se comprueba nueva carga. Sin conectividad o identidad verificable conservar borrador y política de admisión vigente. `awm cycle open --flow <id>` entrega el runId. `awm cycle resume --run <id>` continúa la misma ejecución. En ambos skills de entrada usar `<!-- AWM:FLOW v1 -->` y `<!-- /AWM:FLOW -->` con JSON `flowId, revision, steps[]`. Cada paso declara `id, phase, after[], alternatives[], repeat, when, kind`. Las opciones de kind son required, conditional y optional. Las condiciones son hechos del plan, ruta TDD, creación de slice e interfaz afectada. La captura no agrega barreras. La política opcional `docs/awm/workflow.json` declara excepciones con motivo, sin cambiar permisos de ejecución.
- **R2.** Conservar los JSON v1 y v2. El escritor nuevo añade `<!-- AWM:AUTHORING v1 -->` fuera de cercas, una línea `Impacto | límite | interfaz | consumidores` en Surfaces y una `Prueba | ID | fallo observable | comando` por requisito en Evidence. Un alcance interno puede indicar `interno`. Los planes anteriores sin marca siguen siendo legibles.
- **R3.** `awm cycle capsule --run <id> --slice <id> --role <rol>` consume plan y versión efectiva. Para la rama usar `--branch` en lugar de `--slice`. `awm cycle observe --run <id>` recibe por stdin solo hechos tipados declarados por el agente. La evidencia mecánica se registra desde el productor. Se controla condición, cobertura, identidad, éxito y garantía. No confiar en el match de un recibo fallido. `awm cycle seal --run <id>` comprueba los dictámenes y el candidato técnico tras QA. Las ejecuciones nativas conservan identidades y roles independientes.
- **R4.** `awm cycle apply --run <id> --phase docs` o `--phase retro` limita el parche por stdin a permisos de fase. `awm cycle finish --run <id> --phase docs`, `retro` o `close` realiza la operación administrativa. El archivo de auditoría se verifica en retro solo por existencia y tamaño. Su ausencia se informa mediante Change Record si aplica. Una discrepancia técnica vuelve a ejecución y QA. No forzar jamás el flujo completo a una ruta corta.

**Instalación futura.** En cada slice incrementar la versión de cada SKILL.md modificado y mantener los contratos de publicación del registry. Diferenciar el mínimo compatible del par certificado exacto. Usar la versión efectivamente publicada, SHA y digest comprobados. No deducirlos de latest. Ejecutar los comandos npm desde la raíz. Conservar las verificaciones de `.github/workflows/validate.yml`. Usar CLI compilado en fixture aislada con registry de prueba para los casos instalados. Las suites de prosa deben comparar la sección que gobierna la fase sin contar ejemplos o frontmatter. Esas suites no prueban por sí solas la ejecución del CLI.

**Gramática compartida con S3.** El vocabulario de condiciones v1 es `always | plan.present | route.tdd | slice.created | ui.changed`. Cada condición puede ser verdadera, falsa o desconocida. `repeat` admite `once | slice | round`. Las alternativas contienen IDs de pasos sucesores admisibles. El CLI conserva cualquier condición no resuelta. Ejemplo mínimo de la bifurcación de debugging, con aristas explícitas. La fuente completa se coteja con el recorrido real del skill, incluidas las fases que siguen a TDD.

```json
{"flowId":"systematic-debugging","revision":1,"steps":[
  {"id":"diagnose","phase":"debugging","after":[],"alternatives":["write-plan","tdd"],"repeat":"once","when":"always","kind":"required"},
  {"id":"write-plan","phase":"planning","after":["diagnose"],"alternatives":["tdd"],"repeat":"once","when":"plan.present","kind":"conditional"},
  {"id":"tdd","phase":"execution","after":["diagnose","write-plan"],"alternatives":[],"repeat":"round","when":"route.tdd","kind":"conditional"}
]}
```

En `after` se exige el predecesor de la rama elegida. Si una condición no es observable, no marcar sus sucesores como omitidos. Una revisión del índice conserva los eventos antiguos.

**Estado al redactar.** El registry declara `mode: opt-out` en `.awm/sensors.json`. El preflight estricto devuelve `ungated` aunque se verificó vigencia. Se observan 30 KB de contexto frente a 27 KB configurados. Conservar esta advertencia sin podar instrucciones ni subir el límite. Para una futura entrega comprobar la política R8 de `skills/setup-sensors/references/registry-closure-policy-r8.md` y la evidencia de validate y auto-tag sobre el SHA correspondiente. No presentar el opt-out como pass ni entregar este anexo a ejecución desatendida.

## Mapa de ejecución

| Slice | Resultado | Contexto | IDs de la base v1.10 |
|---|---|---|---|
| [R1](#slice-r1) | Rutas, arranque y alternativas de depuración | `full-context` | ENT-01 |
| [R2](#slice-r2) | Diseño verificable y pruebas proporcionadas | `bounded` | DIS-01, DIS-02, PLN-03 |
| [R3](#slice-r3) | TDD y revisión independiente de alcance preciso | `full-context` | EJE-03, EJE-04, QA-01, QA-02, QA-03, VAL-10, PEN-03 |
| [R4](#slice-r4) | Documentación, retro y cierre sin recertificación | `full-context` | DOC-01, DOC-02, RET-05 |

## Contrato compacto

<details>
<summary>Manifiesto v1 con fuentes, comandos y propiedad de requisitos</summary>

<!-- AWM:COMPACT-SLICES:START v1 -->
{
  "schema": "compact-slices/v1",
  "planId": "quality-evidence-skills",
  "requirements": ["ENT-01","DIS-01","DIS-02","PLN-03","EJE-03","EJE-04","QA-01","QA-02","QA-03","VAL-10","PEN-03","DOC-01","DOC-02","RET-05"],
  "sources": [
    {"id":"SRC-R1","path":"skills/development-process/SKILL.md","locator":"# Development Process","fact":"El orquestador conserva la decisión humana y la detección de estado. El acceso directo también necesita comprobar vigencia."},
    {"id":"SRC-R2","path":"skills/writing-plans/SKILL.md","locator":"# Writing Plans","fact":"Las cinco secciones y la forma de los manifiestos son contratos de autoría. La selección de riesgo debe preceder al despacho."},
    {"id":"SRC-R3","path":"skills/subagent-driven-development/SKILL.md","locator":"# Subagent-Driven Development","fact":"La evidencia por rol convive con revisión independiente y ejecución nativa o enrutada."},
    {"id":"SRC-R4","path":"skills/post-implementation-docs/SKILL.md","locator":"# Post-Implementation Docs","fact":"Hoy las instrucciones solicitan sensores completos tras editar documentos. Esa petición y las indirectas deben desaparecer del camino posterior a QA."}
  ],
  "commands": [
    {"id":"CMD-R16","program":"npm","args":["run","test:compact-only"],"covers":["ENT-01","DIS-01","PLN-03"]},
    {"id":"CMD-R19","program":"npm","args":["run","test:systematic-debugging-data-over-time"],"covers":[]},
    {"id":"CMD-R15","program":"npm","args":["run","test:compact-regression"],"covers":["DIS-02"]},
    {"id":"CMD-R2A","program":"npm","args":["run","test:r2a"],"covers":["EJE-04","QA-01","QA-03","PEN-03"]},
    {"id":"CMD-R13","program":"npm","args":["run","test:capsule"],"covers":["QA-02","VAL-10"]},
    {"id":"CMD-R20","program":"npm","args":["run","test:slice-cost-control"],"covers":["EJE-03"]},
    {"id":"CMD-R17","program":"npm","args":["run","test:change-record"],"covers":["DOC-01","RET-05"]},
    {"id":"CMD-R18","program":"npm","args":["run","test:sensor-execution-optimization"],"covers":["DOC-02"]}
  ],
  "slices": [
    {"id":"R1","title":"Rutas, arranque y alternativas de depuración","requirements":["ENT-01"],"dependsOn":[],"sectionAnchor":"slice-r1","sources":["SRC-R1"],"redCommands":["CMD-R16","CMD-R19"],"greenCommands":["CMD-R16","CMD-R19"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"R2","title":"Diseño verificable y pruebas proporcionadas","requirements":["DIS-01","DIS-02","PLN-03"],"dependsOn":["R1"],"sectionAnchor":"slice-r2","sources":["SRC-R2"],"redCommands":["CMD-R16","CMD-R15"],"greenCommands":["CMD-R16","CMD-R15"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"R3","title":"TDD y revisión independiente de alcance preciso","requirements":["EJE-03","EJE-04","QA-01","QA-02","QA-03","VAL-10","PEN-03"],"dependsOn":["R2"],"sectionAnchor":"slice-r3","sources":["SRC-R3"],"redCommands":["CMD-R2A","CMD-R13","CMD-R20"],"greenCommands":["CMD-R2A","CMD-R13","CMD-R20"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["uncertain-cross-cutting-impact"]},
    {"id":"R4","title":"Documentación, retro y cierre sin recertificación","requirements":["DOC-01","DOC-02","RET-05"],"dependsOn":["R3"],"sectionAnchor":"slice-r4","sources":["SRC-R4"],"redCommands":["CMD-R17","CMD-R18","CMD-R16","CMD-R20"],"greenCommands":["CMD-R17","CMD-R18","CMD-R16","CMD-R20"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}
  ],
  "closureCommands": ["CMD-R16","CMD-R19","CMD-R15","CMD-R2A","CMD-R13","CMD-R20","CMD-R17","CMD-R18"]
}
<!-- AWM:COMPACT-SLICES:END v1 -->

</details>

## Protocolo común de los slices

- Aplicar @writing-plans y el contrato vigente de admisión al iniciar o reanudar. Un cambio de diseño, límite o comando exige enmienda duradera y nueva validación antes de seguir. Ejecutar solo un slice admitido. Cada uno depende de su predecesor en el manifiesto.
- En cada matriz, añadir o reforzar un caso con el nombre indicado en la suite declarada. Los fragmentos muestran las aserciones sobre los valores obtenidos por la fixture, sin sustituir la preparación del caso. Primero demostrar RED por la conducta prevista, después implementar y comprobar GREEN. Inspecciones semánticas o de alcance marcadas como revisión se registran por separado del resultado mecánico.
- Para aceptar cada slice, contrastar IDs, fuentes, archivos y pruebas con la identidad actual del plan y del cambio. Conservar la evidencia de sensores aplicables y los dictámenes independientes de especificación y calidad, en orden. No acreditar cobertura a partir de `covers`. Ante una fuente ambigua, riesgo de seguridad o efecto transversal, ampliar el contexto pertinente y revalidar cualquier enmienda. Una aprobación obsoleta no sirve.
- Al integrar, cubrir los comandos de cierre antes de la aprobación definitiva y conservar revisión global y QA. El criterio de ahorro es evitar trabajo redundante demostrado con casos controlados. No ejecutar ciclos pagados para comparar proyectos.

<a id="slice-r1"></a>
### Slice R1: Rutas, arranque y alternativas de depuración

#### Surfaces

El mismo punto de entrada debe preservar la conversación y registrar una referencia contemporánea del recorrido. Consume S1, S3 y S4.

**Responsabilidad** ENT-01.

**Archivos** `skills/{development-process,brainstorming,systematic-debugging,writing-plans}/SKILL.md`, `tests/{r16-compact-only-contract,r19-systematic-debugging-data-over-time-contract}.test.mjs`, `cli-certification.json`, `awm-registry.json`.

#### Implementation

- [ ] **RED** Añadir al contrato r16 la entrada directa y la entrada por voz con instrucciones obsoletas. En r19 comprobar tanto estrategia con plan como atajo legítimo a TDD. La tabla actual carece de una referencia histórica legible por el CLI. Ejecutar CMD-R16, CMD-R19.
- [ ] **Cambio** Publicar la capacidad solo tras existir una versión certificable del CLI con cycle. Actualizar cli-certification.json con el par de versión y SHA reales y el digest observado. Validar con scripts/cli-certification.mjs. Ajustar el mínimo de compatibilidad de awm-registry.json a la primera versión que soporte el protocolo. Compartir preflight estático sin sensores y solicitar recarga verificable al cambiar contratos. Invocar open una vez, conservar runId y reanudar con resume. Insertar bloques de flujo y relacionar las tablas reales con IDs, aristas y condiciones de ambas variantes. Mantener la exploración por voz y la aprobación del dueño.
- [ ] **GREEN** Repetir CMD-R16, CMD-R19 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance R1.

#### Edge cases

Fallar el contrato si se borra una arista, se añade una fase a las instrucciones sin actualizar índice o se fuerza un plan en la vía TDD. Probar condición desconocida y excepción local. Ninguna de las ramas agrega agentes ni un control de paso por observabilidad.

#### Evidence

Fuentes SRC-R1. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| ENT-01 | `role voice` · CMD-R16 | Entrada por voz conserva alternativas y aprobación humana antes de ejecutar. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.ok(flow.steps.some(s => s.id === "brainstorming"))
assert.equal(directTdd.requiresPlan, false)
```

#### Fallback

`full-context` · Las rutas de entrada son consumidas por proveedores nativos y el índice S3. Verificar CLI compatible e incompatible. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-r2"></a>
### Slice R2: Diseño verificable y pruebas proporcionadas

#### Surfaces

Unir requisito, riesgo y oráculo en la misma decisión de autoría. Consumir la validación de S2 sin variar el número de fases.

**Responsabilidad** DIS-01, DIS-02, PLN-03.

**Archivos** `skills/brainstorming/references/spec-contract.md`, `skills/writing-plans/{SKILL.md,references/compact-slices-v1.md,references/compact-slices-v2.md,plan-document-reviewer-prompt.md}`, `tests/{r15-compact-slices-contract,r16-compact-only-contract}.test.mjs`.

#### Implementation

- [ ] **RED** Crear dos documentos de entrada mínimos para cada esquema. Uno acota una transformación privada, el otro cambia un contrato compartido. Borrar el consumidor y sustituir una prueba de regresión por una tautología. Ejecutar CMD-R16, CMD-R15.
- [ ] **Cambio** Exigir IDs estables, resultado, condición de error y antes/después para defectos. Añadir ejemplos contrapuestos con la marca y las líneas de autoría de S2. Para bounded explicar el límite. Para full-context nombrar impacto e interfaz si corresponde. Declarar fuentes una vez, y elegir el caso más corto que falle por la regresión. En la revisión del plan exigir contraste semántico con el resultado observado. No añadir una revisión ni hacer mutación exhaustiva.
- [ ] **GREEN** Repetir CMD-R16, CMD-R15 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance R2.

#### Edge cases

Validar ambos documentos con el CLI compatible. El control formal debe rechazar el consumidor ausente. Inspección semántica explícita por el revisor para la tautología aunque conserve el ID. Proteger los ejemplos históricos sin la marca.

#### Evidence

Fuentes SRC-R2. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| DIS-01 | `regression oracle` · CMD-R16 | El contrato de diseño enlaza ID, fallo original y conducta corregida. |
| DIS-02 | `public surface` · CMD-R15 | Al retirar consumidores del ejemplo público falla su contrato. |
| PLN-03 | `false positive` · CMD-R16 | Revisión manual de una tautología y del caso útil en el mismo plan. Una aserción constante no cubre el defecto. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.equal(privateSlice.risk, "bounded")
assert.equal(publicSlice.risk, "full-context")
```

#### Fallback

`bounded` · Ampliar a S2 si la gramática cambia o el ejemplo no es compatible con ambas versiones. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-r3"></a>
### Slice R3: TDD y revisión independiente de alcance preciso

#### Surfaces

Asignar un alcance distinto a cada rol a través de una sola cápsula canónica. S5, S6 y S8 proporcionan hechos reutilizables.

**Responsabilidad** EJE-03, EJE-04, QA-01, QA-02, QA-03, VAL-10, PEN-03.

**Archivos** `skills/{subagent-driven-development,executing-plans,test-driven-development,requesting-code-review,post-implementation-qa}/SKILL.md`, `skills/subagent-driven-development/{implementer-prompt,spec-reviewer-prompt,code-quality-reviewer-prompt}.md`, `skills/subagent-driven-development/references/review-cycle-v1.md`, `skills/requesting-code-review/code-reviewer.md`, `skills/post-implementation-qa/deep-review-prompt.md`, `tests/{r2a-review-cycle-contract,r13-role-evidence-capsule-contract,r20-slice-cost-control-contract}.test.mjs`.

#### Implementation

- [ ] **RED** En r2a y r13 omitir un revisor, entregar evidencia de otra versión y confundir el informe del implementador con aceptación. Incluir tres casos independientes de integración, seguridad y comportamiento erróneo exigido por el propio plan. Ejecutar CMD-R2A, CMD-R13, CMD-R20.
- [ ] **Cambio** Consumir cycle capsule con ID y rol, conservar el orden de Evidence Capsule v1 y los perfiles de modelo actuales. En review-cycle-v1 exigir tanto coincidencia como éxito y mantener las solicitudes de fuentes de Evidence Capsule v1. Verificar RED causal y GREEN. Exigir dos revisores distintos tras implementar. Identificar el productor vigente antes de repetir y acotar la revisión posterior a la corrección. Asignar compatibilidad e integración a la revisión general, fidelidad a Track A y robustez y seguridad, lógica, pruebas y diseño visual aplicable a Track B. Emitir el evento de inicio y terminación incluso sin hallazgos. Sellar solo tras reconciliar correcciones y resultados.
- [ ] **GREEN** Repetir CMD-R2A, CMD-R13, CMD-R20 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance R3.

#### Edge cases

Usar las mismas entradas sintéticas en Codex, Claude Code y Cursor. Comprobar identidad y alcance de los mensajes entregados, sin afirmar que un modelo real encontró el defecto. Los tres casos deben impedir aceptar un dictamen incompleto. Fallo del entorno no acredita RED. Un hallazgo ajeno a la lente se comunica sin silenciarlo.

#### Evidence

Fuentes SRC-R3. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-03 | `causal red` · CMD-R20 | Fallo de instalación no cuenta como RED de comportamiento. |
| EJE-04 | `review order` · CMD-R2A | No aceptar dictámenes del implementador ni calidad antes de especificación. |
| QA-01 | `integration review` · CMD-R2A | Interacción de dos slices localmente correctos se examina al integrar. |
| QA-02 | `fidelity matrix` · CMD-R13 | Track A recibe todos los IDs y detecta requisito sin verificación y trabajo extra. |
| QA-03 | `lens independence` · CMD-R2A | Se conservan robustez y seguridad en todos los casos y visual solo con evidencia aplicable. |
| VAL-10 | `provider parity` · CMD-R13 | Comparar entrada y contrato de tres adaptadores. Inspeccionar tres defectos conocidos sin atribuir una sesión real. |
| PEN-03 | `review policy` · CMD-R2A | Comparar perfiles y cardinalidad con el contrato actual. No retirar revisores. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.equal(new Set([implementer, spec, quality]).size, 3)
assert.deepEqual(order, ["implementation", "specification", "code-quality"])
```

#### Fallback

`full-context` · Afecta los roles de ejecución inline, delegada y QA global. Revisar también el contrato de evidencia y reintento. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-r4"></a>
### Slice R4: Documentación, retro y cierre sin recertificación

#### Surfaces

Las tres fases y la referencia transversal comparten la misma frontera de QA. Solo pueden activarse juntas con S9 a S11.

**Responsabilidad** DOC-01, DOC-02, RET-05.

**Archivos** `skills/{post-implementation-docs,harness-retro,finishing-a-development-branch,verification-before-completion,development-process}/SKILL.md`, `skills/writing-plans/references/compact-admission-v1.md`, `tests/installed-admission-acceptance.mjs`, `tests/{r3-retro-contract,r8-sensor-gate-contract,r10-documentation-phase-contract,r16-compact-only-contract,r17-change-record-skills-contract,r18-sensor-execution-optimization-contract,r20-slice-cost-control-contract}.test.mjs`, `.github/workflows/validate.yml`.

#### Implementation

- [ ] **RED** En r17 añadir un caso instalado de cierre con un contador de procesos, documentos informativos y una propuesta de regla nueva. Incluir journal y sesión nativa. La repetición de una admisión empírica al terminar la retro debe poner el contador en rojo. Ejecutar CMD-R17, CMD-R18, CMD-R16, CMD-R20.
- [ ] **Cambio** Actualizar las instrucciones que ordenan nuevas pruebas o sensores tras QA, incluso por admisión, hooks y comprobación previa a completar. Mantener admisión estricta antes de QA. En docs reutilizar inventario y pruebas del mismo binario. Para aprendizajes usar solo cycle apply y finish, sin crear una regla automática. Delegar marcadores y archivo al CLI. Conservar verificación de Change Record, preparación de PR y limpieza. Revisar los asserts previos sección por sección y adaptar el caso instalado de admisión. Mantener en CI el conjunto r3, r8 y r10 además de los comandos declarados.
- [ ] **GREEN** Repetir CMD-R17, CMD-R18, CMD-R16, CMD-R20 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance R4.

#### Edge cases

Comprobar que una regla que trata SKILL.md como técnico solo afecta al repo que la declara. Un cambio técnico detiene la entrega sin relanzar sensores. El archivo vacío genera aviso y permite finalizar la retro. Un fallo operativo de archivo impide el marcador. Sin documentos afectados no crear páginas de relleno.

#### Evidence

Fuentes SRC-R4. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| DOC-01 | `docs reuse` · CMD-R17 | Mismo ejemplo y versión reutilizan evidencia. Una guía sin cambios no se regenera. |
| DOC-02 | `no docs sensors` · CMD-R18 | La ruta instalada de documentación no lanza los sensores ni indirectamente. |
| RET-05 | `learning only` · CMD-R17 | La sugerencia de regla no crea config, código ni prueba. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.equal(afterQa.sensorProcesses, 0)
assert.equal(afterQa.testProcesses, 0)
assert.equal(afterQa.ruleFilesCreated, 0)
```

#### Fallback

`full-context` · El contrato de admisión lo comparten todas las skills. Ante incompatibilidad volver a S9 y comprobar la instalación mixta antes de activar. Aplicar el protocolo común de enmienda y revisión.
