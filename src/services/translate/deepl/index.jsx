import { fetch, Body } from '@tauri-apps/api/http';

import { schedule, withRetry } from '../../../utils/request';

export async function translate(text, from, to, options = {}) {
    const config = options.config ?? {};

    const serviceType = config['type'] ?? 'free';
    if (serviceType === 'free') {
        return translate_by_free(text, from, to);
    } else if (serviceType === 'api') {
        return translate_by_key(text, from, to, config.authKey);
    } else if (serviceType === 'deeplx') {
        return translate_by_deeplx(text, from, to, config.customUrl);
    } else {
        return translate_by_free(text, from, to);
    }
}

// DeepL 免费通道。
// 2026 年起旧的 www2.deepl.com/jsonrpc（LMT_handle_texts）会返回
// "You're using an older version of DeepL" 占位文本，不再给译文。
// 改用官方 Chrome 扩展 / iOS app 走的 oneshot 免鉴权端点。
// 参考：https://github.com/OwO-Network/DeepLX（v1.2.0 起同样迁移到这里）
async function translate_by_free(text, from, to) {
    const [translated] = await translate_free_batch([text], from, to);
    return translated;
}

// 免费通道一次可以带多段文本，返回按位置对应的译文数组
async function translate_free_batch(texts, from, to) {
    const url = 'https://oneshot-free.www.deepl.com/v1/translate';

    const total = texts.reduce((sum, t) => sum + t.length, 0);
    // 该端点匿名调用硬上限 1500 字符，超了直接 400
    if (total > 1500) {
        throw `Text too long: ${total} characters (free channel limit is 1500)`;
    }

    const body = {
        text: texts,
        target_lang: normalize_target_lang(to),
    };
    if (from !== 'auto' && from !== '') {
        body['source_lang'] = normalize_source_lang(from);
    }

    let res = await withRetry(
        () =>
            schedule(async () => {
                const r = await fetch(url, {
                    method: 'POST',
                    body: Body.json(body),
                    headers: {
                        'Content-Type': 'application/json',
                        // 这个端点会拦 HTTP/1.1 请求里"什么都接受"的 Accept 头，
                        // 返回 429。Tauri 的 http 层走的是 HTTP/1.1 且默认发
                        // `Accept: */*`，所以必须显式覆盖成一个具体类型。
                        // 实测 HTTP/1.1 + `Accept: */*` → 429，
                        // HTTP/1.1 + `Accept: application/json` → 200。
                        Accept: 'application/json',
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

    const translations = res?.translations;
    if (!Array.isArray(translations)) {
        throw JSON.stringify(res);
    }
    const out = translations.map((t) => (t?.text ?? '').trim());
    if (out.length !== texts.length) {
        throw `Segment count mismatch: sent ${texts.length}, got ${out.length}`;
    }
    return out;
}

// 逐句翻译，供原文/译文对齐高亮使用
export async function translateSegments(texts, from, to, options = {}) {
    const config = options.config ?? {};
    const serviceType = config?.['type'] ?? 'free';

    if (serviceType === 'api') {
        return await translate_key_batch(texts, from, to, config.authKey);
    }
    if (serviceType === 'deeplx') {
        // 自建 deeplx 接口只保证单段可用，逐段串行发，避免把自建服务打崩
        const out = [];
        for (const text of texts) {
            out.push(await translate_by_deeplx(text, from, to, config.customUrl));
        }
        return out;
    }

    const out = [];
    // 每批控制在 1500 字符以内
    let batch = [];
    let size = 0;
    const flush = async () => {
        if (batch.length === 0) {
            return;
        }
        out.push(...(await translate_free_batch(batch, from, to)));
        batch = [];
        size = 0;
    };
    for (const text of texts) {
        if (batch.length > 0 && size + text.length > 1200) {
            await flush();
        }
        batch.push(text);
        size += text.length;
    }
    await flush();
    return out;
}

export const batchLimit = 1400;
export const batchMaxSegments = 40;

// oneshot 端点只认小写语言码，且对大小写错误不报错——会直接把原文返回。
// 特例：中文必须写 zh-Hans / zh-Hant，葡语必须写 pt-PT / pt-BR。
function normalize_target_lang(to) {
    const upper = (to || '').toUpperCase();
    if (upper === 'ZH' || upper === 'ZH-HANS') {
        return 'zh-Hans';
    }
    if (upper === 'ZH-HANT') {
        return 'zh-Hant';
    }
    if (upper === 'PT-PT') {
        return 'pt-PT';
    }
    if (upper === 'PT-BR') {
        return 'pt-BR';
    }
    return upper.toLowerCase();
}

function normalize_source_lang(from) {
    return normalize_target_lang(from);
}
async function translate_by_deeplx(text, from, to, url) {
    let res = await fetch(url, {
        method: 'POST',
        body: Body.json({
            source_lang: from,
            target_lang: to,
            text: text,
        }),
    });

    if (res.ok) {
        const result = res.data;
        if (result['data']) {
            return result['data'];
        } else {
            throw JSON.stringify(result);
        }
    } else {
        throw `Http Request Error\nHttp Status: ${res.status}\n${JSON.stringify(res.data)}`;
    }
}

async function translate_by_key(text, from, to, key) {
    const [translated] = await translate_key_batch([text], from, to, key);
    return translated;
}

// 官方 api 同样支持一次传多段，返回按位置对应
async function translate_key_batch(texts, from, to, key) {
    const headers = {
        'Content-Type': 'application/json',
        Authorization: `DeepL-Auth-Key ${key}`,
    };
    let body = {
        text: texts,
        target_lang: to,
    };
    if (from !== 'auto') {
        body['source_lang'] = from;
    }
    let url;
    if (key.endsWith(':fx')) {
        url = 'https://api-free.deepl.com/v2/translate';
    } else if (key.endsWith(':dp')) {
        url = 'https://api.deepl-pro.com/v2/translate';
    } else {
        url = 'https://api.deepl.com/v2/translate';
    }
    let res = await withRetry(
        () =>
            schedule(async () => {
                const r = await fetch(url, {
                    method: 'POST',
                    body: Body.json(body),
                    headers: headers,
                });
                if (!r.ok) {
                    const e = new Error(
                        r.data?.error?.message ??
                            `Http Request Error\nHttp Status: ${r.status}\n${JSON.stringify(r.data)}`
                    );
                    e.status = r.status;
                    throw e;
                }
                return r.data;
            }),
        { retries: 2 }
    );

    const translations = res?.translations;
    if (!Array.isArray(translations)) {
        throw new Error(JSON.stringify(res));
    }
    return translations.map((t) => (t?.text ?? '').trim());
}

export * from './Config';
export * from './info';
