# AWM #267 · Diseño técnico del CLI

**Para revisión, sin implementar.** Base `Kodria/agentic-workflow@cc825cb`, CLI 9.26.1. Decisiones del [issue #267](https://github.com/Kodria/agentic-workflow/issues/267). El plan hermano del registry parte de `Kodria/awm-baseline-registry@3d7e8f3` y define el momento de la admisión y el contexto entre slices. Se mantiene una entrega coordinada. Los detalles de interfaz y límites que siguen son propuestas técnicas.

## Consulta de versiones

- RF-1.1 Si la salida completa de tags supera 64 KiB pero cabe en 1 MiB, resolver la última versión estable y comparar su commit. Hoy 764 tags y 93.260 bytes pueden dar un falso error de acceso. Deben producir `current` o `stale` según la versión instalada, conservando las reglas para etiquetas anotadas, origen, pin y SHA.
- RF-1.2 Si se excede 1 MiB, devolver `unverifiable` y el límite de tags como causa. Conservar los 64 KiB de npm y de las consultas Git locales, así como el diagnóstico de red para un error real de transporte.

En `cli/src/core/currentness/check.ts` separar el límite de `ls-remote --tags` en el arreglo de promesas de `registryComponent` y en la entrada de `latestStableTag`. Medir bytes UTF-8. Tratar tanto el rechazo de stdout por `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` como un transporte inyectado que devuelve un texto excesivo. Distinguir stderr, timeout y fallo de origen. No comparar una lista truncada, exponer el remoto con credenciales ni lanzar una segunda consulta. Revisar el arreglo local mencionado en #264 si está disponible sin condicionarlo a esa rama.

## Plan externo y versión aprobada

- RF-3.1 Admitir el plan y sus documentos de referencia desde un origen externo. El diseño puede vivir junto al plan en un tercer repositorio. Dos raíces de código sin esos archivos deben poder validar, obtener cláusulas selectivas y sellar de forma independiente. Toda referencia documental entregada a un rol autorizado debe permitir abrir la versión aprobada, incluso si el proyecto contiene un archivo homónimo distinto. Preservar el recorrido local y la depuración sin plan.
- RF-3.2 Vincular admisión, reservas, cápsulas, dictámenes y sello al mismo paquete aprobado y al mismo ciclo. Rechazar una fuente cambiada, ausente o sustituida y cualquier mezcla de versiones. El contenido externo no concede permisos de lectura, escritura ni ejecución fuera de las superficies autorizadas.
- RF-3.3 Tras el sello, la consulta de fase, la captura de evidencia y el cierre deben leer el mismo avance local. Proseguir por docs, retro y cierre sin tocar la instantánea ni el origen y con cero procesos de pruebas o sensores. El Change Record debe ser legible en un clon sin estado privado. Mantener las marcas de los planes locales y la exigencia de recibo para certificación estricta.

### Entrada y custodia propuestas

El controlador obtiene el contenido por el medio autorizado. El CLI no descarga URLs ni requiere credenciales. El equipo puede preparar el paquete una vez para varias raíces. El contrato propuesto usa un objeto JSON UTF-8 por stdin con claves exactas `plan` (Markdown) y `documents` (lista de objetos `{path,text}`). No se versiona el paquete en los repositorios de código.

| Operación propuesta | Resultado |
| --- | --- |
| `awm cycle import-plan --preview < paquete.json` | Sin ciclo ni escrituras. Validar estructura, codificación, límites y correspondencia de documentos con el manifiesto. Devolver huella del conjunto y lista de fuentes con sus huellas para que se apruebe esa versión. No equivale a la admisión del proyecto. |
| `awm cycle import-plan --run RUN_ID --ref helix:plan-42@7 --digest SHA256 < paquete.json` | Después de bind, antes de la primera admisión. Recalcular y comparar con la huella fijada al aprobar. Validar también en la raíz de destino. Emitir `runId`, `planPath`, alias y huellas. Ante discrepancia, mostrar esperada y calculada sin escribir ni aceptar automáticamente la nueva. |

El alias es opaco, sin secretos, de 1 a 160 caracteres ASCII, alfanumérico inicial y después letras, números, punto, guion, guion bajo, dos puntos o @. Rechazar valores ausentes o sustituidos por otra bandera. No usar el alias para formar rutas. Leer stdin con tope de 16 MiB, exigir UTF-8 estricto, estructura sin duplicados, sin NUL y máximo de 1 MiB por texto decodificado. Estos topes técnicos permiten exportar el plan y su diseño juntos sin ampliar los límites individuales vigentes. Rechazar marcas previas de QA, docs o retro y comprobar el protocolo negociado al importar.

**Identidad de aprobación.** Mantener `fullPlanDigest` y `executionPlanDigest` del Markdown. Calcular la huella de cada documento sobre sus bytes UTF-8 decodificados, sin alterar espacios ni saltos. Para el conjunto usar SHA-256 hexadecimal minúsculo de la serialización UTF-8 de `JSON.stringify(["external/v1", fullPlanDigest, pares])`, donde cada par es `[path, digestDocumento]` y el orden es lexicográfico por path con comparación ordinal de unidades UTF-16. Ordenar la lista de entrada de otra forma no cambia el resultado. Un solo byte distinto del diseño sí lo cambia. La huella fijada por el propietario o controlador pertenece a la versión aprobada. Evitar calcularla y aprobarla de nuevo en cada fase.

**Mapa de fuentes.** Cada path documental identifica exactamente un `sources[].path` declarado en el manifiesto. Varios IDs pueden citar distintos locators de un mismo documento. Aceptar documentos Markdown de texto bajo las mismas reglas de rutas relativas del validador. Rechazar documentos adicionales, duplicados, ambiguos por normalización, rutas absolutas, escapes y reservas de estado. Una ruta incluida en el mapa se lee exclusivamente de la copia aprobada, incluso si hay un fichero local homónimo. Una ruta ausente del mapa es una fuente de proyecto y debe superar el control local existente. No resolver una fuente externa perdida contra el disco del proyecto ni descargar contenido. Las superficies de código, dependencias ejecutables y comandos siempre se resuelven en la raíz de código. Para dos manifiestos incompatibles se aprueba una exportación por destino, con referencia común a la revisión del diseño.

**Persistencia.** Usar `cycleDir`, el bloqueo de la corrida y las primitivas de `audit/store` con dueño, raíz y generación vigentes. Guardar la instantánea privada e inmutable en `.awm/evidence/cycles/<runId>/external-plan.md` y las fuentes por digest bajo `external-sources/`. La ficha `external-plan.json` contiene esquema, runId, alias, identidad de raíz, ambos digests del plan, mapa lógico de fuentes, huellas y digest del conjunto. Publicarla al final de manera exclusiva. Nunca extraer nombres arbitrarios del paquete al sistema de archivos. Un reintento idéntico reconcilia una escritura incompleta antes del primer despacho. No sustituir un vínculo diferente, un journal incompatible ni un ciclo sellado. Un archivo privado sin ficha válida no habilita ningún despacho.

### Resolución única y entrega selectiva

1. El resolvedor recibe la raíz, el ciclo y el plan explícito o vinculado. Comprueba la ficha, pertenencia, archivos regulares sin enlaces y huellas antes de consumir los bytes. Reutilizar la misma lectura verificada por operación. En `validatePlanSnapshot` y la validación desde archivo, validar los locators sobre los bytes elegidos por el mapa. Asociar esa resolución al informe verificado, sin exponer el texto en JSON. Centralizar la detección de la ruta canónica externa en `validatePlanFile` para que las revisiones administradas y la inicialización y recuperación de watch no necesiten adaptadores. En los planes ordinarios conservar las reglas locales.
2. En `consumedRegistryContracts` identificar las fuentes documentales por su huella custodiada. No aplicar `realpath(root, source.path)` a un nombre documental ni inferir procedencia de un registry por el nombre. Revalidar la misma identidad al refrescar. Mantener el inventario, la prueba del proveedor y las comprobaciones físicas para fuentes locales.
3. Usar una única resolución por fuente para leer cláusulas, calcular versiones y emitir referencias al rol. Si procede el modo `selective`, entregar una vez la cláusula pertinente. En las ampliaciones legítimas, permitir abrir el documento aprobado siguiendo la regla de referencias externas de esta sección.
4. Mantener `planPath` como ruta relativa canónica del checkout ligado. En la variante externa la ficha es inmutable por runId. Enlazar el digest del conjunto a la identidad que verifican el journal, las reservas, los dictámenes y el sello, además de los dos digests de Markdown. Para evidencia externa nueva, `plan.bound` guarda `external:<runId>:<alias>` y la huella del conjunto en `planDigest`. Traducir esa referencia solo mediante la ficha del mismo ciclo. El evento es informativo, nunca crea un vínculo. Un evento ausente no convierte el ciclo en trabajo sin plan.
5. En el sello comparar reservas, journal y versiones con esa identidad aunque se omita `--plan`. Incluir alias y digest del conjunto bajo la huella de aprobación. Conservar las obligaciones de revisión, el candidato técnico, los sensores y sus limitaciones vigentes. Una nueva revisión de contenido exige nueva aprobación, ciclo, admisión y dictámenes. No vigilar la fuente remota. Si falta material ya vinculado, pedir recuperación de la versión exacta, sin cambiar al modo histórico.

#### Referencias externas que puede abrir el rol

Mantener la forma `ID | ruta | locator`. Para una fuente externa autorizada, la segunda columna debe ser exactamente `.awm/evidence/cycles/<runId>/external-sources/<digestDocumento>`, relativa a la raíz vinculada. Es la copia regular ya verificada de ese ciclo. El ID y el locator se conservan. El nombre lógico del manifiesto sirve para asociar cláusulas y permisos y, si se muestra, solo como etiqueta. Nunca ofrecerlo como ruta a abrir ni consultar el homónimo local. Para una fuente de proyecto conservar su ruta actual.

Aplicar la regla a la lista inicial, `full-context`, citas de cláusulas, avisos `partial` y respuestas a `NEEDS_CONTEXT` por ID, incluidas las que se vuelven a resolver desde el historial. Mostrar la misma ruta operativa en cada indicación de lectura. La búsqueda de `partialIn` sigue usando la clave lógica. La línea de salida usa la ruta verificada. No modificar el manifiesto aprobado, duplicar archivos ni insertar el diseño completo en el prompt.

Autorizar primero por ID, rol y alcance. Solo el resolvedor puede traducir una fuente externa autorizada a su copia del ciclo. Pedir directamente una ruta bajo `.awm/`, incluso la ruta emitida, sigue dando `denied` en la API de recuperación. Esto no impide al rol abrir la referencia entregada con sus herramientas locales de lectura. No revelar la ruta ni el contenido a un rol sin permiso. Si faltan la ficha o los bytes íntegros, detener esa entrega con diagnóstico de recuperación. Nunca emitir `resolved` para una ruta ausente, sustituida, enlazada o ajena.

### Lectura del avance y captura de evidencia

Extender `awm cycle resume --run RUN_ID --status-only` con una rama de consulta anterior a `resumeRun` y `registerSession`. No cambiar generación ni sesión, escribir eventos, tomar custodia o lanzar procesos de calidad. Devolver JSON con `runId`, `generation`, `state`, `planKind`, `planPath`, `bundleDigest`, `completed` y `next`. Los tres campos de plan identifican el origen (`external`, `local` o `none`), la ruta y la huella externa, con nulos donde no corresponda. La reanudación normal conserva sus efectos. El selector administrativo externo usa el sello y un único progreso local por runId y digest del sello. Nunca se basa en casillas o marcas de la instantánea.

| Evidencia del ciclo externo | completed | next |
| --- | --- | --- |
| Sin sello | [] | execution mientras falte reconciliar trabajo, qa al constar terminadas las obligaciones del plan |
| Sello vigente | [qa] | docs |
| `finish --phase docs` aplicado | [qa, docs] | retro |
| `finish --phase retro` aplicado y archivo del ledger reconciliado | [qa, docs, retro] | close |
| `finish --phase close` aplicado | [qa, docs, retro, close] | done |

Antes del sello usar el journal vigente o la reconciliación de obligaciones por slice ya disponible. Sin prueba suficiente devolver `execution` con el motivo para reconciliar, sin redisparar roles. Después del sello exigir el orden indicado y hacer cada transición idempotente. Publicar el avance solo después de la operación correspondiente. Reabrir invalida el progreso del sello anterior. Una inconsistencia de custodia o de un sello previo requiere recuperación explícita, no una nueva QA automática. El origen, los documentos y el candidato técnico permanecen intactos.

`awm evidence capture --plan PLAN_PATH` consume el mismo selector con el journal de la rama y el vínculo correctos. Conservar la exigencia de journal terminal y la omisión justificada sin journal. Respetar `blocked`. Para el externo usar los hitos locales en lugar de leer marcas del Markdown. En esquema 1 conservar la proyección de `forEvidence` que agrupa docs pendientes y retro pendiente en `retro_pending` y produce `executed` tras retro. La fase exacta se consulta en `next`. Una captura anterior al fin de retro no debe adelantar su resultado. El registro histórico no dirige las transiciones.

### Change Record portable

En `change new` rechazar explícitamente `--plan` bajo `.awm/` y sus alias físicos antes de escribir. En el flujo externo omitir `links.plan`, conservar el enlace al issue cuando exista y dejar la referencia en `plan.bound`. Tampoco sintetizar rutas privadas al refrescar. Conservar los enlaces a planes locales versionados.

En una entrega certificada, `change validate --strict` debe pasar en el origen con recibo. Para aislar la portabilidad del enlace, confirmar únicamente el registro y la auditoría propia tras el sello en el caso de prueba, sin otros cambios tardíos. En un clon limpio con base disponible, la validación ordinaria debe pasar. La variante estricta sin recibo local debe informar `receipt-missing` y nunca `field-invalid` para el enlace. Con el recibo auténtico correspondiente restaurado en una copia de prueba, la estricta debe pasar sin ejecutar sensores. No relajar la verificación de cambios posteriores ni transportar evidencia privada por Git.

## Entrega y coste

Un ciclo de publicación coordinado. Los títulos actuales `docs:` describen borradores. Al implementar, el commit efectivo de integración del CLI debe llevar `feat:` para publicar la función en npm. Verificar el CLI compatible antes de fijar la pareja y publicar el registry. Si falla la primera publicación, retener el registry. Mantener la compatibilidad local con pares anteriores. Los recorridos se prueban en repositorios temporales sin servicios, modelos ni credenciales reales. El ahorro económico se observará en trabajo real, sin umbral de tokens por slice.
