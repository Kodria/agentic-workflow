# Codex dispatch #260 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task.

**Goal:** Recuperar el encargo original en Codex V2 sin relajar el sello.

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
{"schema":"compact-slices/v1","planId":"codex-dispatch-recovery","requirements":["RF-1.1","RF-1.2","RF-1.3","RNF-1.1","RF-1.4"],"sources":[{"id":"SRC-DESIGN","path":"docs/plans/2026-12-29-codex-dispatch-design.md","locator":"## Contrato de acreditación","fact":"El encargo del padre, su inicio y el turno del hijo deben coincidir antes de acreditar."}],"commands":[{"id":"CMD-CODEX","program":"npm","args":["--prefix","cli","test","--","native-codex.test.ts"],"covers":["RF-1.1","RF-1.2","RF-1.3","RNF-1.1","RF-1.4"]}],"slices":[{"id":"S1","title":"Enlace nativo de Codex","requirements":["RF-1.1","RF-1.2","RF-1.3","RNF-1.1","RF-1.4"],"dependsOn":[],"sectionAnchor":"slice-s1","sources":["SRC-DESIGN"],"redCommands":["CMD-CODEX"],"greenCommands":["CMD-CODEX"],"reviewEvidence":["specification","code-quality"],"risk":"full-context","fallback":["public-contract"]}],"closureCommands":["CMD-CODEX"]}
<!-- AWM:COMPACT-SLICES:END v1 -->
<a id="slice-s1"></a>
### Slice S1: Enlace nativo de Codex
#### Surfaces
RF-1.1, RF-1.2, RF-1.3, RNF-1.1 y RF-1.4 pertenecen a S1 porque procedencia, consumo y diagnóstico comparten la misma decisión de acreditación. En cli/src/core/model-policy/ tocar native-codex.ts, native-codex-rollout.ts y el lector nuevo codex-dispatch-link.ts. Ajustar cli/src/core/evidence/codex-verdict.ts y dispatch-record.ts. Probar en cli/tests/core/model-policy/native-codex.test.ts.
Impacto | el controlador consume diagnósticos nuevos y decide si reintentar | awm cycle verdict JSON | agentes Codex y revisores de QA
#### Implementation
- [ ] Compilar el CLI. Añadir fixtures de App Server y JSONL aislados. Ejecutar CMD-CODEX y comprobar RED por vínculo ausente.
- [ ] Aplicar SRC-DESIGN. Compartir lectura segura, comprobar identidad de sesión y unir la primera línea de arguments.message con inicio por turno y call_id. Usar el lector actual de hijo y settleReturn. Dar motivo y siguiente paso sin persistir el diagnóstico transitorio.
- [ ] Compilar, ejecutar CMD-CODEX GREEN y sensores desde la raíz. Documentar recuperación en docs/cli-reference.md. Verificar con Codex aislado y registrar límites antes de entregar el borrador.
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
