export type PanelTool = 'add' | 'search' | 'articles' | 'briefing' | null;

export function nextTool(current: PanelTool, requested: PanelTool, shortcut = false): PanelTool {
  return !shortcut && current === requested ? null : requested;
}
