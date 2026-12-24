// What remains of the input digest once no result is reused: the repo-relative path rules that
// command preparation and receipt reading still depend on.
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as inputsDigest from '../../../src/commands/sensors/inputs-digest';

const { isSafeRepoRel, toSafeRepoRel } = inputsDigest;

describe('repo-relative paths', () => {
    const roots: string[] = [];
    const tmp = () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-repo-rel-'));
        roots.push(root);
        return root;
    };
    afterEach(() => {
        for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
    });

    // Nothing may build a result identity again from these files (CAC-01).
    it('offers path rules only: no digest, listing or fingerprint', () => {
        expect(Object.keys(inputsDigest).sort()).toEqual(['isSafeRepoRel', 'toSafeRepoRel']);
    });

    it('toSafeRepoRel realpaths both sides so nested .awm/sensors.json stays relative (Windows-safe)', () => {
        const root = tmp();
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        const manifest = path.join(root, '.awm', 'sensors.json');
        fs.writeFileSync(manifest, '{}');
        // Non-canonical roots (trailing `.`, resolve vs join) must still yield a POSIX repo-rel —
        // this is the class of git-toplevel vs Node path mismatch that broke win32 CI.
        expect(toSafeRepoRel(root, manifest, 'sensorsJsonRel')).toBe('.awm/sensors.json');
        expect(toSafeRepoRel(path.join(root, '.'), path.resolve(root, '.awm', 'sensors.json'), 'sensorsJsonRel')).toBe('.awm/sensors.json');
        expect(toSafeRepoRel(root, root, 'packageRoot')).toBe('');
        expect(() => toSafeRepoRel(root, tmp(), 'escape')).toThrow(/under gitRoot|safe relative/);
    });

    it('toSafeRepoRel refuses a path that leaves the root through a linked directory', () => {
        const root = tmp();
        const outside = tmp();
        fs.writeFileSync(path.join(outside, 'secret.ts'), 'x');
        fs.symlinkSync(outside, path.join(root, 'nested'), process.platform === 'win32' ? 'junction' : 'dir');
        expect(() => toSafeRepoRel(root, path.join(root, 'nested', 'secret.ts'), 'deleted file')).toThrow(/under gitRoot|safe relative/);
    });

    it('refuses empty arguments', () => {
        expect(() => toSafeRepoRel('', '/x')).toThrow(/gitRoot/);
        expect(() => toSafeRepoRel(tmp(), ' ', 'packageRoot')).toThrow(/packageRoot/);
    });

    it('rejects unsafe repoRel shapes (QA-2)', () => {
        expect(isSafeRepoRel('src/a.ts')).toBe(true);
        for (const unsafe of ['', ' a', '.', '..', '../x', '/abs', 'C:/x', 'a\\b', 'a//b', 'a/../b', 'a/./b']) {
            expect({ unsafe, safe: isSafeRepoRel(unsafe) }).toEqual({ unsafe, safe: false });
        }
        expect(isSafeRepoRel(undefined as never)).toBe(false);
    });
});
