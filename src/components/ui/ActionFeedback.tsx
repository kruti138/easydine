import { useSyncExternalStore } from 'react';
import { AlertCircle, CheckCircle, Info, LoaderCircle, X } from 'lucide-react';
import { dismissNotice, getNotices, subscribeNotices } from '../../lib/action-feedback';
import { EdButton } from './Primitives';
import { localizeActionText } from '../../lib/action-language';

export function ActionFeedback() {
  const notices = useSyncExternalStore(subscribeNotices, getNotices, getNotices);
  return <div className="ed-notices" aria-label="Notifications">
    {notices.map(notice => {
      const Icon = notice.type === 'success' ? CheckCircle : notice.type === 'error' || notice.type === 'warning' ? AlertCircle : notice.type === 'processing' ? LoaderCircle : Info;
      return <div key={notice.id} className={`ed-notice ed-notice-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
        <Icon size={18} className={notice.type === 'processing' ? 'animate-spin' : ''} aria-hidden="true" />
        <span>{localizeActionText(notice.message)}</span>
        <EdButton unstyled type="button" aria-label={localizeActionText('Dismiss notification')} onClick={() => dismissNotice(notice.id)}><X size={16} /></EdButton>
      </div>;
    })}
  </div>;
}
