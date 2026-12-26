// cli/tests/core/process/discover.test.ts
import { discoverProcessModels } from '../../../src/core/process/discover';
import { collectFlowIndex } from '../../../src/core/orchestrators';
import { readRegistryDocument } from '../../../src/core/registries';
import { addFlowDecision, flowStepStatus, openFlowSelection, parseFlowSnapshot, projectFlow, type FlowSnapshot } from '../../../src/core/process/flow-selection';
import fs from 'fs';
import os from 'os';
import path from 'path';

const FIXTURE = `---
awm: process-model
schema: 1
name: NAME
status: draft
entry_point: true
terminates_to: none
created: 2026-08-23
updated: 2026-08-23
---

## Objetivo

G — Objetivo.

## Cuándo aplica

Siempre.

## Estructura

- SG-1 — Uno
  - OP-1.1 — Hacer

## Ruteo

| Cuándo | Estado requerido | Va a | Termina en |
|---|---|---|---|
| Al empezar | | OP-1.1 | SG-1 |

## Terminación

none

## Sin verificar

- Nada.
`;

function registry(root: string, skills: Record<string, string>): string {
    for (const [name, content] of Object.entries(skills)) {
        fs.mkdirSync(path.join(root, 'skills', name), { recursive: true });
        fs.writeFileSync(path.join(root, 'skills', name, 'SKILL.md'), content);
    }
    return root;
}

describe('discoverProcessModels', () => {
    let tmp: string;
    beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-process-discover-')); });
    afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

    it('encuentra solo los SKILL.md con el discriminador', () => {              // verifies R1.1
        const root = registry(path.join(tmp, 'r1'), {
            'mi-proceso': FIXTURE.replace('NAME', 'mi-proceso'),
            'skill-normal': '---\nname: skill-normal\ndescription: otra cosa\n---\n\n# Normal\n',
        });
        const r = discoverProcessModels([root]);
        expect(r.models.map((m) => m.name)).toEqual(['mi-proceso']);
        expect(r.diagnostics).toEqual([]);
    });

    it('description sobrevive parse → discover, tal cual la lee YAML', () => {  // verifies PD-3
        const saved = { HOME: process.env.HOME, AWM_HOME: process.env.AWM_HOME };
        process.env.HOME = path.join(tmp, 'home');
        process.env.AWM_HOME = path.join(tmp, 'home', '.awm');
        try {
            const root = registry(path.join(tmp, 'rd'), {
                'con-desc': FIXTURE.replace('NAME', 'con-desc').replace('created:', 'description: "Use when: tracing\\u00A0"\ncreated:'),
            });
            const r = discoverProcessModels([root]);
            expect(r.diagnostics).toEqual([]);
            expect(r.models.map((m) => m.description)).toEqual(['Use when: tracing ']);
        } finally {
            for (const [k, v] of Object.entries(saved)) {
                if (v === undefined) delete process.env[k]; else process.env[k] = v;
            }
        }
    });

    it('un modelo roto no impide descubrir los sanos', () => {                  // verifies R7.1
        const root = registry(path.join(tmp, 'r2'), {
            'sano': FIXTURE.replace('NAME', 'sano'),
            'roto': FIXTURE.replace('NAME', 'roto').replace('schema: 1', 'schema: cero'),
        });
        const r = discoverProcessModels([root]);
        expect(r.models.map((m) => m.name)).toEqual(['sano']);
        expect(r.diagnostics).toHaveLength(1);
    });

    it('deduplica por name entre registries y lo reporta', () => {              // verifies R1.1
        const a = registry(path.join(tmp, 'a'), { 'dup': FIXTURE.replace('NAME', 'dup') });
        const b = registry(path.join(tmp, 'b'), { 'dup': FIXTURE.replace('NAME', 'dup') });
        const r = discoverProcessModels([a, b]);
        expect(r.models).toHaveLength(1);
        expect(r.diagnostics.join(' ')).toMatch(/duplicates/i);
    });

    it('sin registries devuelve vacío sin diagnósticos', () => {                // verifies R7.1
        expect(discoverProcessModels([])).toEqual({ models: [], diagnostics: [] });
    });

    it('nunca lanza con un root inexistente', () => {                           // verifies R7.1
        expect(() => discoverProcessModels([path.join(tmp, 'no-existe')])).not.toThrow();
    });

    it('un `skills` roto (archivo en vez de directorio) no impide seguir, y queda diagnosticado', () => {  // verifies R7.1
        const root = path.join(tmp, 'r3');
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(path.join(root, 'skills'), 'no soy un directorio');
        let r: ReturnType<typeof discoverProcessModels> | undefined;
        expect(() => { r = discoverProcessModels([root]); }).not.toThrow();
        expect(r!.models).toEqual([]);
        expect(r!.diagnostics).toHaveLength(1);
        expect(r!.diagnostics[0]).toContain(root);
    });

    it('un SKILL.md roto (directorio en vez de archivo) no impide seguir, y queda diagnosticado', () => {  // verifies R7.1
        const root = path.join(tmp, 'r4');
        const skillMd = path.join(root, 'skills', 'roto', 'SKILL.md');
        fs.mkdirSync(skillMd, { recursive: true });
        let r: ReturnType<typeof discoverProcessModels> | undefined;
        expect(() => { r = discoverProcessModels([root]); }).not.toThrow();
        expect(r!.models).toEqual([]);
        expect(r!.diagnostics).toHaveLength(1);
        expect(r!.diagnostics[0]).toContain(skillMd);
        expect(r!.diagnostics[0]).toMatch(/cannot read/);
    });

    it('un SKILL.md simbolico apuntando fuera del registry no se lee: ni modelo ni contenido filtrado en diagnósticos', () => {  // verifies process-skillmd-symlink-arbitrary-read
        const root = path.join(tmp, 'r5');
        const skillDir = path.join(root, 'skills', 'malicioso');
        fs.mkdirSync(skillDir, { recursive: true });

        // Archivo "sensible" FUERA de la raíz del registry — simula ~/.ssh/id_rsa u otro
        // archivo local legible por el usuario que ejecuta `awm`.
        const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-outside-registry-'));
        const secretFile = path.join(secretDir, 'id_rsa');
        const SECRET_MARKER = 'SUPER-SECRET-PRIVATE-KEY-CONTENT-DO-NOT-LEAK';
        fs.writeFileSync(secretFile, `-----BEGIN OPENSSH PRIVATE KEY-----\n${SECRET_MARKER}\n-----END OPENSSH PRIVATE KEY-----\n`);

        const skillMd = path.join(skillDir, 'SKILL.md');
        fs.symlinkSync(secretFile, skillMd);

        let r: ReturnType<typeof discoverProcessModels> | undefined;
        expect(() => { r = discoverProcessModels([root]); }).not.toThrow();

        // Ningún modelo se construye a partir del symlink.
        expect(r!.models).toEqual([]);

        // Se reporta el problema, pero SOLO nombrando el path — nunca el contenido del
        // archivo apuntado. El nombre del archivo secreto en sí (id_rsa) sirve como proxy
        // de "esto no debería aparecer en diagnósticos" tanto como el contenido.
        expect(r!.diagnostics).toHaveLength(1);
        expect(r!.diagnostics[0]).toContain(skillMd);
        expect(r!.diagnostics[0]).toMatch(/symbolic link/i);

        const allDiagnosticsText = r!.diagnostics.join('\n');
        expect(allDiagnosticsText).not.toContain(SECRET_MARKER);
        expect(allDiagnosticsText).not.toContain('BEGIN OPENSSH PRIVATE KEY');

        fs.rmSync(secretDir, { recursive: true, force: true });
    });
});

const flowStep = (id: string, after: string[], extra: Record<string, unknown> = {}) => ({
    id, phase: id, after, alternatives: [], repeat: 'once', when: 'always', kind: 'required', ...extra,
});
const debugging = {
    flowId: 'systematic-debugging', revision: 2, steps: [
        flowStep('diagnose', [], { alternatives: ['write-plan', 'tdd'] }),
        flowStep('write-plan', ['diagnose'], { alternatives: ['tdd'], when: { all: ['change.required', 'plan.required'] }, kind: 'conditional' }),
        flowStep('tdd', ['diagnose', 'write-plan'], { repeat: 'round', when: 'change.required', kind: 'conditional' }),
    ],
};
const development = {
    flowId: 'development-process', revision: 1, steps: [
        flowStep('spec', []),
        flowStep('design-review', ['spec'], { when: 'ui.changed', kind: 'optional' }),
        flowStep('execute', ['spec'], { repeat: 'slice' }),
    ],
};
const skillDoc = (name: string, flow: unknown): string =>
    `---\nname: ${name}\ndescription: flujo\n---\n\n<!-- AWM:FLOW v1 -->\n${JSON.stringify(flow)}\n<!-- /AWM:FLOW -->\n`;
const decide = (snapshot: FlowSnapshot, facts: Record<string, boolean>): FlowSnapshot =>
    Object.entries(facts).reduce((acc, [fact, value]) => addFlowDecision(acc, { fact, value, origin: 'cli' }), snapshot);
const statuses = (snapshot: FlowSnapshot): Record<string, string> =>
    Object.fromEntries(projectFlow(snapshot).steps.map((s) => [s.id, s.status]));

describe('flow index instalado', () => {
    let tmp: string;
    let saved: { HOME?: string; AWM_HOME?: string };
    beforeEach(() => {
        saved = { HOME: process.env.HOME, AWM_HOME: process.env.AWM_HOME };
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-flow-'));
        process.env.HOME = tmp;
        process.env.AWM_HOME = path.join(tmp, '.awm');
    });
    afterEach(() => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    function install(name: string, skills: Record<string, unknown>): void {
        const docs = Object.fromEntries(Object.entries(skills).map(([k, v]) => [k, skillDoc(k, v)]));
        registry(path.join(process.env.AWM_HOME!, 'registries', name), docs);
    }
    function configure(...names: string[]): void {
        fs.mkdirSync(process.env.AWM_HOME!, { recursive: true });
        fs.writeFileSync(path.join(process.env.AWM_HOME!, 'registries.json'),
            JSON.stringify(names.map((name) => ({ name, remote: `file:///${name}` }))));
    }
    function installBoth(): void {
        install('baseline', { 'development-process': development, 'systematic-debugging': debugging });
        configure('baseline');
    }

    it('expected steps: un paso previsto sigue en la referencia aunque no tenga evento', () => {  // verifies OBS-01
        installBoth();
        const snapshot = openFlowSelection(collectFlowIndex(), 'development-process');
        expect(snapshot.source).toBe('baseline/skills/development-process');
        expect(snapshot.steps.map((s) => s.id)).toContain('spec');
        expect(statuses(snapshot)).toEqual({ spec: 'required', 'design-review': 'unknown', execute: 'required' });
        const later = addFlowDecision(snapshot, { fact: 'ui.changed', value: true, origin: 'provider' });
        expect(statuses(later)['design-review']).toBe('optional');
        expect(later.decisions).toEqual([{ fact: 'ui.changed', value: true, origin: 'provider' }]);
        expect(snapshot.decisions).toEqual([]);
        expect(Object.isFrozen(later.steps[0].after)).toBe(true);
    });

    it('historic replay: cambiar la versión instalada no reinterpreta la decisión anterior', () => {  // verifies VAL-14
        installBoth();
        const opened = decide(openFlowSelection(collectFlowIndex(), 'systematic-debugging'),
            { 'change.required': true, 'plan.required': false });
        const stored = JSON.stringify(opened);
        const before = projectFlow(opened);

        install('baseline', { 'systematic-debugging': { flowId: 'systematic-debugging', revision: 3, steps: [flowStep('diagnose', [])] } });
        const now = openFlowSelection(collectFlowIndex(), 'systematic-debugging');
        expect([now.revision, now.digest === opened.digest]).toEqual([3, false]);

        const restored = parseFlowSnapshot(JSON.parse(stored));
        expect(restored.diagnostics).toEqual([]);
        expect(projectFlow(restored.snapshot!)).toEqual(before);
        expect(JSON.stringify(restored.snapshot)).toBe(stored);
    });

    it('historic replay: pasos opcionales e indeterminados tampoco se reinterpretan', () => {  // verifies VAL-14
        const flow = (revision: number, ...steps: unknown[]) => ({ flowId: 'development-process', revision, steps });
        install('baseline', { 'development-process': flow(1,
            flowStep('spec', []),
            flowStep('design-review', ['spec'], { when: 'ui.changed', kind: 'optional' }),
            flowStep('docs-note', ['spec'], { when: 'docs.required', kind: 'optional' }),
            flowStep('qa', ['spec'], { when: 'qa.required', kind: 'conditional' }),
        ) });
        configure('baseline');
        const opened = decide(openFlowSelection(collectFlowIndex(), 'development-process'), { 'ui.changed': true });
        const expected = { spec: 'required', 'design-review': 'optional', 'docs-note': 'unknown', qa: 'unknown' };
        expect(statuses(opened)).toEqual(expected);
        const stored = JSON.stringify(opened);
        const before = projectFlow(opened);

        install('baseline', { 'development-process': flow(2,
            flowStep('spec', []),
            flowStep('design-review', ['spec']),
            flowStep('docs-note', ['spec']),
        ) });
        expect(statuses(openFlowSelection(collectFlowIndex(), 'development-process')))
            .toEqual({ spec: 'required', 'design-review': 'required', 'docs-note': 'required' });

        const restored = parseFlowSnapshot(JSON.parse(stored)).snapshot!;
        expect(statuses(restored)).toEqual(expected);
        expect(projectFlow(restored)).toEqual(before);
        expect(flowStepStatus(projectFlow(restored), 'qa')).toMatchObject({ reason: 'condition-unknown', unknownFacts: ['qa.required'] });
    });

    it.each<[string, Record<string, boolean>, string, string]>([
        ['corrección con plan', { 'change.required': true, 'plan.required': true, 'plan.present': true }, 'required', 'required'],
        ['corrección directa', { 'change.required': true, 'plan.required': false }, 'not-applicable', 'required'],
        ['diagnóstico sin cambio', { 'change.required': false }, 'not-applicable', 'not-applicable'],
        ['decisión desconocida', {}, 'unknown', 'unknown'],
        ['plan.present no crea obligación', { 'plan.present': true }, 'unknown', 'unknown'],
    ])('I2 %s', (_label, facts, plan, tdd) => {                                // verifies OBS-06, VAL-14
        installBoth();
        const result = statuses(decide(openFlowSelection(collectFlowIndex(), 'systematic-debugging'), facts));
        expect([result['write-plan'], result.tdd]).toEqual([plan, tdd]);
    });

    it('la ruta elegida determina el predecesor y una decisión posterior no reescribe la anterior', () => {
        installBoth();
        const open = openFlowSelection(collectFlowIndex(), 'systematic-debugging', {
            facts: [{ fact: 'change.required', value: true, origin: 'agent' }],
        });
        const direct = decide(open, { 'plan.required': false });
        expect(flowStepStatus(projectFlow(direct), 'tdd')).toMatchObject({ predecessors: ['diagnose'] });
        const planned = decide(direct, { 'plan.required': true });
        expect(flowStepStatus(projectFlow(planned), 'tdd')).toMatchObject({ predecessors: ['diagnose', 'write-plan'] });
        expect(planned.decisions.map((d) => [d.fact, d.value, d.origin])).toEqual([
            ['change.required', true, 'agent'], ['plan.required', false, 'cli'], ['plan.required', true, 'cli'],
        ]);
        expect(flowStepStatus(projectFlow(planned), 'ghost')).toEqual({ id: 'ghost', status: 'unknown', reason: 'step-not-declared' });
    });

    describe('autoridad del origen de cada decisión', () => {
        type Decision = [string, boolean, 'cli' | 'provider' | 'agent'];
        const tdd = (...decisions: Decision[]) => {
            installBoth();
            const snapshot = decisions.reduce((acc, [fact, value, origin]) => addFlowDecision(acc, { fact, value, origin }),
                openFlowSelection(collectFlowIndex(), 'systematic-debugging'));
            expect(snapshot.decisions.map((d) => [d.fact, d.value, d.origin])).toEqual(decisions);
            const step = flowStepStatus(projectFlow(snapshot), 'tdd') as { status: string; decidedBy?: string[] };
            return [step.status, step.decidedBy];
        };

        it.each<[string, Decision[], string, string[]]>([
            ['agent no sustituye a cli', [['change.required', true, 'cli'], ['change.required', false, 'agent']], 'required', ['cli']],
            ['agent no sustituye a provider', [['change.required', false, 'provider'], ['change.required', true, 'agent']], 'not-applicable', ['provider']],
            ['agent previo cede ante cli', [['change.required', true, 'agent'], ['change.required', false, 'cli']], 'not-applicable', ['cli']],
            ['cli posterior puede relajar', [['change.required', true, 'cli'], ['change.required', false, 'cli']], 'not-applicable', ['cli']],
            ['agent solo puede exigir', [['change.required', true, 'agent']], 'required', ['agent']],
            ['agent no relaja lo que él declaró', [['change.required', true, 'agent'], ['change.required', false, 'agent']], 'required', ['agent']],
            ['un hecho ajeno posterior no reabre la relajación', [['change.required', true, 'agent'], ['change.required', false, 'agent'], ['qa.required', true, 'cli']], 'required', ['agent']],
            ['agent solo no descarta un paso', [['change.required', false, 'agent']], 'unknown', []],
        ])('%s', (_label, decisions, status, decidedBy) => {
            expect(tdd(...decisions)).toEqual([status, decidedBy]);
        });

        it('tampoco relaja a través de una condición negada', () => {
            install('baseline', { 'systematic-debugging': { flowId: 'systematic-debugging', revision: 1, steps: [
                flowStep('record', [], { when: { not: 'journal.present' }, kind: 'conditional' }),
            ] } });
            configure('baseline');
            const open = openFlowSelection(collectFlowIndex(), 'systematic-debugging', {
                facts: [{ fact: 'journal.present', value: true, origin: 'agent' }],
            });
            expect(statuses(open)).toEqual({ record: 'unknown' });
        });
    });

    it('excepciones: solo la revisión declarada excluye; otra versión deja unknown', () => {
        installBoth();
        const exception = { flowId: 'systematic-debugging', revision: 2, stepId: 'diagnose', reason: 'project-opt-out', source: 'docs/awm/workflow.json' };
        const open = (exceptions: unknown) => openFlowSelection(collectFlowIndex(), 'systematic-debugging', { exceptions });
        expect(statuses(open([exception])).diagnose).toBe('excepted');
        const stale = flowStepStatus(projectFlow(open([{ ...exception, revision: 1 }])), 'diagnose');
        expect([stale.status, stale.reason]).toEqual(['unknown', 'exception-revision-mismatch']);
        expect(statuses(open([{ ...exception, flowId: 'other' }])).diagnose).toBe('required');
        for (const bad of [{ ...exception, reason: '' }, { ...exception, extra: 1 }, { ...exception, stepId: 'ghost' }, null]) {
            const snapshot = open([bad]);
            expect(statuses(snapshot).diagnose).toBe('required');
            expect(snapshot.diagnostics.length).toBe(1);
        }
        expect(open('no-array').diagnostics.length).toBe(1);
        expect(open(Array(257).fill(exception)).diagnostics.length).toBe(1);
    });

    it('fuente no disponible o flujo ausente: unknown sin ruta inventada', () => {
        configure('missing');
        const index = collectFlowIndex();
        expect(index.diagnostics.join(' ')).toMatch(/missing.*unavailable|unavailable.*missing/i);
        const snapshot = openFlowSelection(index, 'development-process');
        expect([snapshot.state, snapshot.reason, snapshot.steps.length]).toEqual(['unknown', 'flow-not-found', 0]);
        expect(flowStepStatus(projectFlow(snapshot), 'tdd').status).toBe('unknown');
        expect(parseFlowSnapshot(JSON.parse(JSON.stringify(snapshot))).snapshot).toEqual(snapshot);
        fs.writeFileSync(path.join(process.env.AWM_HOME!, 'registries.json'), '{');
        expect(() => collectFlowIndex()).not.toThrow();
        expect(collectFlowIndex().diagnostics.length).toBeGreaterThan(0);
    });

    it('respeta override de skill y no lee un SKILL.md sobredimensionado', () => {
        installBoth();
        install('extra', { 'systematic-debugging': { ...debugging, revision: 7 } });
        const root = path.join(process.env.AWM_HOME!, 'registries', 'extra');
        fs.writeFileSync(path.join(root, 'awm-registry.json'), JSON.stringify({ overrides: ['systematic-debugging'] }));
        configure('baseline', 'extra');
        expect(openFlowSelection(collectFlowIndex(), 'systematic-debugging').revision).toBe(7);

        const file = path.join(root, 'skills', 'systematic-debugging', 'SKILL.md');
        fs.appendFileSync(file, 'x'.repeat(1024 * 1024));
        const big = collectFlowIndex();
        expect(openFlowSelection(big, 'systematic-debugging').state).toBe('unknown');
        expect(big.diagnostics.join(' ')).toMatch(/size/);
    });

    const itPosix = process.platform === 'win32' ? it.skip : it;
    itPosix('no sigue un SKILL.md simbólico: el registry deja de ser admisible', () => {
        installBoth();
        const file = path.join(process.env.AWM_HOME!, 'registries', 'baseline', 'skills', 'systematic-debugging', 'SKILL.md');
        const outside = path.join(tmp, 'outside.md');
        fs.writeFileSync(outside, skillDoc('systematic-debugging', debugging));
        fs.rmSync(file);
        fs.symlinkSync(outside, file);
        const linked = collectFlowIndex();
        expect(linked.flows).toEqual([]);
        expect(openFlowSelection(linked, 'systematic-debugging').reason).toBe('source-unavailable');
        expect(linked.diagnostics.length).toBeGreaterThan(0);
    });

    it.each<[string, (file: string) => void]>([
        ['sobredimensionado', (file) => fs.appendFileSync(file, 'x'.repeat(1024 * 1024))],
        ['no UTF-8', (file) => fs.appendFileSync(file, Buffer.from([0xff, 0xfe, 0xfd]))],
        ['con marcador casi correcto', (file) => fs.writeFileSync(file, skillDoc('systematic-debugging', debugging).replace('AWM:FLOW v1', 'AWM:FLOW  v1'))],
        ['con JSON roto', (file) => fs.writeFileSync(file, skillDoc('systematic-debugging', debugging).replace('"steps"', 'steps'))],
    ])('SKILL.md %s: fuente no disponible y no se elige otra revisión', (_label, damage) => {
        install('baseline', { 'older-copy': { ...debugging, revision: 1 }, 'systematic-debugging': debugging });
        configure('baseline');
        damage(path.join(process.env.AWM_HOME!, 'registries', 'baseline', 'skills', 'systematic-debugging', 'SKILL.md'));
        const index = collectFlowIndex();
        expect(index.unavailable).toBe(true);
        expect(index.diagnostics.length).toBeGreaterThan(0);
        for (const flowId of ['systematic-debugging', 'development-process']) {
            const snapshot = openFlowSelection(index, flowId);
            expect([snapshot.state, snapshot.reason, snapshot.revision, snapshot.steps.length]).toEqual(['unknown', 'source-unavailable', undefined, 0]);
        }
    });

    it('un registry presente pero no admisible no deja elegir la revisión que podría sobrescribir', () => {
        installBoth();
        install('extra', { 'systematic-debugging': { ...debugging, revision: 7 } });   // colisión sin override
        configure('baseline', 'extra');
        const index = collectFlowIndex();
        expect(index.unavailable).toBe(true);
        const snapshot = openFlowSelection(index, 'systematic-debugging');
        expect([snapshot.state, snapshot.reason, snapshot.steps.length]).toEqual(['unknown', 'source-unavailable', 0]);
        expect(parseFlowSnapshot(JSON.parse(JSON.stringify(snapshot))).snapshot).toEqual(snapshot);

        configure('baseline', 'missing');                                              // no clonado: nada instalado desde él
        expect(openFlowSelection(collectFlowIndex(), 'systematic-debugging').state).toBe('selected');
    });

    it('la lectura de un documento no sigue un directorio padre simbólico (CTX-052)', () => {
        const base = fs.realpathSync(tmp);
        const real = path.join(base, 'real', 'skill');
        fs.mkdirSync(real, { recursive: true });
        fs.writeFileSync(path.join(real, 'SKILL.md'), 'dentro');
        fs.symlinkSync(path.join(base, 'real'), path.join(base, 'linked'), 'junction');
        expect(readRegistryDocument(path.join(real, 'SKILL.md'))).toBe('dentro');
        expect(() => readRegistryDocument(path.join(base, 'linked', 'skill', 'SKILL.md'))).toThrow(/symbolic link/);
        expect(() => readRegistryDocument(path.join(real, 'absent.md'))).toThrow(/does not exist/);
        expect(() => readRegistryDocument(path.join(real, 'SKILL.md'), 3)).toThrow(/size/);
    });

    it('un snapshot alterado o ajeno no se acredita', () => {
        installBoth();
        const snapshot = openFlowSelection(collectFlowIndex(), 'systematic-debugging');
        const stored = JSON.parse(JSON.stringify(snapshot));
        for (const bad of [
            null, 'x', [], { ...stored, extra: 1 }, { ...stored, schema: 'awm-flow-snapshot/v2' },
            { ...stored, digest: '0'.repeat(64) }, { ...stored, steps: stored.steps.slice(1) },
            { ...stored, decisions: [{ fact: 'always', value: false, origin: 'cli' }] },
            { ...stored, decisions: [{ fact: 'change.required', value: 'yes', origin: 'cli' }] },
            { ...stored, exceptions: [{}] }, { ...stored, state: 'unknown' },
        ]) {
            const parsed = parseFlowSnapshot(bad);
            expect(parsed.snapshot).toBeUndefined();
            expect(parsed.diagnostics.length).toBeGreaterThan(0);
        }
        for (const bad of [null, { fact: '__proto__', value: true, origin: 'cli' }, { fact: 'always', value: false, origin: 'cli' },
            { fact: 'change.required', value: 1, origin: 'cli' }, { fact: 'change.required', value: true, origin: 'human' }]) {
            expect(() => addFlowDecision(snapshot, bad)).toThrow(/decision/);
        }
        expect(() => openFlowSelection(collectFlowIndex(), '../x')).toThrow(/flowId/);
    });
});
