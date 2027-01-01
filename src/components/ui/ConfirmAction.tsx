import { useEffect, useRef, useState } from 'react';
import { EdButton } from './Primitives';
import { localizeActionText } from '../../lib/action-language';

type Confirmation = {
  title: string;
  description: string;
  confirmLabel?: string;
  okOnly?: boolean;
  tone?: 'danger' | 'primary';
};
let presenter: ((request: Confirmation) => Promise<boolean>) | undefined;
export function confirmAction(request: Confirmation): Promise<boolean> {
  return presenter ? presenter(request) : Promise.resolve(false);
}
export function ConfirmationHost() {
  const [request, setRequest] = useState<Confirmation | null>(null);
  const resolve = useRef<((value: boolean) => void) | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  function finish(value: boolean) {
    const callback = resolve.current;
    resolve.current = null;
    dialog.current?.close();
    setRequest(null);
    callback?.(value);
  }
  useEffect(() => {
    const show = (next: Confirmation) => new Promise<boolean>(done => {
      if (resolve.current) { done(false); return; }
      resolve.current = done;
      setRequest(next);
    });
    presenter = show;
    return () => { if (presenter === show) presenter = undefined; resolve.current?.(false); resolve.current = null; };
  }, []);
  useEffect(() => { if (request && !dialog.current?.open) dialog.current?.showModal(); }, [request]);
  return <dialog ref={dialog} className="ed-confirm" aria-labelledby="ed-confirm-title"
    aria-describedby="ed-confirm-description" onCancel={event => { event.preventDefault(); finish(false); }}>
    {request && <>
      <h2 id="ed-confirm-title">{request.title}</h2>
      <p id="ed-confirm-description">{request.description}</p>
      <div className="flex justify-end gap-2">
        {!request.okOnly && <EdButton type="button" variant="outline" onClick={() => finish(false)}>{localizeActionText('Cancel')}</EdButton>}
        <EdButton type="button" variant={request.tone || 'danger'} onClick={() => finish(true)}>{localizeActionText(request.confirmLabel || 'Confirm')}</EdButton>
      </div>
    </>}
  </dialog>;
}
