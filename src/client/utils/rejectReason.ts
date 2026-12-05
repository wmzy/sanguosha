// src/client/utils/rejectReason.ts
// 服务端 actionRejected.reason → 玩家可读文案。协议级原因是固定 code;
// validate 失败透传的是中文文案,原样展示。
const CODE_TEXT: Readonly<Record<string, string>> = {
  staleSeq: '操作已过期(客户端与服务器状态不一致),请刷新后重试',
  staleWindow: '该操作窗口已结束',
  unknownAction: '当前不能执行该操作',
  ownerMismatch: '操作座次与登录身份不一致',
  notSeated: '你不在本局座位中',
  notActive: '对局已结束或已断开',
  skipNotAvailable: '当前没有可跳过的询问',
  preparing: '上一条操作仍在处理,请稍候',
  precedingRejected: '前置转化失败',
  invalid: '操作参数不合法',
  internal: '服务器处理失败',
};

export function rejectReasonText(reason?: string): string {
  if (!reason) return '操作被拒绝';
  return CODE_TEXT[reason] ?? reason;
}

/** 是否是服务端协议 code(区分 SSE actionRejected 与 HTTP 错误文案:
 *  后者已由 onError 展示,避免重复提示)。 */
export function isProtocolRejectReason(reason?: string): boolean {
  return !!reason && Object.prototype.hasOwnProperty.call(CODE_TEXT, reason);
}
