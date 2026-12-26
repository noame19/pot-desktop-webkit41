import test from 'node:test';
import assert from 'node:assert/strict';

import {
    isSameSelection,
    segmentIndicesInRange,
    sourceRangesOf,
    indicesFromSourceRanges,
    targetRangesFromSourceRanges,
} from '../src/window/Translate/alignmentCore.js';
import { splitSegments, buildAlignedText, planSegments } from '../src/utils/segment.js';
import { parseBingResponse, planBingBatches } from '../src/services/translate/bing/segments.js';

const deeplSegments = [
    { srcStart: 0, srcEnd: 5, tgtStart: 0, tgtEnd: 4 },
    { srcStart: 6, srcEnd: 11, tgtStart: 4, tgtEnd: 9 },
];
const bingSegments = [
    { srcStart: 0, srcEnd: 5, tgtStart: 0, tgtEnd: 7 },
    { srcStart: 6, srcEnd: 11, tgtStart: 7, tgtEnd: 15 },
];

test('source selection maps to a non-first service through the shared source ranges', () => {
    const sourceRanges = [{ start: 6, end: 11 }];
    assert.deepEqual(indicesFromSourceRanges(deeplSegments, sourceRanges), [1]);
    const bingRanges = targetRangesFromSourceRanges(bingSegments, sourceRanges);
    assert.deepEqual(bingRanges, [{ start: 7, end: 15 }]);
});

test('selecting the second service maps back to the same source sentence', () => {
    const indices = segmentIndicesInRange(bingSegments, 7, 15, 'tgt');
    assert.deepEqual(indices, [1]);
    assert.deepEqual(sourceRangesOf(bingSegments, indices), [{ start: 6, end: 11 }]);
});

test('selection equality ignores order only when ranges match', () => {
    assert.equal(isSameSelection([{ start: 0, end: 5 }], [{ start: 0, end: 5 }]), true);
    assert.equal(isSameSelection([{ start: 0, end: 5 }], [{ start: 0, end: 4 }]), false);
});

test('split and align builds coordinates usable by alignment mapping', () => {
    const plan = planSegments({ translateSegments: () => {} }, 'Hello world. Second line!');
    assert.ok(plan);
    assert.equal(plan.chunks.length, 2);
    const aligned = buildAlignedText(plan, ['你好世界。', '第二行！']);
    assert.ok(aligned);
    assert.equal(indicesFromSourceRanges(aligned.segments, [{ start: plan.chunks[1].start, end: plan.chunks[1].end }])[0], 1);
});

test('bing parses a batch response positionally', () => {
    const data = [
        { translations: [{ text: ' 你好 ', to: 'zh-Hans' }] },
        { translations: [{ text: '世界', to: 'zh-Hans' }] },
    ];
    assert.deepEqual(parseBingResponse(data, 2), ['你好', '世界']);
});

test('bing rejects a mismatched or malformed batch response', () => {
    assert.throws(() => parseBingResponse([{ translations: [{ text: 'a' }] }], 2));
    assert.throws(() => parseBingResponse([{}], 1));
});

test('bing batches respect both character and segment budgets', () => {
    const batches = planBingBatches(['aaaa', 'bbbb', 'cccc', 'dd'], 9, 2);
    assert.deepEqual(batches, [['aaaa', 'bbbb'], ['cccc', 'dd']]);
    const many = planBingBatches(['a', 'b', 'c', 'd', 'e'], 100, 2);
    assert.deepEqual(many, [['a', 'b'], ['c', 'd'], ['e']]);
});
