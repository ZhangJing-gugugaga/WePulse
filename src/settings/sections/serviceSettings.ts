import type { ModelProtocol } from '../../ipc/contract';

/** 清空或输入半个数字时，不能把当前预算隐式改成无限制。 */
export function callLimit(input: string): number | null {
  if (!/^\d+$/.test(input.trim())) return null;
  const value = Number(input);
  return Number.isSafeInteger(value) ? value : null;
}

export function usageWarning(used: number, cap: number | undefined): string {
  if (!cap || cap <= 0) return '';
  if (used >= cap) return '已达到本机上限';
  if (used >= cap * 0.8) return '已使用 ' + Math.floor(used * 100 / cap) + '%';
  return '';
}

export function validServiceAddress(value: string): boolean {
  const input = value.trim();
  if (!/^https?:\/\/[^/]/.test(input) || /[\s\\?#]/.test(input)) return false;
  try {
    const url = new URL(input);
    return !!url.hostname && !url.username && !url.password &&
      (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) &&
      !/(\/(chat\/completions|responses|messages)|:generateContent)\/*$/i.test(url.pathname);
  } catch {
    return false;
  }
}

type Service = { baseUrl: string; model: string; protocol?: ModelProtocol };

export function verificationRequest({ baseUrl, model, protocol = 'chat' }: Service, secret: string) {
  return { baseUrl, model, protocol, secret: secret.trim() };
}

export function serviceChanges(saved: Service, address: string, name: string, protocol: ModelProtocol = saved.protocol ?? 'chat') {
  const baseUrl = address.trim().replace(/\/+$/, '');
  const model = name.trim();
  const changed = baseUrl !== saved.baseUrl.replace(/\/+$/, '') || protocol !== (saved.protocol ?? 'chat');
  return {
    dirty: changed || model !== saved.model,
    patch: { advanced: { baseUrl, model, protocol }, ...(changed ? { privacy: { modelNoticeAccepted: false } } : {}) },
  };
}

export function canTestService(dirty: boolean, busy: boolean, secret: string) {
  return !dirty && !busy && !!secret.trim();
}
