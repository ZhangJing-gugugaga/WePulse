export function finishLabel(completed: boolean, partial: boolean, running: boolean, runId: string) {
  if (running || runId || !(completed || partial)) return null;
  return partial ? '先看已读出的待办' : '打开待办清单';
}
