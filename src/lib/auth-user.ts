import type { UserPreferences } from '../components/PersonalSettingsModal';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: 'SUPER_ADMIN' | 'OWNER' | 'MANAGER' | 'WAITER' | 'CASHIER' | 'KITCHEN_STAFF';
  restaurantId: string | null;
  kitchenStationId?: string | null;
  preferences?: UserPreferences;
}

export function roleDefaultPath(role: AuthUser['role'], restaurant?: any): string {
  switch (role) {
    case 'SUPER_ADMIN':
      return '/admin';
    case 'KITCHEN_STAFF':
      return '/kitchen';
    case 'WAITER':
      return '/waiter';
    case 'CASHIER':
      return '/cashier';
    case 'MANAGER':
      return '/manager';
    case 'OWNER':
    default:
      if (restaurant && Number(restaurant.onboarding_completed) === 0) {
        return '/onboarding';
      }
      return '/dashboard';
  }
}
