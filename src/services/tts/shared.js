// TTS 服务共用的小工具。

// 文本里有没有真正能读出声的字符（文字 / 数字）。
// 百度对“。”“…”“***”这类纯标点会返回 200 的 HTML 错误页或 0 字节，
// 谷歌会直接返回 400。以前这些都被当成正常音频送进播放器，
// 播放器认不出就静默退出，用户只感觉“点了没反应”。现在提前给出明白的提示。
//
// 不用 \p{L} 这种 Unicode 属性转义：vite 的构建目标是 safari11，
// esbuild 碰到属性转义会直接报错，编译就过不去。这里用显式字符区间。
const SPEAKABLE = new RegExp(
    '[' +
        '0-9A-Za-z' + // 拉丁字母、数字
        '\\u00C0-\\u024F' + // 拉丁扩展（带音标）
        '\\u0370-\\u03FF' + // 希腊
        '\\u0400-\\u04FF' + // 西里尔
        '\\u0590-\\u05FF' + // 希伯来
        '\\u0600-\\u06FF' + // 阿拉伯
        '\\u0900-\\u097F' + // 天城文
        '\\u0E00-\\u0E7F' + // 泰文
        '\\u3040-\\u30FF' + // 日文假名
        '\\u3400-\\u4DBF' + // 汉字扩展 A
        '\\u4E00-\\u9FFF' + // 汉字基本区
        '\\uAC00-\\uD7AF' + // 韩文音节
        ']'
);

export const has_speakable = (text) => SPEAKABLE.test(text);

// Tauri 的二进制响应（responseType: 3）到前端是一串普通数字（number[]），
// 不是 Uint8Array / ArrayBuffer，所以没有 byteLength 属性。
// 以前写的是 data.byteLength === 0，条件永远不成立，空音频检查形同虚设。
export const to_audio_bytes = (data) => {
    if (!data) {
        throw new Error('Empty audio response');
    }
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength === 0) {
        throw new Error('Empty audio response');
    }
    return bytes;
};

export const EMPTY_TEXT_ERROR = '这段文本没有可朗读的内容（只有标点或符号）';
