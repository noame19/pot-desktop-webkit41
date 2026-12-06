import { useCallback } from 'react';

// WebKitGTK（Linux 上 pot 用的就是它）有一条 autoplay 策略：
// 在用户手势之前创建的 AudioContext 会一直处于 suspended 状态，
// 这时候 source.start() 不报错，但一个字节的声音都不会出来。
// 原来的代码在模块加载时就 new 了 AudioContext，之后再也没 resume()，
// 于是"下载音频成功、解码成功、就是没声音"。
// 这里改成：懒创建 + 在第一次用户手势时立刻 resume + 播放前再兜底 resume。

let audioContext = null;
let source = null;
let gestureBound = false;
let playing = false;

const getContext = () => {
    if (audioContext === null) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        audioContext = new Ctx();
        document.addEventListener('pointerdown', unlock, { capture: true });
        document.addEventListener('keydown', unlock, { capture: true });
        gestureBound = true;
    }
    return audioContext;
};

function unlock() {
    if (audioContext && audioContext.state !== 'running') {
        audioContext.resume().catch(() => {});
    }
    if (gestureBound && audioContext && audioContext.state === 'running') {
        document.removeEventListener('pointerdown', unlock, { capture: true });
        document.removeEventListener('keydown', unlock, { capture: true });
        gestureBound = false;
    }
}

// 给按钮用：在用户点击的同一个同步调用栈里把音频上下文唤醒，
// 这样后面 await 网络请求回来再播放时，上下文已经是 running 了。
export const warmupVoice = () => {
    const context = getContext();
    if (context.state !== 'running') {
        context.resume().catch(() => {});
    }
};

export const useVoice = () => {
    const playOrStop = useCallback(async (data) => {
        if (playing) {
            // 如果正在播放，停止播放
            playing = false;
            if (source) {
                try {
                    source.stop();
                } catch {
                    // 已经播完了，忽略
                }
                source.disconnect();
                source = null;
            }
            return;
        }
        if (!data) {
            throw new Error('Empty audio');
        }
        const context = getContext();
        if (context.state !== 'running') {
            // 兜底：如果还没被手势唤醒，这里再试一次
            await context.resume().catch(() => {});
        }
        // 有道长句会被切成多段，逐段连播
        const list = Array.isArray(data) ? data : [data];
        const buffers = [];
        for (const item of list) {
            if (!item) continue;
            const bytes = item instanceof Uint8Array ? item : new Uint8Array(item);
            if (bytes.byteLength === 0) continue;
            buffers.push(await context.decodeAudioData(bytes.slice().buffer));
        }
        if (buffers.length === 0) {
            throw new Error('Empty audio');
        }
        playing = true;
        let index = 0;
        const playNext = () => {
            if (!playing || index >= buffers.length) {
                playing = false;
                source = null;
                return;
            }
            source = context.createBufferSource();
            source.buffer = buffers[index++];
            source.connect(context.destination);
            source.onended = () => {
                source.disconnect();
                // 段与段之间有一点静音更自然，也让解码器喘口气
                setTimeout(playNext, 60);
            };
            source.start();
        };
        playNext();
    });

    return playOrStop;
};
