---
schema: awm.change-record/v1
id: 2026-12-29-codex-long-threads
title: Recuperar dictámenes de Codex en conversaciones extensas
summary_short: AWM lee los hilos de Codex por fragmentos, conserva los campos de acreditación y distingue los límites de lectura de la falta de canal nativo.
type: fix
scope: codex
semver: patch
breaking: false
modules:
  - cli
  - cli/src/core
  - cli/tests/core
  - docs
  - docs/awm/audit
links:
  issue: https://github.com/Kodria/agentic-workflow/issues/260
verification:
  commit: ffec94ac3ed5bfe3d8fbc5af2cd0ead251610683
  overall: pass
  sensors:
    depcheck: pass
    lint: pass
    typecheck: pass
  receipt_digest: sha256:a366797655edfb7905f02bcad16a1b6c4473ed2859771bfd7f64cdd0932974fb
manual_validation:
  - step: Con el CLI publicado en Codex Desktop, recuperar las dos reservas independientes de una conversación de más de 32 MiB.
    expected: Cada respuesta original válida queda acreditada con nivel local-bound y permite sellar QA sin repetir revisiones.
risks:
  - El servidor de Codex puede cargar el historial completo. Una respuesta que exceda los recursos del lector queda sin acreditar.
  - 'AWM: review outcome declared by the controller. Native reviewer provenance was not verified.'
rollback: Tras finalizar los ciclos abiertos, volver al CLI 9.26.0 con baseline 4.16.1. Esa versión conserva el límite anterior.
---

## Qué se hizo

El lector de dictámenes procesa el JSON de App Server de forma incremental. Examina el final del hilo antes de aceptar el vínculo y conserva las comprobaciones de identidad, turno y resultado. Una respuesta incompleta o demasiado grande bloquea la declaración.

## Qué se probó

Con respuestas controladas se recuperó el dictamen original en hilos de 1, 64 y 128 MiB. Se rechazaron conflictos al final del hilo, JSON dañado y excesos de recursos. Pasaron las pruebas de compatibilidad de Claude y de cierre, además de los tres sensores en serie. En Cloud, dos revisores reales aprobaron la corrección con procedencia declarada.

## Qué falta validar

Confirmar la recuperación nativa y el cierre con el CLI publicado en la conversación larga de Codex Desktop en macOS. La medición local del lector excluye al proceso servidor.

## Riesgos y rollback

Se conserva el límite de tiempo y se acotan bytes y datos retenidos. Si aparece una regresión, terminar las corridas abiertas y volver a 9.26.0 mientras se investiga.
