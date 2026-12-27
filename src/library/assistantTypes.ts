export interface AssistantScope {
  groupIds: string[];
  from: string;
  to: string;
  keyword: string;
}

export interface AssistantForget {
  scope: AssistantScope;
  ticket: string;
  all: boolean;
}

export interface AssistantRequest {
  scope: AssistantScope;
  ticket: string;
  question: string;
  mode: 'summary' | 'question';
  remember: boolean;
  consent: boolean;
}

export interface AssistantTurn {
  question: string;
  points: { text: string; ids: number[] }[];
  at: string;
  used: number;
  total: number;
  tokens: number;
  attempts: number;
  compressed: boolean;
  model: string;
}

export interface AssistantState {
  ticket: string;
  model: string;
  blocked: 'privacy' | 'key' | 'quota' | null;
  total: number;
  maxMessages: number;
  turns: AssistantTurn[];
  recent: AssistantScope[];
  todayCalls: number;
  monthCalls: number;
  dayLimit: number | null;
  monthLimit: number | null;
  retries: number;
}
