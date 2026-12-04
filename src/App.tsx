/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useState } from 'react';
import { apiFetch, getSocket, restoreAuthSession, setAuthToken } from './lib/api';
import { CashierWorkspace } from './pages/CashierWorkspace';
import { CustomerApp } from './pages/CustomerApp';
import { KitchenWorkspace } from './pages/KitchenWorkspace';
import { LandingHub, roleDefaultPath, type AuthUser } from './pages/LandingHub';
import { ManagerDashboard } from './pages/ManagerDashboard';
import { OwnerDashboard } from './pages/OwnerDashboard';
import { OwnerOnboardingWizard } from './pages/OwnerOnboardingWizard';
import { StaffInvitePage } from './pages/StaffInvitePage';
import { SuperAdminDashboard } from './pages/SuperAdminDashboard';
import { WaiterWorkspace } from './pages/WaiterWorkspace';

interface RouteMatch {
  view:
    | 'HUB'
    | 'LOGIN'
    | 'REGISTER'
    | 'CUSTOMER'
    | 'INVITE'
    | 'ONBOARDING'
    | 'KITCHEN'
    | 'WAITER'
    | 'CASHIER'
    | 'MANAGER'
    | 'DASHBOARD'
    | 'ADMIN';
  slug?: string;
  tableNumber?: string;
  orderId?: string;
  qrToken?: string;
  inviteToken?: string;
}

function parseRoute(pathname: string, search: string): RouteMatch {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const qrOrderMatch = clean.match(/^\/r\/([^/]+)\/table\/([^/]+)\/order\/([^/]+)$/i);
  if (qrOrderMatch) {
    const params = new URLSearchParams(search);
    return {
      view: 'CUSTOMER',
      slug: decodeURIComponent(qrOrderMatch[1]),
      tableNumber: decodeURIComponent(qrOrderMatch[2]),
      orderId: decodeURIComponent(qrOrderMatch[3]),
      qrToken: params.get('qr') || undefined,
    };
  }
  const qrMatch = clean.match(/^\/r\/([^/]+)\/table\/([^/]+)$/i);
  if (qrMatch) {
    const params = new URLSearchParams(search);
    return {
      view: 'CUSTOMER',
      slug: decodeURIComponent(qrMatch[1]),
      tableNumber: decodeURIComponent(qrMatch[2]),
      qrToken: params.get('qr') || undefined,
    };
  }
  const inviteMatch = clean.match(/^\/invite\/([^/]+)$/i);
  if (inviteMatch) {
    return {
      view: 'INVITE',
      inviteToken: decodeURIComponent(inviteMatch[1]),
    };
  }
  if (clean === '/login') return { view: 'LOGIN' };
  if (clean === '/register') return { view: 'REGISTER' };
  if (clean === '/onboarding') return { view: 'ONBOARDING' };
  if (clean === '/kitchen') return { view: 'KITCHEN' };
  if (clean === '/waiter') return { view: 'WAITER' };
  if (clean === '/cashier') return { view: 'CASHIER' };
  if (clean === '/manager') return { view: 'MANAGER' };
  if (clean === '/dashboard') return { view: 'DASHBOARD' };
  if (clean === '/admin') return { view: 'ADMIN' };
  // '/' and '/restaurant' both render the Restaurant Management entry page
  return { view: 'HUB' };
}

function isRoleAuthorizedForView(role: AuthUser['role'], view: RouteMatch['view']): boolean {
  switch (view) {
    case 'ONBOARDING':
    case 'DASHBOARD':
      return role === 'OWNER';
    case 'MANAGER':
      return role === 'MANAGER';
    case 'KITCHEN':
      return role === 'KITCHEN_STAFF';
    case 'WAITER':
      return role === 'WAITER';
    case 'CASHIER':
      return role === 'CASHIER';
    case 'ADMIN':
      return role === 'SUPER_ADMIN';
    default:
      return true;
  }
}

export default function App() {
  const [locationState, setLocationState] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authRestaurant, setAuthRestaurant] = useState<any>(null);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((path: string, replace = false) => {
    const url = new URL(path, window.location.origin);
    if (url.pathname !== window.location.pathname || url.search !== window.location.search) {
      if (replace) {
        window.history.replaceState({}, '', `${url.pathname}${url.search}`);
      } else {
        window.history.pushState({}, '', `${url.pathname}${url.search}`);
      }
    }
    setLocationState({ pathname: url.pathname, search: url.search });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Restore the short-lived access token from the HttpOnly refresh session.
  useEffect(() => {
    restoreAuthSession()
      .then((token) => token
        ? apiFetch<{ user: any; restaurant: any }>('/api/auth/me')
        : Promise.reject(new Error('No active session')))
      .then((res) => {
        const normalizedUser: AuthUser = {
          id: res.user.userId || res.user.id,
          name: res.user.name,
          email: res.user.email,
          phone: res.user.phone || '',
          role: res.user.role,
          restaurantId: res.user.restaurantId ?? null,
          kitchenStationId: res.user.kitchenStationId ?? null,
          preferences: res.user.preferences,
        };
        setAuthUser(normalizedUser);
        setAuthRestaurant(res.restaurant ?? null);
        getSocket();
      })
      .catch(() => {
        setAuthToken(null);
        setAuthUser(null);
        setAuthRestaurant(null);
      })
      .finally(() => {
        setAuthChecked(true);
      });
  }, []);

  const handleAuthSuccess = useCallback(
    (payload: { token: string; user: AuthUser; restaurant: any }, redirectTo?: string) => {
      setAuthToken(payload.token);
      setAuthUser(payload.user);
      setAuthRestaurant(payload.restaurant ?? null);
      getSocket();
      const target = redirectTo || roleDefaultPath(payload.user.role, payload.restaurant);
      navigate(target);
    },
    [navigate]
  );

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // Local logout still proceeds if the server session has already expired.
    }
    setAuthToken(null);
    setAuthUser(null);
    setAuthRestaurant(null);
    navigate('/');
  }, [navigate]);

  const handleUserUpdated = useCallback((updated: Partial<AuthUser>) => {
    setAuthUser((prev) => (prev ? { ...prev, ...updated } : prev));
  }, []);

  const route = parseRoute(locationState.pathname, locationState.search);

  // Enforce strict role-based URL redirection if an authenticated user hits an unauthorized workspace URL
  useEffect(() => {
    if (!authChecked || !authUser) return;
    if (route.view === 'HUB' || route.view === 'LOGIN' || route.view === 'REGISTER' || route.view === 'CUSTOMER' || route.view === 'INVITE') return;
    if (!isRoleAuthorizedForView(authUser.role, route.view)) {
      navigate(roleDefaultPath(authUser.role, authRestaurant), true);
    }
  }, [authChecked, authUser, authRestaurant, route.view, navigate]);

  // 1. Separate Customer Table QR Ordering Interface (no login required, isolated from management)
  if (route.view === 'CUSTOMER' && route.slug && route.tableNumber) {
    return (
      <CustomerApp
        key={`${route.slug}-${route.tableNumber}`}
        slug={route.slug}
        tableNumber={route.tableNumber}
        qrToken={route.qrToken}
        initialTab={route.orderId ? 'ORDERS' : 'MENU'}
      />
    );
  }

  // 2. Staff Invitation Acceptance Route
  if (route.view === 'INVITE' && route.inviteToken) {
    return (
      <StaffInvitePage
        token={route.inviteToken}
        onAuthSuccess={handleAuthSuccess}
        onNavigateHome={() => navigate('/')}
      />
    );
  }

  // 3. Dedicated Management Auth Entry Routes (/login, /register)
  if ((route.view === 'LOGIN' || route.view === 'REGISTER') && !authUser) {
    return (
      <LandingHub
        authUser={null}
        initialAuthMode={route.view}
        onAuthSuccess={handleAuthSuccess}
        onLogout={handleLogout}
        onNavigate={navigate}
      />
    );
  }

  // Wait for /api/auth/me check on protected routes
  if (route.view !== 'HUB' && route.view !== 'LOGIN' && route.view !== 'REGISTER' && !authChecked) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center text-zinc-400 text-sm">
        Verifying session...
      </div>
    );
  }

  // 4. Unauthenticated users trying to enter private dashboards see the management Sign In modal
  if (route.view !== 'HUB' && route.view !== 'LOGIN' && route.view !== 'REGISTER' && !authUser) {
    return (
      <LandingHub
        authUser={null}
        initialAuthMode="LOGIN"
        onAuthSuccess={(payload) => {
          const defaultTarget = roleDefaultPath(payload.user.role, payload.restaurant);
          const requestedMatch = parseRoute(locationState.pathname, locationState.search);
          const target = isRoleAuthorizedForView(payload.user.role, requestedMatch.view)
            ? locationState.pathname
            : defaultTarget;
          handleAuthSuccess(payload, target);
        }}
        onLogout={handleLogout}
        onNavigate={navigate}
      />
    );
  }

  // 4. Role-Isolated Workspaces
  if (route.view === 'ONBOARDING' && authUser && authUser.role === 'OWNER') {
    return (
      <OwnerOnboardingWizard
        user={authUser}
        onComplete={() => {
          setAuthRestaurant((prev: any) => (prev ? { ...prev, onboarding_completed: 1 } : prev));
          navigate('/dashboard');
        }}
        onLogout={handleLogout}
      />
    );
  }

  if (route.view === 'DASHBOARD' && authUser && authUser.role === 'OWNER') {
    return (
      <OwnerDashboard
        user={authUser}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onNavigateHome={() => navigate('/')}
        onOpenCustomerTable={(slug, tableNum, qrToken) => {
          const qrQuery = qrToken ? `?qr=${encodeURIComponent(qrToken)}` : '';
          window.open(`/r/${encodeURIComponent(slug)}/table/${encodeURIComponent(tableNum)}${qrQuery}`, '_blank', 'noopener,noreferrer');
        }}
        onOpenSetupWizard={() => navigate('/onboarding')}
      />
    );
  }

  if (route.view === 'MANAGER' && authUser && authUser.role === 'MANAGER') {
    return (
      <ManagerDashboard
        user={authUser}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onNavigateHome={() => navigate('/')}
      />
    );
  }

  if (route.view === 'KITCHEN' && authUser && authUser.role === 'KITCHEN_STAFF') {
    return (
      <KitchenWorkspace
        user={authUser}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onNavigateHome={() => navigate('/')}
      />
    );
  }

  if (route.view === 'WAITER' && authUser && authUser.role === 'WAITER') {
    return (
      <WaiterWorkspace
        user={authUser}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onNavigateHome={() => navigate('/')}
      />
    );
  }

  if (route.view === 'CASHIER' && authUser && authUser.role === 'CASHIER') {
    return (
      <CashierWorkspace
        user={authUser}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onNavigateHome={() => navigate('/')}
      />
    );
  }

  if (route.view === 'ADMIN' && authUser && authUser.role === 'SUPER_ADMIN') {
    return (
      <SuperAdminDashboard
        user={authUser}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onNavigateHome={() => navigate('/')}
      />
    );
  }

  // 5. Public RestaurantOS Homepage (Default Entry Route)
  return (
    <LandingHub
      authUser={authUser}
      onAuthSuccess={handleAuthSuccess}
      onLogout={handleLogout}
      onNavigate={navigate}
    />
  );
}
