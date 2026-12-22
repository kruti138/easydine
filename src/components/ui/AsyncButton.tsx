import { type ReactNode } from 'react';
import { EdButton } from './Primitives';
import { useAsyncAction, type AsyncActionOptions } from '../../lib/use-async-action';

export function AsyncButton({ children, action, loadingLabel, successMessage, confirm, onError, ...props }: {
  children: ReactNode;
  action: () => Promise<unknown>;
  loadingLabel: string;
  successMessage?: string;
} & AsyncActionOptions & Omit<React.ComponentProps<typeof EdButton>, 'onClick' | 'loading' | 'loadingLabel'>) {
  const { run, loading } = useAsyncAction(action, { confirm, successMessage, onError });
  return <EdButton {...props} type="button" loading={loading} loadingLabel={loadingLabel}
    onClick={() => { void run(); }}>{children}</EdButton>;
}
