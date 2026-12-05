// 原文 / 译文的分句对齐信息，用来做“框选一边，另一边对应部分高亮”。
//
// 数据来源：某个翻译服务如果实现了 translateSegments（逐句翻译），
// TargetArea 就能拿到和原文分句一一对应的译文，于是算出
//   第 i 句原文 = [srcStart, srcEnd)，第 i 句译文 = [tgtStart, tgtEnd)
// 这里只负责存和查，不关心具体是哪个服务。
//
// 选区统一用“原文里的字符区间”来表达，因为原文是各服务共用的坐标系：
// 在必应框里选中一句，谷歌框也能把对应那句一起高亮。

import { atom } from 'jotai';

// { [targetAreaIndex]: { text, segments: [{ srcStart, srcEnd, tgtStart, tgtEnd }] } }
export const alignmentMapAtom = atom({});

// 当前选区：origin 是发起方（'source' 或 TargetArea 的 index），
// sourceRanges 是这些选区在原文里的字符区间。
export const selectionAtom = atom({ origin: null, sourceRanges: [] });

export function isSameSelection(a, b) {
    if (!a || !b) {
        return false;
    }
    if (a.length !== b.length) {
        return false;
    }
    return a.every((r, i) => r.start === b[i].start && r.end === b[i].end);
}

// 找到落在区间 [start, end) 里的句子序号
export function segmentIndicesInRange(segments, start, end, key = 'src') {
    const out = [];
    if (!Array.isArray(segments) || start === end) {
        return out;
    }
    const begin = Math.min(start, end);
    const finish = Math.max(start, end);
    for (let i = 0; i < segments.length; i++) {
        const s = key === 'src' ? segments[i].srcStart : segments[i].tgtStart;
        const e = key === 'src' ? segments[i].srcEnd : segments[i].tgtEnd;
        if (e > begin && s < finish) {
            out.push(i);
        }
    }
    return out;
}

// 句子序号 → 原文区间
export function sourceRangesOf(segments, indices) {
    const out = [];
    if (!Array.isArray(segments) || !Array.isArray(indices)) {
        return out;
    }
    for (const i of indices) {
        const segment = segments[i];
        if (segment) {
            out.push({ start: segment.srcStart, end: segment.srcEnd });
        }
    }
    return out;
}

// 原文区间 → 句子序号
export function indicesFromSourceRanges(segments, ranges) {
    const out = new Set();
    if (!Array.isArray(ranges)) {
        return [];
    }
    for (const range of ranges) {
        for (const i of segmentIndicesInRange(segments, range.start, range.end, 'src')) {
            out.add(i);
        }
    }
    return [...out].sort((a, b) => a - b);
}

// 原文区间 → 译文区间（换成另一边的坐标系用）
export function targetRangesFromSourceRanges(segments, ranges) {
    const out = [];
    for (const i of indicesFromSourceRanges(segments, ranges)) {
        const segment = segments[i];
        out.push({ start: segment.tgtStart, end: segment.tgtEnd });
    }
    return out;
}
