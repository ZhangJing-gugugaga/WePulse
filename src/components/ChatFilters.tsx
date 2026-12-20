import type { ChatFilter } from '../lib/conversations';

export function ChatFilters({ value, onChange }: { value: ChatFilter; onChange: (v: ChatFilter) => void }) {
  return <div className="wp-segmented" role="group" aria-label="会话类型">
    {(['all', 'group', 'private'] as const).map((key, i) =>
      <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
        {['全部', '群聊', '私聊'][i]}
      </button>)}
  </div>;
}
