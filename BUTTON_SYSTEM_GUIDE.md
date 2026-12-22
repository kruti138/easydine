# Button and action system

## Usage

Use `EdButton` from `src/components/ui/Primitives.tsx` for synchronous actions. It supports primary, secondary, outline, ghost, danger and success variants and sm, md and lg sizes. Set `type="button"` for actions inside forms and supply an accessible name for icon-only controls.

For asynchronous actions use `AsyncButton`:

```tsx
<AsyncButton
  variant="primary"
  action={saveChanges}
  loadingLabel="Saving..."
  successMessage="Changes saved."
  onError={error => console.debug('Save failed', error instanceof Error ? error.name : 'Unknown')}
>Save Changes</AsyncButton>
```

For forms, use `onSubmit={formAction(handleSubmit)}` and return the actual promise from the handler. Native form validation remains active. The wrapper locks the form synchronously and releases it on completion. Synchronous navigation and toggles need no toast.

Use `useAsyncAction` for custom controls, `notifyAction` for success, error, warning, information or processing notices, and `confirmAction` for sensitive operations. Set `persistent: true` for errors that require action. Supply a stable notice key to deduplicate related notifications. Add translations in `action-language.ts` for new standard messages. Customer language selection sets the document language.

```tsx
<AsyncButton
  variant="danger"
  action={deleteItem}
  loadingLabel="Deleting..."
  successMessage="Item deleted."
  confirm={{ title: 'Delete item?', description: 'This removes it from the menu.', confirmLabel: 'Delete' }}
>Delete</AsyncButton>
```

## Existing screens

The native button sites were moved to `EdButton` with `unstyled` to retain their established classes. The primitive provides press and focus feedback and tracks promises returned by click handlers. Form handlers use `formAction`. Existing controls that manage their own busy state can pass `loading` and `loadingLabel`. Return promises from callbacks for automatic loading and locking. Existing dashboard guards remain supported.

The owner Add Table form validates input, retains values on failure, refreshes the list after creation and displays the one-time PIN on the table. The server normalizes the table number and relies on the existing tenant-scoped unique constraint. QR generation remains in the existing table workflow.

## Server protection

Order and payment workflows retain their existing server-side validation, locks and provider checks. The client does not automatically retry financial endpoints after a 401. For owner category and menu item creation, the client supplies a random idempotency key, retained briefly after uncertain outcomes. The server records successful results in the same transaction as the mutation, scoped to tenant, user, operation and payload. Reusing a key with a different payload returns 409. Clients omitting the key retain legacy behavior. Different keys represent different actions.

Migration `019_action_idempotency.sql` creates a forced-RLS table with signed context checks. Apply it with the normal migration role and grant the restricted application role the required table privileges through the existing deployment process. No production migration was applied here. Stored results currently have no automated retention cleanup. Review retention before high-volume deployment.

## Enforcement

Run `npm run check:buttons` to reject raw button elements outside the primitive and unwrapped form submissions. Run `npm run inventory:buttons` to regenerate `BUTTON_INVENTORY.md`. The inventory counts source sites, including click, submit, change, keyboard and link sites. Rendered instances and indirect callbacks require manual testing. Internal primitive markup is the documented exception.

## Verification and limitations

The migration covered all TSX areas, including public, owner, manager, waiter, kitchen, cashier, customer, authentication, onboarding and administration. Existing button classes were retained. The initial scan found 206 native button sites and 107 shared sites. Of the 205 native sites outside the primitive, one obsolete notification dismiss control was subsequently replaced by the central host. The current inventory provides the final counts. All 31 form submissions were wrapped. Async candidate counts are static estimates, not proof that every callback returns a promise.

TypeScript, production build, architecture checks and 99 non-live regression tests passed. The focused button tests cover synchronous locking, failure recovery, notification deduplication and idempotency scope. Restricted-role Neon tests verified concurrent category replay, conflicting payload rejection, cross-context denial and duplicate table protection. The live Redis suite passed four tests.

The complete regression run finished with 27 passed files and one failed file. It reported 138 passed, two failed and four skipped tests. The failures were the existing game answer authorization path (403 instead of 200) and shared-bill payment path (404 instead of 409) in `tests/workflows.test.ts`. Both failures were observed before the button changes.

The in-app browser could not reach the local Vite server, so visual, keyboard and mobile browser verification remains outstanding. The full live workflow regression suites were not rerun for this change. Existing callbacks that catch errors or start work without returning a promise need individual review. Durable idempotency is implemented for category and menu creation; other operations rely on their existing business protections. Exhaustive end-to-end verification, payment sandbox testing and a full audit of all asynchronous callbacks remain outstanding. No application-wide performance improvement has been measured.
