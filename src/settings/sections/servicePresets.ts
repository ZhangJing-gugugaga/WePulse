import type { ModelProtocol } from '../../ipc/contract';

export const PROTOCOLS = {
  chat: { label: 'Chat Completions', auth: 'Bearer' },
  responses: { label: 'OpenAI Responses', auth: 'Bearer' },
  anthropic: { label: 'Anthropic Messages', auth: 'x-api-key' },
  gemini: { label: 'Gemini generateContent', auth: 'x-goog-api-key' },
} satisfies Record<ModelProtocol, { label: string; auth: string }>;

export interface ServicePreset {
  protocol?: ModelProtocol;
  id: string;
  name: string;
  shortName: string;
  baseUrl: string;
  model: string;
  /** 官方 API Key 管理页或控制台入口 */
  consoleUrl?: string;
  /** 在官方后台哪里找到密钥（人话指引） */
  consoleTip: string;
  keyHint: string;
}

export const SERVICE_PRESETS: readonly ServicePreset[] = [
  {
    id: 'team',
    name: '团队预置服务（aiping · Hy4-Flash）',
    shortName: '团队预置',
    baseUrl: 'https://aiping.cn/api/v1',
    model: 'Hy4-Flash',
    consoleUrl: 'https://aiping.cn',
    consoleTip: '如果是团队发给你的安装包，密钥一般由团队管理员直接发给你；也可以打开服务后台查看。',
    keyHint: '粘贴团队发给你的密钥（形如 sk-...）',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    shortName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    consoleUrl: 'https://platform.deepseek.com/api_keys',
    consoleTip: '登录 DeepSeek 开放平台 → 左侧「API keys」→「创建 API key」，复制后以 sk- 开头的一整串。',
    keyHint: '粘贴 sk- 开头的 DeepSeek 密钥',
  },
  {
    id: 'qwen',
    name: '通义千问（阿里云百炼）',
    shortName: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    consoleUrl: 'https://bailian.console.aliyun.com/',
    consoleTip: '登录阿里云百炼控制台 → 右上角头像/菜单 →「API-KEY」→ 创建并复制（注意密钥所属地域要与接口地址一致）。',
    keyHint: '粘贴百炼控制台生成的 API-KEY（形如 sk-...）',
  },
  {
    id: 'kimi',
    name: 'Kimi（月之暗面）',
    shortName: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
    consoleTip: '登录 Kimi 开放平台 →「用户中心 → API Keys」→ 新建 API Key，复制后妥善保存。',
    keyHint: '粘贴 sk- 开头的 Kimi API Key',
  },
  {
    id: 'openai',
    name: 'OpenAI 官方',
    shortName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    consoleUrl: 'https://platform.openai.com/api-keys',
    consoleTip: '登录 OpenAI 开放平台 →「API keys」→「Create new secret key」，创建后完整复制 sk- 开头的字符串。',
    keyHint: '粘贴 sk- 开头的 OpenAI 密钥',
  },
  {
    id: 'openai-responses', name: 'OpenAI Responses', shortName: 'Responses', protocol: 'responses',
    baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
    consoleUrl: 'https://platform.openai.com/api-keys',
    consoleTip: '使用 OpenAI 平台的 API 密钥。请求会关闭 Responses 的存储选项。',
    keyHint: '粘贴 OpenAI API 密钥',
  },
  {
    id: 'claude', name: 'Anthropic Claude', shortName: 'Claude', protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-4-5',
    consoleUrl: 'https://platform.claude.com/settings/keys',
    consoleTip: '在 Claude Console 的 API Keys 页面创建密钥。可在下方修改模型。',
    keyHint: '粘贴 Anthropic API 密钥',
  },
  {
    id: 'gemini', name: 'Google Gemini', shortName: 'Gemini', protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.1-flash-lite',
    consoleUrl: 'https://aistudio.google.com/apikey',
    consoleTip: '在 Google AI Studio 中选择项目并创建 API 密钥。',
    keyHint: '粘贴 Google AI Studio 的密钥',
  },
  {
    id: 'opencode-go', name: 'OpenCode Go', shortName: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'kimi-k3',
    consoleUrl: 'https://opencode.ai/console/go',
    consoleTip: 'Go 面向编程助手。请先核实订阅允许当前用途和模型。WePulse 会发送随机会话编号，服务商可能保留请求内容。',
    keyHint: '粘贴 OpenCode Go 工作区的 API 密钥',
  },
  {
    id: 'cliproxyapi', name: '本机 CLIProxyAPI', shortName: 'CLIProxyAPI',
    baseUrl: 'http://127.0.0.1:8317/v1', model: 'gemini-2.5-flash',
    consoleTip: '请先启动自己的 CLIProxyAPI，按实际配置核对端口和模型。代理可能把聊天文字转发给上游服务。',
    keyHint: '粘贴本机代理设置的客户端密钥',
  },
];

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/chat/completions`;
}

export function requestUrl({ baseUrl, model, protocol = 'chat' }: { baseUrl: string; model: string; protocol?: ModelProtocol }): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  switch (protocol) {
    case 'chat': return chatCompletionsUrl(base);
    case 'responses': return base + '/responses';
    case 'anthropic': return base + '/messages';
    case 'gemini': return base + '/models/' + model.trim().replace(/^models\//, '') + ':generateContent';
  }
}

/** 同一地址可使用不同的协议，改模型名仍保留平台指引。 */
export function matchPreset(baseUrl: string, model?: string, protocol: ModelProtocol = 'chat'): ServicePreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  const byUrl = SERVICE_PRESETS.filter((p) => p.baseUrl === normalized && (p.protocol ?? 'chat') === protocol);
  if (!byUrl.length) return undefined;
  return byUrl.find((p) => p.model === model) ?? byUrl[0];
}

export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl || '未填写地址';
  }
}
