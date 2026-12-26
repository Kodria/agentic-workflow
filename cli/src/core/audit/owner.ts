// cli/src/core/audit/owner.ts
//
// Registro de custodia: `<git-common-dir>/awm/cycles/<runId>/owner.json`. Forma,
// lectura estricta y publicación atómica; no decide quién puede escribir.
import fs from 'fs';
import path from 'path';
import { isSafeRef } from '../changes/git';
import { parseCursor, type AuditCursor } from './cursor';
import { AuditError, CYCLE_PROTOCOL, isCliVersion } from './schema';
import { readBounded, replaceFile, sameIdentity, type FileIdentity } from './store';

export const OWNER_SCHEMA = 'awm-cycle-owner/v1';
const MAX_OWNER_BYTES = 4 * 1024 * 1024;
export const MAX_SESSIONS = 64;

export type RunState = 'pending' | 'moving' | 'bound' | 'closed';
export interface Place extends FileIdentity { path: string; }
/** La pareja que negoció el protocolo de evidencia al abrir (diseño §7). */
export interface ProtocolPair { protocol: 'quality-evidence/v1'; cli: string; registry: { name: string; commit: string }; }
/** Por qué y cuándo se soltó una ejecución; `checkoutLost`, que su checkout ya no existía. */
export interface Abandonment { at: string; reason: string; checkoutLost?: true; }
export interface Owner {
    schema: typeof OWNER_SCHEMA;
    protocol: typeof CYCLE_PROTOCOL;
    runId: string;
    repository: FileIdentity;
    emitter: Place;
    /** El merge-base con la base de entrega al abrir; sin base que resolver, `HEAD`. En el tronco, desde aquí revisa QA. */
    base: string;
    /** La ref de la base de entrega: el candidato de QA empieza donde `HEAD` se separa de ella (enmienda A1, punto 1). */
    baseRef?: string;
    /** El flujo congelado al abrir no pide las dos pistas de QA (punto 3). Ausente, las pide. */
    withoutQa?: true;
    /** `HEAD` al abrir: desde dónde cuentan las marcas de fase y el destino de la vinculación. Ausente, es `base`. */
    openedAt?: string;
    /** HEAD del destino al vincular; ausente sin vínculo y en ejecuciones de versiones anteriores. */
    boundAt?: string;
    /** Rama del emisor al abrir; tras el traspaso, la del destino. `null` si HEAD está separado. */
    branch: string | null;
    generation: number;
    state: RunState;
    /** Raíz con custodia: el emisor mientras está `pending`. */
    root: Place;
    transfer: { target: Place; branch: string | null; line: string; prefix: string } | null;
    sessions: string[];
    cursor: AuditCursor;
    /** Ausente en una ejecución que no negoció: sigue el flujo anterior, sin sello. */
    pair?: ProtocolPair;
    /** Solo en una ejecución soltada con `cycle abandon`: es terminal y no certifica nada. */
    abandoned?: Abandonment;
}
export interface Checkout { root: Place; commonDir: string; repository: FileIdentity; }
export interface RunHandle { runId: string; generation: number; state: RunState; root: string; }
export type SessionResolution =
    | { ok: true; runId: string; generation: number; root: string; auditPath: string }
    | { ok: false; reason: 'no-binding' | 'invalid-index' | 'not-bound' | 'stale-generation' | 'destination-unavailable' };

export const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Sigue como `open` la dejó: nunca tuvo un checkout en el que trabajar. Abandonarla no la vincula. */
export const neverBound = (owner: Owner): boolean => owner.boundAt === undefined && owner.generation === 1;

export const samePlace = (left: FileIdentity, right: FileIdentity): boolean => sameIdentity(left, right);
export const handle = (owner: Owner): RunHandle => ({ runId: owner.runId, generation: owner.generation, state: owner.state, root: owner.root.path });

function parsePlace(raw: unknown): Place | undefined {
    if (!isPlain(raw) || typeof raw.path !== 'string' || !path.isAbsolute(raw.path) || typeof raw.dev !== 'string' || typeof raw.ino !== 'string') return undefined;
    return { path: raw.path, dev: raw.dev, ino: raw.ino };
}

function parsePair(raw: unknown): ProtocolPair | undefined {
    if (!isPlain(raw) || raw.protocol !== 'quality-evidence/v1' || !isCliVersion(raw.cli) || !isPlain(raw.registry)) return undefined;
    const { name, commit } = raw.registry;
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name) || typeof commit !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return undefined;
    return { protocol: 'quality-evidence/v1', cli: raw.cli, registry: { name, commit } };
}

const isBranch = (value: unknown): value is string | null => value === null || (typeof value === 'string' && value.length > 0 && value.length <= 4096);

function parseAbandonment(raw: unknown): Abandonment | undefined {
    if (!isPlain(raw) || typeof raw.at !== 'string' || Number.isNaN(Date.parse(raw.at)) || typeof raw.reason !== 'string') return undefined;
    const { at, reason, checkoutLost } = raw;
    if (checkoutLost !== undefined && checkoutLost !== true) return undefined;
    return { at, reason, ...(checkoutLost === true ? { checkoutLost } : {}) };
}

function parseOwner(raw: unknown, runId: string): Owner | undefined {
    if (!isPlain(raw) || raw.schema !== OWNER_SCHEMA || raw.protocol !== CYCLE_PROTOCOL || raw.runId !== runId) return undefined;
    const { repository, base, openedAt, boundAt, branch, generation, state, transfer, sessions } = raw;
    const emitter = parsePlace(raw.emitter);
    const root = parsePlace(raw.root);
    const cursor = parseCursor(raw.cursor);
    if (!emitter || !root || !cursor || !isPlain(repository) || typeof repository.dev !== 'string' || typeof repository.ino !== 'string'
        || typeof base !== 'string' || !/^[0-9a-f]{40,64}$/.test(base) || !isBranch(branch) || !Number.isSafeInteger(generation) || (generation as number) < 1
        || !['pending', 'moving', 'bound', 'closed'].includes(state as string)
        || !Array.isArray(sessions) || sessions.length > MAX_SESSIONS || !sessions.every((key) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))) return undefined;
    let parsedTransfer: Owner['transfer'] = null;
    if (state === 'moving') {
        const target = isPlain(transfer) ? parsePlace(transfer.target) : undefined;
        if (!isPlain(transfer) || !target || !isBranch(transfer.branch) || typeof transfer.line !== 'string' || typeof transfer.prefix !== 'string') return undefined;
        parsedTransfer = { target, branch: transfer.branch, line: transfer.line, prefix: transfer.prefix };
    }
    const pair = raw.pair === undefined ? undefined : parsePair(raw.pair);
    if (raw.pair !== undefined && pair === undefined) return undefined;
    const abandoned = raw.abandoned === undefined ? undefined : parseAbandonment(raw.abandoned);
    if (raw.abandoned !== undefined && (abandoned === undefined || state !== 'closed')) return undefined;
    const optionalCommit = (value: unknown): boolean => value === undefined || (typeof value === 'string' && /^[0-9a-f]{40,64}$/.test(value));
    const { baseRef, withoutQa } = raw;
    if (!optionalCommit(boundAt) || !optionalCommit(openedAt) || (baseRef !== undefined && !isSafeRef(baseRef))
        || (withoutQa !== undefined && withoutQa !== true)) return undefined;
    return {
        ...(pair === undefined ? {} : { pair }), ...(abandoned === undefined ? {} : { abandoned }), ...(boundAt === undefined ? {} : { boundAt: boundAt as string }),
        ...(openedAt === undefined ? {} : { openedAt: openedAt as string }), ...(baseRef === undefined ? {} : { baseRef }),
        ...(withoutQa === undefined ? {} : { withoutQa }), schema: OWNER_SCHEMA, protocol: CYCLE_PROTOCOL, runId, repository: { dev: repository.dev, ino: repository.ino }, emitter, base, branch,
        generation: generation as number, state: state as RunState, root, transfer: parsedTransfer, sessions: sessions as string[], cursor,
    };
}

export function readJson(file: string, maxBytes: number): unknown {
    const content = readBounded(file, maxBytes);
    if (content === null) return null;
    try { return JSON.parse(content.toString('utf8')) as unknown; } catch { return undefined; }
}

export function readOwner(directory: string, runId: string): Owner | null {
    const raw = readJson(path.join(directory, 'owner.json'), MAX_OWNER_BYTES);
    if (raw === null) return null;
    const owner = parseOwner(raw, runId);
    if (!owner) throw new AuditError('invalid-state', `cycle record of run ${runId} is invalid; it is preserved untouched`);
    return owner;
}

export function saveOwner(directory: string, owner: Owner): void {
    replaceFile(path.join(directory, 'owner.json'), `${JSON.stringify(owner)}\n`);
}

/**
 * Lectura mínima de un registro que no valida (otra versión, daño parcial): cierto
 * solo si consta cada raíz que puede reclamar y ninguna es `target`.
 */
export function claimsOnlyOthers(directory: string, target: FileIdentity): boolean {
    try {
        if (!fs.lstatSync(directory).isDirectory()) return false;
        const raw = readJson(path.join(directory, 'owner.json'), MAX_OWNER_BYTES);
        if (!isPlain(raw) || (raw.state === 'moving' && !isPlain(raw.transfer))) return false;
        const places = [parsePlace(raw.root)];
        if (raw.transfer !== null && raw.transfer !== undefined) places.push(parsePlace(isPlain(raw.transfer) ? raw.transfer.target : undefined));
        return places.every((place) => place !== undefined && !samePlace(place, target));
    } catch {
        return false;
    }
}
