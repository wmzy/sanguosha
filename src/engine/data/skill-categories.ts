// src/engine/data/skill-categories.ts — 技能类别(限定技/觉醒技/主公技)单一数据源。
//
// 判据 = 技能模块 description 的首段(官方文案以类别开头,如「限定技:…」「主公技/觉醒技:…」)。
// 这里落一份静态表,供同步查询(化身排除 / 非主公座次隐藏主公技 / 伪帝复制主公技)——
// 静态表与 description 的漂移由 tests/engine/lord-data-contract.test.ts 的
// 「技能类别契约」逐条比对兜底。
//
// 历史教训:化身.ts 曾手写 13 条 EXCLUDED_SKILLS,漏掉 26 个后加的限定/觉醒/界主公技
// (勤学/奇谋/界伏枥/界潜心/…),左慈可获取觉醒技/限定技,违反自身规则文案。
export type SkillCategory = '限定技' | '觉醒技' | '主公技';

/** skillId → 类别(可能同时属于两类,如若愚=主公技/觉醒技)。 */
export const SKILL_CATEGORIES: Readonly<Record<string, readonly SkillCategory[]>> = {
  // ── 限定技 ──
  乱武: ['限定技'],
  奇谋: ['限定技'],
  奋威: ['限定技'],
  武烈: ['限定技'],
  涅槃: ['限定技'],
  雄乱: ['限定技'],
  界乱武: ['限定技'],
  界伏枥: ['限定技'],
  界涅槃: ['限定技'],
  界焚城: ['限定技'],
  界献州: ['限定技'],
  界解烦: ['限定技'],
  // ── 觉醒技 ──
  凿险: ['觉醒技'],
  勤学: ['觉醒技'],
  志继: ['觉醒技'],
  破势: ['觉醒技'],
  鸿举: ['觉醒技'],
  魂姿: ['觉醒技'],
  界凿险: ['觉醒技'],
  界志继: ['觉醒技'],
  界潜心: ['觉醒技'],
  界魂姿: ['觉醒技'],
  // ── 主公技 ──
  护驾: ['主公技'],
  救援: ['主公技'],
  暴虐: ['主公技'],
  激将: ['主公技'],
  颂威: ['主公技'],
  黄天: ['主公技'],
  制霸: ['主公技'],
  立军: ['主公技'],
  界护驾: ['主公技'],
  界救援: ['主公技'],
  界暴虐: ['主公技'],
  界激将: ['主公技'],
  界黄天: ['主公技'],
  界制霸: ['主公技'],
  界血裔: ['主公技'],
  // ── 主公技 + 觉醒技 ──
  若愚: ['主公技', '觉醒技'],
  界若愚: ['主公技', '觉醒技'],
};

/** 技能的类别列表(未知技能 = 普通技能,返回空数组)。 */
export function skillCategories(skillId: string): readonly SkillCategory[] {
  return SKILL_CATEGORIES[skillId] ?? [];
}

/** 是否不可作为「化身」获得的技能(限定技/觉醒技/主公技)。 */
export function isHuashenExcludedSkill(skillId: string): boolean {
  return skillCategories(skillId).length > 0;
}

/** 主公技技能 id 集合(非主公座次隐藏展示、伪帝复制主公技)。
 *  由类别表派生,不再手写名单。 */
export const LORD_SKILL_IDS: ReadonlySet<string> = new Set(
  Object.entries(SKILL_CATEGORIES)
    .filter(([, kinds]) => kinds.includes('主公技'))
    .map(([id]) => id),
);
