# Reporte de ejecución: costo y causas del ciclo quality-evidence (PR #258)

**Destinatario:** agente planificador y auditores.
**Objetivo:** decidir qué se corrige, idealmente antes de cerrar este ciclo, para que la calidad cueste menos tiempo sin perder garantías.
**Corte:** secciones 1 a 7 al 2026-12-25 sobre `d0833b3`; la sección 8 agrega el ciclo de A1.

## 1. Conclusión

El ciclo buscaba abaratar el control de calidad y su propia ejecución fue muy cara. **El PR no corrige la principal fuente de repetición** (qué pruebas lanzan los agentes en cada ronda): eso lo gobiernan las skills, no el CLI, y quedó especificado pero sin implementar. En sensores, además, el costo empeora, porque se retiró la reutilización de resultados al no poder demostrar que fuera segura.

## 2. Qué se entregó

- 11 slices (53 requisitos) y el endurecimiento de Windows, en un solo PR.
- 147 commits; `cli/src` +12.345/−1.644 líneas y `cli/tests` +12.112/−1.648 (corte en `d0833b3`).
- Del primer commit al último: del 23-12 11:32 al 25-12 (UTC). Ese lapso incluye esperas de decisión y cortes por límite de uso, que no pude separar del tiempo de trabajo.

## 3. Mediciones

Salen de los registros de la sesión. Son **cotas inferiores**: las corridas en segundo plano o con salida filtrada no siempre dejan resumen.

| Medida | Valor |
|---|---|
| Subagentes distintos | 57 (implementación 15, especificación 17, calidad 15, cierre 7, documentación 1, otros 2); el plan pronosticaba unos 39 despachos |
| Llamadas de prueba | 714, con 868 min acumulados (agentes en paralelo: no es tiempo de reloj) |
| De ellas, suite completa con resumen | 20 llamadas, 145 min |
| Sin resumen identificable | 427 llamadas, 351 min |
| Duración de la suite completa en local | de unos 10 min al inicio a 18 min (1.097 s) en el candidato final |
| CI del PR | 41 corridas: 31 canceladas por un push posterior, 7 fallidas, 3 verdes; el trabajo más lento tarda unos 39 min |
| Tokens de salida | 4,6 M (implementación 2,9 M; revisiones 0,95 M; controlador 0,37 M; cierre 0,26 M) |
| Tokens leídos de caché | 739 M (implementación 386 M; controlador 161 M) |

### Hallazgos por fase

| Fase | Bloqueantes | Importantes | Menores |
|---|---|---|---|
| Revisión de especificación | 15 | 44 | 38 |
| Revisión de calidad | 0 | 37 | 52 |
| Revisión final | 0 | 5 | 1 |
| QA posterior | 1 | 6 | 10 |

Las revisiones no fueron trámite. El QA sobre las 11 partes juntas encontró fallos que ninguna revisión por slice vio: un bucle sin salida al rehacer trabajo tras el cierre y dos regresiones en repositorios que no usan el ciclo nuevo.

## 4. Causas del costo

Ordenadas por mi juicio de impacto. Las mediciones no permiten atribuir minutos a cada una.

1. **Tamaño del lote.** Once slices con estados compartidos en un PR. El QA integrado llegó al final, cuando corregir era más caro.
2. **Diseño incompleto en la máquina de estados (S9–S11).** No enumeraba rama movida, copia sucia, clon nuevo, registro borrado ni proceso interrumpido. Aparecieron en revisión, varias veces introducidos por el arreglo anterior. S9 sumó 33 commits, 22 de ellos correcciones.
3. **Pruebas caras de ejecutar.** Muchas levantan el CLI real y la suite corre en serie (`jest --runInBand`). Cada verificación, completa o parcial, paga ese precio.
4. **Error mío de orquestación.** Exigí la suite completa en cada encargo de los primeros slices; el plan pedía solo las pruebas del slice. Lo corregí a mitad del ciclo.
5. **Repetición pedida por el proceso.** Las fases de cierre vuelven a pedir sensores completos, y repetí la suite en local aunque la CI la corre en cada push.
6. **Rehacer S7.** La reutilización de resultados resultó insegura; hubo que investigar, decidir y reescribir.
7. **Alcance añadido en marcha.** Endurecimiento de Windows, EJE-07 y, al final, el comando de abandono.
8. **Interrupciones y CI.** Cortes por límite de uso y CI cancelada por pushes sucesivos, que casi nunca dio un veredicto completo a tiempo.

## 5. Qué resuelve este PR y qué no

| Problema | Estado |
|---|---|
| Pruebas y sensores después del sello de QA | Resuelto: no se ejecutan |
| Saber qué se repitió y por qué | Parcial: se registra solo lo que lanza AWM |
| Suite completa en rondas de corrección | Sin cambio: EJE-07 especificado, no implementado |
| Sensores repetidos sin cambios | Peor: sin caché |
| Duración de la suite | No abordado |

## 6. Propuestas para planificar

Son hipótesis: ninguna está medida todavía.

### Antes de cerrar este ciclo

**P1. Regla de verificación en las skills** (`awm-baseline-registry`). No depende de publicar el CLI.
- En correcciones: pruebas afectadas y sensores.
- Suite completa una vez por candidato; una corrida de CI verde sobre el mismo commit cuenta.
- Documentación y retro no vuelven a verificar si no cambió código.
- Los encargos a subagentes no pueden añadir verificaciones que el plan no pide.
- *Aceptación:* en un ciclo de prueba, cero suites completas locales durante correcciones y una sola por candidato.

**P2. Precisar EJE-07** en el diseño, el plan y el anexo para que diga lo mismo que P1.

**P3. Dejar de cancelar la CI útil:** subir por tandas revisadas y no por commit.
- *Aceptación:* cada candidato revisado obtiene un veredicto de CI completo.

### Después

**P4. Acortar la suite.** Medir tiempo por archivo, paralelizar lo que no comparta estado y separar las pruebas que levantan el CLI. Es la palanca que abarata todas las demás verificaciones.

**P5. Selección de pruebas afectadas con criterio declarado.** Con su riesgo explícito: una regresión fuera del área se detecta en CI, no antes.

**P6. Puerta de diseño para estados con autoridad de aprobación:** tabla de estado × fallo × resultado esperado antes de planificar.

**P7. Cortes entregables:** ningún PR con más slices de los que un QA integrado pueda revisar de una vez, y QA integrado por corte.

**P8. Presupuesto de ciclo:** tiempo y despachos previstos en el plan, con aviso al propietario al superarlos, en vez de enterarse preguntando.

**P9. Reutilización de sensores.** Solo si se puede demostrar la equivalencia (entradas declaradas). Hoy no está demostrada y no debe relajarse para ganar tiempo.

## 7. Preguntas que el planificador debe cerrar

1. ¿P1 entra en este ciclo como PR aparte en el registry, o espera a la fase R1–R4?
2. ¿Qué evidencia sustituye a la suite local cuando la CI no alcanza una plataforma (macOS arm64 no tuvo runner)?
3. ¿Qué presupuesto de tiempo y despachos es aceptable para un ciclo de este tamaño?
4. ¿Se mide el ahorro con los registros que ya deja este PR, sin ciclos extra con modelos?

## 8. Ciclo de A1 (certificar solo con sello), 25-12

Posterior al corte de las secciones anteriores, que no incluyen nada de esto.

**Recorrido.** Se intentó primero retener ramas caso por caso (`9317ad2`, `ff5e922`): la revisión encontró 5 bloqueantes y el propietario aprobó sustituirlo por A1. De la enmienda (13:29 UTC) a la primera versión aprobada con CI en verde (`ebc66fc`, 17:00) pasaron unas 3,5 horas; después vino la revisión global de cuatro lentes, que A1 no había tenido.

| Etapa | Rondas | Bloqueantes | Importantes |
|---|---|---|---|
| Revisión de especificación | 2 | 1 | 2 |
| Revisión de calidad | 3 | 1 | 3 |
| Revisión global y revalidación | 3 | 0 | 2 |

Las filas salen de los informes de los revisores; no incluyen menores.

La lente de pruebas (131 alteraciones deliberadas del código: 73 detectadas, 50 no, 8 sin ejecutar) añadió 6 importantes sobre pruebas ausentes o débiles, sin fallo de producto. Tardó algo más de una hora y hubo que acotarla: otra cosa a presupuestar en P8.

**Qué dice sobre el coste:**

- La regla «certificar solo lo que QA leyó» no estaba definida en la enmienda. Con «la base de la corrida es el HEAD al abrir» se certificaba trabajo sin revisar; cada arreglo cambió qué es la base, y de ahí salieron la mayoría de las rondas. Refuerza P6.
- Al menos un importante lo introdujo la propia corrección (`cycle apply` rechazando registros válidos).
- Mi estimación inicial para A1 fue de 1 a 2 horas. Fue errónea.
- Coste operativo que queda (propuesta P10): toda corrida nueva vuelve a revisar la rama entera. **P10. Encadenar sellos:** que QA revise solo lo cambiado desde el sello anterior. Requiere decisión del propietario; no está implementado.
