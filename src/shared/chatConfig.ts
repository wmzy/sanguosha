// src/shared/chatConfig.ts
// 聊天配置与默认白名单:客户端表单/调试面板、服务端协议、AI 大厅共用的纯数据。
// 放在 shared 是为了避免 client → server 的运行时 import(见 eslint 导入边界)。
export interface ChatConfig {
  /** 是否开启聊天 */
  enabled: boolean;
  /** 是否只能发送白名单内的消息(限制直白沟通，增加暗示/欺骗策略) */
  whitelistOnly: boolean;
  /** 白名单消息列表 */
  whitelist: string[];
  /** 每人每局最多消息数 (0=无限) */
  maxPerGame: number;
  /** 每人每分钟最多消息数 (0=无限) */
  maxPerMinute: number;
  /** 每条消息最大字数 (0=无限) */
  maxChars: number;
}

/** 默认白名单短语(暗示/欺骗类，增加策略深度) */
export const DEFAULT_CHAT_WHITELIST: string[] = [
  '我有杀', '我没有杀',
  '我有闪', '我没有闪',
  '我有桃', '我没有桃',
  '我手牌很多', '我手牌不多',
  '集火他', '保护我',
  '别打我', '小心',
  '信任我', '别信他',
  '快出牌', '再等等',
  '注意他', '我帮不了',
  '我来帮忙', '先杀他',
];

/** 默认聊天配置 */
export const DEFAULT_CHAT_CONFIG: ChatConfig = {
  enabled: true,
  whitelistOnly: false,
  whitelist: [...DEFAULT_CHAT_WHITELIST],
  maxPerGame: 0,
  maxPerMinute: 5,
  maxChars: 30,
};
