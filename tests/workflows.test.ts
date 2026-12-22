import { openVerifiedFixture } from './support/authorized-table.ts';
import { runWithDatabaseTenantContext, setDatabaseAuthLookup, setDatabasePublicLookup, setDatabaseSystemAccess, setDatabaseTenantId, setDatabaseUserId, withDatabaseTenant } from '../server/db/tenant-context.ts';
import crypto from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import request from 'supertest';
import pg from 'pg';
import { io as createSocketClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { assertRestrictedApplicationRole, closeDatabase, createDatabase, initDatabase, runMigrations, setDbForTest, type Database, withTransaction } from '../server/db/database.ts';
import { seedDatabase } from '../server/db/seed.ts';
import { createTotpSecret, encryptTotpSecret, generateTotpCode, hashTablePin, sha256 } from '../server/lib/secure-tokens.ts';
import { initSocketIO } from '../server/services/socket.ts';
import { provisionRestrictedTestRole } from './support/restricted-test-role.ts';
import { advanceFixtureSendWindow, disableOwnerOtpFixtures, enableOwnerOtpFixtures, fixtureCode, verifyFixtureOtp } from './support/owner-otp-fixtures.ts';

let app: ReturnType<typeof createApp>;
let socketHttpServer: HttpServer;
let socketServer: ReturnType<typeof initSocketIO>;
let socketServerPort: number;
let db: Database;
// Fixture access uses explicit signed scopes. HTTP requests still use the
// restricted application connection and establish their own contexts.
function fixtureDatabase(scope: 'tenant' | 'auth' | 'system', tenant = 'rest_saffron_ember'): Database {
  const inScope = <T>(work: () => Promise<T>) => runWithDatabaseTenantContext(() => {
    if (scope === 'tenant') {
      setDatabaseTenantId(tenant);
      if (tenant === 'rest_saffron_ember') setDatabaseUserId('usr_owner_saffron');
      if (tenant === 'rest_legacy_both') setDatabaseSystemAccess(true);
    }
    if (scope === 'auth') setDatabaseAuthLookup(true);
    if (scope === 'system') setDatabaseSystemAccess(true);
    return work();
  });
  return { prepare(sql: string) {
    const statement = db.prepare(sql);
    return {
      get: (...args: unknown[]) => inScope(() => statement.get(...args)),
      all: (...args: unknown[]) => inScope(() => statement.all(...args)),
      run: (...args: unknown[]) => inScope(() => statement.run(...args)),
    };
  } } as unknown as Database;
}
const tenantFixture = fixtureDatabase('tenant');
const authFixture = fixtureDatabase('auth');
const systemFixture = fixtureDatabase('system');
const testSchema = `easydine_test_${process.pid}_${Date.now()}`;
let schemaCreated = false;
const configuredDatabaseUrl = process.env.DATABASE_URL;
const configuredTestDatabaseUrl = process.env.TEST_DATABASE_URL;
const configuredTestAppDatabaseUrl = configuredTestDatabaseUrl?.includes('127.0.0.1')
  ? undefined
  : process.env.TEST_APP_DATABASE_URL;
const ownerTotpSecrets = new Map<string, string>();

async function timedSetup<T>(stage: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try { return await work(); }
  finally { console.info(`[workflow-setup] ${stage} ${(performance.now() - started).toFixed(1)}ms`); }
}

function customerCookie(response: any): string {
  const cookies = (response.headers['set-cookie'] || []) as string[];
  return cookies.filter((cookie) => cookie.startsWith('easydine_customer_'))
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

function authCookie(response: any): string {
  const cookies = (response.headers['set-cookie'] || []) as string[];
  return cookies
    .filter((cookie) => /^(easydine_refresh|easydine_csrf)=/.test(cookie))
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

function cookieValue(cookieHeader: string, name: string): string {
  const cookie = cookieHeader.split('; ').find((part) => part.startsWith(`${name}=`));
  if (!cookie) throw new Error(`Missing ${name} cookie`);
  return decodeURIComponent(cookie.slice(name.length + 1));
}

function asCustomer(testRequest: any, response: any): any {
  const cookie = customerCookie(response);
  if (!cookie) throw new Error('Customer session cookie was not set');
  return testRequest.set('Cookie', cookie);
}

function directTestConnectionString(connectionString: string): string {
  const url = new URL(connectionString);
  url.hostname = url.hostname.replace(/-pooler(?=\.)/, '');
  return url.toString();
}

function sameDatabaseTarget(first: string, second: string): boolean {
  const firstUrl = new URL(directTestConnectionString(first));
  const secondUrl = new URL(directTestConnectionString(second));
  return firstUrl.hostname === secondUrl.hostname && firstUrl.pathname === secondUrl.pathname;
}

async function loginAs(email: string, password: string): Promise<string> {
  if (ownerTotpSecrets.has(email)) await advanceFixtureSendWindow(db);
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  if (res.body.mfaRequired) {
    const secret = ownerTotpSecrets.get(email);
    if (!secret) throw new Error(`Missing test MFA secret for ${email}`);
    const verified = await request(app).post('/api/auth/mfa/verify').send({
      challengeToken: res.body.challengeToken,
      code: generateTotpCode(secret),
    });
    expect(verified.status).toBe(200);
    if (verified.body.emailOtpRequired) {
      return (await verifyFixtureOtp(app, verified.body.challengeToken, email, 'MIGRATE')).body.token as string;
    }
    return verified.body.token as string;
  }
  if (res.body.emailOtpRequired) {
    return (await verifyFixtureOtp(app, res.body.challengeToken, email, 'LOGIN')).body.token as string;
  }
  expect(res.body.token).toBeTruthy();
  return res.body.token as string;
}

async function getTableQr(slug: string, tableNumber: string): Promise<string> {
  const restaurant = await runWithDatabaseTenantContext(() => {
    setDatabasePublicLookup(true);
    return db.prepare('SELECT id FROM restaurants WHERE slug = ?').get<{ id: string }>(slug);
  });
  if (!restaurant) throw new Error('Missing fixture restaurant');
  const row = await runWithDatabaseTenantContext(() => {
    setDatabaseTenantId(restaurant.id);
    setDatabasePublicLookup(true);
    return db.prepare('SELECT qr_token FROM tables WHERE upper(table_number) = upper(?)').get(tableNumber);
  });
  if (!row?.qr_token) throw new Error('Missing fixture table QR');
  return row.qr_token as string;
}

async function openAuthorizedTable(slug: string, tableNumber: string) {
  return openVerifiedFixture(app, db, slug, tableNumber);
}

describe('RestaurantOS End-to-End SaaS & Wait & Play Workflows', () => {
  it.skipIf(process.env.ED_BENCH !== '1' || !configuredTestDatabaseUrl?.includes('127.0.0.1'))('local performance sample', async () => {
    const token = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const auth = { Authorization: 'Bearer ' + token };
    const release = (id: string) => request(app).post('/api/waiter/tables/' + id + '/status').set(auth).send({status:'AVAILABLE'});
    const conflict = await release('tbl_s_08');
    console.log('BENCH conflict', conflict.status, conflict.body.error);
    expect(conflict.status).toBe(409);
    const sample = async (label: string, concurrency: number, count: number, fn: () => PromiseLike<{status:number}>) => {
      const times: number[] = [];
      let errors = 0;
      const cpu = process.cpuUsage();
      const start = performance.now();
      for (let i=0;i<count;i+=concurrency) await Promise.all(Array.from({length:concurrency}, async () => {
        const t = performance.now();
        const result = await fn();
        times.push(performance.now()-t);
        if (result.status >= 400) errors++;
      }));
      const elapsed = performance.now()-start;
      times.sort((a,b)=>a-b);
      const used = process.cpuUsage(cpu);
      console.log('BENCH',label,concurrency,JSON.stringify({ms:[.5,.95,.99].map(p=>+times[Math.ceil(times.length*p)-1].toFixed(2)),errors,rps:Math.round(count*1000/elapsed),cpuMs:Math.round((used.user+used.system)/1000),rssMB:Math.round(process.memoryUsage().rss/1048576)}));
      expect(errors).toBe(0);
    };
    const overview = () => request(app).get('/api/waiter/overview').set(auth);
    const menu = () => request(app).get('/api/public/r/saffron-ember/menu');
    await overview(); await menu();
    await sample('overview',1,20,overview);
    await sample('menu',1,20,menu);
    await sample('login',1,5,()=>request(app).post('/api/auth/login').send({email:'waiter@saffronember.com',password:'Waiter@123'}));
    for(let i=0;i<21;i++){
      const entry = await openAuthorizedTable('saffron-ember','T04');
      expect(entry.status).toBe(200);
      const start=performance.now();
      const result=await release('tbl_s_04');
      expect(result.status).toBe(200);
      if(i) console.log('BENCH release', (performance.now()-start).toFixed(2));
    }
    for (const n of [10,50,100]) await sample('overview',n,n,overview);
    const socket=createSocketClient('http://127.0.0.1:'+socketServerPort,{
      auth:{token},forceNew:true,transports:['websocket'],reconnection:false,
    });
    const receive = (name:string) => new Promise<number>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('Missing event')),5000);
      socket.once(name,()=>{clearTimeout(timeout);resolve(performance.now());});
    });
    try {
      await receive('joined:staff');
      const delays=[];
      for(let i=0;i<8;i++){
        const occupied=receive('table:changed');
        await openAuthorizedTable('saffron-ember','T04');
        await occupied;
        const available=receive('table:changed');
        const t=performance.now();
        await release('tbl_s_04').expect(200);
        delays.push(+((await available)-t).toFixed(2));
      }
      console.log('BENCH release-to-event',JSON.stringify(delays));
      socket.disconnect();
      const rejoined=receive('joined:staff');
      socket.connect();
      await rejoined;
      const floor=await request(app).get('/api/waiter/tables').set(auth).expect(200);
      expect(floor.body.tables.find((row:any)=>row.id==='tbl_s_04').status).toBe('AVAILABLE');
    } finally { socket.disconnect(); }
  });
  beforeAll(async () => {
    if (!configuredTestDatabaseUrl) {
      throw new Error('TEST_DATABASE_URL must point to a dedicated disposable PostgreSQL database');
    }
    if (configuredDatabaseUrl && sameDatabaseTarget(configuredTestDatabaseUrl, configuredDatabaseUrl)) {
      throw new Error('Refusing to run destructive workflow tests against the DATABASE_URL target');
    }
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to run workflow tests when NODE_ENV=production');
    }
    process.env.NODE_ENV = 'test';
    process.env.VITEST = 'true';
    process.env.JWT_SECRET = crypto.randomBytes(48).toString('base64url');
    process.env.TABLE_PIN_PEPPER = crypto.randomBytes(32).toString('base64');
    process.env.TOTP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    process.env.APP_URL = 'http://localhost:3000';
    enableOwnerOtpFixtures();

    const connectionString = directTestConnectionString(configuredTestDatabaseUrl);
    const adminPool = new pg.Pool({ connectionString });
    try {
      await timedSetup('neon-connect-and-create-schema', () => adminPool.query(`CREATE SCHEMA "${testSchema}"`));
      schemaCreated = true;
    } finally {
      await adminPool.end();
    }

    process.env.DATABASE_URL = connectionString;
    process.env.DB_SCHEMA = testSchema;
    db = initDatabase();
    setDbForTest(db);
    await timedSetup('migrations', () => runMigrations(db));
    await timedSetup('seed-fixtures', () => seedDatabase(db));
    if (configuredTestAppDatabaseUrl) {
      if (!sameDatabaseTarget(configuredTestAppDatabaseUrl, configuredTestDatabaseUrl)) {
        throw new Error('TEST_APP_DATABASE_URL must target the same disposable PostgreSQL database as TEST_DATABASE_URL');
      }
      await timedSetup('restricted-role-grants', () =>
        provisionRestrictedTestRole(testSchema, connectionString, configuredTestAppDatabaseUrl, configuredDatabaseUrl));
      await timedSetup('close-migration-pool', () => closeDatabase());
      db = createDatabase(directTestConnectionString(configuredTestAppDatabaseUrl));
      setDbForTest(db);
      await assertRestrictedApplicationRole(db);
    }
    await timedSetup('mfa-fixtures', async () => { for (const [email, userId] of [
      ['owner@saffronember.com', 'usr_owner_saffron'],
      ['owner@coastalspice.com', 'usr_owner_coastal'],
    ]) {
      const secret = createTotpSecret();
      ownerTotpSecrets.set(email, secret);
      await runWithDatabaseTenantContext(() => {
        setDatabaseUserId(userId);
        return db.prepare(`
        INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (user_id) DO UPDATE SET secret_encrypted = EXCLUDED.secret_encrypted, enabled_at = EXCLUDED.enabled_at
        `).run(userId, encryptTotpSecret(secret));
      });
    } });
    app = createApp();
    socketHttpServer = createServer(app);
    socketServer = initSocketIO(socketHttpServer);
    await new Promise<void>((resolve, reject) => {
      socketHttpServer.once('error', reject);
      socketHttpServer.listen(0, '127.0.0.1', () => {
        const address = socketHttpServer.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Socket test server did not bind a TCP port'));
          return;
        }
        socketServerPort = address.port;
        resolve();
      });
    });
  }, 120_000);

  afterAll(async () => {
    disableOwnerOtpFixtures();
    const cleanupStarted = performance.now();
    if (socketServer) {
      await new Promise<void>((resolve) => socketServer.close(() => resolve()));
    }
    if (socketHttpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        socketHttpServer.close((error) => error ? reject(error) : resolve());
      });
    }
    await closeDatabase();
    if (schemaCreated && configuredTestDatabaseUrl) {
      const adminPool = new pg.Pool({ connectionString: directTestConnectionString(configuredTestDatabaseUrl) });
      try {
        await adminPool.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`);
      } finally {
        await adminPool.end();
      }
    }
    console.info(`[workflow-setup] cleanup ${(performance.now() - cleanupStarted).toFixed(1)}ms`);
    delete process.env.DB_SCHEMA;
    if (configuredDatabaseUrl) process.env.DATABASE_URL = configuredDatabaseUrl;
    else delete process.env.DATABASE_URL;
  });

  it.skipIf(process.env.ED_BENCH !== '1' || !configuredTestDatabaseUrl?.includes('127.0.0.1'))('local workflow sample', async () => {
    const cashier=await loginAs('cashier@saffronember.com','Cashier@123');
    const root='/api/public/r/saffron-ember';
    for(let i=0;i<5;i++){
      const t=performance.now();
      await request(app).post('/api/auth/register-restaurant').send({
        restaurantName:'Bench '+i,slug:'bench-'+i,ownerName:'Sample Owner',email:'sample'+i+'@example.test',
        password:'TestingOnly@123',vegetarianConfirmed:true,
      }).expect(202);
      const signup=performance.now()-t;
      const entry=await openAuthorizedTable('saffron-ember',['T02','T04','T06','T07','T09'][i]);
      const tableSessionId=entry.body.tableSession.id;
      const a=performance.now();
      await asCustomer(request(app).post(root+'/orders'),entry)
        .send({tableSessionId,idempotencyKey:'sample-order-'+i,items:[{menuItemId:'item_01',quantity:1}]}).expect(201);
      const b=performance.now();
      await asCustomer(request(app).post(root+'/service-requests'),entry).send({tableSessionId,type:'WATER'}).expect(201);
      const c=performance.now();
      await request(app).post('/api/cashier/bills/generate').set('Authorization','Bearer '+cashier).send({tableSessionId}).expect(201);
      console.log('BENCH signup/order/service/bill',JSON.stringify([signup,b-a,c-b,performance.now()-c].map(n=>+n.toFixed(2))));
    }
    for(const sql of ["SELECT id FROM bills WHERE table_session_id='sess_saffron_t08' AND restaurant_id='rest_saffron_ember'",
      "SELECT id FROM payments WHERE bill_id='bill_seed_01'","SELECT id FROM service_requests WHERE table_session_id='sess_saffron_t03' AND status IN ('PENDING','ACCEPTED','IN_PROGRESS')"]){
      const rows=await db.prepare('EXPLAIN (ANALYZE,BUFFERS) '+sql).all();
      console.log('BENCH plan',rows[0]['QUERY PLAN'],rows.at(-1)?.['QUERY PLAN']);
    }
  });

  it('serializes waiter release, rejects stale visits and retains history', async () => {
    const waiter = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const second = await loginAs('waiter2@saffronember.com', 'Waiter@123');
    const kitchen = await loginAs('kitchen@saffronember.com', 'Kitchen@123');
    const owner = await loginAs('owner@saffronember.com', 'Owner@123');
    const created = await request(app).post('/api/owner/tables').set('Authorization','Bearer '+owner)
      .send({tableNumber:'T89', label:'Release fixture',capacity:2}).expect(201);
    const id = created.body.table.id;
    const base = '/api/public/r/saffron-ember';
    const release = (visitId:string, token=waiter, target=id) => request(app)
      .post('/api/waiter/tables/'+target+'/status').set('Authorization','Bearer '+token)
      .send({status:'AVAILABLE',visitId});
    const open = () => openAuthorizedTable('saffron-ember', 'T89');
    const entry = await open();
    const first = entry.body.tableSession.id;
    await release(first,kitchen).expect(403);
    await release(first,waiter,'tbl_c_01').expect(404);
    const socket = createSocketClient('http://127.0.0.1:'+socketServerPort, {
      auth:{token:waiter},forceNew:true,transports:['websocket'],reconnection:false,
    });
    const event = (name:string) => new Promise<any>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Missing '+name)),5000);
      socket.once(name,data=>{ clearTimeout(timer); resolve(data); });
    });
    try {
      await event('joined:staff');
      const notice=event('table:changed');
      const results=await Promise.all([release(first),release(first,second)]);
      expect(results.map(r=>r.status)).toEqual([200,200]);
      expect(await notice).toEqual({tableId:id});
    } finally { socket.disconnect(); }
    await release(first).expect(200);
    await asCustomer(request(app).get(base+'/session/'+first),entry).expect(403);
    const next=await open();
    const visit=next.body.tableSession.id;
    expect(visit).not.toBe(first);
    expect((await release(first).expect(409)).body.code).toBe('VISIT_CHANGED');
    await asCustomer(request(app).get(base+'/session/'+first),next).expect(403);
    const service=await asCustomer(request(app).post(base+'/service-requests'),next)
      .send({tableSessionId:visit,type:'WATER'}).expect(201);
    expect((await release(visit).expect(409)).body.details.pendingServiceRequests).toBe(1);
    for(const action of ['accept','complete']) await request(app)
      .post('/api/waiter/requests/'+service.body.serviceRequest.id+'/'+action)
      .set('Authorization','Bearer '+waiter).expect(200);
    await release(visit).expect(200);
    const third=await open();
    const last=third.body.tableSession.id;
    const state=await asCustomer(request(app).get(base+'/session/'+last),third).expect(200);
    expect(state.body.serviceRequests).toEqual([]);
    expect(state.body.orders).toEqual([]);
    expect(state.body.payments).toEqual([]);
    const [order,reset] = await Promise.all([
      asCustomer(request(app).post(base+'/orders'),third).send({tableSessionId:last,
        idempotencyKey:'visit-release-race',items:[{menuItemId:'item_01',quantity:1}]}),
      release(last),
    ]);
    if (order.status === 201) {
      expect(reset.status).toBe(409);
      await asCustomer(request(app).post(base+'/orders/'+order.body.order.id+'/cancel'),third)
        .send({tableSessionId:last}).expect(200);
      await release(last).expect(200);
    } else {
      expect([403,409]).toContain(order.status);
      expect(reset.status).toBe(200);
    }
    const fourth=await open();
    const current=fourth.body.tableSession.id;
    const [help,close]=await Promise.all([
      asCustomer(request(app).post(base+'/service-requests'),fourth).send({tableSessionId:current,type:'WATER'}),
      release(current),
    ]);
    if(help.status===201){
      expect(close.status).toBe(409);
      for(const action of ['accept','complete']) await request(app)
        .post('/api/waiter/requests/'+help.body.serviceRequest.id+'/'+action)
        .set('Authorization','Bearer '+waiter).expect(200);
      await release(current).expect(200);
    } else {
      expect([403,409]).toContain(help.status);
      expect(close.status).toBe(200);
    }
  });

  it.skipIf(!configuredTestDatabaseUrl?.includes('127.0.0.1'))('checks PostgreSQL release blockers and rollback on synthetic fixtures', async () => {
    const waiter=await loginAs('waiter@saffronember.com','Waiter@123');
    const owner=await loginAs('owner@saffronember.com','Owner@123');
    const created=await request(app).post('/api/owner/tables').set('Authorization','Bearer '+owner)
      .send({tableNumber:'T91',label:'Payment fixture',capacity:2}).expect(201);
    const id=created.body.table.id;
    const release=()=>request(app).post('/api/waiter/tables/'+id+'/status')
      .set('Authorization','Bearer '+waiter).send({status:'AVAILABLE'});
    const rest='rest_saffron_ember';
    const first=await openAuthorizedTable('saffron-ember','T91');
    const visit=first.body.tableSession.id;
    await tenantFixture.prepare(`INSERT INTO orders(id,restaurant_id,table_id,table_session_id,order_number,subtotal,tax_amount,total_amount)
      VALUES ('life_order',?,?,?,'LIFE-1',100,0,100)`).run(rest,id,visit);
    expect((await release().expect(409)).body.details.activeOrders).toBe(1);
    await tenantFixture.prepare("UPDATE orders SET status='SERVED' WHERE id='life_order'").run();
    expect((await release().expect(409)).body.details.unbilledVisits).toBe(1);
    await tenantFixture.prepare(`INSERT INTO bills(id,restaurant_id,table_id,table_session_id,bill_number,subtotal,gst_amount,total_amount,status)
      VALUES('life_bill',?,?,?,'LIFE-1',100,0,100,'UNPAID')`).run(rest,id,visit);
    expect((await release().expect(409)).body.details.unpaidBills).toBe(1);
    await tenantFixture.prepare("UPDATE bills SET status='PARTIAL' WHERE id='life_bill'").run();
    expect((await release().expect(409)).body.details.partialBills).toBe(1);
    await tenantFixture.prepare(`INSERT INTO payments(id,restaurant_id,bill_id,amount,method,status,receipt_number)
      VALUES('life_p1',?,'life_bill',50,'CASH','PAID','life_rc1'),
            ('life_p2',?,'life_bill',50,'RAZORPAY','PENDING_ONLINE','life_rc2')`).run(rest,rest);
    expect((await release().expect(409)).body.details.pendingVerifications).toBe(1);
    await tenantFixture.prepare("UPDATE payments SET status='PAID',verified_at=CURRENT_TIMESTAMP WHERE id='life_p2'").run();
    await tenantFixture.prepare("UPDATE bills SET status='PAID' WHERE id='life_bill'").run();
    await tenantFixture.prepare("UPDATE orders SET status='COMPLETED' WHERE id='life_order'").run();
    await tenantFixture.prepare("UPDATE table_sessions SET status='EXPIRED' WHERE id=?").run(visit);
    await tenantFixture.prepare("ALTER TABLE audit_logs ADD CONSTRAINT reject_fixture CHECK (resource_id <> '"+id.replaceAll("'","''")+"')").run();
    try { await release().expect(500); }
    finally { await tenantFixture.prepare('ALTER TABLE audit_logs DROP CONSTRAINT reject_fixture').run(); }
    expect((await tenantFixture.prepare('SELECT status FROM table_sessions WHERE id=?').get(visit))?.status).toBe('EXPIRED');
    await release().expect(200);
    const again=await openAuthorizedTable('saffron-ember','T91');
    await tenantFixture.prepare(`INSERT INTO orders(id,restaurant_id,table_id,table_session_id,order_number,subtotal,tax_amount,total_amount,status)
      VALUES ('life_void',?,?,?,'LIFE-2',100,0,100,'CANCELLED')`).run(rest,id,again.body.tableSession.id);
    await release().expect(200);
    expect((await tenantFixture.prepare("SELECT sum(amount) total FROM payments WHERE bill_id='life_bill'").get())?.total).toBe(100);
    expect((await tenantFixture.prepare("SELECT status FROM bills WHERE id='life_bill'").get())?.status).toBe('PAID');

    const checkout=await openAuthorizedTable('saffron-ember','T91');
    const online=checkout.body.tableSession.id;
    await tenantFixture.prepare(`INSERT INTO bills(id,restaurant_id,table_id,table_session_id,bill_number,subtotal,gst_amount,total_amount,status)
      VALUES('web_bill',?,?,?,'LIFE-3',100,0,100,'UNPAID')`).run(rest,id,online);
    await tenantFixture.prepare(`INSERT INTO payments(id,restaurant_id,bill_id,amount,method,status,receipt_number,razorpay_order_id)
      VALUES('web_p',?,'web_bill',100,'RAZORPAY','PENDING_ONLINE','life_rc3','order_fixture')`).run(rest);
    await tenantFixture.prepare(`INSERT INTO service_requests(id,restaurant_id,table_id,table_session_id,type)
      VALUES('web_sr',?,?,?,'REQUEST_BILL'),('water_sr',?,?,?,'WATER')`).run(rest,id,online,rest,id,online);
    const key=crypto.randomBytes(32).toString('hex');
    vi.stubEnv('RAZORPAY_WEBHOOK_SECRET',key);
    const hook=(amount:number)=>{
      const payload=JSON.stringify({id:'web_fixture',event:'payment.captured',payload:{payment:{entity:{
        id:'pay_fixture',order_id:'order_fixture',status:'captured',currency:'INR',amount,
      }}}});
      return request(app).post('/api/public/webhooks/razorpay').type('json')
        .set('X-Razorpay-Signature',crypto.createHmac('sha256',key).update(payload).digest('hex')).send(payload);
    };
    try {
      await hook(50).expect(500);
      const [payment,blocked]=await Promise.all([hook(10000),release()]);
      expect(payment.status).toBe(200);
      expect(blocked.status).toBe(409);
      expect((await hook(10000)).body.duplicate).toBe(true);
      expect((await release()).body.details.pendingServiceRequests).toBe(1);
      expect((await tenantFixture.prepare("SELECT status FROM service_requests WHERE id='web_sr'").get())?.status).toBe('COMPLETED');
      for(const action of ['accept','complete']) await request(app)
        .post('/api/waiter/requests/water_sr/'+action).set('Authorization','Bearer '+waiter).expect(200);
      await release().expect(200);
    } finally { vi.unstubAllEnvs(); }
  });

  it('rolls back a PostgreSQL transaction when the callback fails', async () => {
    const slug = `rollback-${Date.now()}`;
    await expect(
      runWithDatabaseTenantContext(() => {
        setDatabaseSystemAccess(true);
        return withTransaction(async (txDb) => {
        await txDb
          .prepare('INSERT INTO restaurants (id, slug, name) VALUES (?, ?, ?)')
          .run(`rollback_${Date.now()}`, slug, 'Rollback Test');
          throw new Error('force rollback');
        });
      })
    ).rejects.toThrow('force rollback');

    expect(await systemFixture.prepare('SELECT id FROM restaurants WHERE slug = ?').get(slug)).toBeUndefined();
  });

  it('rejects forged PostgreSQL tenant and system context without a signed backend context', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        SELECT set_config('app.tenant_id', 'forged-tenant', true),
               set_config('app.system_access', 'true', true),
               set_config('app.auth_lookup', 'true', true),
               set_config('app.context_signature', repeat('0', 64), true)
      `);
      const result = await client.query(`SELECT easydine_private.context_valid() AS valid`);
      expect(result.rows[0].valid).toBe(false);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  it('rotates refresh tokens concurrently and revokes a reused token family', async () => {
    const login = await request(app).post('/api/auth/login').send({
      email: 'cashier@saffronember.com',
      password: 'Cashier@123',
    });
    expect(login.status).toBe(200);
    const oldCookies = authCookie(login);
    const oldRefreshToken = cookieValue(oldCookies, 'easydine_refresh');
    const csrfToken = cookieValue(oldCookies, 'easydine_csrf');
    const refresh = () => request(app)
      .post('/api/auth/refresh')
      .set('Cookie', oldCookies)
      .set('X-CSRF-Token', csrfToken);

    const [first, concurrent] = await Promise.all([refresh(), refresh()]);
    expect(first.status).toBe(200);
    expect(concurrent.status).toBe(200);
    const firstSessionId = JSON.parse(Buffer.from(first.body.token.split('.')[1], 'base64url').toString('utf8')).sessionId;
    const concurrentSessionId = JSON.parse(Buffer.from(concurrent.body.token.split('.')[1], 'base64url').toString('utf8')).sessionId;
    expect(firstSessionId).toBe(concurrentSessionId);
    const rotatedCookies = authCookie(first);
    expect(cookieValue(rotatedCookies, 'easydine_refresh')).not.toBe(oldRefreshToken);
    const oldSession = await authFixture.prepare(`
      SELECT id, family_id FROM auth_sessions WHERE refresh_token_hash = ?
    `).get(sha256(oldRefreshToken)) as { id: string; family_id: string };
    const activeFamilySessions = await authFixture.prepare(`
      SELECT COUNT(*) AS count FROM auth_sessions
      WHERE family_id = ? AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
    `).get(oldSession.family_id) as { count: number };
    expect(Number(activeFamilySessions.count)).toBe(1);

    await authFixture.prepare(`
      UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP - INTERVAL '30 seconds'
      WHERE id = ?
    `).run(oldSession.id);
    const reused = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', oldCookies)
      .set('X-CSRF-Token', csrfToken);
    expect(reused.status).toBe(401);
    const remainingSessions = await authFixture.prepare(`
      SELECT COUNT(*) AS count FROM auth_sessions
      WHERE family_id = ? AND revoked_at IS NULL
    `).get(oldSession.family_id) as { count: number };
    expect(Number(remainingSessions.count)).toBe(0);

    const revokedAccess = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${first.body.token}`);
    expect(revokedAccess.status).toBe(401);
  });

  it('keeps overlapping transaction reads bound to their captured signed tenant', async () => {
    let closed!: Database;
    await withTransaction(async (tx) => {
      closed = tx;
      const read = (tenant: string) => withDatabaseTenant(tenant, () =>
        tx.prepare(`SELECT current_setting('app.tenant_id') AS tenant,
                           easydine_private.context_valid() AS valid`).get());
      const tenants = ['rest_saffron_ember', 'rest_saffron_ember', 'rest_coastal_spice', 'rest_saffron_ember'];
      expect(await Promise.all(tenants.map(read))).toEqual(tenants.map(tenant => ({ tenant, valid: true })));
      await withDatabaseTenant(tenants[0], () => tx.query("SELECT set_config('app.tenant_id', '', true)"));
      expect(await read(tenants[0])).toEqual({ tenant: tenants[0], valid: true });
    });
    await expect(closed.query('SELECT 1')).rejects.toThrow('Transaction is closed');
  });

  it('1. Customer QR ordering calculates totals server-side and deduplicates via idempotencyKey', async () => {
    const entry = await openAuthorizedTable('saffron-ember', 'T04');
    expect(entry.status).toBe(200);
    expect(entry.body.restaurant.slug).toBe('saffron-ember');
    expect(entry.body.table.tableNumber).toBe('T04');
    expect(entry.body.menuItems.length).toBeGreaterThanOrEqual(20);

    const { id: tableSessionId } = entry.body.tableSession;
    const idempotencyKey = 'idem_test_order_001';

    const submitSameOrder = () =>
      asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
        .send({
          tableSessionId,
          idempotencyKey,
          customerName: 'Aarav Patel',
          items: [{ menuItemId: 'item_01', quantity: 2 }],
        });
    const [orderRes1, orderRes2] = await Promise.all([submitSameOrder(), submitSameOrder()]);

    expect([orderRes1.status, orderRes2.status].sort()).toEqual([200, 201]);
    expect(orderRes1.body.order.status).toBe('PENDING');
    expect(orderRes1.body.order.subtotal).toBeGreaterThan(0);
    expect(orderRes1.body.order.total_amount).toBeGreaterThan(orderRes1.body.order.subtotal);

    const duplicateResponse = orderRes1.status === 200 ? orderRes1 : orderRes2;
    expect(duplicateResponse.body.deduplicated).toBe(true);
    expect(orderRes1.body.order.id).toBe(orderRes2.body.order.id);
  });

  it('2. Kitchen Display System processes order lifecycle and Waiter serves it', async () => {
    const kitchenToken = await loginAs('kitchen@saffronember.com', 'Kitchen@123');
    const waiterToken = await loginAs('waiter@saffronember.com', 'Waiter@123');

    const entry = await openAuthorizedTable('saffron-ember', 'T05');
    const { id: tableSessionId } = entry.body.tableSession;

    const placed = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: 'idem_kitchen_flow_1',
        items: [{ menuItemId: 'item_01', quantity: 1 }],
      });
    const orderId = placed.body.order.id as string;
    const itemId = placed.body.order.items[0].id as string;

    const queue = await request(app).get('/api/kitchen/queue').set('Authorization', `Bearer ${kitchenToken}`);
    expect(queue.status).toBe(200);
    expect(queue.body.orders.some((o: any) => o.id === orderId)).toBe(true);

    const acc = await request(app)
      .post(`/api/kitchen/orders/${orderId}/accept`)
      .set('Authorization', `Bearer ${kitchenToken}`);
    expect(acc.status).toBe(200);
    expect(acc.body.order.status).toBe('ACCEPTED');

    const prep = await request(app)
      .post(`/api/kitchen/orders/${orderId}/start-prep`)
      .set('Authorization', `Bearer ${kitchenToken}`);
    expect(prep.status).toBe(200);
    expect(prep.body.order.status).toBe('PREPARING');

    const ready = await request(app)
      .post(`/api/kitchen/items/${itemId}/ready`)
      .set('Authorization', `Bearer ${kitchenToken}`);
    expect(ready.status).toBe(200);
    expect(ready.body.order.status).toBe('READY');

    const served = await request(app)
      .post(`/api/waiter/orders/${orderId}/serve`)
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(served.status).toBe(200);
    expect(served.body.order.status).toBe('SERVED');
  });

  it('3. Service request workflow: customer sends WATER alert, waiter accepts & completes', async () => {
    const waiterToken = await loginAs('waiter2@saffronember.com', 'Waiter@123');
    const entry = await openAuthorizedTable('saffron-ember', 'T06');
    const { id: tableSessionId } = entry.body.tableSession;

    const srRes = await asCustomer(request(app).post('/api/public/r/saffron-ember/service-requests'), entry)
      .send({ tableSessionId, type: 'WATER', note: '2 chilled bottles' });
    expect(srRes.status).toBe(201);
    const reqId = srRes.body.serviceRequest.id as string;

    const acc = await request(app)
      .post(`/api/waiter/requests/${reqId}/accept`)
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(acc.status).toBe(200);
    expect(acc.body.serviceRequest.status).toBe('ACCEPTED');

    const done = await request(app)
      .post(`/api/waiter/requests/${reqId}/complete`)
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(done.status).toBe(200);
    expect(done.body.serviceRequest.status).toBe('COMPLETED');
  });

  it('4. Cashier billing, split check, discount, payment settlement & recipe inventory deduction', async () => {
    const cashierToken = await loginAs('cashier@saffronember.com', 'Cashier@123');
    const entry = await openAuthorizedTable('saffron-ember', 'T07');
    const { id: tableSessionId } = entry.body.tableSession;

    const paneerBefore = await tenantFixture.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get('ing_paneer') as {
      stock_qty: number;
    };

    await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: crypto.randomUUID(),
        items: [{ menuItemId: 'item_01', quantity: 2 }], // recipe requires 0.25kg paneer * 2 = 0.50kg
      });

    const gen = await request(app)
      .post('/api/cashier/bills/generate')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ tableSessionId });
    expect(gen.status).toBe(201);
    const billId = gen.body.bill.id as string;

    const split = await request(app)
      .post(`/api/cashier/bills/${billId}/split`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ splitCount: 2 });
    expect(split.status).toBe(200);
    expect(split.body.splits).toHaveLength(2);

    const disc = await request(app)
      .post(`/api/cashier/bills/${billId}/discount`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ discountAmount: 50, tipAmount: 40 });
    expect(disc.status).toBe(200);
    expect(disc.body.bill.discount_amount).toBe(50);

    const submitPayment = () =>
      request(app)
        .post(`/api/cashier/bills/${billId}/pay`)
        .set('Authorization', `Bearer ${cashierToken}`)
        .send({ method: 'UPI', confirmed:true, expectedOutstanding:disc.body.bill.total_amount });
    const simulatedOnlinePayment = await request(app)
      .post(`/api/cashier/bills/${billId}/pay`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ method: 'RAZORPAY' });
    expect(simulatedOnlinePayment.status).toBe(400);
    const payments = await Promise.all([submitPayment(), submitPayment()]);
    expect(payments.filter((response) => response.status === 200)).toHaveLength(1);
    expect(payments.filter((response) => response.status === 400 || response.status === 409)).toHaveLength(1);
    const pay = payments.find((response) => response.status === 200)!;
    expect(pay.body.bill.status).toBe('PAID');
    expect(pay.body.payment.verification_source).toBe('OFFLINE_STAFF');
    const paidPaymentCount = await tenantFixture
      .prepare("SELECT COUNT(*) AS count FROM payments WHERE bill_id = ? AND status = 'PAID'")
      .get(billId) as { count: number };
    expect(Number(paidPaymentCount.count)).toBe(1);

    const paneerAfter = await tenantFixture.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get('ing_paneer') as {
      stock_qty: number;
    };
    expect(Math.round((paneerBefore.stock_qty - paneerAfter.stock_qty) * 100)).toBe(50);
  });

  it('5. Wait & Play game session anti-cheat, server answer check, duplicate block & loyalty points', async () => {
    const entry = await openAuthorizedTable('saffron-ember', 'T08');
    const { id: tableSessionId } = entry.body.tableSession;
    const start = await asCustomer(request(app).post('/api/games/saffron-ember/start'), entry).send({
      gameCode: 'SPICE_QUIZ',
      playerName: 'Riya',
      tableSessionId,
    });
    expect(start.status).toBe(200);
    expect(start.body.questions.length).toBeGreaterThan(0);
    // Ensure server never leaks correct_index to the client
    expect(start.body.questions[0].correct_index).toBeUndefined();

    const { id: gameSessionId, nonce } = start.body.gameSession;
    const qId = start.body.questions[0].id as string;

    const check = await asCustomer(request(app).post('/api/games/saffron-ember/check-answer'), entry).send({
      gameSessionId,
      nonce,
      questionId: qId,
      selectedIndex: 0,
    });
    expect(check.status).toBe(200);
    expect(typeof check.body.correct).toBe('boolean');

    const complete1 = await asCustomer(request(app).post('/api/games/saffron-ember/complete'), entry).send({
      gameSessionId,
      nonce,
      score: 120,
      durationSecs: 25,
    });
    expect(complete1.status).toBe(200);
    expect(complete1.body.pointsAwarded).toBeGreaterThan(0);
    expect(complete1.body.wallet.points).toBeGreaterThan(50);

    // Duplicate submission must be blocked with 409
    const complete2 = await asCustomer(request(app).post('/api/games/saffron-ember/complete'), entry).send({
      gameSessionId,
      nonce,
      score: 120,
      durationSecs: 25,
    });
    expect(complete2.status).toBe(409);

    const hub = await asCustomer(
      request(app).get(`/api/games/saffron-ember/hub?tableSessionId=${tableSessionId}&playerName=Riya`),
      entry
    );
    expect(hub.status).toBe(200);
    expect(hub.body.leaderboard.some((r: any) => r.player_name === 'Riya')).toBe(true);
  });

  it('6. Spin & Win authoritative spin generates coupon and applies to customer order', async () => {
    // Force deterministic winning coupon slice for test verification
    await tenantFixture.prepare("UPDATE spin_wheel_slices SET is_active = 0 WHERE restaurant_id = 'rest_saffron_ember'").run();
    await tenantFixture.prepare(
      `INSERT INTO spin_wheel_slices (id, restaurant_id, label, reward_type, value, color, weight, is_active)
       VALUES ('sw_test_fixed', 'rest_saffron_ember', '₹100 Flat Off', 'FLAT_DISCOUNT', 100, '#f97316', 100, 1)`
    ).run();

    const entry = await openAuthorizedTable('saffron-ember', 'T06');
    const { id: tableSessionId } = entry.body.tableSession;

    const spin = await asCustomer(request(app).post('/api/games/saffron-ember/spin'), entry).send({
      playerName: 'Dev',
      tableSessionId,
    });
    expect(spin.status).toBe(200);
    expect(spin.body.coupon).toBeTruthy();
    const couponCode = spin.body.coupon.code as string;

    const orderRes = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: 'idem_coupon_order_1',
        couponCode,
        items: [{ menuItemId: 'item_01', quantity: 1 }],
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.order.discount_amount).toBe(100);

    // Reusing single-use coupon fails
    const validateAgain = await request(app)
      .post('/api/public/r/saffron-ember/validate-coupon')
      .send({ code: couponCode, subtotal: 500 });
    expect(validateAgain.status).toBe(404);
  });

  it('7. Multiplayer Table Challenge room creation & strict table-session security isolation', async () => {
    const t9 = await openAuthorizedTable('saffron-ember', 'T09');
    const t10 = await openAuthorizedTable('saffron-ember', 'T10');

    const createRoom = await asCustomer(request(app).post('/api/games/saffron-ember/rooms'), t9).send({
      tableSessionId: t9.body.tableSession.id,
      hostName: 'Kabir',
    });
    expect(createRoom.status).toBe(201);
    expect(createRoom.body.room.room_code).toBeTruthy();

    // T09 session sees its room
    const listOwn = await asCustomer(
      request(app).get(`/api/games/saffron-ember/rooms?tableSessionId=${t9.body.tableSession.id}`),
      t9
    );
    expect(listOwn.status).toBe(200);
    expect(listOwn.body.rooms.length).toBeGreaterThanOrEqual(1);

    // A forged table-session ID is rejected without the matching customer cookie.
    const listForged = await request(app).get(
      `/api/games/saffron-ember/rooms?tableSessionId=${t9.body.tableSession.id}`
    ).set('Cookie', customerCookie(t10));
    expect(listForged.status).toBe(403);

    // Different table T10 does not see T09's private table room
    const listOtherTable = await asCustomer(
      request(app).get(`/api/games/saffron-ember/rooms?tableSessionId=${t10.body.tableSession.id}`),
      t10
    );
    expect(listOtherTable.status).toBe(200);
    expect(listOtherTable.body.rooms.some((r: any) => r.id === createRoom.body.room.id)).toBe(false);
  });

  it('8. Strict multi-tenant isolation blocks cross-tenant access between Saffron & Ember and Coastal Spice', async () => {
    const coastalOwnerToken = await loginAs('owner@coastalspice.com', 'Coastal@123');

    // Coastal Spice owner tries to access Saffron & Ember overview via restaurantId parameter
    const crossTenantRes = await request(app)
      .get('/api/owner/overview?restaurantId=rest_saffron_ember')
      .set('Authorization', `Bearer ${coastalOwnerToken}`);
    expect(crossTenantRes.status).toBe(403);

    // Coastal Spice owner's own menu only contains Coastal Spice dishes (no Saffron & Ember dishes)
    const coastalMenu = await request(app)
      .get('/api/owner/menu')
      .set('Authorization', `Bearer ${coastalOwnerToken}`);
    expect(coastalMenu.status).toBe(200);
    expect(coastalMenu.body.items.some((i: any) => i.name === 'Malabar Veg Stew & Appam')).toBe(true);
    expect(coastalMenu.body.items.some((i: any) => i.name === 'Hyderabadi Saffron Dum Biryani')).toBe(false);

    // Waiter role cannot access Owner-only routes
    const waiterToken = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const forbiddenOwner = await request(app)
      .get('/api/owner/overview')
      .set('Authorization', `Bearer ${waiterToken}`);
    expect(forbiddenOwner.status).toBe(403);
  });

  it('9. Owner registration, 7-step onboarding settings, categories CRUD, custom staff sections & staff invitation acceptance', async () => {
    // 1. Register new restaurant owner
    const registration = {
      restaurantName: 'Royal Thali House',
      slug: 'royal-thali-house',
      ownerName: 'Kiran Patel',
      email: 'kiran@royalthali.com',
      password: 'Password@123',
      confirmPassword: 'Password@123',
      consent: true,
      phone: '+91 98250 99887',
      planCode: 'PROFESSIONAL',
      restaurantType: 'GUJARATI_THALI',
      foodCategory: 'Gujarati',
      vegetarianConfirmed: true,
    };
    const reg = await request(app).post('/api/auth/register-restaurant').send(registration);
    expect(reg.status).toBe(202);
    expect(reg.body.emailOtpRequired).toBe(true);
    const mfaConfirmed = await verifyFixtureOtp(app, reg.body.challengeToken, registration.email, 'REGISTER');
    await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: reg.body.challengeToken, purpose: 'REGISTER', code: fixtureCode(registration.email, 'REGISTER'),
    }).expect(400);
    const ownerToken = mfaConfirmed.body.token as string;

    // 2. Save Steps 1-6 restaurant onboarding settings (Pure Veg, optional GST off, Gujarati+Hindi+English)
    const saveSettings = await request(app)
      .put('/api/owner/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        restaurantType: 'PURE_VEG',
        foodCategory: 'Gujarati Thali',
        vegetarianConfirmed: true,
        gstRegistered: false,
        taxRate: 0,
        primaryColor: '#f97316',
        secondaryColor: '#10b981',
        menuAppearance: 'cards',
        showFoodImages: true,
        enabledLanguages: ['en', 'gu'],
        paymentMethods: ['CASH', 'UPI'],
        wifiSsid: 'RoyalThali_Guest',
        wifiPassword: 'Thali2026',
        wifiVisible: true,
        address: 'Fixture dining address',
        phone: '+91 90000 00000',
        onboardingCompleted: true,
        onboardingStep: 8,
      });
    expect(saveSettings.status).toBe(200);
    expect(saveSettings.body.restaurant.restaurant_type).toBe('PURE_VEG');
    expect(saveSettings.body.restaurant.gst_registered).toBe(0);
    expect(saveSettings.body.restaurant.onboarding_completed).toBe(1);

    // 3. Public QR menu reflects onboarding settings
    const pubMenu = await openAuthorizedTable('royal-thali-house', 'T01');
    expect(pubMenu.status).toBe(200);
    expect(pubMenu.body.restaurant.restaurantType).toBe('PURE_VEG');
    expect(pubMenu.body.restaurant.languages).toEqual(['en', 'gu']);

    // 4. Create custom staff section + invite a Waiter
    const customSec = await request(app)
      .post('/api/owner/staff-sections')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Bakery', mappedRole: 'KITCHEN_STAFF', description: 'Pastry & Breads' });
    expect(customSec.status).toBe(201);

    const inviteRes = await request(app)
      .post('/api/owner/staff/invite')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        fullName: 'Asha Mehta',
        email: 'asha.waiter@royalthali.com',
        phone: '+91 99000 11223',
        role: 'WAITER',
        departmentName: 'Waiter',
        permissions: ['ORDERS_VIEW'],
      });
    expect(inviteRes.status).toBe(201);
    const inviteToken = new URL(inviteRes.body.inviteUrl).pathname.split('/').pop() as string;

    // 5. Inspect & accept invitation (role is locked to WAITER, bound to Royal Thali House)
    const inspectInv = await request(app).get(`/api/auth/invitation/${inviteToken}`);
    expect(inspectInv.status).toBe(200);
    expect(inspectInv.body.invitation.role).toBe('WAITER');
    expect(inspectInv.body.restaurant.slug).toBe('royal-thali-house');

    const acceptInv = await request(app).post('/api/auth/accept-invitation').send({
      token: inviteToken,
      password: 'WaiterPass@123',
    });
    expect(acceptInv.status).toBe(200);
    expect(acceptInv.body.user.role).toBe('WAITER');
    expect(acceptInv.body.user.restaurantId).toBe(mfaConfirmed.body.user.restaurantId);

    const waiterTokenNew = acceptInv.body.token as string;
    // Waiter can access waiter endpoint for their restaurant, blocked from owner & admin & cross-tenant
    const waiterOv = await request(app)
      .get('/api/waiter/overview')
      .set('Authorization', `Bearer ${waiterTokenNew}`);
    expect(waiterOv.status).toBe(200);

    const blockedOwner = await request(app)
      .get('/api/owner/overview')
      .set('Authorization', `Bearer ${waiterTokenNew}`);
    expect(blockedOwner.status).toBe(403);

    await advanceFixtureSendWindow(db);
    const resetRequest = await request(app).post('/api/auth/password/forgot').send({ email: 'kiran@royalthali.com' });
    expect(resetRequest.status).toBe(202);
    const resetVerified = await verifyFixtureOtp(app, resetRequest.body.challengeToken, registration.email, 'RESET');
    const resetToken = resetVerified.body.resetToken as string;
    expect(resetToken).toBeTruthy();
    const changedPassword = 'NewOwnerPassword@123';
    const passwordReset = await request(app).post('/api/auth/password/reset').send({
      token: resetToken,
      password: changedPassword,
    });
    expect(passwordReset.status).toBe(200);
    const reusedReset = await request(app).post('/api/auth/password/reset').send({
      token: resetToken,
      password: changedPassword,
    });
    expect(reusedReset.status).toBe(400);
    await advanceFixtureSendWindow(db);
    await verifyFixtureOtp(app, (await request(app).post('/api/auth/password/forgot')
      .send({ email: registration.email }).expect(202)).body.challengeToken, registration.email, 'RESET');
    const expiredResetToken = crypto.randomBytes(32).toString('base64url');
    await authFixture.prepare(`
      INSERT INTO auth_one_time_tokens (id, user_id, token_hash, purpose, expires_at)
      VALUES (?, ?, ?, 'PASSWORD_RESET', CURRENT_TIMESTAMP - INTERVAL '1 minute')
    `).run(`expired_${crypto.randomUUID()}`, mfaConfirmed.body.user.id, sha256(expiredResetToken));
    const expiredReset = await request(app).post('/api/auth/password/reset').send({
      token: expiredResetToken,
      password: changedPassword,
    });
    expect(expiredReset.status).toBe(400);
    const invalidatedOwnerSession = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(invalidatedOwnerSession.status).toBe(401);

    await advanceFixtureSendWindow(db);
    const recoveryLogin = await request(app).post('/api/auth/login').send({
      email: 'kiran@royalthali.com',
      password: changedPassword,
    });
    expect(recoveryLogin.body.emailOtpRequired).toBe(true);
    const recoveryCode = fixtureCode(registration.email, 'LOGIN');
    const recoveryVerified = await verifyFixtureOtp(app, recoveryLogin.body.challengeToken, registration.email, 'LOGIN');
    expect(recoveryVerified.status).toBe(200);

    await request(app).post('/api/auth/owner-otp/verify').send({
      challengeToken: recoveryLogin.body.challengeToken, purpose: 'LOGIN', code: recoveryCode,
    }).expect(400);
  });

  it('10. Customer order isolation, Help single-waiter assignment + 4-stage lifecycle, dynamic menu move/edit, and per-user theme preferences', async () => {
    // 1. Customer order isolation on the same table
    const entry = await openAuthorizedTable('saffron-ember', 'T02');
    const entryB = await openAuthorizedTable('saffron-ember', 'T02');
    const { id: tableSessionId } = entry.body.tableSession;

    const ordCustA = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({
        tableSessionId,
        idempotencyKey: crypto.randomUUID(),
        items: [{ menuItemId: 'item_01', quantity: 1 }],
      });
    expect(ordCustA.status).toBe(201);

    const ordCustB = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entryB)
      .send({
        tableSessionId,
        idempotencyKey: crypto.randomUUID(),
        items: [{ menuItemId: 'item_02', quantity: 1 }],
      });
    expect(ordCustB.status).toBe(201);

    const cashierToken = await loginAs('cashier@saffronember.com', 'Cashier@123');
    const sharedBill = await request(app)
      .post('/api/cashier/bills/generate')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ tableSessionId });
    expect(sharedBill.status).toBe(201);

    const sessA = await asCustomer(
      request(app).get(`/api/public/r/saffron-ember/session/${tableSessionId}`),
      entry
    );
    expect(sessA.status).toBe(200);
    expect(sessA.body.orders.some((o: any) => o.id === ordCustA.body.order.id)).toBe(true);
    expect(sessA.body.orders.some((o: any) => o.id === ordCustB.body.order.id)).toBe(false);
    expect(sessA.body.bill).toBeFalsy();
    expect(sessA.body.payments).toEqual([]);

    const sharedBillRequest = await asCustomer(
      request(app).post('/api/public/r/saffron-ember/bill/request'),
      entry
    ).send({ tableSessionId });
    expect(sharedBillRequest.status).toBe(409);

    const sharedBillPayment = await asCustomer(
      request(app).post('/api/public/r/saffron-ember/bill/pay'),
      entry
    ).send({
      tableSessionId,
      billId: sharedBill.body.bill.id,
      method: 'CASH',
    });
    // RLS hides shared bills from individual guests, including their existence.
    expect(sharedBillPayment.status).toBe(404);
    expect(sharedBillPayment.body.error).toBe('Bill not found');

    // 2. Customer Help request -> single waiter claim -> In Progress -> Completed
    const helpRes = await asCustomer(request(app).post('/api/public/r/saffron-ember/service-requests'), entry)
      .send({
        tableSessionId,
        type: 'ASSISTANCE',
        note: 'Need help with spicy options',
      });
    expect(helpRes.status).toBe(201);
    const helpId = helpRes.body.serviceRequest.id as string;

    const waiter1Token = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const waiter2Token = await loginAs('waiter2@saffronember.com', 'Waiter@123');

    const acc1 = await request(app)
      .post(`/api/waiter/requests/${helpId}/accept`)
      .set('Authorization', `Bearer ${waiter1Token}`);
    expect(acc1.status).toBe(200);
    expect(acc1.body.serviceRequest.status).toBe('ACCEPTED');
    expect(acc1.body.serviceRequest.accepted_by_name).toBe('Rohan Verma');

    // Second waiter cannot accept an already-accepted request
    const acc2 = await request(app)
      .post(`/api/waiter/requests/${helpId}/accept`)
      .set('Authorization', `Bearer ${waiter2Token}`);
    expect(acc2.status).toBe(409);

    // Second waiter cannot complete another waiter's assigned request
    const comp2 = await request(app)
      .post(`/api/waiter/requests/${helpId}/complete`)
      .set('Authorization', `Bearer ${waiter2Token}`);
    expect(comp2.status).toBe(403);

    const prog1 = await request(app)
      .post(`/api/waiter/requests/${helpId}/in-progress`)
      .set('Authorization', `Bearer ${waiter1Token}`);
    expect(prog1.status).toBe(200);
    expect(prog1.body.serviceRequest.status).toBe('IN_PROGRESS');

    const comp1 = await request(app)
      .post(`/api/waiter/requests/${helpId}/complete`)
      .set('Authorization', `Bearer ${waiter1Token}`);
    expect(comp1.status).toBe(200);
    expect(comp1.body.serviceRequest.status).toBe('COMPLETED');

    // 3. Dynamic menu sections + Vegan item + move item between sections
    const ownerToken = await loginAs('owner@saffronember.com', 'Owner@123');
    const sec1 = await request(app)
      .post('/api/owner/categories')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Vegan Bowls', dietaryType: 'VEG' });
    expect(sec1.status).toBe(201);
    const sec2 = await request(app)
      .post('/api/owner/categories')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Chef Specials', dietaryType: 'VEGETARIAN' });
    expect(sec2.status).toBe(201);

    const newItem = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Quinoa Khichdi Bowl',
        categoryId: sec1.body.category.id,
        price: 320,
        dietaryType: 'VEGAN',
        description: 'Plant-based superfood bowl',
      });
    expect(newItem.status).toBe(201);
    expect(newItem.body.item.dietary_type).toBe('VEGAN');

    const movedItem = await request(app)
      .patch(`/api/owner/menu-items/${newItem.body.item.id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ categoryId: sec2.body.category.id, price: 350 });
    expect(movedItem.status).toBe(200);
    expect(movedItem.body.item.category_id).toBe(sec2.body.category.id);
    expect(movedItem.body.item.price).toBe(350);

    // 4. Per-user theme preferences isolation (Waiter 1 vs Waiter 2)
    const prefRes = await request(app)
      .put('/api/auth/preferences')
      .set('Authorization', `Bearer ${waiter1Token}`)
      .send({ themeMode: 'light', themeColor: '#10b981', language: 'gu' });
    expect(prefRes.status).toBe(200);
    expect(prefRes.body.preferences.themeMode).toBe('light');

    const me1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${waiter1Token}`);
    expect(me1.body.user.preferences.themeMode).toBe('light');
    expect(me1.body.user.preferences.themeColor).toBe('#10b981');

    const me2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${waiter2Token}`);
    expect(me2.body.user.preferences.themeMode).toBe('dark');
    expect(me2.body.user.preferences.themeColor).toBe('#f97316');
  });

  it('11. Enforces restaurant-specific dietary policy while exposing mixed-menu restaurants', async () => {
    // Reject registration without vegetarianConfirmed: true
    const regNoConfirm = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Green Leaf Cafe',
      slug: 'green-leaf-cafe',
      ownerName: 'Rohan Desai',
      email: 'rohan@greenleaf.com',
      password: 'Password@123',
      confirmPassword: 'Password@123',
      consent: true,
      restaurantType: 'VEG_CAFE',
      vegetarianConfirmed: false,
    });
    expect(regNoConfirm.status).toBe(400);

    const regMixed = await request(app).post('/api/auth/register-restaurant').send({
      restaurantName: 'Mixed Grill Bistro',
      slug: 'mixed-grill',
      ownerName: 'Dev Mehta',
      email: 'dev@mixedgrill.com',
      password: 'Password@123',
      confirmPassword: 'Password@123',
      consent: true,
      restaurantType: 'MIXED',
    });
    expect(regMixed.status).toBe(202);

    // Vegetarian-only owner operations continue rejecting NON_VEG content.
    const ownerToken = await loginAs('owner@saffronember.com', 'Owner@123');
    const badSettings = await request(app)
      .put('/api/owner/settings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ restaurantType: 'UNRECOGNIZED' });
    expect(badSettings.status).toBe(400);

    const badCat = await request(app)
      .post('/api/owner/categories')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Grills', dietaryType: 'NON_VEG' });
    expect(badCat.status).toBe(400);

    const badItem = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Chicken Skewers',
        categoryId: 'cat_s_starters',
        price: 390,
        isVeg: false,
        dietaryType: 'NON_VEG',
      });
    expect(badItem.status).toBe(400);

    // Multi-tag vegetarian dietary classifications save cleanly
    const multiTagItem = await request(app)
      .post('/api/owner/menu-items')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Jain & Swaminarayan Khichdi',
        categoryId: 'cat_s_mains',
        price: 310,
        dietaryTags: ['VEGETARIAN', 'JAIN', 'SWAMINARAYAN', 'NO_ONION_NO_GARLIC'],
      });
    expect(multiTagItem.status).toBe(201);
    expect(multiTagItem.body.item.dietaryTags).toEqual(
      expect.arrayContaining(['VEGETARIAN', 'JAIN', 'SWAMINARAYAN', 'NO_ONION_NO_GARLIC'])
    );

    // A mixed-menu restaurant and its non-vegetarian dishes are publicly available.
    await systemFixture.prepare(
      `INSERT INTO restaurants (id, slug, name, restaurant_type, vegetarian_confirmed, is_active, onboarding_completed)
       VALUES ('rest_legacy_both', 'legacy-grill', 'Legacy NonVeg Grill', 'BOTH', 0, 1, 1)`
    ).run();
    await fixtureDatabase('tenant', 'rest_legacy_both').prepare(
      `INSERT INTO categories (id, restaurant_id, name, dietary_type, is_active)
       VALUES ('cat_legacy_grills', 'rest_legacy_both', 'Grills', 'NON_VEG', 1)`
    ).run();
    await fixtureDatabase('tenant', 'rest_legacy_both').prepare(
      `INSERT INTO tables (id, restaurant_id, table_number, qr_token, dining_pin, dining_pin_hash)
       VALUES ('tbl_legacy_1', 'rest_legacy_both', 'T01', 'qr_legacy_1', '', ?)`
    ).run(hashTablePin('9999'));
    await fixtureDatabase('tenant', 'rest_legacy_both').prepare(
      `INSERT INTO menu_items (id, restaurant_id, category_id, name, price, is_veg, dietary_type, is_available)
       VALUES ('item_legacy_nv', 'rest_legacy_both', 'cat_legacy_grills', 'Non-Veg Curry', 490, 0, 'NON_VEG', 1)`
    ).run();

    const dirRes = await request(app).get('/api/public/restaurants');
    expect(dirRes.status).toBe(200);
    expect(dirRes.body.restaurants.some((r: any) => r.slug === 'saffron-ember')).toBe(true);
    expect(dirRes.body.restaurants.some((r: any) => r.slug === 'legacy-grill')).toBe(true);

    const blockedLegacy = await request(app).get('/api/public/r/legacy-grill/menu');
    expect(blockedLegacy.status).toBe(200);
    expect(blockedLegacy.body.menuItems.some((m: any) => m.id === 'item_legacy_nv')).toBe(true);

    const previewSaffron = await request(app).get('/api/public/r/saffron-ember/menu');
    expect(previewSaffron.status).toBe(200);
    expect(previewSaffron.body.reviews.length).toBeLessThanOrEqual(10);
    expect(previewSaffron.body.tablesList.length).toBeGreaterThan(0);
    for (const table of previewSaffron.body.tablesList) {
      expect(Object.keys(table).sort()).toEqual(['capacity', 'label', 'status', 'table_number']);
    }
    expect(previewSaffron.body.menuItems.some((m: any) => m.is_veg === 0)).toBe(false);

    const t4 = await openAuthorizedTable('saffron-ember', 'T04');
    const mixedTable = await openAuthorizedTable('legacy-grill', 'T01');
    const orderLegacyItem = await asCustomer(request(app).post('/api/public/r/legacy-grill/orders'), mixedTable)
      .send({
        tableSessionId: mixedTable.body.tableSession.id,
        idempotencyKey: 'idem_allow_mixed_nv',
        items: [{ menuItemId: 'item_legacy_nv', quantity: 1 }],
      });
    expect(orderLegacyItem.status).toBe(201);
  });

  it('12. Table ordering requires valid QR token or 4-digit Table PIN (table number alone is rejected)', async () => {
    // Entering table number alone without qr or pin is rejected with 403 requiresPin
    const unauth = await request(app).get('/api/public/r/saffron-ember/table/T04');
    expect(unauth.status).toBe(403);
    expect(unauth.body.requiresPin).toBe(true);

    // Wrong PIN fails
    const badPin = await request(app)
      .post('/api/public/r/saffron-ember/verify-table')
      .send({ tableNumber: 'T04', diningPin: '0000' });
    expect(badPin.status).toBe(403);

    // Valid table PIN returns authorized QR redirectUrl and active tableSession
    const okPin = await request(app)
      .post('/api/public/r/saffron-ember/verify-table')
      .send({ tableNumber: 'T04', diningPin: '1004' });
    expect(okPin.status).toBe(200);
    expect(okPin.body.verified).toBe(true);
    expect(okPin.body.redirectUrl).toContain('/r/saffron-ember/table/T04?qr=');
    expect(okPin.body.tableSession.customerSessionId).toBeTruthy();

    // Opening the returned redirectUrl succeeds
    const opened = await request(app).get(`/api/public${okPin.body.redirectUrl}`)
      .set('Cookie', customerCookie(okPin));
    expect(opened.status).toBe(200);
    expect(opened.body.table.tableNumber).toBe('T04');
  });

  it('authenticates Socket.IO staff and customer sessions and rejects invalid origins and table rooms', async () => {
    const origin = 'http://localhost:3000';
    const connectSocket = (
      auth: Record<string, string>,
      options: { cookie?: string; origin?: string } = {}
    ): Promise<ClientSocket> => new Promise((resolve, reject) => {
      const socket = createSocketClient(`http://127.0.0.1:${socketServerPort}`, {
        transports: ['websocket'],
        auth,
        extraHeaders: {
          ...(options.cookie ? { Cookie: options.cookie } : {}),
          Origin: options.origin ?? origin,
        },
        reconnection: false,
        timeout: 5000,
      });
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (error) => {
        socket.close();
        reject(error);
      });
    });

    const managerToken = await loginAs('manager@saffronember.com', 'Manager@123');
    const staffSocket = await connectSocket({ token: managerToken });
    expect(staffSocket.connected).toBe(true);
    staffSocket.close();

    await expect(connectSocket({ token: 'invalid.jwt.token' })).rejects.toThrow();
    await expect(connectSocket({}, { origin: 'https://attacker.example' })).rejects.toThrow();

    const entry = await openAuthorizedTable('saffron-ember', 'T01');
    expect(entry.status).toBe(200);
    const customerSocket = await connectSocket(
      { tableSessionId: entry.body.tableSession.id },
      { cookie: customerCookie(entry) }
    );
    const tableJoined = new Promise<Record<string, unknown>>((resolve) => {
      customerSocket.once('joined:table', resolve);
    });
    customerSocket.emit('join:table', { tableSessionId: entry.body.tableSession.id });
    expect(await tableJoined).toMatchObject({ tableSessionId: entry.body.tableSession.id });

    const rejectedRoom = new Promise<Record<string, unknown>>((resolve) => {
      customerSocket.once('socket:error', resolve);
    });
    customerSocket.emit('join:table', { tableSessionId: 'another-tenants-session' });
    expect(await rejectedRoom).toMatchObject({ error: 'Invalid table session' });

    await tenantFixture.prepare(`
      UPDATE customer_sessions SET revoked_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(entry.body.tableSession.customerSessionId);
    const revokedRoom = new Promise<Record<string, unknown>>((resolve) => {
      customerSocket.once('socket:error', resolve);
    });
    customerSocket.emit('join:table', { tableSessionId: entry.body.tableSession.id });
    expect(await revokedRoom).toMatchObject({ error: 'Invalid table session' });
    customerSocket.close();
  }, 30_000);

  it('17. Operating cutoff, concurrent last-stock orders, fulfillment, cashier settlement and safe reset', async () => {
    const owner = await loginAs('owner@saffronember.com', 'Owner@123');
    const kitchen = await loginAs('kitchen@saffronember.com', 'Kitchen@123');
    const cashier = await loginAs('cashier@saffronember.com', 'Cashier@123');
    const waiter = await loginAs('waiter@saffronember.com', 'Waiter@123');
    const ownerHeader = { Authorization: `Bearer ${owner}` };

    const table = await request(app).post('/api/owner/tables').set(ownerHeader)
      .send({ tableNumber: 'T88', label: 'Operations Test', capacity: 4 }).expect(201);
    const tableId = table.body.table.id as string;

    await tenantFixture.prepare(`
      INSERT INTO menu_items (id, restaurant_id, category_id, name, price, is_veg, dietary_type, is_available)
      VALUES ('item_last_stock', 'rest_saffron_ember', 'cat_s_mains', 'Fixture Veg Plate', 101, 1, 'VEGETARIAN', 1)
    `).run();
    await tenantFixture.prepare(`
      INSERT INTO ingredients (id, restaurant_id, name, unit, stock_qty, min_threshold)
      VALUES ('ing_last_stock', 'rest_saffron_ember', 'Fixture Ingredient', 'unit', 1, 0)
    `).run();
    await tenantFixture.prepare(`
      INSERT INTO recipes (id, restaurant_id, menu_item_id, ingredient_id, qty_required)
      VALUES ('recipe_last_stock', 'rest_saffron_ember', 'item_last_stock', 'ing_last_stock', 1)
    `).run();

    const first = await openAuthorizedTable('saffron-ember', 'T88');
    const second = await openAuthorizedTable('saffron-ember', 'T88');
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const sessionId = first.body.tableSession.id as string;
    const ordersUrl = '/api/public/r/saffron-ember/orders';
    const orderBody = (key: string) => ({
      tableSessionId: sessionId, idempotencyKey: key, items: [{ menuItemId: 'item_last_stock', quantity: 1 }],
    });

    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'CLOSING', timezone: 'Asia/Kolkata', hours: [] }).expect(200);
    await asCustomer(request(app).post(ordersUrl), first).send(orderBody('task8-closed')).expect(409);
    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'OPEN', timezone: 'Asia/Kolkata', hours: [] }).expect(200);

    const entries = [first, second];
    const attempts = await Promise.all(entries.map((entry, index) =>
      asCustomer(request(app).post(ordersUrl), entry).send(orderBody('task8-stock-' + index))));
    expect(attempts.map((attempt) => attempt.status).sort()).toEqual([201, 409]);
    const index = attempts.findIndex((attempt) => attempt.status === 201);
    const winner = entries[index];
    const orderId = attempts[index].body.order.id as string;
    await asCustomer(request(app).post(ordersUrl), winner).send(orderBody('task8-stock-' + index)).expect(200);
    await request(app).patch(`/api/owner/tables/${tableId}`).set(ownerHeader)
      .send({ status: 'AVAILABLE' }).expect(409);

    const accept = await Promise.all([0, 1].map(() => request(app)
      .post(`/api/kitchen/orders/${orderId}/accept`).set('Authorization', `Bearer ${kitchen}`)));
    expect(accept.map((response) => response.status).sort()).toEqual([200, 409]);

    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'CLOSING', timezone: 'Asia/Kolkata', hours: [] }).expect(200);
    await asCustomer(request(app).post('/api/public/r/saffron-ember/orders/' + orderId + '/cancel'), winner)
      .send({ tableSessionId: sessionId }).expect(409);
    await request(app).post(`/api/kitchen/orders/${orderId}/start-prep`)
      .set('Authorization', `Bearer ${kitchen}`).expect(200);
    await request(app).post(`/api/kitchen/orders/${orderId}/ready`)
      .set('Authorization', `Bearer ${kitchen}`).expect(200);
    await request(app).post(`/api/waiter/orders/${orderId}/serve`)
      .set('Authorization', `Bearer ${waiter}`).expect(200);

    const cashierHeader = { Authorization: `Bearer ${cashier}` };
    const billRequests = await Promise.all([
      asCustomer(request(app).post('/api/public/r/saffron-ember/bill/request'), winner).send({ tableSessionId: sessionId }),
      request(app).post('/api/cashier/bills/generate').set(cashierHeader).send({ tableSessionId: sessionId }),
    ]);
    expect(billRequests.map((result) => result.status)).toEqual([200, 201]);
    const bill = billRequests[0].body.bill;
    expect(bill.id).toBe(billRequests[1].body.bill.id);
    expect(bill.gst_amount).toBe(5.05);
    await asCustomer(request(app).post('/api/public/r/saffron-ember/bill/pay'), winner)
      .send({ tableSessionId: sessionId, billId: bill.id, method: 'CASH' }).expect(200);
    await request(app).patch(`/api/owner/tables/${tableId}`).set(ownerHeader)
      .send({ status: 'AVAILABLE' }).expect(409);
    await request(app).post(`/api/cashier/bills/${bill.id}/pay`).set(cashierHeader)
      .send({ method: 'CASH' }).expect(400);
    const collect=(method:string,expectedOutstanding:number,amount?:number)=>request(app)
      .post('/api/cashier/bills/'+bill.id+'/pay').set(cashierHeader)
      .send({method,confirmed:true,expectedOutstanding,amount});
    await collect('CASH',bill.total_amount,Number((bill.total_amount-0.01).toFixed(2))).expect(200);
    await collect('CASH',bill.total_amount).expect(409);
    await collect('CARD',0.01).expect(200);

    await asCustomer(request(app).post('/api/public/r/saffron-ember/bill/receipt-email'), winner)
      .send({ tableSessionId: sessionId, billId: bill.id, email: 'operations-fixture@example.test' }).expect(202);
    const floor = await request(app).get('/api/waiter/overview').set('Authorization','Bearer '+waiter);
    expect(floor.body.tables.find((t:any)=>t.id===tableId).status).toBe('CLEANING');
    await request(app).post(`/api/waiter/tables/${tableId}/status`).set('Authorization','Bearer '+waiter)
      .send({status:'AVAILABLE',visitId:sessionId}).expect(200);
    await asCustomer(request(app).post(ordersUrl), winner).send(orderBody('task8-reset')).expect(403);
    const stock = await tenantFixture.prepare('SELECT stock_qty FROM ingredients WHERE id = ?').get('ing_last_stock');
    expect(stock?.stock_qty).toBe(0);

    await request(app).put('/api/owner/operating-status').set(ownerHeader)
      .send({ status: 'OPEN', timezone: 'Asia/Kolkata', hours: [] }).expect(200);
  });


  it.runIf(
    configuredTestDatabaseUrl?.startsWith('postgresql://task8_local@127.0.0.1:55481/easydine_task8_disposable') === true ||
    configuredTestDatabaseUrl?.startsWith('postgresql://postgres@127.0.0.1:55439/easydine_test') === true
  )('18. Restricted PostgreSQL reads only see the active tenant inventory reservations', async () => {
    const setupUrl = new URL(configuredTestDatabaseUrl!);
    if (setupUrl.hostname !== '127.0.0.1' || !['/easydine_task8_disposable', '/easydine_test'].includes(setupUrl.pathname)) {
      throw new Error('Expected the disposable local PostgreSQL database');
    }
    const role = 'task8_rls_' + process.pid;
    const ownerDb = await db.connect();
    setupUrl.username = role;
    const restricted = createDatabase(setupUrl.toString());
    try {
      await ownerDb.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOBYPASSRLS`);
      await ownerDb.query(`GRANT USAGE ON SCHEMA "${testSchema}", easydine_private TO "${role}"`);
      await ownerDb.query(`GRANT SELECT ON "${testSchema}".order_inventory_reservations TO "${role}"`);
      const roles = await restricted.prepare('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user').get();
      expect(roles).toMatchObject({ rolsuper: false, rolbypassrls: false });
      const select = () => restricted.prepare("SELECT status FROM order_inventory_reservations WHERE ingredient_id = 'ing_last_stock'").all();
      await expect(select()).resolves.toEqual([]);
      await expect(withDatabaseTenant('rest_saffron_ember', select)).resolves.toEqual([{ status: 'CONSUMED' }]);
      await expect(withDatabaseTenant('rest_coastal_spice', select)).resolves.toEqual([]);
      await ownerDb.query(`GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA "${testSchema}" TO "${role}"`);
      await ownerDb.query(`INSERT INTO payments(id, restaurant_id, bill_id, amount, method, status, receipt_number, razorpay_payment_id)
        VALUES('rls_refund','rest_saffron_ember','bill_hist_01',5,'RAZORPAY','PAID','rls_refund','pay_restricted')`);
      const reference='pay_restricted';
      expect((await restricted.prepare('SELECT easydine_payment_tenant(?, false) AS tenant').get(reference))?.tenant).toBeNull();
      const key=crypto.randomBytes(32).toString('hex');
      vi.stubEnv('RAZORPAY_WEBHOOK_SECRET',key);
      setDbForTest(restricted);
      try {
        const payload=JSON.stringify({id:'restricted-refund',event:'payment.refunded',payload:{
          payment:{entity:{id:reference,amount_refunded:100}},
        }});
        await request(app).post('/api/public/webhooks/razorpay').type('json')
          .set('X-Razorpay-Signature',crypto.createHmac('sha256',key).update(payload).digest('hex')).send(payload).expect(200);
        expect((await ownerDb.query("SELECT refund_amount FROM payments WHERE id='rls_refund'")).rows[0]?.refund_amount).toBe(1);
      } finally { setDbForTest(db); vi.unstubAllEnvs(); }
    } finally {
      await restricted.close();
      await ownerDb.query(`DROP OWNED BY "${role}"`);
      await ownerDb.query(`DROP ROLE IF EXISTS "${role}"`);
      ownerDb.release();
    }
  });


  it('cashier verifies a pending checkout, rejects cash and reconciles one captured payment', async () => {
    const auth={Authorization:'Bearer '+await loginAs('cashier@saffronember.com','Cashier@123')};
    const owner={Authorization:'Bearer '+await loginAs('owner@saffronember.com','Owner@123')};
    await request(app).post('/api/owner/tables').set(owner).send({tableNumber:'T92'}).expect(201);
    const guest=await openAuthorizedTable('saffron-ember','T92');
    const tableSessionId=guest.body.tableSession.id;
    await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'),guest)
      .send({tableSessionId,idempotencyKey:'cashier-provider-test',items:[{menuItemId:'item_01',quantity:1}]}).expect(201);
    const bill=(await request(app).post('/api/cashier/bills/generate').set(auth).send({tableSessionId}).expect(201)).body.bill;
    const root='/api/cashier/bills/'+bill.id;
    const amount=Math.round(bill.total_amount*100);
    const order='order_cashier_test';
    const pay=(method:string)=>request(app).post(root+'/pay').set(auth).send({method,confirmed:true,expectedOutstanding:bill.total_amount});
    const check=()=>request(app).post(root+'/reconcile').set(auth);
    const checkout=()=>request(app).post(root+'/checkout').set(auth).send({expectedOutstanding:bill.total_amount});
    let status='created';
    const provider=vi.fn(async (url:string)=>{
      const captured=status==='captured';
      if(status==='offline') throw new Error('test outage');
      if(url.endsWith('/payments')) return Response.json({items:[{id:'pay_cashier_test',order_id:order,amount,amount_refunded:0,currency:'INR',status}]});
      return Response.json({id:order,amount,currency:'INR',status:captured?'paid':'attempted',amount_due:captured?0:amount,amount_paid:captured?amount:0});
    });
    vi.stubEnv('PAYMENT_MODE','test');
    vi.stubEnv('RAZORPAY_KEY_ID','rzp_test_fixture');
    vi.stubEnv('RAZORPAY_KEY_SECRET','fixture-only');
    vi.stubGlobal('fetch',provider);
    try {
      await checkout().expect(200);
      await checkout().expect(200);
      expect(provider).toHaveBeenCalledTimes(1);
      const overview=await request(app).get('/api/cashier/overview').set(auth).expect(200);
      expect(overview.body.bills.find((b:any)=>b.id===bill.id).settlement).toMatchObject({
        status:'PENDING_ONLINE',outstanding:bill.total_amount,paid:0,canCollect:false,
      });
      for(const state of ['created','failed','authorized','offline']){
        status=state;
        const response=await check().expect(state==='offline'?502:200);
        expect(response.body.settled).not.toBe(true);
        await pay('CASH').expect(409);
      }
      status='captured';
      const results=await Promise.all([check(),check()]);
      expect(results.map(r=>r.status).sort()).toEqual([200,409]);
      const paid=await request(app).get('/api/cashier/overview').set(auth).expect(200);
      const updated=paid.body.bills.find((b:any)=>b.id===bill.id);
      expect(updated.settlement).toMatchObject({status:'PAID',paid:bill.total_amount,outstanding:0,canCollect:false});
      expect(updated.payments).toHaveLength(1);
      await pay('CARD').expect(400);
    } finally { vi.unstubAllGlobals();vi.unstubAllEnvs(); }
  });

  it('19. Concurrent online checkout and refund requests use a single mocked provider operation', async () => {
    const owner = await loginAs('owner@saffronember.com', 'Owner@123');
    const cashier = await loginAs('cashier@saffronember.com', 'Cashier@123');
    await request(app).post('/api/owner/tables').set('Authorization', `Bearer ${owner}`)
      .send({ tableNumber: 'T90' }).expect(201);
    const entry = await openAuthorizedTable('saffron-ember', 'T90');
    const tableSessionId = entry.body.tableSession.id;
    const placed = await asCustomer(request(app).post('/api/public/r/saffron-ember/orders'), entry)
      .send({ tableSessionId, idempotencyKey: 'task8-online-fixture', items: [{ menuItemId: 'item_01', quantity: 1 }] }).expect(201);
    const requested = await asCustomer(request(app).post('/api/public/r/saffron-ember/bill/request'), entry)
      .send({ tableSessionId }).expect(200);
    const bill = requested.body.bill;
    const amount = Math.round(bill.total_amount * 100);
    const orderId = 'order_task8_fixture';
    const paymentId = 'pay_task8_fixture';
    const key = 'local-mocked-only';
    vi.stubEnv('PAYMENT_MODE', 'test');
    vi.stubEnv('RAZORPAY_KEY_ID', 'rzp_test_task8fixture');
    vi.stubEnv('RAZORPAY_KEY_SECRET', key);
    const provider = vi.fn(async (url: string, options?: RequestInit) => {
      if (url === 'https://api.razorpay.com/v1/orders') {
        expect(JSON.parse(String(options?.body)).amount).toBe(amount);
        await new Promise((resolve) => setTimeout(resolve, 30));
        return Response.json({ id: orderId, amount, status: 'created', currency: 'INR' });
      }
      if (url === 'https://api.razorpay.com/v1/payments/' + paymentId) {
        return Response.json({ id: paymentId, order_id: orderId, amount, currency: 'INR', status: 'captured' });
      }
      if (url === 'https://api.razorpay.com/v1/payments/' + paymentId + '/refund') {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return Response.json({ id: 'rfnd_task8_fixture', payment_id: paymentId, amount, status: 'processed' });
      }
      throw new Error('Unexpected outbound request in mocked checkout');
    });
    vi.stubGlobal('fetch', provider);
    try {
      const payUrl = '/api/public/r/saffron-ember/bill/pay';
      const floorReason = async (route:string) => {
        const response=await request(app).get('/api/waiter/'+route).set('Authorization','Bearer '+owner).expect(200);
        return response.body.tables.find((row:any)=>row.table_number==='T90').releaseReason;
      };
      const checkoutBody = { tableSessionId, billId: bill.id, method: 'RAZORPAY' };
      const checkouts = await Promise.all([0, 1].map(() =>
        asCustomer(request(app).post(payUrl), entry).send(checkoutBody)));
      expect(checkouts.map((result) => result.status)).toEqual([200, 200]);
      expect(checkouts.map((result) => result.body.razorpayOrderId)).toEqual([orderId, orderId]);
      expect(await floorReason('overview')).toMatch(/kitchen.*online payment/);
      expect(provider).toHaveBeenCalledTimes(1);

      await request(app).post(`/api/cashier/bills/${bill.id}/pay`)
        .set('Authorization', `Bearer ${cashier}`).send({ method: 'CASH',confirmed:true,expectedOutstanding:bill.total_amount }).expect(409);
      const sig = crypto.createHmac('sha256', key).update(orderId + '|' + paymentId).digest('hex');
      await asCustomer(request(app).post(payUrl), entry).send({
        ...checkoutBody, razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: sig,
      }).expect(200);
      const current = await tenantFixture.prepare('SELECT status FROM orders WHERE id = ?').get(placed.body.order.id);
      expect(current?.status).toBe('PENDING');
      expect(await floorReason('tables')).toBe('Finish and serve the active kitchen orders.');

      const refunds = await Promise.all([0, 1].map(() => request(app)
        .post(`/api/cashier/bills/${bill.id}/refund`).set('Authorization', `Bearer ${cashier}`)
        .send({ amount: amount / 100, reason: 'Fixture duplicate check' })));
      expect(refunds.map((result) => result.status).sort()).toEqual([200, 409]);
      expect(provider.mock.calls.filter(([url]) => url.endsWith('/refund'))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

});
