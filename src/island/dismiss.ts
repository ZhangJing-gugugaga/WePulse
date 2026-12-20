// 只关闭发起退场的那一条，避免新提醒被旧回调清除。
export function dismiss(selector: string, finish: () => void) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) return finish();
  if (node.hasAttribute('data-leaving')) return;
  node.dataset.leaving = 'true';
  const animation = node.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === 'notice-out');
  if (!animation) return finish();
  void animation.finished.then(() => { if (node.isConnected) finish(); }, () => {
    if (node.isConnected) finish();
  });
}
