# EasyDine backup and recovery guide

**Current evidence:** no backup schedule, retention, provider recovery-point setting, completed backup artifact, or restore test was available in this workspace. The procedures below are proposed operational steps. They must be exercised by the infrastructure owner on an isolated target before they are treated as reliable.

## Roles and safeguards

- Assign a named database/infrastructure owner and an incident commander before launch; the repository does not identify them.
- Use the existing Neon resource and its currently available backup/restore capabilities only after confirming the account plan and settings. Do not assume point-in-time recovery or retention is enabled.
- Restrict backup artifacts and service files to approved staff. Backups contain user, restaurant, order and payment personal/business data. Encrypt at rest using the approved storage facility, record hashes, and apply approved retention/deletion rules.
- Never run restore commands against the source production database during a test. Restore into a separate isolated Neon branch/database first.
- Use `sslmode=verify-full` for direct PostgreSQL tooling connections.

## Create and verify a logical backup

1. Coordinate a maintenance window and record the database migration version and backup timestamp. For high-write operation, use a consistent provider snapshot/branch or approved point-in-time method; a standalone logical dump is consistent for the PostgreSQL snapshot it reads but does not itself establish a zero-data-loss recovery point.
2. Provision a protected libpq service file through the secret manager. Store host, database, read-authorized backup role, password and `sslmode=verify-full` in the user-only file; do not put passwords in command arguments, shell history or this repository. On Windows, place it in the PostgreSQL service-file location and restrict its ACL to the backup operator.
3. With PostgreSQL client utilities installed, run from PowerShell. `easydine-backup` is a service name in that protected file, not a database credential:

```powershell
$backupDir = Join-Path $env:LOCALAPPDATA 'EasyDineBackups'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $backupDir /inheritance:r /grant:r "$($identity):(OI)(CI)F" | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dumpPath = Join-Path $backupDir "easydine-$stamp.dump"
pg_dump --dbname='service=easydine-backup' --format=custom --no-owner --no-acl --file=$dumpPath
if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed' }
pg_restore --list $dumpPath | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Backup archive validation failed' }
Get-FileHash -Algorithm SHA256 -LiteralPath $dumpPath
```

4. Copy the encrypted artifact and its hash to the approved protected backup location. A local file is not an offsite backup. Verify access and retention from that facility, then securely remove temporary local copies according to the approved policy.
5. Record success/failure, size, timestamp, migration version and operator without recording credentials or customer details.

Do not use `--clean` or overwrite an existing database for the initial restore drill. Role/global settings are not captured by a normal `pg_dump`; restore required roles from the controlled infrastructure inventory or recreate them through approved IaC/admin steps. Never restore privileged role credentials from an unreviewed artifact.

## Restore drill

1. Create a disposable, isolated empty restore database/branch through the existing Neon account.
2. Configure protected service name `easydine-restore` to that target with TLS verification and sufficient restore privileges.
3. Restore without owner/ACL from the verified artifact:

```powershell
pg_restore --dbname='service=easydine-restore' --no-owner --no-acl --single-transaction 'C:\path\to\verified\easydine-backup.dump'
if ($LASTEXITCODE -ne 0) { throw 'Restore failed' }
```

4. Apply only the documented role/grant setup through the isolated migration procedure. Confirm migration versions, table counts, constraints, RLS/FORCE RLS settings, signed-context functions, representative tenant reads/writes and application smoke tests using restricted credentials.
5. Measure restore time, record the result, and reset/remove the disposable target through approved provider controls.

This is not a production recovery command. Before a real recovery, assess the latest consistent backup, provider outage status, point-in-time options, potential writes after the recovery point, and business-approved RPO/RTO. Obtain explicit change approval before production cutover.

## Incident actions

| Incident | Response |
|---|---|
| Database outage | Check provider status and network/TLS first. Keep app readiness out of rotation. Do not bypass RLS or point the app at a privileged role. Restore service only after provider recovery and read/write smoke checks. |
| Redis outage | Production startup is fail-closed; if an outage begins after startup, monitor readiness and rate-limit errors. Restore the existing TLS endpoint. Do not switch to per-process rate limits in a multi-instance production fleet. PostgreSQL remains authoritative for menu/orders/payments. |
| App server failure | Remove failed instance from traffic, preserve logs by request ID, restart/deploy the known release, and require readiness before returning traffic. Check graceful shutdown and socket reconnect behavior. |
| Failed deployment | Stop rollout and return traffic to the previous compatible application version. Do not run down migrations. If schema incompatibility exists, stop writes and execute an approved restore/reconciliation plan. |
| Accidental database deletion/corruption | Stop writes if safe, preserve the affected database and audit evidence, identify the last consistent provider snapshot or protected dump, restore to a new target, validate tenant/RLS and business totals, reconcile later writes, and approve cutover. Never overwrite first and investigate later. |
| Payment provider outage | Keep online collection unavailable; do not mark unpaid bills paid or assume checkout failure. Preserve pending attempts and reconcile with the provider before retry, refund or cash collection. Current production mode is disabled. |
| Email provider outage | Keep the existing outbox as the retry source, inspect queue/failure state and provider status, then resume with approved credentials. Do not delete queued security mail or expose invitation tokens. |
| Cloudinary outage | Keep existing database references and report upload failure. Retry only through the application’s managed upload flow; do not overwrite a different tenant asset. |
| Migration failure | Keep the HTTP server from accepting traffic; startup should fail before listen. Preserve migration logs without credentials. Because migration batches use an advisory lock and transaction, inspect the failed file and schema state on an isolated clone first. Correct forward with a reviewed migration; no automatic down migration exists. |
| Compromised credentials | Revoke/rotate at the existing provider, update app and migration roles separately, rotate JWT/RLS/table PIN/TOTP keys only through a planned session/secret migration, invalidate impacted sessions as required, and review audit logs. Do not paste old or new values in incident reports. |

## Recovery readiness gate

Do not mark backup/DR ready until the team has recorded an approved retention period, a recent successful backup, protected off-host storage, successful isolated restore, role/RLS validation, measured restore duration, recovery ownership and reconciliation/cutover runbook. None of those items is verified by this document.

