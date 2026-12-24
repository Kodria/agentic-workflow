// cli/src/core/evidence/host-run.ts
//
// De un evento de hook a su ejecución. El checkout del hook solo sirve para hallar
// el índice de sesiones; la raíz y el destino los fija el propietario del run.
import { resolveSession } from '../audit/sessions';
import type { SessionProvider } from '../audit/schema';

export interface HostRun { cwd: string; runId: string; root: string; }

/** `null` sin vínculo utilizable, y también si los candidatos apuntan a ejecuciones distintas. */
export function resolveRun(cwds: readonly string[], provider: SessionProvider, sessionId: string): HostRun | null {
    const found = new Map<string, HostRun>();
    for (const cwd of new Set(cwds.filter((value) => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0')))) {
        try {
            const resolution = resolveSession(cwd, provider, sessionId);
            if (resolution.ok) found.set(`${resolution.runId}\0${resolution.root}`, { cwd, runId: resolution.runId, root: resolution.root });
        } catch { /* no es un checkout: no aporta un candidato */ }
    }
    return found.size === 1 ? [...found.values()][0] : null;
}
