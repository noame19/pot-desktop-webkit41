import { fetch } from '@tauri-apps/api/http';

import { schedule, withRetry } from '../../../utils/request';

// 微软 Edge 浏览器内置翻译接口。
// 2026-08 起微软下线了旧的 token 接口（https://edge.microsoft.com/translate/auth 返回 404），
// 改成同域名下免鉴权的 translatetext 端点：直接 POST 文本数组即可。
// 参考：https://github.com/zhp2333/pot-app-translate-plugin-edge-translate
//
// 注意 body 必须写成 { type: 'Json', payload: [...] }，这是 Tauri http 层的
// Body 枚举格式。直接传数组或裸对象会让 Rust 端 serde 解析失败，报
// "unknown variant `...`, expected one of `Form`, `Json`, `Text`, `Bytes`"。
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

// 单次请求最多带多少段，太多会被接口拒绝
const BATCH_LIMIT = 40;

function build_url(from, to) {
    // 该接口不接受 from=auto，留空即为自动识别
    const source = from === 'auto' ? '' : from;
    return (
        'https://edge.microsoft.com/translate/translatetext' +
        `?from=${encodeURIComponent(source)}&to=${encodeURIComponent(to)}&isEnterpriseClient=false`
    );
}

// texts 是字符串数组，返回同样长度的译文数组
async function translate_batch(texts, from, to) {
    const out = [];
    for (let i = 0; i < texts.length; i += BATCH_LIMIT) {
        const chunk = texts.slice(i, i + BATCH_LIMIT);
        const res = await withRetry(
            () =>
                schedule(async () => {
                    const r = await fetch(build_url(from, to), {
                        method: 'POST',
                        headers: {
                            'content-type': 'application/json',
                            // 不带浏览器 UA 会返回 400 "Client Browser Version not supported"
                            'User-Agent': UA,
                        },
                        // 该端点接受字符串数组，返回结果按位置一一对应
                        body: {
                            type: 'Json',
                            payload: chunk,
                        },
                    });
                    if (!r.ok) {
                        const e = new Error(`Http Request Error\nHttp Status: ${r.status}\n${JSON.stringify(r.data)}`);
                        e.status = r.status;
                        throw e;
                    }
                    return r.data;
                }),
            { retries: 2 }
        );

        if (!Array.isArray(res)) {
            throw JSON.stringify(res);
        }
        for (const item of res) {
            const translated = item?.translations?.[0]?.text;
            if (!translated) {
                throw JSON.stringify(item);
            }
            out.push(translated.trim());
        }
    }

    if (out.length !== texts.length) {
        throw new Error(`Segment count mismatch: sent ${texts.length}, got ${out.length}`);
    }
    return out;
}

export async function translate(text, from, to) {
    const [translated] = await translate_batch([text], from, to);
    return translated;
}

// 逐句翻译：和传入的 texts 一一对应返回，供原文/译文对齐高亮使用
export async function translateSegments(texts, from, to) {
    return await translate_batch(texts, from, to);
}

export const batchLimit = 4000;
export const batchMaxSegments = 120;

export * from './Config';
export * from './info';
