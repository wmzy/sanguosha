// util/timeouts.ts — 等待型 atom 的超时基数(秒)。零依赖叶子模块:atoms / flows / skills 均可 import。

/** 等待型 atom 的超时基数(秒)。
 *  房间配置 `config.timeoutSec > 0` 时由 `core/timeout.ts` 的 `resolveTimeoutMs` 统一覆盖;
 *  未配置(旧 state / 测试)时才用这里的基数。
 *
 *  键名按用途命名(不按数值 / 长短),新代码按「玩家被要求做什么」选键。`timeout: <数字>` 字面量
 *  由 `tests/engine/timeout-literals.test.ts` 禁止。
 *
 *  历史代码并不严格按询问种类分档(同一类决策在 15 / 20 / 30 三档都有),本表只按各档的主要用途定名、
 *  保持既有数值不变;要按种类归档是行为变更,不在此表职责内。 */
export const TIMEOUT_SEC = {
  /** 技能 / 装备触发时「是否发动、是否继续、是否获得」一类确认
   *  (含无懈可击广播询问「是否打出无懈可击」,flows/cancel.ts)。 */
  triggerConfirm: 10,
  /** 应他人的牌或技能之邀作出回应:打出 / 展示 / 弃置牌(出闪、出杀、求桃、护驾、激将、挑衅、火攻展示),
   *  以及由此产生的「交牌或失去体力」「选色」类选择。询问闪 / 询问杀(atoms/_helpers 的 makeCardAskAtom)同此。
   *  借刀杀人、乱武、拼点、质疑等同类询问历史上落在 20 / 30 档,未归入本键。 */
  cardResponse: 15,
  /** 技能流程内由技能拥有者作出的决策:是否发动、选择一项、选目标、选牌
   *  (触发确认主要用 triggerConfirm;本键保留给整段流程取此档的界技能与后加扩展包技能)。 */
  skillDecision: 15,
  /** 选牌 / 选目标,含是否接受拼点、是否质疑等确认。 */
  selectCardOrTarget: 20,
  /** `请求回应` 未单独定档时的默认基数(atoms/请求回应 的兜底):分配、弃置、拼点出牌、多选一、选目标等沿用此值。 */
  respondDefault: 30,
  /** 出牌阶段的出牌窗口(含界当先的额外出牌阶段);超时 = 结束出牌阶段。 */
  playWindow: 50,
  /** 开局选将。 */
  chooseCharacter: 60,
} as const;
