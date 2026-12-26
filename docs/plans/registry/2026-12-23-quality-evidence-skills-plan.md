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

- **R1.** El arranque del host o lanzador entrega el paquete. Cotejar la sesión en S1 mediante `CLAUDE_CODE_SESSION_ID` y `session_id` de Claude, `thread.id` de `thread/started` de Codex o `conversation_id` de `sessionStart` de Cursor. La identidad sola no acredita la entrega. El controlador local registra sessionId, launchId, proveedor, raíz, huellas y versiones. Si las instrucciones cambian, se exige nueva sesión con entrega comprobada. Sin prueba suficiente se conserva el borrador sin certificar la recarga. Entradas directas y por orquestador mantienen la conversación y no lanzan sensores.
- **R2.** Conservar los JSON v1 y v2. El escritor nuevo añade `<!-- AWM:AUTHORING v1 -->` fuera de cercas, una línea `Impacto | límite | interfaz | consumidores` en Surfaces y una `Prueba | ID | fallo observable | comando` por requisito en Evidence. Un alcance interno puede indicar `interno`. Los planes anteriores sin marca siguen siendo legibles.
- **R3.** `awm cycle capsule --run <id> --slice <id> --role <rol>` consume plan y versión efectiva. Para la rama usar `--branch` en lugar de `--slice`. La cápsula de una revisión reservada se pide con `--dispatch <id>` y el plan de la ejecución: el CLI rechaza otro y al sellar exige que el entregado sea el sellado. `awm cycle observe --run <id>` recibe por stdin solo hechos tipados declarados por el agente. La evidencia mecánica se registra desde el productor. Se controla condición, cobertura, identidad, éxito y garantía. No confiar en el match de un recibo fallido. `awm cycle seal --run <id>` comprueba los dictámenes y el candidato técnico tras QA. Las ejecuciones nativas conservan identidades y roles independientes.
- **R4.** El CLI aplica parches mediante `cycle apply --phase docs`, `retro` o `record` ligados al runId. Por cada fase, `cycle finish` opera solo en sus destinos administrativos. Se comprueba existencia y tamaño del archivo de auditoría en retro. Su ausencia informa sin bloquear. Un cambio técnico devuelve a ejecución y QA. No imponer estas fases a un flujo corto.

**Instalación futura.** En cada slice incrementar la versión de cada SKILL.md modificado y mantener los contratos de publicación del registry. Diferenciar el mínimo compatible del par certificado exacto. Usar la versión efectivamente publicada, SHA y digest comprobados. No deducirlos de latest. Ejecutar los comandos npm desde la raíz. Conservar las verificaciones de `.github/workflows/validate.yml`. Usar CLI compilado en fixture aislada con registry de prueba para los casos instalados. Las suites de prosa deben comparar la sección que gobierna la fase sin contar ejemplos o frontmatter. Esas suites no prueban por sí solas la ejecución del CLI.

**Gramática del índice histórico · S3 y R1.** Delimitar los bloques con `<!-- AWM:FLOW v1 -->` y `<!-- /AWM:FLOW -->`. El objeto declara `flowId, revision, steps[]`. Cada paso tiene un ID estable, fase, predecesores permitidos, alternativas, repetición, condición y tipo `required | conditional | optional`. `repeat` admite `once | slice | round`. Se satisface el predecesor de la ruta elegida. Un paso opcional nunca se transforma en obligatorio por el solo hecho de aparecer en una ejecución.

| Ámbito | Hechos booleanos permitidos en v1 |
|---|---|
| Ruta y trabajo | `always`, `route.development`, `route.debugging`, `change.required`, `plan.required`, `plan.present`, `slice.created` |
| Revisiones y diseño | `fix.requested`, `review.required`, `qa.required`, `ui.changed`, `design.available` |
| Custodia y entrega | `journal.present`, `docs.required`, `retro.required`, `delivery.integrate`, `record.required`, `policy.approved` |

`when` admite un hecho, `{"all":[…]}`, `{"any":[…]}` o `{"not":…}` con tres valores. En all domina falso, en any domina verdadero y not conserva desconocido. Si la ruta no puede determinarse se registra incertidumbre. Rechazar operadores ajenos, referencias colgantes y repeticiones inválidas al leer el índice. Acotar la lectura a 256 pasos, profundidad 8 y 32 operandos por operador. El fallo de lectura no añade bloqueos de fase.

`plan.required` se obtiene de la decisión de recorrido anterior a escribir el plan. `plan.present` es una observación posterior. No deducir la obligación de la presencia del archivo. Si hace falta corregir, se espera TDD con plan y sin él. Si solo se diagnostica, no se exige implementar. Este fragmento cubre la bifurcación. El catálogo instalado incluye también el resto de las fases propias del flujo.

```json
{"flowId":"systematic-debugging","revision":2,"steps":[
  {"id":"diagnose","phase":"debugging","after":[],"alternatives":["write-plan","tdd"],"repeat":"once","when":"always","kind":"required"},
  {"id":"write-plan","phase":"planning","after":["diagnose"],"alternatives":["tdd"],"repeat":"once","when":{"all":["change.required","plan.required"]},"kind":"conditional"},
  {"id":"tdd","phase":"execution","after":["diagnose","write-plan"],"alternatives":[],"repeat":"round","when":"change.required","kind":"conditional"}
]}
```

**Aceptación instalada · B8.** CMD-INSTALLED es `npm run test:compact-cli`, que ya ejecuta `tests/r15-compact-slices-cli-acceptance.mjs` y `tests/r16-compact-only-cli-acceptance.mjs`. Extender el segundo y `tests/installed-admission-acceptance.mjs`. En `.github/workflows/validate.yml` usar el comando del manifiesto en el paso de aceptación del par instalado, tras instalar el CLI certificado y la versión antigua de contraste. Conservar la comprobación previa de procedencia y las variables del par. Evitar correr r15 y r16 dos veces en ese job. En el mismo job, separar la preparación del CLI anterior de la invocación de r16. Mantener el paso de instalación del CLI anterior y sustituir la invocación aislada por este paso posterior.

```yaml
- name: Aceptación instalada de revisión y cierre
  env:
    AWM_R16_INSTALLED_ACCEPTANCE: "1"
  run: |
    export AWM_R16_OLD_CLI_BIN="$RUNNER_TEMP/r16-old-cli/node_modules/.bin/awm"
    npm run test:compact-cli
```

**Contrato de CI de R3.** En `tests/r15-compact-slices-contract.test.mjs` y `tests/r16-compact-only-contract.test.mjs` aislar los pasos de `jobs.portability` de `validate.yml`. Verificar que `npm run test:compact-cli` se ejecuta una vez en un paso obligatorio posterior a ambas instalaciones, con las variables requeridas. Descartar comentarios, pasos desactivados y `continue-on-error`. Conservar los controles directos de contratos y la verificación independiente de `auto-tag.yml`. Como negativos quitar el comando solo de `portability` y dejarlo en `cli-latest-smoke`, moverlo antes de instalar el CLI o permitir que falle. Cada variante debe poner en rojo tanto CMD-R15 como CMD-R16. R4 repite ambos contratos junto con el recorrido de cierre.

Exigir `AWM_INSTALLED_CLI_VERSION` fijada por la instalación del par, binario antiguo y fixture ejecutada. Si se ejecuta solo el modo de negativos, marcar pendiente la aceptación. En el job obligatorio, ausencia de esas condiciones debe fallar. No sustituir el CLI por mocks ni instalar latest. El alcance se limita a probar el producto en el registry, sin añadir un control de merge a repositorios consumidores.

**Estímulo que puede fallar.** Incorporar en las referencias de admisión una lista de argumentos tipados por transición para el controlador y el ensayo instalado. Resolverla desde el paquete instalado y ejecutar solo verbos autorizados, con argv separado y sin shell. En un repositorio temporal instrumentar la entrada al CLI y un sensor que incrementa un contador externo. Usar una fixture de proyecto con sensor aplicable además del caso opt-out del propio registry. El opt-out por sí solo no puede demostrar la supresión de ejecuciones. Verificar primero una ejecución positiva previa a QA. Después del sello medir por separado peticiones de admisión empírica y procesos efectivos. Reintroducir `--verify-sensors` en la transición retro → cierre de una copia aislada de la referencia instalada. Registrar argc y nombres de flags en la entrada del binario incluso para llamadas indirectas. El ensayo normal sobre esa copia debe fallar por la petición aunque el CLI la rechace o sirva caché. Exigir que la instalación de prueba y la versión mutada se distingan por la instrucción de admisión y que el fallo observado sea exactamente `unexpected-post-qa-verification`. En modo de aceptación positiva, fallar si se salta el escenario. Restaurar y comprobar el verde. No considerar r17, r18 ni una búsqueda de texto como prueba de esta conducta.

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
  "requirements": ["ENT-01","DIS-01","DIS-02","PLN-03","EJE-03","EJE-04","EJE-07","QA-01","QA-02","QA-03","VAL-10","PEN-03","DOC-01","DOC-02","RET-05"],
  "sources": [
    {"id":"SRC-R1","path":"skills/development-process/SKILL.md","locator":"# Development Process","fact":"El orquestador conserva la decisión humana y la detección de estado. El acceso directo también necesita comprobar vigencia."},
    {"id":"SRC-R2","path":"skills/writing-plans/SKILL.md","locator":"# Writing Plans","fact":"Las cinco secciones y la forma de los manifiestos son contratos de autoría. La selección de riesgo debe preceder al despacho."},
    {"id":"SRC-R3","path":"skills/subagent-driven-development/SKILL.md","locator":"# Subagent-Driven Development","fact":"La evidencia por rol convive con revisión independiente y ejecución nativa o enrutada."},
    {"id":"SRC-R4","path":"skills/post-implementation-docs/SKILL.md","locator":"# Post-Implementation Docs","fact":"Hoy las instrucciones solicitan sensores completos tras editar documentos. Esa petición y las indirectas deben desaparecer del camino posterior a QA."},
    {"id":"SRC-START","path":"hooks/session-start","locator":"SessionStart","fact":"El hook de arranque por sí solo no acredita qué paquete se entregó."},
    {"id":"SRC-BIND","path":"skills/using-git-worktrees/SKILL.md","locator":"# Using Git Worktrees","fact":"El controlador distingue el checkout inicial del destino ya aislado."},
    {"id":"SRC-INSTALLED","path":"tests/r16-compact-only-cli-acceptance.mjs","locator":"runInstalledAdmissionAcceptance","fact":"Ampliar la prueba instalada que usa el CLI real y el control negativo compatible."},
    {"id":"SRC-CI","path":".github/workflows/validate.yml","locator":"Install the certified CLI under test","fact":"Tras la instalación y el control negativo, exigir CMD-INSTALLED con la pareja certificada."},
    {"id":"SRC-STITCH","path":"skills/finishing-a-development-branch/SKILL.md","locator":"retire Stitch design artifacts","fact":"El retiro vigente está en finishing. Trasladarlo a QA antes de congelar."}
  ],
  "commands": [
    {"id":"CMD-R16","program":"npm","args":["run","test:compact-only"],"covers":["ENT-01","DIS-01","PLN-03","VAL-10","RET-05"]},
    {"id":"CMD-R19","program":"npm","args":["run","test:systematic-debugging-data-over-time"],"covers":["ENT-01"]},
    {"id":"CMD-R15","program":"npm","args":["run","test:compact-regression"],"covers":["DIS-02","VAL-10","RET-05"]},
    {"id":"CMD-R2A","program":"npm","args":["run","test:r2a"],"covers":["EJE-04","EJE-07","QA-01","QA-03","PEN-03"]},
    {"id":"CMD-R13","program":"npm","args":["run","test:capsule"],"covers":["QA-02","VAL-10"]},
    {"id":"CMD-R20","program":"npm","args":["run","test:slice-cost-control"],"covers":["EJE-03"]},
    {"id":"CMD-R17","program":"npm","args":["run","test:change-record"],"covers":["DOC-01","RET-05"]},
    {"id":"CMD-R18","program":"npm","args":["run","test:sensor-execution-optimization"],"covers":["DOC-02"]},
    {"id":"CMD-INSTALLED","program":"npm","args":["run","test:compact-cli"],"covers":["VAL-10","EJE-04","DOC-01","DOC-02","RET-05"]}
  ],
  "slices": [
    {"id":"R1","title":"Rutas, arranque y alternativas de depuración","requirements":["ENT-01"],"dependsOn":[],"sectionAnchor":"slice-r1","sources":["SRC-R1","SRC-START","SRC-BIND"],"redCommands":["CMD-R16","CMD-R19"],"greenCommands":["CMD-R16","CMD-R19"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},
    {"id":"R2","title":"Diseño verificable y pruebas proporcionadas","requirements":["DIS-01","DIS-02","PLN-03"],"dependsOn":["R1"],"sectionAnchor":"slice-r2","sources":["SRC-R2"],"redCommands":["CMD-R16","CMD-R15"],"greenCommands":["CMD-R16","CMD-R15"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["ambiguous"]},
    {"id":"R3","title":"TDD y revisión independiente de alcance preciso","requirements":["EJE-03","EJE-04","EJE-07","QA-01","QA-02","QA-03","VAL-10","PEN-03"],"dependsOn":["R2"],"sectionAnchor":"slice-r3","sources":["SRC-R3","SRC-INSTALLED","SRC-CI","SRC-STITCH"],"redCommands":["CMD-R2A","CMD-R13","CMD-R20","CMD-R15","CMD-R16","CMD-INSTALLED"],"greenCommands":["CMD-R2A","CMD-R13","CMD-R20","CMD-R15","CMD-R16","CMD-INSTALLED"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["uncertain-cross-cutting-impact"]},
    {"id":"R4","title":"Documentación, retro y cierre sin recertificación","requirements":["DOC-01","DOC-02","RET-05"],"dependsOn":["R3"],"sectionAnchor":"slice-r4","sources":["SRC-R4","SRC-INSTALLED","SRC-CI","SRC-STITCH"],"redCommands":["CMD-R17","CMD-R18","CMD-R15","CMD-R16","CMD-R20","CMD-INSTALLED"],"greenCommands":["CMD-R17","CMD-R18","CMD-R15","CMD-R16","CMD-R20","CMD-INSTALLED"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}
  ],
  "closureCommands": ["CMD-R16","CMD-R19","CMD-R15","CMD-R2A","CMD-R13","CMD-R20","CMD-R17","CMD-R18","CMD-INSTALLED"]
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

**Archivos** `skills/{development-process,brainstorming,systematic-debugging,writing-plans}/SKILL.md`, `tests/{r16-compact-only-contract,r19-systematic-debugging-data-over-time-contract}.test.mjs`, `cli-certification.json`, `awm-registry.json`, `hooks/{session-start,codex-session-start,cursor-session-start}`, `skills/using-git-worktrees/SKILL.md`, `docs/awm/workflow.json` del registry previa aprobación.

#### Implementation

- [ ] **RED** Añadir al contrato r16 la entrada directa y la entrada por voz con instrucciones obsoletas. En r19 comprobar tanto estrategia con plan como atajo legítimo a TDD. La tabla actual carece de una referencia histórica legible por el CLI. Ejecutar CMD-R16, CMD-R19.
- [ ] **Cambio** Publicar la capacidad solo tras existir una versión certificable del CLI con cycle. Actualizar cli-certification.json con el par de versión y SHA reales y el digest observado. Validar con scripts/cli-certification.mjs. Ajustar el mínimo de compatibilidad de awm-registry.json a la primera versión que soporte el protocolo. Compartir preflight estático sin sensores y solicitar recarga verificable al cambiar contratos. Invocar open una vez, conservar runId y reanudar con resume. Insertar bloques de flujo y relacionar las tablas reales con IDs, aristas y condiciones de ambas variantes. Mantener la exploración por voz y la aprobación del dueño.
- [ ] **GREEN** Repetir CMD-R16, CMD-R19 y contrastar los resultados de la matriz. Registrar el cambio en un commit de alcance R1.

#### Edge cases

Fallar el contrato si se borra una arista, se añade una fase a las instrucciones sin actualizar índice o se fuerza un plan en la vía TDD. Probar condición desconocida y excepción local. Ninguna de las ramas agrega agentes ni un control de paso por observabilidad.

**B1, B2 y B4.** Comprobar el recibo del arranque del host por la vía directa y la orquestada. Un inicio anterior al cambio o un mensaje del agente no acreditan la recarga. Anunciar la capacidad quality-evidence/v1 solo en la entrega compatible completa. Si el CLI es anterior, rechazar la pareja incompatible antes de despachar. `cycle open --flow <id>` devuelve runId en el checkout principal. Tras crear o seleccionar el destino, `cycle bind --run <id> --worktree <ruta>` transfiere la reserva del directorio Git común antes de `cycle resume --run <id>`. El origen no versiona una segunda copia.

**B5 e I2.** Ejecutar `cycle policy propose` para el registry antes de QA. Solo el propietario aprueba el contenido una vez por repositorio, tras lo cual el CLI crea la política con `cycle policy accept`. Declarar localmente los skills ejecutables como técnicos. Sin aprobación, cero guías permitidas. En r19 contrastar las dos ramas de corrección y un diagnóstico sin cambio. Mantener la obligación TDD si se omite por error el plan requerido.

#### Evidence

Fuentes SRC-R1, SRC-START, SRC-BIND. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| ENT-01 | `role voice` · CMD-R16 | Entrada por voz conserva alternativas y aprobación humana antes de ejecutar. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.ok(flow.steps.some(s => s.id === "brainstorming"))
assert.equal(directTdd.requiresPlan, false)
assert.equal(plannedFix.expected.includes("tdd"), true)
assert.equal(directTdd.expected.includes("tdd"), true)
assert.equal(diagnosisOnly.expected.includes("tdd"), false)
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

**B4.** Si R1 confirma la pareja v1, el escritor emite `<!-- AWM:PROTOCOL quality-evidence/v1 -->` antes de fijar el digest del plan nuevo. No editar uno admitido para etiquetarlo. En ese caso conserva la procedencia de la reserva de S11. Una copia del comentario sin custodia no certifica nada.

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

Asignar un alcance distinto a cada rol a través de una sola cápsula canónica. S5, S6 y S8 proporcionan hechos reutilizables. S9 sella el resultado final después del retiro autorizado.

**Responsabilidad** EJE-03, EJE-04, EJE-07, QA-01, QA-02, QA-03, VAL-10, PEN-03.

**EJE-07 · frecuencia de la suite completa (enmienda 25-12).** En `implementer-prompt.md` y `review-cycle-v1.md` pedir, al implementar y en cada ronda de corrección, las pruebas declaradas del slice, las afectadas y `awm sensors run --slice`; no la suite completa. En `post-implementation-qa` pedirla una vez sobre el candidato que se va a sellar y repetirla solo si ese candidato cambia. Un cambio en código compartido entre slices la adelanta y el informe nombra la causa. Las plantillas de revisor no la piden por defecto; el revisor que la ejecute dice por qué. Es una regla de instrucciones: el CLI no la impone.

**Archivos** `skills/{subagent-driven-development,executing-plans,test-driven-development,requesting-code-review,post-implementation-qa}/SKILL.md`, `skills/subagent-driven-development/{implementer-prompt,spec-reviewer-prompt,code-quality-reviewer-prompt}.md`, `skills/subagent-driven-development/references/review-cycle-v1.md`, `skills/requesting-code-review/code-reviewer.md`, `skills/post-implementation-qa/deep-review-prompt.md`, `tests/{r2a-review-cycle-contract,r13-role-evidence-capsule-contract,r15-compact-slices-contract,r16-compact-only-contract,r20-slice-cost-control-contract}.test.mjs`, `skills/finishing-a-development-branch/SKILL.md`, `tests/r16-compact-only-cli-acceptance.mjs`, `tests/installed-admission-acceptance.mjs`, `.github/workflows/validate.yml`.

#### Implementation

- [ ] **RED** En r2a y r13 omitir un revisor, entregar evidencia de otra versión y confundir el informe del implementador con aceptación. Incluir tres casos independientes de integración, seguridad y comportamiento erróneo exigido por el propio plan. Ejecutar CMD-R2A, CMD-R13, CMD-R20, CMD-R15, CMD-R16 y CMD-INSTALLED, incluyendo el negativo de hook sin resultado.
- [ ] **Cambio** Consumir cycle capsule con ID y rol, conservar el orden de Evidence Capsule v1 y los perfiles de modelo actuales. En review-cycle-v1 exigir tanto coincidencia como éxito y mantener las solicitudes de fuentes de Evidence Capsule v1. Verificar RED causal y GREEN. Exigir dos revisores distintos tras implementar. Identificar el productor vigente antes de repetir y acotar la revisión posterior a la corrección. Asignar compatibilidad, integración y rendimiento pertinente a la revisión general, fidelidad a Track A y robustez y seguridad, lógica, pruebas y diseño visual aplicable a Track B. Emitir el evento de inicio y terminación incluso sin hallazgos. Sellar solo tras reconciliar correcciones y resultados.
- [ ] **GREEN** Ejecutar CMD-R2A, CMD-R13, CMD-R20, CMD-R15, CMD-R16 y CMD-INSTALLED con la pareja certificada. En R3 se exige el caso de revisión, limpieza y sello. R4 añade los pasos posteriores. Registrar el commit R3.

#### Edge cases

Usar las mismas entradas sintéticas en Codex, Claude Code y Cursor. Comprobar identidad y alcance de los mensajes entregados, sin afirmar que un modelo real encontró el defecto. Los tres casos deben impedir aceptar un dictamen incompleto. Fallo del entorno no acredita RED. Un hallazgo ajeno a la lente se comunica sin silenciarlo.

**B3 · contrato de los prompts.** En `references/review-cycle-v1.md` definir la reserva y el bloque terminal siguientes. Los orquestadores `subagent-driven-development` y `executing-plans` conservan en la primera línea del encargo `AWM-DISPATCH/1 <dispatchId>` emitida por el CLI. Exigir en `spec-reviewer-prompt.md`, `code-quality-reviewer-prompt.md`, `requesting-code-review/code-reviewer.md`, `post-implementation-qa/SKILL.md` y `deep-review-prompt.md` que cada revisor termine con una sola línea de este formato, también cuando use Handback.

**B3 · alcance de la reserva (auditoría 3, 26-12).** La revisión de QA que cubre una pista sobre toda la rama se reserva con `--phase qa --scope branch`. Ningún otro alcance la acredita: el sello responde `verdicts-missing`. Las revisiones de un slice usan el id del slice como alcance. Las reservas de QA que nombran un plan con `--plan` deben nombrar el mismo, y el sello lo usa aunque se omita el argumento.

```text
AWM-VERDICT/1 {"dispatchId":"4aea672b-b36a-40fc-9c95-9af44685a201","result":"clean","findingIds":[]}
```

Aplicar el bloque solo en revisión nativa con reserva v1. En `review-cycle-v1.md` y los consumidores separar esa línea en memoria antes de interpretar el formato compacto o el JSON de QA. Adaptar las instrucciones de salida exclusiva de las plantillas y conservar el formato anterior fuera de v1. `NEEDS_CONTEXT` mantiene tres líneas y deja la obligación pendiente. Un cuerpo con `issues` y un bloque `clean` se rechazan. Conservar observaciones menores admisibles en el informe y el ledger. Referenciar solo correcciones requeridas por el ID del informe o, si no tiene, `F1`, `F2` por orden en el despacho. Probar compatibilidad, contradicción y contexto insuficiente en r2a y r13.

Sustituir el ejemplo por el UUID v4 reservado. Máximo 4096 bytes UTF-8, tres claves únicas exactas, `clean` sin hallazgos, `changes-requested` con referencias o `interrupted` sin aprobación. Hasta 32 IDs distintos de la revisión, de 1–96 caracteres `[A-Za-z0-9._:-]`. El implementador no emite este bloque. Los prompts no escriben recibos ni declaran identidades o garantías. Solo el controlador de S5 escribe `.awm/evidence/cycles/<runId>/verdicts/<dispatchId>.json` tras correlacionar hijo, despacho, ronda, rol, candidato y resultado. En r2a y r13 quitar el bloque de cada plantilla por turno y sustituir el UUID para demostrar que se detecta la pérdida del contrato.

**B3 · recorrido instalado.** En CMD-INSTALLED entregar el encargo de la plantilla instalada a un trabajador de prueba sin journal, política de modelos ni prefijo `awm-`. Con reservas independientes probar un retorno válido, ausencia de dictamen, otro despacho e identidad del implementador. Solo el primero satisface la obligación. Ejecutar los comandos instalados desde el checkout original tras bind, sin `--cwd`. Comprobar los recibos en el worktree con el consumidor real, sin inyectarlos. Alcanzar el sello con todas las revisiones válidas.

- **Claude Code.** Pasar `SubagentStart` y `SubagentStop.last_assistant_message` por stdin de `awm model-policy hook-event`. Con el encargo inicial verificado y el final todavía ausente del transcript, acreditar el mensaje del hook. Con un final contradictorio, rechazar. Probar también `PostToolUse` de `SubagentHandback` con `tool_input.message` y su fin.
- **Cursor IDE.** Entregar al comando instalado `awm hooks cursor-subagent-stop` un evento `subagentStop` con `status=completed`. En el encargo delegado del implementador conservar también `AWM-DISPATCH/1 <dispatchId>` para identificarlo sin pedirle dictamen. Vincular `task`, conversación y encargo inicial al transcript individual de `agent_transcript_path`. Con `summary` abreviado y bloque final válido del hijo, acreditar. Con resumen favorable pero sin respuesta final literal, no aprobar. El adaptador CLI gestiona la entrada directamente. No requiere un script nuevo del registry ni el SDK. No declarar compatibilidad del IDE con la sola fixture.
- **Codex.** Exigir mensaje final del turno del hijo correlacionado por App Server. `SubagentStop` sin el encargo asociado no prueba el despacho.

Comprobar cero redespachos por retrasos del transcript. Si no hay identidad o retorno verificables, informar del límite al propietario. La presencia o declaración sin dictamen no satisface una revisión exigida ni permite cerrar por `not_certified`.

**I5.** La revisión general cubre integración y rendimiento pertinente. En r2a introducir un recorrido en el que dos slices disparan la misma consulta costosa por elemento. Comprobar que el caso exige evidencia de conteo antes de darlo por resuelto.

**B5 y B8.** Eliminar el retiro tardío de finishing. Evaluar fidelidad visual, obtener la decisión de integración y el permiso de retiro antes del sello. Retirar solo HTML y PNG de pantallas completed autorizadas en `.stitch/designs/` y conservar las pendientes. Si no hay autorización conservar los pares. Comprobar el diff de limpieza y renovar las comprobaciones afectadas sobre Q antes de `cycle seal`. En CMD-INSTALLED cambiar el orden para dejar un borrado tardío y comprobar que se detecta divergencia. Montar la aceptación instalada en CI según el contrato anterior.

#### Evidence

Fuentes SRC-R3, SRC-INSTALLED, SRC-CI, SRC-STITCH. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| EJE-03 | `causal red` · CMD-R20 | Fallo de instalación no cuenta como RED de comportamiento. |
| EJE-04 | `review order` · CMD-R2A y CMD-INSTALLED | No aceptar dictámenes del implementador ni calidad antes de especificación. |
| EJE-07 | `full suite once` · CMD-R2A | Un encargo de implementación o corrección que pida la suite completa rompe la prueba; el recorrido de QA sin ella sobre el candidato también. |
| QA-01 | `integration review` · CMD-R2A | Examinar integración y rendimiento pertinente. Exigir una medición de la repetición costosa entre slices. |
| QA-02 | `fidelity matrix` · CMD-R13 | Track A recibe todos los IDs y detecta requisito sin verificación y trabajo extra. |
| QA-03 | `lens independence` · CMD-R2A | Se conservan robustez y seguridad en todos los casos y visual solo con evidencia aplicable. |
| VAL-10 | `provider parity` · CMD-R13, CMD-R15, CMD-R16 y CMD-INSTALLED | Separar pruebas de contrato de proveedores y recorrido efectivo con CLI certificado, sin atribuir sesiones pagadas. |
| PEN-03 | `review policy` · CMD-R2A | Comparar perfiles y cardinalidad con el contrato actual. No retirar revisores. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.equal(new Set([implementer, spec, quality]).size, 3)
assert.deepEqual(order, ["implementation", "specification", "code-quality"])
assert.equal(hookWithoutResult.canSeal, false)
assert.equal(stitch.retiredBeforeSeal, true)
assert.equal(stitch.pendingPreserved, true)
```

#### Fallback

`full-context` · Afecta los roles de ejecución inline, delegada y QA global. Revisar también el contrato de evidencia y reintento. Aplicar el protocolo común de enmienda y revisión.

<a id="slice-r4"></a>
### Slice R4: Documentación, retro y cierre sin recertificación

#### Surfaces

Las tres fases y la referencia transversal comparten la misma frontera de QA. Solo pueden activarse juntas con S9 a S11.

**Responsabilidad** DOC-01, DOC-02, RET-05.

**Archivos** `skills/{post-implementation-docs,harness-retro,finishing-a-development-branch,verification-before-completion,development-process}/SKILL.md`, `skills/writing-plans/references/compact-admission-v1.md`, `tests/installed-admission-acceptance.mjs`, `tests/{r3-retro-contract,r8-sensor-gate-contract,r10-documentation-phase-contract,r15-compact-slices-contract,r16-compact-only-contract,r17-change-record-skills-contract,r18-sensor-execution-optimization-contract,r20-slice-cost-control-contract}.test.mjs`, `.github/workflows/validate.yml`, `tests/r16-compact-only-cli-acceptance.mjs`.

#### Implementation

- [ ] **RED** Extender CMD-INSTALLED tras el sello de R3. Repetir con CMD-R15 y CMD-R16 los negativos de `portability`. Contar admisiones empíricas y procesos de la transición de retro a cierre. La secuencia antigua falla por una petición posterior a QA. CMD-R17 y CMD-R18 comprueban únicamente contratos escritos.
- [ ] **Cambio** Actualizar las instrucciones que ordenan nuevas pruebas o sensores tras QA, incluso por admisión, hooks y comprobación previa a completar. Eliminar órdenes alternativas fuera de la referencia canónica y cubrirlas con los contratos de sección. Mantener admisión estricta antes de QA. En docs reutilizar inventario y pruebas del mismo binario. Para aprendizajes usar solo cycle apply y finish, sin crear una regla automática. Delegar marcadores y archivo al CLI. Conservar verificación de Change Record, preparación de PR y limpieza. Revisar los asserts previos sección por sección y adaptar el caso instalado de admisión. Mantener en CI el conjunto r3, r8 y r10 además de los comandos declarados.
- [ ] **GREEN** Ejecutar CMD-R17, CMD-R18, CMD-R15, CMD-R16, CMD-R20 y CMD-INSTALLED. Exigir ejecución positiva antes de QA y cero solicitudes empíricas y procesos después. Confirmar que la mutación de B8 vuelve rojo el caso y que restaurar lo corrige. Registrar el commit R4.

#### Edge cases

Comprobar que una regla que trata SKILL.md como técnico solo afecta al repo que la declara. Un cambio técnico detiene la entrega sin relanzar sensores. El archivo vacío genera aviso y permite finalizar la retro. Un fallo operativo de archivo impide el marcador. Sin documentos afectados no crear páginas de relleno.

**B4, B5 y B6.** Probar la matriz de S11. Ambos antiguos conservan la vía anterior. CLI nuevo con registry anterior sigue en modo histórico. CLI anterior con registry nuevo rechaza incompatibilidad. Ambos nuevos fijan la generación v1 al abrir y la verifican al reanudar. Probar reanudación tras reversión sin aceptar un protocolo distinto. Verificar el cierre con política y sin ella. Sin política el agente no puede inferir permisos de guía o aprendizaje. El CLI inserta marcadores y archiva el ledger operativo. `cycle apply --phase record` acepta solo campos narrativos para el archivo correspondiente. Confirmar que H ya contiene la auditoría antes de change new y que el commit final solo agrega el registro. Sin entrega integrada no retirar pantallas. Para opt-out y native-gate mostrar not_certified y omitir el registro certificado sin ocultar su ausencia. Mantener las pruebas R8 de validate y auto-tag.

**B7 y B8.** En el CLI instalado disparar el hook real sobre la edición documental autorizada. Recorrer docs, retro y cierre incluyendo el camino con journal y el nativo. Introducir en la copia instalada el control empírico eliminado y verificar que falla por el motivo indicado, no por falta de herramientas. La sugerencia de regla en retro no crea código.

#### Evidence

Fuentes SRC-R4, SRC-INSTALLED, SRC-CI, SRC-STITCH. Ejecutar los scripts del manifiesto desde la raíz del registry.


| ID | Caso a añadir o reforzar | Resultado que debe distinguir |
|---|---|---|
| DOC-01 | `docs reuse` · CMD-INSTALLED | Con y sin autorización, solo se escriben guías permitidas y se conserva la evidencia del mismo binario. |
| DOC-02 | `no docs sensors` · CMD-INSTALLED | El recorrido instalado no lanza sensores ni peticiones empíricas tras QA. |
| RET-05 | `learning only` · CMD-R15, CMD-R16 y CMD-INSTALLED | Una sugerencia no crea configuración, código ni prueba. La aceptación del cierre es obligatoria en `portability` aunque funcione el job consultivo. |

Aserciones del caso con las observaciones de la fixture anterior.

```js
assert.equal(afterQa.sensorProcesses, 0)
assert.equal(afterQa.testProcesses, 0)
assert.equal(afterQa.ruleFilesCreated, 0)
assert.equal(beforeQa.sensorProcesses > 0, true)
assert.equal(afterQa.empiricalRequests, 0)
assert.equal(mutatedRetro.failure, "unexpected-post-qa-verification")
```

#### Fallback

`full-context` · El contrato de admisión lo comparten todas las skills. Ante incompatibilidad volver a S9 y comprobar la instalación mixta antes de activar. Aplicar el protocolo común de enmienda y revisión.
