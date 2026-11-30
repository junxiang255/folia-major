import { currentTime } from '@/stores/motionSignals';
import { useHifiSettingsStore } from '@/stores/useHifiSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import { beginHifiTrack, hifiRouteFor } from './hifiPlayback';
import { hifiTransport } from './hifiTransport';

// src/services/hifi/hifiRemoteTakeover.ts
// 模组把一条远程地址交给 HiFi 引擎：曲目沿用当前正在播放的那一首（队列、歌词、封面都不动），只把声音改道到 mpv。
// 路由切换、Web 引擎让位由 beginHifiTrack 完成；载入好后这里负责开播——接管是"接着放"，不是"摆好等人按播放"。

export type HifiRemoteTakeoverErrorCode =
    | 'NO_SONG'
    | 'STAGE_PLAYING'
    | 'UNAVAILABLE'
    | 'LOAD_FAILED'
    | 'SUPERSEDED'
    | 'CANCELLED';

export type HifiRemoteTakeoverResult = { ok: true } | { ok: false; errorCode: HifiRemoteTakeoverErrorCode };

const REMOTE_FILE_NAME_FALLBACK = 'stream';

/**
 * 在线歌曲能不能走 HiFi（宿主自己播放时用，不需要模组）：开关打开、地址是 http(s)、
 * 宿主路由允许（平台支持、运行时在、没熔断）、不在外部舞台手里。加密流和 blob 地址拿不到可交出的直链，一律 false。
 */
export const canTakeOverOnlineSong = (url: string, songKey: string): boolean => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    if (usePlaybackStore.getState().activePlaybackContext === 'stage') return false;
    if (useHifiSettingsStore.getState().online !== true) return false;
    return hifiRouteFor('remote', songKey) === 'hifi';
};

/** 交给 mpv 的提示文件名：取 URL 的后缀，取不到时用歌曲 id。 */
export const hifiRemoteFileName = (url: string, fallbackId: string | number): string => {
    try {
        const path = new URL(url).pathname;
        const name = path.slice(path.lastIndexOf('/') + 1);
        if (name && name.includes('.')) return name;
    } catch {
        // 不是合法 URL：用 fallback。
    }
    return String(fallbackId);
};

/**
 * 接管当前歌曲：把它的声音换成 url 指向的远程流，从 startSec（不给时取当前播放位置）起播。
 *
 * 先在宿主自己的路由门上判一次（设置开关、平台支持、运行时、熔断、按歌回落），不通过就返回 UNAVAILABLE ——
 * 否则会出现"用户关掉了 HiFi，模组照样把设备独占起来"。
 * 没有在放的歌返回 NO_SONG；外部舞台持着播放器时返回 STAGE_PLAYING（接管会被路由守卫当场拆掉）。
 */
export const takeOverCurrentWithRemote = async ({
    url,
    fileName,
    startSec,
}: {
    url: string;
    fileName?: string;
    startSec?: number;
}): Promise<HifiRemoteTakeoverResult> => {
    const state = usePlaybackStore.getState();
    const song = state.currentSong;
    if (!song) return { ok: false, errorCode: 'NO_SONG' };
    if (state.activePlaybackContext === 'stage') return { ok: false, errorCode: 'STAGE_PLAYING' };
    if (hifiRouteFor('remote', getPlaybackSongKey(song)) !== 'hifi') return { ok: false, errorCode: 'UNAVAILABLE' };

    const trimmedName = typeof fileName === 'string' ? fileName.trim() : '';
    const requested = typeof startSec === 'number' && Number.isFinite(startSec) ? startSec : 0;
    const start = requested > 0 ? requested : Math.max(0, currentTime.get());
    const outcome = await beginHifiTrack({
        song,
        source: { kind: 'remote', url, fileName: trimmedName === '' ? REMOTE_FILE_NAME_FALLBACK : trimmedName },
        startSec: start,
    });
    if (outcome === 'failed') return { ok: false, errorCode: 'LOAD_FAILED' };
    if (outcome === 'cancelled') return { ok: false, errorCode: 'CANCELLED' };
    if (outcome === 'superseded') return { ok: false, errorCode: 'SUPERSEDED' };
    // 载入是暂停着做的（宿主所有起播都这样，开播归播放意图）：接管没有"意图"可言，这里直接开播。
    await hifiTransport.resume();
    console.info('[HiFi] remote take-over started', { origin: 'remote' });
    return { ok: true };
};
