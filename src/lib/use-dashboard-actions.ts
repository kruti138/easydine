import { useRef, useState, type SyntheticEvent } from 'react';
import { confirmAction } from '../components/ui/ConfirmAction';

// Prevent duplicate submissions on the same control, without blocking unrelated actions.
export function useDashboardActions() {
  const pending = useRef(new WeakSet<EventTarget>());
  const [actionFailure,setActionFailure]=useState('');
  function guard<E extends SyntheticEvent>(operation:(event:E)=>Promise<unknown>) {
    return async (event:E) => {
      const control=event.currentTarget;
      if(event.type==='submit') event.preventDefault();
      if(pending.current.has(control)) return;
      pending.current.add(control);
      control.setAttribute('aria-busy','true');
      setActionFailure('');
      try { await operation(event); }
      catch (error:any) {
        const message = String(error?.message || '');
        if (error?.status === 403 && /plan|limit|capacity|feature/i.test(message)) {
          await confirmAction({ title: 'Plan limit reached', description: `${message} If you have any issue, please contact the EasyDine admin.`, confirmLabel: 'OK', okOnly: true });
          setActionFailure('');
        } else {
          setActionFailure(error.status===401 ? 'Sign in again to continue.'
            : error.status===403 ? 'You do not have permission for this action.'
            : error.status>=400 && error.status<500 ? error.message
            : 'Could not confirm the change. Refresh and check the result before retrying.');
        }
      } finally {
        pending.current.delete(control);
        control.removeAttribute('aria-busy');
      }
    };
  }
  return {guard,actionFailure};
}
