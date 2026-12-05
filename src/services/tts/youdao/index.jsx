import { fetch } from '@tauri-apps/api/http';

import { tts as baidu_tts } from '../baidu';

// 有道词典的发音接口（MuJing 项目里用的就是这条），免密钥。
// 音质最好，但服务端只准备了"词条级"音频：长句、多分句会返回 500
// ({"status":500,"msg":"returned null audio"})。
// 所以失败时自动降级到百度的整句合成（百度只支持中/英/日/韩，其它语言照原样报错）。

// 有道能用的语言里，百度也支持的这几个可以降级
const BAIDU_FALLBACK = new Set(['zh', 'en', 'jp', 'kor']);

async function youdao_tts(text, lang) {
    const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&le=${encodeURIComponent(lang)}`;

    const res = await fetch(url, {
        method: 'GET',
        // 返回音频字节流
        responseType: 3,
    });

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
    try {
        return await youdao_tts(text, lang);
    } catch (e) {
        if (!BAIDU_FALLBACK.has(lang)) {
            throw e;
        }
        // 长句用有道必然失败，直接交给百度整句合成
        return await baidu_tts(text, lang === 'jp' ? 'jp' : lang, options);
    }
}

export * from './Config';
export * from './info';
