import { markerPhases, markersIn, withoutMarkers } from '../../../src/core/evidence/plan-markers';

const QA = '<!-- awm-qa-complete: 2000-01-01 -->';
const PROTOCOL = '<!-- AWM:PROTOCOL quality-evidence/v1 -->';

describe('markers quoted in a code block', () => {
    it.each([
        ['a fence inside a longer fence', ['````markdown', '```', 'inner', '```', QA, PROTOCOL, '````']],
        ['a tilde fence that shows a backtick one', ['~~~', '```', '~~~']],
        ['a fence with an info string inside a fence', ['```', '```bash', QA, '```']],
        ['an indented code block', ['Example:', '', `    ${QA}`, `\t${PROTOCOL}`]],
        ['an indented fence of a list item', ['1. step', '', '    ```', `    ${QA}`, '    ```']],
    ])('%s does not count and survives a reopen', (_name, quoted) => {
        for (const end of ['\n', '\r\n']) {
            const text = ['# Plan', '', ...quoted, '', 'done', ''].join(end);
            expect(markersIn(text)).toEqual({ qa: false, protocol: false });
            expect(markerPhases(text)).toEqual([]);
            expect(withoutMarkers(text, ['qa'])).toBe(text);
        }
    });

    it.each([
        ['after a nested fence closes', ['````', '```', '````']],
        ['after an indented example of an opening fence', ['', '    ```', '']],
        ['after an inline triple backtick', ['``` not a fence ``` in prose', '']],
    ])('a real marker %s still counts and is removed', (_name, before) => {
        const text = ['# Plan', ...before, QA, ''].join('\n');
        expect(markersIn(text).qa).toBe(true);
        expect(markerPhases(text)).toEqual(['qa']);
        expect(withoutMarkers(text, ['qa'])).not.toContain(QA);
    });
});
