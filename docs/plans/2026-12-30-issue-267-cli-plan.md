# AWM #267 · CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` or `executing-plans` after approval.

**Goal:** Desbloquear registries grandes y admitir planes externos trazables sin trabajo duplicado.

**Architecture:** Separar el tope de tags. Conservar una versión externa aprobada en el estado privado del ciclo y reutilizar el control de calidad vigente.

**Tech Stack:** TypeScript, Node.js, Jest, Git.

**Change Record:** `awm-efficiency-cli`

**Criterios de aceptación:**
- Consultar un registry con más de 64 KiB de tags válidos → actualidad correcta sin reintento por tamaño.
- Importar el mismo paquete desde un tercer repositorio a dos raíces sin el diseño → ambas reciben las cláusulas pertinentes y sellan sin versionar los documentos.

**Modo de ejecución:** interactivo

**Modo de despacho:** proveedor-nativo

**Estado** · Borrador para revisión. No ejecutar hasta la aprobación del propietario. [Alcance acordado](https://github.com/Kodria/agentic-workflow/issues/267) · [Diseño de este repositorio](./2026-12-30-issue-267-cli-design.md).

**Ciclo local de planificación** · `a16c3d6c-5591-42f4-b88d-137a92cb78c8`. Conservar el checkout ligado para retomarlo. Un clon distinto debe establecer su propia custodia.

**Secuencia** · C1 y C2 en el CLI, después R1 y R2 en el registry. Una entrega coordinada, sin despliegues por slice. Cada manifiesto se valida en su raíz. La tabla de cobertura coincide con las líneas Prueba de cada slice.

<!-- AWM:PROTOCOL quality-evidence/v1 -->
<!-- AWM:AUTHORING v1 -->
<!-- AWM:COMPACT-SLICES:START v1 -->
{"schema":"compact-slices/v1","planId":"issue-267-cli","requirements":["RF-1.1","RF-1.2","RF-3.1","RF-3.2","RF-3.3"],"sources":[{"id":"SRC-C1","path":"docs/plans/2026-12-30-issue-267-cli-design.md","locator":"## Consulta de versiones","fact":"Solo la consulta remota de tags necesita más de 64 KiB. Un desborde conserva el estado unverifiable con causa de tamaño."},{"id":"SRC-C2","path":"docs/plans/2026-12-30-issue-267-cli-design.md","locator":"## Plan externo y versión aprobada","fact":"Las cláusulas se obtienen del paquete aprobado. El sello determina el avance externo y el registro omite rutas privadas."}],"commands":[{"id":"CMD-C1","program":"npm","args":["--prefix","cli","test","--","core/currentness/check.test.ts"],"covers":["RF-1.1","RF-1.2"]},{"id":"CMD-C2A","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/evidence/external-plan.test.ts","tests/core/evidence/managed-codex.test.ts"],"covers":["RF-3.1","RF-3.2"]},{"id":"CMD-C2B","program":"npm","args":["--prefix","cli","test","--","--runTestsByPath","tests/core/evidence/external-lifecycle.test.ts","tests/core/evidence/store-seal.test.ts","tests/core/evidence/store-retro.test.ts","tests/commands/change/validate-after-seal.test.ts"],"covers":["RF-3.3"]}],"slices":[{"id":"C1","title":"Límite específico de tags del registry","requirements":["RF-1.1","RF-1.2"],"dependsOn":[],"sectionAnchor":"slice-c1","sources":["SRC-C1"],"redCommands":["CMD-C1"],"greenCommands":["CMD-C1"],"reviewEvidence":["specification","code-quality"],"risk":"bounded","fallback":["selection-uncertain"]},{"id":"C2","title":"Vinculación del plan externo hasta el cierre","requirements":["RF-3.1","RF-3.2","RF-3.3"],"dependsOn":["C1"],"sectionAnchor":"slice-c2","sources":["SRC-C2"],"redCommands":["CMD-C2A","CMD-C2B"],"greenCommands":["CMD-C2A","CMD-C2B"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}],"closureCommands":["CMD-C1","CMD-C2A","CMD-C2B"]}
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
RF-3.1, RF-3.2 y RF-3.3. Dos pasos verificables dentro de C2 mantienen un único responsable del vínculo y una sola revisión por rol del conjunto. El primero entrega importación, admisión y cápsulas. El segundo conecta ese mismo vínculo con sello, consulta, captura y cierre. No publicar una parte aislada. Las rutas de código son relativas a `cli/src/`, las de pruebas a `cli/tests/`. Todos los comandos del manifiesto se invocan desde la raíz del repositorio.

- Entrada y custodia en `commands/cycle/index.ts`, nuevo `core/evidence/external-plan.ts`, `core/plan/validate.ts`, `core/plan/identity.ts`, `core/audit/schema.ts`, `core/audit/custody.ts` y `core/evidence/approval-record.ts`. Reutilizar `core/audit/store.ts`.
- Admisión en `commands/plan/index.ts`, `core/admission/registry-contracts.ts`, `commands/watch/init.ts` y `commands/watch/supervisor.ts`. Revisión en `core/evidence/` sobre `dispatch-store.ts`, `dispatch-record.ts`, `verdict-receipt.ts`, `capsule-plan.ts`, `capsule.ts`, `capsule-fields.ts`, `capsule-paths.ts` y `capsule-retrieval.ts`.
- Verificar los consumidores de `validatePlanFile` en `core/evidence/managed-codex.ts`, `commands/watch/index.ts` y `commands/watch/admission-recovery.ts`. Con la resolución centralizada no requieren lectores propios. Ampliar `core/evidence/managed-codex.test.ts` con el doble de prueba existente.
- Sello y lectura en `commands/cycle/index.ts`, `commands/cycle/quality.ts`, `core/evidence/approval.ts`, `approval-record.ts`, `phase-state.ts`, `delivery.ts`, `post-qa.ts` y `finish.ts` del mismo directorio. Consumidores en `core/ledger/retro.ts`, `commands/evidence/index.ts` y `commands/change/index.ts`. Documentar ambos modos en `docs/cli-reference.md` desde la raíz.

Impacto | procedencia y ciclo de vida atraviesan admisión y cierre | awm cycle import-plan, cycle resume --status-only, evidence capture y enlaces de change new | CLI, controladores y registry base

#### Implementation
- [ ] **Paso A, RED.** Crear `core/evidence/external-plan.test.ts`. Preparar un repositorio documental con plan y diseño que declara la cláusula y dos repositorios de código sin esos ficheros. Aislar HOME y AWM_HOME. Usar locators, contexto y comandos locales válidos. Cubrir una cláusula completa en un slice `bounded`, otro slice `full-context` y un tercero con mención fuera de la cláusula que fuerce `partial`. Repetir los casos sin archivo local y con homónimo de contenido diferente que conserve el mismo locator. Ejecutar CMD-C2A en RED. La prueba debe fallar también si las cláusulas son correctas pero el rol recibe la ruta lógica.
- [ ] Implementar la vista previa y la importación de SRC-C2. Validar el paquete y su correspondencia exacta con el manifiesto sin resolver los documentos contra el checkout en preview. En la raíz vinculada validar el resto de fuentes y comandos. Proteger la ficha, el texto y los blobs bajo el bloqueo de la corrida. Usar el SHA-256 hexadecimal sin prefijo como nombre del blob en escritura, lectura y referencias. Publicar la ficha al final y vincular el evento de auditoría sin convertirlo en autoridad.
- [ ] Centralizar en `validatePlanFile` el reconocimiento de la ruta reservada del ciclo. Pasar el mismo resolvedor verificado a `validatePlanSnapshot`, `consumedRegistryContracts`, refresco, journal, `reservedPlan`, `capsulePlanRefusal`, `clausesOf` y las lecturas por rol. Incluir el digest del conjunto en la identidad externa usada por reservas, entregas y dictámenes. Conservar el formato local previo. Verificar que la cápsula del implementador contiene la cláusula correcta en modo selectivo, sin añadir el documento completo. Simular el cambio del diseño después de reservar y comprobar el rechazo al consumir el dictamen aunque el plan siga intacto. Mantener la comprobación de identidad en los consumidores que vuelven a validar desde archivo.
- [ ] En `capsule-plan.ts` separar la clave lógica de la ruta que `sourceLine` y `clausesOf` entregan al rol. Aplicar SRC-C2 en `referenceLines` de `capsule-fields.ts` (inicial, ampliación y `partialIn`) y en `retrieve` y `recall` de `capsule-retrieval.ts`. En `roleAccess` de `capsule-paths.ts` aplicar `isPlanFile` al nombre lógico y a los bytes externos verificados antes de conceder acceso a `code-quality`, incluso fuera de `docs/plans/`. No añadir excepciones generales a la denegación del estado local.
- [ ] **Paso A, GREEN.** Con CMD-C2A abrir desde cada raíz todas las referencias externas emitidas, incluidas citas, avisos `partial` y las de `--retrieve SRC-1` y su historial. Comprobar ID, locator, ruta canónica de ese runId, archivo regular y SHA-256 de los bytes frente al original aprobado. Exigir el mismo resultado con y sin homónimo, sin ampliar el caso selectivo. En toda plataforma comprobar que el nombre del archivo guardado y el emitido coinciden con el SHA-256 independiente del original en formato `^[0-9a-f]{64}$`. Un nombre con `sha256:` debe fallar también en Linux. Comprobar `denied` al pedir la ruta privada directamente y el rechazo por rol sin revelar la ruta. Corromper o retirar la copia y exigir que no haya respuesta resuelta. En la prueba administrada de Codex, entregar un plan externo v1 al revisor de especificación simulado y comprobar que puede leer el diseño correcto desde la referencia del prompt, sin red ni modelo real.
- [ ] **Permisos en CMD-C2A.** Para `code-quality` declarar como fuente externa `docs/plans/design.md` con marcador de manifiesto de slices. Repetir con `docs/design.md`, sin homónimo y con un homónimo local ordinario. Exigir `readable: false`, ausencia de ruta, cláusulas y contenido en la cápsula, y `denied` al recuperar por ID. Invertir los contenidos en otro ciclo. Un diseño externo ordinario dentro del alcance sigue siendo legible aunque el homónimo local sea un plan. Conservar el rechazo por sufijo lógico `-plan.md` aunque el blob carezca de extensión.
- [ ] **Paso B, RED.** Crear `core/evidence/external-lifecycle.test.ts` reutilizando la preparación de A y las pruebas de sello y retro. Ampliar `commands/change/validate-after-seal.test.ts`. Ejecutar CMD-C2B. Exigir que ambas raíces sellen sin versionar fuentes y que otra sesión recupere la fase sin editar la instantánea. Instrumentar invocaciones de sensores y pruebas.
- [ ] En `planFor` conciliar el plan explícito, las reservas, el journal y la ficha aun sin `--plan`. Vincular el sello a la identidad completa. Mantener `contentAt` y las marcas Git para planes locales. Implementar el selector compartido de SRC-C2 y leerlo con `cycle resume --run RUN_ID --status-only` antes de cualquier efecto de reanudación. Guardar el progreso de docs y retro por sello, exigir el orden y hacer las repeticiones idempotentes. Reabrir invalida ese avance.
- [ ] Hacer que `planState` en `commands/evidence/index.ts` use ese selector para el plan externo y la proyección v1. Probar cada estado con un journal terminal compatible sin sobrescribir capturas previas, y comprobar el rechazo de un journal ajeno. Conservar la omisión sin journal. En `commands/change/index.ts` rechazar rutas privadas en `flagProblem` y comprobar que creación y refresh no fabriquen `links.plan` para el plan externo.
- [ ] Compilar el binario candidato con `npm --prefix cli run build` antes de toda comprobación que lo invoque. Ejecutar CMD-C2B en GREEN. Documentar cómo calcular la huella, importar, retomar y validar en otro clon. Mantener títulos documentales hasta implementar. En integración usar un commit efectivo `feat:` para publicar el CLI, previo a la certificación del registry.

#### Edge cases
Probar UTF-8 inválido, límites, opciones sin valor, documentos extra, escapes, duplicados, enlaces y fuente ausente con homónimo local. Alterar solo un byte del diseño, conservando el locator y el plan. El digest de preview debe cambiar y el vínculo previo debe rechazar la alteración antes de entregar, reanudar o sellar. Incluir otro runId, importación idéntica, journal contradictorio, estado perdido y reapertura. Las referencias del paquete no autorizan lecturas de estado privado por petición libre.

Para el cierre simular otra sesión tras cada hito. Esperar docs, retro, close y done, sin variar generación, eventos ni custodia por consultar. Verificar las marcas locales en el control de regresión y que la ruta sin plan siga disponible. En el origen exigir validación estricta con recibo. En el clon sin evidencia local exigir validación ordinaria correcta y rechazo estricto solo por recibo ausente. Restaurar el recibo auténtico en el entorno temporal y exigir éxito estricto. Mantener un control negativo de enlace privado y un positivo de plan local versionado. Aislar el caso de clon de otros cambios tardíos mediante el fixture de SRC-C2. Las comprobaciones de portabilidad y del recibo no autorizan omitir los controles de cambios posteriores.

#### Evidence
Prueba | RF-3.1 | el rol pierde la cláusula selectiva o recibe una ruta ausente o con huella ajena en la entrega inicial, full-context, partial o recuperación por ID | CMD-C2A
Prueba | RF-3.2 | la sustitución de un byte del documento conserva la autorización de una reserva o de un ciclo anterior | CMD-C2A
Prueba | RF-3.3 | la reanudación vuelve a QA, capture ignora los hitos, se lanza un sensor o el clon depende del plan privado | CMD-C2B

Fuente SRC-C2. Adjuntar el resultado de ambas raíces, las transiciones, la evidencia de cero procesos posteriores, los controles del clon y la prueba de rechazo al sellar con fuentes alteradas. Mantener los dictámenes independientes de especificación y calidad del slice completo. Los comandos de cierre forman parte de la verificación previa al sello.

#### Fallback
Si falta material o la identidad es ambigua, detener la ruta externa y recuperar la versión aprobada. No degradar al modo sin plan ni ejecutar sensores tras el sello. Ante un cambio del contrato público, ampliar al diseño completo, enmendar y revalidar ambas partes antes de publicar.
