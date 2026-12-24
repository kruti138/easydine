// Run npm run build and npm run test:responsive with Chrome installed.
// The built app receives local fixtures only. No staff credentials or DB required.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dist = path.resolve('dist');
const sizes = [[280, 653], [320, 568], [360, 800], [390, 844], [430, 932],
  [568, 320], [768, 1024], [844, 390], [1024, 768], [1440, 900]];
const restaurant = {
  id: 'r', name: 'Saffron Ember Family Restaurant', slug: 'demo', subscription_status: 'ACTIVE',
  languages: ['en', 'hi', 'gu'], taxRate: 5, serviceChargeRate: 0, currencySymbol: '₹',
  wifiSsid: 'Restaurant', acceptingOrders: true, onboarding_completed: 1,
};
const items = [{
  id: 'dish', name: 'Paneer Butter Masala with Tandoori Roti', category_id: '1',
  category_name: 'Main Course', description: 'House speciality', price: 200, discount_percent: 0,
  is_veg: 1, is_available: 1, prep_time_mins: 15, spice_level: 'MEDIUM',
  variants: [], addons: [], customizations: [], allergens: '', image_url: '', svg_icon: '',
}];
const unpaid = {
  id: 'b', bill_number: 'B01', table_number: 'T01', status: 'UNPAID', subtotal: 200,
  gst_amount: 10, service_charge: 0, discount_amount: 0, tip_amount: 0, total_amount: 210,
  split_count: 1, items: [], payments: [],
  settlement: { status: 'UNPAID', paid: 0, outstanding: 210, pending: 0, canCollect: true, canAdjust: true, splits: [] },
};

async function audit(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  let role = '', bill = null;
  await page.route('**/*', route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== 'localhost') return route.abort();
    if (!pathname.startsWith('/api/')) {
      const file = path.resolve(dist, '.' + pathname);
      const asset = file.startsWith(dist + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile();
      return route.fulfill({ path: asset ? file : path.join(dist, 'index.html') });
    }
    if (pathname.endsWith('/refresh')) {
      return route.fulfill({ status: role ? 200 : 401, json: { token: 'fixture', csrfToken: 'fixture' } });
    }
    return route.fulfill({ json: {
      restaurant, user: { id: 'u', role, name: 'Test Staff', restaurantId: 'r' },
      kpis: { today_revenue: 28573, monthly_revenue: 156800, total_orders: 21, avg_order_value: 99,
        occupied_tables: 5, total_tables: 32, avg_prep_mins: 18, lowStockCount: 1 },
      table: { tableNumber: 'T01' }, tableSession: { id: 'visit', customerSessionId: 'c' },
      tables: [{ id: 't', table_number: 'T01', status: 'AVAILABLE', capacity: 4 }],
      categories: [{ id: '1', name: 'Main Course' }], items, menuItems: items,
      ingredients: [{ id: 'i', name: 'Organic Coriander', stock_qty: 1, min_threshold: 2, unit: 'kg' }],
      staff: [{ id: 's', name: 'Anjali Kapoor', email: 'long.staffmemberaddress@restaurantname.example', role: 'WAITER', is_active: 1 }],
      serviceRequests: [{ id: 'sr', type: 'REQUEST_BILL', status: 'IN_PROGRESS', table_number: 'T01', note: 'Split the bill please' }],
      bill, bills: [unpaid], payment: { id: 'p', method: 'CASH', status: 'PENDING_COLLECTION' },
      order: { id: 'o', order_number: 'ORD-TEST', status: 'PENDING', items: [] },
      orders: [], activeOrders: [], bestselling: [], paymentBreakdown: [], recentPayments: [],
      notifications: [], waiters: [], floors: [], invitations: [], sections: [], plans: [],
      customers: [], games: [], questions: [], spinSlices: [], campaigns: [], reviews: [],
      payments: [], readyOrders: [], stations: [], completed: [], collectionStats: [], activeSessions: [],
    } });
  });
  async function check(label) {
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      text: document.body.innerText.trim().length,
      clipped: [...document.querySelectorAll('button,select,input')].filter(e => {
        const box = e.getBoundingClientRect();
        return box.width && !e.closest('.overflow-x-auto') &&
          (box.left < -1 || box.right > document.documentElement.clientWidth + 1);
      }).map(e => e.getAttribute('aria-label') || e.textContent || e.tagName),
    }));
    assert.ok(layout.text && layout.width <= width && !layout.clipped.length,
      width + ' ' + label + ' ' + JSON.stringify(layout));
    assert.deepEqual(errors, []);
  }
  const visit = url => page.goto('http://localhost' + url, { waitUntil: 'networkidle' });
  try {
    for (const url of ['/', '/login', '/register']) {
      await visit(url);
      await check(url);
    }
    const table = '/r/demo/table/T01';
    await visit(table);
    await check('menu');
    await page.getByRole('button', { name: /\+ Add/i }).first().tap();
    await page.getByText(/View Cart/i).last().tap();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Increase Paneer/ }).tap();
    await check('cart');
    await dialog.getByRole('button', { name: /Place Order.*420/ }).tap();
    await page.getByText('ORD-TEST').first().waitFor();
    await check('order confirmation');
    bill = unpaid;
    await visit(table);
    await page.getByRole('button', { name: /^Bill( & Pay)?$/i }).last().tap();
    await page.getByText('Request Cash Collection').tap();
    await page.getByText(/Cash collection requested.*Outstanding/i).waitFor();
    await check('pending collection');
    if (width < 768) {
      const navigation = await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox();
      const notices = await page.locator('.ed-notices').boundingBox();
      assert.ok(notices && notices.y + notices.height <= navigation.y, 'Notice covers navigation');
    }
    for (const [url, staff] of [['/cashier', 'CASHIER'], ['/waiter', 'WAITER'], ['/kitchen', 'KITCHEN_STAFF'],
      ['/dashboard', 'OWNER'], ['/manager', 'MANAGER']]) {
      role = staff;
      await visit(url);
      await page.locator('.staff-shell').waitFor();
      await check(staff);
      if (!['OWNER', 'MANAGER'].includes(staff)) continue;
      const select = page.locator('header select').first();
      const sections = await select.locator('option').evaluateAll(options =>
        options.filter(o => /^[A-Z]+$/.test(o.value)).map(o => [o.value, o.label]));
      assert.equal(sections.length, staff === 'OWNER' ? 10 : 6);
      for (const [value, name] of sections) {
        if (width < 1024) await select.selectOption(value);
        else await page.locator('aside nav').getByRole('button', { name, exact: true }).click();
        await page.locator('header h1').getByText(name, { exact: true }).or(
          page.locator('header h1').filter({ hasText: name })).first().waitFor();
        await page.waitForFunction(() => document.querySelector('main')?.innerText.trim());
        if (value === 'MENU') await page.locator('.ed-dishes').waitFor();
        await check(staff + ' ' + name);
      }
    }
    console.log('PASS', width, height);
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const [width, height] of sizes) await audit(browser, width, height);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
