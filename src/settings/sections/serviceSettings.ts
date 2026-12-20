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
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

type Service = { baseUrl: string; model: string };

export function serviceChanges(saved: Service, address: string, name: string) {
  const baseUrl = address.trim();
  const model = name.trim();
  const changed = baseUrl.replace(/\/+$/, '') !== saved.baseUrl.replace(/\/+$/, '');
  return {
    dirty: baseUrl !== saved.baseUrl || model !== saved.model,
    patch: { advanced: { baseUrl, model }, ...(changed ? { privacy: { modelNoticeAccepted: false } } : {}) },
  };
}

export function canTestService(dirty: boolean, busy: boolean, secret: string) {
  return !dirty && !busy && !!secret.trim();
}
