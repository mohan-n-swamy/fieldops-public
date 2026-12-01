import { Suspense, lazy } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ThemeFrame, EmptyState, PageHead, Body } from '@/ui';
import { AuthProvider, useAuth } from '@/auth/AuthProvider';
import SignIn from '@/auth/SignIn';
import SetPassword from '@/auth/SetPassword';
import { Shell } from '@/shell/Shell';
import { HOME, SCREENS } from '@/shell/routes';

const NotBuilt = lazy(() => import('@/shell/NotBuilt'));
const PhoneApp = lazy(() => import('@/field/app/PhoneApp'));

function Private() {
  const { signedIn } = useAuth(); const loc = useLocation();
  return signedIn ? <Shell /> : <Navigate to={'/sign-in?next=' + encodeURIComponent(loc.pathname + loc.search)} replace />;
}
/** Hide a screen the role may not open (the server refuses it too). A null role (no /v1/me) is let through. */
function RoleGate({ roles, children }: { roles: string[]; children: React.ReactNode }) {
  const { role } = useAuth();
  if (role && !roles.includes(role)) return <><PageHead title="Not for your role" /><Body><EmptyState icon="lock" title="This screen is not for your role">Ask an owner if you need it.</EmptyState></Body></>;
  return <>{children}</>;
}

function WebChrome() {
  return (
    <ThemeFrame>
      <AuthProvider>
        <Routes>
          <Route path="/sign-in" element={<SignIn />} />
          <Route path="/set-password" element={<SetPassword />} />
          <Route element={<Private />}>
            {SCREENS.map(s => <Route key={s.id} path={s.path} element={<RoleGate roles={s.roles}><s.Comp /></RoleGate>} />)}
            <Route path="/not-built/:id" element={<NotBuilt />} />
            <Route path="*" element={<Navigate to={HOME} replace />} />
          </Route>
        </Routes>
      </AuthProvider>
    </ThemeFrame>
  );
}

export default function App() {
  const defaultPhone = typeof window !== 'undefined'
    && Boolean(window.__FIELDOPS_PHONE_CFG__?.defaultPhone || window.FieldOpsAndroid);
  return (
    <HashRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/phone/*" element={<PhoneApp />} />
          {defaultPhone ? <Route path="/" element={<PhoneApp />} /> : null}
          <Route path="/*" element={<WebChrome />} />
        </Routes>
      </Suspense>
    </HashRouter>
  );
}
