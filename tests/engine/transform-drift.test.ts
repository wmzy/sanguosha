// 转化动作漂移回归(界矫诏 / 双雄 / 界双雄 / 界渐营):
//   1. 界矫诏:本轮已用牌名曾只存在 state.localVars(validate 读写),view 看不到 →
//      枚举器仍列出 `界矫诏:transform:<牌名>` 但 preceding validate 拒绝(运行期审计
//      precedingRejected)。修复:已用牌名改存 tag(`${技能}/已用牌名/<round>/<牌名>`),
//      恒投影进 view,validate 与 activeWhen 读同一份数据;validate 纯只读,不做懒重置。
//   2. 双雄 / 界双雄:cardFilter 写成 () => true 且 activeWhen 只要求「存在异色手牌」→
//      同色手牌也被枚举(如黑♠寒冰剑当决斗),preceding validate 拒绝。修复:声明色编码进
//      actionType(`transform:红` / `transform:黑`),cardFilter / activeWhen / cardPredicate
//      按声明色同源判定;activeWhen 追加「手牌存在声明色」,堵住手牌无匹配时枚举器回退装备区。
//   3. 界渐营:声明型 transform 的 validate 不校验产出牌此刻能否主动使用(桃未受伤 / 闪无
//      主动 use 入口 / 杀无次数或无目标)→ 引擎接受而客户端枚举不出(反向漏枚举)。修复:
//      requireProducedUsable(validate + activeWhen 同一只读 view 判据,禁止试执行再还原)。
import { describe, it, expect, beforeEach } from 'vitest';
import {
  SkillTestHarness,
  makeCard,
  makePlayer as sharedMakePlayer,
  makeState,
} from '../engine-harness';
import '../../src/engine/atoms';
import type { ClientMessage, GameState, Json } from '../../src/engine/types';
import type { AvailableAction } from '../../src/gameview/types';
import { buildView, validateClientMessage } from '../../src/engine/index';
import { enumerateBotActions, botSkillActions, resetBotActionCache } from '../../src/server/bot';
import { auditActionEnumeration } from '../../src/server/action-audit';
import { setTurnVarUsage } from '../../src/engine/rules/turn-usage';
import {
  JIESHUANGXIONG_COLOR_VIEW_KEY,
  SHUANGXIONG_COLOR_VIEW_KEY,
} from '../../src/engine/rules/vars-keys';

/** 无头枚举 + 审计(与服务端稳定点审计同一路径:buildView → enumerateBotActions → validateClientMessage)。 */
async function audit(state: GameState, seat: number) {
  resetBotActionCache();
  const skillActions = await botSkillActions(state, seat);
  const actions = enumerateBotActions(buildView(state, seat), seat, skillActions);
  const drifts = auditActionEnumeration(state, seat, skillActions);
  return { actions, drifts };
}

/** 枚举出的「某技能的转化 preceding」的 actionType 列表(`transform:<声明>`)。 */
function transformActionTypes(actions: AvailableAction[], skillId: string): string[] {
  return actions
    .map((a) => a.message.preceding?.[0])
    .filter((p): p is NonNullable<typeof p> => p?.skillId === skillId)
    .map((p) => p.actionType);
}

/** 该技能的转化 preceding 条目(含主 action message,便于断言 cardId/目标)。 */
function transformEntries(actions: AvailableAction[], skillId: string): AvailableAction[] {
  return actions.filter((a) => a.message.preceding?.some((p) => p.skillId === skillId));
}

/** 独立 validate(与 dispatch preceding 准入同一判据,不走枚举)。 */
function validateActionMessage(
  state: GameState,
  seat: number,
  skillId: string,
  actionType: string,
  params: Record<string, Json>,
) {
  const message: ClientMessage = {
    skillId,
    actionType,
    ownerId: seat,
    params,
    baseSeq: state.seq,
  };
  return validateClientMessage(state, message);
}

describe('界矫诏:本轮已用牌名 tag 投影', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('本轮使用过无中生有后:审计零漂移、不再枚举 transform:无中生有、validate 拒绝且只读;换轮解除', async () => {
    const h1 = makeCard('h1', '无中生有', '♠', '7', '锦囊牌');
    const h2 = makeCard('h2', '闪', '♥', '8');
    const mk = (o: Parameters<typeof sharedMakePlayer>[0]) =>
      sharedMakePlayer({
        character: '界郭皇后',
        health: 3,
        maxHealth: 3,
        skills: ['界矫诏', '杀', '闪', '桃', '无中生有', '回合管理'],
        ...o,
      });
    const state: GameState = makeState({
      players: [
        mk({ index: 0, name: 'P0', hand: ['h1', 'h2'] }),
        mk({ index: 1, name: 'P1', character: '曹操', hand: [], skills: ['闪', '杀', '回合管理'] }),
      ],
      cardMap: { h1, h2 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    const P0 = harness.player('P0');

    // 正常使用【无中生有】(本轮该牌名被记入某角色结算帧)
    await P0.useCardAndTarget('无中生有', 'h1', [0]);
    await P0.pass();
    expect(harness.state.players[0].tags).toContain('界矫诏/已用牌名/1/无中生有');
    expect(harness.state.players[0].hand).toContain('h2');

    // 直接 validate:文案不变,且不写 localVars(旧实现在此路径懒建已用牌名表)
    const localVarsBefore = JSON.stringify(harness.state.localVars);
    expect(
      validateActionMessage(harness.state, 0, '界矫诏', 'transform:无中生有', { cardId: 'h2' }),
    ).toEqual({ kind: 'rejected', reason: '本轮已有角色使用过【无中生有】' });
    expect(JSON.stringify(harness.state.localVars)).toBe(localVarsBefore);

    // 审计:零漂移,且只读(view / localVars 不变)
    const viewBefore = JSON.stringify(buildView(harness.state, 0));
    const { actions, drifts } = await audit(harness.state, 0);
    expect(drifts).toEqual([]);
    expect(JSON.stringify(buildView(harness.state, 0))).toBe(viewBefore);
    expect(JSON.stringify(harness.state.localVars)).toBe(localVarsBefore);

    // 修复前的漂移样例不再枚举:transform:无中生有 消失;合法声明仍在(非空转)
    const declared = transformActionTypes(actions, '界矫诏');
    expect(declared).not.toContain('transform:无中生有');
    expect(declared).toContain('transform:杀');
    expect(transformEntries(actions, '界矫诏').some((a) => {
      const main = a.message;
      return main.skillId === '无中生有';
    })).toBe(false);

    // 轮次编码在 tag 里:进入下一轮后本轮已用不再拦截(validate 通过、枚举恢复、审计仍空)
    harness.state.turn.round = 2;
    expect(
      validateActionMessage(harness.state, 0, '界矫诏', 'transform:无中生有', { cardId: 'h2' }),
    ).toBeNull();
    const round2 = await audit(harness.state, 0);
    expect(round2.drifts).toEqual([]);
    expect(transformActionTypes(round2.actions, '界矫诏')).toContain('transform:无中生有');
  });
});

describe('双雄:声明色编码进 actionType', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('判定黑 + 手牌黑♠寒冰剑/红♥桃:只枚举 transform:红(红牌),黑牌不枚举,审计零漂移', async () => {
    const h1 = makeCard('h1', '寒冰剑', '♠', '2', '装备牌', '武器'); // 黑
    const h2 = makeCard('h2', '桃', '♥', '3'); // 红
    const mk = (o: Parameters<typeof sharedMakePlayer>[0]) =>
      sharedMakePlayer({ ...o });
    const state: GameState = makeState({
      players: [
        mk({
          index: 0,
          name: '颜良文丑',
          character: '颜良文丑',
          hand: ['h1', 'h2'],
          skills: ['双雄', '决斗', '闪', '桃', '回合管理'],
        }),
        mk({ index: 1, name: '曹操', hand: [], skills: ['闪', '杀', '回合管理'] }),
      ],
      cardMap: { h1, h2 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    await setTurnVarUsage(harness.state, 0, SHUANGXIONG_COLOR_VIEW_KEY, '黑');
    await harness.waitForStable();

    // 审计零漂移(修复前:同色黑牌 h1 被枚举,主 message 的 preceding validate 拒绝)
    const { actions, drifts } = await audit(harness.state, 0);
    expect(drifts).toEqual([]);

    const entries = transformEntries(actions, '双雄');
    expect(entries).toHaveLength(1);
    const pre = entries[0].message.preceding![0];
    expect(pre.actionType).toBe('transform:红');
    expect(pre.params.cardId).toBe('h2');
    expect(entries[0].message.skillId).toBe('决斗');
    expect(entries[0].message.params).toMatchObject({ cardId: 'h2#双雄', targets: [1] });
    // 修复前的漂移样例(寒冰剑黑♠牌)不再出现
    expect(
      entries.some((a) => a.message.preceding![0].params.cardId === 'h1'),
    ).toBe(false);

    // standalone validate:声明色与判定牌同色 / 原料与声明色不符均拒绝;合法组合通过
    const wrongColor = { kind: 'rejected', reason: '双雄:需要一张与本回合判定牌颜色不同的手牌' };
    expect(validateActionMessage(harness.state, 0, '双雄', 'transform:黑', { cardId: 'h1' })).toEqual(wrongColor);
    expect(validateActionMessage(harness.state, 0, '双雄', 'transform:红', { cardId: 'h1' })).toEqual(wrongColor);
    expect(validateActionMessage(harness.state, 0, '双雄', 'transform:黑', { cardId: 'h2' })).toEqual(wrongColor);
    expect(validateActionMessage(harness.state, 0, '双雄', 'transform:红', { cardId: 'h2' })).toBeNull();

    // 装备区兜底:黑牌寒冰剑移入装备区、手牌只剩红牌 → 只枚举 transform:红,
    // transform:黑 因「手牌无黑牌」不激活(堵住枚举器回退装备区造成的漂移)
    harness.state.players[0].hand = ['h2'];
    harness.state.players[0].equipment = { 武器: 'h1' };
    const equipOnly = await audit(harness.state, 0);
    expect(equipOnly.drifts).toEqual([]);
    const equipEntries = transformEntries(equipOnly.actions, '双雄');
    expect(equipEntries).toHaveLength(1);
    expect(equipEntries[0].message.preceding![0].actionType).toBe('transform:红');
    expect(equipEntries[0].message.preceding![0].params.cardId).toBe('h2');
  });
});

describe('界双雄:声明色编码进 actionType', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  it('弃置黑 + 手牌黑♠寒冰剑/红♥桃:只枚举 transform:红(红牌),黑牌不枚举,审计零漂移', async () => {
    const h1 = makeCard('h1', '寒冰剑', '♠', '2', '装备牌', '武器'); // 黑
    const h2 = makeCard('h2', '桃', '♥', '3'); // 红
    const mk = (o: Parameters<typeof sharedMakePlayer>[0]) =>
      sharedMakePlayer({
        character: '界颜良文丑',
        skills: ['界双雄', '决斗', '闪', '桃', '回合管理'],
        ...o,
      });
    const state: GameState = makeState({
      players: [
        mk({ index: 0, name: 'P0', hand: ['h1', 'h2'] }),
        mk({ index: 1, name: 'P1', character: '曹操', hand: [], skills: ['闪', '杀', '回合管理'] }),
      ],
      cardMap: { h1, h2 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);
    await setTurnVarUsage(harness.state, 0, JIESHUANGXIONG_COLOR_VIEW_KEY, '黑');
    await harness.waitForStable();

    const { actions, drifts } = await audit(harness.state, 0);
    expect(drifts).toEqual([]);

    const entries = transformEntries(actions, '界双雄');
    expect(entries).toHaveLength(1);
    const pre = entries[0].message.preceding![0];
    expect(pre.actionType).toBe('transform:红');
    expect(pre.params.cardId).toBe('h2');
    expect(entries[0].message.skillId).toBe('决斗');
    expect(entries[0].message.params).toMatchObject({ cardId: 'h2#界双雄', targets: [1] });
    expect(entries.some((a) => a.message.preceding![0].params.cardId === 'h1')).toBe(false);

    const wrongColor = { kind: 'rejected', reason: '双雄:需要一张与本回合弃置牌颜色不同的手牌' };
    expect(validateActionMessage(harness.state, 0, '界双雄', 'transform:黑', { cardId: 'h1' })).toEqual(wrongColor);
    expect(validateActionMessage(harness.state, 0, '界双雄', 'transform:红', { cardId: 'h1' })).toEqual(wrongColor);
    expect(validateActionMessage(harness.state, 0, '界双雄', 'transform:黑', { cardId: 'h2' })).toEqual(wrongColor);
    expect(validateActionMessage(harness.state, 0, '界双雄', 'transform:红', { cardId: 'h2' })).toBeNull();

    // 装备区兜底:黑牌移入装备区、手牌只剩红牌 → 只枚举 transform:红
    harness.state.players[0].hand = ['h2'];
    harness.state.players[0].equipment = { 武器: 'h1' };
    const equipOnly = await audit(harness.state, 0);
    expect(equipOnly.drifts).toEqual([]);
    const equipEntries = transformEntries(equipOnly.actions, '界双雄');
    expect(equipEntries).toHaveLength(1);
    expect(equipEntries[0].message.preceding![0].actionType).toBe('transform:红');
    expect(equipEntries[0].message.preceding![0].params.cardId).toBe('h2');
  });
});

describe('界渐营:产出牌可用性门(validate ↔ activeWhen 同源)', () => {
  let harness: SkillTestHarness;

  beforeEach(() => {
    harness = new SkillTestHarness();
  });

  const makeJianyingPlayer = (o: Parameters<typeof sharedMakePlayer>[0]) =>
    sharedMakePlayer({
      character: '界沮授',
      health: 3,
      maxHealth: 3,
      skills: ['界渐营', '杀', '闪', '桃', '酒', '回合管理'],
      ...o,
    });

  it('满血:transform:桃/闪 validate 拒绝且不枚举;出杀次数用尽后 transform:杀 拒绝且不枚举', async () => {
    const c1 = makeCard('c1', '杀', '♠', '7');
    const c2 = makeCard('c2', '闪', '♥', '8');
    const state: GameState = makeState({
      players: [
        makeJianyingPlayer({ index: 0, name: 'P0', hand: ['c1', 'c2'] }),
        makeJianyingPlayer({
          index: 1,
          name: 'P1',
          character: '曹操',
          health: 4,
          maxHealth: 4,
          hand: [],
          skills: ['杀', '闪', '回合管理'],
        }),
      ],
      cardMap: { c1, c2 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    // 满血:桃不可主动使用(未受伤);闪 timing='生效前' 无主动 use 入口 → validate 拒绝
    expect(
      validateActionMessage(harness.state, 0, '界渐营', 'transform:桃', { cardId: 'c1' }),
    ).toEqual({ kind: 'rejected', reason: '当前不能使用【桃】' });
    expect(
      validateActionMessage(harness.state, 0, '界渐营', 'transform:闪', { cardId: 'c1' }),
    ).toEqual({ kind: 'rejected', reason: '【闪】不能在出牌阶段主动使用' });

    const full = await audit(harness.state, 0);
    expect(full.drifts).toEqual([]);
    const fullNames = transformActionTypes(full.actions, '界渐营');
    expect(fullNames).not.toContain('transform:桃');
    expect(fullNames).not.toContain('transform:闪');
    expect(fullNames).toContain('transform:杀');
    expect(fullNames).toContain('transform:酒');

    // 正常出杀耗尽次数:transform:杀 此刻不可用 → validate 拒绝且不再枚举
    const P0 = harness.player('P0');
    await P0.useCardAndTarget('杀', 'c1', [1]);
    await harness.player('P1').pass();
    expect(
      validateActionMessage(harness.state, 0, '界渐营', 'transform:杀', { cardId: 'c2' }),
    ).toEqual({ kind: 'rejected', reason: '当前不能使用【杀】' });
    const afterSlash = await audit(harness.state, 0);
    expect(afterSlash.drifts).toEqual([]);
    expect(transformActionTypes(afterSlash.actions, '界渐营')).not.toContain('transform:杀');
  });

  it('受伤:transform:桃 validate 通过、枚举出现、审计零漂移', async () => {
    const c1 = makeCard('c1', '杀', '♠', '7');
    const c2 = makeCard('c2', '闪', '♥', '8');
    const state: GameState = makeState({
      players: [
        makeJianyingPlayer({ index: 0, name: 'P0', health: 2, maxHealth: 3, hand: ['c1', 'c2'] }),
        makeJianyingPlayer({
          index: 1,
          name: 'P1',
          character: '曹操',
          health: 4,
          maxHealth: 4,
          hand: [],
          skills: ['杀', '闪', '回合管理'],
        }),
      ],
      cardMap: { c1, c2 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    expect(
      validateActionMessage(harness.state, 0, '界渐营', 'transform:桃', { cardId: 'c1' }),
    ).toBeNull();
    expect(
      validateActionMessage(harness.state, 0, '界渐营', 'transform:闪', { cardId: 'c1' }),
    ).toEqual({ kind: 'rejected', reason: '【闪】不能在出牌阶段主动使用' });
    const wounded = await audit(harness.state, 0);
    expect(wounded.drifts).toEqual([]);
    const names = transformActionTypes(wounded.actions, '界渐营');
    expect(names).toContain('transform:桃');
    expect(names).not.toContain('transform:闪');
  });

  it('无合法目标(唯一对手已阵亡):transform:杀 validate 拒绝且不枚举', async () => {
    const c1 = makeCard('c1', '杀', '♠', '7');
    const state: GameState = makeState({
      players: [
        makeJianyingPlayer({ index: 0, name: 'P0', hand: ['c1'] }),
        makeJianyingPlayer({
          index: 1,
          name: 'P1',
          character: '曹操',
          alive: false,
          hand: [],
          skills: ['杀', '闪', '回合管理'],
        }),
      ],
      cardMap: { c1 },
      currentPlayerIndex: 0,
      phase: '出牌',
    });
    await harness.setup(state);

    expect(
      validateActionMessage(harness.state, 0, '界渐营', 'transform:杀', { cardId: 'c1' }),
    ).toEqual({ kind: 'rejected', reason: '【杀】当前没有合法目标' });

    const { actions, drifts } = await audit(harness.state, 0);
    expect(drifts).toEqual([]);
    const names = transformActionTypes(actions, '界渐营');
    expect(names).not.toContain('transform:杀');
    expect(names).toContain('transform:酒');
  });
});
