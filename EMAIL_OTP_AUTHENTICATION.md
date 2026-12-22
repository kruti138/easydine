# Owner email OTP authentication

## Architecture

Owners register with validated details, password confirmation and consent. The server stores a pending registration with a password hash. It creates the restaurant and owner and issues a session only after the email code is verified. New owner logins require a password and a code sent to the registered address. Session refresh does not require a new code. Other roles retain their existing authentication and administrator TOTP.

Owners sign in with their password and a code sent to their registered email, including owners with legacy TOTP. After successful email verification the transaction removes the owner's old TOTP secret and recovery codes and revokes old sessions. Unverified accounts cannot migrate automatically. This changes the authentication factor for owners and makes mailbox security critical. Other roles retain their existing MFA requirements.

Codes are generated using the operating system cryptographic random generator. PostgreSQL stores a keyed HMAC bound to the challenge, purpose and email, never the code. Row locks make verification single-use under concurrency. Codes expire in five minutes, with five attempts, a 60-second initial resend delay, progressive cooldowns and hourly account/IP limits. PostgreSQL advisory locks serialize send limits across instances. Redis remains in use for the application's existing distributed rate limiting. OTP verification and send limits remain authoritative in PostgreSQL if Redis is unavailable. Database or provider failure never grants a session.

Email OTP is susceptible to phishing and compromise of the recipient's mailbox. It is not phishing-resistant authentication.

## Endpoints

All paths are under `/api/auth`.

| Method and path | Purpose |
| --- | --- |
| POST /register-restaurant | Validate and stage registration |
| POST /login | Verify credentials and start the appropriate challenge |
| POST /owner-otp/verify | Verify registration, login, migration or reset code |
| POST /owner-otp/resend | Replace a code subject to limits |
| POST /owner-otp/change-registration-email | Invalidate the pending registration code and verify a new address |
| POST /mfa/verify | Verify an authenticator or recovery code for other privileged roles |
| POST /password/forgot | Request a reset code with a generic response |
| POST /password/reset | Consume a short-lived reset authorization and revoke sessions |
| POST /refresh | Rotate a valid session using the existing session mechanism |

The owner settings interface does not currently support changing the registered email. Registration address changes are supported before account creation. An authenticated email-change workflow would require separate verification of both addresses and session revocation before it can be enabled.

## Deployment

Configure `EMAIL_OTP_SECRET` with at least 32 bytes of independently generated secret material, consistently across all instances. Rotating it invalidates outstanding codes and resets the effective account/IP send counters, so coordinate rotation. Configure `RESEND_API_KEY` and `EMAIL_FROM` with a verified sender. Keep existing JWT, RLS, database, Redis, HTTPS and session settings. Never put secrets in source control.

Apply migration `018_owner_email_otp.sql` using the normal migration role. It adds nullable user timestamps, challenge attempt tracking, a reset token purpose and two RLS-protected tables. Ensure the restricted application role has the necessary table privileges through the deployment's existing grants process. Do not grant BYPASSRLS or disable FORCE RLS. Back up and verify migrations in staging first. No production migration was applied during this work.

Provider acceptance is synchronous and timed separately as `gateway` when `API_TIMING_ENABLED=true`. Acceptance does not prove inbox delivery. Test delivery to an explicitly authorized mailbox before rollout. The code does not place plaintext OTPs in the existing email outbox.

For owners who lose access to their mailbox, support must independently verify restaurant ownership through the established identity and business verification process before any authorized recovery action. There is no master code or automatic support bypass. A dedicated self-service ownership recovery system is not implemented. Registered email remains read-only in owner settings.

For a support case, record the request without disclosing whether an account exists. Require independent evidence of business ownership and review against the restaurant's existing verified business records. Escalate to a second authorized reviewer, record the decision and notify the existing address where possible. If ownership cannot be established, deny recovery. A secure mechanism for changing the registered address after this review remains a deployment dependency. Do not disable MFA or issue a session as a support shortcut.

## Verification

Run with a dedicated disposable `TEST_DATABASE_URL` distinct from `DATABASE_URL` and a restricted `TEST_APP_DATABASE_URL` for the same test database. The integration test creates and removes a random schema and injects a test-only delivery capture. Production never accepts that capture. Live Redis tests use unique temporary keys and clean them up.

```powershell
npm run lint
npm run build
node --import dotenv/config ./node_modules/vitest/vitest.mjs run tests/owner-email-otp.integration.test.ts --reporter=verbose
$env:RUN_REDIS_LIVE_TESTS='true'
node --import dotenv/config ./node_modules/vitest/vitest.mjs run tests/redis-live.test.ts --reporter=verbose
Remove-Item Env:RUN_REDIS_LIVE_TESTS
```

The OTP integration suite reports request timing samples without codes, credentials or addresses. Stage timings overlap. In particular, `otpVerify` includes registration and session creation. Test delivery is captured in memory, so these samples do not measure provider acceptance or inbox delivery.

## Observed Neon samples

One restricted-role test run measured registration at 3,099 ms with 10 queries and 29 PostgreSQL round trips, including first-use cleanup. Password login took 2,157 ms with 8 queries and 19 round trips. Login code verification took 1,150 ms with 7 queries and 10 round trips, including 118 ms for session creation. Reset request took 1,437 ms with 7 queries and 14 round trips. Reset code verification took 868 ms with 4 queries and 7 round trips. Registration verification took 3,126 ms with 22 queries and 27 round trips, including 1,752 ms for registration and 123 ms for session creation. These are individual test samples, not production latency or a before-and-after benchmark.

The test delivery capture excludes the external provider and inbox. To verify real delivery, use an explicitly authorized test mailbox in a staging deployment, confirm the sender and message content, and record provider acceptance and inbox receipt separately. No live OTP email was sent during this verification.

## Verification status

- Live restricted-role Neon OTP integration suite passed 3 tests. It exercised concurrent verification, expiry, attempt limits, purpose isolation, legacy migration, reset, provider failure and RLS denial.
- Live Redis suite passed 4 tests.
- TypeScript (`npm run lint`), production build and `git diff --check` passed.
- The last full regression run reported 26 passed files and 1 failed file, with 120 passed, 17 failed and 4 skipped tests. Subsequent fixture fixes were verified with individual suites. The owner registration/onboarding workflow passed in a focused rerun.
- The subsequent full workflow run reported 18 passed, 3 failed and 4 skipped. The registration failure was corrected and passed on rerun. Two unrelated workflow failures remain: game answer lookup returns 403 under restricted RLS, and shared-bill payment returns 404 where the test expects 409. Investigate these separately before deployment. The full regression suite has not been rerun after the final fixture correction.
- Real email delivery and browser end-to-end verification remain unverified. An authorized test mailbox and staging sender configuration are needed for delivery verification. No production deployment or migration was performed.

Production readiness is pending the remaining regression failures, live delivery, browser verification and deployment configuration checks.
