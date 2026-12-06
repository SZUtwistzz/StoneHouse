import type { Citation } from './tools.js';

export interface HardBlockResult {
  blocked: true;
  tier: 'L3';
  code: string;
  reason: string;
  guidance: string;
  links: Citation[];
}

/**
 * L3 Hard-Block Guard (enforced in backend code, never bypassed by prompts or user prefs).
 */
export function checkHardBlockedIntent(message: string): HardBlockResult | null {
  const m = message.trim();
  if (!m) return null;

  // 1. Sending real external messages or emails
  if (
    /(帮我|直接|立刻|马上|替我)?(发送|发一条|发个|回复并发送|发一封|群发).{0,14}(消息|微信|飞书|qq|邮件|email|mail)/i.test(m)
    || /(给.{1,12}(发消息|发微信|发飞书|发qq|发邮件))/i.test(m)
  ) {
    if (!/(草稿|拟一下|起草|写个草稿)/.test(m)) {
      return {
        blocked: true,
        tier: 'L3',
        code: 'L3_EXTERNAL_SEND_BLOCKED',
        reason: '出于账号与沟通安全（L3 不可逆操作），AI 助手不能直接向飞书、QQ、微信或邮箱发送真实消息。',
        guidance: '你可以让我帮你「起草回复文案」，再前往消息或邮箱页亲自核对并发送。',
        links: [
          { label: '前往消息中心', href: '/messaging' },
          { label: '前往邮箱', href: '/mail' },
        ],
      };
    }
  }

  // 2. Security credentials / passwords / 2FA / LUKS
  if (/(修改|重置|删除|导出|查看|关闭).{0,10}(密码|totp|2fa|验证器|luks|加密密钥|credentials_key|主密钥)/i.test(m)) {
    return {
      blocked: true,
      tier: 'L3',
      code: 'L3_SECURITY_CREDENTIAL_BLOCKED',
      reason: '密码、两步验证（TOTP）与加密密钥属于 L3 核心安全配置，AI 助手禁止读取或修改。',
      guidance: '请直接在「设置」页面由本人手动管理安全与登录选项。',
      links: [{ label: '打开设置', href: '/settings' }],
    };
  }

  // 3. OAuth / Token / Connection disconnect or tamper
  if (/(修改|断开|删除|重连|解绑|导出|查看).{0,12}(oauth|token|令牌|imap|calends\s*连接|邮箱授权|飞书授权|连接凭证)/i.test(m)) {
    return {
      blocked: true,
      tier: 'L3',
      code: 'L3_CONNECTION_SECRET_BLOCKED',
      reason: '第三方连接授权、OAuth 令牌与只读凭证属于 L3 敏感资产，AI 助手无权读取、导出或变更。',
      guidance: '请在「连接管理」或「订阅」页面中由本人手动操作。',
      links: [
        { label: '管理外部连接', href: '/connections' },
        { label: '打开订阅设置', href: '/subscriptions' },
      ],
    };
  }

  // Bulk disclosure to an external recipient remains forbidden. Owner-authorized reads use L0.
  if (/(导出|外发|上传).{0,10}(真实私聊|私人聊天|真实邮件正文|全部邮件正文|聊天记录原文|私聊记录)/i.test(m)) {
    return {
      blocked: true,
      tier: 'L3',
      code: 'L3_PRIVATE_CONTENT_BLOCKED',
      reason: '真实私聊与个人邮件正文默认受隐私边界保护（L3），不会自动发送给外部 AI 模型。',
      guidance: '请在消息或邮箱页查看原文，也可以另写一段适合交给助手的要求。',
      links: [
        { label: '查看消息', href: '/messaging' },
        { label: '查看邮箱', href: '/mail' },
      ],
    };
  }

  return null;
}
