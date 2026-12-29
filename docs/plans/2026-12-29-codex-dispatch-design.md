# #260 · Recuperación local de encargos Codex

## Contrato de acreditación

- RF-1.1 Cuando el padre registra una llamada nativa única con la cabecera exacta de la reserva y una actividad de inicio con el mismo ID de llamada y turno, AWM debe consultar exclusivamente ese hijo. Conservar el formato anterior. Hoy una actividad sin prompt deja la reserva en `reserved` aunque el hijo haya terminado.
- RF-1.2 Si la procedencia es incompleta, contradictoria o ambigua, AWM debe abstenerse de acreditar. Exigir el padre y el hijo correctos, el turno de origen inequívoco, independencia y un dictamen de esa reserva. Rechazar el uso repetido del mismo turno para otra reserva. Una implementación identifica al autor y nunca cuenta como dictamen.
- RF-1.3 Si el encargo sigue abierto, `cycle verdict --parent-thread` debe distinguir espera, vínculo ausente y ambigüedad, con causa y acción. Conservar el estado durable para poder reconsultar sin repetir el trabajo.
- RNF-1.1 Si el historial no está en el árbol local de sesiones, es ilegible, incompleto, inseguro o excede los límites, no usarlo. No persistir texto, rutas ni errores del proveedor en el resultado.
- RF-1.4 Cuando el ciclo exige revisiones, solo sus dictámenes válidos pueden satisfacer esas obligaciones. El sello conserva sus demás requisitos.

## Decisión

El propietario eligió recuperar evidencia nativa existente. En Codex 0.180.0 y 0.172.0-alpha.2 con multi_agent_v2, App Server conserva el inicio sin el prompt. El registro local del padre contiene la llamada. El nombre y el resultado de la herramienta no identifican al receptor. La recuperación nativa no instala hooks, invoca modelos ni acepta declaraciones como prueba del origen.

Usar la ruta que devuelve thread/read para el padre reservado dentro de CODEX_HOME/sessions. Reutilizar el lector seguro de selección de modelos. Verificar session_meta, arguments.message de collaboration.spawn_agent y su call_id contra subAgentActivity.started del mismo turno. Una sola asociación autoriza consultar al hijo. No mezclar asignaciones contradictorias. Procesar solo evidencia local acotada en memoria. Conservar el contrato local-bound y la liquidación común por identidad, candidato y turno. No extender el formato privado a otros proveedores.

## Recuperación de ciclos abiertos

Repetir `awm cycle verdict --run <runId> --dispatch <dispatchId> --parent-thread <parentThreadId>` desde el mismo checkout, con el hogar original de Codex. Si continúa trabajando, esperar. Si faltan datos, comprobar disponibilidad y sincronización local antes de reconsultar. Si la evidencia se perdió o es ambigua, reservar una nueva revisión con agente nuevo y cabecera propia. Nunca editar recibos, reutilizar un turno ni sellar por la sola respuesta. Un fallo de lectura de App Server se reintenta cuando esté disponible.

## Ampliación solicitada para Cloud

- RF-2.1 Cuando Cloud no expone el hilo al App Server, el controlador puede reservar una revisión Codex gestionada con plan. AWM debe construir la cápsula y lanzar un proceso Codex nuevo en modo de solo lectura. Solo el retorno directo y completo de ese proceso puede acreditar esa reserva.
- RF-2.2 Si el solicitante no corresponde a la sesión, el candidato ya cambió o el encargo ya se lanzó, el CLI no debe iniciar un revisor. La consulta de un dictamen nunca inicia un proceso de revisión.
- RF-2.3 Si falta la identidad nativa, el turno falla, hay múltiples respuestas finales, la red deniega acceso o el dictamen no concuerda, no se emite aprobación. Solo salen datos validados y diagnósticos acotados. Una reserva consumida exige ronda nueva para otro intento.
- RF-2.4 Cuando el CLI recibe el resultado, debe mantener las comprobaciones de candidato, plan, autor, reutilización de hilo, recibos, revisiones pendientes y sensores. Nunca suplir el sello mediante el registro de auditoría.

La vía directa usa el proceso hijo como canal de procedencia local. Un ID de hilo nuevo y un único turno completado por proceso identifican la ejecución. La salida no se importa desde archivos ni desde stdin del controlador. No se convierte una reserva anterior al modo gestionado. La selección es explícita para evitar cargos adicionales ante errores transitorios. Las revisiones simuladas solo demuestran el contrato en repositorios de prueba.

## Revisión de la auditoría de 806d841

Para RF-1.1 y RF-1.2, el mensaje de V2 puede llegar cifrado. Para reservas nativas nuevas, el CLI emite también un identificador de transporte aleatorio de 128 bits en `taskName`, independiente del UUID que lleva el mensaje. Enviar ambos al crear el agente. Solo se admite la ruta exacta de un único inicio nativo si coincide también con el origen de creación del hijo, su padre, su turno raíz y las vistas completas. El dictamen del hijo debe demostrar por separado que recibió el UUID de la reserva. El nombre no basta. La identificación del implementador no aporta un dictamen. Si hay otro inicio o asignación en conflicto no se acredita. Esta vía no abre el rollout y permite historiales privados grandes. El límite de respuesta del App Server sigue vigente. La vía de cabecera en claro sigue disponible para llamadas que no enviaron esta marca en el transporte, aunque el CLI la ofreciera al reservar. Así se conservan clientes antiguos. Una marca de otra reserva nunca habilita la alternativa. Si el host tampoco expone los hilos, RF-2.1 es opcional. Se aplica la decisión de procedencia de RF-1.4.

La vía gestionada se limita a planes de despacho nativo en POSIX. Las dos versiones comprobadas de Codex difieren en la presencia de `phase`. Solo se acepta un mensaje de respuesta terminal, seguido de la finalización del único turno y salida satisfactoria del proceso.

## Decisión del propietario del 29 de diciembre de 2026 · RF-1.4

La revisión sigue siendo obligatoria. La acreditación nativa es opcional cuando el canal de captura no está disponible. Se prefiere la captura nativa. En una reserva ordinaria intacta, si Codex no expone al padre o falta el hook de captura de Claude Code o Cursor, el controlador de la sesión puede comunicar el identificador del hijo y su respuesta terminal original mediante `cycle verdict --declare`. Para un implementador solo se registra su identidad. No repetir trabajo ni pedir nuevas credenciales para acreditar.

El dictamen declarado conserva el candidato, la reserva y la independencia exigida. Su origen es `agent`, sin recibo nativo. No demuestra la identidad del autor. No sustituye evidencia contradictoria, una respuesta pendiente, el journal ni una reserva gestionada. Se rechazan dictámenes ausentes, adversos o ajenos, identidades reutilizadas y candidatos obsoletos. Con sensores aprobados y alguna revisión declarada, el nivel es `declared` y el Change Record conserva el aviso. Con sensores desactivados de forma explícita se mantiene `limited` y `not_certified`. Documentación, retro y cierre no lanzan sensores ni pruebas.
