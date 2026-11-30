// @vitest-environment jsdom
// findSeatEl 的结构类型契约:只依赖 view.players,不需要完整 GameView。
//
// 计划(§3.3 ActionOverlay 行)要求壳层把 seatPlayers 投影成 `{ players }` 形状传下去,
// 这要求 findSeatEl 的第一参收窄为 Pick<GameView,'players'>。
// 本文件用「只传 players 的对象」锁住该契约:typecheck 不过 ⇒ 收窄未生效。
import { describe, it, expect } from 'vitest';
import { findSeatEl } from '../../src/client/utils/gameViewHelpers';
import type { GameView } from '../../src/engine/types';

type Player = GameView['players'][number];

const makePlayer = (index: number, name: string): Player => ({
  index,
  name,
  character: name,
  health: 4,
  maxHealth: 4,
  alive: true,
  equipment: {},
  skills: [],
  handCount: 0,
  marks: [],
});

describe('findSeatEl · 只需 players 的结构类型', () => {
  it('只传 { players } 即可定位座次 DOM(供 ActionOverlay 投影 seatPlayers)', () => {
    const seat = document.createElement('div');
    seat.setAttribute('data-player-name', '张角');
    document.body.appendChild(seat);

    // 仅 players —— 不是完整 GameView
    const seatPlayers = { players: [makePlayer(0, '刘备'), makePlayer(1, '张角')] };
    expect(findSeatEl(seatPlayers, 1)).toBe(seat);

    seat.remove();
  });

  it('按 p.index 匹配座次(不是数组下标)', () => {
    const seat = document.createElement('div');
    seat.setAttribute('data-player-name', '张角');
    document.body.appendChild(seat);

    const seatPlayers = { players: [makePlayer(0, '刘备'), makePlayer(1, '张角')] };
    expect(findSeatEl(seatPlayers, 0)).toBeNull();

    seat.remove();
  });
});
