# AWM #267 · Diseño técnico del CLI

**Para revisión, sin implementar.** Base `Kodria/agentic-workflow@cc825cb`, CLI 9.26.1. Decisiones del [issue #267](https://github.com/Kodria/agentic-workflow/issues/267). El plan hermano del registry parte de `Kodria/awm-baseline-registry@3d7e8f3` y define el momento de la admisión y el contexto entre slices. Se mantiene una entrega coordinada. Los detalles de interfaz y límites que siguen son propuestas técnicas.

## Consulta de versiones

- RF-1.1 Si la salida completa de tags supera 64 KiB pero cabe en 1 MiB, resolver la última versión estable y comparar su commit. Hoy 764 tags y 93.260 bytes pueden dar un falso error de acceso. Deben producir `current` o `stale` según la versión instalada, conservando las reglas para etiquetas anotadas, origen, pin y SHA.
- RF-1.2 Si se excede 1 MiB, devolver `unverifiable` y el límite de tags como causa. Conservar los 64 KiB de npm y de las consultas Git locales, así como el diagnóstico de red para un error real de transporte.

En `cli/src/core/currentness/check.ts` separar el límite de `ls-remote --tags` en el arreglo de promesas de `registryComponent` y en la entrada de `latestStableTag`. Medir bytes UTF-8. Tratar tanto el rechazo de stdout por `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` como un transporte inyectado que devuelve un texto excesivo. Distinguir stderr, timeout y fallo de origen. No comparar una lista truncada, exponer el remoto con credenciales ni lanzar una segunda consulta. Revisar el arreglo local mencionado en #264 si está disponible sin condicionarlo a esa rama.

## Plan externo y versión aprobada

- RF-3.1 Con un ciclo vinculado y el contenido aprobado de un plan compacto accesible, aceptar una referencia externa y la huella de esa versión. Un mismo contenido válido para dos proyectos puede admitirse y sellarse por separado sin agregarlo al árbol versionado. Conservar la ruta habitual para planes locales y los flujos sin plan.
- RF-3.2 Vincular admisión, reservas, cápsulas, dictámenes y sello al mismo plan del mismo ciclo. Si una versión cambia, falta o se sustituye, impedir usar los dictámenes anteriores. Ningún archivo externo puede autorizar rutas o comandos fuera de la raíz del proyecto.
- RF-3.3 Tras el sello, los marcadores administrativos de un plan externo pertenecen al estado local del ciclo. Documentación, retro y cierre deben terminar sin modificar el original ni el candidato técnico y con cero procesos de pruebas o sensores. Conservar las comprobaciones y marcas actuales para planes versionados.

### Entrada y custodia propuestas

El agente obtiene el Markdown por el medio ya autorizado. Si la fuente es una base de conocimiento, acuerda una exportación estable al aprobar el plan. El CLI no resuelve URLs ni recibe credenciales. Se propone una sola operación explícita, aún inexistente, después de `cycle bind` en el checkout de ejecución y antes de la primera admisión. La opción local sigue sin necesitarla.

```text
awm cycle import-plan --run RUN_ID --ref helix:plan-42@7 --digest SHA256 < plan-aprobado.md
```

1. El propietario o controlador identifica la versión aprobada. El digest esperado son 64 dígitos hexadecimales de `fullPlanDigest` sobre el texto aprobado con la normalización de AWM. Se fija al aprobarlo, antes de importar. Si no hay versión o contenido identificable, detenerse antes de despachar. Es evidencia local de correspondencia, no una firma del editor.
2. Aceptar un alias opaco sin secretos de 1 a 160 caracteres ASCII, alfanumérico inicial y luego letras, números, punto, guion, guion bajo, dos puntos o @. Nunca construir rutas con el alias. Leer stdin con límite de 1 MiB y UTF-8 estricto. Validar el plan con `validatePlanSnapshot` contra la raíz del proyecto y comparar la huella completa. Rechazar marcas previas de QA, docs o retro y requerir la marca del protocolo negociado. No iniciar una sesión adicional.
3. Usar `cycleDir` y la escritura exclusiva de `audit/store` bajo el bloqueo del ciclo activo, con dueño, raíz y generación vigentes. Guardar una copia privada e inmutable en `.awm/evidence/cycles/<runId>/external-plan.md` y una ficha `external-plan.json` con esquema, runId, alias, raíz y ambos digests. Este estado ignorado por Git evita volver a descargar y enviar el plan. Publicar la ficha al final. Solo ella habilita la lectura. Una repetición idéntica recupera o reutiliza el estado, cualquier divergencia detiene la operación. No importar sobre un plan distinto, una reserva anterior, un journal incompatible ni un ciclo sellado.
4. Retornar `planPath` relativo, alias y digests. Pasar siempre esa ruta como argumento del plan. Al validar y admitir, usar la misma resolución de entrada en el CLI, journal y cápsulas. Aceptar exclusivamente el nombre canónico generado para ese ciclo y un archivo regular contenido, sin enlaces. Verificar ficha y bytes antes de consumirlos. Un archivo creado a mano en una carpeta parecida no es un plan externo. El texto no se imprime ni se copia al ledger o al registro versionado.
5. Mantener la autoridad de la vinculación en el ciclo aunque falte la auditoría. Registrar en `plan.bound` la referencia lógica reservada `external:<runId>:<alias>` y la huella completa de la versión. Esta referencia se distingue de una ruta local. Usar el mismo traductor para leerla y producirla. Un evento declarado por el agente nunca crea la vinculación. No registrar paths absolutos ni cuerpos.

### Alcance por repositorio

La ubicación del plan se separa de las fuentes y los comandos de su manifiesto. Estos se siguen resolviendo **en la raíz del código** con los validadores existentes. Un plan común requiere que cada raíz satisfaga sus locators y comandos. Cuando las superficies de API y web difieren, el documento de origen puede ofrecer un manifiesto compacto aprobado por destino. Cada exportación incorpora la referencia a la revisión común y tiene su propia huella. Sin selección automática de secciones ni lectura de rutas hermanas mediante `../`. Este mismo trabajo usa dos planes porque el validador publicado todavía necesita fuentes locales.

### Consumo y cierre

| Momento | Conducta sobre el plan externo |
| --- | --- |
| Admisión y reanudación | Reutilizar la validación compacta v1/v2, los controles de actualidad y la custodia vigente. Verificar el binding del journal cuando exista. Mantener la ruta relativa para los consumidores que leen el archivo. |
| Reserva y revisión | Comparar runId, ruta, versión de ejecución y huella completa de la ficha en cada reserva, lectura y consumo. Omitir `--plan` no elimina un plan vinculado. Conservar la prioridad del journal, la independencia y el orden de revisión. |
| Sello | Usar la misma instantánea validada en vez de buscarla en el commit. Para el plan local mantener `contentAt`, su contención y las marcas en Git. Vincular el alias y la huella bajo el digest de aprobación. El sello sigue comprobando el commit técnico, los dictámenes, la política y el recibo o limitación aplicable. |
| Documentación, retro y cierre | El sello acredita QA. Registrar el avance administrativo de docs y retro localmente por runId y digest de aprobación, de forma idempotente, con el mismo orden y custodia. No escribir marcas en la instantánea. Mantener el archivo del ledger y el Change Record existentes. La ausencia de auditoría sigue siendo informativa. |

Para la variante externa usar el estado durable de fase ligado al sello, independiente de la auditoría. Al reabrir, descartar el progreso del sello anterior. Si se pierde la instantánea o la ficha, indicar recuperación de esa misma versión y no pasar al modo histórico. Una revisión nueva del plan requiere nueva aprobación, admisión y dictámenes bajo la identidad nueva. Conservar el ciclo anterior como evidencia y usar un nuevo ciclo para la versión distinta. El CLI no vigila ediciones remotas posteriores. Solo una versión explícitamente adoptada cambia el encargo.

## Entrega y coste

Un único ciclo de publicación coordinado, primero el CLI compatible y después el registry. Los repositorios tienen mecanismos de publicación propios. En caso de fallo del CLI, retener el cambio del registry que instruye sobre planes externos. Conservar la compatibilidad local con pares anteriores y avisar de capacidad ausente antes de iniciar un plan externo. La prueba del nuevo recorrido usa repositorios temporales y recibos controlados, sin acceso a servicios, modelos ni credenciales reales. Se mide el número de consultas, lecturas y procesos lanzados. El ahorro económico se observará en trabajo real, sin umbral de tokens por slice.
