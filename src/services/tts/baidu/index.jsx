import { fetch } from '@tauri-apps/api/http';

// 百度翻译网页版自带的朗读接口，免密钥。
// 只支持中文、英文、日文、韩文；其它语言会返回 403。
export async function tts(text, lang, options = {}) {
    const spd = options?.config?.spd ?? 3;
    const url =
        'https://fanyi.baidu.com/gettts' +
        `?lan=${encodeURIComponent(lang)}&text=${encodeURIComponent(text)}&spd=${encodeURIComponent(spd)}&source=web`;

    const res = await fetch(url, {
        method: 'GET',
        // 返回音频字节流
        responseType: 3,
    });

    if (!res.ok) {
        throw `Http Request Error\nHttp Status: ${res.status}`;
    }
    const data = res.data;
    if (!data || (data.byteLength !== undefined && data.byteLength === 0)) {
        throw new Error('Empty audio response');
    }
    return data;
}

export * from './Config';
export * from './info';
