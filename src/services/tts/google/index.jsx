import { fetch } from '@tauri-apps/api/http';

import { schedule } from '../../../utils/request';

// 谷歌翻译的朗读接口，免密钥。
// 优点：覆盖所有翻译语种、音质稳定、单次 200 字以内几乎不会失败；
// 缺点：单次请求超过 200 字会直接 400，所以必须切块。
// 这条接口和翻译接口是分开的，翻译接口 429 的时候它通常还是好的。

// 留点余量，200 是硬上限
const CHUNK_LIMIT = 180;

export function split_chunks(text, limit = CHUNK_LIMIT) {
    const trimmed = text.trim();
    if (trimmed.length <= limit) {
        return [trimmed];
    }
    const sentences = trimmed.split(/(?<=[，。！？；,.!?;\n、：:])/).filter((s) => s.trim() !== '');
    const chunks = [];
    let current = '';
    for (const sentence of sentences) {
        if (sentence.length > limit) {
            if (current !== '') {
                chunks.push(current);
                current = '';
            }
            for (let i = 0; i < sentence.length; i += limit) {
                chunks.push(sentence.slice(i, i + limit));
            }
            continue;
        }
        if (current.length + sentence.length > limit) {
            chunks.push(current);
            current = sentence;
        } else {
            current += sentence;
        }
    }
    if (current !== '') {
        chunks.push(current);
    }
    return chunks.length > 0 ? chunks : [trimmed];
}

async function fetch_chunk(text, lang) {
    const url =
        'https://translate.googleapis.com/translate_tts' +
        `?ie=UTF-8&client=gtx&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(text)}`;

    const res = await schedule(() =>
        fetch(url, {
            method: 'GET',
            // 返回音频字节流
            responseType: 3,
        })
    );

    if (!res.ok) {
        const e = new Error(`Http Request Error\nHttp Status: ${res.status}`);
        e.status = res.status;
        throw e;
    }
    const data = res.data;
    if (!data || (data.byteLength !== undefined && data.byteLength === 0)) {
        throw new Error('Empty audio response');
    }
    return data;
}

export async function tts(text, lang, options = {}) {
    void options;
    const chunks = split_chunks(text);
    if (chunks.length === 1) {
        return await fetch_chunk(chunks[0], lang);
    }
    // 多段时按顺序连播
    return await Promise.all(chunks.map((c) => fetch_chunk(c, lang)));
}

export * from './Config';
export * from './info';
