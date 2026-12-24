import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { Database } from '../../server/db/database.ts';
import { runWithDatabaseTenantContext, setDatabaseTenantId, setDatabaseUserId,
  setDatabaseAuthLookup } from '../../server/db/tenant-context.ts';
import { hashTablePin, randomToken, sha256 } from '../../server/lib/secure-tokens.ts';
import { hashPassword } from '../../server/services/password.ts';
import { prepareAuthSession, finishAuthSession } from '../../server/services/auth-session.ts';
import { getOrCreateCustomerSession } from '../../server/services/customer-session.ts';
import { customersPerRestaurant, staffRoles, type RestaurantFixture } from './config.ts';

const id = (prefix: string) => prefix + '_' + crypto.randomBytes(12).toString('hex');
const fixtureRequest = { headers: {}, ip: '127.0.0.1', get: () => 'loadtest-fixture' } as unknown as Request;

function cookieSink() {
  const cookies: string[] = [];
  const response = { cookie(name: string, value: string) {
    cookies.push(name + '=' + encodeURIComponent(value)); return this;
  } } as unknown as Response;
  return { cookies, response };
}

function scoped<T>(tenant: string, user: string, work: () => Promise<T>, auth = false): Promise<T> {
  return runWithDatabaseTenantContext(() => {
    setDatabaseTenantId(tenant);
    setDatabaseUserId(user);
    if (auth) setDatabaseAuthLookup(true);
    return work();
  });
}

// Provision only inside the newly created disposable schema. Customer identities
// in EasyDine are table sessions and cookies, not registered user accounts.
export async function provisionFixtures(db: Database): Promise<RestaurantFixture[]> {
  const plan = id('plan');
  await db.prepare(`INSERT INTO plans
    (id,code,name,description,monthly_price,annual_price,max_tables,max_menu_items,max_staff)
    VALUES (?, 'ENTERPRISE', 'Load test', 'Disposable load fixture', 0, 0, 500, 1000, 200)`).run(plan);
  const restaurants: RestaurantFixture[] = [];
  for (let r = 0; r < 5; r++) {
    const tenant = id('rest'), slug = 'loadtest-' + r + '-' + crypto.randomBytes(4).toString('hex');
    const users = staffRoles.map(role => ({ role, userId: id('usr'), token: '' }));
    const passwordHashes = await Promise.all(users.map(() => hashPassword(crypto.randomBytes(32).toString('base64url'))));
    const owner = users[0].userId;
    const item = id('item'), category = id('cat'), station = id('station');
    await scoped(tenant, owner, () => db.transaction(async tx => {
      await tx.prepare(`INSERT INTO restaurants
        (id,slug,name,restaurant_type,food_category,onboarding_completed,subscription_plan_id)
        VALUES (?,?,?,'BOTH','Multi-Cuisine',1,?)`).run(tenant, slug, 'Load Test ' + (r + 1), plan);
      await tx.prepare('INSERT INTO restaurant_settings (id,restaurant_id) VALUES (?,?)').run(id('set'), tenant);
      await tx.prepare(`INSERT INTO kitchen_stations (id,restaurant_id,name,code,sort_order)
        VALUES (?,?,'Main Kitchen','MAIN',1)`).run(station, tenant);
      for (let n = 0; n < users.length; n++) {
        const u = users[n];
        await tx.prepare(`INSERT INTO users
          (id,restaurant_id,name,email,password_hash,role,kitchen_station_id,email_verified,email_otp_enabled_at)
          VALUES (?,?,?,?,?,?,?,1,CASE WHEN ? = 'OWNER' THEN CURRENT_TIMESTAMP ELSE NULL END)`).run(u.userId, tenant, u.role + ' ' + n,
          slug + '-' + n + '@example.invalid', passwordHashes[n], u.role,
          u.role === 'KITCHEN_STAFF' ? station : null, u.role);
      }
      await tx.prepare(`INSERT INTO categories (id,restaurant_id,name,sort_order)
        VALUES (?,?,'Main Course',1)`).run(category, tenant);
      await tx.prepare(`INSERT INTO menu_items
        (id,restaurant_id,category_id,kitchen_station_id,name,price,is_veg,dietary_type)
        VALUES (?,?,?,?,'Test Dish',200,1,'VEG')`).run(item, tenant, category, station);
    })());
    for (const u of users) {
      u.token = await scoped(tenant, u.userId, async () => {
        const row = await db.prepare('SELECT name,email FROM users WHERE id = ? AND restaurant_id = ?')
          .get<{ name: string; email: string }>(u.userId, tenant);
        if (!row) throw new Error('Missing fixture user');
        const profile = { userId: u.userId, restaurantId: tenant, role: u.role,
          name: row.name, email: row.email, kitchenStationId: u.role === 'KITCHEN_STAFF' ? station : null };
        const prepared = await prepareAuthSession(profile, fixtureRequest, db);
        return finishAuthSession(profile, prepared, cookieSink().response).token;
      }, true);
    }
    const customers: RestaurantFixture['customers'] = [];
    for (let n = 0; n < customersPerRestaurant; n++) {
      const tableId = id('tbl'), sessionId = id('sess'), tableNumber = 'T' + String(n + 1).padStart(2, '0');
      const sink = cookieSink();
      await scoped(tenant, owner, () => db.transaction(async tx => {
        await tx.prepare(`INSERT INTO tables
          (id,restaurant_id,table_number,label,capacity,status,assigned_waiter_id,qr_token,dining_pin,dining_pin_hash)
          VALUES (?,?,?,?,4,'OCCUPIED',?,?,'',?)`).run(tableId, tenant, tableNumber, tableNumber,
          users[4 + n % 5].userId, 'qr_' + randomToken(), hashTablePin(String(1000 + n)));
        await tx.prepare(`INSERT INTO table_sessions
          (id,restaurant_id,table_id,session_token_hash,status,guest_count,expires_at,last_activity_at)
          VALUES (?,?,?,?,'ACTIVE',2,CURRENT_TIMESTAMP + INTERVAL '4 hours',CURRENT_TIMESTAMP)`)
          .run(sessionId, tenant, tableId, sha256(randomToken()));
        await getOrCreateCustomerSession(tx, tenant, sessionId, fixtureRequest, sink.response);
      })());
      if (sink.cookies.length !== 1) throw new Error('Customer cookie was not created');
      customers.push({ tableNumber, tableSessionId: sessionId, cookie: sink.cookies[0], menuItemId: item });
    }
    restaurants.push({ id: tenant, slug, staff: users, customers });
  }
  return restaurants;
}
