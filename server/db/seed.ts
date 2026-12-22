import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import type { Database } from './database.ts';
import { hashTablePin, randomToken, sha256 } from '../lib/secure-tokens.ts';

function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export async function seedDatabase(db: Database): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Demo fixtures cannot be seeded in production');
  }
  const existingRest = await db
    .prepare('SELECT id FROM restaurants WHERE slug = ?')
    .get('saffron-ember') as { id: string } | undefined;

  if (existingRest) {
    return;
  }

  const tx = db.transaction(async transactionDb => {
    // Keep fixture writes on the checked-out transaction client.
    const db = transactionDb;
    // 1. Plans
    const planStarterId = 'plan_starter';
    const planProId = 'plan_pro';
    const planEntId = 'plan_enterprise';

    const insertPlan = db.prepare(`
      INSERT INTO plans (id, code, name, description, monthly_price, annual_price, trial_days, max_tables, max_menu_items, max_staff, games_enabled, analytics_enabled, inventory_enabled, features_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    await insertPlan.run(
      planStarterId,
      'STARTER',
      'Starter Bistro',
      'Essential QR ordering and single-station kitchen workflow for cafes & boutique eateries.',
      1499,
      14390,
      14,
      10,
      40,
      8,
      0,
      0,
      0,
      JSON.stringify(['QR Table Ordering', 'Single Kitchen Display', 'Digital Bills & Receipts', 'Up to 10 Tables'])
    );
    await insertPlan.run(
      planProId,
      'PROFESSIONAL',
      'Professional Growth',
      'Full multi-station KDS, Wait & Play gamification, inventory recipes, and revenue analytics.',
      3999,
      38390,
      14,
      35,
      150,
      25,
      1,
      1,
      1,
      JSON.stringify(['Multi-Station KDS', 'All 10 Wait & Play Games', 'Spin & Win Rewards', 'Ingredient Inventory & Recipes', 'Up to 35 Tables'])
    );
    await insertPlan.run(
      planEntId,
      'ENTERPRISE',
      'Enterprise Flagship',
      'Unlimited tables, multiplayer table tournaments, custom branding, WhatsApp alerts, and priority SLA.',
      7999,
      76790,
      30,
      500,
      1000,
      200,
      1,
      1,
      1,
      JSON.stringify(['Unlimited Tables & Menu', 'Multiplayer Table Challenge', 'Custom Branded Domain & Theme', 'WhatsApp & Push Notifications', 'Dedicated Success Manager'])
    );

    // 2. Roles & Permissions
    const rolesData = [
      ['SUPER_ADMIN', 'Platform Super Admin', 'Full Nirvaan Tech SaaS control across all tenants'],
      ['OWNER', 'Restaurant Owner', 'Full management of restaurant operations, menu, staff, games, and billing'],
      ['MANAGER', 'Restaurant Manager', 'Operational oversight of orders, tables, staff, and inventory'],
      ['WAITER', 'Waiter', 'Mobile floor service, order serving, and customer request handling'],
      ['CASHIER', 'Cashier', 'Billing, split checks, discounts, and payment settlements'],
      ['KITCHEN_STAFF', 'Kitchen Staff', 'Kitchen Display System order and item preparation'],
    ];
    const insertRole = db.prepare('INSERT INTO roles (id, code, name, description) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
    for (const [code, name, desc] of rolesData) {
      await insertRole.run(`role_${code.toLowerCase()}`, code, name, desc);
    }

    // 3. Achievements
    const achievements = [
      ['ach_first_play', 'FIRST_PLAY', 'First Bite Gamer', 'Completed your first Wait & Play game session', 'gamepad', 25, 1],
      ['ach_spice_master', 'SPICE_MASTER', 'Spice Connoisseur', 'Scored 80+ points in Spice Quiz', 'flame', 50, 80],
      ['ach_spin_lucky', 'SPIN_LUCKY', 'Wheel Spinner', 'Tested your luck on the Spin & Win wheel', 'sparkles', 20, 1],
      ['ach_table_victor', 'TABLE_VICTOR', 'Table Champion', 'Won a multiplayer Table Challenge match', 'trophy', 75, 1],
      ['ach_arcade_pro', 'ARCADE_PRO', 'Arcade Chef', 'Scored 150+ points in Catch the Food or Quick Tap', 'zap', 60, 150],
      ['ach_word_wiz', 'WORD_WIZ', 'Culinary Linguist', 'Solved 5+ scrambled dishes in Word Scramble', 'book', 40, 5],
    ];
    const insertAch = db.prepare(`
      INSERT INTO achievements (id, code, title, description, icon, points_bonus, threshold)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
    `);
    for (const a of achievements) {
      await insertAch.run(...a);
    }

    // 4. Restaurants (Tenant 1: Saffron & Ember, Tenant 2: Coastal Spice)
    const rest1Id = 'rest_saffron_ember';
    const rest2Id = 'rest_coastal_spice';

    const insertRest = db.prepare(`
      INSERT INTO restaurants (
        id, slug, name, tagline, logo_url, cover_image_url, address, phone, email, opening_hours,
        currency, currency_symbol, gst_number, tax_rate, service_charge_rate, primary_color,
        theme_mode, menu_appearance, wifi_ssid, wifi_password, rating, is_active,
        restaurant_type, food_category, vegetarian_confirmed, onboarding_completed,
        subscription_plan_id, subscription_status, billing_cycle, trial_ends_at, subscription_ends_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (CURRENT_TIMESTAMP + INTERVAL '14 days')::text, (CURRENT_TIMESTAMP + INTERVAL '365 days')::text)
    `);

    await insertRest.run(
      rest1Id,
      'saffron-ember',
      'Saffron & Ember Kitchen',
      'Pure Veg Wood-Fired Tandoor, Contemporary Indian & Craft Mocktails',
      '',
      '/src/assets/images/hero_saffron_bistro_1796100277404.jpg',
      '42 Sindhu Bhavan Road, Bodakdev, Ahmedabad, Gujarat 380054',
      '+91 79 4008 9210',
      'hello@saffronember.com',
      '11:30 AM – 11:30 PM',
      'INR',
      '₹',
      '24AABCS1429B1ZS',
      5.0,
      5.0,
      '#f97316',
      'dark',
      'cards',
      'SaffronEmber_5G',
      'Tandoor2026',
      4.9,
      1,
      'PURE_VEG',
      'North Indian & Gujarati',
      1,
      1,
      planEntId,
      'ACTIVE',
      'ANNUAL'
    );

    await insertRest.run(
      rest2Id,
      'coastal-spice',
      'Coastal Spice Bistro',
      'Pure Veg Malabar Coconut Curries & Artisanal Appams',
      '',
      '/src/assets/images/dish_biryani_pot_1796100277940.jpg',
      '18 Marine Drive, Bandra West, Mumbai 400050',
      '+91 22 2640 8821',
      'hello@coastalspice.in',
      '12:00 PM – 11:00 PM',
      'INR',
      '₹',
      '27AABCC9821K1Z2',
      5.0,
      0.0,
      '#0ea5e9',
      'dark',
      'cards',
      'CoastalGuest',
      'SpiceWave',
      4.7,
      1,
      'PURE_VEG',
      'South Indian & Coastal Veg',
      1,
      1,
      planProId,
      'ACTIVE',
      'MONTHLY'
    );

    const insertSettings = db.prepare(`
      INSERT INTO restaurant_settings (id, restaurant_id, enabled_languages_json, payment_methods_json, notification_prefs_json, auto_accept_orders, whatsapp_enabled, push_enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    await insertSettings.run(id('set'), rest1Id, '["en","gu","hi"]', '["CASH","UPI","CARD","RAZORPAY"]', '{"inApp":true,"whatsapp":true,"browserPush":true}', 0, 1, 1);
    await insertSettings.run(id('set'), rest2Id, '["en","hi"]', '["CASH","UPI","RAZORPAY"]', '{"inApp":true,"whatsapp":false,"browserPush":true}', 0, 0, 1);

    const insertSub = db.prepare(`
      INSERT INTO subscriptions (id, restaurant_id, plan_id, billing_cycle, status, amount, expires_at)
      VALUES (?, ?, ?, ?, 'ACTIVE', ?, (CURRENT_TIMESTAMP + INTERVAL '365 days')::text)
    `);
    await insertSub.run(id('sub'), rest1Id, planEntId, 'ANNUAL', 76790);
    await insertSub.run(id('sub'), rest2Id, planProId, 'MONTHLY', 3999);

    // 5. Kitchen Stations
    const stMain = 'st_saffron_main';
    const stBev = 'st_saffron_bev';
    const stDes = 'st_saffron_des';
    const stBak = 'st_saffron_bak';
    const st2Main = 'st_coastal_main';

    const insertStation = db.prepare(`
      INSERT INTO kitchen_stations (id, restaurant_id, name, code, sort_order) VALUES (?, ?, ?, ?, ?)
    `);
    await insertStation.run(stMain, rest1Id, 'Main Kitchen', 'MAIN', 1);
    await insertStation.run(stBev, rest1Id, 'Beverages Bar', 'BEVERAGES', 2);
    await insertStation.run(stDes, rest1Id, 'Desserts Counter', 'DESSERTS', 3);
    await insertStation.run(stBak, rest1Id, 'Tandoor & Bakery', 'BAKERY', 4);
    await insertStation.run(st2Main, rest2Id, 'Main Kitchen', 'MAIN', 1);

    // 6. Users (password hashes via bcrypt)
    const hash = (pw: string) => bcrypt.hashSync(pw, 10);
    const insertUser = db.prepare(`
      INSERT INTO users (id, restaurant_id, name, email, phone, password_hash, role, kitchen_station_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const superAdminId = 'usr_superadmin';
    const ownerId = 'usr_owner_saffron';
    const managerId = 'usr_manager_saffron';
    const waiter1Id = 'usr_waiter_saffron';
    const waiter2Id = 'usr_waiter2_saffron';
    const cashierId = 'usr_cashier_saffron';
    const kitchenId = 'usr_kitchen_saffron';
    const owner2Id = 'usr_owner_coastal';

    await insertUser.run(superAdminId, null, 'Aarav Patel (Nirvaan Tech)', 'admin@nirvaantech.com', '+91 98250 11000', hash('Admin@123'), 'SUPER_ADMIN', null);
    await insertUser.run(ownerId, rest1Id, 'Vikram Mehta', 'owner@saffronember.com', '+91 98250 22001', hash('Owner@123'), 'OWNER', null);
    await insertUser.run(managerId, rest1Id, 'Priya Shah', 'manager@saffronember.com', '+91 98250 22002', hash('Manager@123'), 'MANAGER', null);
    await insertUser.run(waiter1Id, rest1Id, 'Rohan Verma', 'waiter@saffronember.com', '+91 98250 22003', hash('Waiter@123'), 'WAITER', null);
    await insertUser.run(waiter2Id, rest1Id, 'Karan Joshi', 'waiter2@saffronember.com', '+91 98250 22004', hash('Waiter@123'), 'WAITER', null);
    await insertUser.run(cashierId, rest1Id, 'Neha Desai', 'cashier@saffronember.com', '+91 98250 22005', hash('Cashier@123'), 'CASHIER', null);
    await insertUser.run(kitchenId, rest1Id, 'Chef Devansh Kapoor', 'kitchen@saffronember.com', '+91 98250 22006', hash('Kitchen@123'), 'KITCHEN_STAFF', null);
    await insertUser.run(owner2Id, rest2Id, 'Meera Nair', 'owner@coastalspice.com', '+91 98200 33001', hash('Coastal@123'), 'OWNER', null);

    // 7. Floors & Tables (10 Tables for Saffron & Ember, 3 for Coastal Spice)
    const floorMain = 'flr_saffron_main';
    const floorRoof = 'flr_saffron_roof';
    const floor2Main = 'flr_coastal_main';
    const insertFloor = db.prepare('INSERT INTO floors (id, restaurant_id, name, sort_order) VALUES (?, ?, ?, ?)');
    await insertFloor.run(floorMain, rest1Id, 'Main Dining Hall', 1);
    await insertFloor.run(floorRoof, rest1Id, 'Rooftop Lounge', 2);
    await insertFloor.run(floor2Main, rest2Id, 'Seafront Deck', 1);

    const insertTable = db.prepare(`
      INSERT INTO tables
        (id, restaurant_id, floor_id, table_number, label, capacity, status, assigned_waiter_id,
         pos_x, pos_y, qr_token, dining_pin, dining_pin_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
    `);

    const saffronTables: Array<[string, string, string, string, number, string, string, number, number, string]> = [
      ['tbl_s_01', floorMain, 'T01', 'Window Booth 1', 4, 'PREPARING', waiter1Id, 0, 0, '1001'],
      ['tbl_s_02', floorMain, 'T02', 'Window Booth 2', 4, 'AVAILABLE', waiter1Id, 1, 0, '1002'],
      ['tbl_s_03', floorMain, 'T03', 'Center Table 3', 2, 'OCCUPIED', waiter1Id, 2, 0, '1003'],
      ['tbl_s_04', floorMain, 'T04', 'Family Round 4', 6, 'AVAILABLE', waiter1Id, 0, 1, '1004'],
      ['tbl_s_05', floorMain, 'T05', 'Corner Lounge 5', 4, 'READY', waiter2Id, 1, 1, '1005'],
      ['tbl_s_06', floorMain, 'T06', 'Chef Counter 6', 2, 'AVAILABLE', waiter2Id, 2, 1, '1006'],
      ['tbl_s_07', floorRoof, 'T07', 'Skyline Cabana 7', 6, 'AVAILABLE', waiter2Id, 0, 0, '1007'],
      ['tbl_s_08', floorRoof, 'T08', 'Pergola Table 8', 4, 'BILL_REQUESTED', waiter2Id, 1, 0, '1008'],
      ['tbl_s_09', floorRoof, 'T09', 'Terrace Two 9', 2, 'AVAILABLE', waiter1Id, 2, 0, '1009'],
      ['tbl_s_10', floorRoof, 'T10', 'VIP Celebration 10', 8, 'AVAILABLE', waiter1Id, 0, 1, '1010'],
    ];
    for (const [tid, fid, num, label, cap, status, wid, px, py, pin] of saffronTables) {
      await insertTable.run(tid, rest1Id, fid, num, label, cap, status, wid, px, py, `qr_${randomToken()}`, hashTablePin(pin));
    }

    await insertTable.run('tbl_c_01', rest2Id, floor2Main, 'C01', 'Deck 1', 4, 'AVAILABLE', null, 0, 0, `qr_${randomToken()}`, hashTablePin('2001'));
    await insertTable.run('tbl_c_02', rest2Id, floor2Main, 'C02', 'Deck 2', 4, 'AVAILABLE', null, 1, 0, `qr_${randomToken()}`, hashTablePin('2002'));
    await insertTable.run('tbl_c_03', rest2Id, floor2Main, 'C03', 'Deck 3', 2, 'AVAILABLE', null, 2, 0, `qr_${randomToken()}`, hashTablePin('2003'));

    // Active Table Sessions for T01, T03, T05, T08
    const insertSession = db.prepare(`
      INSERT INTO table_sessions
        (id, restaurant_id, table_id, session_token_hash, status, guest_count, expires_at, last_activity_at)
      VALUES (?, ?, ?, ?, 'ACTIVE', ?, CURRENT_TIMESTAMP + INTERVAL '4 hours', CURRENT_TIMESTAMP)
    `);
    const sessT01 = 'sess_saffron_t01';
    const sessT03 = 'sess_saffron_t03';
    const sessT05 = 'sess_saffron_t05';
    const sessT08 = 'sess_saffron_t08';
    await insertSession.run(sessT01, rest1Id, 'tbl_s_01', sha256(randomToken()), 3);
    await insertSession.run(sessT03, rest1Id, 'tbl_s_03', sha256(randomToken()), 2);
    await insertSession.run(sessT05, rest1Id, 'tbl_s_05', sha256(randomToken()), 4);
    await insertSession.run(sessT08, rest1Id, 'tbl_s_08', sha256(randomToken()), 4);

    // 8. Categories & 20 Menu Items
    const catStarters = 'cat_s_starters';
    const catMain = 'cat_s_mains';
    const catBreads = 'cat_s_breads';
    const catDesserts = 'cat_s_desserts';
    const catBeverages = 'cat_s_beverages';
    const catCoastal = 'cat_c_mains';

    const insertCat = db.prepare('INSERT INTO categories (id, restaurant_id, name, description, sort_order, dietary_type) VALUES (?, ?, ?, ?, ?, ?)');
    await insertCat.run(catStarters, rest1Id, 'Starters & Tandoor', 'Charred skewers, crisp chaats, and smoky veg kebabs', 1, 'VEGETARIAN');
    await insertCat.run(catMain, rest1Id, 'Main Course', 'Signature curries, slow-simmered dals, and royal veg biryanis', 2, 'VEGETARIAN');
    await insertCat.run(catBreads, rest1Id, 'Breads & Rice', 'Clay-oven naans, kulchas, and fragrant rice', 3, 'VEGETARIAN');
    await insertCat.run(catDesserts, rest1Id, 'Desserts', 'Warm mithai and artisanal Indian sweets', 4, 'VEGETARIAN');
    await insertCat.run(catBeverages, rest1Id, 'Beverages', 'Lassis, masala chai, and craft coolers', 5, 'VEGETARIAN');
    await insertCat.run(catCoastal, rest2Id, 'Coastal Signatures', 'Artisanal coastal vegetables and coconut curries', 1, 'VEGETARIAN');

    const insertItem = db.prepare(`
      INSERT INTO menu_items (
        id, restaurant_id, category_id, kitchen_station_id, name, description, price, discount_percent,
        image_url, svg_icon, is_veg, dietary_type, dietary_tags_json, prep_time_mins, spice_level, allergens,
        is_bestseller, is_todays_special, is_recommended, is_available,
        variants_json, addons_json, customizations_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `);

    const items: Array<{
      id: string;
      cat: string;
      station: string;
      name: string;
      desc: string;
      price: number;
      disc: number;
      img: string;
      icon: string;
      veg: number;
      prep: number;
      spice: string;
      allergens: string;
      best: number;
      special: number;
      rec: number;
      variants: Array<{ name: string; priceDelta: number }>;
      addons: Array<{ name: string; price: number }>;
    }> = [
      {
        id: 'item_01',
        cat: catStarters,
        station: stMain,
        name: 'Smoked Paneer Tikka',
        desc: 'Charcoal-grilled cottage cheese marinated in hung curd, Kashmiri chili, and carom seeds with mint chutney.',
        price: 340,
        disc: 10,
        img: '/src/assets/images/dish_paneer_tikka_1796100277273.jpg',
        icon: 'flame',
        veg: 1,
        prep: 15,
        spice: 'MEDIUM',
        allergens: 'Dairy',
        best: 1,
        special: 1,
        rec: 1,
        variants: [{ name: 'Regular (6 pcs)', priceDelta: 0 }, { name: 'Large Platter (10 pcs)', priceDelta: 160 }],
        addons: [{ name: 'Extra Cheese', price: 60 }, { name: 'Extra Paneer', price: 80 }, { name: 'Mint Chutney Bowl', price: 30 }],
      },
      {
        id: 'item_02',
        cat: catStarters,
        station: stMain,
        name: 'Crispy Lotus Stem Honey Chili',
        desc: 'Crunchy lotus root tossed in toasted sesame, burnt garlic, and wild forest honey.',
        price: 290,
        disc: 0,
        img: '',
        icon: 'sparkles',
        veg: 1,
        prep: 12,
        spice: 'MEDIUM',
        allergens: 'Sesame',
        best: 0,
        special: 0,
        rec: 1,
        variants: [{ name: 'Regular', priceDelta: 0 }, { name: 'Sharing Bowl', priceDelta: 130 }],
        addons: [{ name: 'Extra Sesame Chili Crisp', price: 40 }],
      },
      {
        id: 'item_03',
        cat: catStarters,
        station: stMain,
        name: 'Malai Soya Chaap Kebab',
        desc: 'Velvety tandoor-roasted soya chaap infused with green cardamom, cashew cream, and white pepper.',
        price: 390,
        disc: 0,
        img: '',
        icon: 'flame',
        veg: 1,
        prep: 18,
        spice: 'MILD',
        allergens: 'Dairy, Cashew, Soy',
        best: 1,
        special: 0,
        rec: 1,
        variants: [{ name: 'Regular (6 pcs)', priceDelta: 0 }, { name: 'Family Platter (12 pcs)', priceDelta: 240 }],
        addons: [{ name: 'Truffle Butter Brush', price: 70 }, { name: 'Mint Coriander Dip', price: 35 }],
      },
      {
        id: 'item_04',
        cat: catStarters,
        station: stMain,
        name: 'Avocado Papdi Chaat',
        desc: 'Crisp wheat wafers layered with spiced avocado mash, pomegranate jewels, and tamarind glaze.',
        price: 260,
        disc: 0,
        img: '',
        icon: 'leaf',
        veg: 1,
        prep: 10,
        spice: 'MILD',
        allergens: 'Gluten, Dairy',
        best: 0,
        special: 1,
        rec: 0,
        variants: [{ name: 'Single Plate', priceDelta: 0 }],
        addons: [{ name: 'Extra Sev & Pomegranate', price: 35 }],
      },
      {
        id: 'item_05',
        cat: catStarters,
        station: stMain,
        name: 'Tandoori Achari Mushroom',
        desc: 'Button mushrooms roasted in pickled ajwain-mustard marinade over glowing charcoal embers.',
        price: 340,
        disc: 5,
        img: '',
        icon: 'flame',
        veg: 1,
        prep: 16,
        spice: 'SPICY',
        allergens: 'Mustard, Dairy',
        best: 0,
        special: 0,
        rec: 1,
        variants: [{ name: '8 Pieces', priceDelta: 0 }, { name: '14 Pieces', priceDelta: 220 }],
        addons: [{ name: 'Lemon Herb Butter', price: 60 }],
      },
      {
        id: 'item_06',
        cat: catMain,
        station: stMain,
        name: 'Old Delhi Paneer Makhani',
        desc: 'Tandoor-charred malai paneer simmered in slow-roasted tomato makhani gravy finished with kasuri methi and cream.',
        price: 460,
        disc: 0,
        img: '/src/assets/images/dish_paneer_tikka_1796100277273.jpg',
        icon: 'utensils',
        veg: 1,
        prep: 20,
        spice: 'MILD',
        allergens: 'Dairy, Cashew',
        best: 1,
        special: 1,
        rec: 1,
        variants: [{ name: 'Regular Bowl', priceDelta: 0 }, { name: 'Large Handi', priceDelta: 220 }],
        addons: [{ name: 'Extra Makhani Gravy', price: 90 }, { name: '2 Butter Naan Combo', price: 120 }],
      },
      {
        id: 'item_07',
        cat: catMain,
        station: stMain,
        name: '24-Hour Dal Saffron',
        desc: 'Black urad lentils slow-simmered overnight on charcoal embers with white butter and ginger juliennes.',
        price: 360,
        disc: 0,
        img: '',
        icon: 'soup',
        veg: 1,
        prep: 14,
        spice: 'MILD',
        allergens: 'Dairy',
        best: 1,
        special: 0,
        rec: 1,
        variants: [{ name: 'Regular Bowl', priceDelta: 0 }, { name: 'Family Handi', priceDelta: 180 }],
        addons: [{ name: 'Extra White Makkhan', price: 45 }],
      },
      {
        id: 'item_08',
        cat: catMain,
        station: stMain,
        name: 'Hyderabadi Saffron Dum Biryani',
        desc: 'Aged basmati layered with seasonal vegetables, paneer, mint, and saffron steam-sealed in an earthen handi.',
        price: 440,
        disc: 10,
        img: '/src/assets/images/dish_biryani_pot_1796100277940.jpg',
        icon: 'utensils',
        veg: 1,
        prep: 22,
        spice: 'MEDIUM',
        allergens: 'Dairy, Nuts',
        best: 1,
        special: 1,
        rec: 1,
        variants: [{ name: 'Subz Veg Handi', priceDelta: 0 }, { name: 'Paneer Tikka Handi', priceDelta: 80 }, { name: 'Royal Jackfruit Handi', priceDelta: 120 }],
        addons: [{ name: 'Burani Garlic Raita', price: 50 }, { name: 'Mirchi Ka Salan', price: 60 }],
      },
      {
        id: 'item_09',
        cat: catMain,
        station: stMain,
        name: 'Paneer Lababdar',
        desc: 'Silky cottage cheese cubes in a spiced tomato-cashew reduction with roasted bell peppers.',
        price: 380,
        disc: 0,
        img: '',
        icon: 'utensils',
        veg: 1,
        prep: 16,
        spice: 'MEDIUM',
        allergens: 'Dairy, Cashew',
        best: 0,
        special: 0,
        rec: 1,
        variants: [{ name: 'Regular', priceDelta: 0 }, { name: 'Large', priceDelta: 160 }],
        addons: [{ name: 'Extra Paneer Cubes', price: 80 }, { name: 'Grated Cheese', price: 55 }],
      },
      {
        id: 'item_10',
        cat: catMain,
        station: stMain,
        name: 'Rajasthani Jodhpuri Mirchi Kofta',
        desc: 'Rich paneer-stuffed chilies and spiced potato medallions simmered in fiery Mathania red chili gravy.',
        price: 420,
        disc: 0,
        img: '',
        icon: 'flame',
        veg: 1,
        prep: 22,
        spice: 'EXTRA_SPICY',
        allergens: 'Dairy, Cashew',
        best: 0,
        special: 0,
        rec: 0,
        variants: [{ name: 'Regular', priceDelta: 0 }, { name: 'Large', priceDelta: 180 }],
        addons: [{ name: 'Extra Desi Ghee Tadka', price: 65 }],
      },
      {
        id: 'item_11',
        cat: catMain,
        station: stMain,
        name: 'Gujarati Undhiyu Platter',
        desc: 'Winter-style Surat specialty slow-cooked with purple yam, muthiya dumplings, and green garlic masala.',
        price: 390,
        disc: 0,
        img: '',
        icon: 'leaf',
        veg: 1,
        prep: 18,
        spice: 'MEDIUM',
        allergens: 'Peanut, Sesame',
        best: 0,
        special: 1,
        rec: 1,
        variants: [{ name: 'With 3 Puris', priceDelta: 0 }, { name: 'With 2 Bajra Rotlas', priceDelta: 40 }],
        addons: [{ name: 'Sweet Shrikhand Cup', price: 75 }],
      },
      {
        id: 'item_12',
        cat: catBreads,
        station: stBak,
        name: 'Roasted Garlic Butter Naan',
        desc: 'Blistered tandoor flatbread brushed with cultured butter, roasted garlic, and fresh coriander.',
        price: 95,
        disc: 0,
        img: '',
        icon: 'wheat',
        veg: 1,
        prep: 8,
        spice: 'MILD',
        allergens: 'Gluten, Dairy',
        best: 1,
        special: 0,
        rec: 1,
        variants: [{ name: 'Single', priceDelta: 0 }, { name: 'Basket of 3', priceDelta: 170 }],
        addons: [{ name: 'Cheese Stuffed', price: 65 }],
      },
      {
        id: 'item_13',
        cat: catBreads,
        station: stBak,
        name: 'Truffle & Cheddar Kulcha',
        desc: 'Flaky stuffed kulcha baked crisp in the clay oven with aged cheddar and black truffle oil.',
        price: 165,
        disc: 0,
        img: '',
        icon: 'wheat',
        veg: 1,
        prep: 10,
        spice: 'MILD',
        allergens: 'Gluten, Dairy',
        best: 0,
        special: 0,
        rec: 1,
        variants: [{ name: 'Single', priceDelta: 0 }],
        addons: [{ name: 'Chili Oil Dip', price: 30 }],
      },
      {
        id: 'item_14',
        cat: catBreads,
        station: stBak,
        name: 'Lachha Paratha',
        desc: 'Multi-layered whole wheat flaky paratha finished with clarified butter.',
        price: 85,
        disc: 0,
        img: '',
        icon: 'wheat',
        veg: 1,
        prep: 8,
        spice: 'MILD',
        allergens: 'Gluten, Dairy',
        best: 0,
        special: 0,
        rec: 0,
        variants: [{ name: 'Classic Butter', priceDelta: 0 }, { name: 'Pudina Mint', priceDelta: 15 }],
        addons: [],
      },
      {
        id: 'item_15',
        cat: catBreads,
        station: stMain,
        name: 'Jeera Saffron Pulao',
        desc: 'Fluffy basmati tempered with cumin seeds, bay leaf, and Kashmiri saffron.',
        price: 210,
        disc: 0,
        img: '',
        icon: 'utensils',
        veg: 1,
        prep: 10,
        spice: 'MILD',
        allergens: '',
        best: 0,
        special: 0,
        rec: 0,
        variants: [{ name: 'Regular', priceDelta: 0 }, { name: 'Large', priceDelta: 90 }],
        addons: [],
      },
      {
        id: 'item_16',
        cat: catDesserts,
        station: stDes,
        name: 'Warm Saffron Gulab Jamun',
        desc: 'Khoya dumplings soaked in warm cardamom-rose syrup topped with roasted pistachios.',
        price: 190,
        disc: 0,
        img: '/src/assets/images/dish_gulab_jamun_1796100278277.jpg',
        icon: 'cake',
        veg: 1,
        prep: 7,
        spice: 'MILD',
        allergens: 'Dairy, Pistachio',
        best: 1,
        special: 0,
        rec: 1,
        variants: [{ name: '2 Pieces', priceDelta: 0 }, { name: 'With Vanilla Bean Gelato', priceDelta: 80 }],
        addons: [{ name: 'Extra Rabri Pour', price: 65 }],
      },
      {
        id: 'item_17',
        cat: catDesserts,
        station: stDes,
        name: 'Kesar Pista Rasmalai',
        desc: 'Chilled cottage cheese medallions steeped in saffron-infused thickened milk.',
        price: 220,
        disc: 0,
        img: '',
        icon: 'cake',
        veg: 1,
        prep: 6,
        spice: 'MILD',
        allergens: 'Dairy, Nuts',
        best: 0,
        special: 1,
        rec: 1,
        variants: [{ name: '2 Pieces', priceDelta: 0 }],
        addons: [],
      },
      {
        id: 'item_18',
        cat: catDesserts,
        station: stDes,
        name: 'Sizzling Chocolate Brownie',
        desc: 'Dark Belgian chocolate walnut brownie served on a hot cast-iron skillet with fudge sauce.',
        price: 260,
        disc: 0,
        img: '',
        icon: 'cake',
        veg: 1,
        prep: 10,
        spice: 'MILD',
        allergens: 'Gluten, Dairy, Walnut',
        best: 0,
        special: 0,
        rec: 0,
        variants: [{ name: 'Single Skillet', priceDelta: 0 }],
        addons: [{ name: 'Extra Scoop Ice Cream', price: 60 }],
      },
      {
        id: 'item_19',
        cat: catBeverages,
        station: stBev,
        name: 'Alphonso Saffron Mango Lassi',
        desc: 'Chilled churned yogurt blended with Ratnagiri Alphonso mango pulp, saffron, and pistachio crumble.',
        price: 180,
        disc: 0,
        img: '/src/assets/images/dish_mango_lassi_1796100279516.jpg',
        icon: 'cup',
        veg: 1,
        prep: 5,
        spice: 'MILD',
        allergens: 'Dairy, Pistachio',
        best: 1,
        special: 1,
        rec: 1,
        variants: [{ name: 'Tall Glass', priceDelta: 0 }, { name: 'Kulhad Pitcher (Serves 2)', priceDelta: 140 }],
        addons: [{ name: 'Chia Seeds & Mint', price: 25 }],
      },
      {
        id: 'item_20',
        cat: catBeverages,
        station: stBev,
        name: 'Smoked Masala Kokum Cooler',
        desc: 'Refreshing tangy kokum reduction with roasted cumin, black salt, and sparkling fizz.',
        price: 150,
        disc: 0,
        img: '',
        icon: 'cup',
        veg: 1,
        prep: 5,
        spice: 'MILD',
        allergens: '',
        best: 0,
        special: 0,
        rec: 1,
        variants: [{ name: 'Regular', priceDelta: 0 }],
        addons: [{ name: 'Extra Fresh Mint', price: 15 }],
      },
    ];

    for (const item of items) {
      const tags = item.id === 'item_02' || item.id === 'item_11'
        ? ['VEGETARIAN', 'JAIN', 'VEGAN']
        : ['VEGETARIAN'];
      await insertItem.run(
        item.id,
        rest1Id,
        item.cat,
        item.station,
        item.name,
        item.desc,
        item.price,
        item.disc,
        item.img,
        item.icon,
        item.veg,
        tags[0],
        JSON.stringify(tags),
        item.prep,
        item.spice,
        item.allergens,
        item.best,
        item.special,
        item.rec,
        JSON.stringify(item.variants),
        JSON.stringify(item.addons),
        JSON.stringify(['Less Spicy', 'Medium Spicy', 'Extra Spicy', 'Jain (No Onion/Garlic)'])
      );
    }

    // Coastal Spice menu item (Tenant 2 isolation check)
    await insertItem.run(
      'item_coastal_01',
      rest2Id,
      catCoastal,
      st2Main,
      'Malabar Veg Stew & Appam',
      'Tender coastal vegetables simmered in spiced coconut milk and curry leaves.',
      420,
      0,
      '',
      'utensils',
      1,
      'VEGETARIAN',
      JSON.stringify(['VEGETARIAN', 'VEGAN']),
      18,
      'MILD',
      'Coconut',
      1,
      1,
      1,
      JSON.stringify([{ name: 'Regular', priceDelta: 0 }]),
      JSON.stringify([]),
      JSON.stringify(['Mild', 'Medium', 'Jain (No Onion/Garlic)'])
    );

    // 9. Suppliers, Ingredients & Recipes
    const sup1 = 'sup_saffron_1';
    await db.prepare('INSERT INTO suppliers (id, restaurant_id, name, contact_name, phone, email, address) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      sup1,
      rest1Id,
      'Gujarat Fresh Dairy & Produce Co.',
      'Maheshbhai Patel',
      '+91 98250 77889',
      'orders@gujaratfresh.in',
      'APMC Market Yard, Vasna, Ahmedabad'
    );

    const ingList: Array<[string, string, string, number, number, number]> = [
      ['ing_paneer', 'Fresh Malai Paneer', 'kg', 18.5, 5, 380],
      ['ing_soya_chaap', 'Artisanal Soya Chaap', 'kg', 24.0, 6, 260],
      ['ing_basmati', 'Aged Basmati Rice', 'kg', 45.0, 10, 145],
      ['ing_butter', 'Cultured White Butter', 'kg', 12.0, 4, 520],
      ['ing_cream', 'Fresh Dairy Cream', 'ltr', 14.0, 4, 240],
      ['ing_mango', 'Alphonso Mango Pulp', 'ltr', 9.0, 3, 290],
      ['ing_flour', 'Refined Maida Flour', 'kg', 35.0, 10, 48],
      ['ing_saffron', 'Kashmiri Saffron Strands', 'gm', 25.0, 8, 280],
      ['ing_tomato', 'Vine Tomatoes', 'kg', 3.5, 5, 45], // Intentionally low stock alert!
      ['ing_khoya', 'Fresh Milk Khoya', 'kg', 6.5, 2, 410],
    ];
    const insertIng = db.prepare(`
      INSERT INTO ingredients (id, restaurant_id, supplier_id, name, unit, stock_qty, min_threshold, cost_per_unit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [iid, name, unit, qty, min, cost] of ingList) {
      await insertIng.run(iid, rest1Id, sup1, name, unit, qty, min, cost);
    }

    const insertRecipe = db.prepare('INSERT INTO recipes (id, restaurant_id, menu_item_id, ingredient_id, qty_required) VALUES (?, ?, ?, ?, ?)');
    await insertRecipe.run(id('rec'), rest1Id, 'item_01', 'ing_paneer', 0.25);
    await insertRecipe.run(id('rec'), rest1Id, 'item_06', 'ing_paneer', 0.28);
    await insertRecipe.run(id('rec'), rest1Id, 'item_06', 'ing_butter', 0.06);
    await insertRecipe.run(id('rec'), rest1Id, 'item_06', 'ing_cream', 0.05);
    await insertRecipe.run(id('rec'), rest1Id, 'item_08', 'ing_basmati', 0.22);
    await insertRecipe.run(id('rec'), rest1Id, 'item_08', 'ing_saffron', 0.2);
    await insertRecipe.run(id('rec'), rest1Id, 'item_12', 'ing_flour', 0.12);
    await insertRecipe.run(id('rec'), rest1Id, 'item_16', 'ing_khoya', 0.12);
    await insertRecipe.run(id('rec'), rest1Id, 'item_19', 'ing_mango', 0.18);

    // 10. Sample Customers & Loyalty Accounts
    const cust1Id = 'cust_01';
    const cust2Id = 'cust_02';
    const insertCust = db.prepare('INSERT INTO customers (id, restaurant_id, name, phone, email, visit_count, total_spent) VALUES (?, ?, ?, ?, ?, ?, ?)');
    await insertCust.run(cust1Id, rest1Id, 'Ananya Sharma', '+91 98980 12345', 'ananya@example.com', 5, 6420);
    await insertCust.run(cust2Id, rest1Id, 'Siddharth Mehta', '+91 98980 54321', 'siddharth@example.com', 3, 3890);

    const loy1Id = 'loy_01';
    const loy2Id = 'loy_02';
    const insertLoy = db.prepare(`
      INSERT INTO loyalty_accounts (id, restaurant_id, customer_id, guest_key, display_name, points, lifetime_points, level, daily_streak, last_played_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_DATE::text)
    `);
    await insertLoy.run(loy1Id, rest1Id, cust1Id, 'guest_ananya', 'Ananya S.', 340, 620, 'Gold Gourmet', 4);
    await insertLoy.run(loy2Id, rest1Id, cust2Id, 'guest_siddharth', 'Siddharth M.', 210, 390, 'Silver Foodie', 2);

    // 11. Sample Active & Historical Orders + Service Request + Bill + Reviews
    const ordActive1 = 'ord_active_01';
    const ordReady1 = 'ord_ready_01';
    const ordDone1 = 'ord_done_01';

    await db.prepare(`
      INSERT INTO orders (id, restaurant_id, table_id, table_session_id, customer_id, order_number, status, subtotal, tax_amount, service_charge, discount_amount, total_amount, estimated_prep_mins, idempotency_key, created_at, accepted_at, preparing_at)
      VALUES (?, ?, 'tbl_s_01', ?, ?, 'ORD-1041', 'PREPARING', 866, 43.3, 43.3, 0, 952.6, 20, 'seed_ord_1041', (CURRENT_TIMESTAMP - INTERVAL '7 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '6 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '4 minutes')::text)
    `).run(ordActive1, rest1Id, sessT01, cust1Id);

    await db.prepare(`
      INSERT INTO order_items (id, order_id, restaurant_id, menu_item_id, item_name, quantity, unit_price, total_price, variant_name, addons_json, spice_level, special_instructions, kitchen_station_id, status)
      VALUES
      ('oi_01', ?, ?, 'item_01', 'Smoked Paneer Tikka', 1, 306, 306, 'Regular (6 pcs)', '[]', 'MEDIUM', 'Extra crispy char', ?, 'PREPARING'),
      ('oi_02', ?, ?, 'item_06', 'Old Delhi Paneer Makhani', 1, 460, 460, 'Regular Bowl', '[]', 'MILD', '', ?, 'PREPARING'),
      ('oi_03', ?, ?, 'item_19', 'Alphonso Saffron Mango Lassi', 1, 180, 180, 'Tall Glass', '[]', 'MILD', 'Less ice', ?, 'READY')
    `).run(ordActive1, rest1Id, stMain, ordActive1, rest1Id, stMain, ordActive1, rest1Id, stBev);

    await db.prepare(`
      INSERT INTO orders (id, restaurant_id, table_id, table_session_id, customer_id, order_number, status, subtotal, tax_amount, service_charge, discount_amount, total_amount, estimated_prep_mins, idempotency_key, created_at, accepted_at, preparing_at, ready_at)
      VALUES (?, ?, 'tbl_s_05', ?, ?, 'ORD-1042', 'READY', 586, 29.3, 29.3, 0, 644.6, 18, 'seed_ord_1042', (CURRENT_TIMESTAMP - INTERVAL '16 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '15 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '13 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '1 minute')::text)
    `).run(ordReady1, rest1Id, sessT05, cust2Id);

    await db.prepare(`
      INSERT INTO order_items (id, order_id, restaurant_id, menu_item_id, item_name, quantity, unit_price, total_price, variant_name, addons_json, spice_level, special_instructions, kitchen_station_id, status)
      VALUES
      ('oi_04', ?, ?, 'item_08', 'Hyderabadi Saffron Dum Biryani', 1, 396, 396, 'Subz Veg Handi', '[]', 'MEDIUM', '', ?, 'READY'),
      ('oi_05', ?, ?, 'item_16', 'Warm Saffron Gulab Jamun', 1, 190, 190, '2 Pieces', '[]', 'MILD', '', ?, 'READY')
    `).run(ordReady1, rest1Id, stMain, ordReady1, rest1Id, stDes);

    // Completed order + Paid Bill for T08 / history
    await db.prepare(`
      INSERT INTO orders (id, restaurant_id, table_id, table_session_id, customer_id, order_number, status, subtotal, tax_amount, service_charge, discount_amount, total_amount, estimated_prep_mins, idempotency_key, inventory_deducted, created_at, accepted_at, preparing_at, ready_at, served_at, completed_at)
      VALUES (?, ?, 'tbl_s_08', ?, ?, 'ORD-1039', 'SERVED', 1120, 56, 56, 0, 1232, 20, 'seed_ord_1039', 1, (CURRENT_TIMESTAMP - INTERVAL '45 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '44 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '42 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '25 minutes')::text, (CURRENT_TIMESTAMP - INTERVAL '22 minutes')::text, NULL)
    `).run(ordDone1, rest1Id, sessT08, cust1Id);

    await db.prepare(`
      INSERT INTO order_items (id, order_id, restaurant_id, menu_item_id, item_name, quantity, unit_price, total_price, variant_name, addons_json, spice_level, special_instructions, kitchen_station_id, status)
      VALUES
      ('oi_06', ?, ?, 'item_06', 'Old Delhi Paneer Makhani', 2, 460, 920, 'Regular Bowl', '[]', 'MILD', '', ?, 'SERVED'),
      ('oi_07', ?, ?, 'item_12', 'Roasted Garlic Butter Naan', 2, 100, 200, 'Single', '[]', 'MILD', '', ?, 'SERVED')
    `).run(ordDone1, rest1Id, stMain, ordDone1, rest1Id, stBak);

    // Pending Bill for T08
    await db.prepare(`
      INSERT INTO bills (id, restaurant_id, table_id, table_session_id, bill_number, subtotal, gst_amount, service_charge, discount_amount, tip_amount, total_amount, split_count, status)
      VALUES ('bill_seed_01', ?, 'tbl_s_08', ?, 'BILL-2026-1039', 1120, 56, 56, 0, 0, 1232, 1, 'UNPAID')
    `).run(rest1Id, sessT08);

    // Historical paid order + payment for analytics
    const sessHist = 'sess_hist_01';
    await db.prepare(`
      INSERT INTO table_sessions
        (id, restaurant_id, table_id, session_token_hash, status, guest_count, started_at, closed_at, expires_at, last_activity_at)
      VALUES (?, ?, 'tbl_s_02', ?, 'CLOSED', 4, (CURRENT_TIMESTAMP - INTERVAL '1 day')::text,
              (CURRENT_TIMESTAMP - INTERVAL '22 hours')::text, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `).run(sessHist, rest1Id, sha256(randomToken()));
    await db.prepare(`
      INSERT INTO orders (id, restaurant_id, table_id, table_session_id, customer_id, order_number, status, subtotal, tax_amount, service_charge, discount_amount, total_amount, estimated_prep_mins, idempotency_key, inventory_deducted, created_at, completed_at)
      VALUES ('ord_hist_01', ?, 'tbl_s_02', ?, ?, 'ORD-1035', 'COMPLETED', 1840, 92, 92, 0, 2024, 20, 'seed_ord_1035', 1, (CURRENT_TIMESTAMP - INTERVAL '1 day')::text, (CURRENT_TIMESTAMP - INTERVAL '22 hours')::text)
    `).run(rest1Id, sessHist, cust1Id);
    await db.prepare(`
      INSERT INTO order_items (id, order_id, restaurant_id, menu_item_id, item_name, quantity, unit_price, total_price, kitchen_station_id, status)
      VALUES ('oi_hist_01', 'ord_hist_01', ?, 'item_01', 'Smoked Paneer Tikka', 2, 340, 680, ?, 'SERVED'),
             ('oi_hist_02', 'ord_hist_01', ?, 'item_08', 'Hyderabadi Saffron Dum Biryani', 2, 440, 880, ?, 'SERVED'),
             ('oi_hist_03', 'ord_hist_01', ?, 'item_19', 'Alphonso Saffron Mango Lassi', 2, 140, 280, ?, 'SERVED')
    `).run(rest1Id, stMain, rest1Id, stMain, rest1Id, stBev);
    await db.prepare(`
      INSERT INTO bills (id, restaurant_id, table_id, table_session_id, bill_number, subtotal, gst_amount, service_charge, discount_amount, tip_amount, total_amount, split_count, status, paid_at)
      VALUES ('bill_hist_01', ?, 'tbl_s_02', ?, 'BILL-2026-1035', 1840, 92, 92, 0, 100, 2124, 1, 'PAID', (CURRENT_TIMESTAMP - INTERVAL '22 hours')::text)
    `).run(rest1Id, sessHist);
    await db.prepare(`
      INSERT INTO payments (id, restaurant_id, bill_id, amount, method, status, receipt_number, collected_by_user_id, created_at)
      VALUES ('pay_hist_01', ?, 'bill_hist_01', 2124, 'UPI', 'PAID', 'RCPT-1035', ?, (CURRENT_TIMESTAMP - INTERVAL '22 hours')::text)
    `).run(rest1Id, cashierId);

    // Sample Service Request on T03
    await db.prepare(`
      INSERT INTO service_requests (id, restaurant_id, table_id, table_session_id, type, note, status, assigned_waiter_id)
      VALUES ('sr_seed_01', ?, 'tbl_s_03', ?, 'WATER', 'Chilled regular water for 2 guests', 'PENDING', ?)
    `).run(rest1Id, sessT03, waiter1Id);

    // Sample Reviews
    await db.prepare(`
      INSERT INTO reviews (id, restaurant_id, order_id, customer_name, food_rating, service_rating, cleanliness_rating, overall_rating, comment, owner_reply, replied_at)
      VALUES
      ('rev_01', ?, 'ord_hist_01', 'Ananya Sharma', 5, 5, 5, 5, 'The Smoked Paneer Tikka was incredible and we loved playing Spice Quiz at our table while waiting!', 'Thank you Ananya! Thrilled you enjoyed both the tandoor & Wait & Play!', (CURRENT_TIMESTAMP - INTERVAL '18 hours')::text),
      ('rev_02', ?, NULL, 'Raghavendra Rao', 5, 4, 5, 5, 'Hyderabadi Biryani in the clay handi tasted authentic. Ordering via QR was super smooth.', '', NULL)
    `).run(rest1Id, rest1Id);

    // 12. All 10 Games Configured for Saffron & Ember
    const gamesList: Array<[string, string, string, string, string, number, number, number, string]> = [
      ['SPICE_QUIZ', 'Spice Quiz', 'Test your masala mastery', 'QUIZ', 'Identify Indian spices, culinary origins, and flavor secrets against the clock.', 60, 10, 30, 'MEDIUM'],
      ['GUESS_THE_DISH', 'Guess the Dish', 'Spot the signature plate', 'VISUAL', 'Inspect dish photography and clues to name Indian, global, and dessert classics.', 60, 10, 35, 'MEDIUM'],
      ['FOOD_TRIVIA', 'Food Trivia', 'Global & Gujarati gastronomy', 'QUIZ', 'Rapid-fire culinary trivia across Indian, Gujarati, dessert, and beverage lore.', 75, 10, 30, 'MEDIUM'],
      ['SPIN_WIN', 'Spin & Win', 'Spin for instant table rewards', 'REWARD', 'Spin the Saffron & Ember wheel for discounts, free desserts, drinks, or loyalty points.', 15, 3, 15, 'EASY'],
      ['MEMORY_MATCH', 'Memory Match', 'Flip & pair delicious cards', 'PUZZLE', 'Match identical culinary cards in the fewest moves and fastest time.', 90, 10, 35, 'MEDIUM'],
      ['FOOD_PUZZLE', 'Food Puzzle', 'Slide & solve gourmet tiles', 'PUZZLE', 'Reassemble mouth-watering dish tiles before the kitchen timer runs out.', 120, 10, 45, 'MEDIUM'],
      ['TABLE_CHALLENGE', 'Table Challenge', 'Live multiplayer table battle', 'MULTIPLAYER', 'Create a private table room and race friends at your table in real-time trivia!', 90, 20, 60, 'MEDIUM'],
      ['QUICK_TAP', 'Quick Tap Challenge', '30-second chef reflex test', 'ARCADE', 'Tap the target dishes as fast as you can while dodging burnt decoy items.', 30, 15, 30, 'EASY'],
      ['CATCH_FOOD', 'Catch the Food', 'Arcade basket catch', 'ARCADE', 'Slide your copper handi basket to catch falling delicacies and dodge spoiled bombs.', 45, 15, 40, 'MEDIUM'],
      ['WORD_SCRAMBLE', 'Word Scramble', 'Unscramble gourmet dishes', 'WORD', 'Rearrange scrambled food words before time expires using smart culinary hints.', 60, 10, 30, 'MEDIUM'],
    ];
    const insertGame = db.prepare(`
      INSERT INTO games (id, restaurant_id, code, title, tagline, category, description, is_enabled, duration_secs, daily_limit, base_points, difficulty)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
    `);
    for (const [code, title, tagline, cat, desc, dur, lim, pts, diff] of gamesList) {
      await insertGame.run(id('gm'), rest1Id, code, title, tagline, cat, desc, dur, lim, pts, diff);
    }

    // Also seed enabled games for Coastal Spice (minimal)
    for (const [code, title, tagline, cat, desc, dur, lim, pts, diff] of gamesList.slice(0, 4)) {
      await insertGame.run(id('gm'), rest2Id, code, title, tagline, cat, desc, dur, lim, pts, diff);
    }

    // 13. Game Questions Bank (Spice Quiz, Guess the Dish, Food Trivia, Word Scramble)
    const insertQ = db.prepare(`
      INSERT INTO game_questions (id, restaurant_id, game_code, category, difficulty, prompt, options_json, correct_index, explanation, image_url, hint, is_daily_challenge)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const spiceQuestions: Array<[string, string, string, string[], number, string, number]> = [
      ['Spices', 'EASY', 'Which active compound gives turmeric its vibrant golden-yellow colour?', ['Cumin', 'Curcumin', 'Cardamom', 'Cinnamon'], 1, 'Curcumin is the natural polyphenol pigment responsible for turmeric’s golden hue and anti-inflammatory benefits.', 1],
      ['Spices', 'EASY', 'Which spice is famously called the "Queen of Spices" in India?', ['Black Pepper', 'Green Cardamom', 'Clove', 'Star Anise'], 1, 'Green cardamom (Elaichi) is revered as the Queen of Spices, while black pepper is the King of Spices.', 0],
      ['Spices', 'MEDIUM', 'Which dried flower bud is shaped like a tiny nail and used in garam masala?', ['Nutmeg', 'Mace', 'Clove', 'Fennel'], 2, 'Cloves (Laung) are aromatic dried flower buds from the Syzygium aromaticum tree.', 0],
      ['Spices', 'MEDIUM', 'Which spice comes from the dried crimson stigmas of Crocus sativus?', ['Saffron', 'Paprika', 'Sumac', 'Annatto'], 0, 'Saffron (Kesar) is harvested by hand from Crocus sativus threads, making it the world’s most precious spice.', 1],
      ['Spices', 'HARD', 'Hing (Asafoetida) is tapped as an aromatic resin from which plant family?', ['Ferula', 'Capsicum', 'Zingiber', 'Piper'], 0, 'Asafoetida is dried latex gum obtained from the taproot of Ferula species.', 0],
      ['Spices', 'EASY', 'Which spice imparts a smoky, nutty warmth to jeera rice and raita?', ['Mustard Seeds', 'Cumin Seeds', 'Fenugreek', 'Coriander'], 1, 'Toasted cumin (Jeera) releases earthy essential oils central to Indian tempering (tadka).', 0],
      ['Spices', 'MEDIUM', 'Kasuri Methi used as a finishing garnish on Paneer Makhani is dried:', ['Curry Leaves', 'Fenugreek Leaves', 'Coriander Leaves', 'Mint Leaves'], 1, 'Kasuri Methi is sun-dried fenugreek leaves that give makhani gravies their unmistakable aroma.', 0],
      ['Spices', 'HARD', 'Which spice is the lacy outer aril surrounding the nutmeg seed?', ['Mace (Javitri)', 'Kalonji', 'Ajwain', 'Amchur'], 0, 'Javitri (mace) wraps around the nutmeg kernel and lends a delicate warm citrus note to biryanis.', 0],
    ];
    for (const [cat, diff, prompt, opts, idx, exp, daily] of spiceQuestions) {
      await insertQ.run(id('gq'), rest1Id, 'SPICE_QUIZ', cat, diff, prompt, JSON.stringify(opts), idx, exp, '', '', daily);
    }

    const guessDishQuestions: Array<[string, string, string, string[], number, string, string, string]> = [
      ['Indian', 'EASY', 'Identify this smoky tandoor-charred cottage cheese appetizer served with mint chutney.', ['Paneer Tikka', 'Malai Kofta', 'Aloo Gobi', 'Dal Tadka'], 0, 'Marinated paneer cubes skewered with peppers and charred in a clay tandoor.', '/src/assets/images/dish_paneer_tikka_1796100277273.jpg', 'Marinated cottage cheese skewers'],
      ['Indian', 'EASY', 'Name this creamy makhani cottage cheese curry garnished with kasuri methi.', ['Palak Paneer', 'Old Delhi Paneer Makhani', 'Chole Bhature', 'Sambar'], 1, 'Tandoor-charred malai paneer simmered in velvety tomato-butter makhani sauce.', '/src/assets/images/dish_paneer_tikka_1796100277273.jpg', 'Rich tomato makhani gravy & paneer'],
      ['Indian', 'MEDIUM', 'Identify this saffron-crowned clay handi rice delicacy served with cucumber raita.', ['Khichdi', 'Hyderabadi Dum Biryani', 'Pulihora', 'Curd Rice'], 1, 'Layered basmati rice slow-steamed with caramelized onions, mint, and saffron.', '/src/assets/images/dish_biryani_pot_1796100277940.jpg', 'Earthen pot + saffron rice + fried onions'],
      ['Desserts', 'EASY', 'Which warm syrupy Indian dessert is garnished here with pistachios and saffron?', ['Rasgulla', 'Jalebi', 'Gulab Jamun', 'Kheer'], 2, 'Golden fried khoya dumplings steeped in rose-cardamom sugar syrup.', '/src/assets/images/dish_gulab_jamun_1796100278277.jpg', 'Deep-fried khoya spheres in syrup'],
      ['Drinks', 'EASY', 'Name this chilled golden yogurt beverage topped with diced fruit and pistachios.', ['Alphonso Mango Lassi', 'Masala Chaas', 'Thandai', 'Badam Milk'], 0, 'Thick churned curd blended with ripe Alphonso mango and saffron strands.', '/src/assets/images/dish_mango_lassi_1796100279516.jpg', 'Chilled mango + yogurt drink'],
      ['International', 'MEDIUM', 'This Italian layered pasta baked with ragu, bechamel, and mozzarella is called:', ['Ravioli', 'Lasagna', 'Risotto', 'Gnocchi'], 1, 'Wide pasta sheets layered with slow-cooked sauce and melted cheese.', '', 'Wide flat pasta sheets baked in layers'],
    ];
    for (const [cat, diff, prompt, opts, idx, exp, imgUrl, hint] of guessDishQuestions) {
      await insertQ.run(id('gq'), rest1Id, 'GUESS_THE_DISH', cat, diff, prompt, JSON.stringify(opts), idx, exp, imgUrl, hint, 0);
    }

    const triviaQuestions: Array<[string, string, string, string[], number, string, number]> = [
      ['Gujarati Cuisine', 'EASY', 'Which steamed fermented chickpea-flour snack from Gujarat is tempered with mustard seeds and curry leaves?', ['Khaman Dhokla', 'Vada Pav', 'Idli', 'Momos'], 0, 'Khaman Dhokla is a fluffy, tangy-sweet steamed classic across Gujarat.', 1],
      ['Gujarati Cuisine', 'MEDIUM', 'Traditional Gujarati Undhiyu is historically cooked upside-down in:', ['An earthen pot buried in embers', 'A bamboo steamer', 'A cast-iron wok', 'A copper samovar'], 0, 'The name Undhiyu comes from "undhu" (upside-down), referring to the clay pot sealed and buried in hot coals.', 0],
      ['Indian Cuisine', 'EASY', 'Which traditional clay oven reaches 450°C+ to bake crisp naan and smoky kebabs?', ['Tandoor', 'Bain-Marie', 'Tagine', 'Hibachi'], 0, 'Charcoal-fired tandoors radiate intense dry heat for blistered breads and smoky grills.', 0],
      ['Cooking Knowledge', 'MEDIUM', 'What does the culinary French term "Mise en place" mean?', ['Everything in its place', 'Slow simmering', 'Pan searing', 'Double boiling'], 0, 'Mise en place is the chef’s discipline of prepping and organizing every ingredient before cooking.', 1],
      ['Desserts', 'EASY', 'Which delicate Indian sweet is spun into crisp golden spirals and soaked in saffron syrup?', ['Jalebi', 'Barfi', 'Peda', 'Mysore Pak'], 0, 'Fermented batter piped in concentric circles into hot ghee creates crisp, syrupy jalebis.', 0],
      ['Beverages', 'EASY', 'Which spice trio is the classic heart of Indian Masala Chai?', ['Cardamom, Ginger & Cinnamon', 'Turmeric, Dill & Sage', 'Paprika, Oregano & Thyme', 'Nutmeg, Sumac & Mint'], 0, 'Crushed green cardamom, fresh ginger, and cinnamon bark infuse black Assam tea with warmth.', 0],
      ['International Food', 'MEDIUM', 'Authentic Neapolitan Margherita pizza represents the Italian flag with tomato, mozzarella, and:', ['Fresh Basil', 'Spinach', 'Oregano', 'Arugula'], 0, 'Red San Marzano tomatoes, white fior di latte mozzarella, and green basil leaves honor Italy’s tricolore.', 0],
      ['Indian Cuisine', 'HARD', 'Which fermented rice-and-lentil crepe originated in South India and is served with sambar?', ['Masala Dosa', 'Appam', 'Litti Chokha', 'Pesarattu'], 0, 'Crisp golden dosa made from fermented rice and urad dal batter is a beloved South Indian icon.', 0],
    ];
    for (const [cat, diff, prompt, opts, idx, exp, daily] of triviaQuestions) {
      await insertQ.run(id('gq'), rest1Id, 'FOOD_TRIVIA', cat, diff, prompt, JSON.stringify(opts), idx, exp, '', '', daily);
    }

    const scrambleWords: Array<[string, string, string]> = [
      ['EASY', 'PIZZA', 'Italian wood-fired flatbread with cheese and tomato sauce'],
      ['EASY', 'PANEER', 'Fresh Indian cottage cheese grilled in tikka skewers'],
      ['EASY', 'MANGO', 'King of fruits blended into golden lassi'],
      ['EASY', 'NAAN', 'Fluffy clay-oven flatbread brushed with garlic butter'],
      ['MEDIUM', 'BIRYANI', 'Fragrant layered saffron rice cooked in a sealed handi'],
      ['MEDIUM', 'SAMOSA', 'Crispy triangular pastry stuffed with spiced potatoes'],
      ['MEDIUM', 'CARDAMOM', 'Aromatic green pod known as the Queen of Spices'],
      ['MEDIUM', 'TANDOOR', 'Traditional charcoal clay oven used for smoky kebabs'],
      ['HARD', 'GULABJAMUN', 'Warm cardamom-syrup soaked khoya dumplings'],
      ['HARD', 'UNDHIYU', 'Signature Gujarati winter vegetable medley'],
      ['HARD', 'SAFFRON', 'World’s most precious crimson spice threads'],
      ['HARD', 'CURCUMIN', 'Golden compound inside turmeric'],
    ];
    for (const [diff, word, hint] of scrambleWords) {
      await insertQ.run(id('gq'), rest1Id, 'WORD_SCRAMBLE', 'Culinary Words', diff, word, '[]', 0, hint, '', hint, 0);
    }

    // 14. Spin & Win Slices (Server-authoritative probabilities)
    const slices: Array<[string, string, number, string, number, number]> = [
      ['5% OFF Order', 'PERCENT_DISCOUNT', 5, '#f97316', 25, 100],
      ['+50 Loyalty Pts', 'BONUS_POINTS', 50, '#eab308', 25, 200],
      ['Free Masala Chai', 'FREE_BEVERAGE', 120, '#10b981', 12, 30],
      ['Try Again!', 'NONE', 0, '#52525b', 18, 500],
      ['10% OFF Order', 'PERCENT_DISCOUNT', 10, '#ea580c', 10, 40],
      ['Free Gulab Jamun', 'FREE_ITEM', 190, '#ec4899', 5, 20],
      ['+100 Bonus Pts', 'BONUS_POINTS', 100, '#8b5cf6', 4, 50],
      ['₹150 Chef Voucher', 'FLAT_DISCOUNT', 150, '#06b6d4', 1, 10],
    ];
    const insertSlice = db.prepare(`
      INSERT INTO spin_wheel_slices (id, restaurant_id, label, reward_type, value, color, weight, daily_cap, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const [label, rtype, val, color, weight, cap] of slices) {
      await insertSlice.run(id('sw'), rest1Id, label, rtype, val, color, weight, cap);
    }

    // 15. Rewards, Coupons, Game Campaigns & Sample Scores
    const insertReward = db.prepare(`
      INSERT INTO rewards (id, restaurant_id, title, description, reward_type, value, points_cost, min_order_amount, expiry_days, max_redemptions)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    await insertReward.run('rew_01', rest1Id, '10% Off Your Table Bill', 'Instant 10% discount on any dine-in order above ₹400.', 'PERCENT_DISCOUNT', 10, 120, 400, 14, 500);
    await insertReward.run('rew_02', rest1Id, 'Free Alphonso Mango Lassi', 'Complimentary tall glass of Saffron Mango Lassi.', 'FREE_BEVERAGE', 180, 180, 300, 14, 200);
    await insertReward.run('rew_03', rest1Id, 'Free Warm Gulab Jamun', 'Complimentary 2-piece Gulab Jamun dessert.', 'FREE_ITEM', 190, 200, 350, 14, 200);
    await insertReward.run('rew_04', rest1Id, '₹150 Feast Voucher', 'Flat ₹150 off on orders above ₹800.', 'FLAT_DISCOUNT', 150, 250, 800, 30, 150);

    // Promo coupon for demo testing
    await db.prepare(`
      INSERT INTO coupons (id, restaurant_id, code, title, reward_type, value, min_order_amount, expires_at, source)
      VALUES ('cpn_welcome10', ?, 'SAFFRON10', 'Welcome 10% Table Treat', 'PERCENT_DISCOUNT', 10, 300, (CURRENT_TIMESTAMP + INTERVAL '60 days')::text, 'CAMPAIGN')
    `).run(rest1Id);

    await db.prepare(`
      INSERT INTO game_campaigns (id, restaurant_id, title, description, target_game_code, reward_text, promo_code, is_active, ends_at)
      VALUES
      ('cmp_01', ?, 'Play Food Trivia & Win a Free Dessert!', 'Score 60+ points in Food Trivia to unlock bonus loyalty points toward Gulab Jamun.', 'FOOD_TRIVIA', '200 Pts = Free Gulab Jamun', 'SAFFRON10', 1, (CURRENT_TIMESTAMP + INTERVAL '30 days')::text),
      ('cmp_02', ?, 'Challenge Your Friends at Your Table!', 'Start a Table Challenge room with 2+ friends and crown the table champion.', 'TABLE_CHALLENGE', '+75 Winner Bonus Points', '', 1, (CURRENT_TIMESTAMP + INTERVAL '30 days')::text),
      ('cmp_03', ?, 'Daily Spin & Win Happy Hour', 'Every diner gets 3 free spins per day for instant discounts & free beverages.', 'SPIN_WIN', 'Up to ₹150 OFF', '', 1, (CURRENT_TIMESTAMP + INTERVAL '30 days')::text)
    `).run(rest1Id, rest1Id, rest1Id);

    // Sample game history & leaderboard scores
    const insertGS = db.prepare(`INSERT INTO game_sessions (id, restaurant_id, table_session_id, loyalty_account_id, game_code, player_name, difficulty, nonce, status, completed_at) VALUES (?, ?, ?, ?, ?, ?, 'MEDIUM', ?, 'COMPLETED', (CURRENT_TIMESTAMP - INTERVAL '2 hours')::text)`);
    const insertScore = db.prepare(`INSERT INTO game_scores (id, restaurant_id, game_session_id, loyalty_account_id, table_session_id, game_code, player_name, score, points_awarded, duration_secs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    const gs1 = id('gs');
    const gs2 = id('gs');
    const gs3 = id('gs');
    await insertGS.run(gs1, rest1Id, sessT01, loy1Id, 'SPICE_QUIZ', 'Ananya S.', 'n1');
    await insertScore.run(id('sc'), rest1Id, gs1, loy1Id, sessT01, 'SPICE_QUIZ', 'Ananya S.', 95, 45, 42);

    await insertGS.run(gs2, rest1Id, sessT05, loy2Id, 'CATCH_FOOD', 'Siddharth M.', 'n2');
    await insertScore.run(id('sc'), rest1Id, gs2, loy2Id, sessT05, 'CATCH_FOOD', 'Siddharth M.', 180, 55, 45);

    await insertGS.run(gs3, rest1Id, sessT01, loy1Id, 'WORD_SCRAMBLE', 'Ananya S.', 'n3');
    await insertScore.run(id('sc'), rest1Id, gs3, loy1Id, sessT01, 'WORD_SCRAMBLE', 'Ananya S.', 120, 40, 50);

    // Sample Notifications
    await db.prepare(`
      INSERT INTO notifications (id, restaurant_id, target_role, type, title, message)
      VALUES
      ('not_01', ?, 'KITCHEN_STAFF', 'ORDER_PREPARING', 'Order ORD-1041 in Progress', 'Table T01 · Smoked Paneer Tikka & Paneer Makhani'),
      ('not_02', ?, 'WAITER', 'ORDER_READY', 'Order ORD-1042 Ready to Serve!', 'Table T05 · Biryani & Gulab Jamun ready at pass'),
      ('not_03', ?, 'OWNER', 'LOW_STOCK', 'Low Stock Alert: Vine Tomatoes', 'Current stock 3.5 kg is below 5 kg minimum threshold')
    `).run(rest1Id, rest1Id, rest1Id);
  });

  await tx();
}
