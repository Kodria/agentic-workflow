// cli/src/core/evidence/protocol.ts
//
// La capacidad `quality-evidence/v1` (diseño §7). Al abrir se negocia con el registry instalado y la
// ejecución fija la pareja: versión del CLI y commit del registry. Mientras la pareja instalada no sea
// esa, el ciclo queda suspendido con su sello intacto; no hay camino alternativo hacia el flujo anterior.
import fs from 'fs';
import { runDir, checkoutAt, cyclesDir } from '../audit/custody';
import { readOwner, type ProtocolPair } from '../audit/owner';
import { AuditError, isRunId } from '../audit/schema';
import { sanitized } from '../audit/store';
import { boundRunsAt } from '../audit/read';
import { headSha, repoRoot } from '../changes/git';
import { cliVersion } from '../cli-version';
import { sameExistingPath } from '../paths';
import { listRegistries, readRegistryManifest, type RegistrySource } from '../registries';
import { compareSemver } from '../versioning';
import { SEAL_PROTOCOL } from './approval-record';

export type { ProtocolPair } from '../audit/owner';

/** El commit del checkout propio de un registry; uno que no es su propio repositorio no se identifica. */
function registryCommit(registry: RegistrySource): string | null {
    const top = repoRoot(registry.contentRoot);
    return top !== null && sameExistingPath(top, registry.contentRoot) ? headSha(registry.contentRoot) : null;
}

/** La causa sin la ruta absoluta del manifiesto, y su reparación. */
function unreadableManifest(registry: RegistrySource, error: unknown): string {
    const cause = (error as Error).message.replace(/^.*awm-registry\.json: /, '');
    return `registry ${registry.name} has an unreadable awm-registry.json (${cause}): repair it (\`awm update\`)`;
}

/**
 * Qué registry no se puede leer, para nombrarlo cuando por eso se exige el sello (cuenta como si declarara el
 * protocolo). `null` si todos se leen.
 */
export function unreadableRegistry(): string | null {
    let registries: RegistrySource[];
    try { registries = listRegistries(); } catch { return 'the registry configuration cannot be read: repair it (`awm update`)'; }
    for (const registry of registries) {
        try { readRegistryManifest(registry.contentRoot); } catch (error) { return unreadableManifest(registry, error); }
    }
    return null;
}

/**
 * La pareja que una ejecución nueva fija, o `null` si ningún registry configurado declara el
 * protocolo: sigue entonces el flujo anterior, sin sello. Una declaración que no se puede cumplir no
 * se degrada a «sin protocolo»: se rechaza nombrando el registry.
 */
export function negotiatePair(cli: string = cliVersion()): ProtocolPair | null {
    const refused = (message: string): AuditError => new AuditError('incompatible-pair', message);
    for (const registry of listRegistries()) {
        let manifest: ReturnType<typeof readRegistryManifest>;
        try {
            manifest = readRegistryManifest(registry.contentRoot);
        } catch (error) {
            throw refused(`${unreadableManifest(registry, error)}, then open again`);
        }
        if (!manifest.protocols?.includes(SEAL_PROTOCOL)) continue;
        if (manifest.minCliVersion !== undefined && compareSemver(cli, manifest.minCliVersion) < 0) {
            throw refused(`registry ${registry.name} declares ${SEAL_PROTOCOL} but requires CLI >= ${manifest.minCliVersion}; installed CLI is ${cli}: `
                + 'update the CLI (`npm i -g agentic-workflow-manager`), then open again');
        }
        const commit = registryCommit(registry);
        if (commit === null) throw refused(`registry ${registry.name} declares ${SEAL_PROTOCOL} but its commit cannot be read: reinstall it (\`awm update\`), then open again`);
        return { protocol: SEAL_PROTOCOL, cli, registry: { name: registry.name, commit } };
    }
    return null;
}

/** Un registry configurado declara el protocolo, o no se puede saber que no lo hace. */
function registryDeclares(): boolean {
    const declares = (registry: RegistrySource): boolean => {
        try { return readRegistryManifest(registry.contentRoot).protocols?.includes(SEAL_PROTOCOL) === true; } catch { return true; }
    };
    try { return listRegistries().some(declares); } catch { return true; }
}

/** El repositorio conserva una ejecución del protocolo que no llegó a cerrarse, o un registro que no se puede leer. */
function keepsUnclosedRun(root: string): boolean {
    const checkout = checkoutAt(root);
    const cycles = cyclesDir(checkout, false);
    if (cycles === null) return false;
    return fs.readdirSync(cycles).filter(isRunId).some((runId) => {
        try {
            const owner = readOwner(runDir(checkout, runId), runId);
            return owner !== null && owner.pair !== undefined && (owner.state !== 'closed' || owner.abandoned !== undefined);
        } catch {
            return true;
        }
    });
}

/**
 * Si una entrega de este repositorio necesita un sello (enmienda A1, punto 2). Una ejecución iniciada
 * conserva sus obligaciones aunque cambie o desaparezca la pareja que la negoció.
 */
export const protocolRequired = (root: string): boolean => registryDeclares() || keepsUnclosedRun(root);

/** La pareja que fijó la ejecución; `null` si no negoció el protocolo. */
export function pinnedPair(cwd: string, runId: string): ProtocolPair | null {
    return sanitized(() => readOwner(runDir(checkoutAt(cwd), runId), runId)?.pair ?? null);
}

/** Lo instalado hoy, en palabras, para un registry fijado. */
function installedState(name: string): { commit: string | null; declares: boolean } {
    const registry = listRegistries().find((entry) => entry.name === name);
    if (registry === undefined) return { commit: null, declares: false };
    const commit = registryCommit(registry);
    return { commit, declares: commit !== null && readRegistryManifest(registry.contentRoot).protocols?.includes(SEAL_PROTOCOL) === true };
}

/** `null` si la pareja instalada es la fijada; si no, qué difiere y cómo seguir la misma ejecución. */
export function pairProblem(pinned: ProtocolPair, cli: string = cliVersion(), runId = '<id>'): string | null {
    const { name, commit } = pinned.registry;
    let found: ReturnType<typeof installedState>;
    try { found = installedState(name); } catch { found = { commit: null, declares: false }; }
    const registry = found.commit === null ? `registry ${name} is not installed or cannot be read`
        : found.commit !== commit ? `registry ${name} is at ${found.commit.slice(0, 12)}`
            : found.declares ? null : `registry ${name} no longer declares ${SEAL_PROTOCOL}`;
    if (cli === pinned.cli && registry === null) return null;
    const differs = [...(cli === pinned.cli ? [] : [`installed CLI is ${cli}`]), ...(registry === null ? [] : [registry])].join('; ');
    return `the run pinned CLI ${pinned.cli} with registry ${name} at ${commit.slice(0, 12)}; ${differs}: `
        + 'restore that pair and continue with the same run id (the cycle and its seal are kept), '
        + `or drop an unsealed run with \`awm cycle abandon --run ${runId} --reason <text>\``;
}

/** Por qué la ejecución no puede continuar con lo instalado; `null` si puede o si no negoció nada. */
export function suspension(cwd: string, runId: string): string | null {
    const pinned = pinnedPair(cwd, runId);
    return pinned === null ? null : pairProblem(pinned, cliVersion(), runId);
}

/** Lo mismo para las ejecuciones abiertas que este checkout custodia. */
export function suspendedRunAt(root: string): { runId: string; problem: string } | null {
    for (const { runId } of boundRunsAt(root)) {
        const problem = suspension(root, runId);
        if (problem !== null) return { runId, problem };
    }
    return null;
}

/** Los verbos que continúan una ejecución la rechazan mientras esté suspendida. */
export function assertPair(cwd: string, runId: string): void {
    const problem = suspension(cwd, runId);
    if (problem !== null) throw new AuditError('incompatible-pair', problem);
}
