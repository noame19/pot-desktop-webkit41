export function parseBingResponse(data, expected) {
    if (!Array.isArray(data) || data.length !== expected) {
        throw JSON.stringify(data);
    }
    return data.map((item) => {
        const translated = item?.translations?.[0]?.text;
        if (!translated) {
            throw JSON.stringify(data);
        }
        return translated.trim();
    });
}

export function planBingBatches(texts, maxChars = 1400, maxSegments = 40) {
    const batches = [];
    let batch = [];
    let size = 0;
    for (const text of texts) {
        if (batch.length > 0 && (batch.length >= maxSegments || size + text.length > maxChars)) {
            batches.push(batch);
            batch = [];
            size = 0;
        }
        batch.push(text);
        size += text.length;
    }
    if (batch.length > 0) {
        batches.push(batch);
    }
    return batches;
}
