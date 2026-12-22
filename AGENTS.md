# EasyDine development rules

- Use the shared `EdButton` for every new button. Use `unstyled` only to preserve a documented existing layout or integration.
- Use `AsyncButton` or `useAsyncAction` for asynchronous actions. Wrap form handlers with `formAction`.
- Protect mutations against duplicate execution on the server where duplicates affect business data. Preserve tenant scope, RBAC, RLS and payment validation.
- Handle loading, successful completion and failure. Never announce success before the server confirms it.
- Use `confirmAction` for destructive or sensitive operations when confirmation is appropriate.
- Use `notifyAction` for notifications. Include accessible names for icon buttons, visible focus and appropriate button types.
- Follow existing EasyDine design tokens. Avoid independent button styles, spinner implementations and notification systems unless the exception is documented.
- Add relevant functionality tests for new actions. Run `npm run check:buttons`, `npm run lint` and `npm test` with appropriate isolated test services.
- See `BUTTON_SYSTEM_GUIDE.md` for usage and exceptions.
