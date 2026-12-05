// 翻译请求的统一调度：并发闸门 + 429/5xx 退避重试 + 短时结果缓存。
//
// 背景：pot 原来每开一个翻译服务就独立发一次请求，没有任何节流和重试，
// 一批服务同时打出去很容易被对方判成刷接口（429），失败后界面只能靠用户手动点“重试”。
//
// 这里给出三件小工具，服务实现按需调用：
//   schedule(fn)        —— 全局并发上限 4，避免瞬时并发打满
//   withRetry(fn, opt)  —— 遇到 429 / 502 / 503 / 504 或网络错误时指数退避重试
//   cachedFetch(key, fn)—— 同一段文本短时间内的重复翻译直接命中缓存

import { debug } from 'tauri-plugin-log-api';

const MAX_CONCURRENT = 4;

let running = 0;
const waiting = [];

function acquire() {
    if (running < MAX_CONCURRENT) {
        running += 1;
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        waiting.push(resolve);
    });
}

function release() {
    const next = waiting.shift();
    if (next) {
        next();
    } else {
        running -= 1;
    }
}

export async function schedule(fn) {
    await acquire();
    try {
        return await fn();
    } finally {
        release();
    }
}

const RETRYABLE_STATUS = [429, 502, 503, 504];

function statusOf(err) {
    if (err === null || err === undefined) {
        return null;
    }
    if (typeof err === 'object' && typeof err.status === 'number') {
        return err.status;
    }
    const text = err.toString();
    const match = /(?:Http Status:\s*|status code:\s*)(\d{3})/i.exec(text);
    return match ? parseInt(match[1], 10) : null;
}

function isRetryable(err) {
    const status = statusOf(err);
    if (status === null) {
        // 没有状态码：网络层错误（断网、DNS、TLS、超时）可以重试
        const text = err === null || err === undefined ? '' : err.toString();
        return /error|fail|timeout|network|closed|reset|refused|econn/i.test(text);
    }
    return RETRYABLE_STATUS.includes(status);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// retries: 最多重试几次；baseDelay: 首次退避毫秒数（之后翻倍）
export async function withRetry(fn, { retries = 2, baseDelay = 600 } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await fn(attempt);
        } catch (e) {
            lastError = e;
            if (attempt === retries || !isRetryable(e)) {
                throw e;
            }
            const delay = baseDelay * Math.pow(2, attempt);
            debug(`[request] retry ${attempt + 1}/${retries} after ${delay}ms: ${e}`);
            await sleep(delay);
        }
    }
    throw lastError;
}

// ---- 短时缓存 ----
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 64;
const cache = new Map();

export function cacheKey(service, text, from, to) {
    return `${service}|${from}|${to}|${text}`;
}

export function getCached(key) {
    const hit = cache.get(key);
    if (!hit) {
        return null;
    }
    if (Date.now() - hit.time > CACHE_TTL) {
        cache.delete(key);
        return null;
    }
    // 命中后移到队尾，保持 LRU 顺序
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
}

export function setCached(key, value) {
    cache.set(key, { value, time: Date.now() });
    while (cache.size > CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        cache.delete(oldest);
    }
}

// 同一个 key 正在请求时，后续调用挂在同一个 Promise 上，避免重复发一遍
const inflight = new Map();

export async function dedupe(key, fn) {
    if (inflight.has(key)) {
        return await inflight.get(key);
    }
    const task = (async () => {
        try {
            const value = await fn();
            setCached(key, value);
            return value;
        } finally {
            inflight.delete(key);
        }
    })();
    inflight.set(key, task);
    return await task;
}

export function clearCache() {
    cache.clear();
    inflight.clear();
}
