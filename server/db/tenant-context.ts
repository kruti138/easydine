import { AsyncLocalStorage } from 'node:async_hooks';

export interface DatabaseTenantContext {
  tenantId: string | null;
  userId: string | null;
  tableId: string | null;
  tableSessionId: string | null;
  customerSessionId: string | null;
  customerTokenHash: string | null;
  systemAccess: boolean;
  authLookup: boolean;
  publicLookup: boolean;
  webhookAccess: boolean;
}

const storage = new AsyncLocalStorage<DatabaseTenantContext>();

function emptyContext(): DatabaseTenantContext {
  return {
    tenantId: null,
    userId: null,
    tableId: null,
    tableSessionId: null,
    customerSessionId: null,
    customerTokenHash: null,
    systemAccess: false,
    authLookup: false,
    publicLookup: false,
    webhookAccess: false,
  };
}

export function getDatabaseTenantContext(): DatabaseTenantContext {
  return storage.getStore() ?? emptyContext();
}

export function runWithDatabaseTenantContext<T>(work: () => T): T {
  return storage.run(emptyContext(), work);
}

function updateContext(update: Partial<DatabaseTenantContext>): void {
  const context = storage.getStore();
  if (!context) {
    storage.enterWith({ ...emptyContext(), ...update });
    return;
  }
  Object.assign(context, update);
}

export function setDatabaseTenantId(tenantId: string | null): void {
  updateContext({ tenantId });
}

export function setDatabaseUserId(userId: string | null): void {
  updateContext({ userId });
}

export function setDatabaseTableId(tableId: string | null): void {
  updateContext({ tableId });
}

export function setDatabaseTableSessionId(tableSessionId: string | null): void {
  updateContext({ tableSessionId });
}

export function setDatabaseCustomerSessionId(customerSessionId: string | null): void {
  updateContext({ customerSessionId });
}

export function setDatabaseCustomerTokenHash(customerTokenHash: string | null): void {
  updateContext({ customerTokenHash });
}

export function setDatabaseSystemAccess(enabled: boolean): void {
  updateContext({ systemAccess: enabled });
}

export function setDatabaseAuthLookup(enabled: boolean): void {
  updateContext({ authLookup: enabled });
}

export function setDatabasePublicLookup(enabled: boolean): void {
  updateContext({ publicLookup: enabled });
}

export function setDatabaseWebhookAccess(enabled: boolean): void {
  updateContext({ webhookAccess: enabled });
}

export function withDatabaseTenant<T>(tenantId: string, work: () => T): T {
  const current = getDatabaseTenantContext();
  return storage.run({ ...current, tenantId }, work);
}
