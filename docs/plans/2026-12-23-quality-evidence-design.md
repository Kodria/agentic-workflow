# Calidad de AWM con menos trabajo repetido

**Diseño técnico para auditoría · 23 de diciembre de 2026**
Base documental v1.10. CLI `adaea71` (9.24.3) y baseline registry `9b02dcb`. Los identificadores permiten auditar el diseño sin copiar el documento privado. [Plan del CLI](2026-12-23-quality-evidence-plan.md) · [Plan de los skills](registry/2026-12-23-quality-evidence-skills-plan.md).

**Resultado que se busca.** Dos revisores deben poder examinar el mismo cambio sin redescubrir el proyecto ni repetir una prueba válida. Al abrir más tarde un único archivo del repositorio se debe poder reconstruir qué se esperaba, qué se observó y qué se desconoce. La medición de ahorros queda para el uso normal.

## 1. Contrato funcional

Cada fila establece un comportamiento observable. Los identificadores VAL de la sección 8 son sus pruebas de aceptación. Los PEN de la sección 7 delimitan decisiones técnicas propuestas y trabajo excluido.

| ID | Condición y resultado exigido |
|---|---|
| ENT-01 | Cuando se inicia una idea, el orquestador conservará la conversación, las alternativas y la aprobación de requisitos, también por voz. |
| ENT-02 | Al entrar por desarrollo, brainstorming o planificación directa, se comprobarán versiones y compatibilidad antes de diseñar, sin sensores. Si cambian instrucciones, se exigirá evidencia de recarga antes de aceptar el plan. |
| ENT-03 | Si el contexto es antiguo, se indicará cómo migrarlo sin escribirlo. Si es parcial o inválido, se impedirá una selección incompleta. |
| DIS-01 | Al diseñar, cada requisito tendrá ID, condición y resultado verificable. Para un defecto se distinguirán conducta anterior, esperada y caso que las separa. |
| DIS-02 | Al cambiar un contrato, se identificarán interfaz, consumidores, integraciones, dependencias y riesgos de seguridad, datos y robustez. |
| PLN-01 | Al delimitar un slice, se elegirá `bounded` si se puede probar el límite. Para `full-context` se explicará qué lo rebasa, y para `public-contract` se nombrarán interfaz y consumidores. |
| PLN-02 | Si una decisión depende de otra fuente, el slice referirá su ubicación y hecho útil, compartidos una vez. Si no bastan, se ampliará contexto o se enmendará el plan. |
| PLN-03 | Al elegir una prueba se identificará el fallo observable que debe detectar, se reutilizará cobertura adecuada y se justificará cualquier recorrido costoso. |
| PLN-04 | Antes de despacho, el validador comprobará estructura y referencias. Los revisores actuales comprobarán que los casos discriminan el error real. |
| EJE-01 | Para una identidad de plan, slice y versión del candidato, el CLI preparará una base de evidencia común y entregará únicamente las referencias autorizadas para cada rol. |
| EJE-02 | Al despachar, se mantendrá la política de modelos vigente. Se separarán modelo solicitado, observado y desconocido. |
| EJE-03 | Durante TDD, se exigirá fallo por la causa prevista y éxito tras corregir. Una instalación fallida no acreditará RED. |
| EJE-04 | En cada slice del flujo completo, se conservarán implementación, revisión de requisitos y revisión técnica en ese orden, con identidades distintas. |
| EJE-05 | Si el mismo resultado válido satisface la obligación, se reutilizará. Cada revisor podrá justificar evidencia adicional y emitirá su propio juicio. |
| EJE-06 | Tras una corrección, se revisarán el hallazgo, dependencias y efectos. Si el riesgo supera ese límite se ampliará el examen y se renovarán los dictámenes afectados. |
| QA-01 | Tras el último slice, la revisión general examinará integración, arquitectura, compatibilidad, instalación, migración y preparación de entrega. |
| QA-02 | Al evaluar fidelidad, Track A identificará requisitos o pruebas ausentes y comportamiento ajeno al alcance. |
| QA-03 | En Track B se conservarán robustez y seguridad, lógica, eficacia de pruebas y, cuando proceda, fidelidad visual. Se preservará la independencia de las perspectivas. |
| QA-04 | Al verificar la rama, cada obligación completa exigirá evidencia completa vigente. Un resultado parcial nunca la sustituirá. |
| QA-05 | Ante un hallazgo, se exigirá impacto y localización o reproducción. Si falta un dictamen exigible o queda un bloqueo, QA no aprobará. |
| QA-06 | Una vez aprobada QA, se congelará la versión técnica. Solo se admitirán las escrituras documentales y administrativas acotadas en la sección 6. |
| DOC-01 | Al actualizar guías se reutilizarán inventario y evidencia vigentes. Si nada cambió para el usuario se registrará esa conclusión. |
| DOC-02 | Tras la aprobación, modificar solo texto informativo permitido producirá cero procesos de sensores y cero repeticiones de pruebas. |
| DOC-03 | Si un repositorio consume Markdown como entrada técnica, su política local protegerá esas rutas. La extensión sola no decidirá el permiso. |
| RET-01 | Al iniciar la retro se consultarán hallazgos y evidencia existentes. Se distinguirá una revisión limpia de una que no devolvió resultado. |
| RET-02 | Durante toda la retro se lanzarán cero sensores y cero pruebas, incluidos los disparados por admisión o hooks de AWM. |
| RET-03 | Si un agente intenta escribir fuera de destinos de aprendizaje autorizados, el mecanismo de escritura lo rechazará. Sin destinos no habrá escritura del agente. |
| RET-04 | Si se necesita mutar un marcador, archivo histórico o registro operativo, se exigirá permiso propio para cada operación. |
| RET-05 | Si surge una regla automática útil, se podrá proponer por un canal permitido. Su implementación y prueba pertenecerán a otro desarrollo. |
| RET-06 | En los flujos que lo requieran, el CLI archivará los hallazgos operativos y pondrá el marcador de retro una sola vez. La comprobación del archivo de auditoría será informativa. |
| PRO-01 | Al cerrar tras QA, se preservarán la base, limpieza segura, Change Record y entrega prevista sin relanzar suite ni sensores. Un cambio técnico exigirá volver al desarrollo y a QA. |
| PRO-02 | Cada ejecución producirá un único archivo versionado y acumulativo. Si en retro falta o está vacío o inaccesible, el CLI dejará un aviso en el Change Record cuando corresponda. |
| PRO-03 | Al informar del alcance de la garantía se distinguirán el cierre gestionado por AWM y una integración externa que el CLI no controla. |
| CAC-01 | Para reutilizar se exigirán entradas, configuración, herramientas, entorno, alcance y garantías equivalentes. Una dependencia desconocida impedirá conceder éxito por caché. |
| CAC-02 | Si hay dos solicitudes equivalentes reutilizables, el productor se ejecutará una vez aunque cambie el solicitante o el commit documental. |
| CAC-03 | Si el recibo coincide pero registra fallo, interrupción o garantía insuficiente, no satisfará la obligación. |
| CAC-04 | Cuando QA pida el conjunto completo, se aceptarán del último slice solo ejecuciones completas equivalentes. Las acotadas u omitidas dejarán pendiente la cobertura restante. |
| CAC-05 | Por cada solicitud se registrará la razón de ejecutar, omitir, invalidar o reutilizar, también en preflight y admisión. |
| CAC-06 | Si cambia el candidato tras QA, se contrastarán los cambios reales con lo aprobado. Ante una diferencia técnica o aprobación no verificable, se detendrá la entrega sin lanzar sensores. |
| LED-01 | Por revisión se conservarán ejecución, fase, alcance, rol, lente, ronda, versión y resultado, incluidas revisiones sin hallazgos e interrumpidas. |
| LED-02 | Al reconciliar hallazgos se preservará cada autoría. Solo se atribuirá coincidencia o exclusividad con causa confirmada y exposición comparable. |
| LED-03 | Al medir llamadas, costo, tokens, caché y duración se distinguirán valores ausentes, tiempos paralelos y totales ya contabilizados. |
| LED-04 | Al recuperar contexto se registrarán identificadores, tamaño, motivo y reutilización. Al leer registros antiguos se conservarán los desconocidos. |
| LED-05 | Al reanudar o archivar el ledger, cada evento conservará su identidad y aparecerá una vez en el mismo archivo de auditoría hasta el cierre. |
| OBS-01 | Al empezar se fijarán las expectativas aplicables. Una decisión posterior añadirá su condición y origen sin reescribir el pasado. |
| OBS-02 | Ante cada resultado se distinguirán hechos observados por el CLI, evidencia del proveedor y declaraciones del agente. La captura no añadirá bloqueos de fase. |
| OBS-03 | Para cada solicitud se podrá localizar su ejecución real o el resultado original reutilizado y explicar su causa. |
| OBS-04 | La captura añadirá cero llamadas al modelo y cero repeticiones de controles. Se medirá su tiempo y se excluirá el registro de los prompts. |
| OBS-05 | Al persistir se excluirán secretos, texto fuente y conversaciones. El análisis, la presentación y la publicación de informes quedan fuera. |
| OBS-06 | Cuando cambie un flujo, su índice versionado cambiará con él. Cada archivo permitirá conocer el recorrido entonces aplicable aunque cambien las reglas instaladas. |

## 2. Límites y arquitectura

**Arquitectura.** El CLI ya valida planes, mide entradas, guarda recibos y controla el journal. Se extienden esas puertas. El registry conserva las decisiones de método y las instrucciones de los roles. Un segundo orquestador duplicaría las transiciones y rompería los recorridos cortos.

**Tecnología.** TypeScript y Node en el CLI, JSONL en Git y pruebas Jest y `node:test`. Sin servicio, base de datos ni dependencia de un LLM. Un informe derivado requeriría otra representación y mantenimiento. Un registro de hechos sin expectativas no permite descubrir un paso ausente.

**Calidad operativa.** Se priorizan portabilidad, identidad verificable, privacidad y costo del camino habitual. Los cambios se distribuyen en dos repositorios. Primero se publica la capacidad compatible del CLI. Luego se activa en los skills certificados contra esa versión. El plan del registry va adjunto para revisión y se ejecuta desde su propia raíz. No se altera ningún registry instalado al planificar.

| Situación actual | Cambio de responsabilidad |
|---|---|
| `development-process` avisa de versiones y `writing-plans` comprueba tarde | La entrada compartida consulta vigencia. Se mantiene la comprobación estricta de entrega a ejecución. |
| `core/plan/validate.ts` acepta un riesgo con fallback no vacío | La política de autoría relaciona cada elección con su motivo y la conducta a verificar. |
| `commands/sensors/run.ts` exige `useCache` y excluye `readOnly` | Un decisor común distingue garantías de lectura y publicación. Nunca basta habilitar una bandera. |
| `core/admission/registry-contracts.ts` puede pedir `all: true, readOnly: true` | Admisión y preflight consumen prueba equivalente o verifican lo necesario antes de QA. Tras QA consultan la aprobación congelada. |
| Ledger local por rama y journal opcional | Se mantiene el almacenamiento operativo local. Solo la proyección saneada por ejecución se versiona. El journal sigue siendo opcional donde ya lo era. |
| El Change Record enlaza un recibo a un commit | Se preserva el commit técnico certificado y se comprueban los cambios posteriores permitidos. Nunca se finge una ejecución en el commit documental. |

## 3. Entrada y preparación del trabajo

El orquestador y las entradas directas consultan el mismo preflight estático, sin `--verify-sensors`. La identidad de entrada combina versión del CLI, versiones y commits de registries consumidos, huellas de las instrucciones cargadas y versión del índice. Una consulta por identidad en la sesión. Se vuelve a comparar si cambia algún componente. Un cambio pide recargar la sesión o los recursos y contrastar sus huellas con las vigentes. Un archivo actualizado en disco no prueba que el proveedor lo leyó. Sin señal de recarga, registrar estado desconocido y pedir nueva entrada verificable. No afirmar que se conoce el contenido interno del modelo.

Kernel válido permite selección. El legado conserva contexto completo y ofrece migración explícita. Un índice parcial no puede elegir tarjetas. Preservar las fuentes completas y seguir las restricciones actuales de admisión. AWM no toca la constitución al actualizarse. Las decisiones sin conexión y con versión fija se detallan en `7.

Para planes nuevos, extender el validador con un contrato de autoría optativo identificado por una marca de documento fuera del JSON. El escritor actualizado siempre emite la marca. Dentro de `Surfaces` se usa una línea `Impacto | límite | interfaz | consumidores`, con `interno` para una interfaz privada. En `Evidence` se indica `Prueba | ID | fallo observable | comando` por requisito. Comprobar identificadores, localizadores, dependencia, cobertura y forma. El revisor contrasta la suficiencia con el comportamiento exigido. Mantener interpretación v1/v2 original para planes históricos, sin inventar campos del manifiesto ni alterar el enrutamiento.

**Entrega por rol.** Mantener Evidence Capsule v1 del registry como fuente normativa de campos y permisos. El CLI resuelve una base efímera por `executionDigest + planDigest + slice + base + candidato + versión de fuentes`. El candidato incluye índice Git, árbol de trabajo y archivos nuevos pertinentes. Cambios en una fuente o en el candidato invalidan las proyecciones afectadas. Solo se comparten hechos. El implementador recibe requisitos, dependencias y fuentes. Especificación recibe cláusulas, cambio e informe permitido. Calidad recibe cambio, pruebas, sensores y restricciones. Las perspectivas finales reciben su alcance de rama. Un dato faltante provoca recuperación por ID y motivo. Si persiste la duda o hay seguridad, configuración raíz, robustez o contrato transversal, ampliar el contexto pertinente. Una referencia inexistente exige corregir el plan. No insertar el archivo de auditoría ni historiales completos.

Una corrección agrupa hallazgos solo si comparten causa y límite de prueba. Revisar el delta, sus consumidores y efectos. Si cambió el candidato, no transportar firmas antiguas ni exponer conclusiones de otros revisores como premisa. La revisión final recorre interacciones. QA preserva los dictámenes independientes y los controles completos, incluido el caso de detectar un defecto que el mismo plan prescribía.

## 4. Índice de flujos y archivo único

**Fuente de expectativas.** Incorporar bloques de datos delimitados `AWM:FLOW v1` en los skills que ya definen `development-process` y `systematic-debugging`. Cada bloque declara `flowId, revision, steps[]`. Cada paso incluye ID estable, fase, predecesores, alternativas, multiplicidad, condición en un vocabulario cerrado y tipo `required | conditional | optional`. No evaluar código ni interpretar Markdown libre para resolver una condición. El CLI compone el índice de los bloques instalados. El registry prueba en la misma entrega que sus tablas de enrutamiento y operaciones coinciden con los IDs y aristas declarados. Las excepciones de proyecto son datos explícitos, acotados a un flujo, con razón y procedencia. Nunca se infieren de la ausencia de eventos.

El primer evento conserva el subconjunto completo del flujo seleccionado, su revisión y las excepciones aplicables, incluidas ramas alternativas. Las decisiones posteriores añaden hechos como `plan.present`, `route.tdd` o `slice.created`. Los pasos repetibles se instancian por ID de slice y ronda. Antes de conocer el plan, el identificador de ejecución ya existe. Si no se identifica la variante, conservar `unknown` y la razón. Una versión nueva del registry no reinterpreta ejecuciones antiguas. Un cambio de reglas en curso registra un nuevo tramo con enlace al anterior y sus condiciones de vigencia.

| Situación | Qué podrá concluir un auditor externo |
|---|---|
| El ciclo completo exige revisión técnica, hay inicio y no hay resultado | Falta evidencia de terminación. No se declara que nunca se ejecutó. |
| Debugging tomó la ruta directa a TDD prevista por la regla | La escritura de plan no aplicaba. |
| El proyecto excluye un paso con razón registrada | Se conoce la excepción y se puede revisar su fundamento. |
| No se capturó la condición que decide el camino | Aplicabilidad desconocida. No contar como incumplimiento ni como éxito. |

**Persistencia propuesta.** `docs/awm/audit/<runId>.jsonl`, un único archivo Git por ejecución. `runId` es un UUID asignado una vez al comenzar, independiente del nombre de rama, proveedor, PR y plan. La reanudación exige identificador explícito o vínculo inequívoco del controlador. Si es ambiguo, no mezclar ciclos. Usar el mecanismo de escritura del ledger y su raíz canónica. `.awm/ledger` conserva su función operativa y su política de exclusión Git. Ni el archivo versionado ni el texto del agente pueden otorgar permisos, aprobar QA o validar la caché.

| Familia | Datos mínimos y procedencia |
|---|---|
| Sobre común | `schema=awm-audit/v1`, `runId`, `seq`, `eventId`, hora UTC, origen `cli / provider / agent`, tipo, fase, paso, referencia de candidato, identificadores disponibles. Ausencia explícita para datos desconocidos. |
| `run.open / route / plan.bound` | Versiones y digest del índice, reglas efectivas, decisiones, base y referencia a plan opcional. Guardar IDs y datos estructurados, sin copiar el plan. |
| `check.request / check.result` | Solicitud, comando lógico y parámetros seguros, garantía, alcance, productor, resultado, salida numérica o señal, duración, razón, referencia a recibo. Incluir reintentos y controles omitidos. |
| `review.start / review.end / finding / resolution` | ID de revisión, rol y lente, ronda, versión defectuosa, severidad, evidencia por referencia, resolución y causa confirmada. Separar limpio, interrumpido y sin respuesta. |
| `context / usage` | Fuentes solicitadas y recuperadas, bytes, ampliaciones, política y modelo observado, llamadas, tokens de entrada, salida, lectura y escritura de caché, moneda, costo informado, duración y origen de cada dato. |
| `qa.approved / phase.end / run.close` | Identidad técnica y resultado observado de fases aplicables, archivo operativo, decisión de entrega y tiempo de captura medido. No afirmar que un push o merge futuro ocurrió. |

La clave idempotente es `runId + productor + idOperación + tipo + ordinal`. Un reintento de escritura conserva la clave. Un nuevo intento de trabajo genera otro `idOperación`. Serializar por ejecución, verificar colisiones y publicar solo líneas completas en UTF-8. Un mismo ID con distinto contenido produce diagnóstico, nunca reemplazo. Usar un cursor operativo local recuperable para evitar recorrer el historial en cada evento. Si hay una cola incompleta tras un corte, conservar el prefijo verificado, registrar el problema fuera de la proyección y no truncar evidencia a ciegas. Evitar que un fallo del registro se invoque recursivamente. La reanudación solo reemite eventos observados que pueda identificar. No reconstruir actividad por conjetura.

El controlador agrupa eventos observados durante llamadas ya existentes. En consultas de solo lectura devuelve metadatos acotados para que el controlador los persista fuera de esa operación. El escritor no corre dentro de la ventana observada. El cierre añade el último hecho comprobable antes de preparar el commit de entrega. Vincularlo por árbol técnico, base, versión aprobada e ID, nunca por el hash de un commit que todavía debe contener el propio archivo. El resultado de publicación se verifica después en Git. Un único archivo versionado no puede certificar acciones externas futuras.

**Medición.** Unir revisiones y hallazgos por IDs, nunca solo por línea. Dos defectos en la misma línea siguen separados. Si el segundo revisor ya vio la corrección, no se le atribuye un falso negativo. Etiquetar coincidencias solo tras confirmar causa y exposición equivalente. Para costo elegir un único nivel por llamada, conservando agregados de proveedor separados de los hijos. Medir reloj transcurrido con tiempo monotónico y tiempo por rol por separado. No sumar intervalos solapados para estimar duración total. No inferir tokens de bytes, dólares de cuota, ni proveedor observado de una preferencia. No hay cálculo de rankings, vistas, informes, automatización externa o envío de datos.

## 5. Política común de evidencia

Separar el alcance **pedido** del trabajo **realmente ejecutado**. Un comando completo sin variante reducida puede satisfacer QA aunque lo solicitara un slice. Una selección parcial, un sensor reservado al cierre y un éxito sin resultados no lo hacen. El conjunto final debe cubrir todos los controles aplicables del manifiesto y el nivel de garantía requerido.

1. Resolver en la raíz real el contrato del pack y las entradas adicionales del proyecto. Normalizar versión del contrato, herramienta, ejecutable, argumentos efectivos, directorio, runtime, dependencias y lockfiles, configuración, baseline, variables declaradas no sensibles, plataforma cuando aplique y alcance materializado. Si el resultado depende de servicios externos o de una entrada no observable, no es reutilizable sin una versión fiable.
2. Expandir patrones sobre los archivos efectivos, incluidos nuevos, borrados, renombrados y cambios sin commit. Comparar nombres, tipos y contenido. Rechazar escapes, enlaces inseguros y entradas ambiguas. No usar HEAD, mtime o un hash global como sustituto. Un README consumido sí invalida. No convertir la exclusión del archivo de auditoría en una excepción para archivos que el programa ejecuta.
3. Buscar la obligación equivalente por huella de entradas y comando. Validar esquema, procedencia, integridad, alcance, salida, terminación normal, veredicto, baseline y garantía. `evidence verify` aporta correspondencia. Se comprueba además que el resultado terminó conforme al contrato. Un RED esperado nunca se reutiliza como GREEN. Conservar diagnósticos de fallos sin acreditarlos como éxitos.
4. En modo normal, coordinar un productor por clave. Los demás esperan de forma acotada y vuelven a comprobar el recibo. Si el productor falla o las entradas cambian durante la ejecución, no publicar un éxito para esa identidad. Las consultas estrictamente de lectura no crean bloqueos en disco, no escriben caché ni comparten un resultado sin prueba de no mutación. El controlador agrupa solicitudes concurrentes equivalentes del ciclo antes de invocar esas consultas.
5. Registrar `hit, missing, ineligible, unknown-inputs, inputs-changed, scope-mismatch, guarantee-mismatch, invalid-result, bypass, deferred`, más origen y si hubo proceso. Reutilizar pruebas selectivas con los mismos criterios. Conservar lo medido para el recibo aun cuando una entrada no sea cacheable.

| Al pedir el control | Antes de aprobar QA | Después de aprobar QA |
|---|---|---|
| Éxito completo, misma obligación y garantías | Reutilizar con referencia al productor | Verificar aprobación y delta permitido |
| Falta prueba de equivalencia | Ejecutar lo exigible en la fase autorizada | Si el sello de QA sigue verificable, conservarlo. Si no, detener entrega |
| Cambia entrada técnica | Invalidar el conjunto afectado | Impedir la escritura gestionada o detener la entrega y volver a ejecución y QA |
| Solo cambia documentación permitida no consumida | Conservar resultados equivalentes | Continuar sin procesos de prueba ni sensores |

## 6. Última frontera técnica

**En QA.** Completar revisión, correcciones y comprobantes antes de sellar. Guardar localmente una aprobación ligada a raíz, base, commit técnico limpio, árbol y entradas medidas, reglas de alcance, recibo completo, identidad de ejecución del plan o flujo, dictámenes y política. Reutilizar las garantías de `changes/receipt.ts` y `plan/identity.ts`. El digest completo del plan sigue siendo obligatorio para admisión. El `executionDigest` permite reconocer progreso autorizado, nunca aceptar una edición arbitraria. Un cambio de marcador debe estar permitido por fase, ser único, tener formato exacto y preservar la identidad ejecutable. No mover ni falsificar recibos al nuevo HEAD.

**Después de QA.** La admisión específica de cierre valida las demás condiciones actuales, incluidos journal, versión y custodia cuando apliquen, y consume la aprobación en lugar de ejecutar sensores. Su selección se deriva del estado verificado del ciclo, nunca de una bandera libre. Si hay progreso pos-QA declarado pero falta el sello, no caer en la ruta de ejecución completa. Distinguir el ciclo sin QA de una aprobación perdida. Comparar base, ascendencia, commits intermedios, staged, worktree y no rastreados. Detectar también cambios técnicos revertidos, cambios de modo, enlaces, renombres, submódulos y modificaciones externas. Comprobar otra vez antes de entregar. Si hay divergencia técnica, diagnosticar y volver a la fase autorizada. Una caché vacía no borra QA.

| Quién | Escrituras autorizadas por fase | Límite |
|---|---|---|
| Documentación | Solo guías expresamente permitidas y sin efectos técnicos | Reutilizar inventario de rama y ejemplos del mismo binario y versión. Verificar hechos nuevos contra fuentes disponibles. Si hace falta ejecutar una comprobación técnica, volver a la fase adecuada. |
| Agente de retro | Solo destinos de aprendizaje declarados, por ejemplo `AGENTS.md` si está permitido | Sin permiso no escribe. Puede proponer una prevención, nunca crear reglas ejecutables ni probarlas. |
| CLI | Marcadores exactos, archivo operativo del ledger, avisos, eventos de auditoría y Change Record, cada uno en su ruta y fase | Nunca conceder al agente edición libre del plan. No permitir que metadatos oculten cambios de código. |
| Cierre | Preparar entrega elegida, validar Change Record y limpiar temporales propios | Ni cambio de base que altere el candidato ni escritura de código. Ningún proceso de prueba o sensor de AWM. |

Usar una única puerta de escritura para los cambios gestionados, con rutas relativas normalizadas, contención real, archivos regulares, rechazo de enlaces y comprobación de identidad antes de mutar. El rol propone un parche y el CLI lo aplica solo dentro de sus permisos. Donde el proveedor permita limitar herramientas, restringir escritura directa. Un proceso con acceso libre al equipo puede modificar el árbol fuera de AWM. El control de integridad detecta divergencias observables al reanudar o cerrar, sin prometer impedir cada escritura externa.

**Retro.** Validar únicamente existencia, tipo seguro y tamaño positivo del archivo de auditoría, antes de añadir eventos de esa fase. Ni parsearlo ni reconstruirlo con pruebas. Ante ausencia, cero bytes o error, conservar un código de aviso en el estado operativo habitual, independiente del archivo fallido. El cierre usa una entrada informativa deduplicada en `risks` del Change Record cuando exista. No alterar su veredicto técnico ni forzar la creación de un registro exento. No usar la mera presencia del archivo como aprobación. Para el ledger operativo, archivar primero con clave de ejecución y después añadir `awm-retro-complete` cuando exista plan aplicable. Reintentar con la misma clave tras una interrupción. Un fallo de archivado obligatorio es distinto del aviso de telemetría.

**Seguridad de la evidencia.** Definir un esquema cerrado por tipo con límites de bytes, profundidad y colecciones antes de leer o escribir. Aceptar solo IDs, métricas acotadas y motivos enumerados. No persistir texto libre del proveedor, secretos, rutas absolutas, tokens de acceso, comandos crudos ni respuestas. Tratar el repositorio como entrada no confiable, validar JSON desde `unknown`, usar las primitivas comunes de Git y archivos seguros. Un diagnóstico saneado nunca convierte una observación inválida en un éxito.

## 7. Decisiones técnicas para el auditor

El documento v1.10 deja estos parámetros a diseño. Se proponen para el PR y no se atribuyen al propietario como decisiones ya aprobadas.

| ID | Propuesta y límite | Cómo se revisa |
|---|---|---|
| PEN-01 | Archivo JSONL en `docs/awm/audit/` por UUID. El CLI cubre sus propias rutas. No añadir una regla de CI ni un bloqueo externo a la integración. PRO-03 queda delimitado a explicar esa frontera. | Abrir un checkout limpio, identificar el candidato técnico sin reconsultar servicios y verificar que el plan no cambia protección de ramas. |
| PEN-02 | Conservar la política estricta vigente. Sin conectividad o con un pin no verificable puede conservarse la conversación y un borrador, nunca certificar actualidad. Un pin solo es válido cuando lo acepte la política vigente y se compruebe el origen. Medir tiempo de captura sin imponer un umbral por slice. | Simular fuente caída, versión fija, cambio de instrucciones y dependencia opaca. Revisar configuraciones parciales, inválidas y ausentes. |
| PEN-03 | Se conserva la dotación y política de revisores. Solo datos observados en varios ciclos justificarían reabrir la decisión. | Verificar secuencia, identidades y ausencia de cambios de modelo o reducción automática de revisiones. |

**Configuración propuesta.** `docs/awm/workflow.json` versionado y opcional, leído como entrada técnica. `schema=awm-workflow/v1`, `docs[]` y `retro[]` de rutas exactas, `technical[]` de exclusiones de mayor prioridad y `flows[]` con ID, revisión, excepción de paso y razón tipada. Ninguna excepción de observabilidad cambia una obligación operativa. Rechazar raíces absolutas, componentes vacíos, colisiones, escapes y listas sin límite. Sin política, usar únicamente destinos exactos ya autorizados por el proyecto y el plan vigente. En su ausencia, no crear permisos por inferencia. Solo el CLI puede actualizar los registros administrativos previstos. Una ruta que constituya una entrada técnica queda protegida aunque figure como documental. Un pack sin entradas fiables no da lugar a un acierto de caché. Para la congelación, comprobar la aprobación y el árbol técnico protegido independientemente de esa caché. Si no se puede demostrar que una escritura es inocua, no realizarla.

**Compatibilidad y reversión.** Activar el nuevo protocolo solo con capacidad compartida de CLI y registry, comprobarla antes de iniciar el ciclo y fijar su versión. Mantener lectores de ledger, recibos y planes existentes. Si se pierde compatibilidad durante un ciclo, preservar los datos y reanudar con versiones compatibles, sin volver al cierre antiguo sobre una QA congelada. Para desarrollos nuevos se puede revertir primero el registry y después el CLI. No borrar evidencia al revertir.

## 8. Aceptación verificable

Los casos se ejecutarán durante la implementación usando repositorios temporales, procesos contadores independientes, dobles de transporte y datos sintéticos sin llamadas facturables. El PR documental solo valida estructura, fuentes y cobertura. El costo de proyectos futuros no condiciona el cierre.

| ID | Estímulo y resultado que discrimina el defecto |
|---|---|
| VAL-01 | Entrar por orquestador y planificación directa con instrucciones viejas. Exigir recarga verificable y contar cero sensores. |
| VAL-02 | Quitar una referencia, justificar mal el riesgo y sustituir una prueba por una aserción vacía. El validador detecta lo estructural y el revisor detecta el caso sin poder discriminante. |
| VAL-03 | Retirar una fuente y luego cambiar el candidato entre dictámenes. Exigir ampliación o diagnóstico y rechazo de la aprobación obsoleta o incompleta. |
| VAL-04 | Pedir dos veces el mismo control. El contador marca uno. Confirmar un README ajeno mantiene uno. Si forma parte de las entradas, debe aumentar. |
| VAL-05 | Añadir, borrar o cambiar una dependencia, herramienta o configuración. Repetir solo lo afectado. Corrupción, salida fallida y cobertura parcial jamás acreditan un éxito completo. |
| VAL-06 | Recorrer flujo completo, depuración con y sin plan y excepción local, con y sin journal cuando proceda. Cero procesos técnicos después de QA, incluso indirectos. |
| VAL-07 | Probar intento de escape, archivo vacío o ausente, fallo real de archivo operativo y reintento. Aviso único en Change Record, ningún marcador falso ni sensor. |
| VAL-08 | Dos revisores, hallazgos coincidentes y distintos en una línea, revisión limpia e interrumpida, corrección intermedia y reanudación. Procedencia y costo sin duplicados. |
| VAL-09 | Desde una copia limpia reconstruir obligaciones y evidencia con un archivo por ejecución. Omitir un evento, distinguir incertidumbre y verificar que no se crea una vista ni un bloqueo. |
| VAL-10 | Mantener casos de regresión de integración, seguridad y plan erróneo. Comparar contratos simulados de Codex, Claude Code y Cursor. Separar evidencia real de proveedor de estas simulaciones. |
| VAL-11 | Introducir por separado tres errores en copias de prueba. La invalidación global, aceptar una entrada obsoleta y aceptar una salida fallida deben romper su prueba específica. Restaurarlas devuelve el verde. |
| VAL-12 | Contar procesos y llamadas del modelo en captura, medir tiempo observado y conservar datos ausentes. Sin metas de ahorro por slice ni otra ejecución real obligatoria. |
| VAL-13 | Encadenar commits documentales permitidos. Probar escritura técnica directa y externa, índice, árbol y archivo nuevo. Impedir entrega de cambios técnicos y no repetir controles posteriores a QA. |
| VAL-14 | Cambiar el flujo y su versión. Reconstruir desde el archivo antiguo el camino entonces aplicable, incluida una rama condicional sin evidencia y una excepción local. |

**Fuera del cambio.** No hay pantalla, motor de análisis, estimador de precio, revisión adicional, sustitución del proveedor, mutación exhaustiva ni migración silenciosa. El auditor puede objetar una propuesta técnica sin reabrir los acuerdos de producto.

## 9. Interfaz propuesta entre CLI y registry

Estos verbos son trabajo futuro. Los nombres se fijan aquí para que ambos planes se puedan revisar por separado. Ninguno sirve para dar por ejecutada una fase por declaración del agente.

| Operación futura | Entrada y salida | Efecto |
|---|---|---|
| `awm cycle open --flow <id>` | Selección de flujo y contexto del proyecto, devuelve `runId` y revisión del contrato | Inicializa expectativas. El controlador propaga `AWM_RUN_ID` a procesos hijos. Reanudar con `awm cycle resume --run <id>` exige coincidencia de raíz y flujo. |
| `awm cycle observe --run <id>` | Evento tipado por stdin acotado, devuelve ID o aviso | En origen externo solo puede producir declaraciones de agente. Los adaptadores internos observan procesos, registros y metadatos de proveedor directamente. |
| `awm cycle capsule --run <id> --slice <id> --role <rol>` | Plan verificado y candidato actual, devuelve cápsula efímera o causa de ampliación | Para integración y QA se usa `--branch` en vez de `--slice`. Nunca entregar un cuerpo íntegro por un error de selección. |
| `awm cycle seal --run <id>` | Resuelve obligaciones, recibos y dictámenes por identidad, devuelve referencia a la aprobación o discrepancias | Solo tras QA efectiva. Sin journal, usar evidencia local verificada del controlador nativo. Un evento autoafirmado nunca basta. |
| `awm cycle apply --run <id> --phase <docs\|retro>` | Parche de destinos exactos por stdin, con digest previo | Verifica todas las rutas antes de escribir y comprueba de nuevo al publicar. Sin permiso deniega el parche. |
| `awm cycle finish --run <id> --phase <docs\|retro\|close>` | Progreso administrativo de la fase existente y avisos | Controla integridad, finaliza la operación idempotente y deja el último evento comprobable. No vuelve a ejecutar pruebas. |

**Evitar el ciclo de invalidación.** Guardar cursor y aprobación locales bajo `.awm/evidence/`. El archivo versionado es el único registro duradero para el auditor. En `gitState` y en el cálculo del candidato descontar solo el delta del archivo exacto de esta ejecución que el escritor pueda atribuirse por su cursor y huella, con ruta regular, contenido previo y tamaño comprobados. No excluir el directorio ni confiar en el nombre. Comparar la identidad antes y después de cada ventana de solo lectura. Un cambio no atribuido en ese intervalo impide certificar esa ventana. Los archivos de otras ejecuciones permanecen protegidos. Si el registro falta y no hay delta técnico, aplicar el aviso de RET-06. Si un proyecto usa el propio registro como insumo técnico, detectar el conflicto antes de habilitar su escritura y degradar la captura con aviso en lugar de excluir una entrada real.

**Terminación e integridad.** El aviso de retro viaja en el estado operativo de la ejecución hasta generar el registro del cambio. Si el archivo de auditoría falla por primera vez al cerrar, añadir el mismo aviso antes de la validación final. El cierre prepara el registro del cambio, comprueba el delta, intenta la última escritura de auditoría y valida el conjunto definitivo antes de publicar. No registrar el hash del commit que incluye el evento. Un fallo de publicación permanece visible en Git y puede reintentarse con la misma identidad.
