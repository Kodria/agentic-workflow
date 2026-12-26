import fs from 'fs';
import os from 'os';
import path from 'path';
import { executePrepared, interpretResult } from '../../../src/commands/sensors/result';
import type { PreparedSensorExecution } from '../../../src/commands/sensors/types';
import { exited, ok } from './exec-fixtures';

function prepared(overrides: Partial<PreparedSensorExecution> = {}): PreparedSensorExecution {
    return {
        name: 'iac-format',
        formatter: 'exit-code',
        timeoutMs: 30_000,
        timeoutSource: 'project',
        requestedScope: 'full',
        effectiveScope: 'full',
        certification: 'project-declared',
        command: { kind: 'structured', value: { executable: 'node', resolution: 'path', args: ['check.js'] } },
        ...overrides,
    };
}

describe('interpretResult exit-code formatter (RF-2.4)', () => {
    it('maps exit 0 to pass with no per-file findings', () => {
        const result = interpretResult(prepared(), ok('all good\n'));
        expect(result).toMatchObject({
            name: 'iac-format',
            status: 'pass',
            errors: [],
            certification: 'project-declared',
        });
    });

    it('maps non-zero exit to fail with truncated combined stdout/stderr evidence and no invented per-file findings', () => {
        const long = `${'x'.repeat(300)}\n`;
        const result = interpretResult(prepared(), exited(1, long, 'stderr-tail\n'));
        expect(result.status).toBe('fail');
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]!.file).toBeUndefined();
        expect(result.errors[0]!.line).toBeUndefined();
        expect(result.errors[0]!.rule).toBeUndefined();
        // Combined = stdout+stderr; truncateEvidence caps at 200 — must be truncated
        // stdout-first content, not a loose "exit 1" / stderr-only fallback.
        expect(result.errors[0]!.message.length).toBeLessThanOrEqual(200);
        expect(result.errors[0]!.message).toMatch(/^x{10,}/);
        expect(result.errors[0]!.message).not.toMatch(/exit 1/);
        expect(result.certification).toBe('project-declared');
    });

    it('maps non-zero exit with empty stdout/stderr to fail evidence that includes exit N', () => {
        const result = interpretResult(prepared(), exited(7, '', ''));
        expect(result.status).toBe('fail');
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]!.file).toBeUndefined();
        expect(result.errors[0]!.message).toMatch(/exit 7/);
    });
});

describe('executePrepared synthetic provenance (RF-2.2)', () => {
    it('includes certification on synthetic/disabled results the same way interpretResult does', async () => {
        const result = await executePrepared(prepared({
            command: undefined,
            syntheticStatus: 'skipped',
            syntheticReason: 'disabled',
            certification: 'project-declared',
        }));
        expect(result).toMatchObject({
            name: 'iac-format',
            status: 'skipped',
            skipReason: 'disabled',
            certification: 'project-declared',
        });
    });
});

describe('a repository script a Windows sensor names without `.\\`', () => {
    const realPlatform = process.platform;
    let cwd: string;
    beforeEach(() => {
        cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-wrapper-hint-'));
        fs.writeFileSync(path.join(cwd, 'gradlew.bat'), '');
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    });
    afterEach(() => {
        Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
        fs.rmSync(cwd, { recursive: true, force: true });
    });

    const notRecognized = (name: string) => exited(1, '', `'${name}' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n`);
    const legacy = (name: string, formatter: string) => prepared({ name, formatter, command: { kind: 'legacy', value: 'gradlew test' } });
    const said = (result: ReturnType<typeof interpretResult>) => [result.skipReason, ...result.errors.map((error) => error.message)].join('\n');

    it.each([['test', 'test'], ['iac-format', 'exit-code'], ['build', 'generic']])('says how to write it (%s sensor)', (name, formatter) => {
        const result = interpretResult(legacy(name, formatter), notRecognized('gradlew'), { cwd });
        expect(result.status).toBe('fail');
        expect(said(result)).toContain('write `.\\gradlew`');
    });

    it.each([
        ['nothing by that name is here', 'mvnw'],
        ['the name is a path', '..\\gradlew'],
    ])('says nothing when %s', (_why, name) => {
        expect(said(interpretResult(legacy('build', 'generic'), notRecognized(name), { cwd }))).not.toContain('write `.');
    });

    it('says nothing outside Windows, or about a structured command', () => {
        expect(said(interpretResult(prepared(), notRecognized('gradlew'), { cwd }))).not.toContain('write `.');
        Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
        expect(said(interpretResult(legacy('build', 'generic'), notRecognized('gradlew'), { cwd }))).not.toContain('write `.');
    });
});
