/**
 * AI 识别服务商预设。
 *
 * 协议事实（与 `src-tauri/src/pipeline/model_client.rs` 保持一致）：
 * - OpenAI 兼容 Chat Completions：`POST {baseUrl}/chat/completions`（baseUrl 去掉末尾 `/` 后拼接）。
 * - 鉴权：`Authorization: Bearer <密钥>`；请求 `stream: true`（服务端忽略 stream 返回整包 JSON 也兼容）。
 * - 各预设地址与官方文档/控制台入口均经核实，不猜造内部路由。
 */

export interface ServicePreset {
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
];

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/chat/completions`;
}

/** 只按接口地址识别服务商，模型名允许用户自行修改后仍显示所属平台。 */
export function matchPreset(baseUrl: string, model?: string): ServicePreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  const byUrl = SERVICE_PRESETS.filter((p) => p.baseUrl.replace(/\/+$/, '') === normalized);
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
