import type { OutgoingTurn } from './assistantChatState';

export type RecordRef = NonNullable<OutgoingTurn['body']['contextRef']>;
export const recordLabels: Record<RecordRef['type'], string> = {
  task: '待办', assignment: '作业', course: '课程', collection: '收藏', portfolio: '作品', transaction: '账单',
  subscription: '订阅', event: '事件', device: '设备', journal: '日记', email: '邮件', message: '会话',
};

const detailRoutes: [RegExp, RecordRef['type']][] = [
  [/^\/tasks\/([\w-]+)\/edit$/, 'task'],
  [/^\/assignments\/([\w-]+)$/, 'assignment'],
  [/^\/courses\/([\w-]+)$/, 'course'],
  [/^\/collection\/(?:article|video|link)\/([\w-]+)$/, 'collection'],
  [/^\/collection\/([\w-]+)\/edit$/, 'collection'],
  [/^\/portfolio\/(?!new$)([\w-]+)$/, 'portfolio'],
  [/^\/ledger\/(?!new$)([\w-]+)(?:\/edit)?$/, 'transaction'],
  [/^\/subscriptions\/([\w-]+)$/, 'subscription'],
  [/^\/events\/([\w-]+)$/, 'event'],
  [/^\/devices\/([\w-]+)$/, 'device'],
  [/^\/journal\/([\w-]+)\/edit$/, 'journal'],
  [/^\/email\/([\w-]+)$/, 'email'],
  [/^\/messages\/(?!alerts$)([\w-]+)$/, 'message'],
];

/** Parse only an existing local detail path. A query, label or URL can never become a model prompt. */
export function refForRoute(href: string): RecordRef | undefined {
  const [path, search] = href.split(/[?#]/, 2);
  for (const [pattern, type] of detailRoutes) {
    const id = pattern.exec(path)?.[1];
    if (id && id.length <= 100) return { type, id };
  }
  const selected = new URLSearchParams(search).get('selected');
  if (!selected || !/^[A-Za-z0-9_-]{1,100}$/.test(selected)) return;
  const lists: Record<string, RecordRef['type']> = {
    '/tasks': 'task', '/assignments': 'assignment', '/collection': 'collection', '/portfolio': 'portfolio',
    '/email': 'email', '/messages': 'message', '/events': 'event', '/messages/alerts': 'event',
  };
  if (Object.hasOwn(lists, path)) return { type: lists[path], id: selected };
}
