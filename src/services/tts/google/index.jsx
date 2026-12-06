import { fetch } from '@tauri-apps/api/http';

import { schedule } from '../../../utils/request';
import { EMPTY_TEXT_ERROR, has_speakable, to_audio_bytes } from '../shared';

// 谷歌翻译的朗读接口，免密钥。
// 优点：覆盖所有翻译语种、音质稳定、单次 200 字以内几乎不会失败；
// 缺点：单次请求超过 200 字会直接 400，所以必须切块。
// 这条接口和翻译接口是分开的，翻译接口 429 的时候它通常还是好的。

// 留点余量，200 是硬上限
const CHUNK_LIMIT = 180;

export function split_chunks(text, limit = CHUNK_LIMIT) {
    const trimmed = text.trim();
    if (trimmed.length <= limit) {
        return has_speakable(trimmed) ? [trimmed] : [];
    }
    const sentences = trimmed.split(/(?<=[，。！？；,.!?;\n、：:])/).filter((s) => has_speakable(s));
    const chunks = [];
    let current = '';
    for (const sentence of sentences) {
        if (sentence.length > limit) {
            if (current !== '') {
                chunks.push(current);
                current = '';
            }
            for (let i = 0; i < sentence.length; i += limit) {
                const piece = sentence.slice(i, i + limit);
                if (has_speakable(piece)) {
                    chunks.push(piece);
                }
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
    return chunks;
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
    return to_audio_bytes(res.data);
}

export async function tts(text, lang, options = {}) {
    void options;
    const chunks = split_chunks(text);
    if (chunks.length === 0) {
        throw new Error(EMPTY_TEXT_ERROR);
    }
    if (chunks.length === 1) {
        return await fetch_chunk(chunks[0], lang);
    }
    // 多段时按顺序取，播放器按顺序连播
    const list = [];
    for (const chunk of chunks) {
        list.push(await fetch_chunk(chunk, lang));
    }
    return list;
}

export * from './Config';
export * from './info';
