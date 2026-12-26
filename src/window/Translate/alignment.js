import { atom } from 'jotai';
import {
    isSameSelection,
    segmentIndicesInRange,
    sourceRangesOf,
    indicesFromSourceRanges,
    targetRangesFromSourceRanges,
} from './alignmentCore';

export const alignmentMapAtom = atom({});

export const selectionAtom = atom({ origin: null, sourceRanges: [] });

export {
    isSameSelection,
    segmentIndicesInRange,
    sourceRangesOf,
    indicesFromSourceRanges,
    targetRangesFromSourceRanges,
};
