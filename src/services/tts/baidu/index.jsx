import { fetch } from '@tauri-apps/api/http';

import { schedule } from '../../../utils/request';

// 百度翻译网页版自带的朗读接口，免密钥。
// 只支持中文、英文、日文、韩文；其它语言会返回 403。
// 实测单次请求长度上限：中文约 400 字、英文超过 1000 仍正常，
// 这里统一按 CHUNK_LIMIT 切块，超长就分段并用数组返回（播放器会连播）。

const CHUNK_LIMIT = 300;

// 按标点尽量切在自然停顿处，实在没有标点就硬切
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

async function fetch_chunk(text, lang, spd) {
    const url =
        'https://fanyi.baidu.com/gettts' +
        `?lan=${encodeURIComponent(lang)}&text=${encodeURIComponent(text)}&spd=${encodeURIComponent(spd)}&source=web`;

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
    const spd = options?.config?.spd ?? 3;
    const chunks = split_chunks(text);
    if (chunks.length === 1) {
        return await fetch_chunk(chunks[0], lang, spd);
    }
    // 多段时按顺序连播
    return await Promise.all(chunks.map((c) => fetch_chunk(c, lang, spd)));
}

export * from './Config';
export * from './info';
