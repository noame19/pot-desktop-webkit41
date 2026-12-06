import { useCallback } from 'react';
import { invoke } from '@tauri-apps/api/tauri';

import { osType } from '../utils/env';

// 语音播放。
//
// Linux 上 pot 用的是 WebKitGTK。实测这台机器（Fedora 44 + KDE + PipeWire）
// WebKit 的 WebAudio 根本出不了声：AudioContext 创建出来就是 suspended，
// resume() 之后状态变成 interrupted，播放时钟一直是 0。
// MuJing 在 Linux 上也是绕开浏览器音频、直接调系统程序发声的。
//
// 所以 Linux 走 Rust 侧的 play_audio 命令（音频先落临时文件，再交给
// ffplay / pw-play / paplay 播放，不需要 shell 权限）；其它平台继续用 WebAudio。
//
// play_audio 会等播放结束才返回，所以下面按顺序 await，多段才能真正连播；
// 中途用户再点一次会先触发 stop_linux 打断。

let audioContext = null;
let source = null;
let playing = false;
// 每次播放/停止都递一，旧的那一轮多段连播看到编号变了就自己退出，
// 否则用户中途再点一次后，被打断的那一轮还会接着播下一段。
let runId = 0;

const getContext = () => {
    if (audioContext === null) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        audioContext = new Ctx();
    }
    return audioContext;
};

export const warmupVoice = () => {
    if (osType === 'Linux') {
        return;
    }
    const context = getContext();
    if (context.state !== 'running') {
        context.resume().catch(() => {});
    }
};

const toBytes = (data) => {
    if (data instanceof Uint8Array) {
        return data;
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data);
    }
    return new Uint8Array(data);
};

const toBase64 = (bytes) => {
    const parts = [];
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + step)));
    }
    return window.btoa(parts.join(''));
};

const play_linux = async (list, myRun) => {
    for (const item of list) {
        if (myRun !== runId) {
            return;
        }
        const bytes = toBytes(item);
        if (bytes.byteLength === 0) {
            continue;
        }
        // play_audio 阻塞到这一段播完才返回，出错会抛到界面上
        await invoke('play_audio', { data: toBase64(bytes) });
    }
};

const stop_linux = () => {
    invoke('stop_audio').catch(() => {});
};

const play_webaudio = async (list) => {
    const context = getContext();
    if (context.state !== 'running') {
        await context.resume().catch(() => {});
    }
    const buffers = [];
    for (const item of list) {
        const bytes = toBytes(item);
        if (bytes.byteLength === 0) {
            continue;
        }
        buffers.push(await context.decodeAudioData(bytes.slice().buffer));
    }
    for (let i = 0; i < buffers.length; i++) {
        await new Promise((resolve) => {
            source = context.createBufferSource();
            source.buffer = buffers[i];
            source.connect(context.destination);
            source.onended = () => {
                source.disconnect();
                source = null;
                resolve();
            };
            source.start();
        });
    }
};

export const useVoice = () => {
    const playOrStop = useCallback(async (data) => {
        if (playing) {
            playing = false;
            // 作废正在进行的那一轮连播
            runId += 1;
            if (osType === 'Linux') {
                stop_linux();
            } else if (source) {
                try {
                    source.stop();
                } catch {
                    // 已经播完了
                }
                source.disconnect();
                source = null;
            }
            return;
        }
        if (!data) {
            return;
        }
        const list = (Array.isArray(data) ? data : [data]).filter(Boolean);
        if (list.length === 0) {
            return;
        }
        playing = true;
        runId += 1;
        const myRun = runId;
        try {
            if (osType === 'Linux') {
                await play_linux(list, myRun);
            } else {
                await play_webaudio(list);
            }
        } finally {
            // 只清自己这一轮的状态，不要盖掉后来者的
            if (myRun === runId) {
                playing = false;
            }
        }
    });

    return playOrStop;
};
