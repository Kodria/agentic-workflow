# Codex dispatch #260 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task.

**Goal:** Recuperar el encargo original en Codex V2 y aceptar revisiones declaradas solo cuando falta captura, conservando las obligaciones de QA.

**Architecture:** Cruzar la llamada del padre con su actividad nativa en el adaptador. Mantener la liquidación de dictámenes compartida.

**Tech Stack:** TypeScript, Jest, Codex App Server.

**Change Record:** `codex-dispatch-recovery`

**Criterios de aceptación:**
- Dos hijos con la misma respuesta → solo se admite el destinatario de la reserva.
- Falta de vínculo → diagnóstico sin recibo.

**Modo de ejecución:** interactivo

**Modo de despacho:** proveedor-nativo

<!-- AWM:PROTOCOL quality-evidence/v1 -->
<!-- AWM:AUTHORING v1 -->
<!-- AWM:COMPACT-SLICES:START v1 -->
{"schema":"compact-slices/v1","planId":"codex-dispatch-recovery","requirements":["RF-1.1","RF-1.2","RF-1.3","RNF-1.1","RF-1.4","RF-2.1","RF-2.2","RF-2.3","RF-2.4"],"sources":[{"id":"SRC-DESIGN","path":"docs/plans/2026-12-29-codex-dispatch-design.md","locator":"## Contrato de acreditación","fact":"El encargo del padre, su inicio y el turno del hijo deben coincidir antes de acreditar."}],"commands":[{"id":"CMD-CODEX","program":"npm","args":["--prefix","cli","test","--","native-codex.test.ts"],"covers":["RF-1.1","RF-1.2","RF-1.3","RNF-1.1","RF-1.4"]},{"id":"CMD-CLOUD","program":"npm","args":["--prefix","cli","test","--","managed-codex.test.ts"],"covers":["RF-2.1","RF-2.2","RF-2.3","RF-2.4"]}],"slices":[{"id":"S1","title":"Enlace nativo de Codex","requirements":["RF-1.1","RF-1.2","RF-1.3","RNF-1.1","RF-1.4"],"dependsOn":[],"sectionAnchor":"slice-s1","sources":["SRC-DESIGN"],"redCommands":["CMD-CODEX"],"greenCommands":["CMD-CODEX"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]},{"id":"S2","title":"Revisión Codex gestionada","requirements":["RF-2.1","RF-2.2","RF-2.3","RF-2.4"],"dependsOn":["S1"],"sectionAnchor":"slice-s2","sources":["SRC-DESIGN"],"redCommands":["CMD-CLOUD"],"greenCommands":["CMD-CLOUD"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}],"closureCommands":["CMD-CODEX","CMD-CLOUD"]}
<!-- AWM:COMPACT-SLICES:END v1 -->
<a id="slice-s1"></a>
### Slice S1: Enlace nativo de Codex
#### Surfaces
RF-1.1, RF-1.2, RF-1.3, RNF-1.1 y RF-1.4 pertenecen a S1 porque procedencia, consumo y diagnóstico comparten la misma decisión de acreditación. En cli/src/core/model-policy/ tocar native-codex.ts, native-codex-rollout.ts y el lector nuevo codex-dispatch-link.ts. Ajustar cli/src/core/evidence/codex-verdict.ts y dispatch-record.ts. Probar en cli/tests/core/model-policy/native-codex.test.ts.
Impacto | el controlador consume diagnósticos nuevos y decide si reintentar | awm cycle verdict JSON | agentes Codex y revisores de QA
#### Implementation
- [x] Compilar el CLI. Añadir fixtures de App Server y JSONL aislados. Ejecutar CMD-CODEX y comprobar RED por vínculo ausente.
- [x] Aplicar SRC-DESIGN. Compartir lectura segura, comprobar identidad de sesión y unir la primera línea de arguments.message con inicio por turno y call_id. Usar el lector actual de hijo y settleReturn. Dar motivo y siguiente paso sin persistir el diagnóstico transitorio.
- [x] Compilar, ejecutar CMD-CODEX GREEN y sensores desde la raíz. Documentar recuperación en docs/cli-reference.md. Verificar con Codex aislado y registrar límites antes de entregar el borrador.
Enmienda S1 de RF-1.4 del 29 de diciembre de 2026. En commands/cycle/declare.ts y core/evidence separar la declaración de la acreditación sin crear recibos nativos. Respetar sesiones, roles, resultados y candidato. Validar nivel, evento y aviso al cerrar. Cubrir con cli/tests/core/evidence/declared-review.test.ts y CMD-CODEX. La recuperación nativa y la reserva gestionada de S2 no aceptan texto como prueba nativa.
#### Edge cases
No inferir por nombre, posición o respuesta. Fallar cerrado ante duplicados, enlaces simbólicos, sesión/turno ajenos, JSON truncado y origen incierto. Conservar títulos anteriores y rechazar revisores que implementaron.
#### Evidence
Prueba | RF-1.1 | el único destinatario de dos hijos queda reservado | CMD-CODEX
Prueba | RF-1.2 | una llamada duplicada o de otro turno acredita | CMD-CODEX
Prueba | RF-1.3 | la espera y la falta de vínculo devuelven reason nulo | CMD-CODEX
Prueba | RNF-1.1 | un archivo externo acredita o se filtra el mensaje | CMD-CODEX
Prueba | RF-1.4 | se sella sin todas las revisiones o no se reconoce el dictamen recuperado | CMD-CODEX
Exigir revisión de especificación y calidad independientes para la identidad admitida, pruebas, sensores y QA antes de certificar.
#### Fallback
El contrato público y la custodia exigen contexto completo pertinente. Ante discrepancia, detener la acreditación, registrar y revalidar el cambio de plan con las mismas garantías.

<a id="slice-s2"></a>
### Slice S2: Revisión Codex gestionada
#### Surfaces
RF-2.1 a RF-2.4 comparten una única frontera de custodia. Cambiar cli/src/commands/cycle/index.ts y cli/src/core/evidence/{dispatch-record,dispatch-store,codex-verdict,settlement,managed-codex}.ts. Usar el adaptador cli/src/core/model-policy/codex-exec.ts. Probar en cli/tests/core/evidence/managed-codex.test.ts y explicar en docs/cli-reference.md.
Impacto | el CLI es responsable de lanzar al revisor | cycle reserve --managed y cycle review | agentes Codex en Cloud sin acceso al historial del padre
#### Implementation
- [x] Compilar y ejecutar CMD-CLOUD RED ante la falta del verbo y de la prueba de procedencia. Usar procesos aislados y un plan compacto real de prueba.
- [x] Según SRC-DESIGN, reservar explícitamente, vincular la cápsula al candidato y reclamar la reserva bajo bloqueo antes de lanzar. Procesar el flujo JSONL del hijo directo y liquidar mediante settleReturn. No aceptar texto de entrada del controlador.
- [x] Recompilar, verificar CMD-CLOUD GREEN, revisar los contratos afectados y ejecutar sensores. Comprobar en Cloud con agentes reales la vía disponible y documentar los límites de la gestionada sin pedir otra autenticación.
#### Edge cases
Rechazar reuso de identidad, intento doble, proveedor o sesión ajenos, salida incompleta o contradictoria, procesos fallidos y candidato obsoleto. No repetir el gasto por una lectura. No mezclar respuestas simuladas y reales.
#### Evidence
Prueba | RF-2.1 | un proceso controlado no acredita la reserva correcta o acepta respuestas importadas | CMD-CLOUD
Prueba | RF-2.2 | una segunda ejecución de la misma reserva vuelve a invocar Codex | CMD-CLOUD
Prueba | RF-2.3 | se acredita una salida parcial, inválida o de otra reserva | CMD-CLOUD
Prueba | RF-2.4 | se sella sin las dos revisiones independientes o sin recibo de sensores | CMD-CLOUD
Obtener dictámenes independientes sobre la versión actual del plan antes de certificar.
#### Fallback
El contrato público exige contexto completo pertinente. Si la red o el host rechazan la operación, comunicar el bloqueo sin cambiar el proveedor ni el nivel de garantía.

Ajuste S1 tras auditoría de 806d841 | RF-1.1 y RF-1.2 | en dispatch-store y dispatch-record guardar una marca aleatoria independiente para Codex. Pasarla por codex-verdict, native-codex y codex-dispatch-link. CMD-CODEX debe cubrir mensaje cifrado, historial grande, origen del hijo, marca ajena o duplicada, turnos y dictamen de otra reserva. En S2 verificar en CMD-CLOUD los formatos de salida de ambas versiones y rechazar delegación o final múltiple.
<!-- awm-qa-complete: 2026-12-29 -->
<!-- awm-docs-complete: 2026-12-29 -->
<!-- awm-retro-complete: 2026-12-29 -->
