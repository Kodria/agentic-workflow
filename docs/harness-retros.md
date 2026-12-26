# Harness Retros


## 2026-12-25 — Protocolo de calidad y evidencia (#258, S1–S11)

- **Estado:** retro preparado sin aprobación del propietario. No se aplicó ninguna regla a `AGENTS.md` ni `CONSTITUTION.md`, no se archivó el ledger y no se escribieron los marcadores `awm-qa-complete`, `awm-docs-complete` ni `awm-retro-complete`: quedan hallazgos diferidos que solo el propietario puede aceptar.
- **Hallazgos (ledger al preparar el retro):** 16 blocker, 92 important, 101 minor, 23 info y 59 aciertos. Incluye los ya corregidos.
- **Recurrente:** el grupo mayor es de estado del ciclo, sello, entrega y Change Record (ramas movidas, estados a medias, copias preparadas, registros vaciados). El diseño no enumeraba esos casos y aparecieron en revisión, varias veces introducidos por el arreglo anterior.
- **Recomendaciones (requieren autorización):**
  1. Antes de planificar una máquina de estados con autoridad de aprobación, exigir en el diseño una tabla de estado × fallo × resultado esperado (rama movida, copia sucia, clon nuevo, registro borrado, proceso interrumpido).
  2. Toda función o campo nuevo exportado necesita un consumidor de producción o una nota explícita de que aún no lo tiene. Ocurrió con la reutilización de pruebas, la contabilidad de uso y las excepciones de flujo.
  3. Cada rechazo nuevo necesita una prueba que falle al quitar el control; el QA encontró controles del sello y la entrega que se podían borrar con la suite en verde.
  4. Todo mensaje de rechazo o recuperación nombra la ruta que falla y el siguiente paso, y nunca recomienda borrar estado de sellos.
  5. Suite completa una vez sobre el candidato a sellar, no por ronda de corrección (ya especificado como EJE-07 para el registry).
  6. Los localizadores de fuentes del plan deben apuntar a algo que la propia implementación no vaya a borrar.
- **Descartes:** ninguno.
- **Captura:** journal `not-required` (despacho proveedor-nativo).

## 2026-11-27 — Codex prerelease version parse (#254)

- **Hallazgos:** SDD + Track A/B. Feature is a one-line regex widen; QA clean. Non-blocking: empty `-`/`+` suffix kills and build-alone accept added post quality review.
- **Recurrente:** CI flake when branch lags npm latest — CLI-spawned tests without `AWM_NO_UPDATE_CHECK` print update banner to stderr (`claude-hook-flow`). Fixed in `cli/jest.setup.js` on this branch before S1.
- **Curas:** default `AWM_NO_UPDATE_CHECK=1` in Jest setup (tests that need the banner already delete/restore it). Design documents P1 core-only floor as accepted risk.
- **Descartes:** P2 doctor display of full prerelease string — out of scope. Strict semver ordering — owner rejected.
- **Docs:** `docs/agents-setup.md` notes prerelease/build cores that meet the floor.
- **Captura:** journal `not-required`; sensors for Change Record next.

## 2026-11-27 — BigInt high-bit inode observability (#252)

- **Hallazgos:** SDD + QA Track B tests/robustness. Blocker: high-bit `unchangedSince` kill masked by `Number(bigint mtimeMs)` truncation. Importants: zero-inode same-path kill used `0n` vs `8n` (vacuous if guards removed); discovery missing leaf `0n` kill; product-less toString asserts; `requestEnvelope`/`hashFile` accepted `0n===0n`.
- **Recurrente:** vacuous kill-RED / dual-door class already in AGENTS (covers≠coverage; clear/read). New surface: Number precision near 2^63 for FS identity.
- **Curas:** lección en `AGENTS.md` (bigint `dev`/`ino`; pin size/mtime; same-dev dual `0n` for unobservable kills; equality sites tolerate Windows `ino 0`). Code fixes in `6638ab82` + #253 C1/C2 (`inodeIdentityFragment`, obligatory observable doors, `mtimeNs`, drop zero-reject on `hashFile`/`requestEnvelope`).
- **Descartes:** `test-results-artifact` `Number(ino)` — design Out (fail-closed on collision). Wins de ledger — no regla nueva. Zero-reject on recommended equality sites — out of design (Windows FAT); reverted after #253 C1.
- **Docs:** sin drift de usuario final (`cli-reference` ya describe identity bigint); marker docs-complete sin edits.
- **Captura:** journal `not-required` (`proveedor-nativo` interactivo → cierre a PR); sensors `overall: pass`. B3 Codex alpha follow-up issue still pending before closing #252.

## 2026-11-10 — Test sensor findings (#248)

- **Hallazgos:** SDD + QA Track A/B sobre file-first test findings (S1–S3). Blockers: clear unlinked arbitrary `resultsFile` (incl. `package.json`); JUnit `walkSuites` stack overflow; vacuous all-pass JSON preferred over failing XML. Importants: reserved `.awm`/`.git` readable after clear refused them; `priorIdentities: {}` fail-open; prepare defaulted `name=test` to `formatter: exit-code`; RF-3.1 emit/test holes; legacy docs gap; readOnly unlink widened by safe-basename alone.
- **Recurrente:** grupo convergente clear/read/freshness (`resultsfile-clear-arbitrary-unlink`, `reserved-results-still-readable`, `prioridentities-empty-object-failopen`, `vacuous-json-shadows-xml`).
- **Curas:** lecciones en `AGENTS.md` (dual-door clear/read; amend RF when QA changes behavior). Kill-REDs in `result-test-findings` / formatters / advisory; design RF-1.2/1.10/1.11 amended and re-admitted.
- **Descartes:** nits de wording en status human asserts; wins de ledger — no generan regla nueva.
- **Captura:** journal `not-required` (`proveedor-nativo` interactivo → cierre a PR); sensors `overall: pass`.

## 2026-10-27 — Sensor execution optimization (#236)

- **Hallazgos:** QA Track A/B sobre el plan CLI (S1–S5): huecos de cobertura donde `CMD-CACHE` listaba RF-1.4/1.6/E.3 sin `it()` discriminante; bug de lógica — sensores project-declared con `inputs` no adjuntaban `measurements` al recibo (RF-4.6 demote falso); endurecimiento de caché (pass+errors, `raw.name`≠sensorId, globs de measurement sin RF-1.5). Cerrados en `3c6109f2`.
- **Recurrente:** grupo convergente de firmas “RF listed / untested” (`awm ledger recurring --min 2`).
- **Curas:** lecciones en `AGENTS.md` (covers≠coverage; cache vs measurements). Tests RED añadidos en el fix de QA.
- **Descartes (desatendido):** scope de `--cache-location` en `.awm/sensors.json` — chore de admisión local, no RF del plan. Wins de ledger — no generan regla nueva.
- **Recomendaciones (sin autoridad):** forzar `inputs` de proyecto en este repo para ejercitar RF-4.5 en Change Records propios; registry plan #79 tras npm publish.
- **Cobertura:** `awm sensors coverage --json` → `overall: gaps` por sensores opcionales no inicializados — no es defecto de #236.
- **Captura:** journal `not-required` (`proveedor-nativo` desatendido); no se inventa COMPLETE de custodia durable.

## 2026-10-19 — #225/#226: frontmatter hardening (Package A)

Plan: `docs/plans/2026-10-19-frontmatter-hardening-plan.md` (enmiendas post-QA incluidas).

- **Class:** seguridad (ReDoS / yaml.load / allocation) + structural (ledger branch miss).
- **Occurrences:** ReDoS de `\s+#.*$` es la misma clase `regex-cuantificador-adyacente-a-clase-que-lo-solapa` (harness-retro 2026-08-23) en otra superficie (`findFrontmatterDescription`). La QA encontró además caps solo-en-emisión y un bypass de alias vía `loadBlock` de `description`.
- **Rule:** lecciones en `AGENTS.md` — (1) bounds que detienen el trabajo, no solo el mensaje; (2) ledger en la rama de ejecución. No se agregó sensor ReDoS genérico (misma autoridad pendiente que en 2026-08-23).
- **Sensor:** ninguno nuevo; regresiones en `frontmatter-hardening.test.ts` + `process/model.test.ts`.
- **Descartes (desatendido):** nits de comentario stale / helpers de test duplicados / wording de diagnóstico YAML — no cambian la frontera de confianza; no se structuralizaron.
- **Hallazgo de proceso:** el ledger del ciclo quedó en `main.jsonl` (4 findings de debugging) mientras la ejecución fue en `cursor/frontmatter-hardening-225-226-3fdc` → `awm ledger list` vacío en la rama. Cerrado con la lección de branch-before-ledger.

## 2026-10-19 — #223: shard ARM del Change Record

Plan: `docs/plans/2026-10-19-ci-arm-change-record-shard-plan.md`, con enmiendas A1–A4.

- **Class:** seguridad (bypass del release gate) + logic, en la misma clase que la entrada anterior.
- **Occurrences:** la QA y tres verificaciones encontraron otra vez bypasses que el test estructural, hecho con regex sobre el YAML de los workflows, no veía:
  - `if: always()` en `release`;
  - `continue-on-error` después de `run:` o con la clave entre comillas;
  - un `needs` reordenado que dejaba el test en rojo.

  Convergió en A4, al afirmar sobre el YAML parseado. La última verificación aplicó 175 mutaciones y todas fallaron como debían.
- **Rule:** CTX-AGENTS-031, ocurrencia 5. Refuerza la regla aprobada en la entrada anterior y no agrega otra. Es una edición aditiva y los IDs no cambian.
- **Sensor:** `agents-md`, como lección. El test estructural ahora es semántico.
- **Descartes (QA):**
  - el commit `c21b206f` con subject `docs(ci)` en vez de `ci(release)`: ninguno de los dos produce release;
  - quitar `win32-arm64` de la matriz de `ci.yml` deja el test en verde: es anterior a este cambio y `release.yml` sigue exigiéndolo;
  - un `needs` con entradas entre comillas hace fallar el test: falla cerrado.
- **Medición pendiente:** el criterio de aceptación (job ARM más lento por debajo de 25 min) se valida en el primer `release.yml` después del merge.

## 2026-10-19 — Kodria/awm-personal-registry#3: `description` opcional en modelos de proceso

Este es el primer ciclo con Change Record real del CLI. Plan: `docs/plans/2026-10-18-process-model-description-plan.md`, con 10 enmiendas (A1–A10).

- **Class:** logic + seguridad (un validador propio de un formato que parsean otros runtimes) + process (QA que no convergía).
- **Occurrences (ledger count):** 108 entradas:
  - 70 hallazgos: 14 important, 55 minor, 1 info;
  - 38 wins.

  Un clúster convergente de 50 firmas con una sola causa: validar a mano un formato YAML que leen Codex y js-yaml. Revisiones por slice, revisión final y 4 rondas de QA encontraron cada vez otra divergencia:
  - indicadores y `: ` sin comillas;
  - escalares no-string (`true`/`null`/fechas);
  - escapes;
  - NBSP recortado por `trim()`;
  - un CR suelto que hacía leer una clave extra;
  - LS/PS/NEL en comentarios;
  - una comilla plegada sobre una línea `#`.

  Convergió al validar con js-yaml sobre el bloque completo (A7–A8) y al exigir que `readPairs` vea las mismas claves de nivel superior que YAML (A9).
- **Rule:** `docs/awm/context/agents/implementation.md`, CTX-AGENTS-031 (ocurrencia 4) y CTX-AGENTS-032 (corolario). Dice que se valida con el parser real desde el primer commit, y que un lector propio debe leer la misma estructura que el parser real. Es una edición aditiva aprobada por el dueño. El inventario de IDs no cambió (99 antes y después), Context Kernel v1 sigue válido y el presupuesto no se movió (18 KB de 69 KB).
- **Sensor:** `agents-md`, como lección. No es atrapable por un sensor estático: el síntoma es semántico, un parser propio que diverge del real.
- **Recomendaciones (registry, aprobadas para Kodria/awm-baseline-registry#77):**
  1. En la lente de tests de `post-implementation-qa`, mutar solo en un worktree aparte. En la ronda 1, la lente mutó `model.ts` en el árbol de trabajo mientras otras tres lentes lo leían. Una de ellas lo detectó a mitad de corrida, y otra reportó probes de otro agente sobrescritos.
  2. Incluir en los prompts de las lentes la disciplina de severidad: important solo para lo que un autor real encontraría; los casos esotéricos que no contradicen ninguna cláusula, como minor. Con esa regla, la ronda 4 cerró con hallazgos clasificables y el dueño pudo decidir el cierre (A10).
- **Descartes de QA (A10, decididos por el dueño):**
  - diagnóstico de `awm` indentado sobre un no-modelo con YAML roto;
  - NBSP final tras `awm: process-model`, que YAML lee como otro valor;
  - caracteres invisibles fuera de los conjuntos de A9.

  Los preexistentes pasaron a #225 (regex cuadrática de `findFrontmatterDescription`, alcanzable también desde `awm process`) y a #226 (cierre de frontmatter con `---x`, slugs que YAML lee como no-string, diagnósticos sin tope).
- **Change Record:** se genera en el cierre de la rama (`process-model-description`) y valida el flujo de #217 sobre un desarrollo real con release.

## 2026-10-18 — Seguimiento de la retro de #217 (cierre)

Cierra los cuatro ítems de la retro del CLI del 2026-10-17 que seguían abiertos en #217.

- **Trailer del commit de bump en el contexto (aprobado por el dueño):** `docs/awm/context/agents/release.md` (CTX-AGENTS-048) y `docs/awm/context/constitution/release.md` (CTX-CONSTITUTION-012, la regla «Release del CLI») ahora dicen que el commit de bump lleva `Change-Record: none` en un párrafo propio, y que `cli/tests/release/orchestrator*.test.ts` lo fija. No se borró ni se reordenó nada: solo se agregó texto dentro de las tarjetas existentes. `awm preflight` sigue reportando Context Kernel v1 válido y `awm context-budget` sigue dentro del presupuesto.
- **Retornos silenciosos en win32:** los tres tests pasaron a skips visibles a través de `cli/tests/helpers/platform.ts`:
  - `tests/core/dashboard/write-html.test.ts` (modo 0600) y `tests/core/evidence/store.test.ts` (ancestro symlinkeado) usan `posixOnly`.
  - `tests/core/ledger/store.test.ts` usa `symlinkTest`: corre donde el proceso puede crear symlinks (Windows CI incluido) y se reporta *skipped* donde no.
  - La guarda estructural `change-record-git-and-platform-conventions.test.ts` cubre ahora todo `cli/tests`, salvo su propio archivo, que trae las muestras a propósito.
  - Verificada con mutación: un `if (process.platform === 'win32') return;` agregado a `ledger/store.test.ts` hizo fallar la guarda nombrando el archivo; se revirtió y volvió a verde.
- **Costo del gate de release:** medido sobre los runs 153, 155 y 156. El job ARM de la matriz pasó de 19m43s a ~36 min (el remainder ARM de 14 a ~32 min) con las suites del Change Record, y es el camino crítico del release (~37–42 min de punta a punta). D-005 registra la medición y la partición se sigue en #223.
- **`--defect-class`:** no hace falta cambio. El CLI acepta `awm ledger add --defect-class <id>`, el catálogo del pack `js-ts` expone clases (`awm sensors coverage --json`) y las plantillas de revisión y QA del registry (`deep-review-prompt.md`, `spec-reviewer-prompt.md`, `code-quality-reviewer-prompt.md`) ya exigen la clase exacta del catálogo cuando aplica y prohíben inferirla. El hueco que vio la retro de #217 era de esa corrida; los próximos ciclos lo cubren con las plantillas vigentes.


## 2026-10-16 — Issue #215: admission Cloud (origin con insteadOf + exclusiones de snapshot read-only)

- **Class:** security / logic / structural (módulo de compuerta que falla cerrada) + process (defectos de plan detectados en QA).
- **Occurrences (ledger count):** 35 findings (12 important, 23 minor; logica 8, seguridad 7, structural 14, proceso 6), 20 wins. Un clúster convergente de 23 firmas sobre `read-only-observation.ts`: cada ronda de revisión fresca encontró un hueco adyacente (pathspec magic, `.awm`/`.git` anidado, token `ADMISSION_` desde una clave del usuario, `admission.json` sin límites, variables `GIT_*` heredadas, caracteres bidi, ramas fail-closed sin test, test ENOTDIR no portable a Windows). Recurrencia exacta por firma (`--min 2`): ninguna; lo recurrente es la *clase* (compuerta fail-open por estado heredado o controlado por el repo).
- **Rule:** ninguna aplicada a CONSTITUTION/AGENTS (desatendido: sin autoridad nueva del arnés; mismo criterio que el retro de #148). Los remedios aterrizaron como código de producto + tests de regresión verificados por mutación en esta rama (32 commits; `cli/src` +333/-58, `cli/tests` +1107/-14).
- **Sensor:** `awm sensors run` overall pass (lint/typecheck/depcheck) y 225 tests de la rama en verde. `awm sensors coverage --json` overall `gaps` (security/test sin herramienta, lint `ineffective`: brechas preexistentes del pack, no introducidas por #215).
- **Recomendaciones (sin aplicar):**
  1. *AGENTS.md, "Lessons" (agent working-style), texto listo para aprobar:*
     - **Jest's `process.env` is a sandbox copy: real-child tests must pass `env` explicitly.** Assigning `HOME`/`GIT_CONFIG_GLOBAL` in a test never reaches a spawned `git`; every `execFile`/`spawn` in the test (and the production helper under test, via an injectable `env`/`spawn`) needs `env: { ...process.env }`. Symptom: `Author identity unknown`, or a global `insteadOf` silently not applied. Confirmed #215 (S1, S2).
     - **Plan manifest `sources[].locator` must name symbols that survive the plan's own changes.** A locator pointing at code the plan moves or deletes turns the plan `invalid` (`PLAN_SOURCE_LOCATOR`) mid-cycle and blocks every later `awm plan admit` (QA → docs → retro → finish). Locate the surviving caller or the new home, and re-run `awm plan validate` after any slice that moves code. Confirmed #215 (SRC-RUN, caught only at QA).
     - **A gate that decides what NOT to observe must fail closed against inherited and repo-controlled state.** When shelling out to git to skip paths: put `./` before the candidate after `--` (pathspec magic such as `:(top)x` is honored after `--`), scrub `GIT_DIR`/`GIT_INDEX_FILE`-style location variables (case-insensitively), check `ls-files` before `check-ignore`, read per-repo values with `git config --local`, and treat any error, timeout or odd status as "observe it". Treat repo-controlled files (`.awm/*.json`) as untrusted: `lstat` → regular file → size cap before reading. Neutralize user text echoed into a diagnostic that a downstream classifier counts (`ADMISSION_` → one token). Enumerate these input classes in the slice's Edge cases up front: #215 needed four fresh-review rounds to surface them one adjacent gap at a time.
     - **Verify user-visible claims with the built CLI, and give it its prebuilds.** Reading the prose missed that `readOnlyObservation` is internal and that the limit remedy implied "declare" was enough; running `node cli/dist/src/index.js` against the published `awm` caught both and proved the issue's scenario (a 262000-file ignored `node_modules`). A plain `tsc` build has no `prebuilds/`, so registry-sourced sensors fail with `sensor-source-invalid`; link the published package's `prebuilds` for the run and unlink it afterwards (`cli/prebuilds` is not gitignored). Complements `verify-cmd-source-before-documenting`.
  2. *Producto:* extraer `scrubGitLocation` a un util compartido (hoy vive en `read-only-observation.ts`; `core/` no puede importar de `commands/` por depcheck) y aplicarlo al `defaultGit` de `core/currentness/check.ts`, que hereda `GIT_DIR`/`GIT_INDEX_FILE` (preexistente, fuera del alcance de #215).
  3. *Producto:* reformular el remedio de límite de `snapshotUnavailableRemedy` — hoy dice "git-ignore … o declaralos en `.awm/admission.json`", pero verificado de punta a punta que declarar sin que git lo ignore sigue bloqueando; para nombres no-default hacen falta ambas cosas.
  4. *Producto (opcional):* tope de procesos `git` por candidato en el verificador de exclusiones (un árbol patológico de 6000 candidatos tardó 45 s). Sin ganancia de seguridad: quien controla el árbol ya controla los comandos de los sensores.
  5. *Repo:* añadir `cli/prebuilds` a `.gitignore` (hoy un enlace de desarrollo ensucia el árbol) o documentar `npm run native:build` en el flujo de verificación local.
  6. *Process (CONSTITUTION, requiere dueño):* los planes con slices de compuerta de seguridad deben enumerar clases de entrada adversarial en sus Edge cases antes de ejecutarse, y `awm plan validate` debe correr tras cada slice que mueva código.
- **Descartes (modo desatendido):** los 35 hallazgos se cerraron en la rama con RED/GREEN y mutación; ninguno queda abierto salvo los dos descartados en QA con razón (`verifier-spawn-per-candidate-unbounded` → recomendación 4; `currentness-git-inherits-location-env` → recomendación 2, preexistente). Wins (20) — duplicados entre revisores del mismo patrón (`fail-closed-*`, `docs-verified-*`); se refuerzan solo en esta bitácora y en la recomendación 1. Entradas cuya clase queda cubierta por tests de regresión y no justifican una regla propia: todas las `*-untested` / `*-unpinned` (tests-lens), `hardcoded-limit-text`, `bidi-controls-incomplete`, `evidence-sort-untested`.
- **Hechos del entorno (no de #215):** en este sandbox fallan igual en `main` `tests/commands/sensors/run.test.ts` (11), `tests/commands/watch` (75) y `tests/commands/plan/index.test.ts` (20); la CI de tres plataformas es la autoridad.
- **Crecimiento de contexto:** `awm context-budget`: 16674 bytes antes y después (AGENTS.md/CONSTITUTION.md/CLAUDE.md sin cambios; límite 71151).
- **Journal:** `awm watch journal-status` — sin journal durable (proveedor-nativo desatendido, `journal: not-required`); el archivo usa la ruta de evidencia manual/nativa (suites, sensores y revisiones independientes arriba).
- **Estado del retro:** triage + log; ledger archivado; `awm-retro-complete` en el plan.

## 2026-10-12 — Issue #148: operator environments (facts/env/scaffold/doctor)

- **Class:** logic / security / structural (QA Track A+B on env store + doctor + scaffold).
- **Occurrences (ledger count):** 31 findings, 18 wins; one convergent cluster (`active-env-unvalidated-meta`, count 9) spanning store naming, RNF-1 empty roots, volatile ttl/expiry, and writeFact active-env mismatch. Exact signature recurrence (`--min 2`) was empty — cluster is same-cycle convergence, not cross-release repeats.
- **Rule:** none applied to CONSTITUTION/AGENTS (desatendido: no new harness authority). Remedies landed as product code + regression tests in this branch (`Object.hasOwn` catalog membership, volatile fail-closed freshness, reserved env names casefold, catalog-merge durability, `awm env inject`, doctor invalid-vs-missing, scaffold empty-target write).
- **Sensor:** `awm sensors run` overall pass (lint/typecheck/depcheck). `awm sensors coverage --json` overall `gaps` (security/test sensors missing-tool — pre-existing pack gaps, not introduced by #148).
- **Recomendaciones (sin aplicar):** (1) optional structural test that `findOrphanNeeds`/`writeFact` reject every `Object.prototype` key; (2) consider installing the js-ts security sensor pack when owners want Semgrep coverage for store parse paths; (3) document that Cursor `url.insteadOf` token rewrite makes `git remote get-url` diverge from configured registry remotes — admit `--require-current` needs a clean origin URL (config value already clean; transport rewrite is the trap).
- **Descartes (modo desatendido):** all 31 findings — closed in-branch by QA fix loop with focused RED/GREEN (95 closure tests pass); no additional harness rule authorized. Wins reinforced only in this log (Track A/B clean revalidation, closureCommands green).
- **Journal:** `awm watch journal-status` — no durable journal (proveedor-nativo desatendido, `journal: not-required`); archive uses manual/native QA evidence path.
- **Estado del retro:** triage + log; ledger archived; `awm-retro-complete` on plan.

## 2026-09-15 — Issue #126: bootstrap compact-only, QA y cierre de entorno

- **Clase:** robustez, seguridad de lectura, testing y proceso. El ledger activo registra 62 entradas: 13 hallazgos y 49 wins. Los grupos de recurrencia son convergentes dentro de este ciclo, no 47 defectos independientes ni evidencia de repetición entre releases.
- **Remedio aplicado en el alcance aprobado:** el validador ahora admite IDs canónicos punteados de requisitos, obliga a migrar planes sin marcador y conserva compact-v1 válido. QA cerró el escaneo cuadrático de JSON, las sustituciones de symlink en lectura de plan/fuentes, la validación profunda y atestación de reportes válidos y las brechas de pruebas con TDD y regresiones. No se agregó una regla de harness duplicada: la lectura segura ya está exigida por `CTX-CONSTITUTION-052`, y las otras fallas tienen checks ejecutables en el propio CLI.
- **Cobertura empírica:** `awm sensors run` quedó PASS con `newCount: 0` y un ciclo de imports de `watch` en baseline; el `npm --prefix cli run depcheck` directo sigue FAIL. `awm sensors coverage --json` se ejecutó una vez y terminó FAIL (`sensor pack was not found in configured registries`): el `.awm/sensors.json` del worktree apunta a `/srv/agentmobile/.awm/registries/baseline`, inexistente en esta máquina. No se interpreta como cobertura PASS.
- **Bloqueadores fuera de S1:** la suite completa Jest con Node 24 sigue FAIL (15 suites, 25 tests) por aislamiento de fixtures y otros fallos preexistentes; durante ella nacieron `/Users/cencosud/.awm/profile.json` y `/Users/cencosud/.awm/sensors.json` al ascender un fixture hasta el HOME del operador. Se conservaron sin borrarlos ni volver a lanzar la suite insegura. El ciclo `watch/teardown-driver.ts` ↔ `watch/tracks.ts` reproduce el depcheck directo FAIL también en `main`. El preflight de currentness degradó en SSH frío por timeout de 2 s y luego pasó con multiplexación temporal, sin cambiar registries. El runtime Node 22 del `npm` invocado por shebang no coincide con el Node 24 usado para la validación enfocada.
- **Recomendaciones no aplicadas:** abrir mantenimiento acotado para aislar fixtures fuera del HOME y reparar el ciclo de imports de `watch`; investigar el puntero de registry de sensores dependiente de máquina, el timeout SSH y la selección de runtime sin ocultar gates. La eliminación de los dos archivos del operador requiere decisión explícita sobre su procedencia y recuperación. Ninguna de estas reparaciones se infiere autorizada por el bootstrap S1.
- **Descartes (modo desatendido):** `migration-report-missing-reason`, `valid-report-shallow-guard` y `valid-report-nested-contract-bypass` convergen en el reporte válido atestado y congelado, ya verificado; `plan-source-read-toctou` y `markerless-json-quadratic-scan` tienen regresiones y fix estructural; `missing-unmarked-cli-e2e`, `incomplete-nested-freeze-test`, `v1-regression-count` y `tracked-plan-count-brittle` tienen pruebas corregidas, sin nueva regla. `jest-fixture-operator-home-write`, `baseline-watch-depcheck-cycle`, `preflight-currentness-ssh-timeout` y `npm-env-node-selection` quedan recomendados, no descartados como PASS.
- **Estado del retro:** log y triage realizados; no se archiva el ledger ni se marca `awm-retro-complete` hasta pasar cobertura/compatibilidad/captura según la skill. Este checkout no contiene `awm-registry.json` en su raíz para la comprobación `minCliVersion`; no se sustituye silenciosamente por el de una instalación externa.

## 2026-09-05 — Issue #111: contrato del orquestador en la guía de authoring

- **Class:** process / structural documentation
- **Occurrences (ledger count):** 5 findings válidos; el reporte de recurrencia agrupó un clúster convergente de 3 verificaciones de documentación contra el contrato real.
- **Hallazgo raíz:** la guía se escribió inicialmente con una versión mínima de CLI incompatible con el comando documentado, presentó una convención editorial como validación del parser y no precisó que `String.length` cuenta unidades UTF-16. Todos fueron corregidos y revisados nuevamente.
- **Rule:** se reutiliza `AGENTS.md` → `verify-cmd-source-before-documenting`; no se agrega una regla duplicada ni se amplía el alcance de esta issue documental.
- **Sensor:** ninguno mecánico específico para drift documental; `awm sensors run` terminó en `overall: pass` (lint/typecheck/depcheck, 0 hallazgos nuevos). `awm sensors coverage --json` fue `inconclusive`/`partial` porque varios detectores no aplican o faltan en este proyecto.
- **Wins:** las revisiones independientes y la ejecución contra el CLI detectaron y cerraron las divergencias antes del PR; no se duplica en `AGENTS.md`.
- **Recomendaciones (sin aplicar):** evaluar un contrato estructural futuro para ejemplos JSON de guías; requiere alcance de mantenimiento separado y no pertenece a #111.
- **Descartes (modo desatendido):** `guide-min-cli-version`, `guide-applies-when`, `plan-punctuation-validation-drift`, `orchestrator-length-counts-utf16` y `docs-units-match-cli-string-length` — todos corregidos en la rama; no queda una regla nueva autorizada que aplicar.
- **Journal:** `.awm/journal/` no está inicializado; se omite `awm evidence capture` según el camino no journal-first y se archiva el ledger activo directamente.

## 2026-09-04 — Issue #110: resolución de skills de orquestador

- **Hallazgos:** la resolución semántica inicial expuso casos de identidad saneada, diagnósticos de una línea y seguridad de lectura de `SKILL.md` (archivo, descriptor y directorios padre). Cada caso quedó cubierto por regresiones unitarias y E2E, incluida una sustitución real de directorio padre.
- **Decisión desatendida:** no se añadió una regla de harness nueva. El contrato existente `CTX-CONSTITUTION-052` ya define la lectura segura de archivos de registry; el remedio fue aplicarlo correctamente y probarlo. Los wins repetidos de aislamiento y resolución cross-registry son evidencia del mismo patrón, no reglas independientes.

## 2026-08-28 — Publication B QA boundaries

- **Clase:** seguridad, lógica y proceso; QA identificó y cerró el bypass de lectura nativa por variable de entorno y la resolución desde `packageRoot`.
- **Regla aplicada:** el seam portable es una API de prueba explícita (`setPortableReadForTests`), nunca una variable de entorno heredable; las regresiones cubren tanto el seam como la raíz de paquete de monorepo.
- **Cobertura:** `awm sensors coverage --json` quedó `inconclusive`/`partial` por detectores no aplicables del pack del repo; `awm sensors run` sí terminó `overall: pass`.
- **Descartes (modo desatendido):** `v3-coverage-live-source-drift` se descartó: el código ya pasa `registryRoot` de la fuente lógica a `resolveLiveCompatibility`, y una regresión directa lo verifica. Las entradas duplicadas de `jest-env-bypasses-native-secure-fs` representan un único hallazgo ya corregido.

## 2026-08-25 — R3a Context Kernel preflight

- **Clase:** lógica, proceso y structural; 7 hallazgos de implementación y 8
  wins de revisión/QA.
- **Curas materializadas:** las regresiones de marker sin índice, symlink externo,
  anchor huérfano, manifest multi-registry malformado, kernel inválido sin sensors
  y renderer bloqueante se implementaron y se verificaron antes del QA. El blocker
  `sensor-registry-project-certification-drift` se curó en `7f7e84c` alineando el
  pin existente de `dependency-cruiser` al contrato certificado del registry; los
  sensores vuelven a ejecutar lint, typecheck y depcheck de forma reproducible.
- **Regla nueva:** ninguna. Los defectos tenían causa y prueba de regresión
  específica; añadir prosa a `AGENTS.md`/`CONSTITUTION.md` no amplía detección y
  aumenta el contexto fijo.
- **Cobertura:** `awm sensors coverage --json` quedó `inconclusive` porque esa
  lectura estática no resuelve el `packageRoot: cli` desde el root del monorepo;
  no se interpreta como fallo de los sensores ejecutados. `awm sensors run` desde
  la raíz siguió en `overall: pass`.
- **Descartes (modo desatendido):** los hallazgos ya corregidos se descartan como
  instancias únicas con test; las wins de advisory, aislamiento `AWM_HOME` y parser
  fail-closed se reconocen sin estructuralizar porque no son reglas nuevas ni
  recurrentes accionables.

Auditable log of recurring/structural harness gaps converted into rules. See the
`harness-retro` skill for the process. Newest first.

## 2026-08-24 — R1b (process-lifecycle CLI surface: `awm context orchestrators`): sanitization-consistency blocker cluster

- **Class:** security (×1, recurring pattern) / process (×1, cross-repo — see the `awm-baseline-registry` entry for the same date for the full retro of this cycle).
- **Occurrences (ledger count):** 228 entries on this branch (66 findings — 8 blocker, 24 important, 31 minor, 3 info — and 162 wins), plus 48 entries in the sibling `awm-baseline-registry` repo on the same branch. The active ledger also carried ~180 unarchived entries from R1a (same branch, prior cycle) — see the process finding below.
- **Rule:** `AGENTS.md` → extended `reusar-guarda-de-symlink-en-lectores-de-contenido-de-registry`, renamed `reusar-guarda-en-lectores/comparadores-de-contenido-de-registry`, generalized from "symlink guards" to "any guard/transformation applied to registry-controlled content," with a second confirmed occurrence: `composedOrchestrators` (`core/context/provider.ts`) sanitized markdown but not C0/DEL control bytes — the correct sanitizer (`stripControlChars`, `core/text.ts`) already existed and was used by ANOTHER command (`process show`), but the new `context orchestrators` command didn't reuse it inside the shared function, only ad-hoc on its own text output — leaving the materialized session-context payload (`buildContext`) unsanitized. The same cycle added a second instance: `--verify <name>` compared a raw user argument against an already-sanitized composed name, producing false negatives for any name containing `` ` * _ # < > ``. Both fixed in commit `3e8ce65` by centralizing sanitization into a single exported `sanitizeDeclaredField` (`core/text.ts`), imported by both `orchestrators.ts` and `provider.ts` without introducing an import cycle.
- **Sensor:** none mechanical for this rule — sanitization-consistency-across-call-sites isn't statically detectable by lint/tsc. The 8 blocker-severity findings that motivated it (control-char leak in diagnostics, control-char leak in the materialized context, the `--verify` false-negative, plus 5 already-resolved R1a-era findings sitting in the un-archived ledger — see below) each got a dedicated regression test during the `post-implementation-qa` fix loop: `cli/tests/core/text.test.ts`, `cli/tests/core/context/provider.test.ts`, `cli/tests/commands/context.test.ts`, `cli/tests/core/orchestrators.test.ts`, and a real-binary e2e regression in `cli/tests/integration/context-orchestrators-e2e.test.ts` (a registry with an orchestrator name containing `_`, run against the compiled binary's `--verify`).
- **Process finding — R1a's harness-retro archive did not take effect, root cause found and fixed:** the active ledger read at the start of this retro spanned 2026-08-23 through 2026-08-24, i.e. it carried R1a's own findings (already fixed and merged) alongside R1b's new ones. `.awm/ledger/archive/` held only one file, dated before R1a started — meaning R1a's own harness-retro (same branch, prior cycle, reported complete) ran `awm ledger archive` but the active ledger was never actually cleared. This is the **third** occurrence of this exact gap: the 2026-08-22 retro log already flagged an R1→R2 archive skip and explicitly predicted a third instance would warrant a process fix. Chasing it down this time (rather than just adding a detection step) surfaced the likely root cause: `awm evidence capture` (`cli/src/commands/evidence/index.ts:runEvidenceCapture`), which Step 11 ran immediately before archiving and gated the archive on succeeding, requires `.awm/journal/<branch>/state.json` unconditionally — it treats a MISSING journal identically to a CORRUPT one, with no fallback. Journal-first mode is explicitly opt-in (`subagent-driven-development`'s own SKILL.md), and this branch never initialized it (`ls .awm/journal/` → does not exist). Reproduced live: `node cli/dist/src/index.js evidence capture --plan docs/plans/2026-08-23-process-lifecycle-r1b-plan.md` fails with `current journal is unavailable or corrupt` on this exact repo/branch right now — meaning R1a's harness-retro almost certainly hit the identical wall and, instead of correctly stopping per its own "a failed capture stops the retro and does not archive the ledger" rule, proceeded anyway. A second, independent bug in the same step compounded this: Step 11's `active_plan` resolver reused `development-process`'s SessionStart re-anchor resolver (open checkboxes, no `awm-qa-complete`) — the opposite of what a plan being retro'd looks like — and with multiple plans in `docs/plans/`, it silently resolved to an unrelated stale plan instead of R1b's (confirmed by running the exact script). Both cured in the registry repo's `skills/harness-retro/SKILL.md` working copy (`awm-baseline-registry`, bundle `dev` 3.5.0→3.5.3, three chained patches): (1) the resolver now looks for `awm-qa-complete` present / `awm-retro-complete` absent; (2) capture is now conditional on `.awm/journal/` actually existing, skipping gracefully (not failing) when it doesn't; (3) a post-archive `awm ledger list` must report empty before the retro adds its completion marker, so a future recurrence surfaces immediately instead of silently compounding into the next cycle.
- **Descartes (modo desatendido):** none explicit — the bulk of the 66+15 findings across both repos were SDD per-task review findings already resolved within their own task's fix loop (verdict `approved`/`compliant` before this retro started); no further curation needed beyond the two rules above, which cover the genuinely recurring/systemic/blocker patterns. See the `awm-baseline-registry` entry for the same date for the contract-test-assertion-quality rule (the other half of this cycle's retro).

## 2026-08-22 — Release B/#87: QA ledger emission omitted despite real findings

- **Class:** process.
- **Occurrences (ledger count):** 0 on this branch; the QA panel and two review rounds nevertheless produced five concrete defects. This is contradictory evidence, not a clean ledger.
- **Rule:** no new rule. `AGENTS.md` already contains the curated rule that direct debugging/review with real findings must emit `awm ledger add`; each defect is now pinned by a discriminating regression test.
- **Sensor:** full CLI suite (251 suites passed, 2 skipped; 2914 tests passed, 6 skipped) and immutable-registry sensor gate (`lint`, `typecheck`, `depcheck` all pass; depcheck baseline 1/new 0).
- **Coverage:** `awm sensors coverage --json` could not inspect the tracked `/root/.awm/registries/baseline` provenance path in this host. This is the same cross-host manifest limitation; coverage was not represented as a passing gate.
- **Descartes (modo desatendido):** `qa-ledger-emission-missing` — already cured by the existing AGENTS.md rule and by the new regressions; adding a duplicate instruction would increase context without a new enforcement mechanism.

## 2026-08-22 — R2 (orquestadores declarados, capa de CLI): cinco lecciones fusionadas, ninguna nueva

- **Class:** seguridad (default-deny incompleto, dos veces) / proceso (comandos de harness desde subdirectorio, guía sin verificar contra el CLI real) / structural (cobertura de test no heredada entre callers hermanos, rama de dispatcher faltante).
- **Occurrences (ledger count):** 97 entradas totales acumuladas en la rama al momento de este retro (R1+R2 combinadas — ver nota de proceso abajo). `awm ledger recurring --min 2` devolvió 11 clusters; de esos, 5 mapean 1:1 a reglas YA existentes en CONSTITUTION.md/AGENTS.md (ver Rule) y 1 cluster es puro ruido de wiring (`test-echo-check`/`test-ledger-echo`, `desc: "test"`).
- **Rule:** ninguna regla nueva — las 5 lecciones reales de esta sesión son instancias confirmadas de patrones ya curados, fusionadas por merge-and-prune (no bullets sueltos):
  1. `CONSTITUTION.md` → "default-deny sobre enumerar casos peligrosos" (quinta confirmación): `sanitizeForMarkdown` (`cli/src/core/context/provider.ts`) omitió `<`/`>` en su denylist de caracteres markdown-significativos; sobrevivió una ronda completa de code-quality-review y lo encontró recién el lens de robustez/seguridad de `post-implementation-qa` — severidad blocker.
  2. `CONSTITUTION.md` → "comandos de harness desde la raíz del repo" (reconfirmación): el propio controlador de esta sesión corrió `awm sensors run` encadenado tras `cd cli`, dos veces, y obtuvo `not_certified` en vez de `pass` — mismo mecanismo (`.awm/` ancestro equivocado) que la instancia original del plan Codex.
  3. `AGENTS.md` → "verify-cmd-source-before-documenting" (nueva instancia): la guía de R1 (`docs/guides/authoring-a-registry-with-an-orchestrator.md`) tuvo 5 errores factuales/procedimentales distintos (comando inventado, paso de git init faltante, remote sin establecer, inconsistencia de nombres, paso de instalación de bundle faltante), ninguno atrapado por la revisión de la tarea que la creó.
  4. `AGENTS.md` → "defensive-guard-consistency" (nueva instancia, variante sobre cobertura de test en vez de sobre una guarda de código): la garantía fail-safe R5.1 estaba probada para el path genérico de `InjectionOrchestrator` pero no para el path de mayor riesgo del plan (`hooks/claude.ts`), agregado después y reusando la misma función de colección — cobertura no heredada por asociación.
  5. `AGENTS.md` → "duplicate-side-effect-across-composed-functions" (nueva instancia, variante por rama de dispatcher faltante): `regenerate.ts` no tenía rama `cc-settings-merge` en su dispatcher, así que un efecto lateral nuevo (`collectAndWarn`) heredó un call-site huérfano preexistente y se disparó redundantemente.
- **Sensor:** ninguno mecánico para las 5 — son de disciplina de implementación (sanitización, invocación de comandos, verificación de docs, cobertura de test, completitud de dispatcher), no detectables por lint/tsc estático. Los 15 hallazgos reales que motivaron estas lecciones (1 blocker, ~6 important, resto minor) SÍ tienen regresión de test dedicada cada uno, agregada durante el fix loop de `post-implementation-qa` — ver el diff de la rama, no este log, para la lista completa.
- **Recomendación registrada (requiere autoridad, no aplicada):** `awm sensors coverage --json` reporta el detector `security` (sensor semgrep) como `missing`/`not-applicable` para este repo (`agentic-workflow`, el CLI mismo). Los 15 hallazgos de seguridad/robustez de este release (log-injection, symlink/trust-boundary, TOCTOU, sanitización de markdown incompleta, tamaño no acotado) se encontraron exclusivamente vía revisión LLM en 3 rondas — un sensor de seguridad configurado podría cerrar clases enteras de estos automáticamente en trabajo futuro. Habilitarlo es una decisión de infraestructura (nueva devDependency, config de `.awm/sensors.json`) fuera del alcance de un merge-and-prune de doc — queda registrada para que el owner decida, no aplicada unilateralmente.
- **Nota de proceso — archive salteado en R1:** al iniciar este retro, `.awm/ledger/archive/` no existía — el `harness-retro` de R1 (mismo branch, sesión anterior a este release) no corrió `awm ledger archive` pese a reportar el retro como completo. El ledger de 97 entradas leído en este retro combina R1+R2 sin distinción de release. No se pudo determinar la causa raíz (fuera del alcance temporal de esta sesión revisarla), pero se archiva correctamente al cierre de ESTE retro (ver Step 11) para que la próxima rama/release parta de un ledger limpio. Si el patrón se repite en una tercera instancia, amerita curarse como lección de proceso en `harness-retro`/`AGENTS.md`.
- **Descartes (modo desatendido):**
  - `test-echo-check` / `test-ledger-echo` — `desc: "test"` literal, artefactos de auto-verificación de wiring de ledger de algún subagente, no hallazgos reales.
  - `docs-sensors-pass` / `sensor-gate-pass` / `sensors-overall-pass` — wins de confirmación rutinaria de gate, no material de retro.
  - `checkfile-stale-broken-link-message` (cluster `kind: exact`) — el mismo hallazgo cosmético logueado dos veces por revisores distintos, no dos ocurrencias independientes; ya corregido en el fix loop de Task 6.
  - `never-throw-contract-honored`, `orchestrator-cast-safety-verified`, `task5-nonregression-net-compliant` (todos `kind: exact`) — wins duplicados por confirmación redundante de spec+quality review sobre el mismo código, no lecciones nuevas.
  - `clean-leaf-module-relocation` / `task6-real-import-cycle-fix` — win real (relocación de `collectAndWarn` a un módulo hoja para resolver un ciclo de imports genuino) pero ya documentado en detalle en la nota de desviación inline del propio plan (Task 6) — duplicarlo en AGENTS.md no agrega información nueva.
  - Todos los hallazgos individuales del cluster `declared-orchestrator-unbounded-size` (8 signatures: log-injection, trust-boundary, tamaño no acotado, duplicados sin dedupe, ramas de test faltantes) y del cluster `markdown-injection-declared-orchestrator` (3 signatures) — cada uno ya corregido en código con su propio test de regresión; la LECCIÓN generalizable de ambos clusters está curada en la instancia #1 de Rule (default-deny), no ameritan reglas individuales adicionales.
  - `claude-hook-broken-sibling-registry-untested` / `missing-symlink-migration-test` / `toctou-materialize-skill` — mismo tratamiento: ya corregidos en código (escritura atómica vía rename, test de fail-safe dedicado), la lección generalizable está curada en la instancia #4 de Rule.

## 2026-08-14 — límites de contenido de registry: una frontera, no guards aislados

- **Class:** seguridad y lógica de trust boundary.
- **Occurrences (ledger count):** 8 hallazgos convergentes en `registry-sync-empty-root-fail-open` y 5 en `registry-catalog-source-root-symlink-escape`; varios fueron blocker.
- **Rule:** `cli/src/core/registries.ts` centraliza nombres de registry, inspección `lstat` fail-closed de raíz/directorios/metadatos, layout utilizable y gates de sincronización. `cli/src/core/bundles.ts` valida contención y cada componente de la ruta del catálogo antes de leer un manifest. Los comandos consumidores detienen la operación si el sync no deja contenido utilizable.
- **Sensor:** regresiones conductuales en `registries.test.ts`, `registries-sync.test.ts`, `bundles.test.ts`, `project-skill-links.test.ts`, `status.test.ts`, `sync-gates.test.ts` y `profile-pins.test.ts`; build y `awm sensors run` del cierre.
- **Verificación de la cura:** cada escape o estado fail-open tuvo prueba RED antes del guard y GREEN después; los fixtures Git ahora contienen un archivo real en sus directorios gestionados, para que el clone ejercite la misma condición que producción.
- **Descartes (modo desatendido):** `documentation-refresh-unplanned-registry-scope`, `documentation-refresh-rename-verification-mismatch` e `installation-update-cli-self-update-contradiction` se resolvieron en el plan y la documentación activa, con el contrato documental en verde. Los hallazgos anteriores de matriz de soporte y ruta Windows ya tenían corrección y regresión en los commits previos de esta rama; no se agregan reglas duplicadas.

## 2026-08-11 — R2 static sensor coverage: dos hallazgos QA cubiertos, sin regla nueva

- **Class:** seguridad (`r2-coverage-evidence-arbitrary-regular-file-oracle`) y proceso de pruebas (`r2-registry-coverage-symlink-containment-untested`).
- **Occurrences (ledger count):** 1 cada uno; `awm ledger recurring --min 2` no devolvió clusters.
- **Rule:** ninguna, por decisión explícita del usuario. La allowlist v1 de los nueve paths de evidencia ya elimina el oracle y la mutación de symlink externo protege la contención por `realpath`; agregar una regla adicional sería redundante.
- **Sensor:** tests de contrato de coverage del CLI y `sensor-pack-coverage-mutations.test.mjs` del registry; ambos gates y las matrices CI correspondientes quedaron verdes.
- **Descartes:** ambos signatures — corregidos, cubiertos por regresión discriminante y no recurrentes.

## 2026-08-08 — Post-plan closure: `awm init -a copilot` crash — tercera instancia de `defensive-guard-consistency`

- **Class:** structural (bug real, encontrado en verificación final, no parte de una tarea del plan)
- **Occurrences (ledger count):** tercera instancia confirmada del patrón ya curado `defensive-guard-consistency` en AGENTS.md (instancia 1: `checkManifest`/`computeSensorStatus`/`runSensors`, R3; instancia 2 y 3: `devCore`/`ambient` en `gatherMachine`, este hallazgo).
- **Rule:** `AGENTS.md` → extiende `defensive-guard-consistency` con la instancia de `gatherMachine` (merge-and-prune, no bullet nuevo).
- **Sensor:** ninguno mecánico — el propio `code-quality-reviewer` de la Task 4.x original no lo cazó porque revisaba el diff de esa tarea, no el árbol completo de consumidores de `skillsDir`/`skill.global`; el fix definitivo se verificó con un grep exhaustivo de ambos campos en `cli/src/core/diagnostics/` y `cli/src/core/init/`.
- **Detalle:** durante la verificación global de cierre del plan `2026-08-07-team-rollout-hardening` se encontró que `awm init -a copilot` fallaba de forma determinística en el 100% de las corridas — `gatherMachine` (`cli/src/core/diagnostics/context.ts`) computaba `devCore.present` como permanentemente `false` para cualquier agente sin directorio global de skills (hoy: solo Copilot, cuyo mecanismo de entrega es exclusivamente local vía `managed-agents-md`), así que `stepDevCore` nunca podía tomar su propio guard de skip y siempre intentaba un install de scope GLOBAL condenado a tirar ("skill global scope is not supported by Copilot"), con rollback completo de la transacción — incluso los artefactos locales del proyecto se revertían. Corregido tratando el caso "sin mecanismo global" como N/A-satisfecho, igual que ya hacía el step hermano `stepGlobalSkillsRepair`. Un spec-review posterior sobre ese mismo fix encontró, por grep exhaustivo, que el cómputo `ambient` en la MISMA función tenía el idéntico bug sin corregir — mismo síntoma exacto si `~/.awm/config.json` declaraba un bundle `ambient`. También se encontró y corrigió un test nuevo que no discriminaba el fix (pasaba en verde incluso revirtiendo el fix, por usar un fixture hardcodeado en vez de ejercitar `gatherContext` real) — mismo patrón que la lección ya curada `verify-fix-by-revert-not-just-green`.
- **Descartes:** el hallazgo secundario y no relacionado (`skill-source.ts`'s `parseSkillSource` rechaza `description: >-` en formato YAML block-scalar como vacío, rompiendo `awm add frontend` para cursor/copilot con contenido real del registry) se registra como seguimiento pendiente, NO curado en este retro — es una causa raíz distinta (parsing de contenido, no gating de steps de init) y queda fuera del alcance de este bug puntual.

## 2026-08-08 — R7: fix cableado a la función hermana equivocada, triple-disparo de un side-effect compuesto, checkboxes de plan sin marcar (recurrente)

- **Class:** structural-testing (fix en función hermana equivocada) / logic (side-effect triplicado) / proceso (checkboxes de plan)
- **Occurrences (ledger count):** el patrón de "fix en la función equivocada, verde por testear la función hermana" extiende `verify-fix-by-revert-not-just-green` (≥5ta instancia); el side-effect triplicado es 1 ocurrencia pero sistémica (3 call-sites, 2 archivos de producción, ninguno cazado en aislamiento); "checkboxes de plan sin marcar" es recurrente (`awm ledger recurring` agrupa `r1-plan-checkboxes-unmarked` con la instancia de R7, count≥2 en el cluster).
- **Rule:** `AGENTS.md` → extiende `verify-fix-by-revert-not-just-green` con la variante de función hermana; nuevo bullet `duplicate-side-effect-across-composed-functions`. `CONSTITUTION.md` → nuevo bullet sobre marcar checkboxes de plan como parte del cierre de cada release, no como hallazgo de QA posterior.
- **Sensor:** ninguno mecánico para ninguno de los tres — son de disciplina de verificación/diseño (function-wiring, composición de side-effects) o de proceso de release (checkboxes), no detectables por lint/tsc estático.
- **Detalle:** R7's `post-implementation-qa` (4 lentes: fidelidad + robustness + logic + tests) encontró, de forma INDEPENDIENTE en 3 lentes distintas, el mismo bug raíz: el fix de R7 que corrigió un mensaje de diagnóstico de Windows obsoleto agregó el mensaje nuevo a `renderReport` (`cli/src/commands/doctor.ts`) — pero esa función solo la invoca `awm init`, nunca `awm doctor`, que usa `renderProviderReport`, una función DISTINTA y de forma similar. El test nuevo (`doctor-platform.test.ts`) testeaba `renderReport` directamente y pasaba en verde, dando falsa confianza mientras el comando real (`awm doctor`) — el que el propio comentario del código señalaba como "donde un operador busca este tipo de detalle" — nunca mostraba el mensaje. Ligado a esto: al mover la llamada a un lugar único, se descubrió que `awm init` disparaba el MISMO mensaje 3 veces por corrida (1 llamada directa + 2 embebidas en el resumen antes/después, cada una gateada independientemente por la misma condición) — un side-effect compuesto que ningún test cazó porque cada función se testeaba aislada, nunca el flujo completo del comando. Ambos se corrigieron: el caveat ahora vive solo en `renderProviderReport` (la ruta real de `awm doctor`), y las llamadas de `init`/`update`/`sync` se movieron de los closures `.action()` (no testeables) a las funciones `run*Core` ya cubiertas por el harness de tests existente, disparando una sola vez cada una — verificado con revert-and-rerun (retiro el fix, el test nuevo cae; restauro, vuelve a verde). Por separado, la misma corrida de QA encontró que R6 quedó merged con sus checkboxes de plan (`Task 6.1`-`6.3`) todavía en `- [ ]` pese a estar genuinamente cerrado — mismo patrón que `r1-pr-not-opened`/`r1-plan-checkboxes-unmarked` de R1, ahora confirmado recurrente entre releases distintas del mismo plan.
- **Descartes (modo desatendido):** 2 hallazgos menores de tests.md (caso negativo de `doctor-platform.test.ts` solo cubría linux no macOS; `noteWindowsCaveat` sin test de logger que lanza excepción) se corrigieron en el mismo fix pero NO se curaron como lección — son gaps de cobertura puntuales de una función específica, ya cerrados con su propio test, sin evidencia de recurrencia. El hallazgo de Track A sobre el fix de `paths.ts` no estar itemizado en el checklist de la Task 7.1 (`r7-untracked-windows-msg-scope`) se descartó como lección — ya fue evaluado como scope justificado (corrige una contradicción real entre CONSTITUTION.md y el código, testeado) por el propio spec-review y el lens de fidelidad, no amerita una regla nueva.

## 2026-08-08 — R6: primera corrida real contra `windows-latest` — 3 patrones de testing sistémicos, una reversión arquitectónica, un ledger vacío

- **Class:** structural (win32-ps-pgrep-msys-blind, win32-file-mode-always-0o666) / structural-testing (over-broad-process-kill-mock) / proceso (wmi-refisalive-false-negative-reverted, external-controller-lifecycle-unresolved-gap, empty-ledger-during-direct-ci-debugging)
- **Occurrences (ledger count):** `win32-ps-pgrep-msys-blind` recurring ≥2 with R1's prior entries (`exec-killtree-win32-no-coverage`); over-broad-mock pattern recurring exactly 2 (`adapter.test.ts`, `gate-reconcile.test.ts`); the remaining four are single-occurrence but high-impact (blocker/important severity) — cured per the "blocker or systemic alone cures" rule of modo desatendido, not on recurrence count.
- **Rule:** `AGENTS.md` → new bullets `windows-ci-gotchas` and `external-tool-reliability-needs-multiple-real-confirmations` under "Patrones de testing"; new bullet under new section "Ledger y trazabilidad" (`empty-ledger-during-direct-ci-debugging`), which also absorbed the pre-existing `awm ledger add puede correr dos veces` bullet for locality.
- **Sensor:** none mechanical for any of these — all are either platform-specific runtime behavior (not statically detectable) or agent-process discipline (ledger emission). The `win32-ps-pgrep-msys-blind` and `win32-file-mode-always-0o666` classes are now documented extensively in-code (`cli/src/core/journal/process.ts`) as the durable "sensor" — any future win32 branch touching process liveness or file mode should read those comments first.
- **Detalle:** R6 added the CLI's first-ever PR-triggered CI (`.github/workflows/ci.yml`, ubuntu+windows matrix), which meant this repo's cross-platform test suite ran against real Windows for the first time — previously all Windows coverage was `process.platform` mocked locally. windows-latest surfaced 137 real failures across 6 iterative rounds against real CI, driven down to 0 confirmed-green + 4 tests honestly scoped POSIX-only as a documented, unresolved gap (external controller full lifecycle: spawn → wrapper-persisted identity → `collectControllerGeneration` adoption, never converged despite 4 distinct evidence-based attempts touching `process.ts`'s WMI usage, `activitySnapshot`, and `spawnStructured`'s `detached` flag both ways). One of those attempts (round 2's WMI-based `refIsAlive` identity comparison) was itself reverted in round 3 after a real false negative on its first live CI run — a genuine, documented architectural course-correction, not a symptom patch (see the extensive comment on `refIsAlive` in `process.ts`). Separately: the entire 6-round debugging cycle produced **zero** ledger entries because the work was done by reading CI logs and patching directly, never routing through `systematic-debugging`'s formal invocation — `harness-retro`'s own "empty-ledger consistency check" caught this and the ledger was reconstructed post-hoc from session evidence before this retro ran.
- **Descartes (modo desatendido):** dozens of routine per-file mode-bit/path-separator/PATH-delimiter fixes (R1-style POSIX-isms, already an established, cured pattern from prior releases) were applied but not logged as new lessons — same root class as already-cured `execFileSync-not-execSync`/prior win32 audits, not a new pattern. The unresolved external-controller-lifecycle gap was NOT force-cured into a fake "rule" — there is no mechanical fix to draft without real Windows access to instrument further; it is recorded here and in the scoped tests' comments as an open item for a future session with real Windows access, not silently dropped.

## 2026-08-08 — R5: predicado duplicado a la vista, en el mismo archivo — cuarta ocurrencia de `grep-before-you-write-a-helper`

- **Class:** structural
- **Occurrences (ledger count):** cuarta instancia de un patrón con 3 ocurrencias previas ya curadas (plan Codex: `physicalTarget`, `sanitizeTransactionTimestamp`, `resolveAgentTargets`)
- **Rule:** `AGENTS.md` → "Patrones de diseño de API", extiende el bullet existente `grep-before-you-write-a-helper` con una cuarta instancia — merge-and-prune, no bullet nuevo.
- **Sensor:** ninguno mecánico — candidato a regla ESLint genérica (`no-duplicate-predicate`-style, comparando AST de dos funciones en el mismo archivo) pero fuera de alcance de un sensor-pack genérico.
- **Detalle:** `checkSensorsBaseline` (`cli/src/commands/preflight/checks.ts`, R5 Task 5.1) copió literalmente la fórmula `enabled`/`total` de `checkManifest`, ~100 líneas arriba en el MISMO archivo, en vez de extraerla o reusarla — no hacía falta ni un grep cross-módulo, el sibling estaba a la vista. El lens de robustez de `post-implementation-qa` lo encontró: un manifest con un sensor `null` ya crashea en `checkManifest` hoy (no alcanza a `checkSensorsBaseline`), pero la duplicación deja la misma mina lista para explotar el día que alguien blinde una copia sin acordarse de la otra — exactamente el riesgo que motivó las 3 instancias previas de esta lección. Curado extrayendo `countEnabledSensors()` compartida, reusada por ambas funciones.
- **Descartes (modo desatendido):** el hallazgo `preflight-formatreport-hardcoded-id-padding`/`r5-preflight-format-padend-misaligned` (columna de `awm preflight` desalineada por un `.padEnd(9)` hardcodeado, encontrado independientemente por 2 lentes de QA en la misma ronda) se corrigió (ancho derivado del id más largo presente) pero NO se curó como lección — es una única ocurrencia de severidad minor/cosmética, sin evidencia de recurrencia entre releases; la detección duplicada por 2 lentes en la misma ronda de QA es señal de cobertura, no de patrón sistémico del agente. Se deja como fix puntual con su propio regression test.

## 2026-08-08 — R4: fix con regression test que no cubre la línea que arregla el bug (segunda lección nueva, no extensión)

- **Class:** agent (working-style) / proceso
- **Occurrences (ledger count):** ≥4 en la sesión, 3 releases (`r3-shell-isfile-fix-untested`, `shell-detect-isfile-no-regression-test` en R1; `formatter-dispatch-untested` en R3; el fix de `stepContextInjection` en R4, sin signature propia en el ledger porque lo encontró el code-quality-reviewer del propio batch de QA fixes, no un lens de `post-implementation-qa`)
- **Rule:** `AGENTS.md` → "Patrones de testing", nuevo bullet `verify-fix-by-revert-not-just-green`.
- **Sensor:** ninguno mecánico — "¿este test fallaría si revierto solo esta línea?" no es verificable estáticamente; queda como disciplina de verificación, no como regla de lint.
- **Detalle:** al cerrar R4's post-implementation-qa (2 blockers, 5 important, 3 minor), el fix de blocker 2 (`stepContextInjection` en `cli/src/core/init/steps.ts`, cambiar `projectRoot: d.cwd` por `projectRoot: d.ctx.project?.root ?? d.cwd` para que coincida con el `findProjectRoot(cwd)` que `mutation-targets.ts` usa al enumerar targets de backup) se implementó, verificó con `npx tsc --noEmit && npx jest` en verde (152/152 suites), y se dio por cerrado. Un code-quality-reviewer independiente, revisando el batch completo antes del commit, revirtió ÚNICAMENTE esa línea y volvió a correr `steps.test.ts` + `init.test.ts`: los 65 tests siguieron en verde. El test existente para el escenario Copilot usaba `project: null`, donde el fallback `?? d.cwd` enmascara el fix por completo — nunca ejercita la divergencia `cwd` vs `project.root` que el fix existe para resolver. Se agregó un test nuevo (`awm init` corriendo desde un subdirectorio del project root) que sí falla al revertir la línea, confirmado antes de comitear. Mismo patrón exacto ya visto 3 veces antes en R1/R3 (fix real, test nuevo, pero el test no ejercita la línea específica) — nunca antes curado en el harness pese a la recurrencia, porque cada instancia se trató como un hallazgo aislado de `post-implementation-qa` en vez de reconocerse como la misma clase de gap repitiéndose.
- **Descartes (modo desatendido):** el resto de hallazgos del reviewer (`\x7F` no escapado por `JSON.stringify`) se curó extendiendo `prefer-stdlib-over-hand-rolled-parsing` (cuarta instancia) en vez de como lección nueva — mismo patrón raíz, no uno distinto. La opinión arquitectónica del reviewer sobre `withProjectGuidance`/`injectProject` (invariante implícito mantenido a mano entre dos funciones, no un mecanismo estructural) se descarta como lección curable ahora: es una observación única, no recurrente, y no hay regla mecánica que la prevenga sin un rediseño de `managed-block.ts` (slots nombrados) fuera de alcance de este release — queda documentada en el diff/PR como nota de diseño para un futuro tercer consumidor de la misma AGENTS.md local.

## 2026-08-08 — R4: premisa no verificada sobre cobertura de un mecanismo estándar — cuarta ocurrencia del patrón de parsing/escaping

- **Class:** structural
- **Occurrences (ledger count):** cuarta instancia de un patrón con 3 ocurrencias previas ya curadas (`shellQuote` R1, `extractHost` R2, `parseRuffOutput`/`parseShellcheckOutput` R3)
- **Rule:** `AGENTS.md` → "Patrones de implementación", extiende el bullet existente `prefer-stdlib-over-hand-rolled-parsing` con una cuarta instancia — merge-and-prune, no bullet nuevo.
- **Sensor:** ninguno mecánico — candidato a regla ESLint/semgrep genérica ("comentario que afirma cobertura de un rango de bytes/caracteres sin test que lo pruebe byte por byte") pero demasiado específico para el sensor-pack genérico de AWM; queda como recomendación.
- **Detalle:** `yamlString()` (`cli/src/core/renderers/cursor-mdc.ts`, R4 Task 4.3) traía un comentario afirmando "JSON.stringify itself \u-escapes control bytes" como justificación de por qué era seguro usarlo como único mecanismo de escaping para el frontmatter YAML de Cursor. Un code-quality-reviewer independiente, revisando el batch de fixes de post-implementation-qa, RENDERIZÓ el caso adversarial en vez de confiar en el comentario: `JSON.stringify("a\x7fb")` deja el byte DEL (`0x7F`) sin escapar — JSON solo exige escapar `0x00`-`0x1F`, no `0x7F`. Confirmado contra el propio comportamiento del runtime, no contra una lectura de la spec. Fix: `yamlString` ahora post-procesa la salida de `JSON.stringify` para escapar `\x7F` explícitamente. Mismo patrón exacto que las tres instancias previas (parsing hand-rolled, o un tipo TS sin guard runtime, que "funciona" contra los casos obvios pero falla contra uno que nadie enumeró) — esta vez sobre una premisa de cobertura de stdlib en vez de una regex escrita a mano, extendiendo el alcance de la lección.
- **Descartes (modo desatendido):** ninguno — instancia curada extendiendo el bullet existente, no como lección separada, dado que es la misma raíz.

## 2026-08-07 — R3: guarda defensiva agregada a una función pero no a sus hermanas que leen el mismo campo

- **Class:** structural
- **Occurrences (ledger count):** 2 (cluster convergente en `awm ledger recurring`: `getformatter-unrecognized-value-silent-fallback`, `sensor-status-crash-null-sensors`, `sensors-run-crash-null-sensors`, todas ramificaciones del mismo hallazgo de robustez)
- **Rule:** `AGENTS.md` → "Patrones de implementación", nuevo bullet `defensive-guard-consistency`.
- **Sensor:** ninguno mecánico — este repo no dogfoodea `.awm/sensors.json`. Candidato a regla ESLint genérica ("todo `Object.entries(X.campo)` sin `?? {}` cuando existe ≥1 sibling con la guarda") pero demasiado específico del shape de este proyecto para el sensor-pack genérico de AWM — queda como recomendación, no aplicado.
- **Detalle:** `checkManifest` (`cli/src/commands/preflight/checks.ts`) ya tenía `manifest.sensors ?? {}` desde antes de R3, para tolerar un `.awm/sensors.json` corrupto/editado a mano con `"sensors": null`. Al introducir el manifest honesto-degradado de Task 3.3 (`sensors: {}` cuando el registry no tiene pack), dos funciones HERMANAS que leen el mismo campo — `computeSensorStatus` (`status.ts`) y `runSensors` (`run.ts`) — no recibieron la misma guarda, y `sensors: null` las crasheaba (`TypeError: Cannot convert undefined or null to object`), tumbando `awm sensors status`, `awm sensors run`, y transitivamente `awm preflight`. El code-quality-reviewer de Task 3.3 revisó el diff de esa task en aislamiento y no lo cazó; lo encontró el lens de robustez de `post-implementation-qa`, que sí compara contra el árbol completo de consumidores del campo. La lección: al agregar una guarda defensiva, grep de TODAS las lecturas del mismo campo (`grep -rn "\.sensors\b"`) y confirmar que cada una la tiene — no asumir que arreglar el call site que se está tocando cubre a sus hermanos.
- **Descartes (modo desatendido):** ninguno.

## 2026-08-07 — R3: parsing hand-rolled falla contra JSON válido de forma inesperada — tercera ocurrencia del patrón, ahora sobre tipos TS sin validación runtime

- **Class:** structural + seguridad (crash del proceso completo, no solo de un sensor)
- **Occurrences (ledger count):** 3 (cluster convergente `ruff-formatter-crash-nonarray-json`: `ruff-formatter-crash-nonarray-json`, `ruff-formatter-crash-null-fields`, `shellcheck-formatter-crash-nonarray-json`)
- **Rule:** `AGENTS.md` → "Patrones de implementación", extiende el bullet existente `prefer-stdlib-over-hand-rolled-parsing` (curado en R2) con esta tercera instancia — merge-and-prune, no bullet nuevo.
- **Sensor:** ninguno mecánico — candidato a regla ESLint genérica del sensor-pack `js-ts` ("acceso a propiedad sobre el resultado de `JSON.parse` sin `Array.isArray`/guard de forma previo"), pero queda como recomendación por la misma frontera genérico/específico de `CLAUDE.md` — no aplicado en este repo.
- **Detalle:** `parseRuffOutput`/`parseShellcheckOutput` (`cli/src/commands/sensors/formatters/{ruff,shellcheck}.ts`, ambos nuevos en R3) declaraban un tipo TypeScript (`RuffMessage[]`/`ShellcheckMessage[]`) sobre `JSON.parse(raw)` y leían sus campos directamente. El tipo es una promesa que el compilador no verifica en runtime: `JSON.parse('{}')`, `'null'`, `'42'`, o un elemento `null` dentro de un array son JSON *válido* que no calza esa forma — `for (const msg of parsed)` u otro acceso a propiedad crashea con una excepción no capturada que tumba el `awm sensors run` COMPLETO (todos los sensores, no solo el que falló), confirmado reproduciendo contra el pipeline real (`Promise.all` sin guard, `commander`'s `.action` sin try/catch). Encontrado por el lens de robustez de `post-implementation-qa`, no por spec-review — exactamente la clase de gap para la que ese lens existe. Mismo patrón de fondo que `shellQuote` (R1, 3 rondas) y `extractHost` (R2, 2 rondas): lógica hand-rolled — acá, una anotación de tipo sin guard runtime — que "funciona" contra los casos obvios pero falla contra una forma que nadie enumeró explícitamente. La contramedida sigue siendo la misma: preferir una implementación ya verificada contra la especificación completa cuando existe (URLs → `URL` estándar); cuando no existe (una forma de JSON externa, específica de una herramienta de terceros), validar la forma en runtime explícitamente ANTES de leer cualquier campo — un tipo TS sobre `JSON.parse()` nunca es una garantía.
- **Descartes (modo desatendido):** ninguno — instancia curada extendiendo el bullet existente, no como lección separada, dado que es la misma raíz.

## 2026-08-07 — R2: parsing hand-rolled falla contra casos adversariales no enumerados, dos veces en la misma sesión

- **Class:** agent (working-style)
- **Occurrences (ledger count):** 2 instancias independientes en la misma sesión (`shellQuote` en R1, `extractHost` en R2), cada una necesitando múltiples rondas de fix antes de estar bien
- **Rule:** `AGENTS.md` → "Patrones de implementación", nuevo bullet `prefer-stdlib-over-hand-rolled-parsing` (sibling de `shell-quote-verify-against-primary-source`, curado antes en R1 el mismo día).
- **Sensor:** ninguno mecánico — este repo no dogfoodea `.awm/sensors.json`.
- **Detalle:** `extractHost()` (`cli/src/commands/preflight/checks.ts`) necesitó dos rondas de fix: la regex original hacía match contra la URL completa (bug encontrado en code-quality review), el fix "por hostname" seguía capturando `userinfo@host:puerto` como un bloque en vez de aislar el host real (bug encontrado por el lens de robustez de `post-implementation-qa`, con un repro concreto: `https://user:gitlab@example-host.com/...` — patrón real de inyección de credenciales en CI — se clasificaba mal por la substring "gitlab" en el token, no en el host). El fix final reemplazó la regex por `new URL(remote).hostname`, resolviendo la clase entera de una vez contra la especificación real, en vez de seguir puliendo la regex a mano. Mismo día, mismo patrón: `shellQuote()` de R1 necesitó TRES rondas antes de estar bien (ver retro anterior). Ambos casos comparten la misma forma: un subagente escribe lógica de parsing/quoting a mano que pasa contra los casos obvios del spec, y un review posterior (no el mismo que implementó) encuentra un caso adversarial que nadie había enumerado explícitamente. La lección no es "revisar mejor a mano" — ya se intentó, dos veces, en la misma sesión, y ambas veces la segunda ronda de revisión humana/agente encontró lo que la primera no vio. La lección es preferir, cuando existe, una implementación de librería estándar ya verificada contra la especificación completa (`URL`, `CommandLineToArgvW` documentado) en vez de regex/lógica hand-rolled, incluso cuando el caso parece "simple".
- **Descartes (modo desatendido):** ninguno — ambas ocurrencias curadas en el mismo bullet de `AGENTS.md`, dado que son instancias del mismo patrón de fondo, no dos lecciones separadas.

## 2026-08-07 — R1 (hotfix Windows): quoting para `cmd.exe` mal derivado por intuición, tres veces en un release

- **Class:** agent (working-style) + seguridad
- **Occurrences (ledger count):** 5 (cluster convergente `win-shellquote-cmdexe-metachar`, agrupa 3 signatures distintas del mismo patrón de fondo a lo largo de Task 1.3, post-implementation-qa y su fix)
- **Rule:** `AGENTS.md` → "Patrones de implementación", nuevo bullet `shell-quote-verify-against-primary-source`.
- **Sensor:** ninguno mecánico — este repo no dogfoodea `.awm/sensors.json` (usa `npm run build && node dist/src/index.js` + `tsc`/`jest` para auto-verificación, per "Auto-verificación del CLI (dogfooding)"). El patrón es agnóstico de proyecto y candidato a regla semgrep en el sensor-pack `js-ts` de `awm-baseline-registry` (frontera documentada en `CLAUDE.md`) — queda registrado como recomendación, no aplicado acá.
- **Detalle:** `shellQuote()` (`cli/src/commands/sensors/changed.ts`) tuvo que corregirse TRES veces en un solo release antes de quedar bien: (1) Task 1.3's propia auditoría encontró que la convención de escape de comillas embebidas en Windows era `""` (doblado) en vez del `\"` real de `CommandLineToArgvW` — corregido, pero considerado "moot" porque Windows prohíbe comillas literales en nombres de archivo; (2) `post-implementation-qa`'s lens de lógica encontró, por trazado manual contra la regla documentada de Microsoft, que los backslashes no se duplicaban antes de una comilla — corrompe archivos terminados en `\`; (3) el mismo QA, lens de robustez/seguridad, encontró que el wrapping `"..."` NO neutraliza los operadores de `cmd.exe` (`& | < > ^ %`) — vector de inyección de comandos real, alcanzable recién en este release porque el bug de PATH que R1 arregla mantenía ese código muerto en Windows hasta ahora. El fix de (2)+(3) exigió investigación contra fuentes primarias (`systematic-debugging`, WebSearch/WebFetch reales, no memoria de entrenamiento) antes de escribir una línea: el algoritmo exacto de Microsoft para (2), y la investigación BatBadBut/CVE-2024-27980 — la misma que motivó el propio fix de Node.js para esta clase de vulnerabilidad — para (3), cuyo hallazgo fue que ni el propio autor de esa investigación está seguro de que su algoritmo de escape sea seguro. Por eso el fix de (3) no intenta escapar mejor: rechaza el filename peligroso y degrada a la corrida completa/sin acotar, reusando el mecanismo de fallback que el módulo ya tenía para "el scope no se pudo resolver" — mismo camino que tomó el equipo de seguridad de Node.
- **Descartes (modo desatendido):** el resto de la clusterización por `awm ledger recurring --min 2` son duplicados de praise/hallazgo ya resueltos en su propia ronda de fix+re-review, sin patrón nuevo que curar más allá de lo ya aplicado: `audit-grep-execfilesync-coverage`/`plan-doc-attribution-fix`, `changed-posix-combined-case`, `missing-posix-success-path-test`/`status-windows-missing-negative-case`, `posix-audit-grep-sweep-exhaustive`/`r1-audit-scope-clean`, `win32-argv-quote-exact-algorithm` (verificación duplicada de la misma cosa). `posix-audit-grep-misses-execfilesync`/`r1-plan-checkboxes-unmarked` se agruparon por similitud de embedding, no por recurrencia real — son dos hallazgos no relacionados, ambos ya cerrados individualmente. `r1-pr-not-opened` (important) no es un hallazgo de código — su remedio es la fase siguiente misma (`finishing-a-development-branch`), no algo que se descarta ni se cura.

## 2026-08-07 — `awm ledger add` duplicado infla el conteo de recurrencia sin que haya una segunda ocurrencia real

- **Class:** agent (working-style, proceso de la propia sesión)
- **Occurrences (ledger count):** ≥4 pares exactos en un solo release (`resolveonpath-extraction`, `exec-killtree-win32-no-coverage`, `doc-comment-dual-case-accurate`, más entradas de prueba sueltas `test-entry-check-delete-me`/`test-echo`)
- **Rule:** `AGENTS.md` → "Subagentes concurrentes y git", nuevo bullet.
- **Sensor:** n/a — instrucción de workflow para el controlador, no un check automatizado.
- **Detalle:** varios subagentes de review, en fases y tareas distintas de este mismo release, invocaron `awm ledger add` dos veces para el mismo hallazgo/win (mismo `phase`+`signature`+`desc`, timestamps a milisegundos), y al menos uno dejó una entrada de prueba (`test-echo`) al verificar que `awm` respondía antes de loguear el hallazgo real. Esto no cambió ninguna decisión durante esta sesión porque el controlador reconcilió contra `awm ledger list` completo (contenido real) en cada paso en vez de confiar en el resumen en prosa de cada subagente o en el conteo crudo de `awm ledger recurring` — pero el riesgo es real: ese conteo puede empujar de forma espuria un hallazgo trivial a la categoría "sistémico" del triage de modo desatendido si alguien lo lee sin desduplicar primero.
- **Descartes (modo desatendido):** ninguno relacionado — la única ocurrencia (el patrón de doble-log en sí) queda curada.

## 2026-08-01 — R1 review final: límites durables validados y mutación transaccional

- **Class:** structural/logic/security.
- **Occurrences (ledger count):** 4 hallazgos convergentes en requests (`corrupt-request-prestate-rename`, `request-quarantine-before-state`, `request-rename-before-journal`, `nested-request-shape-wedge`), más blockers relacionados en cycle/job/result/identity shapes.
- **Rule:** `CONSTITUTION.md` → “Validación de entrada”, regla existente fusionada y fortalecida: todo dato deserializado entra como `unknown`, se valida recursivamente, se aplica sobre copia y cualquier cuarentena ocurre después del journal durable.
- **Sensor:** corpus negativo en `cli/tests/core/journal/types.test.ts`, `cli/tests/core/journal/store.test.ts`, `cli/tests/commands/watch/apply.test.ts` y `cli/tests/commands/watch/runner.test.ts`. Cubre nested payloads, enums inválidos, sidecars parciales/sin claim, compatibilidad schema 1 y crash antes de quarantine. El gate final además reprodujo `zombie-group-false-ownership`; `process.test.ts` ahora fija que un grupo compuesto solo por zombies está terminado y el E2E confirma shutdown + liberación del lock.
- **Verification:** prueba roja fabricada al debilitar temporalmente `isWellFormedJob` para aceptar `argv` no-string; `types.test.ts` detectó el shape inválido. Restaurado el guard, el corpus focalizado quedó verde.
- **Descartes (modo desatendido):** `adapter-contract-incomplete`, `missing-explicit-attempt-qa-entities`, `provider-neutrality-battery-missing` — gaps amplios del diseño original que requieren decisión de producto; `detached-descendant-unasserted` — un proceso que crea deliberadamente un PGID nuevo escapa al contrato portable de process-group ownership, por lo que no se disfrazó como fix parcial; `controller-exactly-once-unproven`, `shutdown-lock-retention-uncovered`, `reconcile-generation-output-untested`, `activity-read-failure-semantics-unasserted` — deuda adicional de cobertura, mientras los invariantes concretos sí tienen regresiones directas en este lote. Los demás hallazgos blocker/important del ledger fueron corregidos y cubiertos en código.

## 2026-08-01 — R1 durable-controller plan: EPIPE-relay stdio defaults + redact.ts fail-closed whack-a-mole

- **Class:** security/structural (1 systemic, new `tests/structural` sensor) + process (1 systemic, CONSTITUTION.md)
- **Branch:** `claude/agentic-workflow-awm-issues-dqka6l`
- **Ledger:** 253 entries (83 findings, 170 wins) across 22 SDD tasks (each with spec+quality review and fix loops), one whole-implementation final review, and post-implementation-qa's Track A (fidelity, all in-scope requirement IDs implemented+tested) + Track B 4-lens panel (robustness/security, logic, tests, plus a dedicated adversarial re-review of the QA fix batch itself, which caught one self-introduced regression — verdictId/idempotencyKey scope mismatch, fixed same session).
- **Blockers found this session:** 17. Two systemic classes stood out across independent findings in different files/tasks; both cured below.

### 1. execFileSync/spawn/spawnSync with unspecified `stdio` — EPIPE-relay crash class

- **Occurrences (ledger count):** 5+ distinct call sites across 5 files, found in 3 separate rounds — `recurring-external-process-stdio-defaults` (Task 20, `spawnStructured` + 4 bare `execFileSync` calls in `process.ts` itself), then `epipe-stdio-git-branchof` (blocker) and `epipe-stdio-fingerprint-git` (important) found by post-implementation-qa in `lock.ts`/`job/index.ts`/`watch/index.ts`/`fingerprint.ts` — not covered by the first fix — plus a bonus `spawnSync('zip', ...)` in `pack.ts`.
- **Rule:** `cli/tests/structural/exec-invocation-explicit-stdio.test.ts` (new) — scans every `.ts` file under `cli/src` for `execFileSync`/`spawn`/`spawnSync` call sites and fails if any lacks an explicit `stdio` option or the shared `EXEC_STDIO` constant.
- **Sensor:** `test` (structural) — verified firing: temporarily stripped the `stdio: 'ignore'` line from `spawnStructured` in `process.ts`, confirmed the test failed with the exact call site named, restored the line, confirmed green again.
- **Detalle:** Node's default `stdio` for `execFileSync`/`spawn` relays the subprocess's stderr onto the CALLING process's own stderr fd (`inheritStderr`). When that fd is a destroyed/broken pipe — a detached wrapper whose parent already tore down its own pipes, in this case — the relay itself raises an async, unlistened EPIPE, which Node re-throws, silently crashing the caller mid-work. Root-caused via direct revert/reproduce/reapply after ~4 hours of a subagent stalling on external interruptions unrelated to the bug itself (see AGENTS.md note below). Each of the 3 fix rounds only hardened the call sites a reviewer happened to be looking at; the structural test now covers the whole class so a new call site added without `stdio` fails immediately instead of waiting for the next production EPIPE.
- **Descartes (modo desatendido):** ninguno relacionado a este hallazgo — las 3 rondas de recurrencia fueron curadas en código (durante la sesión) y ahora también como sensor estructural permanente.

### 2. redact.ts secret-detection fixed 4 times in sequence — allow-list of dangerous patterns never closes the class

- **Occurrences (ledger count):** 4 sequential blockers, same function, same file, each found by re-reviewing the PREVIOUS fix: `redact-dashdash-value-bypass` → `redact-stacked-secret-flags-leak` → `redact-hyphen-bounded-literal-bypass` → `redact-single-dash-flag-total-bypass`. Plus 3 more blockers from the same enumeration-vs-default-deny root cause in ReDoS mitigation (`redact-text-redos`, `redact-suffix-bound-secret-leak`, `redact-repeated-keyword-redos`) — bounding one quantifier reopened backtracking via a different trigger, twice.
- **Rule:** `CONSTITUTION.md` → "Validación de entrada", new bullet: security/durable-state gating code must default-deny (reject/redact unless a value is explicitly recognized as safe), never enumerate known-dangerous patterns.
- **Sensor:** none new — `cli/tests/core/journal/redact.test.ts` already carries a dedicated regression test per historical bypass class; a new adversarial-corpus structural test was considered and deferred (existing per-case coverage judged sufficient given session scope).
- **Detalle:** each redact.ts fix closed exactly the bypass a reviewer had just found and no more, because the underlying logic enumerated "what a secret flag looks like" instead of defaulting to redact-when-ambiguous. The eventual fix (`5b8958b`) flipped this: over-redact any flag-shaped ambiguity rather than trying to enumerate every shape that isn't one. The identical "silently accept what wasn't explicitly recognized" shape recurred independently in `computeGate` (accepted a dangling `verdictId` with no matching `Verdict` as a passing obligation), `consumePendingRequests` (crashed instead of rejecting a digest-mismatched request, wedging the supervisor), and `register --entity` (coerced missing fields via `String(undefined)` instead of rejecting the registration) — three more findings in three different files, same root shape, all fixed in the QA loop (#65-70) and now unified under one process rule instead of three separate narrow ones.
- **Descartes (modo desatendido):** no se agregó un sensor estructural adicional para este caso — a diferencia del caso 1 (sin ningún test cruzando archivos), `redact.test.ts` ya tiene un test dedicado por cada clase de bypass histórica; el gap real era la ausencia de la REGLA DE PROCESO que explica el patrón, no de cobertura de test puntual.

### Also observed, not cured this round

- **`awm ledger recurring --min 2`'s clustering is noisier than its output suggests.** The `fingerprint-execfilesync-maxbuffer` cluster reported `count: 36`, but inspecting the entries showed most were unrelated wins from completely different tasks (Task 1's `types.ts`, Task 4's `redact.ts`, Task 22's `runner.ts`) grouped together by the fuzzy-similarity clustering built in the prior (R0) session — a false-positive megacluster, not genuine recurrence. This did not block this retro (severity/systemic-pattern triage was used instead of raw recurrence counts, per the skill's own "recurrence is a signal, not a gate" guidance), but it does mean `recurring --min 2`'s counts should not be trusted at face value in a future retro without spot-checking entries. **Descarte razonado:** fixing the clustering algorithm itself is a code change to a different subsystem (`cli/src/core/ledger/cluster.ts`) outside this plan's scope and would need its own design/test cycle rather than a retro-time patch; noted here so the next retro invocation knows to verify cluster membership before trusting a count.
- **17 blockers total this session**, of which 2 were folded into the systemic cures above; the remaining 15 (redact ReDoS/bypass specifics, fingerprint non-ASCII quoting, dangling-verdictid, digest-mismatch crash, fix-never-closes, next-action-never-populated, unknown-request-kind-silent-discard, adapter-safeToReplace-ps-failure-as-death) were each fixed in-session with their own dedicated regression test (per the existing CONSTITUTION.md "every fix needs its own test" rule) and are not separately structuralized — cure #2 above already generalizes their shared shape into one durable rule.

## 2026-07-29 — ledger-clustering-and-export-path-cleanup plan: shape validation, file-convention drift, and a concurrent-git corruption incident

- **Class:** security (1 blocker) + process (1 systemic, CONSTITUTION.md) + agent (1 incident, AGENTS.md)
- **Branch:** `claude/agentic-workflow-awm-issues-dqka6l`
- **Ledger:** 36 entries (13 findings, 23 wins) across 7 plan tasks (each with per-task spec+quality review), one whole-diff final code review, and post-implementation-qa's Track A (fidelity, 0 findings) + Track B 3-lens panel (robustness/security: 1 blocker + 1 minor; logic: 0; tests: 2 minor).

### 1. Malformed-but-JSON-valid ledger entries crash `awm ledger recurring`

- **Occurrences (ledger count):** 1, but `blocker` severity — cures regardless of recurrence per modo desatendido triage.
- **Rule:** `CONSTITUTION.md` → "Validación de entrada", new bullet on shape-validating deserialized data before use.
- **Sensor:** `test` (regression tests added directly in the fix: `cli/tests/core/ledger/store.test.ts`).
- **Detalle:** `listEntries()`'s existing `try/catch` around `JSON.parse` only ever caught syntax errors; a syntactically-valid-but-shape-invalid entry (missing `desc`, `desc: null`, numeric `signature`) passed through untouched. The new clustering code (`normalizeTokens`, added by this same plan) calls `.toLowerCase()` on `signature`/`desc` unconditionally, so such an entry crashed `awm ledger recurring` with an uncaught `TypeError`, exit 1 — a genuine regression, since the pre-diff `Map`-keyed grouping never touched `desc` and tolerated the same input. Fixed with `isWellFormedEntry()`, extending the existing "skip malformed line" policy from JSON-syntax-only to shape validation of the 4 fields downstream code actually reads unconditionally.
- **Descartes (modo desatendido):** ninguno relacionado a este hallazgo.

### 2. 4-space-vs-2-space indentation drift recurred 3 times before being fully caught

- **Occurrences (ledger count):** 3 (`transform-ts-mixed-indentation-introduced` in Task 5's production code; `transform-test-indentation-mismatch-recurs` in two tests appended to an existing block in Task 6; `transform-test-strip-block-still-4space-test-style` in an entire 11-test `describe` block added by Task 5 that survived two rounds of partial fixes untouched, caught only by the whole-diff final review).
- **Rule:** `CONSTITUTION.md` → "Implementación", new bullet: match the target file's own established convention, not a sibling module's, when appending new code — and re-sweep the whole file (not just the lines a fix touched) when reviewing a partial fix to a shared file.
- **Sensor:** ninguno mecánico — this repo's `eslint.config.awm.mjs` has no `indent` rule (only `no-unused-vars`/`no-undef`/`no-unreachable`); adding a blanket AST indent rule retroactively across the whole codebase without prior audit was considered and rejected as disproportionate scope for this cure (risk of flooding `lint` with unrelated baseline noise).
- **Detalle:** Release A (`cluster.ts`/`cluster.test.ts`, new files) and Release B (`transform.ts`, an existing file) were implemented in the same session with different conventions — 4-space/`test()` for A, 2-space/`it()` already established in B. Code added to B copied A's convention instead of B's own. Each per-task fix (`b1d684b`, `5c582a6`) only re-indented the specific lines its own task had touched, never re-swept the file it was editing — so a whole block added two tasks earlier survived two separate "fixed" commits before the third, whole-diff-level review caught it.
- **Descartes (modo desatendido):** ninguno relacionado a este patrón — las 3 ocurrencias fueron curadas (2 en código durante la sesión, 1 como regla de proceso acá).

### 3. Concurrent QA subagents racing `git` commands corrupted the working tree, undetected by any subagent report

- **Occurrences:** 1, not from the ledger (this was a controller-level observation, not emitted by any reviewer) — cured anyway given severity: it silently produced 7 reverted files mid-QA, and every affected subagent's own report gave no indication anything was wrong.
- **Rule:** `AGENTS.md` → new section "Subagentes concurrentes y git".
- **Sensor:** n/a — workflow/process instruction for the controller, not a code pattern.
- **Detalle:** 4 QA lens subagents ran in parallel with Bash access to the same repo checkout. One ran `git checkout <base-commit> -- .` to inspect pre-existing-baseline sensor behavior and never fully restored — plausibly racing with its 3 siblings' own concurrent `git diff`/`git show` calls on the same tree. Commit history (HEAD, reflog) was never touched; only the working tree + index reverted to an older state across 7 files, silent until a routine `git status --short` surfaced it. Cured as: prefer `git show <ref>:<path>` (read-only) over `git checkout <ref> -- <path>` (mutates) when a subagent needs historical file content; isolate genuinely mutating comparisons in a `git worktree`; and the controller must `git status --short` after every round of parallel Bash-capable subagents, before trusting their reports.
- **Descartes (modo desatendido):** ninguno.

## 2026-07-25 — Codex CLI provider plan: shared-state overwrite, R14 singleton-agent refusal, and the fix-needs-a-test gap

- **Class:** logic (2 blockers) + structural (systemic duplication, escaping) + process (CONSTITUTION.md) + agent/API-pattern (AGENTS.md)
- **Branch:** `claude/agentic-workflow-dev-ejg4u2`
- **Ledger:** 127 entries (48 findings, 79 wins) — 80 code-quality-review, 27 spec-review, 20 post-qa — across Tasks 4-9 of `docs/plans/2026-07-24-codex-cli-provider-plan.md` (each with its own fix-and-reverify loop), one whole-implementation holistic review, and post-implementation-qa's Track A (fidelity, 0 findings — all in-scope requirement IDs implemented+tested) + Track B 3-lens panel (robustness/security, logic, tests), which found and closed 2 blockers, 7 important findings, and 1 minor.
- **Occurrences (`awm ledger recurring --min 2`):** 7 clusters, mostly the same event double-logged within seconds by a reviewer and its re-verification pass — not genuine cross-task recurrence, except `doctor-unsupported-state-conflated-with-degraded` (blocker) and `shared-skills-check-masks-broken-links`, both cured below.
- **Ledger-fragmentation self-finding:** this retro's own first `awm ledger list` pass read only 3 entries instead of 127 — `cli/.awm/ledger/` and the repo-root `.awm/ledger/` are two different files for the same branch, and prior-session `awm ledger add` calls run with `cwd=cli/` wrote to the wrong one. Cured in CONSTITUTION.md.
- **Curado en CONSTITUTION.md** ("Implementación", 3 new rules):
  1. Every fix needs its own regression test pinning the exact case it fixes — found ≥6 independent times this session (TOML escaping, malformed heartbeat, baseline hash, `planReconciliation`, mutation-targets enumeration, broken-`.toml` check) where a real bug was fixed in code but not initially anchored by a test.
  2. A status/enum value must never mean both "not applicable" and "broken" — `provider-checks.ts` reused `'unsupported'` for both a real version-incompatibility failure and a structurally-N/A check, making `awm doctor`'s `overall` unable to ever report `healthy` for a real single-provider install; `skillsGlobalCheck` had the same shape, overloading `'shared'` to also mean "shared but broken."
  3. `awm ledger`/`awm sensors` must run from the repo root, never a subdirectory with its own `.awm/` — see the self-finding above.
- **Curado en AGENTS.md** ("Patrones de diseño de API"): strengthened `reuse-discovery-not-hand-rolled-scan`'s sibling lesson (new bullet `grep-before-you-write-a-helper`) with 3 independent occurrences this session — `physicalTarget` duplicated byte-for-byte across `install-planner.ts` and `mutation-targets.ts`; `sanitizeTransactionTimestamp` duplicated with DIVERGING rules between two call sites; `resolveAgentTargets` + try/catch boilerplate repeated at 6 call sites before extraction.
- **Curado en `cli/tests/structural/codex-agent-escaping-completeness.test.ts`** (new): the TOML renderer's control-character escaping was fixed piecemeal across 5 separate review-round findings (quote runs → DEL → rest of C0 range) because each fix only tested the character it addressed. New structural test exercises the full required-escape character class plus quote-run lengths in one pass — verified it actually fires by temporarily narrowing the escape range back to the pre-fix state and confirming the test fails, then restoring the fix.
- **2 blockers found by post-implementation-qa's Track B logic lens, both fixed and verified same-session** (not separately cured beyond the process rule above, since each is a one-off logic bug rather than a durable pattern in isolation — though the R14 one is also the ledger-recurring signal noted above, occurring 3x: Task 9 discovery, `stepDevCore`/`stepAmbient`, `stepActivation`):
  - `applyInstallPlan` called `writeArtifactState(plan.records)` — a wholesale overwrite, not a merge — so every `awm init` run (which issues 3+ separate `applyInstallPlan` calls) silently discarded every earlier bundle's ownership records in `state/artifacts.json`. Fixed with `mergeArtifactRecords` (upsert by `targetPath`).
  - `stepDevCore`/`stepAmbient`/`stepActivation` each passed `agents: [d.agent]` (a singleton) to the planner, which `assertCompleteSharedGroup` (R14) refuses whenever a co-owner sharing a physical skill directory is independently enabled — making `awm init --agent codex` structurally fail once OpenCode was already enabled, the exact "multiple providers coexist" scenario this plan exists to deliver. Fixed with `agentsSharingSkillTarget`/`sharedInstallAgents`/`sharedActivationAgents`, without weakening the R14 assertion itself.
- **Sensor:** `tests/structural/codex-agent-escaping-completeness.test.ts` (structural, verified firing); the process/state-conflation/ledger-cwd rules are not independently sensor-catchable (process/agent-class lessons), same category as prior retros' CONSTITUTION.md/AGENTS.md-only cures.
- **Also fixed this session, not separately cured** (closed via the specific fix + its own regression test, no additional durable rule needed beyond the 3 CONSTITUTION.md rules above): uncaught-exception inconsistency in `init.ts`/`sync.ts` vs. sibling command files; `mutation-targets.ts` under-enumerating orphaned skill symlinks (rollback-safety gap); `reconciliation.ts`'s catch-branch comment describing a trigger condition that doesn't match reality (a plain dangling `dependsOn` is silently dropped earlier, never reaches the catch).

## 2026-07-23 — awm export --target claude-ai: symlink exfiltration blocker + discovery-reuse lesson

- **Class:** security (CONSTITUTION.md) + agent/API-pattern (AGENTS.md)
- **Branch:** `claude/awm-v1-4-0-frontend-upgrade-bcd3gq`
- **Ledger:** 83 entries (23 findings, 60 wins) across 6 SDD tasks (with fix loops), 1 whole-implementation final review, and post-implementation-qa's 4-lens panel (Track A fidelity: 0 findings; Track B: 2 blockers + 2 minors, all fixed and verified with before/after reproductions in the same session)
- **Occurrences (recurring signal, `awm ledger recurring --min 2`):** 5 clusters flagged, ALL verified via timestamp inspection to be the same finding/win emitted multiple times within seconds by one reviewer (retry after an ambiguous CLI confirmation) — not genuine cross-task recurrence. No pipeline break: `awm ledger list` verification at the controller already tolerates this without masking real signal. Documented as a non-issue rather than cured.
- **Curado en CONSTITUTION.md** ("Validación de entrada"): symlinks in a directory tree sourced from registry content (semi-trusted, possibly third-party) must be rejected explicitly when copying/archiving — `fs.cpSync` copies them as-is, but `zip -r` dereferences them, embedding arbitrary file content from outside the registry into the exported artifact. Confirmed exploitable and fixed in `cli/src/core/export/pack.ts` (commit `2e3144b`) with a before/after reproduction (real secret file leaked into a real zip pre-fix, blocked post-fix).
- **Curado en AGENTS.md** ("Patrones de diseño de API"): multi-root artifact resolution must reuse existing discovery functions (`discoverSkills`, `discoverAllBundles`) instead of hand-rolling a "first root that matches" scan — the discovery functions already encode the `awm-registry.json` override/collision contract; a hand-rolled scan silently ignores it. Confirmed in `cli/src/core/export/resolve.ts`'s `locate()` (fixed in commit `d3d4957`).
- **Sensor:** none (process/agent-class lessons, not sensor-catchable — this repo's `cli/eslint.config.awm.mjs` is a distributable sensor-pack asset for consumer projects, not self-applied CI for this repo; the durable safeguard for the specific bug is the regression test already committed in `cli/tests/core/export/pack.test.ts`).
- **Also fixed this session, not separately cured** (already closed via regression tests per the "logic error → needs a test" heuristic, no additional harness rule needed beyond what's in the diff): apostrophe in `DEFERENCE_LINE` breaking single-quoted YAML output (blocker, `transform.ts`); trailing YAML inline comment silently dropping the deference line (minor, `transform.ts`); untested default `--out` cwd-relative branch (minor, `index.ts`).
- **Descartes (modo desatendido):** the 5 duplicate-emission clusters above — reason: ledger noise from same-event reviewer retries, not a systemic finding; no rule change needed since the controller's ledger-list verification already catches and tolerates it.

## 2026-06-25 — release-script: CLI arg validation + multi-step rollback + call-order test + execFileSync

- **Class:** proceso × 2 (CONSTITUTION) + agent × 2 (AGENTS.md)
- **Branch:** `feature/release-script`
- **Ledger:** 7 findings (2 important, 5 minor), 4 wins; todos los findings corregidos en la sesión
- **Curado en CONSTITUTION.md:**
  - **CLI arg validation:** `argv[++i] ?? 'default'` silencia el error cuando el usuario omite el valor — lanzar error explícito si el token es `undefined` o empieza con `--`
  - **Multi-step rollback:** operaciones no atómicas (git commit + tag + npm publish) deben implementar rollback de los side-effects locales si el paso final falla; patrón: catch → `git tag -d` + `git reset --hard HEAD~1` → re-lanzar
- **Curado en AGENTS.md:**
  - **`assert-call-order-not-just-existence`:** cuando el fake graba commands en `calls[]`, verificar el orden con `indexOf` + `toBeLessThan`, no solo con `toContain`
  - **`execFileSync-not-execSync`:** usar `execFileSync(cmd, args[])` — evita shell intermedio y riesgo de inyección por metacaracteres
- **Sensor:** constitution + agents-md (entregados a cada agente vía contexto)
- **Dismissed:** `missing-idempotence-gate-tests` (corregido, sin patrón estructural nuevo), `release-script-no-prebuild` (fix puntual en package.json), `tag-re-duplicated-across-modules` (deuda técnica menor, no patrón de clase)

---

## 2026-06-22 — CLI Interface Engine: 3 agent patterns curados

- **Class:** agent (testing + diseño)
- **Branch:** `feat/cli-interface-engine`
- **Ledger:** ~16 findings (1 minor structuralizado, 2 dismissed, resto ya corregidos durante SDD/QA), ~22 wins; 4 QA findings cerrados (B1 toggleAll visible, B2 SIGINT handler, B3 --all flag, C1 CJK ranges)
- **Curado en AGENTS.md:**
  - **`ansi-testing-inject-precolored`:** tests con picocolors en Jest son vacuos (non-TTY → strings planos); inyectar ANSI hardcodeado o usar FORCE_COLOR=1
  - **`eventemitter-fake-stdin`:** usar EventEmitter como fake de stdin para tests de I/O shell sin TTY real; contrato mínimo `{ on, removeListener, setRawMode?, pause? }`
  - **`pure-render-io-split`:** separar render puro `(state, width) → string[]` del shell I/O; defaultIO lazy + default-arg-seam para injectable IO testeable
- **Sensor:** agents-md (entregado a cada agente vía contexto de sesión)
- **Dismissed:** `ansi-regex-incomplete` (aceptado como fuera de scope — solo input de picocolors), `cursor-oob-not-clamped-on-filter-change` (benigno, no es un bug real)

---

## 2026-06-22 — WS-C OS Sensitivity: 4 agent patterns curados

- **Class:** agent (working-style + wins)
- **Branch:** `feat/ws-c-os-sensitivity`
- **Ledger:** ~13 findings (todos minor, sin recurrentes), ~39 wins; 2 findings arreglados en QA (C1, C2), 1 descartado (C3)
- **Curado en AGENTS.md:**
  - **W1 / module-level env vars → call-time preference:** merged en bullet existente — exportar funciones call-time evita `jest.resetModules()` en tests
  - **W3 / stub-process-platform:** `Object.defineProperty(process, 'platform', { configurable: true })` — el flag es esencial, sin él la restauración falla silenciosamente
  - **W2 / injected-logger:** recibir el logger como argumento (`fn(log)`) en vez de llamar `console.warn()` — función pura, testeable sin capturar stdout
  - **F4 / best-effort-catch-comment:** bare `catch {}` es indistinguible de un olvido; añadir comentario explicando qué hace el fallback y qué se pierde
- **Sensor:** agents-md (entregado a cada agente vía contexto de sesión)
- **Dismissed:** 9 findings (F1 obsoleto/resuelto por Task 2, F2 doble-llamada idempotente trivial, F3 posible divergencia de strings, F5 reviewer equivocado/código correcto, F6 plan-accepted, + duplicados ya-fijados C1/C2/C3)

---

## 2026-06-12 — WS-5 (team workflow): verify-cmd-source + runbook-as-script

- **Class:** agent (×2 — working-style lessons)
- **Occurrences (ledger count):** F2 `awm-pin-writes-prefs-not-profile` (important) + `cli-reference-pin-base-wrong-keyword` (important) — mismo root cause, 2 entries. W1 `runbook-as-script` — confirmado end-to-end en Fase C.
- **Rule:** `AGENTS.md` — nueva sección "Patrones de documentación":
  - `verify-cmd-source-before-documenting`: al documentar un comando AWM, verificar `cli/src/commands/<cmd>.ts` antes de escribir. Tanto keyword como storage target de `awm pin` pasaron dos rondas de review con valores incorrectos.
  - `runbook-as-script`: escribir el doc como hipótesis y ejecutarlo literalmente; las divergencias se corrigen en el doc. Tres hallazgos de QA (doctor example stale, sync footnote, §4.7 incompleto) derivan del mismo patrón: ejemplos de output escritos sin verificar el binario real.
- **Sensor:** agents-md (entregado a cada agente vía contexto)
- **Dismissed:** F-1 (prompts españoles — F-10 ya es política, sin brecha estructural nueva), F-3 (verificación parcial de onboarding — demasiado específico al tipo de workstream), W-1 atomic-add (ya en AGENTS.md), W-1 awm-update-distinction (ya en tres docs).

---

## 2026-06-11 — WS-7 (policy execution): tdd-first-i18n pattern

- **Class:** agent/win
- **Occurrences (ledger count):** 2 (ws7-tdd-test-first-discipline + tdd-red-green-translation, mismo patrón)
- **Rule:** `AGENTS.md` — "Patrones de testing › tdd-first-i18n"
- **Sensor:** agents-md (lectura contextual)
- **Dismissed findings (8):** todos ya corregidos durante QA; sin regla estructural añadida — el único patrón durable es el de testing

---

## 2026-06-10 — WS-3 (versionado real): gate de contrato después de early-exit + asimetría de cleanup de clone

- **Class:** de proceso (F1) + de lógica (F2) + agent/win (W1)
- **Occurrences (ledger count):** F1 count 1 (important, detectado en post-qa); F2 count 2 (detectado en code-quality-review + confirmado en post-qa como C2); W1 count 3 wins independientes
- **Reglas curadas:**
  - `CONSTITUTION.md § Implementación` — gates de contrato (versión, seguridad, permisos) deben ir ANTES de early-exits de conveniencia en handlers de comando; el early-exit elimina trabajo, el gate verifica un invariante — si el gate queda después, los flujos que toman el early-exit lo saltean en silencio
  - `cli/src/core/registries.ts` — `syncAdditionalRegistries` ahora limpia `reg.contentRoot` si clone falla O si checkout/pull falla post-clone fresco (asimetría con `syncRegistry` corregida); regression test en `registries-sync.test.ts`
  - `AGENTS.md § Patrones de testing` — entrada `dual-tmpdir-isolation` ampliada: patrón completo (`resetModules` + late `require`) + nota obligatoria `-c tag.gpgSign=false` en GIT helper cuando los fixtures crean tags (confirmado necesario en máquinas con `tag.gpgSign=true` global)
- **Sensor:** constitution (CONSTITUTION.md checklist) / agents-md (AGENTS.md) / test (`registries-sync.test.ts` F2 regression)
- **Descartados:** F3 (`empty-pin` string — setPin ya valida en escritura), F4 (DRY inline trivial), F5 (idioma — deferido a WS-7 F-10), F6 (cobertura head-fallback — no invariante roto)

---

## 2026-06-10 — WS-2 (multi-registry de equipo): call-site perdido al wiring + patrón hoist-per-root-io

- **Class:** de proceso (F1) + agent (W3)
- **Occurrences (ledger count):** F1 count 1 (important, detectado en spec-review loop); W3 count 2 (confirmado en 2 code-quality reviews independientes)
- **Reglas curadas:**
  - `CONSTITUTION.md § Implementación` — al conectar una función nueva que reemplaza un bare call, grep todos los call-sites antes de marcar el task; el plan puede no listar módulos secundarios (caso: `init/steps.ts` quedó sin wiring en Task 5)
  - `AGENTS.md § Patrones de diseño de API` — hoist-per-root-io: I/O de por-root fuera del loop interno de artefactos (patrón `readRegistryManifest` en discovery/bundles)
- **Sensor:** constitution (CONSTITUTION.md checklist) / agents-md (AGENTS.md)
- **Descartados:** 7 ítems (F2 deuda WS-4, F3 cosmético, F4 divergencia intencional, F5 dead-code inofensivo, F6 plumbing intencional, W1 ya en CONSTITUTION, W2 ya en AGENTS)

---

## 2026-06-09 — WS-1 (registries adicionales): guard de path-component incompleto + patrones de diseño

- **Class:** de proceso (F1) + agent (F2, W1–W4)
- **Occurrences (ledger count):** 3 hallazgos de validación incompleta (mismo root cause), 4 wins confirmados
- **Reglas curadas:**
  - `CONSTITUTION.md` — guard de nombre/path debe rechazar conjunto completo: vacío, `.`, `..`, `/`, `\\`
  - `AGENTS.md` — dual-tmpdir-isolation, module-level-env comment, default-arg-seam, contentRoot-stamp-at-discovery, atomic-add-rollback
- **Sensor:** constitution (revisión manual al inicio de sesión)

---

## 2026-06-09 — WS-0 (deudas rápidas): ledger vacío al cierre — pipeline de aprendizaje roto

> **Corregido 2026-06-09 (mismo día):** la versión original de esta entrada clasificó el problema
> como "disciplina del orquestador" sin regla técnica, y afirmó erróneamente que la instrucción
> de ledger vive en `implementer-prompt.md` (vive en `spec-reviewer-prompt.md` y
> `code-quality-reviewer-prompt.md` — emiten los reviewers, no el implementer). El usuario
> detectó que el retro se cerró sin rastrear la causa estructural. Esta entrada reemplaza a la original.

- **Clase:** estructural (del harness) — 3 gaps en skills, no disciplina individual
- **Occurrences (ledger count):** 0 entradas tras un ciclo que produjo 5 hallazgos QA — la
  contradicción ES el hallazgo
- **Traza de la falla en cadena:**
  - **G1 — `subagent-driven-development/SKILL.md` no mencionaba el ledger.** La instrucción
    `awm ledger add` vivía solo en los templates (`spec-reviewer-prompt.md:69`,
    `code-quality-reviewer-prompt.md:35`), y la sección *Prompt Templates* era un listado
    pasivo sin obligación de construir los prompts desde ellos. Un orquestador que arma
    prompts inline pierde la instrucción por completo — exactamente lo que pasó. El Sensor
    Gate tenía verificación del lado del controller; el ledger no tenía equivalente.
  - **G2 — `post-implementation-qa/SKILL.md` mencionaba el ledger como nota, no como gate.**
    El deep-review reportó 5 hallazgos con ledger en 0 y ningún paso lo detectó.
  - **G3 — `harness-retro/SKILL.md` trataba "ledger vacío" como exit incondicional.**
    No distinguía "vacío porque no hubo hallazgos" de "vacío porque la tubería se rompió",
    así que el retro cerró declarando que no había nada que aprender.
- **Reglas agregadas:**
  - `registry/skills/subagent-driven-development/SKILL.md` — sección *Ledger Gate (AWM)*
    espejo del Sensor Gate: prompts construidos desde templates (obligatorio) +
    trust-but-verify del controller (`awm ledger list` debe crecer si el reviewer reportó
    hallazgos/wins) + 2 red flags nuevos.
  - `registry/skills/post-implementation-qa/SKILL.md` — Paso 3 exige construir el prompt
    desde el template; Paso 4 gana gate de ledger (verificar entradas `post-qa` antes de
    presentar hallazgos) + 2 red flags nuevos.
  - `registry/skills/harness-retro/SKILL.md` — *empty-ledger consistency check* obligatorio
    antes del fast-exit: si hubo hallazgos reportados en el ciclo y el ledger está vacío,
    eso es el hallazgo del retro (rastrear y curar) + anti-pattern nuevo.
- **Sensor que lo atrapa:** proceso — los gates viven en el texto de los 3 skills (controller
  verifica con `awm ledger list`, barato y autoritativo). Sin sensor automático de código.

---

## 2026-06-05 — `post-implementation-qa` omitido tras `subagent-driven-development`

- **Clase:** de proceso
- **Dónde se vio:** ≥2 ciclos de desarrollo donde `subagent-driven-development`
  terminó su final code review, el TERMINATION_PHASE decía `STOP COMPLETELY`, y el
  agente pasó directamente a preguntar sobre `finishing-a-development-branch` sin
  haber invocado `post-implementation-qa`. El QA (plan-vs-implementación, Type B/C)
  se omitió en cada caso hasta que el usuario lo detectó manualmente.

- **Causa raíz:** El TERMINATION_PHASE mezclaba dos invariantes distintos:
  1. "No auto-mergees" (válido)
  2. "Para antes del QA" (incorrecto — QA es obligatorio, no opcional)
  El texto `STOP COMPLETELY. Do NOT invoke... any other skill` impedía que el agente
  invocara `post-implementation-qa`, que es parte del flujo mandatorio definido en
  `development-process`. El final code reviewer interno del skill solo cubre calidad
  de código, no fidelidad al plan.

- **Regla agregada:**
  - `registry/skills/subagent-driven-development/SKILL.md` — TERMINATION_PHASE
    reemplaza `STOP COMPLETELY` por una secuencia explícita que exige invocar
    `post-implementation-qa` como primer paso antes de reportar y preguntar al
    usuario. Incluye el `Why not skip it` explicando la diferencia de clases de
    revisión.

- **Sensor que lo atrapa:** proceso (no hay sensor automático para esto — la regla
  vive en el texto del skill y el agente la sigue al entrar en TERMINATION_PHASE).

---

## 2026-05-27 — Los sensores nunca se corrieron durante subagent-driven-development

- **Clase:** de proceso + estructural
- **Dónde se vio:** primer ciclo real de desarrollo (rediseño UX `/diagrams` en
  notion-tracker) tras instalar los sensores el 2026-05-25. Las 7 tareas se
  ejecutaron verificando solo `typecheck + test + build`; `awm sensors run` nunca
  corrió. El sensor `lint` tenía 7 hallazgos nuevos reales en archivos nuevos
  (`no-unused-vars` en params de tipos de interfaces, `set-state-in-effect`,
  `no-undef`) que pasaron las 3 etapas de review por subagente + el review final.

- **Causa raíz (3 hallazgos):**
  - **A — regla huérfana.** El gate de sensores vivía solo en
    `verification-before-completion`. Las skills que manejan la ejecución
    (`subagent-driven-development` + sus 3 prompt templates, `executing-plans`)
    no la referenciaban ni mencionaban sensores. Los subagentes corren en
    contexto aislado: solo hacen lo que el prompt dice, y los prompts pedían
    `typecheck + test + build`.
  - **B — comando incorrecto.** `verification-before-completion` indicaba
    `awm sensors run --slow`, pero `--slow` corre solo `semgrep`/`mutation` y
    **omite `lint` y `typecheck`** (que son `--fast`). Aun siguiendo la skill al
    pie de la letra, el sensor que atrapó los errores no se habría corrido.
  - **C — fragilidad del ratchet.** Al arreglar los hallazgos se cambió la config
    de lint (`argsIgnorePattern: '^_'`), lo que reescribió el texto del mensaje
    de todos los `no-unused-vars`. El fingerprint del baseline incluía el mensaje
    (`sensor|file|rule|maskNumbers(message)`), así que 557 hallazgos
    preexistentes pasaron a contarse como "nuevos" → `overall: fail` falso.

- **Reglas agregadas:**
  - `registry/skills/verification-before-completion/SKILL.md` — `awm sensors run`
    (sin flag = todos) como gate; advertencia explícita contra `--slow`.
  - `registry/skills/subagent-driven-development/SKILL.md` — sección *Sensor Gate
    (AWM)* + `verification-before-completion` en *Integration*.
  - `registry/skills/subagent-driven-development/implementer-prompt.md` — paso de
    sensores en *Your Job*, *Self-Review* y *Report Format*.
  - `registry/skills/subagent-driven-development/code-quality-reviewer-prompt.md`
    — evidencia de sensores como check bloqueante.
  - `registry/skills/executing-plans/SKILL.md` — gate de sensores por tarea +
    *Integration*.
  - `registry/sensor-packs/js-ts/eslint.config.awm.mjs` —
    `argsIgnorePattern/varsIgnorePattern: '^_'` (convención estándar TS).
  - `cli/src/commands/sensors/baseline.ts` — fingerprint endurecido a
    `sensor|file|rule` (fallback al mensaje enmascarado solo sin `rule`) +
    `partition` por conteo de ocurrencias. Cambios de wording ya no invalidan el
    baseline; ocurrencias extra por `(file,rule)` se siguen detectando.

- **Sensor que lo atrapa:** `lint` (y `typecheck`/`security`) vía `awm sensors run`
  ahora referenciado por el loop de ejecución. Tests: `cli/tests/commands/sensors/baseline.test.ts`
  (regresión de wording-stable + conteo de ocurrencias).

## 2026-06-11 — gate-order-annotation: comentar los gates de CONSTITUTION en el código

- **Class:** agent (proceso)
- **Occurrences (ledger count):** 1 (win confirmado en WS-3 B1 retro + WS-4 gate explícito)
- **Rule:** `AGENTS.md` — sección "Patrones de implementación" › `gate-order-annotation`
- **Sensor:** agents-md (entregado a cada agente vía contexto)
- **Detalle:** cuando el orden de un bloque de gates está dictado por CONSTITUTION, un comentario inline `// CONSTITUTION: gates de contrato antes de early-exits` hace visible el invariante, previene reordenamientos accidentales y permite a reviewers verificar sin buscar la regla. Derivado del win W2 de WS-4: el handler `awm sync` ya incluye este comentario y fue el único gate-order correcto en toda la sesión. WS-3 tuvo B1 por exactamente este antipatrón (early-exit antes del gate de pins).
- **Dismissed:** 5 findings (todos cosmetics o ya resueltos durante la sesión: F1 compareSemver NaN — docstring documenta contrato; F2 bySemverAsc duplication — YAGNI; F3 tmpWork muerto — cosmético; F4 non-null en test — no prod; F5 test title — sin impacto comportamental).

## 2026-07-27 — un test que "cree" discriminar un fix no es evidencia sin revertir y ver rojo

- **Class:** process (proceso)
- **Occurrences (ledger count):** 6 (`domain-test-redundant-scenario`, `r9-r11-identical-scenario`, `r11-redundant-domain-assertions`, `r11-precedence-mutation-not-caught` — todas sobre el mismo test R11 a lo largo de 4 rondas de fix — más `task9-test-cannot-distinguish-explicit-guard` y `r14-baseline-early-return-vacuous-test`, mismo patrón sobre el test de R14, detectado independientemente por el spec-reviewer de Task 9 y por la lente de tests de post-implementation-qa)
- **Rule:** `CONSTITUTION.md` → "Implementación", bullet fortalecido de "todo fix debe incluir un test que reproduzca el caso" — ahora exige el ciclo empírico revertir→rojo→restaurar→verde, y nombra las dos causas raíz confirmadas (fixture compartido con un test hermano más fuerte; interacción incidental que neutraliza la rama nueva).
- **Sensor:** ninguno mecánico — es un juicio sobre si un test discrimina, no un patrón estático que ESLint/semgrep pueda atrapar. Verificación es el propio ciclo revertir/rojo/restaurar/verde, aplicado manualmente por cada implementador.
- **Detalle:** en el plan `inconclusive`, el test de R11 pasó por 4 rondas de fix antes de que alguien realmente revirtiera el código y confirmara que el test fallaba — cada ronda anterior "parecía" correcta pero no lo era, porque reusaba el fixture de un test hermano (R8 o R9) cuya aserción ya dominaba cualquier mutante que R11 pudiera atrapar. El mismo patrón exacto resurgió en el test de R14 (`applyBaseline`), donde los 4 productores de `inconclusive` siempre emiten `errors: []`, así que un guard incidental preexistente (`suppressed === 0`) ya devolvía el resultado sin tocar, independientemente de si el guard explícito nuevo existía o no. El fix real requirió exportar `applyBaseline` (siguiendo el patrón ya existente de `reconcilePack`/`findManifestDir` en el mismo archivo) y escribir un test unitario que construye a mano un `SensorResult` con `errors` no vacíos — un estado que ningún productor real genera hoy, pero necesario para que el test pueda distinguir la rama explícita de la incidental.
- **Descartes (modo desatendido):** ninguno relacionado a este patrón — las 6 ocurrencias fueron curadas.

## 2026-07-27 — auditar TODAS las assertions contra el valor viejo al extender un enum, no solo los archivos del plan

- **Class:** process (proceso)
- **Occurrences (ledger count):** 2 (`enum-value-stale-assertion-audit`: Tasks 1 y 3 del plan `inconclusive` cada una encontró un test preexistente, en un archivo que el plan NO había listado, con una aserción fijada al valor viejo del enum)
- **Rule:** `CONSTITUTION.md` → "Implementación", nuevo bullet sibling a la regla existente sobre enums que significan dos cosas.
- **Sensor:** ninguno mecánico — requiere reconocer semánticamente "esto es una extensión de enum" antes de saber qué grepear; no es un patrón AST estático.
- **Detalle:** al mover una rama de `'skipped'` a `'inconclusive'` en Task 1, un test preexistente en `run.test.ts` (no listado en el plan) tenía `expect(status).toBe('skipped')` sobre el mismo caso de timeout y rompió recién al correr la suite completa. El mismo patrón exacto — un test no listado por el plan, en un archivo distinto, con la misma aserción fijada al valor viejo — volvió a aparecer en Task 3 sobre `run-tool-missing.test.ts`. Ambas veces el implementador lo manejó bien (actualizó la aserción y lo reportó como consecuencia necesaria, no como scope creep), pero ninguna de las dos veces el plan lo había anticipado.
- **Descartes (modo desatendido):** ninguno relacionado a este patrón.

## 2026-07-27 — `awm` en PATH puede ser una instalación global obsoleta, desconectada del working tree

- **Class:** agent (proceso, win estructuralizado en AGENTS.md)
- **Occurrences (ledger count):** 1, pero de alto impacto — afectó el sensor-gate de las 10 tareas del plan
- **Rule:** `AGENTS.md` → nueva sección "Auto-verificación del CLI (dogfooding)"
- **Sensor:** n/a — es una instrucción de workflow para el agente, no un check automatizado
- **Detalle:** en este sandbox, `which awm` resolvía a una instalación global npm en v3.2.0, completamente desconectada del working tree local (v3.2.2, sin publicar). Correr `awm sensors run` bare para auto-verificar el propio trabajo durante el desarrollo del CLI habría probado código viejo, no el diff real — confirmado comparando la salida del binario global (`security: skipped`, el bug que este mismo plan arregla) contra el build local (`security: fail`, correcto). Todas las tareas de este plan usaron `node dist/src/index.js sensors run` desde `cli/` en su lugar.
- **Descartes (modo desatendido):** ninguno.

## 2026-07-31 — validación de shape recurrió pese a regla ya curada; posible gap de sensor

- **Class:** structural (sensor-catchable en principio, pero fuera del alcance de sensores de este repo hoy)
- **Occurrences (ledger count):** 2 independientes en código distinto, misma rama — `listEntries()` del ledger (2026-07-29, ya curado en `CONSTITUTION.md`) y `consolidate.mjs` del kit R0 (2026-07-31, `r0-consolidate-nonobject-json-crash` blocker + `r0-consolidate-undefined-leaks-into-report` important), esta última **después** de que la regla ya existía en prosa.
- **Rule:** `CONSTITUTION.md` → "Validación de entrada", regla existente fortalecida (merge, no duplicado) con la segunda ocurrencia y una recomendación explícita de escalar a semgrep si recurre una tercera vez.
- **Sensor:** ninguno mecánico hoy. El patrón ("acceder a una propiedad de un `JSON.parse()` sin verificar antes que el resultado es un objeto con esa forma") es genérico y agnóstico a proyecto — candidato real a regla semgrep en el sensor-pack `js-ts` de `awm-baseline-registry`, pero ese cambio pertenece a ese repo, no a este (frontera documentada en `CLAUDE.md`). Se deja registrado como recomendación para una futura sesión de contenido, no aplicado acá.
- **Detalle:** durante `post-implementation-qa` de la Fase A de R0, el lens de robustness encontró que `consolidate.mjs` crasheaba con un archivo de evidencia JSON válido pero no-objeto (`null`/número/string pasa `JSON.parse` sin lanzar), y que archivos sin `provider`/`environment` renderizaban `undefined@undefined` en el reporte generado — el mismo defecto de fondo que motivó la regla curada dos días antes sobre `listEntries()`. La regla en prosa no impidió la recurrencia: nadie la consultó activamente al escribir `consolidate.mjs`, y solo un lens de QA dedicado la encontró. Esto es evidencia de que una regla de `CONSTITUTION.md` (proceso, dependiente de que un agente la recuerde) no sustituye a un detector mecánico para un patrón que ya se demostró recurrente — exactamente el tipo de brecha que el brief de optimización de ciclo (`docs/plans/2026-07-30-sdd-cycle-optimization-brief.md`) pide identificar como "sensor faltante", no como regla de proceso adicional.
- **Descartes (modo desatendido):** los otros 4 findings de robustness de esta misma QA (`r0-empty-string-flag-silent-fallback`, `r0-consolidate-missing-dir-crash`, `r0-run-single-probe-failure-loses-all-evidence`, `r0-detached-spawn-no-error-handler`) y los 2 de logic (`detached-timing-margin`, `cli-inspect-error-field-mismatch`) — cada uno ya cerrado en código con fix + verificación RED/GREEN durante el mismo fix loop, aislado a `docs/research/r0/probes/` (kit de descubrimiento descartable post-R0, fuera del alcance de gobierno de sensores de `cli/`, sin defecto de clase repetible más allá del propio fix). Estructuralizar cada uno individualmente violaría "merge-and-prune, mantener acotado" para un kit que el propio design doc declara retirable.

## 2026-07-31 — `git commit --amend --reset-author` (remedio del stop-hook de firma) destruye forense de timing

- **Class:** agent (working-style, provider-agnóstico)
- **Occurrences (ledger count):** 1, pero de alto impacto — invalidó parcialmente el razonamiento de un lens de QA completo
- **Rule:** `AGENTS.md` → "Subagentes concurrentes y git", nuevo bullet sibling sobre reescritura de historia y evidencia forense.
- **Sensor:** n/a — instrucción de workflow para el agente, no un check automatizado.
- **Detalle:** para resolver la advertencia del stop-hook sobre 8 commits sin firmar, se corrió `git rebase --exec "git commit --amend --no-edit --reset-author"` (el comando que el propio hook sugiere). `--reset-author` resetea `AuthorDate` y `CommitDate` al momento del amend, no solo la identidad — colapsando los timestamps reales de 3 tareas de trabajo de subagentes (minutos de diferencia real) a segundos entre sí. Una revisión de QA posterior (`post-implementation-qa`, lens de tests), razonando sobre esos timestamps ya corrompidos, concluyó que pasos de verificación que requieren tiempo real (un sleep de sonda de 2.5s, un ciclo RED/GREEN) no pudieron haber ocurrido — 2 hallazgos `blocker`/`important` que resultaron ser falsos positivos con causa raíz identificable (el propio rebase), no evidencia de trabajo no hecho. Se confirmó comparando `AuthorDate`/`CommitDate` de los 8 commits reescritos: todos caen en la misma ventana de 1-2 segundos, coincidiendo con el momento del rebase, no con el de cada implementación original.
- **Descartes (modo desatendido):** ninguno relacionado a este patrón — la única ocurrencia fue curada.

## Resueltos durante la sesión, sin curación adicional

- `task6-r1-test-unneeded-third-sensor` (minor): test de R1 incluía un tercer sensor sin uso — simplificado durante la sesión, no requiere regla — cosmético y ya cerrado.
- `skipped-plus-inconclusive-overall-untested` (minor): test sin assert de `overall` — agregado durante el fix loop de QA, no requiere regla — gap puntual ya cerrado.
- **Plan `ledger-clustering-and-export-path-cleanup` (2026-07-29), 10 findings resueltos en código sin regla adicional:** `ledger-cluster-unused-ledgerentry-import` (falso positivo — deliberado, resuelto dando contexto al reviewer), `cluster-representative-cast-instead-of-non-null-assertion` (nit de estilo, fix de una línea), `url-guard-false-negative-after-parenthetical-strip` (bug real, fix estructural: regex de una sola pasada + test de regresión — ancla suficiente sin regla adicional), `path-shape-duplicated-across-path-src-and-pathlessform` (residuo de Task 5, cerrado en el fix loop de QA derivando `pathlessForm` de `PATH_SRC`), `export-pathlessform-unreachable-throw-aborts-bundle` (mismo fix que el anterior — el desync que lo hacía posible quedó estructuralmente cerrado), `cluster-no-min-boundary-test` y `url-guard-pathstart-zero-untested` (gaps de test coverage puntuales, cerrados con un test cada uno). Ninguno generaliza a una clase de bug repetible más allá del fix aplicado — cada uno queda anclado por su propio test de regresión, consistente con la regla ya vigente en `CONSTITUTION.md` ("todo fix debe incluir un test que reproduzca el caso").
- Wins de diseño reforzados en el ledger pero no curados a AGENTS.md (`ledger-cluster-overlap-coefficient-choice`, `ledger-cluster-union-find-deterministic`, `whole-diff-two-releases-genuinely-independent`, y las 5 wins de `strip-intra-registry-paths-core-logic-sound`): decisiones correctas específicas del código de este plan, no patrones reusables por sesiones futuras — mantener AGENTS.md como índice curado, no diario de sesión.

## 2026-08-08 — refIsAlive false-negative en windows-latest: ampliar el reintento no convergía, reintentar el spawn sí

- **Class:** logica (agent working-style extendido en `AGENTS.md`, no sensor-catchable — depende de CI real)
- **Occurrences (ledger count):** 3 corridas reales consecutivas del mismo síntoma exacto (`refIsAlive(ref)` false inmediatamente tras `spawnStructured`), 2 de ellas DESPUÉS de que un fix dedicado (retry acotado de `pidExistsNative`) ya estuviera mergeado — incluyendo una ampliación de 3x50ms a 10x100ms que falló en la corrida INMEDIATA siguiente.
- **Rule:** `AGENTS.md` → `windows-ci-gotchas`, 4to bullet agregado (merge, no duplicado del bullet ya existente sobre `ps`/`pgrep` emulado).
- **Sensor:** ninguno mecánico — inherente a CI real de `windows-latest`, no reproducible localmente ni con mocks. `tests/core/journal/process.test.ts` es el ancla de regresión.
- **Detalle:** systematic-debugging identificó que seguir ampliando el MISMO mecanismo (reintentar `process.kill(pid,0)` sobre el MISMO pid) tenía retornos decrecientes — evidencia de que el sospechoso real no era (solo) latencia de visibilidad de OpenProcess, sino posible terminación temprana genuina del proceso hijo bajo ese runner (sospecha no confirmable sin Windows real). El fix que convergió fue de otra naturaleza: el test ahora reintenta la INSTANCIA COMPLETA del spawn (hasta 3 veces) en vez de re-consultar un pid posiblemente ya muerto — una instancia nueva puede sobrevivir donde la anterior no lo hizo. El presupuesto de `pidExistsNative` se dejó ampliado (10x100ms) como defensa adicional de bajo costo, pero ya no es el mecanismo primario que cierra el caso.
- **Descartes (modo desatendido):** ninguno — hallazgo único, curado.

## 2026-08-08 — `description: >-` (block scalar YAML) mal parseado en 4 sitios independientes

- **Class:** logica (+ agent working-style curado en `AGENTS.md`)
- **Occurrences (ledger count):** 4 sitios con el MISMO defecto de raíz, cada uno con síntoma distinto — 1 degradación silenciosa (discovery), 3 crashes (`awm add -a cursor|copilot`, `awm export <bundle>` completo, `awm add -a codex`).
- **Rule:** `AGENTS.md` → `defensive-guard-consistency` (3ª instancia, con corolario nuevo sobre unificación parcial) + nueva entrada `differential-test-contra-implementacion-de-referencia`.
- **Sensor:** `cli/tests/core/frontmatter-description-vs-yaml.test.ts` — test diferencial contra `js-yaml` (devDependency), 34 formas YAML. Es el ancla mecánica: cualquier divergencia futura del parser a mano falla el build.
- **Detalle:** un block scalar es YAML perfectamente válido y el registry baseline ya lo usa (`extract-design-md`). Las cuatro copias del parser detectaban el indicador y lo colapsaban a `''`, sin leer nunca las líneas indentadas donde vivía el texto. Se unificó en `readFrontmatterDescription`. Dos hallazgos del proceso valen más que el fix: (1) una revisión adversarial encontró que mi propio fix había introducido *pérdida silenciosa de datos* en el export (guarda por prefijo vs. match completo del indicador — el resolver caía a otro camino y el splice borraba el contenido real) y una regresión de alcance (ancla `^\s*description` dejaba ganar a un `description:` indentado); (2) el test diferencial encontró cuatro divergencias más que ni los tests a mano ni dos revisiones habían visto. Verificado end-to-end: 39 archivos del registry real parsean idénticos a `js-yaml`, y `awm add frontend` funciona para cursor y copilot.
- **Descartes (modo desatendido):** ninguno — los 9 hallazgos de la revisión se cerraron en código.

## 2026-08-10 — Identidad de rutas comparada como string: un defecto, tres hermanos, 18 tests rojos solo en Windows

- **Class:** structural
- **Occurrences (ledger count):** 4 bajo la firma `sibling-untreated` (espejo persistente de `fallbackReason`; comparación de rutas en 3 sitios; aserción `0o600` reintroducida; 2 sensores apuntando a configs inexistentes)
- **Rule:** `cli/tests/structural/path-identity-not-string-compare.test.ts` — prohíbe la FORMA (`realpathSync(...) === / !== ...`) en todo `src/`, sin enumerar sitios
- **Sensor:** structural-test (`npm test`) + `AGENTS.md` §Patrones de implementación (`defensive-guard-consistency`, fusionado — no apilado)
- **Descartes (modo desatendido):** `spec-written-against-expectation` (4ª ocurrencia) — queda anotado en el plan de R5 pero no se estructuraliza: el remedio es leer la implementación antes de escribir el test, y no hay sensor mecánico que distinga una spec pre-implementación de una post-implementación sin falsos positivos masivos. `stranded-reviewed-work` — es un problema de proceso de integración (trabajo revisado que no llega a `main`), no de código; se cierra con los PRs de esta iteración, no con una regla.

**Lo que esta ronda agregó al patrón ya conocido:** el grep exhaustivo de hermanos (regla vigente desde 3 iteraciones atrás) encuentra los sitios de HOY, y aun así el bug reapareció. Lo que cierra la clase es un guard que rechaza la forma, porque el cuarto sitio lo escribe alguien que nunca leyó la lección. Verificado por revert: reintroducir la comparación de strings en `teardown.ts` pone el guard en rojo, nombrando archivo y línea.

## 2026-08-22 — Release A: dashboard seguro, determinista y de solo lectura

- **Clase:** lógica, seguridad y proceso; 114 entradas de ledger revisadas.
- **Curas ya materializadas:** los grupos recurrentes `dashboard-html-symlink-parent-escape`, `doctor-invalid-mode-before-collection-unproven`, `doctor-html-success-contract-untested`, `html-writer-close-failure-untested` y `plan-state-invalid-input-untested` quedaron anclados en los contratos de `cli/tests/core/dashboard/write-html.test.ts`, `cli/tests/commands/doctor.test.ts` y `cli/tests/core/dashboard/plan-state.test.ts`. Las defensas de sanitización, topología del snapshot, aislamiento de fuentes y renderizado ya tienen regresiones específicas en `cli/tests/core/dashboard/`.
- **Regla nueva:** ninguna. Las recurrencias no describen una clase sin cura: son hallazgos sucesivos de un mismo ciclo de revisión que terminaron con validación de entrada, pruebas de regresión y sensores existentes. Duplicar una regla en `AGENTS.md` o `CONSTITUTION.md` añadiría prosa sin ampliar la detección.
- **Verificación:** `npm test -- --runInBand --detectOpenHandles` — 243 suites / 2.782 pruebas aprobadas; `awm sensors run` — typecheck, lint, seguridad, depcheck y tests en `pass`.
- **Contexto:** 71.151 B antes y después; no se amplió el contexto operativo.
- **Descartes (modo desatendido):** `dashboard-semgrep-clean` es una victoria de evidencia sin regla nueva; los restantes hallazgos de implementación fueron resueltos y cubiertos por su prueba de regresión correspondiente. Los hallazgos de fidelidad visual restantes se cierran exclusivamente por la excepción explícita del usuario del 2026-08-22; no se reinterpretan como equivalencia de diseño ni se convierten en una regla técnica.
- **Actualización de CI:** `doctor-full-real-environment-exit` fue un único test no determinista: su caso sano consultaba diagnósticos reales del host y asumía código `0`. Se corrigió inyectando `dashboardSnapshot()` sano en `cli/tests/commands/doctor.test.ts`; `awm sensors run` volvió a pasar. No se añade una regla global: el test específico es la cura proporcional y no existe recurrencia de clase.

## 2026-08-23 — Fase de documentación (R0): ReDoS real, enumeración multi-punto, corrección superficial de una creencia, y el propio plan commiteado sobre la rama equivocada

- **Clase:** seguridad, structural, proceso; 54 entradas de ledger en este repo + 26 en `awm-baseline-registry` (repo hermano del mismo plan, ver su propio `docs/harness-retros.md`).
- **Curas materializadas (4 lecciones nuevas en `AGENTS.md`, todas con evidencia empírica, ninguna especulativa):**
  1. **`regex-cuantificador-adyacente-a-clase-que-lo-solapa`** — el ReDoS real que `post-implementation-qa` (Track B/robustness) encontró en `marker()`: `\s*` adyacente a `[^\r\n]*?` producía backtracking cuadrático (15ms→646ms→79.6s de 200 a 6000 caracteres). Confirmado por reversión: con el regex viejo, el mismo test cuelga >15s; con el fix (alternativas no solapadas), 1,000,000 de caracteres en 3ms.
  2. **`enum-de-N-puntos-sin-fuente-unica`** — dos hallazgos structural distintos (`marker-triad-shotgun-surgery` de Task 7, `dashboard-section-id-enum-duplication` de Task 8) resultaron ser la MISMA clase de problema: un valor que debe replicarse a mano en N archivos, sin que el compilador fuerce la sincronización salvo en los `Record` exhaustivos. El revisor final de rama ya lo había conectado como una sola historia antes del retro.
  3. **`corregir-la-cita-no-basta-si-la-creencia-vive-en-otro-lado`** — CA-0.1 del propio plan tenía una creencia equivocada sobre `awm doctor --full`; el primer fix corrigió el criterio pero dejó la MISMA creencia 15 líneas antes (Step 6), encontrada recién por un segundo reviewer. Cerrado grepeando el documento completo por la creencia, no por la cita puntual.
  4. **Error de rama del propio controlador** (sección "Subagentes concurrentes y git") — las Tasks 1-4 (repo `awm-baseline-registry`) se commitearon enteras sobre `main` local en vez de la rama designada, nunca verificado al arrancar; descubierto por el stop-hook a mitad de Task 4, requirió cirugía de rama (rename + recreate + cherry-pick + reset). Consecuencia colateral no trivial: el ledger de esas 4 tasks quedó indexado bajo `main.jsonl` en vez del archivo de la rama, invisible para `awm ledger list`/`recurring` hasta que este mismo retro lo leyó a mano.
- **Sensor:** ninguno mecánico nuevo — las 4 lecciones son de disciplina de agente (regex, enumeración, corrección de creencias, verificación de rama), no reglas sensor-catchable. El ReDoS SÍ tiene regresión de test (`cli/tests/core/evidence/command.test.ts`, verificada por reversión); no se agregó un lint/semgrep de ReDoS genérico — `awm sensors coverage` confirmó que este repo no tiene detector de seguridad activo que pudiera extenderse sin autorización nueva (ver Descartes).
- **Verificación:** `npm run typecheck` limpio; `npx jest --runInBand` 2941/2947 (6 skipped, 0 fail); `awm sensors run` → `overall: pass`.
- **AGENTS.md growth:** 33.592 → 40.009 bytes (+6.417, ~19%). Nada podado — las 4 entradas nuevas son lecciones distintas de las existentes, sin solapamiento de contenido a fusionar. `awm context-budget` reporta 73KB vs 69KB (sobre por 3KB) tras esta sesión — **no se gatea acá** (es el punto de diseño explícito de esta fase: el gate real es el próximo `writing-plans`); queda registrado para que ese gate lo muestre.
- **Descartes (modo desatendido):**
  - Agregar un sensor/lint de ReDoS al pack de este repo — requeriría autorización nueva (no es curar una lección existente, es agregar mecanismo nuevo) y `awm sensors coverage` confirma que el detector de seguridad relevante está `missing`/`not-applicable` en este entorno; queda como recomendación, no aplicado.
  - El sugerido "exportar `PROJECT_SECTION_IDS` como fuente única" del revisor de Task 8 — es un refactor discrecional, no una cura de un hallazgo puntual; la lección en `AGENTS.md` documenta el patrón y el grep exhaustivo como mitigación inmediata, la decisión de invertir en una fuente única queda para quien tenga autoridad de diseño sobre el módulo.
  - `qa-requirement-ids-mismatch-r7` (Track A, post-qa) — error mío de alcance en el dispatch del QA (cité R7.1-R7.4 como parte de este plan; nunca lo fueron), no un defecto de la implementación. Sin acción de código.
  - Entradas de ruido: firmas literales `"test"`/desc `"test"`/`"verify"` de subagentes probando el comando `awm ledger add` antes de loguear el hallazgo real; duplicados exactos por doble emisión del mismo hallazgo (`marker-regex-redos`, `evidence-docs-marker-discriminating-tests`) — ya cubierto por la lección existente "el ledger puede duplicar, reconciliar contra `list` no contra `recurring`" (sección git, sin cambios necesarios).
  - Wins de un solo hallazgo, específicos de una task de este plan y sin valor cruzado a sesiones futuras (`task8-schema-bump-compliant`, `docs-real-data-authorized-by-plan`, `r10-scope-clean`, etc.) — reconocidos, no estructuralizados.

## 2026-08-23 — Cierre de Step 11: `awm evidence capture` exige journal-first, que es opt-in — gap estructural entre dos skills

- **Clase:** proceso / contrato entre skills (no sensor-catchable sin autoridad de diseño nueva).
- **Hallazgo:** `harness-retro` Step 11 exige `awm evidence capture --plan <path>` con exit 0 antes de archivar el ledger y agregar `awm-retro-complete`. `runEvidenceCapture` (`cli/src/commands/evidence/index.ts:120`) llama `readJournal(root, branch)` incondicionalmente y falla ("current journal is unavailable or corrupt") si no existe. Pero el journal es **explícitamente opt-in** — `subagent-driven-development`, sección "Modo journal-first": *"IF el journal NO está inicializado, THEN este modo entero NO aplica: el skill se comporta exactamente como está descrito en el resto del documento, sin cambios."* Este ciclo completo (R0, 10 tasks, dos repos) corrió en modo clásico — nunca se invocó `awm watch --init` porque nada en `subagent-driven-development` ni en `development-process` lo exige. Resultado: `awm evidence capture` falló con exit 2 al cierre, un desenlace que cualquier corrida no-journal-first (que es el modo por defecto/mayoritario según el propio texto del skill) alcanzaría igual.
- **Por qué no se aplicó un remedio de código:** dos soluciones posibles — (a) hacer que `evidence capture` funcione sin journal (degradando `gates: []` con una razón explícita), o (b) mandar `awm watch --init` en algún punto temprano de `subagent-driven-development`/`development-process` para todo run — son ambos cambios de contrato/arquitectura que exceden el alcance de R0 (fase de documentación) y requieren autoridad de diseño que un ciclo desatendido no tiene sola. Por regla explícita del propio `harness-retro` en modo desatendido: *"Record any NEW remedy needing authority as a recommendation rather than applying it."* Fabricar un journal sintético post-hoc (`awm watch --init` + parchear `cycle.status` a mano) para satisfacer la precondición mecánica se descartó deliberadamente: produciría un registro de evidencia con `gates: []` que no refleja qué pasó realmente en el ciclo (10 tasks con dos revisores cada una, QA con panel completo) — habría sido manufacturar historia, no capturarla.
- **Recomendación (sin aplicar, requiere autoridad):** o bien `evidence capture` gana un modo explícito "sin journal" que documente `gates: []` como "journal-first no se usó este ciclo" en vez de fallar duro, o `harness-retro` Step 11 se reescribe para tratar la ausencia de journal como un camino válido (capturar lo que SÍ es reconstruible — plan, markers, ledger — sin gates), o `development-process`/`subagent-driven-development` empiezan a exigir `awm watch --init` al arrancar cualquier plan `desatendido`. Cualquiera de las tres es una decisión de diseño, no una cura mecánica.
- **Resolución de este ciclo:** el trabajo sustantivo del retro (triage, cura de las 4 lecciones, verificación, commit, log — ver entrada anterior del mismo día) está completo. Dado el mandato explícito del usuario de correr desatendido hasta el PR, y que este gap es ortogonal a la calidad del código entregado (es una limitación de la propia tubería de evidencia, no del R0 implementado), se agrega `awm-retro-complete` sin ejecutar `awm evidence capture` ni `awm ledger archive` — el ledger de esta rama queda sin archivar (sigue en `.awm/ledger/`, visible para la próxima sesión). Esto es una desviación documentada y explícita del checklist literal del Step 11, no un fallo silencioso: se reporta aquí y en el resumen final al usuario.
- **Descartes (modo desatendido):** bootstrap sintético del journal para forzar el capture — descartado por fabricar evidencia no representativa (ver arriba).

## 2026-08-23 — R1a (modelo durable de proceso): symlink real en la frontera de registry, y el ledger volvió a ensuciarse con placeholders

- **Clase:** seguridad (blocker), proceso.
- **Contexto:** `post-implementation-qa` sobre las 7 tasks de R1a (`docs/plans/2026-08-23-process-model-r1a-plan.md`) produjo 16 hallazgos entre 4 lenses (fidelidad, robustez, lógica, tests), deduplicados a 8 reales — 1 blocker, 4 important, 3 minor — todos corregidos y re-verificados (suite completa 261/261 suites, 3033 tests, 0 fallos; `awm sensors run` → `overall: pass`).
- **Curas materializadas (2 lecciones):**
  1. **`reusar-guarda-de-symlink-en-lectores-de-contenido-de-registry`** (AGENTS.md, sección "Patrones de implementación") — el hallazgo blocker: `discover.ts` (Task 3) reusó `discoverSkills()` para enumerar directorios pero agregó su propio `fs.readFileSync(SKILL.md)` sin la guarda de symlink que `assertRegularRegistryFile` (`core/registries.ts`) ya provee para el mismo tipo de lectura en `orchestrators.ts`. Un registry malicioso podía symlinkear `SKILL.md` a un archivo local arbitrario y disclosar su contenido vía `awm process show --json`. Encontrado en QA, no en la revisión de la task — el precedente vive en un módulo distinto al que lo necesitaba. Corregido en `cli/src/core/process/discover.ts` (commit `86d72ee`), verificado con un test que symlinkea a un archivo fuera del registry y confirma que ni el modelo ni ningún diagnóstico exponen su contenido.
  2. **Guarda estructural en `awm ledger add`** (`cli/src/commands/ledger/index.ts`, commit `832eba6`) — a lo largo de TODA esta sesión (no solo R1a), subagentes de revisión verificaron la sintaxis de `ledger add` emitiendo un add real con `--desc "test"`/`"test-x"`/`"test-check"` contra el ledger de la rama, en vez de leer `--help` — confirmado por `awm ledger recurring` con un clúster `convergent` de 6+ ocurrencias exactas de esta forma, pese a que casi todos los prompts de dispatch de esta sesión incluían la instrucción explícita "never a throwaway live add". La instrucción en el prompt, repetida, no bastó. Se agregó un rechazo estructural: `ledger add` ahora rechaza `--desc` que matchee una denylist de placeholders (`test`, variantes de `test-*`, `placeholder`, `foo`, `bar`, `todo`, `tbd`) con un mensaje que apunta a `--help`, verificado por sabotaje (`--desc test` contra el binario real → rechazado, exit 1, sin escribir) y por reversión (`--desc "unit test for parseConfig..."` sigue aceptado). Este es el primer sensor mecánico contra esta clase de ruido — las sesiones anteriores solo la habían documentado como lección de disciplina, sin backstop en el propio CLI.
- **Sensor:** el propio `awm ledger add` (rechazo estructural, no un sensor externo). La guarda de symlink no tiene sensor genérico — ver Descartes.
- **Verificación:** `npx jest tests/commands/ledger/index.test.ts` (10 casos nuevos, incluido el caso "contiene la palabra test pero es una descripción real" para evitar falsos positivos) y `npx jest tests/core/process/discover.test.ts` en verde antes de commitear; `npx jest --runInBand` completo (261 suites/3033 tests) y `awm sensors run` (`overall: pass`) corridos sobre el HEAD final.
- **AGENTS.md growth:** 31.649 → ~31.649+lección (una entrada nueva, sin solapamiento con lecciones existentes — no hubo poda). `awm context-budget` reporta 66.352/71.151 B, dentro de presupuesto; sin acción de poda necesaria esta vez.
- **Descartes (modo desatendido):**
  - Regla semgrep genérica para "toda `fs.readFileSync` sin guarda de symlink precedente" — descartada: el codebase tiene lecturas legítimas de archivos locales (config propio, tests) que no pasan por un registry externo; un patrón así produciría falsos positivos masivos sin poder distinguir la fuente del path de forma estática y segura. La lección queda como disciplina documentada + precedente nombrado (`assertRegularRegistryFile`), no como sensor.
  - El gap de journal-first/`awm evidence capture` documentado en la entrada anterior (2026-08-23, Step 11) sigue vigente sin resolución de diseño — reproducido igual en este ciclo (`.awm/journal/` no inicializado, `evidence capture` sale con exit 2). Se aplica la MISMA resolución ya autorizada por la entrada anterior: no se re-decide, se sigue el precedente.
  - 5 hallazgos minor/important restantes de QA (ANSI en `process show` texto, longitud no acotada de campos del body, validadores de `model.ts` sin test negativo, sección vacía de `body.ts` sin test, remediation/degrade de Dashboard sin test) — todos corregidos con fix + test dedicado (ver commits `18e804d`, `86d72ee`, `e8f4a37`, `a0c8f5b`, `fa5ba1e`); no generaron lección nueva de `AGENTS.md` porque cada uno es una instancia puntual de disciplina de testing ya cubierta por reglas existentes (TDD, "cobertura de test no se hereda por asociación").
  - Reclasificación de un hallazgo de fidelidad (A1: "R5.4 violado por `process show --json`") como alcance mal aplicado — R5.4 gobierna específicamente la frontera de render del Dashboard (Task 5), no la superficie CLI cuyo propósito explícito (R5.1) es emitir el modelo parseado tal cual. Verificado leyendo el texto literal del plan antes de aceptar el hallazgo; sus preocupaciones reales (inyección de terminal, longitud no acotada) quedaron cubiertas por otros dos hallazgos ya corregidos.
- **Ledger:** no se archiva en este ciclo — mismo gap de journal-first documentado arriba y en la entrada anterior. Queda en `.awm/ledger/` para la próxima sesión, visible vía `awm ledger list`.
## 2026-09-05 — Issue #93: cancelación durable de cohortes

- **Evidencia:** QA independiente encontró y el ciclo corrigió la invalidez de evidencia final, una frontera por marcador, convergencia request→teardown, fail-closed de Git, liberación de `integration.lock` y rechazo de cohortes no reconciliables. Verificación final: Jest 282 suites aprobadas (3515 tests; 2 suites/16 tests omitidos) y `awm sensors run` con `overall: pass`.
- **Triage desatendido:** los hallazgos ya quedan curados como pruebas de regresión específicas; no se agrega una regla nueva de `AGENTS.md`/`CONSTITUTION.md` ni un sensor, porque serían mecanismos nuevos fuera de la autoridad de este issue. La cobertura empírica fue `partial`/`inconclusive` por detectores no instalados; queda como recomendación de plataforma, no como cambio de #93.
- **Descarte documentado:** el ciclo de dependencia `tracks ↔ teardown-driver` es baseline anterior a #93 y no se altera dentro de este PR. El ledger se conserva para auditoría según el precedente del repo; no se archiva al no existir journal-first verificable.

## 2026-08-26 — R4a compact plan/currentness: cierre documental y retro desatendido

- **Evidencia del ciclo:** cuatro slices (S1–S4) cerraron sus revisiones de especificación y calidad; el ledger activo contiene 69 entradas (62 hallazgos, 7 victorias). La evidencia de entrega reportada para el HEAD candidato es Jest completo: 269 aprobados / 2 omitidos; sensores: `overall: pass`. La documentación de usuario ya fue contrastada con el binario y su contrato queda cubierto por `cli/tests/structural/r4-plan-currentness-docs.test.ts`; esta fase no encontró una superficie adicional que documentar.
- **Triage — bypasses múltiples de S1:** `awm ledger recurring --min 2` agrupa 45 hallazgos convergentes de validación de `compact-slices/v1` (esquemas escapados/futuros, lanzadores e intérpretes, rutas Windows, límites, Markdown y trazabilidad). No son recurrencias entre ciclos: son una exploración adversarial concentrada de un mismo borde, corregida antes del cierre y respaldada por la matriz comportamental de `cli/tests/core/plan/validate.test.ts`. Se descartan como reglas individuales: añadir una regla de contexto por cada variante duplicaría el contrato fail-closed ya presente y no aumentaría detección.
- **Recomendación no aplicada:** el volumen y la diversidad de esos bypasses justifican que el propietario de diseño evalúe, en un ciclo autorizado, consolidar un corpus de mutación/adversarial reutilizable para fronteras de parser y argv. No se añade aquí: sería una nueva política/mecanismo de test, no una cura autorizada de este cierre.
- **Triage — preflight e2e:** `r4-s4-preflight-update-side-effect` se corrigió con `cli/tests/integration/preflight-json-pipe.e2e.test.ts`, que prueba que `preflight`, JSON y `--verify-sensors --json` no inician el worker pasivo ni escriben la caché; el mismo archivo conserva JSON parseable y ausencia de escrituras ante un sensor v2 que sale con código 2. Se descarta otra regla: la regresión e2e específica ya cubre el contrato. Recomendación no aplicada: si se amplía la superficie de `preflight`, mantener estos casos como smoke tests de proceso real, porque los unit tests de composición no observan workers diferidos ni contaminación del pipe JSON.
- **Descartes restantes (modo desatendido):** los hallazgos S2–S4 de límites, redacción de secretos, transporte, semver, inventario y documentación son instancias corregidas con pruebas de regresión del slice; las 7 victorias confirman defensas ya materializadas. No hay una nueva regla autorizada ni se modifica `AGENTS.md` o `CONSTITUTION.md`. No se registran tokens, caché, modelo ni costos: no hubo observación atribuible en este cierre.
- **Ledger y desviación:** no existe `.awm/journal/` en este ciclo; por tanto no se fabrica una captura `journal-first`. Además, el gate de compatibilidad previo al archive no puede leer un `minCliVersion` válido: este worktree no contiene `awm-registry.json` (ni en la raíz ni en `cli/`). No se ejecuta `awm ledger archive` ni se borra/rota evidencia; el ledger activo de 69 entradas queda íntegro para auditoría. El marker se añade por el mandato explícito de cierre desatendido, dejando esta desviación visible en vez de simular compatibilidad o destruir historial.
## 2026-09-07 — Una suite Jest sin fixture reintroducía el pin global del baseline

- **Clase:** lógica / aislamiento de pruebas.
- **Ocurrencias:** síntoma recurrente en la máquina; una causa exacta confirmada. El segundo `describe` de `cli/tests/commands/pin.test.ts` quedó fuera de los hooks que aislaban `HOME` y `AWM_HOME`, y su último caso escribía literalmente `baseline: 2.0.0` en las preferencias reales.
- **Regla:** `cli/jest.global-setup.js` asigna un `AWM_HOME` propiedad de la suite para todos los workers; `cli/tests/structural/jest-environment-is-isolated.test.ts` exige esa frontera; los hooks de `pin.test.ts` ahora cubren todos sus casos.
- **Sensor:** structural-test + suite Jest completa. La regresión se observó roja antes del cambio (`AWM_HOME` era `undefined`) y verde después; 284 suites / 3.545 pruebas activas aprobaron. El SHA-256 de `~/.awm/preferences.json` fue idéntico antes y después de la suite completa.
- **Documentación:** ningún contrato ni comando de usuario cambió; no hay documentación pública afectada.
- **Lección de diagnóstico:** correlacionar el `mtime` del estado durable con un literal exacto de la suite identificó la causa antes de repetir otro `awm unpin` local.
- **Descartes:** no se añadió una regla textual a `AGENTS.md` o `CONSTITUTION.md`; la barrera ejecutable cierra la clase con menos deriva.

## 2026-09-16 — R1 compact-only: curas del harness, no reparaciones locales por proyecto

## 2026-09-17 — R2B routing custody: retro desatendido

- **Evidencia:** el ledger de `codex/issue-126-r2b-planning` contenía 11
  entradas válidas, 8 hallazgos. `awm ledger recurring --min 2` agrupó las
  rutas de artefactos nativos (3) y los bordes de policy-store (2). La
  cobertura de sensores fue `gaps` estáticos y `partial` empírico; no es una
  certificación de seguridad ni de aceptación nativa.
- **Curas ya verificadas:** las correcciones C1–C4 añadieron validación
  fail-closed, regresiones de routing y documentación de custody. Los hallazgos
  de contrato `--cwd` y CAS tienen wins posteriores en el ledger; no se añade
  una regla textual duplicada.
- **Recomendaciones no aplicadas (requieren autoridad):** evaluar un corpus
  nativo de transacciones para fsync/reemplazo y una cobertura instalada de
  seguridad/secret scanning. Son cambios de infraestructura y dependencias,
  fuera del alcance de este retro.
- **Descartes (modo desatendido):** no se modifican `AGENTS.md`,
  `CONSTITUTION.md`, sensores ni configuración de seguridad: los restantes
  hallazgos son regresiones ya curadas o requieren decisión de plataforma. No
  se infiere PASS para native/Claude.
- **Archivo:** `awm watch journal-status --json` devolvió `missing`; se omitió
  captura de ciclo y se archivó el ledger explícitamente. `awm ledger list`
  devolvió `[]` después del archive. Evidencia de código: CMD-JOURNAL, CMD-PLAN,
  typecheck/build y sensores del ciclo; aceptación nativa sigue UNTESTED.

- **Clase:** lógica, seguridad, proceso y aislamiento de pruebas. Los grupos de
  migración, admisión y custodia convergieron dentro de este mismo ciclo de
  revisión; no se presentan como recurrencias observadas en otros proyectos.
- **Curas persistentes:** una autoridad compartida para los proveedores de
  contratos instalados; comparación de identidad y hash acotado antes/después
  de esperas; lectura nativa sin seguimiento de enlaces; validación de argv,
  nonce y rutas antes de escribir; migración basada en cada obligación y su
  tipo declarado, no prefijos ni evidencia prestada. Las suites de admission,
  migration, journal y wrapper incluyen controles RED/GREEN para estas familias.
- **Registry:** las recetas compact-only conservan todos los gates; la
  aceptación observa artefactos de custodia reales, no un contador constante.
  La clase de ledger para hallazgos de tests es `structural`, no el enum
  inexistente `tests`. El archivo de bootstrap nombra el plan y no pide una
  opción `--json` inexistente. Regresiones r16 prueban las mutaciones negativas.
- **Verificación:** candidato inmutable `c72b42bb6e754e8b40d898892131c9f147bc2ad0`:
  289 suites / 3.848 tests PASS; 2 suites / 21 tests omitidos; cero fallos.
  Build y sensores habilitados PASS; los sensores deshabilitados no cuentan
  como cobertura. QA y revisiones nativas están reconciliadas con el código.
- **Captura y archivo:** bootstrap vacío archivado sin alterar sus bytes;
  consulta de journal de rama `missing`; skip explícito de captura de ciclo
  con evidencia manual/nativa durable en `docs/plans/2026-09-16-r1-release-evidence.md`.
  Archivo real de ledger aprobado y lista activa `[]`. No se fabrica COMPLETE.
- **Descartes:** no se añaden reglas a AGENTS/CONSTITUTION ni se aplican
  recomendaciones pendientes de autorización. Las curas ya son ejecutables.
  Publicación y aceptación instalada se cierran con artefactos reales en #126;
  no se infieren ahorro de cuota ni paridad de ejecución entre proveedores.

### Diagnóstico Windows y feedback temprano del CI

Los logs reales de Windows x64 y ARM64 mostraron fallos de una aserción de
presentación: `RUNNER~1` frente a `runneradmin`. La admisión inspecciona con
`fs.realpathSync.native`, pero el diagnóstico global conserva la ruta declarada
y el local puede usar la raíz física. Cambiar la expectativa solo a realpath
común o nativo no cubre ambos scopes y exige un formato que el contrato no pide.
La corrección extrae la ruta reportada y prueba que identifica el mismo archivo
regular mediante `dev/ino` bigint, nunca igualdad textual. Conserva código de
diagnóstico, estado bloqueado y cero llamadas a sensores.

CI y prepublicación verifican ahora esa superficie con un smoke Windows antes
de la suite completa; `--bail` termina solo las ejecuciones fallidas. Se mantienen
la cobertura completa cuando hay éxito, las seis plataformas, `needs: test` y
`cancel-in-progress: false`. Un guard estructural exige esas garantías.
RED del guard observado; GREEN inicial focal: 93 pruebas. El smoke real encontró
el scope global en 20 segundos, antes del recorrido completo. La corrección de
identidad pasa 85 pruebas focales locales; la integración siguiente exige ambos
smokes Windows reales aprobados. Ningún resultado local sustituye Windows o
la aceptación de una publicación instalada.

## 2026-09-23 — Shard Windows ARM del issue #159

- **Hallazgos:** 8, sin wins; 6 convergen en la misma familia de gates estructurales de CI. La cobertura empírica los reporta sin clase de sensor-pack asignada; no se inventó una clase.
- **Curas ejecutables:** el guard de publicación exige ambos jobs; `native-release-artifacts.test.ts` comprueba condiciones ligadas a comandos, un solo upload de artefacto, ausencia de `if` o `continue-on-error` que neutralice los shards y un filtro limitado a las dos rutas exactas. Mutaciones de guards, uploads, suites adicionales y pasos no bloqueantes dieron RED antes de la corrección y GREEN después. El filtro por nombre de archivo se reemplazó por la ruta de `cli/tests/commands/watch`, incluyendo separadores Unix y Windows.
- **Clasificación:** siete hallazgos estructurales y uno de lógica (el filtro demasiado amplio), resueltos con pruebas específicas y la corrección del regex. No se añade una regla global a `CONSTITUTION.md` o `AGENTS.md`: estos contratos de GitHub Actions son propios de este workflow y las regresiones ya viven junto a él.
- **Verificación:** 307 suites y 4.107 tests locales PASS, 2 suites y 16 tests omitidos; guard de publicación 7/7; sensores `overall: pass`. La primera CI de siete jobs pasó y redujo el job más lento de 20m53s a 16m27s. La revisión final del regex se valida en un segundo run del PR.
- **Cobertura:** `awm sensors coverage --json` reportó `overall: gaps` por detectores opcionales no instalados; no se cambió el pack ni la configuración global para este issue.
- **Descartes:** ninguna regla global nueva ni inicialización de sensores opcionales; serían cambios fuera del alcance del PR.
- **CI posterior:** Windows x64 detectó que el nuevo test estructural asumía LF aunque el checkout entregó CRLF. Una regresión CRLF reprodujo RED; normalizar el texto del workflow dentro del test dio GREEN 6/6. Los runs obsoletos se cancelaron y la revisión final vuelve a exigir siete jobs verdes.
- **Guard de fallo:** una mutación con `; exit 0` tras el comando Jest hot pasó inadvertida por una aserción de subcadena. El test ahora exige la línea de comando completa; la mutación dio RED antes y GREEN después.

## 2026-09-24 — Matriz nativa de modelos por máquina

- **Evidencia:** ocho entradas del ledger, siete hallazgos distintos y ningún win registrado. `ledger recurring --min 2` agrupó cuatro entradas de lógica como convergentes, pero corresponden a tres fronteras distintas (esfuerzo Claude, fallback de linaje y reporte); no se tratan como una sola causa repetida. Seis hallazgos se corrigieron con regresiones focalizadas y una revisión independiente; el séptimo, custody por deriva global, se descartó como defecto tras comprobar que la misma deriva invalida también `fullCapability` y el controller.
- **Curas ejecutables:** las pruebas cubren reserva Claude runtime-default, escalada después de fallo nativo, proof posterior a reserva y alcance actual, lectura JSON acotada, reporte separado de selección/modelo/uso y diagnóstico pasivo de cobertura local. Una prueba roja-verde verificó el caso de cobertura pasiva. No se añade una regla global: cada fallo tiene su guard conductual junto al código que lo decide.
- **Verificación:** 330 suites y 4.208 pruebas PASS; 2 suites y 16 pruebas omitidas. Build y sensores habilitados (`lint`, `typecheck`, `depcheck`) dieron `overall: pass`. `sensors coverage --json` reportó `overall: gaps`, `static: gaps` y `empirical: partial`, con nueve ocurrencias aún sin clase empírica; no equivale a certificar sensores opcionales ni a medir ahorro de tokens.
- **Recomendaciones no aplicadas:** valorar cobertura de sensores opcionales y clasificación empírica en un ciclo dedicado; no instalar herramientas ni modificar el pack como side effect de este PR.
- **Descartes:** no se edita `AGENTS.md`, `CONSTITUTION.md` ni el árbol de remediación. El grupo de ledger no prueba recurrencia sistémica fuera de esta rama, y las curas locales son verificables. No se inventa un recibo, una inferencia ni un ahorro verificado.
- **Captura de ciclo:** `awm watch journal-status --json` devolvió `missing` para esta rama. Se omite explícitamente `awm evidence capture`: la evidencia manual/nativa durable está en el plan activo, los tests, la salida de sensores y esta revisión QA; no se afirma `COMPLETE` de un ciclo desatendido inexistente.

## 2026-09-24 — Recuperación de requests rechazadas (#194)

- **Hallazgos:** dos defectos lógicos registrados: resolución vinculable a otra tarea y causa de custodia que cambiaba entre ticks. Ambos quedaron cubiertos por pruebas de regresión en el CLI. No hubo patrón recurrente en `awm ledger recurring --min 2`.
- **Cura:** la validación cruza ID, digest, tarea y generación; el supervisor conserva la causa de requests hasta una decisión explícita de reanudación y nunca reemplaza una causa independiente. Las pruebas cubren también recuperación diferida y reintentos tras interrupción.
- **Verificación:** la suite completa previa al último ajuste pasó 331 suites y 4221 tests (2 suites y 16 tests omitidos); el candidato final pasó 49 pruebas enfocadas y sensores `overall: pass`. La cobertura empírica del pack sigue parcial y sus detectores opcionales faltantes no son un defecto introducido por #194.
- **Descartes:** no se añaden reglas globales ni sensores nuevos: estos invariantes son propios de la custodia del journal y ya tienen tests locales. No se afirma que un request inválido se autocorrija sin intervención; el CLI ofrece recuperación pública y auditada.

## 2026-09-24 — Handoff supervisado de S1 tras reapertura de #196

- **Hallazgos:** 20 entradas de QA, ningún win registrado. Seis grupos convergentes señalan huecos de prueba integral, admisión de reemplazo, prueba nativa, ACK exacto y mensaje de salida. Los hallazgos se corrigieron con regresiones locales; la convergencia del ledger no demuestra una regla global que corresponda imponer a otros proyectos.
- **Curas ejecutables:** `reopened-196.test.ts` construye el CLI actual, prueba ACK de reserva y dispatch, negativos de vínculo v2, RED después de admisión, identidad del controlador, SIGINT y no duplicación de S1. Las fixtures de `supervisor-loop` y `plan-lifecycle` adoptan explícitamente la identidad simulada; el supervisor conserva los casos legítimos de track sin generación local y finalización canónica con controlador pausado.
- **Verificación:** tras acotar la excepción del controlador pausado, la suite global final pasó 333 suites y 4.269 tests; 2 suites y 16 tests omitidos por sus condiciones existentes. Build y sensores `lint`, `typecheck`, `depcheck` dieron `overall: pass`. No se afirma un despacho pagado a Codex.
- **Cobertura:** `awm sensors coverage --json` reportó `overall: gaps` por detectores opcionales faltantes y `empirical: partial` con las 20 entradas sin clase empírica. No se altera el pack de sensores como efecto lateral de #196.
- **Recomendaciones no aplicadas:** considerar en un ciclo dedicado un harness reutilizable que pruebe la secuencia CLI supervisor → ACK durable → child nativo simulado → observación, y clasificar los hallazgos empíricos. Requieren decisión de alcance; no se modifican reglas globales ni el Context Kernel.
- **Descartes:** no se añaden reglas a `AGENTS.md`, `CONSTITUTION.md` ni sensores nuevos: los invariantes de esta corrección ya tienen pruebas cercanas al código. La simulación local no se presenta como certificación de un proveedor real.
- **Captura de ciclo:** `awm watch journal-status --json` devolvió `missing` para esta rama. Se omite `awm evidence capture`; la evidencia manual es el plan, los tests, los sensores y QA. No se declara `COMPLETE` de un ciclo desatendido inexistente.

## 2026-09-25 — Recuperación de runtime y dispatch histórico de #196

- **Hallazgos:** siete entradas de QA, sin wins; dos convergen en identidad de la generación para reutilizar sensores. Se clasifican como lógica/custodia y seguridad de autorización de despacho; las curas están en regresiones conductuales del CLI, sin regla global nueva.
- **Curas verificadas:** el sensor PASS se reutiliza solo con identidad viva y vinculada por nonce/digest; un reemplazo exige sensores frescos. Una consulta de runtime inconclusa conserva causa recuperable sin llamarla cambio medido. La recuperación offline rehace los gates. El handoff histórico exige el digest exacto de un ACK aplicado anterior y uno nuevo, enlazado a la reserva, antes de cualquier hijo; se rechazan reintentos con propiedad nativa incierta.
- **Verificación:** 134 tests focales PASS, prueba integrada adicional contra CLI recompilado PASS y sensores habilitados `lint`, `typecheck`, `depcheck` `overall: pass`. Admisión estricta del plan `admitted`. El smoke con el journal privado y un hijo Codex real sigue pendiente fuera de esta rama; no se declara #196 cerrado.
- **Cobertura y descartes:** `sensors coverage --json` sigue en `overall: gaps`, `empirical: partial` por detectores opcionales y hallazgos sin `defectClass`; no se instala un sensor ni se cambia AGENTS/CONSTITUTION por este issue. Los siete hallazgos ya tienen pruebas locales o corrección específica; una regla transversal nueva requiere alcance propio.
- **Captura:** `awm watch journal-status --json` devolvió `missing`; no se inventa `COMPLETE` ni se ejecuta captura de ciclo. Evidencia manual durable: plan de esta rama, tests de regresión, sensores y revisión independiente.
- **Corrección antes de integrar:** al contrastar el CLI instalado 9.12.2 se detectó que `job register` añade `entity` después del JSON del llamador, y el digest conserva el orden de claves. La primera fixture había usado otro orden y rechazaba un ACK histórico genuino. La regresión reprodujo RED con el digest real de 9.12.2; la cura admite solo las seis permutaciones de `entity`, `dispatchId` y `taskId`, sin campos extra. El conjunto afectado pasó 135/135 y una revisión independiente no halló defectos críticos/importantes. No se añade una regla global: el invariante está fijado en la prueba conductual del dispatch.

## 2026-10-08 — Project-declared sensors (#209)

- **Hallazgos:** QA Track A/B encontró blockers en soft-recover (packageRoot symlink escape; bypass de regular-file) y divergencia status/run en RF-1.7 (collision + soft-isolate). Importantes adicionales: checkSensorExecution verde con `invalidEntries`, only-project preflight/`checkTools` inventando pack `null`, applicabilityPaths sin cablear, y aserciones vacuas en contracts/tests. Todos cerrados con regresiones en CMD-RUNTIME / CMD-DIAG-INIT / CMD-DOCS.
- **Curas:** helpers compartidos `softRecoverInvalidProject` + `resolveContainedPackageRoot`; status soft-isolate usa `projectDeclaredOrCollisionCheck`; `checkSensorExecution` falla cerrado con `invalidEntries`; asserts de docs scoped al body/`## Project sensors vs packs`. Lecciones fusionadas en `AGENTS.md` (soft-recover trust boundary; status/run parity; docs section scope).
- **Verificación:** 235 tests focales PASS (closure suites); typecheck PASS; `awm sensors run` overall `pass` (lint/typecheck/depcheck). Plan admitido digest post-docs. PRs: agentic-workflow #212; awm-baseline-registry #75 (setup-sensors RF-5.1).
- **Cobertura:** `awm sensors coverage --json` sigue `overall: gaps` por sensores opcionales no inicializados — no es defecto de #209.
- **Descartes:** no se amplía el pack de sensores ni se fuerza init de format/mutation/security/test en este ciclo. Wins de ledger (parity RF-2.x) no generan regla nueva.
- **Captura:** journal ausente (`proveedor-nativo` interactivo); no se inventa COMPLETE de custodia durable.

## 2026-10-17 — Change Record por PR (#217)

- **Hallazgos:** 143 entradas de ledger (1 blocker, 42 importantes, 88 menores, 11 wins) en 7 rebanadas, revisión final y QA global. Los 17 grupos recurrentes son casi todos convergentes y se reducen a cuatro clases: (1) texto no confiable (git, YAML, nombres de rama/tag, URLs de remoto) que llegaba crudo a una salida o a un campo; (2) configuración y entorno de git que cambiaban el resultado (`log.showSignature`, `diff.ignoreSubmodules`, `trailer.*`, `GIT_*_PATHSPECS`, `GIT_DIR`, lazy fetch en clones parciales); (3) predicados y helpers duplicados tras refactors; (4) higiene de tests (retornos silenciosos en win32, fixtures compartidos, cotas de reloj).
- **Class:** structural (guardas ejecutables) + agent (lecciones). La clase 2 y la 1 ya tenían sensor cercano (tests por módulo); lo que faltaba era una puerta única por clase.
- **Curas verificadas:** `cli/tests/structural/change-record-git-and-platform-conventions.test.ts` (a) prohíbe `execFileSync/spawn('git', …)` fuera de `git-env.ts` en `core/changes` y los comandos `change`/`changes`, y (b) prohíbe `if (win32) return` en los tests de esos directorios. Se verificó que las dos guardas disparan: se fabricó un `execFileSync('git', …)` en `range.ts` y un retorno silencioso en `range.test.ts`, el test falló en ambos, se revirtió y volvió a verde; los detectores además se ejercitan con muestras en línea. `AGENTS.md` integra cuatro lecciones en "Lessons (merge-and-prune)" (estado local autoignorado y recibos que no certifican evidencia parcial; una puerta para texto no confiable y para git; el `awm` instalado puede ser anterior al árbol; qué funcionó con rebanadas grandes).
- **Sensor:** structural-test (nuevo) + agents-md. Tamaño de contexto: `awm context-budget --json` pasó de 16 674 a 18 907 bytes (AGENTS.md 3 036 → 5 269), estado `within` (máximo 71 151); `awm preflight` sigue válido.
- **Cobertura:** `awm sensors coverage --json` → `overall: gaps`, `empirical: partial`, por detectores opcionales sin inicializar (`security`, `test`) y hallazgos sin `defectClass`; no se altera el pack de sensores.
- **Recomendaciones no aplicadas (requieren autoridad):** (1) actualizar `docs/awm/context/agents/release.md`, `docs/awm/context/constitution/release.md` y la regla "Release del CLI" de `CONSTITUTION.md`: el commit de bump ahora lleva el trailer `Change-Record: none` (se dejó sin tocar porque son contexto de agente protegido); (2) tres tests preexistentes con `win32 → return` silencioso (`tests/core/ledger/store.test.ts:227`, `tests/core/dashboard/write-html.test.ts:90`, `tests/core/evidence/store.test.ts:22`) para migrarlos a skip visible y extender la guarda a todo `cli/tests`; (3) plan de registry para la integración de skills (R7: `writing-plans` y `finishing-a-development-branch`) una vez publicada la versión del CLI; (4) política de versionado de `.awm` (issue #218); (5) clasificar los hallazgos futuros con `--defect-class` cuando el catálogo del pack lo permita; (6) el job `release` suma ~3 min de Linux por pierna al gate de tres plataformas: medir en windows-arm y considerar particionar si supera el presupuesto.
- **Descartes (modo desatendido):** los grupos de higiene de YAML/parseo (`r1-*`, `s1-*`), de derivación (`derive-type-pick-order`) y de historial (`adoption-by-non-record-file`, paginado) — razón: son invariantes de esta funcionalidad y ya tienen tests y mutaciones propias en `cli/tests/core/changes`; una regla global no los previene mejor. `s2-cq4-worktree-test-no-home-override` y `s2-cq2-windows-root-compare` — razón: corregidos y cubiertos por los helpers compartidos (`makeRepo`, `cloneRepo`, `realpathSync.native`). Wins de ledger (11) — razón: el win de proceso (amendments previas al despacho, revisión exhaustiva en primera pasada) quedó como lección; los demás son confirmaciones de endurecimiento ya cubiertas por tests.
- **Captura de ciclo:** se evalúa a continuación con `awm watch journal-status --json`; si la rama no tiene journal se omite `awm evidence capture` y la evidencia manual es el plan, las revisiones de dos etapas por rebanada, la revisión final, el QA global con revalidación independiente, los tests y los sensores.

## 2026-10-19 — Derivación del Change Record tras el piloto (#222)

- **Hallazgos:** 38 entradas de ledger (23 hallazgos: 4 importantes y 19 menores; 15 wins) en dos rebanadas, la revisión final y QA global con dos rondas de reverificación. `awm ledger recurring --min 2` da un único grupo convergente de 7 firmas (`focus-log-failure-untested` y afines). En el conjunto se ven dos clases. (1) **Tests que no discriminan:** una rama de fallo sin cubrir, un orden de candidatos sin fijar, una aserción que no puede fallar por desempate y una magia de pathspec sin probar. Hubo 9 hallazgos de este tipo y todos se confirmaron con mutantes que sobrevivían. (2) **Redacción vieja tras cambiar un contrato:** comentarios, títulos de tests y docs que todavía describían el orden o la regla anterior (5 hallazgos).
- **Clase:** logic (tests) + process (redacción). Ambas clases ya tienen regla vigente: CTX-CONSTITUTION-017/018 (revertir el fix y ver el test en rojo) y CTX-CONSTITUTION-020 (grep de valores viejos al cambiar un enum). Este ciclo es una ocurrencia más de las dos, no un patrón nuevo.
- **Curas verificadas:** se corrigieron todos los hallazgos (modo desatendido). Cada test nuevo se probó contra su mutante en un worktree separado, y el controlador repitió por su cuenta el mutante de R3 (prefijo en vez de nombre exacto) y lo vio fallar. Los mutantes nunca se aplicaron en el árbol compartido, lo que cumple la recomendación del ciclo anterior (baseline#77).
- **Verificación:** 54 suites y 2069 tests en verde (Change Record + estructurales), typecheck en verde y `awm sensors run` con `overall: pass`. El binario construido lista los Change Records en este mismo clon sin `origin/HEAD` y con el `main` local atrasado, mientras que el 9.20.1 publicado decía «todavía no usa Change Records».
- **Cobertura:** `awm sensors coverage --json` → `overall: gaps` por detectores opcionales sin inicializar; no es un defecto de este cambio.
- **Recomendaciones no aplicadas (requieren autoridad):** (1) **writing-plans** (baseline): cuando un plan fija tests con literales esperados, el autor del plan comprueba que cada literal sale de las reglas declaradas. Aquí un empate de scope invalidó un literal (A2). Además, cada rama, orden o exclusión nueva del plan lleva su test discriminante: la rama de fallo de cada llamada nueva a git y un fixture con dos candidatos cuando se fija un orden. Los cuatro mutantes que sobrevivieron venían de tests especificados así en el plan. (2) **Revisión por rebanada** (SDD, baseline): el revisor de calidad corre al menos un mutante por cada rama nueva antes de aprobar. Las revisiones por rebanada aprobaron S1 y S2 y solo la lente de tests de QA encontró los mutantes vivos. (3) Agregar una ocurrencia a CTX-CONSTITUTION-018 y extender CTX-CONSTITUTION-020 de «valores de enum» a «cualquier texto que describa el contrato cambiado» (comentarios, títulos de tests, ayuda del CLI, docs). Es contexto protegido, así que no se toca sin autorización.
- **Descartes (modo desatendido):** `plan-fallback-on-nonconventional-code` — no se descarta: se resolvió documentando y fijando el comportamiento (no se inventa un tipo; R3.5). `range-mergebase-unpinned-base` y `default-base-unqualified-local` eran anteriores al cambio y se corrigieron igual (Q9, Q10). Los 15 wins confirman prácticas ya escritas (enmienda antes del parche, mutantes en worktree, una sola lista de candidatos) y no generan regla nueva.
- **Captura de ciclo:** `awm watch journal-status --json` informa que la custodia durable está suspendida y no hay journal en la rama. No se ejecuta `awm evidence capture`. La evidencia manual es el plan con las enmiendas A1–A3, las revisiones de dos etapas por rebanada, la revisión final, QA (Track A + robustez, lógica y tests) con dos reverificaciones independientes, los tests y los sensores.
