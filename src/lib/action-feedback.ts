export type NoticeType = 'success' | 'error' | 'warning' | 'info' | 'processing';
export interface ActionNotice { id: number; type: NoticeType; message: string; key?: string; persistent?: boolean }
let notices: ActionNotice[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const publish = () => listeners.forEach(listener => listener());
export const subscribeNotices = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const getNotices = () => notices;
export function dismissNotice(id: number) {
  notices = notices.filter(notice => notice.id !== id);
  publish();
}
export function notifyAction(notice: Omit<ActionNotice, 'id'>) {
  const key = notice.key || notice.type + ':' + notice.message;
  if (notices.some(item => item.key === key)) return;
  const id = ++nextId;
  notices = [...notices.slice(-4), { ...notice, key, id }];
  publish();
  if (!notice.persistent && notice.type !== 'processing') setTimeout(() => dismissNotice(id), notice.type === 'error' ? 7000 : 4000);
}
export function notifyMessage(message: string) {
  if (!message) return;
  const type = /unable|failed|error|could not/i.test(message) ? 'error' : /please|already|check/i.test(message) ? 'warning' : 'success';
  notifyAction({ type, message, persistent: type === 'error' });
}
export function actionErrorMessage(error: unknown): string {
  const e = error as { status?: number; name?: string; message?: string } | null;
  if (e?.status === 401) return 'Your session has expired. Please sign in again.';
  if (e?.status === 403) return 'You do not have permission for this action.';
  if (e?.status === 429) return 'Too many requests. Please wait and try again.';
  if (e?.status && e.status >= 400 && e.status < 500 && e.message && !/^Request failed/.test(e.message)) return e.message;
  return 'Could not confirm the change. Refresh and check the result before retrying.';
}
