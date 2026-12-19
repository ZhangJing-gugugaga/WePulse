/** 本机目录、运行中的客户端、账号身份和可读性各有独立的证据。 */

import type { CommandResult, ErrCode, WxDetect } from '../../ipc/contract';

export function hostMessage(host: CommandResult<'flow_watch'>['host'] | undefined): string {
  switch (host) {
    case 'starting': return '内置 WeFlow 正在启动，请等待连接服务就绪。';
    case 'timeout': return '内置 WeFlow 启动超时。若授权窗口显示「重试启动连接服务」，请在该窗口重试。此时无需填写应用凭据。';
    case 'failed': return '内置连接服务启动失败，请在 WeFlow 授权窗口查看错误提示。';
    case 'exited': return '内置 WeFlow 已退出，请重新打开授权窗口。';
    case 'ready': return '内置连接服务已就绪。请在 WeFlow 核对账号并开启 HTTP 接入，再核对单群授权。';
    case 'unknown': return '已打开内置 WeFlow，暂时无法确认连接服务状态。';
    default: return '';
  }
}

/** 是否展示「告诉我们聊天记录放在哪」的路径配置指引页 */
export function needsPathSetup(detect: WxDetect | null | undefined): boolean {
  if (!detect) return false;
  if (detect.available) return false;
  // 后端已稳定输出该字段；仅在缺失（老版本后端）时用「装了微信但连不上」兜底
  if (typeof detect.needPathSetup === 'boolean') return detect.needPathSetup;
  return typeof detect.wxVersion === 'string' && detect.wxVersion.length > 0;
}

/**
 * 数据根已找到、但里面还没有帐号目录（成员还没登录微信）。
 * 这时既不是路径问题，也不是「连接失败」，要引导登录。
 */
export function isNotLoggedInYet(detect: WxDetect | null | undefined): boolean {
  if (!detect) return false;
  if (detect.available) return false;
  if (needsPathSetup(detect)) return false;
  return detect.reason?.code === 'WX_NOT_LOGGED_IN';
}

export function localPath(value: string): string {
  return value.trim().replace(/^"([^"]+)"$/, '$1').trim();
}

export function storagePathError(value: string): string | null {
  const path = localPath(value);
  if (!path) return '请选择文件夹，或从文件资源管理器的地址栏复制完整位置。';
  if (path.includes('…') || path.includes('...')) return '位置被省略了。请点微信里的蓝色路径打开文件夹，再从地址栏复制完整位置。';
  if (!/^[a-z]:[\\/]/i.test(path) || /[<>"|?*\r\n]/.test(path) || path.slice(2).includes(':'))
    return '请选择本机文件夹，或粘贴以盘符开头的完整位置。';
  return null;
}

export function storageFailure(code: ErrCode): string {
  switch (code) {
    case 'NOT_FOUND': return '这台电脑上找不到这个文件夹。请检查盘符，或重新选择文件夹。';
    case 'INVALID_ARG':
    case 'WX_NO_LOCAL_RECORD': return '这个位置没有微信记录。请选 xwechat_files 文件夹或它的上一级。';
    default: return '位置没有保存成功。请重新选择，仍有问题可复制诊断信息。';
  }
}

interface ConnectionStatus {
  title: string;
  detail: string;
  action: 'guide' | 'retry' | 'diagnose' | 'continue';
}

export function connectionStatus(result: WxDetect): ConnectionStatus {
  if (result.reason?.code === 'WX_SNAPSHOT_FAILED' && result.reason.userMessage === '无法访问微信数据目录') {
    return {
      title: result.reason.userMessage,
      detail: '请检查当前 Windows 用户能否打开该文件夹，或重新选择存储位置，再点「重新检测」。',
      action: 'retry',
    };
  }
  if (result.installed === false && result.clientRunning !== true) return {
    title: '未检测到电脑版微信',
    detail: '已安装的话请先启动并登录，再点「重新检测」。没有安装也可以先用本机清单。',
    action: 'retry',
  };
  if (result.clientRunning === false) return {
    title: '电脑版微信尚未启动',
    detail: '打开并登录电脑版微信，等聊天列表出现后点「重新检测」。',
    action: 'retry',
  };
  if ((result.accountCount ?? 0) > 1 && !result.accountVerified) return {
    title: '找到多个账号目录，无法确认当前账号',
    detail: '目录不能证明当前登录身份。可单独连接已授权的副本或 WeFlow，也可导入或粘贴群消息。',
    action: 'diagnose',
  };
  if (result.available && result.accountVerified) return {
    title: '已找到微信账号',
    detail: '请核对账号。只读取你选中的群，不会修改微信记录或发送消息。',
    action: 'continue',
  };
  if (needsPathSetup(result)) return {
    title: '还没找到聊天记录的位置',
    detail: '打开并登录电脑版微信，按下方示意找到存储位置。',
    action: 'guide',
  };
  switch (result.reason?.code) {
    case 'WX_NOT_LOGGED_IN': return {
      title: result.storageRoot ? '已找到存储位置，尚未识别到账号' : '请先登录电脑版微信',
      detail: '登录后等聊天列表出现，再点「重新检测」。已经登录？请核对存储位置。',
      action: 'retry',
    };
    case 'WX_KEY_UNAVAILABLE': return {
      title: result.storageRoot ? '位置已找到，暂时无法读取' : '当前设备暂时无法读取微信记录',
      detail: result.accountVerified
        ? '尚无有效的本机读取授权。可以先导入或粘贴群消息，已有待办照常提醒。'
        : '当前版本无法仅凭电脑版微信确认登录账号并读取群消息。无需改路径或更换识别密钥，可以先导入或粘贴群消息。',
      action: 'diagnose',
    };
    case 'WX_SCHEMA_UNSUPPORTED':
    case 'WX_VERSION_UNSUPPORTED': return {
      title: '暂不支持当前微信版本',
      detail: '请复制诊断信息给管理员确认兼容版本。无需重装微信，本机清单可照常使用。',
      action: 'diagnose',
    };
    case 'WX_BLOCKED_BY_SECURITY': return {
      title: '系统安全保护阻止了读取',
      detail: '请保留安全保护，复制诊断信息给管理员核查。本机清单可照常使用。',
      action: 'diagnose',
    };
    case 'WX_SNAPSHOT_FAILED': return {
        title: '暂时无法检查聊天记录',
        detail: '请确认本机存储位置可以访问，等待同步后点「重新检测」。仍有问题可复制诊断信息。',
        action: 'retry',
      };
    case 'WX_DB_LOCKED': return {
      title: '微信记录暂时不可用',
      detail: '请等待微信同步完成，再点「重新检测」。若仍无法读取，可复制诊断信息。',
      action: 'retry',
    };
    case 'WX_NO_LOCAL_RECORD': return {
      title: '还没有找到可用的本机记录',
      detail: '请确认微信已登录，等待消息同步后点「重新检测」。也可以核对存储位置。',
      action: 'retry',
    };
    default: return {
      title: '暂时无法确认微信状态',
      detail: '请重新检测。若仍无结果，可复制诊断信息，本机清单不受影响。',
      action: 'retry',
    };
  }
}

/** 始终使用脱敏信息，不能把旧账号目录标成已登录。 */
export function detectionFacts(result: WxDetect): string[] {
  const facts: string[] = [];
  if (result.clientRunning) facts.push('微信运行中');
  else if (result.installed) facts.push('已检测到微信');
  if (result.wxVersion) facts.push('版本 ' + result.wxVersion);
  if (result.storageRoot) facts.push('已找到存储位置');
  if (result.accountVerified && result.accountMasked) facts.push('已核实账号 ' + result.accountMasked);
  else if (result.accountCount) facts.push(result.accountCount + ' 个账号目录');
  return facts;
}
