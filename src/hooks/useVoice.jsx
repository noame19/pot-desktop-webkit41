import { useCallback } from 'react';
import { Command } from '@tauri-apps/api/shell';
import { appCacheDir, join } from '@tauri-apps/api/path';
import { writeBinaryFile, removeFile } from '@tauri-apps/api/fs';

import { osType } from '../utils/env';

// 语音播放。
//
// Linux 上 pot 用的是 WebKitGTK。实测这台机器（Fedora 44 + KDE + PipeWire）
// WebKit 的 WebAudio 根本出不了声：AudioContext 创建出来就是 suspended，
// resume() 之后状态变成 interrupted，播放时钟一直是 0。
// MuJing 在 Linux 上也是绕开浏览器音频、直接调系统程序发声的。
//
// 所以这里分两条路：
//   Linux   → 把音频写进缓存目录，交给系统播放器（pw-play / paplay / ffplay / mpv）
//   其它平台 → 继续用 WebAudio（原来那条路在 Windows / macOS 上是好的）

let audioContext = null;
let source = null;
let playing = false;
let activeChild = null;
let tempFiles = [];
let playToken = 0;

// 按优先级排列，谁先能出声就用谁
const LINUX_PLAYERS = [
    { name: 'pw-play', args: [] },
    { name: 'paplay', args: [] },
    { name: 'ffplay', args: ['-nodisp', '-autoexit', '-loglevel', 'quiet'] },
    { name: 'mpv', args: ['--no-video', '--really-quiet'] },
];

// 记住上一次成功的播放器，避免每次都从头发起失败的尝试
let preferredPlayer = null;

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

const cleanupFiles = () => {
    const list = tempFiles;
    tempFiles = [];
    for (const file of list) {
        removeFile(file).catch(() => {});
    }
};

const stopAll = () => {
    playToken += 1;
    if (source) {
        try {
            source.stop();
        } catch {
            // 已经播完了
        }
        source.disconnect();
        source = null;
    }
    if (activeChild) {
        activeChild.kill().catch(() => {});
        activeChild = null;
    }
    cleanupFiles();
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

// 跑一个播放器，返回它是否把音频正常播完
const run_player = (player, path, token) =>
    new Promise((resolve) => {
        let settled = false;
        let child = null;
        const finish = (ok) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(ok);
        };
        const command = new Command(player.name, [...player.args, path]);
        command.on('close', (payload) => {
            if (activeChild === child) {
                activeChild = null;
            }
            finish(!payload || payload.code === 0);
        });
        command.on('error', () => finish(false));
        command
            .spawn()
            .then((instance) => {
                if (token !== playToken) {
                    instance.kill().catch(() => {});
                    finish(false);
                    return;
                }
                child = instance;
                activeChild = instance;
            })
            .catch(() => finish(false));
    });

// 依次尝试可用的系统播放器，返回成功与否
const play_file = async (path, token) => {
    const ordered = preferredPlayer
        ? [
              ...LINUX_PLAYERS.filter((p) => p.name === preferredPlayer),
              ...LINUX_PLAYERS.filter((p) => p.name !== preferredPlayer),
          ]
        : LINUX_PLAYERS;
    for (const player of ordered) {
        if (token !== playToken) {
            return false;
        }
        const ok = await run_player(player, path, token);
        if (ok) {
            preferredPlayer = player.name;
            return true;
        }
    }
    return false;
};

const write_temp = async (bytes, index) => {
    const cacheDir = await appCacheDir();
    const path = await join(cacheDir, `pot_tts_${Date.now()}_${index}.mp3`);
    await writeBinaryFile(path, bytes);
    tempFiles.push(path);
    return path;
};

const play_linux = async (list, token) => {
    for (let i = 0; i < list.length; i++) {
        if (token !== playToken) {
            return;
        }
        const path = await write_temp(toBytes(list[i]), i);
        if (token !== playToken) {
            return;
        }
        const ok = await play_file(path, token);
        if (!ok) {
            throw new Error('No audio player could play the file');
        }
    }
    cleanupFiles();
};

const play_webaudio = async (list, token) => {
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
    if (buffers.length === 0) {
        throw new Error('Empty audio');
    }
    for (let i = 0; i < buffers.length; i++) {
        if (token !== playToken) {
            return;
        }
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
        if (i < buffers.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 60));
        }
    }
};

export const useVoice = () => {
    const playOrStop = useCallback(async (data) => {
        if (playing) {
            playing = false;
            stopAll();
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
        const token = (playToken += 1);
        try {
            if (osType === 'Linux') {
                await play_linux(list, token);
            } else {
                await play_webaudio(list, token);
            }
        } catch (e) {
            console.error(e);
        } finally {
            if (token === playToken) {
                playing = false;
            }
        }
    });

    return playOrStop;
};
