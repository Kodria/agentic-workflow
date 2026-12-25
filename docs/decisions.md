# Decisiones

Registro de decisiones de producto y de proceso. **Una decisión que solo vive en un hilo de conversación está perdida.** Acá quedan con su razón y su consecuencia, para que dentro de seis meses nadie tenga que reconstruirlas ni volver a discutirlas.

Formato: qué se decidió, por qué, qué implica. Sin historia larga — eso vive en el PR que la implementó.

| # | Fecha | Decisión | Estado |
|---|---|---|---|
| [D-001](#d-001) | 2026-08-09 | AWM instala bundles, no artefactos sueltos | Vigente |
| [D-002](#d-002) | 2026-08-09 | La matriz de soporte se genera del código | Vigente |
| [D-003](#d-003) | 2026-08-09 | Cuatro niveles de evidencia, y `BLOCKED` nunca es `PASS` | Vigente |
| [D-004](#d-004) | 2026-08-09 | macOS entra a la matriz de CI | Vigente |
| [D-005](#d-005) | 2026-08-09 | El gate de release corre en las tres plataformas | Vigente |
| [D-006](#d-006) | 2026-08-09 | `awm remove` tiene modo no interactivo, simétrico con `add` | Vigente |
| [D-007](#d-007) | 2026-08-09 | Un artefacto usurpado se **reporta**, no se auto-repara | Vigente |
| [D-008](#d-008) | 2026-08-09 | El exit code de `awm init` responde por init, no por la salud del harness | Vigente |
| [D-009](#d-009) | 2026-08-09 | Los releases se serializan, y el tag se empuja antes que la rama | Vigente |
| [D-010](#d-010) | 2026-08-09 | Un hook que nunca corrió no se reporta `HEALTHY` | Vigente |
| [D-011](#d-011) | 2026-08-09 | Cada agente resuelve su raíz de configuración por su propia variable de entorno | Vigente |
| [D-012](#d-012) | 2026-08-09 | Worktree con fallback serial, no requisito duro (cierra DA-3) | Vigente |
| [D-013](#d-013) | 2026-08-09 | El set de referencia de sensores vive en el `pack.json` del registry (cierra DA-4) | Vigente |
| [D-014](#d-014) | 2026-08-09 | La detección de cobertura **reporta**, nunca instala ni configura (cierra DA-6) | Vigente |
| [D-015](#d-015) | 2026-08-09 | Umbral empírico ≥2, y es señal, no compuerta (cierra DA-5) | Vigente |
| [D-017](#d-017) | 2026-08-14 | Compatibility is evidence, not a fallback assumption | Active |
| [D-018](#d-018) | 2026-08-14 | Coverage reports never create a false green | Active |
| [D-019](#d-019) | 2026-08-14 | Schema v2 is a deliberate, reviewable migration | Active |
| [D-020](#d-020) | 2026-08-14 | Retrospective coverage runs before ledger archive | Active |
| [D-021](#d-021) | 2026-08-18 | AWM se licencia bajo Apache-2.0; la marca queda fuera del grant | Vigente |
| [D-022](#d-022) | 2026-08-19 | Un cambio de metadata publicada se titula `fix:`, y CI puede forzar el bump | Vigente |
| [D-023](#d-023) | 2026-09-29 | Custodia durable (`awm watch`) suspendida para todos los providers | Vigente |
| [D-024](#d-024) | 2026-10-20 | Qué se versiona bajo `.awm/` (bloque gestionado en `.gitignore`) | Vigente |
| [D-025](#d-025) | 2026-10-27 | Ciclo `--slice` + `closureOnly`; selección parcial nunca es evidencia de cierre | Vigente, salvo el reuse de cache (D-027) |
| [D-026](#d-026) | 2026-11-07 | `sliceCommand` + cache scoped⟂full + evidencia mecánica + ledger deferred (extiende D-025) | Vigente, salvo la cache (D-027) |
| [D-027](#d-027) | 2026-12-24 | Ningún resultado ya medido se reutiliza: cada solicitud ejecuta | Vigente |

---

## D-001

**AWM instala bundles, no artefactos sueltos.**

Las skills de AWM se apoyan unas en otras: el spine de `development-process` invoca `brainstorming`, `writing-plans`, los gates de QA. Una skill instalada sola casi nunca hace lo que el usuario espera.

**Implica:**
- `awm add <nombre>` resuelve **solo** contra bundles. Un nombre de skill devuelve `Bundle "<x>" not found in registry`.
- El flag `-t, --type` se eliminó. Existía, `add.ts` **nunca lo leía**, y la documentación lo presentaba como el camino scripteado — una invocación que siempre falló.
- Los playbooks de aceptación (`CORE-07`, `AG-03`) usaban esa invocación. **Nunca podrían haber pasado**: se escribieron contra la documentación, no contra el comportamiento.

**Si esto se revierte:** habría que implementar la instalación por artefacto de verdad, no reponer el flag. Un flag que no se lee es peor que uno ausente, porque promete.

---

## D-002

**Las rutas de instalación por proveedor se generan desde `cli/src/providers/index.ts`.**

La tabla escrita a mano afirmó durante varias releases que Antigravity instalaba en `~/.agents/skills` y `.agents/skills`; el código dice `~/.gemini/antigravity/skills` y `.agent/skills` (singular). El mismo error estaba duplicado en dos documentos.

**Implica:** `npm run docs:matrix` regenera; `tests/structural/support-matrix-is-current.test.ts` pone la CI en rojo si el documento y el código se separan. Ningún documento vuelve a escribir una ruta a mano.

---

## D-003

**Cuatro niveles: ✅ verificado · ⚠ sin verificar · ⛔ no soportado · 🔜 planeado.**

"Implementado" y "verificado" son afirmaciones distintas. La segunda exige que **una máquina lo haya ejecutado**.

**Implica:** `BLOCKED` en un playbook nunca se registra como `PASS`. Un nivel sube citando la evidencia (una corrida de CI, un playbook con resultado), no la intención.

**Evidencia de que no es burocracia:** macOS estaba en ⚠ solo porque nadie lo había agregado — "nada en el código es específico de macOS" era el argumento. Su primera corrida encontró un defecto de producto real (ver D-004).

---

## D-004

**macOS entra a la matriz de CI** (`ubuntu-latest`, `windows-latest`, `macos-latest`).

El repo es público: los runners no cuestan minutos.

**Lo que costó y lo que encontró:** cuatro rondas. Un bug de producto (la lista de backup nombraba el mismo archivo dos veces, porque `/var` es symlink a `/private/var` en macOS), un tercer archivo de tests con un problema que se había arreglado en dos, y una debilidad de timing preexistente.

**Patrón de fondo, 5 casos en un ciclo:** tomar una propiedad de la plataforma como universal — bit de ejecución, separador de ruta, prefijo del home sin normalizar, fin de línea, `/var` como directorio real. **La contramedida no es correr en más plataformas** (eso los encuentra tarde), es exportar la unidad y probarla con las dos formas del dato. Detalle en `AGENTS.md`, patrón `platform-property-assumed-universal`.

---

## D-005

**El gate del release corre en las tres plataformas.** (Opción 2 de las tres evaluadas.)

`release.yml` corría sus tests solo en `ubuntu-latest` y no dependía de la matriz `ci` — un workflow aparte, disparado por PR. Un fallo exclusivo de Windows o macOS publicaba a npm igual. **Pasó con la v3.13.7**, que salió con la matriz en rojo. `CLAUDE.md` afirmaba *"CI gates the release on the tests passing"*; era cierto para una plataforma.

`release.yml` tiene su propio job `test` con la matriz de plataformas. El job `release` declara `needs: [test]`: rojo en cualquier plataforma o en cualquier shard no publica. La suite de cada plataforma se reparte en shards (`jest --shard=i/N`); `cli/jest.sequencer.js` asigna cada archivo a exactamente un shard, balanceando por las duraciones de `cli/jest.weights.json` (un archivo sin peso también se asigna). Dentro de cada job Jest corre con `--maxWorkers=2`. Los pasos de una vez por plataforma (artefacto nativo, typecheck, support matrix, consumidor publicado) corren en el shard 1. `cli/tests/structural/native-release-artifacts.test.ts` verifica la matriz y el gate, y `jest-shard-partition.test.ts`, el reparto sobre los archivos reales.

**Por qué 20 jobs y dos workers (2026-12-25):** la suite pasó a sumar unos 400 min de test entre las seis plataformas y la CI, a más de 75 min de pared. Con `--runInBand` no alcanzaba: un repo público tiene 20 jobs concurrentes (5 de macOS), y repartir ese total en 20 jobs deja cada uno por encima de 20 min.

**Descartadas:**
- *Corregir la doc a "sobre Linux"* — honesto y sin riesgo, pero aceptaba que un bug solo-Windows pudiera publicarse. Este ciclo produjo cinco bugs específicos de plataforma; no es hipotético.
- *`workflow_run`* — más limpio conceptualmente, pero es el que más riesgo tiene de dejar de publicar en silencio si queda mal configurado. La duplicación de la matriz entre `ci.yml` y `release.yml` es el precio, y es visible.

**Costo:** el release espera a toda la matriz (antes de 2026-12-25, también al job `windows-shards`). En la [primera CI del shard](https://github.com/Kodria/agentic-workflow/actions/runs/35808870550), los siete jobs pasaron y el más lento tardó 16m27s, frente a 20m53s antes de separar las dos suites. **Medición 2026-10-18 (retro de #217):** con las suites del Change Record el job ARM de la matriz volvió a ser el camino crítico, con 36m44s y 36m19s en los releases [155](https://github.com/Kodria/agentic-workflow/actions/runs/39064678501) y [156](https://github.com/Kodria/agentic-workflow/actions/runs/39082751788) (remainder ~32 min, frente a 14m12s en el [153](https://github.com/Kodria/agentic-workflow/actions/runs/38297319379)); el release completo tarda ~37–42 min. Esas suites quedaron particionadas por #223; desde #239 corren en `windows-shards` sobre los dos runners de Windows.

---

## D-006

**`awm remove` acepta `[name]`, `--scope` y `--yes`.** Simétrico con `add`: si se puede instalar scripteado, se tiene que poder desinstalar scripteado.

Era interactivo puro. Una limpieza automatizada quedaba bloqueada, y el playbook (`CORE-17`) scripteaba `awm remove dev --yes` — una invocación que nunca existió. **Tercera vez en esta sesión** que un playbook se escribió contra lo que la doc prometía y no contra el comportamiento (las otras dos: `--type` en `add`, y `AG-03`).

**Dos límites deliberados:**
- **`--yes` sin nombre se rechaza.** Borraría lo que el usuario nunca eligió — un `rm -rf` silencioso sobre todo lo instalado. Sin nombre, la remoción sigue siendo interactiva: `--yes` salta la *confirmación*, nunca la *selección*.
- **`--yes` implica cero prompts.** La primera versión seguía abriendo el multiselect de agentes sin `--agent`, así que el flag prometía no-interactivo y colgaba cualquier script. Sin `--agent`, el default son los agentes habilitados — igual que `add`, `sync`, `update` y `doctor`.

El nombre es de **bundle**, por D-001. Remover lo que no está instalado no es error: reporta que nada coincidió y sale `0`, así que un script de limpieza es seguro de re-correr.

---

## D-007

**Cuando un tercero reemplaza un artefacto que AWM instaló, `doctor` lo reporta. No lo arregla solo.**

El caso apareció corriendo el playbook `agent-matrix` contra el binario real: Claude Code
trae su propia skill `mermaid-diagrams` y la materializó encima del symlink que `awm init`
había puesto en `~/.claude/skills/`. El agente cargaba la del tercero. `awm doctor` decía
`healthy`, `overall: healthy`, exit `0`; `awm sync` no lo tocaba.

**Por qué era invisible:** `classifySkillLinks` empieza con `if (!lst.isSymbolicLink()) continue`.
Eso es correcto para una skill que puso el usuario a mano — AWM no debe tocarla — y falso
cuando `state/artifacts.json` dice que esa ruta exacta es nuestra. El clasificador nunca
leía el ledger, así que no tenía cómo distinguir los dos casos. **El ledger de propiedad
existía desde siempre; ningún diagnóstico lo consultaba.**

**Implica:**
- `SkillIntegrity` gana una cuarta categoría, `usurped`, separada de `valid`/`repairable`/`dead`.
- `skills.global` pasa a `broken`, nombra qué fue reemplazado, y `overall` degrada.
- El remedio es `reinstall-usurped-skills`, **no** `repair-global-skills`: ese último solo
  re-linkea symlinks colgantes, así que correría limpio sin cambiar nada — mandar ahí al
  usuario sería peor que no ofrecer remedio.
- Solo aplica al renderer `link`. Para `cursor-mdc` / `copilot-instructions`, "no es un
  symlink" es el estado sano; contarlo pintaría de rojo toda instalación correcta.

**Por qué no se auto-repara:** restaurar el symlink exige borrar un directorio real con
contenido de un tercero. Eso es destructivo y no es reversible desde el backup de AWM, que
solo conoce lo que AWM escribió. Se reporta con nombre y remedio; la orden la da una persona.

**Efecto lateral, del mismo tipo de bug:** `MachineFacts.globalSkills` era una copia
estructural escrita a mano de `SkillIntegrity` (`{ valid; repairable; dead }`). Como era un
subconjunto exacto, TypeScript nunca se quejó, y al crecer el tipo real esta copia quedó
atrás en silencio. Ahora referencia el tipo. Es la misma clase que la tabla de renderers
duplicada de D-002: **una copia de algo que el código ya define en otro lado.**

---

## D-008

**`awm init` sale `0` cuando init hizo su trabajo, aunque el harness quede `degraded`.** (Opción 1 de las tres evaluadas.)

Salía `1` cuando el `doctor` posterior reportaba `degraded` — que en un primer run es lo
**normal**: dos pasos quedan `pending` porque `CONSTITUTION.md` y `AGENTS.md` los escribe
una sesión de agente, no el CLI. Un run donde no fallaba nada reportaba fallo.

**La evidencia de que era un bug y no una convención:**
- `awm init --yes && <siguiente>` se cortaba bajo `set -e` — en el único comando cuyo
  trabajo entero es arrancar un script de bootstrap.
- `core-acceptance.md` había crecido un recuadro **⚠️ Read this before judging any exit
  code** pidiendo ignorarlo. Cuando la doc tiene que pedir que ignores el comportamiento,
  el comportamiento es el problema.
- **Tres lectores independientes** lo reportaron como fallo: dos corridas del playbook
  `agent-matrix` marcaron AG-02 y CX-01 FAIL con `failed: 0` en su propio JSON.

**El contrato nuevo:**

| Código | Significa |
|---|---|
| `0` | Init hizo su trabajo. Puede quedar `degraded`; eso sigue siendo éxito. |
| `2` | No se completó: un gate rechazó, o un paso falló y se revirtió todo. |

`1` deja de usarse. La distinción `ok`/`degraded` no se pierde: sigue en el campo `result`
del `--json`, que es donde un consumidor que la quiera debe leerla. "¿El harness está
sano?" es la pregunta de `awm doctor`, no de `init`.

**Descartadas:**
- *Un flag `--strict`* — mantiene compatibilidad con scripts que hoy chequean el `1`, pero
  deja dos semánticas conviviendo y un flag más que explicar, para preservar un
  comportamiento que nadie quería.
- *Solo arreglar la doc* — riesgo cero, pero el próximo que escriba un script de bootstrap
  o corra un playbook vuelve a chocar. Ya se repitió tres veces.

**Costo:** es un cambio de contrato observable, así que sale como **major (v5.0.0)**. Un
script que hoy hace `awm init || echo degradado` deja de imprimir esa rama; el reemplazo es
leer `result` del `--json`.

**Cómo se detuvo:** el sitio que faltaba era el test ausente — ningún test preguntaba si un
script podía encadenar `awm init &&`. Había dos assertions de `toBe(1)`, y las dos
*documentaban* el bug en vez de detenerlo.

---

## D-009

**Los releases corren de a uno, y despues del publish el tag se empuja antes que la rama.**

Salio de validar la v5.0.0: **`4.0.1` existe en npm y no existe en git** — sin tag `v4.0.1`,
sin entrada de CHANGELOG, sin commit de bump. Es instalable y no hay forma de decir desde
el repo que la produjo.

**Como paso:** mergeé el PR #45 mientras el release de #44 estaba en vuelo. La corrida de
#44 hizo commit, tag, **publish**, y recien despues `git push origin main` — que ya estaba
atras, y fue rechazado por non-fast-forward. El job murio ahi. npm quedo con la version;
git no se entero.

**El orden importaba y estaba al reves.** El publish es irreversible; el push no. Todo lo
que se haga despues de publicar puede fallar y dejar a npm adelantado, asi que lo unico que
se decide es cuanto alcanza a quedar registrado.

**Implica:**
- `release.yml` declara `concurrency: { group: release-<ref>, cancel-in-progress: false }`.
  Serializa. `cancel-in-progress: false` es la mitad importante: cancelar un release a
  mitad de camino es justo el modo de falla que se quiere evitar — la segunda corrida
  **espera**.
- Despues del publish se empuja **primero el tag**, que no puede entrar en conflicto (es
  una ref nueva). En el peor caso queda la identidad exacta de lo publicado, y lo unico
  que falta es el commit de bump, que una persona repone.
- El push de la rama reintenta con `pull --rebase` (3 intentos). Si igual no entra, el
  error **nombra el estado real**: `vX.Y.Z YA SE PUBLICO en npm … NO re-publicar`, con la
  instruccion de reconciliar a mano. Un `failed to push some refs` pelado no le dice a
  nadie que npm quedo adelantado.

**El sitio que faltaba era el test ausente:** el happy path afirmaba que las dos lineas de
push existen — no en que orden, y nada cubria que pasa si una falla.

**Pendiente, y no lo decide el codigo:** que hacer con la `4.0.1` publicada. Las opciones
son dejarla (es funcionalmente la 4.0.0 mas el fix de `doctor`), taggearla
retroactivamente sobre el merge de #44, o deprecarla en npm. Deprecar es visible para
cualquiera que la instale, asi que lo decide una persona.

---

## D-010

**`awm hooks status` deja de decir `HEALTHY` sobre un hook que nunca se vio correr.**

Salio de la corrida del playbook de Codex en el VPC. La salida real que leyo quien lo corrio:

```
  Trust:              … pending-trust

  Status: HEALTHY
```

Dos lineas, contradictorias. `overall` se calculaba con `sessionStartScript.ok &&
settingsEntry.ok` — **ignorando `trust` por completo**. Los archivos estan, entonces
verde. Que el hook jamas se haya ejecutado no entraba en la cuenta.

`doctor --json` decia la verdad (`hook.trust: pending-trust`). La vista humana no, y es la
que mira una persona.

**Implica:**
- `overall` gana `PENDING_TRUST`: instalado y bien formado, pero nunca confirmado
  corriendo. No es `HEALTHY` — de un hook que nunca corrio no se puede afirmar que
  entregue contexto — y no es `DEGRADED`, porque no hay nada roto que arreglar.
- `trust: 'stale'` (el script cambio desde la ultima corrida confirmada) ahora si degrada.
  Era la rotura mas clara de las tres y se reportaba en verde.
- `PENDING_TRUST` sale `0`. Salir `1` en toda instalacion recien hecha convertiria el
  comando en ruido; el texto ya no miente, que era el problema.

**El sitio que faltaba era el test ausente:** los tests de Codex afirmaban `.trust` y
**nunca** `.overall`. El campo equivocado no lo miraba nadie.

**Ademas, `hooks` acepta `-a, --agent` como alias de `-t, --target`.** `hooks` nacio con
`--target` y el resto del CLI (`add`, `remove`, `sync`, `update`, `doctor`) usa `--agent`.
La asimetria se cobro la misma corrida: `awm hooks status --agent codex` fallaba con
`unknown option`. Se agrega alias en vez de renombrar, para no romper a quien ya scriptea
`--target`.

**Cerrado después:** el código `open-hooks-trust` era un remedio inejecutable — `doctor` lo
emitía y no estaba explicado en ningún lado. `awm hooks status` ahora reproduce el prompt
exacto que Codex muestra (`Hooks need review` / `Trust all and continue`), **texto observado
en una corrida real, no parafraseado**. Para un agente cuyo prompt nadie vio, el mensaje
queda genérico: inventarlo sería peor, porque mandaría a buscar algo que quizá no existe.

**Abierto, del mismo reporte:** `~/.codex/hooks.json` **no** vive bajo `AWM_HOME`, asi que
una corrida "aislada" del playbook deja ahi una entrada permanente apuntando a un directorio
temporal. La corrida del VPC termino con DOS entradas de AWM bajo `SessionStart`, ambas con
el mismo matcher. `awm init` no la reconoce como propia porque compara contra el
`scriptsDir` actual, y agrega otra. Falta decidir si eso se deduplica, se limpia en el
teardown del playbook, o ambas.

---

## D-011

**Cada proveedor declara su variable de entorno de configuración, y TODAS sus rutas la respetan.**

`awm hooks status` decía que el hook de Codex estaba instalado. Codex nunca lo ejecutaba. Los
dos tenían razón: en esa máquina `CODEX_HOME` apuntaba fuera del home, Codex leía
`$CODEX_HOME/hooks.json`, y AWM había escrito en `~/.codex/hooks.json`. **Instalación
correcta, en el archivo que nadie mira.**

Lo peor no fue el bug: fue que `doctor` lo reportara sano. Escribía y verificaba en el
mismo lugar equivocado, así que el diagnóstico confirmaba su propia suposición. Un chequeo
que solo puede ver lo que él mismo hizo no es un chequeo.

**La asimetría de fondo:** AWM honra `AWM_HOME` para sí mismo desde siempre, y le negaba
esa misma cortesía a todos los agentes que administra. Cada ruta de proveedor salía de
`homeDir()` y punto.

**Implica:**
- `ProviderConfig` gana `configHome: { envVar, dir, resolved }`. Una sola tabla, `CONFIG_HOME`.
- `codex: { envVar: 'CODEX_HOME' }` — **confirmado contra el binario real** (0.146.0).
- Los demás quedan en `envVar: null`. Eso es *"no le conocemos override"*, no *"no tiene"*.
  **No se inventan variables:** una que no exista prometería una configurabilidad que no
  funciona, que es peor que no ofrecerla. Confirmar una es cambiar una línea.
- Una variable vacía o en blanco (`export CODEX_HOME=`) cae al default. Tomarla al pie de
  la letra dejaría las rutas colgando de la raíz.
- **Las convenciones compartidas no se mueven.** `~/.agents/skills` lo usan Codex y
  OpenCode: es del ecosistema, no de un agente. Moverlo con `CODEX_HOME` desconectaría a
  OpenCode de sus propias skills.

**El guard es una propiedad, no una lista.** `provider-paths-honor-config-home` recorre la
tabla entera: para cada proveedor que declare override, setearlo tiene que mover **todas**
sus rutas propias. Eran tres las afectadas (`hooks.json`, `agents/`, `AGENTS.md`) y
arreglar dos habría dejado el bug vivo en la tercera — el patrón que más se repitió en este
repo. Verificado por revert: devolver **una sola** ruta al hardcode pone el guard en rojo.
Un proveedor nuevo lo hereda sin que nadie se acuerde.

**Efecto lateral que vale:** el aislamiento de los playbooks ahora funciona de verdad. Antes
`AWM_HOME` no alcanzaba, porque los archivos del agente viven fuera de él y una corrida de
prueba contaminaba el `hooks.json` real — que fue justo lo que hizo dudar del resultado.

**Cerrado el mismo día.** Con el hook registrado donde Codex mira, Codex mostró su prompt
`Hooks need review`, se otorgó la confianza y el hook corrió — sin bypass. Codex pasa a ✅
en las tres columnas. La compuerta de confianza era real pero **no** era la causa: nunca se
llegaba a ella. Una hipótesis plausible que resultó falsa, y solo el diagnóstico de la ruta
la separó del síntoma.

---

## D-012

**El worktree es el camino preferido, con fallback serial. No es requisito duro.** (Cierra DA-3.)

La duda era si R5 debía exigir worktrees o degradar a ejecución serial cuando no estén
disponibles. **La respuesta ya estaba en el código:** el reducer de R5 implementa
`FALLBACK_PENDING` → `SERIAL` con `begin-fallback`, y la restricción C2 define exactamente
cuándo se permite — solo cuando todos los tracks están `REMOVED` o nunca pasaron de
`DECLARED`.

Lo importante es lo que ese diseño **no** hace: `BLOCKED` significa *"no pude probar de
quién es este recurso"* y **jamás** habilita serial. Mientras haya un track bloqueado, la
cohorte espera evidencia de una persona. Degradar a serial con worktrees ajenos vivos sería
correr encima de algo que no probamos que sea nuestro.

**Implica:** exigir worktrees habría hecho a R5 inutilizable donde no se pueden crear, y no
hay ninguna garantía que se gane con esa exigencia — el fallback ya es seguro por
construcción. Se cierra a favor de lo ya construido.

---

## D-013

**El set de referencia de cada sensor-pack vive en su `pack.json`, en `awm-baseline-registry`.** (Cierra DA-4.)

R2 necesita saber qué sensores *debería* tener un stack para reportar cuáles faltan. La
pregunta era dónde vive esa lista y quién la mantiene.

`sensor-packs/<pack>/pack.json` ya existe para `generic`, `js-ts`, `python` y `shell`. El
set de referencia es una propiedad **del pack**, no del CLI: se versiona con él, se
distribuye con él y se actualiza por el mismo flujo — editar el registry → tag → `awm update`.

**Por qué no en el CLI:** metería conocimiento de stacks concretos dentro del binario, que
es exactamente lo que se sacó al eliminar `FALLBACK_DEFAULTS`. El CLI compara; el registry
declara.

**Quién lo mantiene:** quien mantiene el pack. Un pack sin set de referencia no es un error
— es un pack que todavía no declara cobertura esperada, y R2 lo reporta como tal en vez de
inventar un default.

---

## D-014

**La detección de cobertura reporta lo que falta. No lo instala ni lo configura.** (Cierra DA-6.)

Es la misma frontera que el brief ya declara fuera de alcance (*"auto-instalar/configurar
sensores"*) y la misma disciplina de D-007: cuando la acción correctiva toca el estado del
usuario, AWM la **nombra** y la ejecuta una persona.

**Implica:** R2 emite qué sensor falta para qué clase de defecto, y **con qué comando
agregarlo**. No lo corre. Un remedio nombrado y ejecutable es el estándar que fijó D-010; un
remedio auto-aplicado sobre la configuración de calidad de un proyecto ajeno no lo es.

---

## D-015

**Umbral empírico ≥2 por defecto, y es una señal, no una compuerta.** (Cierra DA-5.)

R3 detecta clusters de defectos convergentes en el ledger que ningún sensor cubre. El
umbral por defecto es **2**, por consistencia con lo que ya existe: `awm ledger recurring
--min 2` es lo que `harness-retro` usa hoy para decidir si vale estructuralizar.

**Lo que NO significa:** que 1 ocurrencia se ignore. `harness-retro` ya documenta que la
recurrencia es *"una señal a sopesar, no un umbral que pasar"* — un hallazgo único de alta
severidad puede estructuralizarse igual. R3 hereda ese criterio: ordena y destaca, no filtra
en silencio.

Un umbral que descarta sin decirlo convierte a la herramienta en un lugar donde la evidencia
se pierde, que es lo contrario de para lo que existe el ledger.

## D-016 · La agnosticidad de providers deja de ser un acto de fe

**Decisión:** `AWM_CONTROLLER_ARGV` — un array JSON que redirige el lanzamiento del
controller a un comando propio, conservando el resto del adapter (actividad,
`safeToReplace`, fencing, custodia).

**El problema no era técnico, era epistemológico.** `adapter.ts` abre diciendo "la logica
del supervisor no conoce providers: conoce este contrato". Pero los únicos adapters
construibles eran `codex` y `claude-code`, así que esa afirmación **no se podía romper**.
Una propiedad que ningún experimento puede refutar no está verificada: está creída.

**Lo que habilita, además de testear:** certificar el contrato supervisor↔controller con un
controller determinista — procesos reales, git real, journal real, **cero tokens** — en vez
de pagar un ciclo agéntico completo por cada corrida. El plan original de R5-T16 pedía dos
corridas con LLM real; medido contra la suite ya existente (que cubre bootstrap, join y
teardown con git real, más crash/restart con procesos reales y `SIGKILL` de grupo), esas
corridas volvían a probar lo ya probado a costo abierto. Se separaron las dos afirmaciones:
el **contrato** lo certifica el controller scripteado; que **un LLM sepa ocupar el rol** es
una propiedad del agente, opcional y explícitamente marcada como no verificada.

**Array JSON, jamás una línea de shell** — misma doctrina que el argv de integración de los
tracks (C4). Validado en el borde y **fail-closed**: cualquier cosa que no sea un array no
vacío de strings no vacíos es un error explícito, nunca un fallback silencioso al provider
nativo. Un override mal escrito que "funciona igual" lanzaría el agente real, con su costo
en tokens, sin que nadie note que el override no aplicó.

**Lo que el seam encontró apenas se usó** (todos defectos del controller de prueba, no del
producto — y cada uno confirma que el mecanismo correspondiente funciona):

- Un controller que no emite heartbeat es declarado en stall y superseded en loop.
- Las requests de una generación superseded se rechazan (`request-rejected-stale`): el
  fencing es real y observable.
- Sin `register --entity track-integration`, el supervisor **fail-closea** en vez de
  inventar el comando de integración.

**Lo que quedó abierto, sin maquillar:** la cohorte no alcanza `COMPLETE` bajo supervisor
vivo con relevo. Tres fixes al controller de prueba corrigieron tres defectos reales y el
síntoma persistió — a los ~3,5 min del `SIGKILL` el token del controller vivo pasa a stale
sin causa raíz identificada. **No se intentó un cuarto fix a propósito:** tres intentos
fallidos sobre el mismo síntoma indican que el problema vive en otro nivel, y seguir
parchando produce un verde que no significa nada. Queda como `pending` nombrado en la matriz
y como hallazgo con evidencia en `docs/research/r5/README.md` — nunca como `pass`, y nunca
como test tolerado en rojo.

---

## D-017

**Compatibility is evidence, not a fallback assumption.**

The CLI resolves a version-aware pack against local project evidence only. The
registry owns variants and their certified ranges; the CLI owns parsing,
bounded probes, and the explicit result. A future or unavailable tool is not
silently run through PATH and is never treated as a compatible default.

## D-018

**Coverage reports never create a false green.**

Static coverage, empirical ledger analysis, missing evidence, legacy packs, and
unverifiable probes are distinct states. Reporting is read-only: the command
does not install a sensor, write a baseline, or alter a ledger to improve its
own result.

## D-019

**Schema v2 is a deliberate, reviewable migration.**

V2 stores selected variants, structured commands, assets, provenance, and
compatibility evidence. Legacy manifests and packs remain readable as
`compatible-unverified`; migration happens through explicit initialization and
review, never as a hidden rewrite during a diagnostic command.

## D-020

**Retrospective coverage runs before ledger archive.**

The retrospective consumes static and empirical coverage while active and
archived ledger evidence is still bounded and attributable. It may recommend a
new reusable control from repeated classified findings, but archival must not
erase the feedback signal first. Until the registry's T12 integration is
published, this is an operating rule: run `awm sensors coverage --min 2`
manually before `awm ledger archive`; the CLI does not yet enforce ordering.

## D-021

**AWM se licencia bajo Apache-2.0, y la marca queda deliberadamente fuera del grant.**

El proyecto se publicaba en npm sin licencia coherente: no existía archivo
`LICENSE`, el README declaraba MIT y `cli/package.json` publicaba ISC. Un
equipo con revisión de compliance no puede adoptar un paquete cuya licencia
declarada difiere entre el repositorio y el registro.

Se elige Apache-2.0 sobre MIT/ISC por tres razones concretas, no por
preferencia: concede patentes de forma explícita (MIT e ISC no dicen nada al
respecto, y el silencio es el problema cuando una organización adopta la
herramienta), obliga a señalar los cambios en obras derivadas, y es la licencia
que pasa revisión corporativa sin discusión.

**Implica:**
- `LICENSE` (texto verbatim) y `NOTICE` en la raíz de este repo y del registry;
  ambos repos comparten licencia para que no haya que razonar dos veces.
- `cli/package.json` declara `Apache-2.0`, y el README dejó de decir MIT.
- Las skills del registry llevan `license: Apache-2.0` en su frontmatter: el
  campo es parte de la especificación Agent Skills y hace que la procedencia
  viaje con la skill incluso fuera del registry.
- Las contribuciones entran bajo la misma licencia sin trámite adicional: la
  §5 de Apache-2.0 ya establece inbound = outbound. **No se exige firma DCO por
  commit.** En un flujo delegado a agentes el autor del commit es una
  herramienta, y una certificación firmada por una herramienta no certifica
  nada; el acto humano es abrir y mergear el PR, así que ahí vive la
  declaración. Una herramienta que construye flujos agénticos no puede publicar
  una política de contribución que su propio flujo incumple en cada commit.
- **Relicenciar sigue siendo posible mientras el titular sea el único
  contribuyente**, y deja de serlo con el primer PR de un tercero que se
  mergee. Por eso no queda un CLA pendiente: queda una regla con disparador —
  el día que un PR externo valga la pena, la decisión de CLA se toma **antes**
  del merge, no después. Está escrita en `CONTRIBUTING.md` de ambos repos.
- **La marca no viaja con el código.** Apache-2.0 §6 no concede derechos de
  marca, y eso es intencional: el código es libre, el nombre es el control que
  queda. Un fork puede existir y usar todo el código; no puede presentarse como
  AWM.

**Lo único que esta decisión NO resuelve es la titularidad**, y no puede
resolverlo desde el repositorio: elegir licencia presupone ser el titular. Ver
[#84](https://github.com/Kodria/agentic-workflow/issues/84). Si esa
verificación arrojara titularidad compartida, la licencia elegida no se
invalida — se vuelve una decisión que hay que acordar con el cotitular, y una
licencia coherente sigue siendo estrictamente mejor que la contradicción
MIT/ISC que había antes.

## D-022

**Un cambio que altera metadata publicada del paquete se titula `fix:`, y CI tiene una salida de emergencia para forzar el bump.**

`determineBump` devuelve `null` cuando ningún commit desde el último release es `feat`,
`fix`, `perf` ni breaking (`cli/src/release/core.ts`). Eso es correcto y hay que
conservarlo: un `chore:` de documentación no debe publicar a npm.

Pero deja un hueco que costó un release. El PR #88 corrigió la licencia publicada
—`"license": "ISC"` → `"Apache-2.0"`— y se mergeó titulado `chore(legal):`. El workflow
corrió **en verde**, `determineBump` devolvió `null`, y no se publicó nada: `main` quedó
con la licencia correcta mientras npm siguió entregando `8.1.2` con `ISC`. El defecto que
el PR venía a arreglar siguió vivo justo donde importaba, y el pipeline verde decía lo
contrario.

Es la misma familia que D-005 y que la lección de `auto-tag` en el registry: **un job
verde tiene dos causas posibles, y desde afuera son indistinguibles.** Acá el job no
falló — simplemente no hizo nada, que es la variante más silenciosa.

**Implica:**
- **Regla de título:** un cambio que altera lo que se publica —campos de
  `cli/package.json` que viajan al registro, contenido del paquete— se titula `fix:`,
  aunque coloquialmente sea "una tarea". El criterio no es cómo se siente el cambio, es
  si el consumidor recibe algo distinto.
- **Salida de emergencia:** `release.yml` expone un input `bump` en `workflow_dispatch`
  (`auto` | `patch` | `minor` | `major`) que se traduce a `--force`. El flag ya existía en
  el CLI y estaba cubierto por tests; lo que faltaba era que CI pudiera alcanzarlo. Un
  push a `main` nunca fuerza nada: `auto` es el default y el camino normal queda idéntico.
- **Gate que lo sostiene:** `tests/structural/release-flags-are-reachable-from-ci.test.ts`
  deriva los flags del propio `parseArgs` y exige que cada uno esté expuesto en el
  workflow o excluido con un motivo escrito. Un flag agregado mañana obliga a decidir en
  vez de heredar el silencio. La comprobación corre sobre el workflow **sin comentarios**:
  mencionar un flag en un comentario no lo hace invocable, y la primera versión del test
  se dejaba engañar por eso.

## D-023

**Custodia durable (`awm watch` / Camino B) queda suspendida para todos los providers hasta retomar routing/custody.**

El camino soportado de trabajo desatendido es la sesión nativa del provider
(`compact-slices/v1`, sin journal). El supervisor durable —journal, relaunch de
controller, jobs de verificación— no está funcionando bien en ningún provider y
estaba causando problemas operativos; no se borra la maquinaria, se apaga el
opt-in.

**Implica:**
- Todo verbo de `awm watch` (incluido `--init`, `rebind`, recoveries,
  `archive-unused`, `journal-status`) sale fail-closed con un mensaje fijo.
- La admisión nativa v1 desatendida trata cualquier journal residual como
  `journal: "not-required"` mientras dure la suspensión, para que un leftover
  no atrape la sesión.
- La suite Jest re-habilita la maquinaria con `AWM_ALLOW_DURABLE_CUSTODY=1`
  (solo en el harness). Los operadores no setean esa variable.
- Cuando se retome routing/custody, se levanta la suspensión en
  `cli/src/core/journal/durable-custody.ts` y se revalida el camino.

## D-024

**Política canónica de qué se versiona bajo `.awm/`.**

La carpeta `.awm/` del proyecto mezcla config compartida y estado runtime local.
Sin una allowlist explícita, o se commitea journal/ledger (ruido, conflictos,
fingerprints) o un `.awm/` bare ignora la config que el equipo necesita.

**Versionar (commit-able):**

- `.awm/sensors.json`
- `.awm/sensors.baseline.json`
- `.awm/context/index.json`
- `.awm/profile.json`
- `.awm/context-budget.json`

**Local (ignorado / no trackeado):**

- `.awm/journal/`
- `.awm/ledger/`
- `.awm/evidence/`
- `.awm/track.json`
- `.awm/sensors/runs/`
- cualquier otra ruta bajo `.awm/` que no esté en la lista versionada

**Implica:**

- Un bloque marcado `# AWM:GITIGNORE:BEGIN` … `# AWM:GITIGNORE:END` en `.gitignore`
  es la fuente git-facing; lo escriben `awm sensors init` y `awm watch init`
  (`cli/src/core/awm-gitignore.ts`).
- `awm doctor` y `awm preflight` fallan (blocking) si hay runtime trackeado o
  config versionada ignorada / bloque ausente, y proponen remedio
  (regenerar bloque y/o `git rm --cached`).
- Alineado con `RUNTIME_STATE_EXCLUDES` en change-record dirty detection.

## D-025

*El reuse de cache que esta decisión permitía quedó derogado por [D-027](#d-027).*

**Ciclo `--slice` + `closureOnly`: DONE de slice usa `--slice`; QA / docs / finish / Change Record exigen full gate.**

`awm sensors run --slice` corre todo sensor seleccionado habilitado y aplicable cuyo `closureOnly` efectivo no sea true, y omite los `closureOnly` (típicamente `mutation`). Eso acorta el loop de implementación sin cobrar el trabajo de cierre en cada slice. El full gate (sin `--slice`) sigue siendo el único camino que escribe un receipt de Change Record y el que cierran QA, docs y finishing.

**Implica:**
- Task / slice DONE: `awm sensors run --slice` con `overall: pass` basta, salvo que el plan o la constitución del proyecto endurezcan el gate.
- QA (`post-implementation-qa`), docs Step 5 (`post-implementation-docs`), finishing y Change Record: full-gate `awm sensors run` (reuse de cache permitido cuando el digest coincide).
- `--slice`, `--fast`, `--slow` solo, y `--changed` **nunca** son closure evidence para QA, docs, finishing ni Change Record validation.
- Constituciones pueden endurecer (exigir full gate antes); no pueden debilitar esta regla.
- El wording de skills vive en el companion plan del registry: `awm-baseline-registry` → `docs/plans/2026-10-27-sensor-execution-optimization-registry-plan.md` (tras publicar el CLI que parsea `inputs` / `closureOnly`).

**Si esto se revierte:** volvería el costo de mutation (u otros `closureOnly`) en cada slice, o se aceptaría evidencia parcial como cierre — ambos fallan el contrato de #236 / RF-5.

## D-026

*La cache de resultados (scoped y full) quedó derogada por [D-027](#d-027); el resto sigue vigente.*

**`sliceCommand` estructurado extiende D-025; cache scoped ⟂ full; full gate sigue siendo la única evidencia de Change Record / finish; findings deferred exigen consumo QA vía ledger.**

D-025 definió el ciclo `--slice` + `closureOnly` (omitir sensores caros en el loop de slice). Esta decisión añade el opt-in estructurado `sliceCommand` (misma forma que `changedCommand` / `fileInput`) para correr un comando con alcance de archivos del slice en vez de omitir el sensor; aísla la cache scoped de la full; introduce receipts `MechanicalRunEvidence` vía `awm evidence run` / `verify` (distintos de `CycleEvidenceV1`); y da al ledger estado deferred/resolved con `id` estable para que QA consuma findings aplazados sin inventar un segundo store. El contrato es agnóstico de herramienta: fixtures pueden usar un stub; no se fija un mutator ni un lenguaje concreto.

**Implica:**
- Con `--slice`, un sensor `closureOnly` con `sliceCommand` usable corre sobre el alcance de archivos del slice (base = `--base <sha>` del inicio del slice). Sin `sliceCommand`, se omite como en D-025. `--base` solo es obligatorio cuando algún sensor seleccionado va a ejecutar `sliceCommand`; bare `--slice` sigue siendo compatible.
- Alcance irresoluble (falta `--base`, `fileInput` inválido, error de resolución) → non-pass con razón explícita. Alcance vacío tras filtros de extensión → `skip` con razón (no `pass`); ese skip solo no tumba el gate del slice.
- Entradas de cache con `scope=slice` nunca satisfacen ni se leen en full gate; un pass scoped nunca aparece como `cached: true` en un full-gate run. Docs / finish / Change Record siguen exigiendo full-gate `awm sensors run` (sin `--slice` / filtros parciales); reuse de cache full-scope cuando el digest de `inputs` coincide — no forzar re-exec caro con `--no-cache` si el digest full no cambió. Sensores project-declared pueden adjuntar un plan scoped (mediciones) cuando hay `inputs`/fingerprint; sin versiones live de tool/runtime siguen sin leer/escribir cache (RF-2.10).
- `awm sensors run` / `sliceCommand` no escriben `MechanicalRunEvidence`; el contraste de sensores usa provenance/`cached`/fingerprint. Comandos arbitrarios usan `awm evidence run` + `awm evidence verify` (argv esperado obligatorio tras `--`).
- Findings de review deferred van al ledger (`--deferred`, `resolve --id`, `list --deferred-open`); QA debe consumir deferred-open vía ese estado (política registry); el CLI no escribe `awm-qa-complete`.

**Si esto se revierte:** o se vuelve a omitir siempre el sensor caro en cada slice (sin opt-in scoped), o un pass scoped / evidencia parcial se aceptaría como cierre — ambos rompen #246 / RF-6.4 y el aislamiento RF-2.2.

## D-027

**Ningún resultado ya medido satisface una solicitud nueva: se quita la cache de resultados de sensores.**

El CLI no puede enumerar todo lo que lee una herramienta (configuración que importa o extiende, archivos ignorados, instalaciones, entorno, servicios). Un digest sobre los `inputs` declarados podía dar por válido un resultado que ya no lo era. Enmienda del 24-12-2026 al diseño [`quality-evidence`](plans/2026-12-23-quality-evidence-design.md).

**Implica:**
- Cada `awm sensors run` y cada `awm evidence run` ejecuta; la salida de cada sensor dice en `reuse` por qué (`unknown-inputs`, o `deferred` si no corrió). `--no-cache` se acepta sin efecto. `evidence verify` → `match` dice que el recibo corresponde, no que sirva como corrida nueva.
- `inputs` se sigue aceptando en packs y manifiestos, pero no habilita reuse.
- Los receipts nuevos son schema `1`; los schema `2` se leen y sus mediciones no dan nada. Todo cambio posterior al commit verificado fuera de `docs/changes/` es tardío, documentación incluida (fuera de un ciclo de calidad).
- Costo aceptado: `mutation` y demás sensores caros ya no salen gratis en una segunda corrida del full gate. `--slice` (D-025, D-026) sigue siendo la forma de acortar el loop.

**Si esto se revierte:** vuelve la posibilidad de certificar un commit con un resultado medido sobre otro contenido.

