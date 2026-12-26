import test from 'node:test';
import assert from 'node:assert/strict';

import { computeWindowHeight, boxMaxHeight, fitWindowY } from '../src/utils/windowSize.js';

test('window grows with content below the cap', () => {
    assert.equal(computeWindowHeight(300, 1000, 37), 337);
    assert.equal(computeWindowHeight(0, 1000, 37), 37);
});

test('window height never exceeds 80 percent of the screen', () => {
    assert.equal(computeWindowHeight(900, 1000, 37), 800);
    assert.equal(computeWindowHeight(5000, 1080, 37), 864);
});

test('each text box is capped at 40 percent of the screen', () => {
    assert.equal(boxMaxHeight(1000), 400);
    assert.equal(boxMaxHeight(1081), 432);
});

test('window is shifted up only when its bottom would leave the screen', () => {
    assert.equal(fitWindowY(100, 300, 0, 1000), 100);
    assert.equal(fitWindowY(800, 300, 0, 1000), 700);
    assert.equal(fitWindowY(900, 300, 100, 1000), 800);
    assert.equal(fitWindowY(-50, 300, 0, 1000), 0);
});
