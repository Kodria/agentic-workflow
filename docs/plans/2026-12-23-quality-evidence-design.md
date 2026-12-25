# Calidad de AWM con menos trabajo repetido

**Diseño técnico para auditoría · 23 de diciembre de 2026**
Base documental v1.10. CLI `adaea71` (9.24.3) y baseline registry `9b02dcb`. Los identificadores permiten auditar el diseño sin copiar el documento privado. [Plan del CLI](2026-12-23-quality-evidence-plan.md) · [Plan de los skills](registry/2026-12-23-quality-evidence-skills-plan.md).

**Resultado que se busca.** Dos revisores deben poder examinar el mismo cambio sin redescubrir el proyecto ni repetir una prueba válida. Al abrir más tarde un único archivo del repositorio se debe poder reconstruir qué se esperaba, qué se observó y qué se desconoce. La medición de ahorros queda para el uso normal.

## Decisiones del propietario · 23-12-2026

Enmienda de la auditoría de `e987d84` a la base v1.10. Estas decisiones prevalecen sobre las propuestas anteriores. B1–B8 e I1–I5 son referencias de auditoría dentro de los 67 IDs de la base, sin crear requisitos con otro dueño. La enmienda del 25-12 agrega EJE-07 y deja 68.

1. **Permisos de guías.** El CLI propone `docs/awm/workflow.json` antes de QA. El propietario aprueba una vez por repositorio. Sin política explícita no se infiere permiso.
2. **Certificación.** Los proyectos `opt-out` o `native-gate` pueden sellar y cerrar con limitación visible `not_certified`. Se mantiene R8. Un proyecto con sensores aplicables sigue necesitando su recibo completo.
3. **Dictamen nativo.** Se admite un recibo local del controlador vinculado al candidato. Se conserva el nivel de garantía por proveedor. Una afirmación del agente o la mera presencia del subagente no prueban el resultado. Un hook con dictamen correlacionado se evalúa según la sección 3.2.
4. **PRO-03.** Fuera de alcance imponer controles externos en CI. AWM no impide un merge ajeno al CLI. Las pruebas de aceptación del producto en el registry no son una regla de integración para los proyectos usuarios.

### Enmienda · 25-12-2026 · certificación solo con sello (A1)

Aprobada por el propietario tras la revisión que mostró que deducir desde Git qué ramas llevan el trabajo de una corrida falla abierto. Prevalece sobre cualquier texto de este diseño que describa retención de ramas.

1. **Certificación.** Con el protocolo exigido, `change new` y `change new --refresh` requieren una ejecución sellada, cerrada, certificada y entregable que cubra el candidato. No encontrar una ejecución identificable nunca degrada a las reglas históricas. **Cubrir el candidato:** `open` guarda la ref de la base de entrega (`cycle open --base` para otra). Lo que QA mide (cápsula, reservas, comprobación de dictámenes y sello) empieza en el merge-base de HEAD con esa ref tal como está en ese momento, no en el HEAD al abrir. Mientras esa ref siga a la base de entrega (un nombre de rama), QA lee el diff que se entrega y lo que una fusión de la base trajo sale del candidato; con `--base` a un commit, o sin base que resolver, lo traído sigue en el diff de QA. Si ese merge-base se mueve, los dictámenes dados quedan vencidos. Mientras HEAD no vaya por delante de la base de entrega (tronco) rige la base de la ejecución, que es el merge-base al abrir. El sello anota la base usada; si es posterior al merge-base de entrega no certifica. Tampoco certifica si un archivo que la rama cambia respecto del merge-base de entrega cambió además en la base de entrega después del punto desde el que midió QA (base fundida bajo una base de QA que no la siguió, o que tomó commits de la rama tras el sello): su diff no mostró qué hace la rama con lo que la base tiene ahora. Se compara el sello con el candidato, sin inferir nada sobre ramas. Límite declarado: la ref es local; moverla sobre commits de la rama antes de las revisiones reduce lo que QA lee.
2. **Cuándo se exige.** Un registry configurado declara `quality-evidence/v1`, o el estado local del repositorio conserva una ejecución v1 que no llegó a cerrarse (abierta, sellada sin cerrar o abandonada) o cuyo registro de propietario no se puede leer. Así una ejecución iniciada conserva sus obligaciones aunque cambie o desaparezca la pareja CLI/registry. Una ejecución que no negoció no crea ninguna obligación, abierta o abandonada. Cuando lo que exige el sello es un manifiesto ilegible, el rechazo nombra el registry y su reparación. Salidas: restaurar la pareja y completar un ciclo, o la exención explícita. Costo aceptado: tras un abandono, un repositorio que desinstale el registry sigue exigiendo sello.
3. **Obligaciones del sello según el flujo** congelado al abrir. `development-process`, un flujo que declara un paso de fase QA aplicable o de aplicabilidad desconocida, o un flujo que no se puede reconstruir exigen las dos pistas de QA. Sin journal, una obligación se identifica por fase, rol, lente y alcance: una pista solo la cubre una revisión reservada en la fase `qa` cuyo alcance no sea un slice del plan sellado (un plan sin manifiesto compacto no declara slices), y un rechazo solo lo resuelve una revisión posterior de la misma obligación. Otro flujo admitido sin paso de QA aplicable exige al menos un dictamen independiente, vigente y limpio del candidato y ningún bloqueo. Sensores, identidades distintas y orden se exigen igual. Una declaración del agente nunca relaja. Lo que relaja se decide al abrir y queda en la custodia local: el registro versionado, que se puede editar, solo puede añadir obligaciones. Un paso de fase QA con excepción de proyecto aprobada sigue exigiendo las dos pistas (§7: una excepción de observación no altera una obligación operativa). No se crea un flujo nuevo. Consecuencia: el flujo se elige al abrir, así que elegir uno sin QA reduce lo exigido a lo que ese flujo declara; la elección queda en la auditoría.
4. **Simplificación.** Se eliminan la retención de ramas (`run-hold.ts`) y el seguimiento de ramas y commits del abandono. No se sustituyen por heurísticas de ascendencia, reflog, identidad de parches ni equivalencia de contenido. Se conservan las comprobaciones de que el candidato corresponde al sello y no cambió después.
5. **Validación.** `change validate` no exige estado local de QA y mantiene separadas la validación estructural, la estricta, la certificación local y la exención. Estado local inequívocamente aplicable: un sello cuyo commit está en el rango; un sello perdido o cuyo commit salió de la historia; o una ejecución sin cerrar o abandonada cuyo registro nombra este checkout y esta rama, y cuyo archivo de auditoría no está ya en la base. El calificador de checkout y rama vale también para los sellos perdidos o reescritos: les aplican cuando el registro los nombra o la rama añade su archivo de auditoría, y ese archivo no está ya en la base. Con estado aplicable abierto, abandonado, limitado, incompatible o no entregable no hay éxito ni exención. Un sello tomado después de un abandono lo sustituye cuando cubre la rama, o cuando lo tomó este checkout para esta rama y está en su historia; el sello de otra rama fundido en la base no. Una ejecución abierta no se sustituye. **Precisión (pendiente de auditoría del propietario):** una ejecución abandonada sin haberse vinculado no anula el sello de otra que cubre la rama, y sin nombre de rama (abierta con HEAD suelto) no aplica a ninguna; donde ningún sello cubre, sigue contando. El rechazo por una ejecución abierta sin vincular nombra `cycle abandon` cuando un sello cubre la rama. **Precisión (pendiente de auditoría del propietario):** `cycle apply --phase record` admite `--base <ref>` con el mismo significado y validación que `change new` (otras fases lo rechazan) y exige desde esa base la misma cobertura que `change new --refresh`; el rechazo que tiene una salida con otra base de entrega (la rama sobre la que se abrió, si va por delante, o en el tronco el commit desde el que QA leyó) la nombra tras comprobar que certifica. Tronco es estar en la rama de la base de entrega por defecto habiendo abierto contra ella: nombrar la rama propia o `HEAD` al abrir no lo es. Una cápsula de revisión de rama solo admite como `--base` la base de QA de la ejecución: desde antes, el diff oculta lo que la rama revierte o borra. Las bases de slice no cambian.
6. **Exención.** `Change-Record: none` no certifica. Con el protocolo exigido o con estado aplicable, solo exime si todos los commits del rango que no son de fusión llevan el trailer y no hay una ejecución aplicable incompleta, limitada o no entregable. Sin protocolo la detección no cambia. Límite: el contenido resuelto en un commit de fusión no queda cubierto por esta regla.
7. **Abandono.** `cycle abandon` ordinario solo admite ejecuciones sin sellar, desde su checkout. Un checkout se da por desaparecido únicamente si su ruta no existe (inaccesible no cuenta), ningún worktree registrado le corresponde (tampoco una entrada pendiente de podar) y ni el checkout actual ni otro worktree registrado conservan el estado de la ejecución. Ante duda se rechaza y se indica `git worktree repair` o `prune` (con `unlock` antes si la entrada está bloqueada). Si desapareció, solo procede la recuperación administrativa explícita `--checkout-lost`, terminal y no certificable, que conserva la evidencia disponible; es la única vía para una ejecución sellada. Una ejecución abandonada no completa sello, docs, retro, cierre ni certificación, aunque su checkout reaparezca. El rechazo por pareja suspendida nombra `cycle abandon`.
8. **Congelación.** Cambiar el permiso de ejecución de un archivo tras el sello es un cambio técnico, donde el sistema de archivos lo exprese.
9. **Límites.** Un clon limpio o la CI no tienen estado local y `change validate` no puede probar allí que hubo sello. No se introduce certificación externa. Ninguna de estas reglas añade sensores ni pruebas tras el sello, llamadas a modelos ni configuración manual.

### Enmienda · 25-12-2026 · frecuencia de la suite completa

Aprobada por el propietario al ver que repetir la suite completa en cada ronda de corrección era el mayor costo observado (mediana de unos 10 minutos por ejecución en el CLI).

- EJE-07 rige las instrucciones de implementador, revisores y controlador. Vive en el registry (R3); el CLI no observa las pruebas que un agente lanza por fuera de `awm` y no afirma hacerlo cumplir.
- Los revisores conservan su juicio (EJE-05): por defecto no relanzan la suite completa; si la necesitan, la ejecutan y dicen por qué.
- No relaja QA-04 ni CAC-04: cuando QA pide el conjunto completo, se ejecuta completo.
- Costo aceptado: una regresión en otra zona se detecta al final, no en la ronda que la introdujo. La CI del repositorio sigue corriendo en cada push.

### Enmienda · 24-12-2026 · sin reutilización de resultados

Aprobada por el propietario tras S7: **A estricta** y alcance reducido de S8. Prevalece sobre cualquier texto de este diseño que describa reutilización.

- Ningún resultado anterior satisface una obligación: cada solicitud ejecuta su control y registra la causa. Vale para sensores, comandos arbitrarios y recibos.
- Un recibo de sensores certifica solo el commit que se verificó. Cualquier commit posterior fuera de `docs/changes/` exige ejecutar de nuevo; las mediciones por patrones dejan de relajar esa regla.
- Causa: patrones de archivos, huella de comando y lockfile no demuestran equivalencia. Se reprodujeron resultados viejos aprobados desde caché, incluso con un paquete en la raíz.
- No se implementan declaraciones de entradas por proyecto, cierre enumerado por herramienta ni caché incremental. Ampliar esto requiere nueva aprobación.
- Siguen sin decidir: si la regla alcanza a las cachés internas de las herramientas (ESLint `--cache`), cómo declarar cambios documentales posteriores al sello (S9, S11) y la admisión ligada a generación que aprueba sin ejecutar (S8 no la modifica).

## 1. Contrato funcional

Cada fila establece un comportamiento observable. Los identificadores VAL de la sección 8 son sus pruebas de aceptación. Los PEN de la sección 7 delimitan decisiones técnicas propuestas y trabajo excluido.

| ID | Condición y resultado exigido |
|---|---|
| ENT-01 | Cuando se inicia una idea, el orquestador conservará la conversación, las alternativas y la aprobación de requisitos, también por voz. |
| ENT-02 | Antes de diseñar o planificar, el adaptador de arranque acreditará la sesión y las instrucciones cargadas sin sensores. Un cambio de huella exige una sesión nueva verificada. |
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
| EJE-04 | En un slice del ciclo completo se exigirán implementación, revisión de especificación y revisión técnica en orden, con identidades distintas. Sin journal, los dictámenes se acreditan según sección 3.2. |
| EJE-05 | La evidencia de otro rol se entregará como información y no satisfará por sí sola una obligación. Cada revisor decidirá qué ejecutar y emitirá su propio juicio. |
| EJE-06 | Tras una corrección, se revisarán el hallazgo, dependencias y efectos. Si el riesgo supera ese límite se ampliará el examen y se renovarán los dictámenes afectados. |
| EJE-07 | Al implementar o corregir un slice se ejecutarán sus pruebas declaradas, las afectadas por el cambio y sus sensores, no la suite completa. La suite completa se ejecutará una vez sobre el candidato que se va a sellar, y de nuevo solo si ese candidato cambia. Un cambio en código compartido entre slices la adelanta y el informe dice por qué. |
| QA-01 | Tras el último slice, la revisión general examinará integración, arquitectura, compatibilidad, instalación, migración, rendimiento pertinente y preparación de entrega. |
| QA-02 | Al evaluar fidelidad, Track A identificará requisitos o pruebas ausentes y comportamiento ajeno al alcance. |
| QA-03 | En Track B se conservarán robustez y seguridad, lógica, eficacia de pruebas y, cuando proceda, fidelidad visual. Se preservará la independencia de las perspectivas. |
| QA-04 | Al verificar la rama, cada obligación completa exigirá evidencia completa vigente. Un resultado parcial nunca la sustituirá. |
| QA-05 | Una aprobación requiere dictámenes válidos para el candidato y ningún bloqueo pendiente. Cada hallazgo conserva impacto y ubicación o reproducción. El grado de certificación de sensores se registra por separado. |
| QA-06 | Tras el retiro autorizado de artefactos Stitch y la verificación del candidato final, el CLI sellará la versión técnica. Solo admitirá las operaciones de la tabla de la sección 6. |
| DOC-01 | Cuando haya cambios en guías, el CLI aplicará únicamente los de rutas aprobadas en la política del repositorio. Sin permiso, registrará lo pendiente sin editar. |
| DOC-02 | Tras la aprobación, modificar solo texto informativo permitido producirá cero procesos de sensores y cero repeticiones de pruebas. |
| DOC-03 | Si un repositorio consume Markdown como entrada técnica, su política local protegerá esas rutas. La extensión sola no decidirá el permiso. |
| RET-01 | Al iniciar la retro se consultarán hallazgos y evidencia existentes. Se distinguirá una revisión limpia de una que no devolvió resultado. |
| RET-02 | Durante toda la retro se lanzarán cero sensores y cero pruebas, incluidos los disparados por admisión o hooks de AWM. |
| RET-03 | Si un agente intenta escribir fuera de destinos de aprendizaje autorizados, el mecanismo de escritura lo rechazará. Sin destinos no habrá escritura del agente. |
| RET-04 | Si se necesita mutar un marcador, archivo histórico o registro operativo, se exigirá permiso propio para cada operación. |
| RET-05 | Si surge una regla automática útil, se podrá proponer por un canal permitido. Su implementación y prueba pertenecerán a otro desarrollo. |
| RET-06 | En los flujos que lo requieran, el CLI archivará los hallazgos operativos y pondrá el marcador de retro una sola vez. La comprobación del archivo de auditoría será informativa. |
| PRO-01 | El cierre mantendrá la versión sellada, su grado de certificación y la entrega elegida sin nuevas pruebas ni sensores. Si cambia una entrada técnica se volverá a ejecución y QA. |
| PRO-02 | Una ejecución mantendrá el mismo runId desde el checkout inicial hasta el worktree de entrega. Solo la rama de destino versionará el archivo. Una ausencia en retro se informa en el Change Record si aplica. |
| PRO-03 | AWM solo garantiza el recorrido que controla. No impide un merge externo. Esta entrega no configura protección de ramas. |
| CAC-01 | Ninguna obligación se dará por cumplida con un resultado anterior mientras no pueda demostrarse la equivalencia de todo lo que lo determina. Hoy no puede demostrarse para ningún control. |
| CAC-02 | Dos solicitudes del mismo control ejecutarán cada una su proceso y quedará registrada la causa de no reutilizar. |
| CAC-03 | Si el recibo coincide pero registra fallo, interrupción o garantía insuficiente, no satisfará la obligación. |
| CAC-04 | Cuando QA pida el conjunto completo se ejecutará completo. Las ejecuciones de slices anteriores no lo acreditan. |
| CAC-05 | Por cada solicitud se registrará la razón de ejecutar u omitir, también en preflight y admisión. |
| CAC-06 | Si cambia el candidato tras QA, se contrastarán los cambios reales con lo aprobado. Ante una diferencia técnica o aprobación no verificable, se detendrá la entrega sin lanzar sensores. |
| LED-01 | Por revisión se conservarán ejecución, fase, alcance, rol, lente, ronda, versión y resultado, incluidas revisiones sin hallazgos e interrumpidas. |
| LED-02 | Al reconciliar hallazgos se preservará cada autoría. Solo se atribuirá coincidencia o exclusividad con causa confirmada y exposición comparable. |
| LED-03 | Al medir llamadas, costo, tokens, caché y duración se distinguirán valores ausentes, tiempos paralelos y totales ya contabilizados. |
| LED-04 | Al recuperar contexto se registrarán identificadores, tamaño, motivo y reutilización. Al leer registros antiguos se conservarán los desconocidos. |
| LED-05 | Al reanudar o archivar el ledger, cada evento conservará su identidad y aparecerá una vez en el mismo archivo de auditoría hasta el cierre. |
| OBS-01 | Al empezar se fijarán las expectativas aplicables. Una decisión posterior añadirá su condición y origen sin reescribir el pasado. |
| OBS-02 | Ante cada resultado se distinguirán hechos observados por el CLI, evidencia del proveedor y declaraciones del agente. La captura no añadirá bloqueos de fase. |
| OBS-03 | Para cada solicitud se podrá localizar su ejecución real y explicar su causa. |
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
| `commands/sensors/run.ts` exige `useCache` y excluye `readOnly` | Se retira la caché de resultados. Cada solicitud ejecuta y declara su causa. |
| `core/admission/registry-contracts.ts` puede pedir `all: true, readOnly: true` | Admisión y preflight consumen prueba equivalente o verifican lo necesario antes de QA. Tras QA consultan la aprobación congelada. |
| Ledger local por rama y journal opcional | Se mantiene el almacenamiento operativo local. Solo la proyección saneada por ejecución se versiona. El journal sigue siendo opcional donde ya lo era. |
| El Change Record enlaza un recibo a un commit | Se preserva el commit técnico certificado y se comprueban los cambios posteriores permitidos. Nunca se finge una ejecución en el commit documental. |

## 3. Entrada y preparación del trabajo

### 3.1 Arranque verificable · B1

S1 proporciona el lector y la verificación. El adaptador de sesión genera la prueba de entrega y el CLI la registra. Ante una actualización, el nuevo arranque debe tener un launchId distinto y las huellas vigentes de las fuentes afectadas. R1 conecta el adaptador de arranque del proveedor con las entradas al orquestador, brainstorming y planificación directa. El adaptador, al recibir el evento de nueva sesión del host, pide al CLI una identidad de arranque y le devuelve las huellas de los recursos efectivamente suministrados. El CLI escribe en su estado privado de sesión un recibo `sessionId, launchId, provider, rootId, cliVersion, registryCommits, resourceDigests, issuedAt, assurance`. La identidad de la sesión y el canal de respuesta proceden del host o del lanzador controlado, nunca de un parámetro del agente. Un evento de reanudación conserva su identidad.

**Identidad activa por proveedor (ENT-02).** Claude Code expone `CLAUDE_CODE_SESSION_ID` en Bash y hooks. Cotejarlo con `session_id` del evento de arranque. En Codex App Server tomar `thread.id` de `thread/started` y contrastarlo con el hilo activo del lanzador. `thread/resume` conserva ese hilo. En Cursor usar `conversation_id` de `sessionStart`, recogido por `hooks/cursor-session-start`. En los tres, enlazar la identidad con el recibo del host en esa raíz. Una variable exportada, un ID escrito por el agente o una reanudación no prueban entrega nueva. Si faltan datos o discrepan, aplicar la alternativa de lanzador o borrador.

El preflight estático compara recibo, sesión activa y contratos vigentes. Si cambió una instrucción durante la sesión, volver a leer el disco no renueva el acuse. Se exige otro arranque con huellas actuales. Una declaración por `observe`, un hook que solo informa del arranque, un recibo copiado o una señal sin procedencia quedan sin verificar. Si el proveedor carece de canal verificable, usar el lanzador que entrega el paquete durante una nueva sesión o conservar el borrador sin acreditar recarga. Se certifica la entrega del paquete, nunca la comprensión del modelo. Sin sensores ni llamadas adicionales al modelo.

Kernel válido permite selección. El legado conserva contexto completo y ofrece migración explícita. Un índice parcial no puede elegir tarjetas. Preservar las fuentes completas y seguir las restricciones actuales de admisión. AWM no toca la constitución al actualizarse. Las decisiones sin conexión y con versión fija se detallan en la sección 7.

Para planes nuevos, extender el validador con un contrato de autoría optativo identificado por una marca de documento fuera del JSON. El escritor actualizado siempre emite la marca. Dentro de `Surfaces` se usa una línea `Impacto | límite | interfaz | consumidores`, con `interno` para una interfaz privada. En `Evidence` se indica `Prueba | ID | fallo observable | comando` por requisito. Comprobar identificadores, localizadores, dependencia, cobertura y forma. El revisor contrasta la suficiencia con el comportamiento exigido. Mantener interpretación v1/v2 original para planes históricos, sin inventar campos del manifiesto ni alterar el enrutamiento.

**Entrega por rol.** Mantener Evidence Capsule v1 del registry como fuente normativa de campos y permisos. El CLI resuelve una base efímera por `executionDigest + planDigest + slice + base + candidato + versión de fuentes`. El candidato incluye índice Git, árbol de trabajo y archivos nuevos pertinentes. Cambios en una fuente o en el candidato invalidan las proyecciones afectadas. Solo se comparten hechos. El implementador recibe requisitos, dependencias y fuentes. Especificación recibe cláusulas, cambio e informe permitido. Calidad recibe cambio, pruebas, sensores y restricciones. Las perspectivas finales reciben su alcance de rama. Un dato faltante provoca recuperación por ID y motivo. Si persiste la duda o hay seguridad, configuración raíz, robustez o contrato transversal, ampliar el contexto pertinente. Una referencia inexistente exige corregir el plan. No insertar el archivo de auditoría ni historiales completos.

Una corrección agrupa hallazgos solo si comparten causa y límite de prueba. Revisar el delta, sus consumidores y efectos. Si cambió el candidato, no transportar firmas antiguas ni exponer conclusiones de otros revisores como premisa. La revisión final recorre interacciones y rendimiento pertinente, incluida cualquier regresión en la ruta crítica. QA preserva los dictámenes independientes y los controles completos, incluido el caso de detectar un defecto que el mismo plan prescribía.

**Límites observados al implementar S1 (enmienda, 24-12-2026).** Estas reglas precisan los párrafos anteriores y prevalecen sobre ellos.

- **Claude Code** es el único proveedor que puede acreditar `current`. Se rechaza el recibo cuando la sesión ya tiene turnos del modelo.
- **Codex** recibe el evento `SessionStart` con el primer turno, después de haber leído las instrucciones. Ese canal no demuestra qué versión se entregó. Sirve para detectar obsolescencia (`reload-required`), pero nunca produce `current`. Se usa el hook en lugar de `thread/started`, porque no hay un lanzador controlado.
- **Cursor** no expone la identidad de la conversación a los comandos. Queda `unverified`.
- **Límite local.** Un proceso de la misma cuenta que fabrique el estado del host no se puede distinguir mediante comprobaciones locales. El recibo protege frente a la autoacreditación accidental o trivial, no frente a una falsificación deliberada.
- R1 solo puede exigir `entry.accepted` en Claude Code. En los demás conserva el borrador sin acreditar recarga.

### 3.2 Dictamen nativo sin journal · B3

**Reserva.** Al preparar la cápsula de revisión, S5 reserva una sola obligación con `runId, scope, role, lens, round, candidateDigest, dispatchId, implementerId, provider, sessionId` y `planDigest` cuando exista. El candidato cubre base, árbol, índice y cambios sin commit. El controlador genera un UUID v4 por despacho e incluye `AWM-DISPATCH/1 <dispatchId>` al inicio del encargo. Vincula esa entrada al hijo identificado por el host, sin asignar por orden de llegada. El ID devuelto en la respuesta solo confirma una asociación verificable por separado. Antes de reservar la revisión, el controlador debe conocer la identidad del implementador. Para un implementador delegado, asignar previamente un dispatchId de implementación con la misma cabecera. El fin de ese despacho registra identidad, sin crear obligación de dictamen ni recibo de revisor.

**Salida del revisor (R3).** Después de los hallazgos, terminar con una sola línea como la siguiente. El controlador solo acepta el bloque final `AWM-VERDICT/1` seguido de un espacio y de un objeto JSON de tres claves exactas, sin duplicados ni texto posterior. Límite de 4096 bytes UTF-8 para la línea. Rechazar bloques múltiples, truncados o con claves desconocidas.

```text
AWM-VERDICT/1 {"dispatchId":"4aea672b-b36a-40fc-9c95-9af44685a201","result":"clean","findingIds":[]}
```

Exigir el UUID reservado, `result` en `clean`, `changes-requested` o `interrupted` y hasta 32 referencias únicas de 1–96 caracteres `[A-Za-z0-9._:-]` a hallazgos de esa revisión. `clean` exige lista vacía, `changes-requested` exige al menos una referencia. No truncar para aprobar. Identidad, rol, garantía y candidato proceden de la reserva y del host. El revisor no puede declararlos.

**Compatibilidad de los informes.** Solo en revisión nativa con reserva v1, separar la línea final antes de interpretar el cuerpo con el contrato de cada rol. El JSON de QA debe seguir siendo JSON válido. Contrastar ambos resultados. `clean` indica aprobación sin correcciones requeridas. Conservar observaciones menores admisibles en el cuerpo y el ledger. `findingIds` referencia únicamente correcciones exigidas, con el ID del informe o `F1`, `F2` por orden dentro del despacho cuando el formato carece de ID. Ante contradicción, no acreditar. `NEEDS_CONTEXT` conserva sus tres líneas exactas y deja la obligación pendiente. No cambiar los formatos históricos.

| Proveedor y entrada de S5 | Campo de dictamen | Vínculo independiente con el despacho | Garantía máxima de esta vía |
|---|---|---|---|
| Claude Code · [SubagentStop](https://code.claude.com/docs/en/hooks#subagentstop) | `last_assistant_message`, incluido el informe si ya viene normalizado según [SubagentStopHookInput](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk/v/0.3.357) | Emparejar `SubagentStart` y fin por `session_id, agent_id`. Validar el encargo inicial en `agent_transcript_path`. La falta de la última línea no invalida el fin observado. | `local-bound` con captura local cotejada |
| Claude Code desde 2.1.271 · [PostToolUse](https://code.claude.com/docs/en/hooks#posttooluse) para `SubagentHandback` | `tool_input.message` cuando el host expone ese evento | Asociar `tool_use_id` al mismo hijo y sesión, esperar `SubagentStop` y descartar contradicciones con la llamada si ya es visible. Si llega también el informe normalizado, exigir el mismo bloque. | `local-bound` tras el fin, nunca por la llamada aislada |
| Codex · [App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md), `item/completed` y `turn/completed` | `item.text` del `agentMessage` final del turno completado, sin concatenar deltas | El [ítem](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/ThreadItem.ts) `collabAgentToolCall` del padre vincula `prompt` con el ID del encargo y un único hijo en `receiverThreadIds`. Verificar `parentThreadId`, hijo y turno exactos. | `provider-bound` en canal directo del host, `local-bound` al releer mediante `thread/read` con `includeTurns: true` |
| Cursor · [SDK 1.7.0](https://www.npmjs.com/package/@cursor/sdk/v/1.7.0), `LocalRunStreamEvent` en `dist/esm/messages.d.ts` | En `sdk_message` de `message.type=assistant`, último bloque de texto en `message.message.content[].text`. `result.status=finished` confirma fin y no contiene el dictamen. | Solo si el lanzador ya controla el stream exclusivo del revisor. Asociar `agentId, runId` del SDK al despacho al lanzar y cotejar `agent_id, run_id` internos. Distinguir ese run del ciclo AWM. | `local-bound` en ese canal |
| Cursor IDE · [`subagentStop`](https://cursor.com/docs/hooks) | `status=completed` y bloque literal de la última respuesta del hijo en `agent_transcript_path`. `summary` puede estar resumido. | `conversation_id` y cabecera de `task` contra reserva y encargo inicial. El transcript individual identifica la ejecución del hijo aunque falte `agent_id`. | `local-bound` si se cumplen todas las comprobaciones |

**Claude Code · mensaje de fin.** Instalar inicio, fin y el matcher de Handback con el protocolo activo. En `model-policy hook-event` leer stdin acotado una vez y separar dictamen y routing antes de consultar política, mapeos o prefijo `awm-`. El par local del ciclo no depende de claves de routing, journal ni custodia durable. Verificar que el transcript sea regular, del proyecto, sesión e hijo esperados bajo la raíz del host, sin enlaces. Cotejar en memoria el encargo inicial con la reserva. Sin esa vinculación no se acredita el despacho.

La fuente es `SubagentStop.last_assistant_message` o el Handback correlacionado y confirmado al terminar. Si faltan ambos, el transcript solo no acredita y se registra `presence-only`. La [advertencia sobre Stop](https://code.claude.com/docs/en/hooks#stop) describe escrituras diferidas de `transcript_path`. Cubrir defensivamente el mismo riesgo en `agent_transcript_path` sin darlo por demostrado.

- Con encargo verificado y retorno válido, acreditar de inmediato aunque falte la última línea del transcript. No confundir un mensaje intermedio, una herramienta o una línea aún incompleta con el final. No esperar ni pedir otra revisión.
- Si ya consta un final identificable del mismo despacho, contrastar cuerpo y bloque o el informe Handback correspondiente. Un final distinto, incluso sin bloque válido, invalida el recibo. Un duplicado idéntico es idempotente. Ante un conflicto observado después y antes del sello, S9 deniega la aprobación. No exigir una nueva lectura completa para confirmar un acierto.

**Cursor IDE · identidad y resultado.** S5 instala `awm hooks cursor-subagent-stop` para `subagentStop`. El contrato se comprueba por versión del host. No presuponer que `summary` es el mensaje literal ni inventar un ID de agente. El controlador aplica estas reglas también al identificar al implementador delegado, que recibe cabecera de despacho pero nunca emite un dictamen.

1. Exigir el evento de fin correcto, `status=completed`, la sesión registrada y el encabezado exacto `AWM-DISPATCH/1 <dispatchId>` en `task`. Verificar el mismo encargo al inicio del transcript del hijo. Ningún ID extraído solo de la respuesta vincula el trabajo.
2. Resolver `agent_transcript_path` dentro del almacenamiento de la conversación que controla Cursor. Comprobar archivo regular sin enlaces, pertenencia al proyecto y sesión y que sea individual y distinto del padre. En el estado privado asignar una identidad opaca estable por conversación y archivo de hijo, comprobando ruta canónica e identidad física. Detectar sustitución y alias. No derivar identidad de rol, texto, ruta sin validar o dispatchId. Si implementó el padre, su identidad es la sesión principal observada. Si delegó, registrar primero el hijo implementador. Rechazar su reutilización como revisor o la de un revisor anterior. Esta garantía local distingue ejecuciones acreditadas por el host, sin afirmar identidad global del modelo.
3. Leer de forma acotada el mensaje final del asistente de ese hijo. Exigir el contrato completo de R3, incluido el bloque terminal. Ignorar como fuente de aprobación un `summary` ausente, abreviado o libre. Si contiene un bloque completo, debe coincidir con el del transcript. Nunca extraer un veredicto del prompt, del texto citado ni de un resumen por similitud. Ante conflicto, rechazar.
4. Sin identidad verificable, estado de éxito o resultado literal, no hay aprobación. Si solo falta que termine de escribirse el archivo, conservar la reserva y reconsultar localmente al consumirla, sin redespacho. Vincular la relectura a la misma identidad de archivo, prefijo ya verificado, reserva y candidato. Si el archivo cambia de identidad o se reescribe el prefijo, no aceptar la nueva respuesta. Antes de declarar compatible una versión del IDE, contrastar T8 con un par evento/transcript anonimizado de esa versión y documentar el formato y sus límites. Una fixture sintética prueba el adaptador, no acredita soporte del host.

**Codex · elección de canal.** El [esquema de SubagentStop](https://github.com/openai/codex/blob/main/codex-rs/hooks/schema/generated/subagent-stop.command.input.schema.json) expone `agent_id`, `turn_id` y `last_assistant_message` anulable. Carece del encargo original que asocia el hijo a la reserva. Mantener App Server como única vía de acreditación en esta entrega. Un hook aislado no sustituye la relación padre, hijo y turno ni crea un segundo recibo.

**Ubicación de la reserva.** S4 mantiene un índice privado por proveedor y sesión en el directorio Git común según la sección 4. S5 usa el checkout donde corre el hook solo para encontrar ese directorio. El propietario vinculado determina el worktree del candidato, la rama y el destino del recibo. Una sesión ambigua, un evento sin reserva o un checkout de otro clon no autorizan escritura. Sin `--cwd` debe funcionar desde el checkout de origen. Esto no relaja `resume`.

**Límite local.** El controlador admite solo eventos del canal instalado vinculados a reserva, identidad y encargo observados. No basta invocar el comando con un JSON o aportar una ruta. `local-bound` presupone integridad del host local y no atestigua frente a quien controle su estado. No registrar mensajes, prompts, rutas del transcript ni datos brutos en errores, ledger o recibos.

**Persistencia y consumo.** Solo el controlador escribe de forma atómica `.awm/evidence/cycles/<runId>/verdicts/<dispatchId>.json` con la reserva, `reviewerId, result, findingIds, receivedAt, assurance` y los identificadores validados del evento. Contrastar con el registro privado de despacho y retorno, independiente de la telemetría. Un archivo aislado, `observe` o una respuesta copiada son `unverified`. Deduplicar resultados idénticos, invalidar ante conflicto, interrupción del host o correlación ambigua. Solo `clean` verificado satisface la obligación. S6 invalida los recibos afectados tras una corrección. S9 exige identidades distintas entre revisores y respecto del implementador, rol, orden, ronda, candidato vigente y ausencia de bloqueos. Con journal se conserva su autoridad.

**Consecuencia para el propietario.** Antes del despacho, mostrar la capacidad efectiva si la ruta requiere dictamen. Si en esa instalación no se pueden vincular identidad y dictamen, el ciclo puede conservar su trabajo pero la obligación queda pendiente y S9 deniega el sello. Para cerrar, usar una integración observable que revise el mismo candidato o decidir por separado ampliar el soporte. `not_certified` solo limita la certificación de sensores y nunca sustituye una revisión. No instalar un SDK, repetir llamadas al modelo ni imponer revisiones a flujos exentos para compensar la falta de canal.

## 4. Índice de flujos y archivo único

**Fuente de expectativas.** Incorporar bloques de datos delimitados `AWM:FLOW v1` en los skills que ya definen `development-process` y `systematic-debugging`. Cada bloque declara `flowId, revision, steps[]`. Cada paso incluye ID estable, fase, predecesores, alternativas, multiplicidad, condición en un vocabulario cerrado y tipo `required | conditional | optional`. No evaluar código ni interpretar Markdown libre para resolver una condición. El CLI compone el índice de los bloques instalados. El registry prueba en la misma entrega que sus tablas de enrutamiento y operaciones coinciden con los IDs y aristas declarados. Las excepciones de proyecto son datos explícitos, acotados a un flujo, con razón y procedencia. Nunca se infieren de la ausencia de eventos.

El primer evento conserva el subconjunto completo del flujo seleccionado, su revisión y las excepciones aplicables, incluidas ramas alternativas. Las decisiones posteriores añaden hechos como `plan.present`, `route.tdd` o `slice.created`. Los pasos repetibles se instancian por ID de slice y ronda. Antes de conocer el plan, el identificador de ejecución ya existe. Si no se identifica la variante, conservar `unknown` y la razón. Una versión nueva del registry no reinterpreta ejecuciones antiguas. Un cambio de reglas en curso registra un nuevo tramo con enlace al anterior y sus condiciones de vigencia.

| Situación | Qué podrá concluir un auditor externo |
|---|---|
| El ciclo completo exige revisión técnica, hay inicio y no hay resultado | Falta evidencia de terminación. No se declara que nunca se ejecutó. |
| Debugging tomó la ruta directa a TDD prevista por la regla | La escritura de plan no aplicaba. |
| El proyecto excluye un paso con razón registrada | Se conoce la excepción y se puede revisar su fundamento. |
| No se capturó la condición que decide el camino | Aplicabilidad desconocida. No contar como incumplimiento ni como éxito. |

**Condiciones del índice · I2.** La gramática compartida con R1 usa hechos tipados de ruta, plan, trabajo, UI, revisión, custodia, entrega y política. `when` admite un hecho, `all`, `any` y `not` con tres valores. Una corrección en debugging requiere TDD tanto si se escribe plan como si se pasa directamente a TDD. Un diagnóstico sin corrección no lo exige. Un hecho no observado conserva incertidumbre. El anexo fija tablas y ejemplo.

**Persistencia propuesta.** `docs/awm/audit/<runId>.jsonl`, un único archivo Git por ejecución. `runId` es un UUID asignado una vez al comenzar, independiente del nombre de rama, proveedor, PR y plan. La reanudación exige identificador explícito o vínculo inequívoco del controlador y una raíz con custodia activa. Si es ambiguo, no mezclar ciclos. Usar el mecanismo de escritura del ledger y su raíz canónica. `.awm/ledger` conserva su función operativa y su política de exclusión Git. Ni el archivo versionado ni el texto del agente pueden otorgar permisos, aprobar QA o validar la caché.

| Familia | Datos mínimos y procedencia |
|---|---|
| Sobre común | `schema=awm-audit/v1`, `runId`, `branch` (rama efectiva saneada en ese instante, null y commit si HEAD está separado), `seq`, `eventId`, hora UTC, origen `cli / provider / agent`, tipo, fase, paso, referencia de candidato, identificadores disponibles. Ausencia explícita para datos desconocidos. |
| `run.open / route / plan.bound` | Versiones y digest del índice, reglas efectivas, decisiones, base y referencia a plan opcional. Guardar IDs y datos estructurados, sin copiar el plan. |
| `check.request / check.result` | Solicitud, comando lógico y parámetros seguros, garantía, alcance, productor, resultado, salida numérica o señal, duración, razón, referencia a recibo. Incluir reintentos y controles omitidos. |
| `review.start / review.end / finding / resolution` | ID de revisión, rol y lente, ronda, versión defectuosa, severidad, evidencia por referencia, resolución y causa confirmada. Separar limpio, interrumpido y sin respuesta. |
| `context / usage` | Fuentes solicitadas y recuperadas, bytes, ampliaciones, política y modelo observado, llamadas, tokens de entrada, salida, lectura y escritura de caché, moneda, costo informado, duración y origen de cada dato. |
| `qa.approved / phase.end / run.close` | Identidad técnica y resultado observado de fases aplicables, archivo operativo, decisión de entrega y tiempo de captura medido. No afirmar que un push o merge futuro ocurrió. |

**Ubicación del cursor (enmienda de implementación S4, 24-12-2026).** El cursor de custodia vive solo en `<git-common-dir>/awm/cycles/<runId>/owner.json`. Donde §6.3 y §9 citan `L/cursor.json` o el cursor bajo `.awm/evidence/`, se refieren a ese archivo. `L/` conserva el estado de fase y la aprobación, no un segundo cursor.

**Traspaso de raíz · B2 e I4.** Antes de crear el worktree, `open` asigna el UUID y reserva en `<git-common-dir>/awm/cycles/<runId>/owner.json` la identidad del repositorio, checkout emisor, rama, base, generación, cursor y protocolo. Este estado local no se versiona. Al vincular la sesión, indexar `provider + sessionId` bajo `<git-common-dir>/awm/cycles/sessions/` mediante una clave opaca segura. Referenciar runId y generación de `owner.json`, que sigue siendo la única autoridad. Publicar el índice por creación exclusiva o comparación de generación al hacer bind o recuperar bajo el bloqueo del ciclo. Exigir destino `bound`, generación vigente y coincidencia de raíz Git común y sesión. Rechazar colisiones activas, punteros obsoletos y estados intermedios. Al finalizar, retirar el índice de esa generación.

Mientras no haya rama de ejecución, la cabecera y los eventos se acumulan en una cola provisional privada del mismo ciclo. El checkout principal no crea una copia Git de la auditoría.

1. El controlador crea el worktree y solicita `awm cycle bind --run <id> --worktree <ruta>`. Verificar directorio Git común real, alta en Git, base, rama, pertenencia del emisor y destino sin otro propietario. Sin worktree adicional se vincula explícitamente el checkout actual.
2. Bajo exclusión por runId, pasar de `pending` a `moving`, suspender anexos del origen y materializar el prefijo en el destino por escritura atómica sin sobrescribir contenido ajeno. Añadir evento de transferencia con ramas de origen y destino, sin reetiquetar eventos previos. Confirmar cursor y generación en `bound` y retirar la cola provisional. El índice común decide la raíz autorizada. Al cambiar de raíz, el adaptador comprueba las fuentes del destino. Si sus huellas difieren, se exige un nuevo arranque antes de continuar. No se acepta un acuse de otra raíz sin atestación de la transferencia por el controlador. La única historia activa queda en el archivo del destino.
3. Tras interrupción en `moving`, recuperar solo si coinciden destino, evento y prefijo. Repetir bind no duplica eventos. Rechazar clon independiente, prefijo divergente y escritor obsoleto. `resume` no transfiere permisos y exige la raíz vinculada. `AWM_RUN_ID` es solo una pista. El archivo entra en Git en el orden de la sección 6.4.

La clave idempotente es `runId + productor + idOperación + tipo + ordinal`. Un reintento de escritura conserva la clave. Un nuevo intento de trabajo genera otro `idOperación`. Serializar por ejecución, verificar colisiones y publicar solo líneas completas en UTF-8. Un mismo ID con distinto contenido produce diagnóstico, nunca reemplazo. Usar un cursor operativo local recuperable para evitar recorrer el historial en cada evento. Si hay una cola incompleta tras un corte, conservar el prefijo verificado, registrar el problema fuera de la proyección y no truncar evidencia a ciegas. Evitar que un fallo del registro se invoque recursivamente. La reanudación solo reemite eventos observados que pueda identificar mientras no se haya cerrado el archivo. No reconstruir actividad por conjetura.

El controlador agrupa eventos observados durante llamadas ya existentes. En consultas de solo lectura devuelve metadatos acotados para que el controlador los persista fuera de esa operación. El escritor no corre dentro de la ventana observada. El cierre añade el último hecho comprobable antes de preparar el commit de auditoría. Vincularlo por árbol técnico, base, versión aprobada e ID, nunca por el hash de un commit que todavía debe contener el propio archivo. El resultado de publicación se verifica después en Git. Un único archivo versionado no puede certificar acciones externas futuras.

**Medición.** Unir revisiones y hallazgos por IDs, nunca solo por línea. Dos defectos en la misma línea siguen separados. Si el segundo revisor ya vio la corrección, no se le atribuye un falso negativo. Etiquetar coincidencias solo tras confirmar causa y exposición equivalente. Para costo elegir un único nivel por llamada, conservando agregados de proveedor separados de los hijos. Medir reloj transcurrido con tiempo monotónico y tiempo por rol por separado. No sumar intervalos solapados para estimar duración total. No inferir tokens de bytes, dólares de cuota, ni proveedor observado de una preferencia. No hay cálculo de rankings, vistas, informes, automatización externa o envío de datos.

## 5. Política común de evidencia

Separar el alcance **pedido** del trabajo **realmente ejecutado**. Un comando completo sin variante reducida puede satisfacer QA aunque lo solicitara un slice. Una selección parcial, un sensor reservado al cierre y un éxito sin resultados no lo hacen. El conjunto final debe cubrir todos los controles aplicables del manifiesto y el nivel de garantía requerido.

1. Resolver en la raíz real el contrato del pack y ejecutar cada control solicitado. No existe respuesta desde un resultado anterior (enmienda 24-12-2026).
2. `evidence verify` aporta correspondencia, sin cambiar el significado de `match`. Se comprueba además que el resultado terminó conforme al contrato. Un fallo, una interrupción o un RED esperado nunca acreditan éxito. Conservar sus diagnósticos.
3. Registrar por solicitud la causa, el origen y si hubo proceso. La causa de no reutilizar es `unknown-inputs`, con detalle cerrado `arbitrary-command`, `inputs-not-enumerable` o `no-input-contract`; lo no ejecutado conserva `deferred`.
4. Las consultas estrictamente de lectura ejecutan bajo la observación de no mutación vigente y no escriben caché ni bloqueos.
5. Los recibos anteriores siguen legibles y no ganan garantías. La opción `--no-cache` se sigue aceptando y no cambia nada.

| Al pedir el control | Antes de aprobar QA | Después de aprobar QA |
|---|---|---|
| Existe un éxito anterior | Ejecutar de nuevo y registrar la causa | Verificar aprobación y delta permitido, sin procesos |
| Cambia entrada técnica | Ejecutar lo exigible | Impedir la escritura gestionada o detener la entrega y volver a ejecución y QA |
| Solo cambia documentación permitida | Ejecutar lo que se pida | Continuar sin procesos de prueba ni sensores; el cambio queda declarado como no re-verificado (pendiente de decisión del propietario) |

## 6. Última frontera técnica

### 6.1 Antes de sellar · B5, B6

S9 implementa `awm cycle policy propose`. Expone al dueño el diff de rutas exactas e impacto sin escribir en el árbol. Solo tras la aprobación explícita del propietario para ese contenido y ese repositorio, `awm cycle policy accept` escribe y versiona `docs/awm/workflow.json` antes de QA. S9 prepara y prueba la política de Kodria/agentic-workflow. R1 hace lo mismo para Kodria/awm-baseline-registry. El dueño decide en cada repositorio. La aprobación se conserva con esa versión. Una ampliación de permisos exige revisión de la nueva política antes de QA. Sin aprobación se omite la escritura. No se infiere permiso de la ubicación, el plan o la extensión.

**Stitch.** R3 completa el examen visual mientras los artefactos existen, adelanta la elección de entrega y aplica la retirada solo a pantallas `completed` expresamente autorizadas para integrar. Conservar pendientes, descartes de limpieza y trabajo no destinado a integración. Si procede, retirar exclusivamente los pares `.stitch/designs/<slug>.html` y `.png` aprobados y hacer el commit de limpieza **antes** de la verificación técnica definitiva. Reconciliar cambios, dictámenes y recibo contra ese candidato. Mantener el dictamen visual referido a los artefactos examinados como antecedente, no como aprobación automática del nuevo candidato. Nunca retirar archivos desde finishing después de sellar.

S9 liga el sello local a `runId`, protocolo, raíz, base, commit técnico limpio Q, árbol y entradas, huella de política, identidad de plan o flujo y dictámenes. Rechaza bloqueos abiertos y verifica el origen del modo contra el manifiesto versionado del candidato. La única diferencia entre las dos variantes es la certificación de sensores.

| Autoridad comprobada | Datos y resultado del sello | Entrega |
|---|---|---|
| Hay sensores AWM aplicables | `certified` exige recibo completo válido para Q, digest y `overall=pass` | Si falta o falla, denegar sello. No degradar a limitado. |
| Manifiesto válido `opt-out` o `native-gate` sin sensores AWM aplicables | `limited` contiene modo, motivo declarado, huella del manifiesto, Q, `overall=not_certified` y referencia de recibo nula | Admitir cierre limitado con advertencia en CLI, auditoría si está disponible y cuerpo de PR/MR si existe. Conservar cualquier verificación nativa exigida. |
| Modo ausente, inválido, ambiguo, fallo o ejecución incompleta | Sin sello | No tratar como exclusión voluntaria. |

Conservar el resultado de sensores original, incluso `skipped` si procede, separado del nivel del sello. La admisión distingue la política limitada verificada de un simple valor `not_certified`. Para el protocolo v1, `core/admission/index.ts` y `registry-contracts.ts` transportan `sensorEvidence=declared-limited` únicamente con modo, razón y huella comprobados. Para el registry opt-out mantienen `r8-registry-opt-out`. Distinguir autoridad operativa para continuar de certificación de sensores. Actualizar también el lector de respuestas de admisión y la custodia al reanudar. El preflight puede seguir informando `ungated` o `native_gate`. No convertirlo en verde. Para registry de contenido se conserva R8, incluidos todos los sensores explícitamente deshabilitados y las pruebas versionadas de `validate` y `auto-tag` sobre el SHA exigido para liberar contenido. El cierre local limitado no concede autorización de publicación. Sin recibo se conserva la ruta ya prevista por finishing, sin Change Record certificado, digest inventado ni trailer para ocultar su ausencia. `changes list` muestra `missing`. El aviso por auditoría ausente se informa al usuario si no hay Change Record.

### 6.2 Estado de fase y hook · B4, B7

S8 inicia y S9 completa un único lector para admisión, watch, hooks y cierre. S11 negocia `quality-evidence/v1` con el registry en open y fija versiones y generación en el índice de custodia. Una referencia operativa bajo `.awm/evidence/cycles/<runId>/` distingue `active → sealing → sealed → closed` de la proyección pública. Entrar en `sealing` antes de publicar el sello. Tras persistirlo, registrar `sealed` y solo entonces insertar el marcador de QA si corresponde. Recuperar una interrupción verificando la transacción, sin recertificar ni usar solo el comentario Markdown.

| Situación | Conducta de AWM |
|---|---|
| Inicio ordinario sin QA, sin marcador ni indicios de congelación | Mantener el flujo de ejecución y el hook rápido habitual. |
| Plan histórico con `awm-qa-complete` sin protocolo nuevo | Reconocer `legacy-complete` por su procedencia anterior acreditada. Conservar su contrato histórico, sin fabricar sello v1. Bajo el CLI nuevo no lanzar sensores automáticos por una edición posterior. |
| Protocolo nuevo en sellado, sellado o cerrado | La admisión conserva versiones, journal y custodia, comprueba el sello y delta cuando proceda, con cero sensores. |
| Protocolo nuevo con sello perdido, estado incoherente o marcador sin procedencia verificable | Denegar la entrega y diagnosticar. Recuperar evidencia operativa verificada o volver explícitamente a ejecución y QA. Sin ejecución automática ni degradación a legacy. |

La identidad de una ejecución nueva se conserva tanto en la reserva común como en el marcador `<!-- AWM:PROTOCOL quality-evidence/v1 -->` de los planes nuevos emitidos por R2 antes de fijar su digest. Un plan admitido previamente se vincula con la reserva sin editarlo. Para ciclos sin plan la reserva y el estado local son la autoridad. Si no se puede identificar un ciclo que se intenta reanudar, no inferir una ejecución nueva. El archivo de auditoría no decide el estado. El lector ubica la raíz real por Git aunque el hook no herede `AWM_RUN_ID`. Confirmar la procedencia histórica por plan y marcador ya presentes en una revisión anterior a la activación, sin vínculo v1. Sin esa evidencia, no suponer que un marcador huérfano es antiguo. Una nueva ejecución explícita en la misma raíz recibe otra generación y no hereda el silencio del hook de una ejecución cerrada.

**Precisión del 24-12-2026 (S8, pendiente de auditoría).** El plan que gobierna un checkout es el que nombra la corrida abierta; sin corrida, son los planes que la rama cambió desde su base. Un plan ya marcado en la base que ninguna corrida abierta nombre pertenece a otro ciclo y no apaga el hook: la lectura literal de «plan histórico» lo apagaría en todo repositorio con un plan completado. Límite conocido: una marca confirmada directamente en la rama base, sin corrida abierta, no se distingue de una histórica.

**Precisión del 24-12-2026 (S9, pendiente de auditoría).** En un checkout que nunca tuvo estado local del ciclo (por ejemplo, un clon nuevo o la CI de un PR ya sellado), una petición explícita de verificación se ejecuta, el hook automático sigue apagado y la entrega sigue denegada. La fila de sello perdido prohíbe la ejecución automática, no la vuelta explícita a verificación.

**Precisión del 25-12-2026 (S10, pendiente de auditoría).** La vuelta explícita retira del plan las marcas de QA, docs y retro que no venían de la base (lo que venía se juzga desde el HEAD al abrir la ejecución, no desde la base de QA), solo en líneas fuera de bloques de código y sin tocar los finales de línea. El enrutado de fases lee las marcas: una de docs o retro que sobreviva salta esa fase tras el retrabajo o da por terminada una retro pendiente o rechazada.

**Certificación, retención y abandono (25-12-2026).** Rigen los puntos 1 a 7 de la enmienda A1. No se retienen ramas: sin una ejecución sellada que cubra el candidato no hay registro certificado. `bind` en la rama por defecto sigue admitido. `awm cycle abandon --run <id> --reason <text>` anota `run.abandon` en la auditoría con la huella del motivo (el texto queda solo en el registro local de §4), no borra estado, es idempotente, exige el árbol sin cambios sin confirmar en una ejecución vinculada, deja la custodia en `closed` y libera el hook.


**PostToolUse.** S8 sustituye la entrada exacta gestionada `awm sensors run --fast` por `awm sensors hook-fast` y migra solo esa entrada al instalar o sincronizar, conservando hooks ajenos y desinstalación. Consultar el lector antes de preparar o lanzar el primer sensor. Proteger igualmente la ruta histórica `run --fast` en el CLI nuevo para instalaciones aún sin migrar. Durante congelación o recuperación devolver omisión explícita con motivo, nunca `pass`. Las mediciones cuentan procesos del sensor, no el lector de estado del hook. Comparar con el mismo evento de edición en una ejecución previa a QA que lanza una vez.

### 6.3 Inventario de escrituras gestionadas tras QA · B5

Lista cerrada. La raíz local L es `.awm/evidence/cycles/<runId>`. Las rutas administrativas son autorizaciones internas por verbo. No conceden permisos de edición al agente. Proteger política, fuentes, pruebas, configuración, dependencias y todo insumo técnico. Validar rutas relativas, contención real, identidad de archivo y digest anterior antes de publicar. Ante falta de destinos, registrar pendiente sin escribir guías ni aprendizajes.

| Dueño / operación | Ruta exacta o selector cerrado | Verbo y límite |
|---|---|---|
| CLI de QA | `L/approval.json` y `L/state.json` | `cycle seal` escribe sello y estado de forma recuperable. Tras el sello la aprobación es inmutable. |
| CLI de QA | `L/worktree.json` (precisión 24-12-2026) | `cycle seal` guarda el manifiesto del árbol sellado; su digest queda en `approval.json`. La entrega compara el disco con él o con los blobs de Q, sin depender de ajustes de Git. Un checkout que difiere de sus blobs por algo distinto de CRLF o Git LFS no puede sellar. |
| CLI de QA | Plan activo vinculado | `cycle seal` inserta solo `awm-qa-complete` tras persistir aprobación. Sin plan aplicable no escribe marcador. |
| CLI documental a propuesta del rol | Cada ruta exacta de `workflow.json → docs[]` | `cycle apply --phase docs` aplica el parche propuesto. Solo guías permitidas, sin borrar ni mover. |
| CLI documental | Plan activo vinculado | `cycle finish --phase docs` inserta únicamente `awm-docs-complete` si corresponde. |
| CLI de retro a propuesta del rol | Destinos exactos `retro[]`, incluido histórico solo si se autorizó | `cycle apply --phase retro` aplica aprendizajes. Nunca reglas ejecutables. |
| CLI de retro | `.awm/ledger/<rama-segura>.jsonl` y `.awm/ledger/archive/<rama-segura>-<runId>.jsonl` | `cycle finish --phase retro` archiva idempotentemente antes de marcar. |
| CLI de retro | Plan activo vinculado y `L/state.json` | `cycle finish --phase retro` registra intención, aviso y únicamente `awm-retro-complete` tras archivo operativo correcto. |
| Escritor del CLI | `docs/awm/audit/<runId>.jsonl`, `L/cursor.json` | `observe` interno y `finish` agregan eventos propios hasta el cierre. Nunca aceptar texto libre del agente como dato verificado. |
| CLI de cierre | `docs/changes/<fecha>-<slug>.md`, un solo registro del cambio | `change new` crea o `--refresh` actualiza derivados y verificación. `cycle apply --phase record` (con el `--base` de `change new`) acepta del rol de cierre título, resumen, validación manual, riesgos, rollback y las cuatro secciones de narrativa. Protege identidad, procedencia, campos derivados y aviso obligatorio. |
| CLI con journal activo | `.awm/journal/<branchSlug>/state.json` y su hermano `events.jsonl` resueltos por `core/journal/paths.ts` | Actualizar el progreso por CAS con las garantías de custodia existentes. No inicializar journal durante la retro. |
| Controlador de entrega | Estado L, puntero de custodia y metadatos Git de la rama activa | `cycle finish --phase close` actualiza `L/state.json`, `L/cursor.json` y `<git-common-dir>/awm/cycles/<runId>/owner.json` y termina la captura. El controlador prepara commits y la entrega elegida según sección 6.4. Solo limpia temporales propios no versionados. |

Los marcadores son únicos, de formato exacto y específicos de fase. Contrastar `executionDigest` y el delta autorizado. Revalidar el digest completo de admisión y la vinculación del journal sin autorizar cambios de instrucciones. El CLI usa la ruta acotada de actualización administrativa del journal cuando existe. Registrar el progreso sujeto a journal solo mediante su escritor autorizado y la vinculación vigente. Un cambio ajeno, de modo, enlace, submódulo, configuración o archivo nuevo técnico, incluso intermedio revertido, detiene la entrega. Comprobar ascendencia, commits, índice y árbol antes de escribir y justo antes de entregar. Restringir las herramientas del rol donde sea posible. La garantía del CLI no impide una escritura fuera de sus canales.

**Precisión del 25-12-2026 (S11, pendiente de auditoría).** El único registro del cambio es el de la rama: nuevo respecto del sello, o ya presente en el commit sellado y ausente de la base de la entrega, para que el retrabajo tras un cierre, o tras mezclar la base, pueda actualizarlo con una ejecución nueva. Uno que la base ya tiene sigue siendo un cambio técnico.

**Precisión del 25-12-2026 (S10, pendiente de auditoría).** Tras la marca de QA, las de docs y retro se añaden en el orden en que se termina cada fase. La entrega acepta los dos órdenes, con una marca de cada fase como mucho.

**Precisión del 25-12-2026 (S10, pendiente de auditoría).** Una copia del registro de auditoría indexada o confirmada después del sello se admite si son líneas enteras de lo que escribió el CLI, llega al menos al evento `qa.approved` del sello y no acorta la copia anterior. Puede ir por detrás del disco, porque el CLI sigue anexando. Que el registro entregado esté completo le corresponde al cierre (§6.4).

**Retro.** Consultar solo existencia segura y tamaño positivo antes de añadir los eventos de retro. Ante ausencia, error o cero bytes, guardar un código de aviso una vez en el estado operativo independiente del archivo de auditoría para trasladarlo a `risks` cuando exista registro. No parsear la auditoría para esta comprobación. Fallar al archivar hallazgos operativos sí impide el marcador. Reanudar con la misma clave. Nunca reponer evidencia ejecutando sensores.

**Precisión del 25-12-2026 (S10, pendiente de auditoría).** Lo anotado después de creado el archivo de la ejecución se añade a ese mismo archivo. Antes se aparta en el temporal propio `.awm/ledger/<rama-segura>-<runId>.pending`, que desaparece al añadirse, para no perder una línea escrita mientras tanto. Un registro de auditoría que no se puede leer solo avisa (`audit-unavailable`) en la retro; la entrega lo sigue rechazando como `audit-unreadable`.

### 6.4 Orden de Git y límite de portabilidad · I1, I3

1. Conservar el commit técnico Q del sello. Antes de generar el registro, finalizar los commits autorizados de documentación, marcadores y retro. Cerrar el JSONL con el último hecho observable (preparación de entrega). Incluir el archivo completo por ruta exacta en un commit administrativo sobre la rama de entrega. Si falta por un fallo informativo, conservar el aviso. No volver a anexar al JSONL tras ese commit. Emitir los hechos posteriores por los canales operativos y Git.
2. Fijar el HEAD administrativo H ya limpio, incluidos los cambios de auditoría. `core/changes/git.ts` verifica limpieza fuera del Change Record, ascendencia y archivos tardíos. No excluir una carpeta de auditoría completa. S11 comprueba Q→H frente al sello y las escrituras atribuibles. `change new` deriva módulos, tipo y alcance sobre H y conserva en `verification` el recibo real de Q. No derivar antes del commit del JSONL. Si no hubo archivo, H es el último commit administrativo autorizado y limpio. La validación final conserva el mismo merge-base y verifica que el único delta posterior a H es el registro esperado.
3. Si corresponde un registro certificado, aplicar narrativa autorizada y aviso, añadir únicamente el Change Record al commit final y ejecutar `change validate --strict` con la misma base de derivación que `change new`. Rechazar cualquier otra variación y preparar de nuevo la derivación si cambia H. Sin registro aplicable, verificar el delta igualmente. Publicar solo después de reconciliar el cierre. Nunca incluir el hash propio de un commit futuro en su contenido.
4. **Límite local elegido.** Desde un clon limpio se puede leer la auditoría versionada. Sin recibo operativo local, `change validate --strict` no certifica el registro y devuelve diagnóstico de recibo ausente y salida no cero. No reconstruirlo desde JSONL, no repetir pruebas y no afirmar validación portable. Comparar con la ejecución de origen que sí conserva el recibo. En ejecución limitada no se genera un registro artificial para superar esta prueba.

5. **Validación fuera del origen (A1).** En un clon limpio o en CI no hay estado local: `change validate` aplica sus reglas estructurales y estrictas y la exención según el protocolo instalado allí, y no afirma que hubo sello. El registro certificado solo se crea donde vive ese estado.

**Seguridad de la evidencia.** Definir un esquema cerrado por tipo con límites de bytes, profundidad y colecciones antes de leer o escribir. Aceptar solo IDs, métricas acotadas y motivos enumerados. No persistir texto libre del proveedor, secretos, rutas absolutas, tokens de acceso, comandos crudos ni respuestas. Tratar el repositorio como entrada no confiable, validar JSON desde `unknown`, usar las primitivas comunes de Git y archivos seguros. Un diagnóstico saneado nunca convierte una observación inválida en un éxito.

## 7. Decisiones técnicas para el auditor

Se aplican las cuatro decisiones del 23-12-2026. Son propuestas técnicas la ruta y el esquema detallado del archivo, el tratamiento sin conexión y la instrumentación del costo. La ausencia de permisos implícitos y la exclusión del control externo en CI ya están decididas.

| ID | Propuesta y límite | Cómo se revisa |
|---|---|---|
| PEN-01 | Archivo JSONL en `docs/awm/audit/` por UUID. El CLI cubre sus propias rutas. No añadir una regla de CI ni un bloqueo externo a la integración. PRO-03 queda delimitado a explicar esa frontera. | Abrir un checkout limpio, identificar el candidato técnico sin reconsultar servicios y verificar que el plan no cambia protección de ramas. |
| PEN-02 | Conservar la política estricta vigente. Sin conectividad o con un pin no verificable puede conservarse la conversación y un borrador, nunca certificar actualidad. Un pin solo es válido cuando lo acepte la política vigente y se compruebe el origen. Medir tiempo de captura sin imponer un umbral por slice. | Simular fuente caída, versión fija, cambio de instrucciones y dependencia opaca. Revisar configuraciones parciales, inválidas y ausentes. |
| PEN-03 | Se conserva la dotación y política de revisores. Solo datos observados en varios ciclos justificarían reabrir la decisión. | Verificar secuencia, identidades y ausencia de cambios de modelo o reducción automática de revisiones. |

**Política de proyecto.** `docs/awm/workflow.json` es una entrada técnica versionada con `schema=awm-workflow/v1`, `docs[]` y `retro[]` de rutas exactas, `technical[]` de exclusiones prioritarias y `flows[]` con ID, revisión, excepción de paso y razón tipada. Ninguna excepción de observación altera una obligación operativa. Rechazar raíces absolutas, componentes vacíos, colisiones, escapes y listas sin límite. Sin política aprobada, los conjuntos de destinos de guías y aprendizaje son vacíos. Solo sobreviven las operaciones administrativas internas de la sección 6.3. Una entrada técnica tiene prioridad sobre un permiso documental. Si el pack no puede justificar equivalencia no se concede acierto.

**Negociación de versiones · B4.** S11 implementa el selector al arrancar. R1 publica el contrato del registry en el paquete compatible y su versión mínima. R4 comprueba el par instalado antes de liberar el conjunto. La presencia de un archivo de auditoría no habilita el protocolo.

| CLI | Registry | Ejecución nueva |
|---|---|---|
| Anterior | Anterior | Recorrido histórico. |
| Nuevo | Anterior | Recorrido histórico sin activar sellos nuevos. Mantener lectura de planes anteriores. |
| Anterior | Nuevo | R1 comprueba versión y capacidad antes de instrucciones nuevas. Rechazar combinación incompatible antes de despachar. |
| Nuevo | Nuevo | Verificar capacidad y versiones compatibles. Registrar `quality-evidence/v1` antes del primer despacho y mantenerlo hasta el cierre. |

Una sesión v1 conserva la pareja verificada. Al reanudar, el controlador contrasta generación, versión del binario, commit del registry y protocolo contra la reserva antes de invocar cualquier admisión empírica. Ante reversión parcial, el componente nuevo restante o el controlador con invocación fijada rechaza continuar con otra versión, conserva el sello y no llama al fallback histórico. Restituir el par y reanudar la misma identidad. Una reversión planificada exige terminar o suspender las ejecuciones activas antes de retirar el controlador compatible. Si se reemplazan ambos componentes desde fuera, los binarios históricos no ofrecen esa garantía. No despachar con ellos un ciclo v1 suspendido. Para ciclos ya históricos, no convertir un marcador previo en un sello actual. Los cambios del protocolo son compatibles con la lectura de planes y recibos anteriores.

**Precisión del 25-12-2026 (S11, pendiente de auditoría).** La pareja se exige hasta el cierre. Una ejecución cerrada ya no continúa, y actualizar después el CLI o el registry no invalida su registro ni su entrega; entre el sello y el cierre la reversión se comporta como arriba. La suspensión detiene la continuación del ciclo: vincular, reanudar, reservar, cápsula, veredicto, sello, reapertura y admisión de planes. Con el sello vigente los sensores ya están congelados; en una ejecución sin sellar, `awm sensors run` pedido de forma explícita y el aviso de edición siguen funcionando porque no reanudan ni admiten el ciclo. Repetir el cierre sobre una ejecución cerrada comprueba la entrega confirmada (§6.4, paso 3), también la limitada. No se retienen ramas: qué ejecución aplica a una rama, con el sello perdido, el commit sellado fuera de la historia, abierta o abandonada, se rige por la enmienda A1, punto 5.

**Precisión del 25-12-2026 (A1, pendiente de auditoría).** La suspensión por pareja no impide `cycle abandon`, que no continúa la ejecución. La compatibilidad «Nuevo / Anterior» mantiene el recorrido histórico solo en un repositorio sin estado v1 sin cerrar (enmienda A1, punto 2). Un CLI anterior lee una ejecución abandonada como cerrada sin sello.

## 8. Aceptación verificable

Los casos se ejecutarán durante la implementación usando repositorios temporales, procesos contadores independientes, dobles de transporte y datos sintéticos sin llamadas facturables. El PR documental solo valida estructura, fuentes y cobertura. El costo de proyectos futuros no condiciona el cierre.

| ID | Estímulo y resultado que discrimina el defecto |
|---|---|
| VAL-01 | Probar las entradas directas y el orquestador. Con instrucciones cambiadas rechazar la sesión anterior y el acuse del agente, aceptar el arranque nuevo y verificar cero sensores. |
| VAL-02 | Quitar una referencia, justificar mal el riesgo y sustituir una prueba por una aserción vacía. El validador detecta lo estructural y el revisor detecta el caso sin poder discriminante. |
| VAL-03 | Retirar una fuente y cambiar el candidato. Sin journal probar recibo ausente, autoafirmado, del implementador y de otra versión. Por los hooks reales de Claude y Cursor IDE solo aceptar el dictamen independiente vigente. En Claude admitir el final aún no volcado y rechazar el contradictorio, incluido Handback. En Cursor distinguir resumen de respuesta literal, identidad del hijo y despacho. S9 deniega el sello sin garantía suficiente. |
| VAL-04 | Pedir dos veces el mismo control. El contador marca dos y cada ejecución registra su causa. |
| VAL-05 | Añadir, borrar o cambiar una dependencia, herramienta o configuración y pedir de nuevo ejecuta de nuevo. Corrupción, salida fallida y cobertura parcial jamás acreditan un éxito completo. |
| VAL-06 | Cruzar ambas generaciones del CLI y registry y revertir a mitad de ciclo. Distinguir plan antiguo, sello perdido y ciclo sin QA. Comprobar rutas con y sin plan, excepciones y journal. |
| VAL-07 | Probar intento de escape, archivo vacío o ausente, fallo real de archivo operativo y reintento. Aviso único en Change Record, ningún marcador falso ni sensor. |
| VAL-08 | Dos revisores, hallazgos coincidentes y distintos en una línea, revisión limpia e interrumpida, corrección intermedia y reanudación. Procedencia y costo sin duplicados. |
| VAL-09 | Abrir en el checkout principal, transferir al worktree, interrumpir y reanudar. Desde el checkout original, sin `--cwd`, el hook escribe solo en el destino vinculado. Desde un clon limpio reconstruir una única historia en la rama y distinguir lectura de auditoría de certificación local. |
| VAL-10 | En la instalación certificada, ejecutar el recorrido de revisión y cierre en un repositorio temporal. Reintroducir admisión empírica tras retro debe romper la prueba. Contrastar integración, seguridad y plan defectuoso en los tres adaptadores sin atribuir sesiones reales. |
| VAL-11 | Introducir por separado tres errores en copias de prueba. Responder desde un resultado anterior, aceptar una salida fallida y aceptar un alcance parcial como completo deben romper su prueba específica. Restaurarlas devuelve el verde. |
| VAL-12 | Contar procesos y llamadas del modelo en captura, medir tiempo observado y conservar datos ausentes. Sin metas de ahorro por slice ni otra ejecución real obligatoria. |
| VAL-13 | Probar cierre permitido con y sin política, pantallas Stitch, hook real y cambio técnico ajeno. Cero procesos de sensores después del sello. El mismo hook sí corre en ejecución ordinaria previa. |
| VAL-14 | Cambiar el índice instalado y reconstruir la decisión anterior. TDD se espera para la corrección con y sin plan. Diferenciar no aplicable, incierto y previsto sin evento. |

**Fuera del cambio.** No hay pantalla, motor de análisis, estimador de precio, revisión adicional, sustitución del proveedor, mutación exhaustiva ni migración silenciosa. El auditor puede objetar una propuesta técnica sin reabrir los acuerdos de producto.

## 9. Interfaz propuesta entre CLI y registry

Estos verbos son trabajo futuro. Los nombres se fijan aquí para que ambos planes se puedan revisar por separado. Ninguno sirve para dar por ejecutada una fase por declaración del agente.

| Operación futura | Entrada y salida | Efecto |
|---|---|---|
| `awm cycle open --flow <id>` | Flujo, raíz de origen y versiones | Reserva runId en Git común y fija protocolo y expectativas. `bind --run <id> --worktree <ruta>` transfiere la custodia una sola vez. `resume --run <id>` continúa en la raíz vinculada. |
| `awm cycle policy propose` y `awm cycle policy accept` | Rutas, identidad de repo y aprobación del dueño asociada al contenido | Solo antes de QA. Proponer no da permisos. |
| `awm hooks cursor-subagent-stop` | Evento `subagentStop` del IDE por stdin acotado | Correlaciona el hijo con su despacho y comprueba el resultado según 3.2. No solicita continuación del agente. |
| `awm sensors hook-fast` | Estado de congelación en el worktree | Omite antes de lanzar sensores si existe congelación. Conserva la vía ordinaria si no la hay. |
| `awm cycle observe --run <id>` | Evento tipado por stdin acotado, devuelve ID o aviso | En origen externo solo puede producir declaraciones de agente. Los adaptadores internos observan procesos, registros y metadatos de proveedor directamente. |
| `awm cycle capsule --run <id> --slice <id> --role <rol>` | Plan verificado y candidato actual, devuelve cápsula efímera o causa de ampliación | Para integración y QA se usa `--branch` en vez de `--slice`. Nunca entregar un cuerpo íntegro por un error de selección. |
| `awm cycle seal --run <id>` | Resuelve obligaciones, autoridad, recibos y dictámenes por identidad | Persiste aprobación certificada o limitada, o explica el rechazo. Sin journal rige el recibo local de la sección 3.2. |
| `awm cycle apply --run <id> --phase <fase>` | `docs`, `retro` o `record` y parche acotado con digest previo | Verifica permisos antes de mutar y al publicar. `record` solo admite narrativa. |
| `awm cycle finish --run <id> --phase <fase>` | `docs`, `retro` o `close` | Actualiza progreso administrativo y avisos. En close termina la captura antes de derivar el Change Record. |

**Evitar el ciclo de invalidación.** Guardar cursor y aprobación locales bajo `.awm/evidence/`. El archivo versionado es el único registro duradero para el auditor. En `gitState` y en el cálculo del candidato descontar solo el delta del archivo exacto de esta ejecución que el escritor pueda atribuirse por su cursor y huella, con ruta regular, contenido previo y tamaño comprobados. No excluir el directorio ni confiar en el nombre. Comparar la identidad antes y después de cada ventana de solo lectura. Un cambio no atribuido en ese intervalo impide certificar esa ventana. Los archivos de otras ejecuciones permanecen protegidos. Si el registro falta y no hay delta técnico, aplicar el aviso de RET-06. Si un proyecto usa el propio registro como insumo técnico, detectar el conflicto antes de habilitar su escritura y degradar la captura con aviso en lugar de excluir una entrada real.

**Aceptación instalada · B8.** R3 y R4 amplían `tests/r16-compact-only-cli-acceptance.mjs` y su auxiliar `tests/installed-admission-acceptance.mjs`. `npm run test:compact-cli` ejecuta ambos tramos del contrato de calidad en el job obligatorio `portability` tras instalar el par certificado en CI. r15 y r16 deben fallar si el comando solo aparece en `cli-latest-smoke`. R3 instala el caso base de despacho y sellado. R4 prolonga ese mismo caso hasta el cierre. Un controlador de prueba ejecuta los argumentos de transición declarados por los skills instalados desde una lista tipada de verbos permitidos. No evalúa instrucciones de shell ni usa modelos. Interceptar peticiones de verificación empírica y contar procesos por separado. Una petición indebida falla aunque la caché evite el proceso. El anexo define la mutación y el entorno exigido.

**Terminación e integridad.** Aplicar el orden de la sección 6.4. Si falla el último anexo del JSONL, conservar únicamente el prefijo íntegro atribuible y el aviso antes de derivar el registro. No modificar el JSONL para registrar su propio commit, la validación posterior ni el resultado del push. Un fallo de publicación se reintenta por la misma identidad sin duplicar commits. Conservar el estado cerrado para los hooks incluso si se reintenta publicar.
