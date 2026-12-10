import { lazy, Suspense, type ReactElement } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { ToastProvider } from './components/toast';
import Layout from './components/Layout';
import Login from './pages/Login';
import SetPassword from './pages/SetPassword';
import { Button, Card, Spinner } from './components/ui';
import { can, isCourier, type Feature } from './lib/permissions';

const PaystackReturn = lazy(() => import('./pages/PaystackReturn'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const POS = lazy(() => import('./pages/POS'));
const CreditAccounts = lazy(() => import('./pages/CreditAccounts'));
const Customers = lazy(() => import('./pages/Customers'));
const Inventory = lazy(() => import('./pages/Inventory'));
const StaffStock = lazy(() => import('./pages/StaffStock'));
const Receiving = lazy(() => import('./pages/Receiving'));
const Sales = lazy(() => import('./pages/Sales'));
const Orders = lazy(() => import('./pages/Orders'));
const Deliveries = lazy(() => import('./pages/Deliveries'));
const Wishlist = lazy(() => import('./pages/Wishlist'));
const Shifts = lazy(() => import('./pages/Shifts'));
const Expenses = lazy(() => import('./pages/Expenses'));
const Reports = lazy(() => import('./pages/Reports'));
const Users = lazy(() => import('./pages/Users'));
const Settings = lazy(() => import('./pages/Settings'));
const Tracking = lazy(() => import('./pages/Tracking'));
const Courier = lazy(() => import('./pages/Courier'));
const System = lazy(() => import('./pages/System'));
const Wholesale = lazy(() => import('./pages/Wholesale'));
const Audit = lazy(() => import('./pages/Audit'));
const FinancialLedger = lazy(() => import('./pages/FinancialLedger'));
const TransactionAudit = lazy(() => import('./pages/TransactionAudit'));
const CustomerShop = lazy(() => import('./pages/CustomerShop'));
const Landing = lazy(() => import('./pages/Landing'));
const Chat = lazy(() => import('./pages/Chat'));
const SiteContent = lazy(() => import('./pages/SiteContent'));
const PaymentPopupReturn = lazy(() => import('./shop/PaymentPopupReturn'));

function Guard({ feature, children }: { feature: Feature; children: ReactElement }) {
  const { profile } = useAuth();
  if (!can(profile?.role, feature, profile?.permission_keys)) return <Navigate to='/no-access' replace />;
  return children;
}

function Gate() {
  const { session, profile, loading, signOut, recovery, mustChange } = useAuth();
  // The public website is always available at /home, signed in or not, in the browser or the installed app.
  if (window.location.pathname === '/home' || window.location.pathname === '/home/') return <Suspense fallback={<Spinner label="Loading…" />}><Landing /></Suspense>;
  if (loading) return <Spinner label="Loading…" />;
  if (session && recovery) return <SetPassword reason="recovery" />;
  if (session && mustChange) return <SetPassword reason="first" />;
  // The customer storefront lives at /shop and has its own sign-in; staff and courier screens never render here.
  if (window.opener && window.location.pathname.startsWith('/shop/payment-return')) return <Suspense fallback={<Spinner label="Confirming payment…" />}><PaymentPopupReturn /></Suspense>;
  if (window.location.pathname.startsWith('/shop')) return <Suspense fallback={<Spinner label="Loading shop…" />}><CustomerShop /></Suspense>;
  // Visitors see the welcome page at the site address; staff sign in at /login.
  if (!session && !profile && window.location.pathname === '/' && !window.matchMedia('(display-mode: standalone)').matches) return <Suspense fallback={<Spinner label="Loading…" />}><Landing /></Suspense>;
  if (!session && !profile) return <Login />;
  if (!profile) return <Spinner label="Loading your account…" />;
  if (profile.role === 'customer') return <Navigate to="/shop" replace />;
  if (!profile.is_active) {
    return (
      <div className="bg-login flex min-h-full items-center justify-center p-4">
        <Card className="max-w-md p-6 text-center">
          <h1 className="text-lg font-semibold">Waiting for activation</h1>
          <p className="mt-2 text-sm text-muted">
            Your account has been created but an administrator has not activated it yet. Please contact your administrator.
          </p>
          <Button className="mt-4" onClick={signOut}>Sign out</Button>
        </Card>
      </div>
    );
  }
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <Routes>
        <Route path="courier" element={<Guard feature="courier_app"><Courier /></Guard>} />
        <Route element={<Layout />}>
          <Route index element={isCourier(profile.role) ? <Navigate to="/courier" replace /> : <Guard feature="dashboard"><Dashboard /></Guard>} />
          <Route path="pos" element={<Guard feature="pos"><POS /></Guard>} />
          <Route path="inventory" element={<Guard feature="inventory"><Inventory /></Guard>} />
          <Route path="staff-stock" element={<Guard feature="stock_custody"><StaffStock /></Guard>} />
          <Route path="receiving" element={<Guard feature="receiving"><Receiving /></Guard>} />
          <Route path="sales" element={<Guard feature="sales"><Sales /></Guard>} />
          <Route path="credit-accounts" element={<Guard feature="credit_accounts"><CreditAccounts /></Guard>} />
          <Route path="customers" element={<Guard feature="customers_manage"><Customers /></Guard>} />
          <Route path="orders" element={<Guard feature="orders"><Orders /></Guard>} />
          <Route path="deliveries" element={<Guard feature="deliveries"><Deliveries /></Guard>} />
          <Route path="tracking" element={<Guard feature="tracking"><Tracking /></Guard>} />
          <Route path="wishlist" element={<Guard feature="wishlist"><Wishlist /></Guard>} />
          <Route path="shifts" element={<Guard feature="shifts"><Shifts /></Guard>} />
          <Route path="expenses" element={<Guard feature="expenses"><Expenses /></Guard>} />
          <Route path="reports" element={<Guard feature="reports"><Reports /></Guard>} />
          <Route path="audit" element={<Guard feature="history"><Audit /></Guard>} />
          <Route path="financial-ledger" element={<Guard feature="financial_ledger"><FinancialLedger /></Guard>} />
          <Route path="transaction-audit" element={<Guard feature="history"><TransactionAudit /></Guard>} />
          <Route path="chat" element={<Guard feature="chat"><Chat /></Guard>} />
          <Route path="site" element={<Guard feature="site_content"><SiteContent /></Guard>} />
          <Route path="users" element={<Guard feature="users"><Users /></Guard>} />
          <Route path="system" element={<Guard feature="system"><System /></Guard>} />
          <Route path="settings" element={<Guard feature="settings"><Settings /></Guard>} />
          <Route path="wholesale" element={<Guard feature="wholesale"><Wholesale /></Guard>} />
          <Route path="no-access" element={<Card className="mx-auto mt-12 max-w-lg p-6 text-center"><h1 className="text-lg font-semibold">No duties assigned</h1><p className="mt-2 text-sm text-muted">Your account does not currently have permission to open this screen. Contact the administrator to assign the duties you need.</p></Card>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  if (window.location.pathname === '/paystack-return') return <Suspense fallback={null}><PaystackReturn /></Suspense>;
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Gate />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
