export function isSameSelection(a, b) {
    if (!a || !b) {
        return false;
    }
    if (a.length !== b.length) {
        return false;
    }
    return a.every((r, i) => r.start === b[i].start && r.end === b[i].end);
}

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

export function targetRangesFromSourceRanges(segments, ranges) {
    const out = [];
    for (const i of indicesFromSourceRanges(segments, ranges)) {
        const segment = segments[i];
        out.push({ start: segment.tgtStart, end: segment.tgtEnd });
    }
    return out;
}
