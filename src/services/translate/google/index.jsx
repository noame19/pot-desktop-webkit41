import { fetch } from '@tauri-apps/api/http';

import { schedule, withRetry } from '../../../utils/request';

// Google 翻译。
//
// 2026 年起老的免费接口 `translate_a/single?client=gtx` 会被 302 到
// https://www.google.com/sorry/index 并返回 429，表现为"动不动就限流"。
// 改用浏览器翻译扩展（Traduzir-paginas-web）在用的官方 HTML 翻译接口：
//   POST https://translate-pa.googleapis.com/v1/translateHtml
// 它需要 X-goog-api-key 头，key 就明写在 Google 自己的翻译脚本里。
// 这条路只吃 HTML 片段，因此把文本包在 <pre> 里以保留换行。
//
// 请求体是 protobuf 风格的 JSON：
//   [ [ [html], sourceLanguage, targetLanguage ], "te" ]
// 返回：
//   [ [translatedHtml], [detectedLanguage] ]
const ENDPOINT = 'https://translate-pa.googleapis.com/v1/translateHtml';

// Google 翻译页面脚本里内置的 key，页面加载时也会从脚本里现抓同名 key。
// 这里放一份作为兜底，省掉一次额外请求。
const FALLBACK_KEY = 'AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520';

// 一次请求的原文上限（字符），超过就分批，避免单次 body 过大
const REQUEST_LIMIT = 4000;

// 一次请求最多带几段。段数多了 Google 容易把 <a> 标记错配，导致译文与原文对不上
const SEGMENT_LIMIT = 10;

const htmlEscape = (text) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const htmlUnescape = (text) =>
    text
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&');

function build_body(html, from, to) {
    return JSON.stringify([[[html], from, to], 'te']);
}

// 把若干段文本拼成一个 <pre>，多段时用 <a i=N> 包住，返回结果可以按 N 拆回
function pack(texts) {
    if (texts.length === 1) {
        return `<pre>${htmlEscape(texts[0])}</pre>`;
    }
    return `<pre>${texts.map((text, index) => `<a i=${index}>${htmlEscape(text)}</a>`).join('')}</pre>`;
}

// 从 <pre> 里按 <a i=N> 拆回各段，并检查 index 是否严格是 0..n-1
// （Google 遇到重复句、相似句时会合并或错配 <a> 标记，这时必须退回整段翻译）
function unpack(html, expected) {
    const inner = html.replace(/^<pre[^>]*>/, '').replace(/<\/pre>$/, '');
    const matches = [...inner.matchAll(/<a i=(\d+)>([\s\S]*?)<\/a>/g)];
    if (matches.length === 0) {
        return { ok: expected === 1, texts: [htmlUnescape(inner.replace(/<[^>]+>/g, ''))] };
    }
    const indexed = new Map();
    for (const match of matches) {
        const index = parseInt(match[1], 10);
        const text = htmlUnescape(match[2].replace(/<[^>]+>/g, ''));
        // 同一 index 可能出现多次（Google 会把一句话拆开再合）
        indexed.set(index, (indexed.get(index) ?? '') + text);
    }
    const keys = [...indexed.keys()].sort((a, b) => a - b);
    const sequential = keys.length === expected && keys.every((key, i) => key === i);
    return {
        ok: sequential,
        texts: keys.map((key) => indexed.get(key)),
    };
}

async function request_html(html, from, to) {
    const body = build_body(html, from, to);
    const res = await withRetry(
        () =>
            schedule(async () => {
                const r = await fetch(ENDPOINT, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json+protobuf',
                        'X-goog-api-key': FALLBACK_KEY,
                    },
                    body: {
                        type: 'Text',
                        payload: body,
                    },
                });
                if (!r.ok) {
                    const e = new Error(`Http Request Error\nHttp Status: ${r.status}\n${JSON.stringify(r.data)}`);
                    e.status = r.status;
                    throw e;
                }
                return r.data;
            }),
        { retries: 1, baseDelay: 800 }
    );

    let data = res;
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch {
            throw new Error(`Unexpected response: ${data.slice(0, 120)}`);
        }
    }
    if (!Array.isArray(data) || !Array.isArray(data[0]) || typeof data[0][0] !== 'string') {
        throw new Error(`Unexpected response: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return data[0][0];
}

// 单段翻译：按字符和段数预算切块；块内若 Google 没能逐段对齐，就二分重试
async function translate_texts(texts, from, to) {
    const out = [];

    const run_bucket = async (bucket) => {
        const html = await request_html(pack(bucket), from, to);
        const { ok, texts: pieces } = unpack(html, bucket.length);
        if (ok && pieces.length === bucket.length) {
            out.push(...pieces);
            return;
        }
        if (bucket.length === 1) {
            // 单句也拿不到对齐标记：就把整段结果当作译文
            out.push(pieces.join(''));
            return;
        }
        // 无法对齐就切半再试，保证返回顺序与原文一一对应
        const mid = Math.floor(bucket.length / 2);
        await run_bucket(bucket.slice(0, mid));
        await run_bucket(bucket.slice(mid));
    };

    let bucket = [];
    let size = 0;
    const flush = async () => {
        if (bucket.length === 0) {
            return;
        }
        const pending = bucket;
        bucket = [];
        size = 0;
        await run_bucket(pending);
    };
    for (const text of texts) {
        if (bucket.length >= SEGMENT_LIMIT || (bucket.length > 0 && size + text.length > REQUEST_LIMIT)) {
            await flush();
        }
        bucket.push(text);
        size += text.length;
    }
    await flush();
    return out;
}

export async function translate(text, from, to) {
    const [translated] = await translate_texts([text], from, to);
    return translated.trim();
}

// 逐句翻译：和传入的 texts 一一对应返回，供原文/译文对齐高亮使用
export async function translateSegments(texts, from, to) {
    const result = await translate_texts(texts, from, to);
    return result.map((text) => text.trim());
}

export const batchLimit = 4000;
export const batchMaxSegments = 120;

export * from './Config';
export * from './info';
