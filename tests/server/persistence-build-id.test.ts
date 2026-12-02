// tests/server/persistence-build-id.test.ts
// 持久化构建标识:保存时写入、加载时透出、恢复守卫的判定边界。
// 守卫动机:restore 用当前代码重放 actionLog,跨构建恢复会发散(见 version.ts BUILD_ID)。
import { describe, it, expect } from 'vitest';
import { createGameState } from '../../src/engine/types';
import { makePlayer } from '../engine-harness';
import { BUILD_ID } from '../../src/server/version';
import {
  deletePersistedRoom,
  isPersistedBuildCompatible,
  loadRoom,
  saveRoom,
} from '../../src/server/persistence';

describe('持久化构建标识', () => {
  it('save → load 透传当前 BUILD_ID', async () => {
    const roomId = `buildid-${process.pid}-${Date.now().toString(36)}`;
    const state = createGameState({
      players: [
        makePlayer({ index: 0, name: 'P0', skills: ['回合管理'] }),
        makePlayer({ index: 1, name: 'P1' }),
      ],
      cardMap: {},
      phase: '出牌',
      currentPlayerIndex: 0,
    });
    try {
      await saveRoom(
        roomId,
        { roomName: '构建标识测试', maxPlayers: 2, hostId: null, debug: false },
        state,
        [],
        true,
      );
      const loaded = await loadRoom(roomId);
      expect(loaded?.engineBuildId).toBe(BUILD_ID);
      expect(loaded?.engineBuildId).toBeTruthy();
    } finally {
      await deletePersistedRoom(roomId);
    }
  });

  it('同构建可恢复;旧数据(无标识)保持兼容;跨构建拒绝恢复', () => {
    const current = 'sha-abc123';
    expect(isPersistedBuildCompatible(current, current)).toBe(true);
    expect(isPersistedBuildCompatible(undefined, current)).toBe(true);
    expect(isPersistedBuildCompatible('sha-old', current)).toBe(false);
  });
});
