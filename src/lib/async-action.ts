import type { FormEvent } from 'react';
import { actionErrorMessage, notifyAction } from './action-feedback';
import { localizeActionText } from './action-language';

const pendingForms = new WeakSet<HTMLFormElement>();
export function loadingLabel(label: string): string {
  return localizeActionText(englishLoadingLabel(label));
}
function englishLoadingLabel(label: string): string {
  const text = label.trim().toLowerCase();
  if (text.includes('add table')) return 'Adding Table...';
  if (text.includes('sign up') || text.includes('create account')) return 'Creating Account...';
  if (text.includes('log in') || text.includes('sign in')) return 'Logging In...';
  if (text.includes('verify')) return 'Verifying...';
  if (text.includes('resend')) return 'Sending Code...';
  if (text.includes('place order')) return 'Placing Order...';
  if (text.includes('collect')) return 'Processing Payment...';
  if (text.includes('save')) return 'Saving...';
  if (text.includes('delete') || text.includes('remove')) return 'Deleting...';
  if (text.includes('invite')) return 'Sending Invitation...';
  if (text.includes('add')) return 'Adding...';
  if (text.includes('send')) return 'Sending...';
  if (text.includes('create')) return 'Creating...';
  if (text.includes('download')) return 'Downloading...';
  return 'Updating...';
}

// Wrap form handlers so keyboard submission and pointer activation share one lock.
export function formAction(handler: (event: FormEvent<HTMLFormElement>) => unknown) {
  return async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (pendingForms.has(form)) return;
    pendingForms.add(form);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const button = submitter instanceof HTMLButtonElement ? submitter : null;
    const wasDisabled = button?.disabled ?? false;
    if (button) {
      button.dataset.edLoading = 'true';
      button.dataset.loadingLabel = button.dataset.loadingLabel || loadingLabel(button.textContent || '');
      button.setAttribute('aria-busy', 'true');
      button.disabled = true;
    }
    try {
      await handler(event);
    } catch (error) {
      notifyAction({ type: 'error', message: actionErrorMessage(error), persistent: true });
    } finally {
      pendingForms.delete(form);
      if (button) {
        button.disabled = wasDisabled;
        delete button.dataset.edLoading;
        delete button.dataset.loadingLabel;
        button.removeAttribute('aria-busy');
      }
    }
  };
}
