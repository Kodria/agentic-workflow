# AWM #267 · CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` or `executing-plans` after approval.

**Goal:** Desbloquear registries grandes y admitir planes externos trazables sin trabajo duplicado.

**Architecture:** Separar el tope de tags. Conservar una versión externa aprobada en el estado privado del ciclo y reutilizar el control de calidad vigente.

**Tech Stack:** TypeScript, Node.js, Jest, Git.

**Change Record:** `awm-efficiency-cli`

**Criterios de aceptación:**
- Consultar un registry con más de 64 KiB de tags válidos → actualidad correcta sin reintento por tamaño.
- Usar el mismo plan compatible en dos raíces → cada una acredita su propia entrega sin versionar el plan.

**Modo de ejecución:** interactivo

**Modo de despacho:** proveedor-nativo

**Estado** · Borrador para revisión. No ejecutar hasta la aprobación del propietario. [Alcance acordado](https://github.com/Kodria/agentic-workflow/issues/267) · [Diseño de este repositorio](./2026-12-30-issue-267-cli-design.md).

**Ciclo local de planificación** · `a16c3d6c-5591-42f4-b88d-137a92cb78c8`. Conservar el checkout ligado para retomarlo. Un clon distinto debe establecer su propia custodia.

**Secuencia** · C1 y C2 en el CLI, después R1 y R2 en el registry. Una entrega coordinada, sin despliegues por slice. Cada manifiesto se valida en su raíz. La tabla de cobertura coincide con las líneas Prueba de cada slice.

<!-- AWM:PROTOCOL quality-evidence/v1 -->
<!-- AWM:AUTHORING v1 -->
<!-- AWM:COMPACT-SLICES:START v1 -->
{"schema":"compact-slices/v1","planId":"issue-267-cli","requirements":["RF-1.1","RF-1.2","RF-3.1","RF-3.2","RF-3.3"],"sources":[{"id":"SRC-C1","path":"docs/plans/2026-12-30-issue-267-cli-design.md","locator":"## Consulta de versiones","fact":"Solo la consulta remota de tags necesita más de 64 KiB. Un desborde conserva el estado unverifiable con causa de tamaño."},{"id":"SRC-C2","path":"docs/plans/2026-12-30-issue-267-cli-design.md","locator":"## Plan externo y versión aprobada","fact":"La identidad aprobada pertenece al ciclo y se conserva al admitir, revisar y sellar. El documento externo no recibe marcas."}],"commands":[{"id":"CMD-C1","program":"npm","args":["--prefix","cli","test","--","core/currentness/check.test.ts"],"covers":["RF-1.1","RF-1.2"]},{"id":"CMD-C2","program":"npm","args":["--prefix","cli","test","--","external-plan.test.ts","store-seal.test.ts","store-retro.test.ts"],"covers":["RF-3.1","RF-3.2","RF-3.3"]}],"slices":[{"id":"C1","title":"Límite específico de tags del registry","requirements":["RF-1.1","RF-1.2"],"dependsOn":[],"sectionAnchor":"slice-c1","sources":["SRC-C1"],"redCommands":["CMD-C1"],"greenCommands":["CMD-C1"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["selection-uncertain"]},{"id":"C2","title":"Vinculación del plan externo hasta el cierre","requirements":["RF-3.1","RF-3.2","RF-3.3"],"dependsOn":["C1"],"sectionAnchor":"slice-c2","sources":["SRC-C2"],"redCommands":["CMD-C2"],"greenCommands":["CMD-C2"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}],"closureCommands":["CMD-C1","CMD-C2"]}
<!-- AWM:COMPACT-SLICES:END v1 -->

<a id="slice-c1"></a>
### Slice C1: Límite específico de tags del registry
#### Surfaces
RF-1.1, RF-1.2. El transporte y el parser interpretan la misma salida. Limitar la modificación a `cli/src/core/currentness/check.ts` y `cli/tests/core/currentness/check.test.ts`.

Impacto | límites internos del transporte de tags y su análisis sin alterar el formato de respuesta | interno | interno

#### Implementation
- [ ] En la suite existente añadir un `GitTransport` que capture opciones por argv, devuelva 764 tags y complete hasta 93.260 bytes con líneas auxiliares válidas. Colocar la versión ganadora al final. Ejecutar CMD-C1 en RED sobre el límite de salida y el resultado.
- [ ] Separar la constante de tags de 1.048.576 bytes. Aplicarla en `ls-remote --tags` y en el control del texto recibido. En `registryComponent` devolver el fallo de tamaño antes de analizar una salida excesiva. Mantener los límites menores y el timeout existentes.
- [ ] Volver a ejecutar CMD-C1 en GREEN con SHA coincidente y una versión local anterior. Verificar que no aumentó el número de consultas ni se llamó al remoto real.

#### Edge cases
Probar el límite exacto y un byte más, anotadas con referencia pelada, error de buffer de stdout, stderr o red, misma versión con SHA distinto y respuesta npm mayor a 64 KiB. No inferir éxito de datos parciales ni interpolar secretos.

#### Evidence
Prueba | RF-1.1 | la etiqueta estable final tras 64 KiB no se detecta o sale una segunda consulta | CMD-C1
Prueba | RF-1.2 | un exceso devuelve error de acceso, permite datos parciales o amplía también el límite de npm | CMD-C1

Fuente SRC-C1. Comparar el tope efectivo de los cuatro comandos Git y la causa observable, además del estado. Conservar dictámenes independientes de especificación y calidad sobre la versión vigente.

#### Fallback
Si se requiere modificar el esquema público de actualidad, detener C1 y enmendar el contrato antes de ampliar el contexto y revalidar.

<a id="slice-c2"></a>
### Slice C2: Vinculación del plan externo hasta el cierre
#### Surfaces
RF-3.1, RF-3.2, RF-3.3. Una sola identidad atraviesa la entrada, las reservas y el sello. Una integración parcial dejaría un plan admitido imposible de entregar. Crear `cli/src/core/evidence/external-plan.ts` y `cli/tests/core/evidence/external-plan.test.ts`. Las rutas que siguen parten de `cli/src/` salvo indicación expresa.

Impacto | la procedencia del plan cruza admisión y fases de calidad | awm cycle import-plan y vinculación del plan externo | CLI, journal, agentes y registry base

#### Implementation
- [ ] Construir dos checkouts temporales con las mismas fuentes válidas, una fuente Markdown externa y dos ciclos distintos. Reutilizar fixtures de `store-seal.test.ts` y `store-retro.test.ts`. CMD-C2 debe fallar inicialmente al intentar importar y reservar el plan externo. Aislar HOME y AWM_HOME. Compilar el CLI de la rama para las pruebas de comandos.
- [ ] Registrar la operación propuesta en `commands/cycle/index.ts`. Validar opciones ausentes, tokens que empiezan con doble guion, alias y digest. En el módulo nuevo usar `core/plan/validate.ts`, `core/plan/identity.ts`, `core/audit/store.ts` y `cycleDir` de `core/evidence/approval-record.ts`. Aplicar el orden de publicación y recuperación del diseño. Rechazar un plan ambiguo antes de los sensores.
- [ ] Unificar la resolución en `commands/plan/index.ts`, `core/admission/registry-contracts.ts` y `core/evidence/capsule-plan.ts`. Validar la ruta reservada mediante la ficha antes de `validatePlanSnapshot`. Conservar local el resto del validador. Hacer que `commands/watch/init.ts` y `commands/watch/supervisor.ts` conserven la identidad al reanudar un journal. Mantener los controles v1/v2, fuente y orden.
- [ ] En `core/audit/schema.ts` y `core/audit/custody.ts` limitar el evento externo al alias validado, runId actual y digest del vínculo administrado. En `core/evidence/dispatch-store.ts`, `capsule.ts` y `approval.ts` usar la misma identidad en `reservedPlan`, `capsulePlanRefusal` y `planFor`. Contrastar la versión contra las reservas y la autoridad del journal incluso sin opción explícita. No generalizar `isRegularFileInside` a rutas externas.
- [ ] En `core/evidence/approval-record.ts` incluir el vínculo externo en la aprobación y validar su forma al leer. Ajustar `approval.ts`, `phase-state.ts`, `delivery.ts`, `post-qa.ts`, `finish.ts` y `core/ledger/retro.ts` para identificar avances externos por sello local. Mantener las marcas Git locales y el control de cambios técnicos. Describir la interfaz y la recuperación en `docs/cli-reference.md`.
- [ ] Compilar con `npm --prefix cli run build`. Ejecutar CMD-C2 en GREEN y verificar los dos recorridos en repositorios temporales. La instrumentación del fixture cuenta procesos. Evitar repetir la suite de producto para probar el flujo.

#### Edge cases
Cubrir UTF-8 inválido, 1 MiB + 1 byte, ruta ascendente en sources, enlaces, coincidencia de alias con distinta versión, copia alterada, importación repetida, otro runId, omisión del plan, auditoría perdida, journal contradictorio y reapertura. Si existe una versión sellada y falta su material, detener la entrega sin ejecutar sensores. Comprobar rutas locales y depuración sin plan.

#### Evidence
Prueba | RF-3.1 | la segunda raíz exige versionar el Markdown, el origen cambia o se acepta una fuente fuera de la raíz | CMD-C2
Prueba | RF-3.2 | una reserva anterior permite sellar la versión modificada o una ficha ajena sustituye al plan vinculado | CMD-C2
Prueba | RF-3.3 | cerrar requiere una marca en el original, repite sensores o deja de exigir las marcas de un plan local | CMD-C2

Fuente SRC-C2. Registrar por ciclo las huellas y el resultado de admisión, reservas, sello, docs, retro y cierre. Verificar archivos versionados, cero procesos posteriores y niveles de evidencia existentes. En la ejecución real mantener admisión inicial y QA final desde la raíz. Los comandos de cierre del manifiesto se satisfacen antes del sello. Conservar dictámenes independientes de especificación y calidad sobre la versión vigente.

#### Fallback
Por el contrato público leer el diseño completo y las rutas de custodia mencionadas. Ante una incompatibilidad, mantener locales operativos, suspender solo la ruta externa, enmendar el plan y revalidar. No publicar el registry dependiente hasta verificar la versión del CLI.
