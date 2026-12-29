// Codex multi_agent_v2 omits the task from thread/read. Only the parent's local
// function call ties an exact dispatch header to a started activity in that turn.
import { dispatchIdOf } from '../evidence/native-verdict';
import { providerConfigHome } from '../paths';
import { parseJsonNoDuplicate } from '../plan/json';
import { readCodexRolloutText } from './native-codex-rollout';

type Row = Record<string, unknown>;
type Turn = Row & { id: string; items: Row[] };
type Spawn = { id: string; turnId: string };
export type DispatchLink =
    | { status: 'ambiguous' | 'unlinked' }
    | { status: 'linked'; childThreadId: string; spawned: boolean; rootTurnId?: string };

function row(value: unknown): Row {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid rollout record');
    return value as Row;
}

function id(value: unknown): string {
    if (typeof value !== 'string' || !value || value.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
        throw new Error('invalid native id');
    }
    return value;
}

/** No early success: a second invocation, stale session or truncated tail invalidates the proof. */
function findSpawn(file: string, parent: string, dispatch: string): Spawn | 'ambiguous' | null {
    const text = readCodexRolloutText({ codexHome: providerConfigHome('CODEX_HOME', '.codex'), file });
    const calls = new Set<string>();
    let found: Spawn | null = null;
    let count = 0;
    for (const match of text.matchAll(/[^\n]+/g)) {
        if (++count > 100000) throw new Error('too many rollout records');
        const event = row(parseJsonNoDuplicate(match[0]));
        const payload = row(event.payload);
        if (count === 1) {
            if (event.type !== 'session_meta' || payload.id !== parent) throw new Error('wrong rollout session');
            continue;
        }
        if (event.type === 'session_meta') throw new Error('duplicate session');
        if (event.type !== 'response_item' || payload.type !== 'function_call') continue;
        const callId = id(payload.call_id);
        if (calls.has(callId)) return 'ambiguous';
        calls.add(callId);
        if (payload.name !== 'spawn_agent' || payload.namespace !== 'collaboration') continue;
        if (typeof payload.arguments !== 'string') throw new Error('invalid spawn arguments');
        const args = row(parseJsonNoDuplicate(payload.arguments));
        if (dispatchIdOf(args.message) !== dispatch) continue;
        if (row(event.metadata).client_authored !== false) throw new Error('unverified call origin');
        if (found) return 'ambiguous';
        found = { id: callId, turnId: id(row(payload.internal_chat_message_metadata_passthrough).turn_id) };
    }
    if (!count) throw new Error('missing session');
    return found;
}

export function linkStartedActivity(file: unknown, turns: Turn[], parent: string, dispatch: string,
    legacy: DispatchLink, assignments: Row[]): DispatchLink {
    const starts = turns.flatMap(turn => turn.items
        .filter(item => item.type === 'subAgentActivity' && item.kind === 'started')
        .map(item => ({ turn, item })));
    if (!starts.length || legacy.status === 'ambiguous') return legacy;
    const missing = { status: 'unlinked' } as const;
    if (typeof file !== 'string') return missing;
    try {
        const spawn = findSpawn(file, parent, dispatch);
        if (!spawn) {
            if (legacy.status === 'linked') {
                const ids = new Set(assignments.filter(call => dispatchIdOf(call.prompt) === dispatch).map(call => call.id));
                if (starts.some(({ item }) => item.agentThreadId === legacy.childThreadId || ids.has(item.id))) {
                    return { status: 'ambiguous' };
                }
            }
            return legacy;
        }
        // A call ID identifies one assignment. A second representation cannot
        // independently claim that ID, even for another receiver or dispatch.
        if (spawn === 'ambiguous' || legacy.status === 'linked' || assignments.some(call => call.id === spawn.id)) {
            return { status: 'ambiguous' };
        }
        const matches = starts.filter(({ item }) => item.id === spawn.id);
        if (matches.length > 1) return { status: 'ambiguous' };
        if (!matches.length) return missing;
        const { turn, item } = matches[0];
        if (turn.id !== spawn.turnId || turn.itemsView !== 'full') return missing;
        const childThreadId = id(item.agentThreadId);
        if (childThreadId === parent) return missing;
        if (starts.some(other => other.item !== item && other.item.agentThreadId === childThreadId)) return { status: 'ambiguous' };
        return { status: 'linked', childThreadId, spawned: true, rootTurnId: id(turn.rootTurnId ?? turn.id) };
    } catch {
        // Parsing errors can quote private session text.
        return missing;
    }
}
