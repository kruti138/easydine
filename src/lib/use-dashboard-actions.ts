import { useRef, useState, type SyntheticEvent } from 'react';
import { confirmAction } from '../components/ui/ConfirmAction';
import { classifySubscriptionError } from './subscription-restrictions';

// Prevent duplicate submissions on the same control, without blocking unrelated actions.
export function useDashboardActions() {
  const pending = useRef(new WeakSet<EventTarget>());
  const [actionFailure, setActionFailure] = useState('');
  function guard<E extends SyntheticEvent>(operation: (event: E) => Promise<unknown>) {
    return async (event: E) => {
      const control = event.currentTarget;
      if (event.type === 'submit') event.preventDefault();
      if (pending.current.has(control)) return;
      pending.current.add(control);
      control.setAttribute('aria-busy', 'true');
      setActionFailure('');
      try {
        await operation(event);
      } catch (error: any) {
        const classified = classifySubscriptionError(error);
        if (classified.kind === 'FEATURE_LOCKED') {
          setActionFailure('');
        } else if (classified.kind === 'LIMIT_REACHED') {
          await confirmAction({
            title: 'Plan Limit Reached',
            description: `${classified.message} Contact SoftDine Support if you need help upgrading your plan.`,
            confirmLabel: 'OK',
            okOnly: true,
            tone: 'primary',
          });
          setActionFailure('');
        } else if (classified.kind === 'SUBSCRIPTION_EXPIRED' || classified.kind === 'SUBSCRIPTION_SUSPENDED') {
          setActionFailure(classified.message);
        } else if (classified.kind === 'UNAUTHENTICATED') {
          setActionFailure('Sign in again to continue.');
        } else if (classified.kind === 'PERMISSION_DENIED') {
          setActionFailure('You do not have permission for this action.');
        } else if (error?.status >= 400 && error?.status < 500) {
          setActionFailure(classified.message);
        } else {
          setActionFailure('Could not confirm the change. Refresh and check the result before retrying.');
        }
      } finally {
        pending.current.delete(control);
        control.removeAttribute('aria-busy');
      }
    };
  }
  return { guard, actionFailure };
}
