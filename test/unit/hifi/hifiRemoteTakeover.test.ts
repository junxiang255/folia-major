import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    state: {
        currentSong: null as unknown,
        activePlaybackContext: 'main' as string,
    },
    begin: vi.fn(),
    route: vi.fn((_kind: unknown, _songKey: unknown): string => 'hifi'),
    resume: vi.fn(async () => {}),
    settings: { online: true } as { online: boolean },
}));

vi.mock('@/stores/motionSignals', () => ({ currentTime: { get: () => 42 } }));
vi.mock('@/stores/useHifiSettingsStore', () => ({ useHifiSettingsStore: { getState: () => h.settings } }));
vi.mock('@/stores/usePlaybackStore', () => ({ usePlaybackStore: { getState: () => h.state } }));
vi.mock('@/utils/appPlaybackGuards', () => ({ getPlaybackSongKey: () => 'song-key' }));
vi.mock('@/services/hifi/hifiPlayback', () => ({
    beginHifiTrack: (options: unknown) => h.begin(options),
    hifiRouteFor: (kind: unknown, songKey: unknown) => h.route(kind, songKey),
}));
vi.mock('@/services/hifi/hifiTransport', () => ({ hifiTransport: { resume: () => h.resume() } }));

import { canTakeOverOnlineSong, takeOverCurrentWithRemote } from '@/services/hifi/hifiRemoteTakeover';

// test/unit/hifi/hifiRemoteTakeover.test.ts
// The mod-facing take-over: when it refuses, and what it does to the engine when it goes through.

const song = { id: 1, name: 'Song' };

const call = (overrides: { url?: string; fileName?: string; startSec?: number } = {}) => (
    takeOverCurrentWithRemote({ url: 'https://example.test/a.flac', ...overrides })
);

beforeEach(() => {
    h.state.currentSong = song;
    h.state.activePlaybackContext = 'main';
    h.begin.mockReset();
    h.route.mockReset();
    h.route.mockReturnValue('hifi');
    h.resume.mockClear();
});

describe('takeOverCurrentWithRemote', () => {
    it('refuses without a song, before touching the engine', async () => {
        h.state.currentSong = null;
        expect(await call()).toEqual({ ok: false, errorCode: 'NO_SONG' });
        expect(h.begin).not.toHaveBeenCalled();
    });

    it('refuses while an external stage holds the player', async () => {
        h.state.activePlaybackContext = 'stage';
        expect(await call()).toEqual({ ok: false, errorCode: 'STAGE_PLAYING' });
        expect(h.begin).not.toHaveBeenCalled();
    });

    it('refuses when the host route gate says web, so a mod cannot override the HiFi switch', async () => {
        h.route.mockReturnValue('web');
        expect(await call()).toEqual({ ok: false, errorCode: 'UNAVAILABLE' });
        expect(h.begin).not.toHaveBeenCalled();
        expect(h.route).toHaveBeenCalledWith('remote', 'song-key');
    });

    it('starts at the current position when the mod gives none', async () => {
        h.begin.mockResolvedValue('ready');
        expect(await call()).toEqual({ ok: true });
        expect(h.begin).toHaveBeenCalledWith({
            song,
            source: { kind: 'remote', url: 'https://example.test/a.flac', fileName: 'stream' },
            startSec: 42,
        });
        expect(h.resume).toHaveBeenCalledTimes(1);
    });

    it('keeps an explicit start position and file name', async () => {
        h.begin.mockResolvedValue('ready');
        await call({ startSec: 12.5, fileName: 'a.flac' });
        expect(h.begin).toHaveBeenCalledWith({
            song,
            source: { kind: 'remote', url: 'https://example.test/a.flac', fileName: 'a.flac' },
            startSec: 12.5,
        });
    });

    it('reports a refused load and does not start playback', async () => {
        h.begin.mockResolvedValue('failed');
        expect(await call()).toEqual({ ok: false, errorCode: 'LOAD_FAILED' });
        expect(h.resume).not.toHaveBeenCalled();
    });

    it('reports a take-over that a newer one replaced', async () => {
        h.begin.mockResolvedValue('superseded');
        expect(await call()).toEqual({ ok: false, errorCode: 'SUPERSEDED' });
        expect(h.resume).not.toHaveBeenCalled();
    });
});

describe('canTakeOverOnlineSong', () => {
    it('only for http(s) addresses while the online switch is on and the route says hifi', () => {
        expect(canTakeOverOnlineSong('https://example.test/a.flac', 'k')).toBe(true);
        expect(canTakeOverOnlineSong('blob:https://example.test/abc', 'k')).toBe(false);
    });

    it('stays on the web engine when the online switch is off', () => {
        h.settings.online = false;
        expect(canTakeOverOnlineSong('https://example.test/a.flac', 'k')).toBe(false);
        h.settings.online = true;
    });

    it('stays on the web engine when the route gate refuses or a stage holds the player', () => {
        h.route.mockReturnValue('web');
        expect(canTakeOverOnlineSong('https://example.test/a.flac', 'k')).toBe(false);
        h.route.mockReturnValue('hifi');
        h.state.activePlaybackContext = 'stage';
        expect(canTakeOverOnlineSong('https://example.test/a.flac', 'k')).toBe(false);
        h.state.activePlaybackContext = 'main';
    });
});
