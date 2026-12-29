---
schema: awm.change-record/v1
id: 2026-12-29-codex-dispatch-recovery
title: Revisiones de QA con captura nativa opcional y procedencia visible
summary_short: El CLI recupera encargos Codex y admite respuestas originales declaradas cuando falta el canal nativo. Cada revisión sigue siendo obligatoria y el registro expone el nivel de garantía.
type: feat
scope: cli
semver: minor
breaking: false
modules:
  - cli/src/commands
  - cli/src/core
  - cli/tests/commands
  - cli/tests/core
  - docs
  - docs/awm/audit
  - docs/plans
links:
  plan: docs/plans/2026-12-29-codex-dispatch-plan.md
  issue: https://github.com/Kodria/agentic-workflow/issues/260
verification:
  commit: 2e73d086528a48d5dabb44cab9e6c0e430e786f6
  overall: pass
  sensors:
    depcheck: pass
    lint: pass
    typecheck: pass
  receipt_digest: sha256:5de2153c7c3dfe869eba6e028f3a0ed3c6b0c7aa75fcede249ef80fccfb2b73b
manual_validation:
  - step: Con dos revisores y respuestas idénticas, consultar el dictamen del primero.
    expected: Solo cuenta la respuesta del hijo vinculado a la reserva.
  - step: Consultar un encargo sin vínculo y comprobar el nivel del cierre.
    expected: No se emite recibo nativo. Si el canal no existe, solo una respuesta declarada válida puede contar con aviso explícito.
risks:
  - Una declaración depende de la fidelidad del controlador al comunicar el resultado.
  - 'AWM: review outcome declared by the controller. Native reviewer provenance was not verified.'
rollback: Revertir la entrega del registry y después la del CLI. Terminar los ciclos abiertos antes de cambiar de versión.
---

## Qué se hizo

Se recupera el vínculo de Codex V2, se distingue una revisión pendiente de un canal indisponible y se permite registrar el resultado del revisor ya ejecutado. La revisión gestionada es opcional. Un dictamen declarado no genera un recibo nativo.

## Qué se probó

Pasaron las regresiones de captura parcial, persistencia de dictámenes, revisión mixta y protección del aviso, además de lint, tipos y dependencias. En Codex Cloud los revisores de la rama devolvieron sus dictámenes y el CLI cerró con nivel declared. El flujo local de documentación, retro y cierre no lanzó pruebas ni sensores.

## Qué falta validar

Comprobar en la Mac original el enlace de Codex en una sesión larga y los hooks reales de Claude Code. La CI comprueba las plataformas con casos controlados.

## Riesgos y rollback

El controlador puede informar una respuesta sin prueba nativa de identidad. Mantener el aviso en la entrega. Si hay una regresión, volver a las versiones compatibles del registry y del CLI tras terminar los ciclos activos.
