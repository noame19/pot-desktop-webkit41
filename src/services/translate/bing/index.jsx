import { fetch } from '@tauri-apps/api/http';
import { parseBingResponse, planBingBatches } from './segments';

const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

async function requestBatch(texts, from, to) {
    const source = from === 'auto' ? '' : from;
    const url =
        'https://edge.microsoft.com/translate/translatetext' +
        `?from=${encodeURIComponent(source)}&to=${encodeURIComponent(to)}&isEnterpriseClient=false`;
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            'User-Agent': UA,
        },
        body: {
            type: 'Json',
            payload: texts,
        },
    });
    if (!res.ok) {
        throw `Http Request Error\nHttp Status: ${res.status}\n${JSON.stringify(res.data)}`;
    }
    return parseBingResponse(res.data, texts.length);
}

export async function translate(text, from, to) {
    const [translated] = await requestBatch([text], from, to);
    return translated;
}

export async function translateSegments(texts, from, to) {
    const out = [];
    for (const batch of planBingBatches(texts)) {
        out.push(...(await requestBatch(batch, from, to)));
    }
    return out;
}

export const batchLimit = 1400;
export const batchMaxSegments = 40;

export * from './Config';
export * from './info';
