import { useCallback, useRef, useState } from 'react';
import { actionErrorMessage, notifyAction } from './action-feedback';
import { confirmAction } from '../components/ui/ConfirmAction';

export interface AsyncActionOptions {
  successMessage?: string;
  confirm?: { title: string; description: string; confirmLabel?: string };
  onError?: (error: unknown) => void;
}
export function useAsyncAction(action: () => Promise<unknown>, options: AsyncActionOptions = {}) {
  const lock = useRef(false);
  const [loading, setLoading] = useState(false);
  const run = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    try {
      if (options.confirm && !await confirmAction(options.confirm)) return;
      setLoading(true);
      await action();
      if (options.successMessage) notifyAction({ type: 'success', message: options.successMessage });
    } catch (error) {
      options.onError?.(error);
      notifyAction({ type: 'error', message: actionErrorMessage(error), persistent: true });
    } finally {
      lock.current = false;
      setLoading(false);
    }
  }, [action, options]);
  return { run, loading };
}
