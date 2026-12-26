export function computeWindowHeight(contentHeight, screenHeight, headerHeight = 37) {
    const wanted = Math.ceil(contentHeight + headerHeight);
    const cap = Math.floor(screenHeight * 0.8);
    return Math.min(Math.max(wanted, 0), cap);
}

export function boxMaxHeight(screenHeight) {
    return Math.floor(screenHeight * 0.4);
}

export function fitWindowY(y, height, monitorTop, screenHeight) {
    const bottom = monitorTop + screenHeight;
    if (y + height > bottom) {
        return Math.max(monitorTop, bottom - height);
    }
    if (y < monitorTop) {
        return monitorTop;
    }
    return y;
}
