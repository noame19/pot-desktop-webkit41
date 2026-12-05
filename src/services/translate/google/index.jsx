import { Body, fetch } from '@tauri-apps/api/http';

import { schedule, withRetry } from '../../../utils/request';

// 谷歌翻译。
//
// 2026 年起 translate_a/single 的 client=gtx 会被大量判成刷接口：GET 请求频繁返回
// 302 跳 https://www.google.com/sorry/ 或直接 429。实测两条通道仍然可用：
//   1. POST 表单（参数放 URL，q 放 body）—— 绕开 URL 长度限制，也基本不触发限流；
//   2. 浏览器词典用的 client=dict-chrome-ex，行为与 gtx 一致。
// 所以这里改成：短文本走 GET，长文本一律 POST；client 用 dict-chrome-ex。
// 另外单句翻译之外还提供 translateSegments（逐句批量），用于原文/译文对齐高亮。
const CLIENT = 'dict-chrome-ex';

// translate_a/single 的公共参数（含词典、音标、例句）
const SINGLE_QUERY =
    'dt=at&dt=bd&dt=ex&dt=ld&dt=md&dt=qca&dt=rw&dt=rm&dt=ss&dt=t' +
    '&hl=zh-CN&ie=UTF-8&oe=UTF-8&otf=1&ssel=0&tsel=0&kc=7';

// 超过这个长度就走 POST，避免 URL 过长被拒
const POST_THRESHOLD = 600;

function normalize_url(custom_url) {
    let url = custom_url;
    if (url === undefined || url === '' || url === null) {
        url = 'https://translate.google.com';
    }
    if (!url.startsWith('http')) {
        url = 'https://' + url;
    }
    while (url.endsWith('/')) {
        url = url.slice(0, -1);
    }
    return url;
}

function check_response(res) {
    // 被限流时谷歌会 302 到 sorry 页，tauri 的 http 会跟随重定向，最终拿到 200 的 HTML
    if (typeof res.data === 'string' && res.data.includes('google.com/sorry')) {
        const e = new Error('Google rate limited (sorry page)');
        e.status = 429;
        throw e;
    }
    if (!res.ok) {
        const e = new Error(`Http Request Error\nHttp Status: ${res.status}\n${JSON.stringify(res.data)}`);
        e.status = res.status;
        throw e;
    }
    if (!Array.isArray(res.data)) {
        throw new Error(`Unexpected response: ${JSON.stringify(res.data).slice(0, 200)}`);
    }
    return res.data;
}

async function request_single(text, from, to, base_url) {
    const use_post = text.length > POST_THRESHOLD;
    const query_url =
        `${base_url}/translate_a/single?${SINGLE_QUERY}&client=${CLIENT}` +
        `&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}`;

    return await schedule(async () => {
        const res = use_post
            ? await fetch(query_url, {
                  method: 'POST',
                  headers: { 'content-type': 'application/x-www-form-urlencoded' },
                  body: Body.text(`q=${encodeURIComponent(text)}`),
              })
            : await fetch(`${query_url}&q=${encodeURIComponent(text)}`, {
                  method: 'GET',
                  headers: { 'content-type': 'application/json' },
              });
        return check_response(res);
    });
}

// 一段话被切成多句时，谷歌会按句子拆开返回，每项 [译文, 原文, ...]
function parse_sentences(result) {
    const sentences = [];
    if (result && Array.isArray(result[0])) {
        for (const r of result[0]) {
            if (Array.isArray(r) && typeof r[0] === 'string') {
                sentences.push({ target: r[0], source: typeof r[1] === 'string' ? r[1] : null });
            }
        }
    }
    return sentences;
}

function parse_dictionary(result) {
    const target = { pronunciations: [], explanations: [], associations: [], sentence: [] };
    // 发音
    if (result[0] && result[0][1] && result[0][1][3]) {
        target.pronunciations.push({ symbol: result[0][1][3], voice: '' });
    }
    // 释义
    for (const item of result[1]) {
        target.explanations.push({
            trait: item[0],
            explains: (item[2] ?? []).map((x) => x[0]),
        });
    }
    // 例句
    if (result[13]) {
        for (const item of result[13][0]) {
            target.sentence.push({ source: item[0] });
        }
    }
    return target;
}

export async function translate(text, from, to, options = {}) {
    const base_url = normalize_url((options.config ?? {}).custom_url);

    const result = await withRetry(() => request_single(text, from, to, base_url), { retries: 1 });

    // 词典模式：单词查询时谷歌会额外给释义
    if (result[1]) {
        return parse_dictionary(result);
    }

    const sentences = parse_sentences(result);
    if (sentences.length === 0) {
        return '';
    }
    return sentences
        .map((s) => s.target)
        .join('')
        .trim();
}

// 逐句翻译，返回和传入 texts 一一对应的译文数组。
// 用的是 translate_a/t（浏览器词典接口），支持一次带多个 q，不会像 single 那样被拆碎。
const MULTI_Q_ENCODED_BUDGET = 1400;

export async function translateSegments(texts, from, to, options = {}) {
    const base_url = normalize_url((options.config ?? {}).custom_url);
    const out = [];

    let batch = [];
    let encoded_length = 0;

    const flush = async () => {
        if (batch.length === 0) {
            return;
        }
        const qs = batch.map((t) => `q=${encodeURIComponent(t)}`).join('&');
        const url = `${base_url}/translate_a/t?client=${CLIENT}&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(
            to
        )}&${qs}`;
        const res = await withRetry(
            () =>
                schedule(async () => {
                    const r = await fetch(url, {
                        method: 'GET',
                        headers: { 'content-type': 'application/json' },
                    });
                    return check_response(r);
                }),
            { retries: 2 }
        );
        // sl=auto 时每项是 [译文, 检测语言]；sl 固定时每项直接是译文字符串
        for (const item of res) {
            if (Array.isArray(item)) {
                out.push(typeof item[0] === 'string' ? item[0] : '');
            } else {
                out.push(typeof item === 'string' ? item : '');
            }
        }
        batch = [];
        encoded_length = 0;
    };

    for (const text of texts) {
        const cost = encodeURIComponent(text).length + 3;
        if (batch.length > 0 && encoded_length + cost > MULTI_Q_ENCODED_BUDGET) {
            await flush();
        }
        batch.push(text);
        encoded_length += cost;
    }
    await flush();

    if (out.length !== texts.length) {
        throw new Error(`Segment count mismatch: sent ${texts.length}, got ${out.length}`);
    }
    return out.map((t) => t.trim());
}

export const batchLimit = 3000;
export const batchMaxSegments = 120;

export * from './Config';
export * from './info';
