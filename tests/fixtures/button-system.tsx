import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AsyncButton } from '../../src/components/ui/AsyncButton';
import { EdButton } from '../../src/components/ui/Primitives';
import { ActionFeedback } from '../../src/components/ui/ActionFeedback';
import { ConfirmationHost } from '../../src/components/ui/ConfirmAction';
import { formAction } from '../../src/lib/async-action';
import '../../src/index.css';

function Fixture() {
  const [count, setCount] = useState(0);
  const finish = useRef<(() => void) | null>(null);
  const work = () => new Promise<void>(resolve => {
    setCount(n => n + 1);
    finish.current = resolve;
  });
  return <main className="p-8 space-y-4">
    <h1>Button system test</h1>
    <p>Actions started {count}</p>
    <AsyncButton action={work} loadingLabel="Adding Table..." successMessage="Table added successfully.">Add Table</AsyncButton>
    <form onSubmit={formAction(work)}>
      <label>Table name <input required defaultValue="T01" /></label>
      <EdButton type="submit" variant="outline">Save Changes</EdButton>
    </form>
    <EdButton type="button" onClick={() => { finish.current?.(); finish.current = null; }}>Complete test action</EdButton>
    <ActionFeedback /><ConfirmationHost />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
