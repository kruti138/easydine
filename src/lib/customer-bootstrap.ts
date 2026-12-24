export interface ValidatedCustomerBootstrap {
  restaurant: {
    id?: string;
    slug: string;
    name: string;
    languages?: string[];
    [key: string]: unknown;
  };
  table: {
    id?: string;
    tableNumber: string;
    [key: string]: unknown;
  };
  tableSession: {
    id: string;
    customerSessionId: string;
    [key: string]: unknown;
  } | null;
  categories: any[];
  menuItems: any[];
  campaigns: any[];
  reviews: any[];
}

function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates the customer table bootstrap payload before storing it in React state.
 * Rejects HTML fallbacks, strings, malformed objects, or incomplete restaurant/table payloads.
 */
export function validateCustomerTableBootstrap(payload: unknown): ValidatedCustomerBootstrap {
  if (!isPlainRecord(payload)) {
    throw new Error('Unable to open table menu: invalid server response.');
  }
  const { restaurant, table, tableSession, categories, menuItems, campaigns, reviews } = payload;

  if (!isPlainRecord(restaurant) || typeof restaurant.name !== 'string' || !restaurant.name.trim()) {
    throw new Error('Unable to open table menu: restaurant details are unavailable.');
  }
  if (!isPlainRecord(table) || typeof table.tableNumber !== 'string' || !table.tableNumber.trim()) {
    throw new Error('Unable to open table menu: table details are unavailable.');
  }
  if (tableSession !== null && (
    !isPlainRecord(tableSession) ||
    typeof tableSession.id !== 'string' ||
    !tableSession.id.trim() ||
    typeof tableSession.customerSessionId !== 'string' ||
    !tableSession.customerSessionId.trim()
  )) {
    throw new Error('Unable to open table menu: dining session could not be established.');
  }
  if (!Array.isArray(menuItems)) {
    throw new Error('Unable to open table menu: menu data is unavailable.');
  }

  return {
    restaurant: restaurant as ValidatedCustomerBootstrap['restaurant'],
    table: table as ValidatedCustomerBootstrap['table'],
    tableSession: tableSession as ValidatedCustomerBootstrap['tableSession'],
    categories: Array.isArray(categories) ? categories : [],
    menuItems,
    campaigns: Array.isArray(campaigns) ? campaigns : [],
    reviews: Array.isArray(reviews) ? reviews : [],
  };
}
