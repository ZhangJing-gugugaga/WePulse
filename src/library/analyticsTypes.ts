export type Scope = 'private' | 'group' | 'footprint' | 'work';
export interface AnalyticsQuery {
  scope: Scope;
  groupId?: string;
  from?: string;
  to?: string;
  excluded: string[];
  yearReview?: boolean;
  repliesOnly?: boolean;
}
export type ReplyItem = Pick<TimelineItem, 'id'|'groupId'|'name'|'sender'|'at'|'excerpt'>;
export type ReplyList = { total:number; items:ReplyItem[] };
export interface ResponseTime {
  count: number;
  seconds: number;
}
export interface ContactStat {
  groupId: string;
  name: string;
  sent: number;
  received: number;
  firstAt: number;
  lastAt: number;
  firstId: number;
  lastId: number;
  openedMine: number;
  openedPeer: number;
  myWait: ResponseTime;
  peerWait: ResponseTime;
  mentions: number;
  isGroup: boolean;
}
export interface TimelineItem {
  kind: 'session' | 'mention' | 'mentionAll';
  id: number;
  groupId: string;
  name: string;
  sender: string;
  at: number;
  end: number;
  excerpt: string;
  sent: number;
  received: number;
  mine: boolean;
  myWait: number | null;
  peerWait: number | null;
}
export interface AnalyticsReport {
  signature: string;
  annual?: {
    months: {month:number;name:string;messages:number;firstId:number}[];
    posts: number;
    likes: number;
    comments: number;
  };
  sent: number;
  received: number;
  unknown: number;
  invalidTime: number;
  mentions: number;
  mentionAll: number;
  openedMine: number;
  openedPeer: number;
  myWait: ResponseTime;
  peerWait: ResponseTime;
  hours: number[];
  weekdays: number[];
  days: Record<string, number>;
  dayAnchors?: Record<string, [number,number]>;
  types: Record<string, number>;
  people: ContactStat[];
  members: {name: string; count: number; lastId: number; mine: boolean}[];
  memberTotal: number;
  phrases: {text: string; count: number; id: number}[];
  phraseTruncated: boolean;
  timeline: TimelineItem[];
  replies?: { mine:ReplyList; followUp:ReplyList };
  tasks: {active: number; done: number; followUp: number};
}
export type AnalyticsFormat = 'csv' | 'json' | 'png' | 'webm';
export interface AnalyticsSave {
  query: AnalyticsQuery;
  signature: string;
  format: AnalyticsFormat;
  bytes: number[];
}
