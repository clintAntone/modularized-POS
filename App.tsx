import React, { Suspense, lazy, useState, useMemo, useEffect, useCallback } from 'react';
import { UserRole, BranchVault, Transaction, Attendance } from './types';
import { UI_THEME } from './constants/ui_designs';
import Login from './components/Login';
import ProfileSetup from './components/PinChange';
import { useAuth } from './hooks/useAuth';
import { useGlobalData } from './hooks/useGlobalData';
import { GlobalLoadingOverlay } from './components/GlobalLoadingOverlay';
import { UpdatePopup } from './components/UpdatePopup';
import { supabase } from './lib/supabase';
import { NetworkDiagnostic } from './components/NetworkDiagnostic';
import { syncWithServerTime, getTrueDate } from './lib/time';
import { DB_TABLES, DB_COLUMNS } from './constants/db_schema';
import SplashScreen from './components/SplashScreen';
import { GmailPromptModal } from './components/shared/GmailPromptModal';
import { OfflineBanner } from './components/shared/OfflineBanner';

import { Power, Sun, Moon } from 'lucide-react';
import { useTheme } from './hooks/useTheme';

// Dynamic Imports
const SuperAdminDashboard = lazy(() => import('./components/superadmin/SuperAdminDashboard'));
const BranchManagerDashboard = lazy(() => import('./components/BranchManagerDashboard'));


const SwUpdateBanner: React.FC<{ onReload: () => void }> = ({ onReload }) => {
  const [count, setCount] = React.useState(5);
  React.useEffect(() => {
    if (count <= 0) { onReload(); return; }
    const t = setTimeout(() => setCount(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [count, onReload]);
  return (
    <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center gap-6 px-6">
      <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 flex items-center justify-center">
        <svg className="w-7 h-7 text-emerald-400 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
      </div>
      <div className="text-center space-y-2">
        <p className="text-sm font-black text-white uppercase tracking-widest">New version available</p>
        <p className="text-xs text-slate-400">Reloading in {count}s…</p>
      </div>
      <button onClick={onReload} className="text-xs font-bold text-emerald-400 uppercase tracking-wide hover:text-emerald-300 transition-colors">
        Reload now
      </button>
    </div>
  );
};

const App: React.FC = () => {
  const { isDark, toggleTheme } = useTheme();
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isNetworkError, setIsNetworkError] = useState(false);
  const [isTimeSynced, setIsTimeSynced] = useState(false);
  const [previewBranchId, setPreviewBranchId] = useState<string | null>(null);
  const [previewBranchVault, setPreviewBranchVault] = useState<BranchVault | null>(null);
  const [previewTransactions, setPreviewTransactions] = useState<Transaction[]>([]);
  const [previewAttendance, setPreviewAttendance] = useState<Attendance[]>([]);
  const [previewFaceData, setPreviewFaceData] = useState<{ id: string; face_descriptors: number[][] | null }[]>([]);
  const [showBranchPicker, setShowBranchPicker] = useState(false);

  // Fetch transactions for the previewed branch (superadmins don't get global transactions)
  useEffect(() => {
    if (!previewBranchId || !supabase) { setPreviewTransactions([]); return; }
    const lookback = getTrueDate();
    lookback.setDate(lookback.getDate() - 30);
    supabase
      .from(DB_TABLES.TRANSACTIONS)
      .select([
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.TIMESTAMP,
        DB_COLUMNS.CLIENT_NAME, DB_COLUMNS.THERAPIST_NAME, DB_COLUMNS.THERAPIST_ID,
        DB_COLUMNS.BONESETTER_NAME, DB_COLUMNS.BONESETTER_ID,
        DB_COLUMNS.SERVICE_ID, DB_COLUMNS.SERVICE_NAME, DB_COLUMNS.BASE_PRICE,
        DB_COLUMNS.DISCOUNT, DB_COLUMNS.VOUCHER_VALUE,
        DB_COLUMNS.PRIMARY_COMMISSION, DB_COLUMNS.SECONDARY_COMMISSION,
        DB_COLUMNS.TOTAL, DB_COLUMNS.PAYMENT_METHOD, DB_COLUMNS.PAYMENT_STATUS,
        DB_COLUMNS.NOTE,
      ].join(','))
      .eq(DB_COLUMNS.BRANCH_ID, previewBranchId)
      .gte(DB_COLUMNS.TIMESTAMP, lookback.toISOString())
      .order(DB_COLUMNS.TIMESTAMP, { ascending: false })
      .limit(2000)
      .then(({ data }) => {
        setPreviewTransactions((data || []).map((t: any) => ({
          id: t[DB_COLUMNS.ID], branchId: t[DB_COLUMNS.BRANCH_ID], timestamp: t[DB_COLUMNS.TIMESTAMP],
          clientName: t[DB_COLUMNS.CLIENT_NAME], therapistName: t[DB_COLUMNS.THERAPIST_NAME], therapistId: t[DB_COLUMNS.THERAPIST_ID],
          bonesetterName: t[DB_COLUMNS.BONESETTER_NAME], bonesetterId: t[DB_COLUMNS.BONESETTER_ID],
          serviceId: t[DB_COLUMNS.SERVICE_ID], serviceName: t[DB_COLUMNS.SERVICE_NAME],
          basePrice: Number(t[DB_COLUMNS.BASE_PRICE] || 0), discount: Number(t[DB_COLUMNS.DISCOUNT] || 0),
          voucherValue: Number(t[DB_COLUMNS.VOUCHER_VALUE] || 0),
          primaryCommission: Number(t[DB_COLUMNS.PRIMARY_COMMISSION] || 0),
          secondaryCommission: Number(t[DB_COLUMNS.SECONDARY_COMMISSION] || 0),
          total: Number(t[DB_COLUMNS.TOTAL] || 0),
          paymentMethod: t[DB_COLUMNS.PAYMENT_METHOD], paymentStatus: t[DB_COLUMNS.PAYMENT_STATUS],
          note: t[DB_COLUMNS.NOTE], signatureUrl: undefined,
        })));
      });
  }, [previewBranchId]);

  // Fetch attendance for the previewed branch (superadmins have no branchId so global attendance is empty)
  useEffect(() => {
    if (!previewBranchId || !supabase) { setPreviewAttendance([]); return; }
    const lookback = getTrueDate();
    lookback.setDate(lookback.getDate() - 30);
    supabase
      .from(DB_TABLES.ATTENDANCE)
      .select([
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.EMPLOYEE_ID, DB_COLUMNS.STAFF_NAME,
        DB_COLUMNS.DATE, DB_COLUMNS.CLOCK_IN, DB_COLUMNS.CLOCK_OUT, DB_COLUMNS.CLOCK_IN_METHOD,
        DB_COLUMNS.CLOCK_IN_PHOTO_URL, DB_COLUMNS.STATUS, DB_COLUMNS.LATE_DEDUCTION,
        DB_COLUMNS.OT_PAY, DB_COLUMNS.CASH_ADVANCE, DB_COLUMNS.IS_HALF_DAY,
      ].join(','))
      .eq(DB_COLUMNS.BRANCH_ID, previewBranchId)
      .gte(DB_COLUMNS.CLOCK_IN, lookback.toISOString())
      .order(DB_COLUMNS.CLOCK_IN, { ascending: false })
      .limit(1000)
      .then(({ data }) => {
        setPreviewAttendance((data || []).map((a: any) => ({
          id: a[DB_COLUMNS.ID], branchId: a[DB_COLUMNS.BRANCH_ID], employeeId: a[DB_COLUMNS.EMPLOYEE_ID],
          staffName: a[DB_COLUMNS.STAFF_NAME], date: a[DB_COLUMNS.DATE], clockIn: a[DB_COLUMNS.CLOCK_IN],
          clockOut: a[DB_COLUMNS.CLOCK_OUT] ?? undefined, clockInMethod: a[DB_COLUMNS.CLOCK_IN_METHOD] ?? undefined,
          clockInPhotoUrl: a[DB_COLUMNS.CLOCK_IN_PHOTO_URL] ?? undefined,
          status: a[DB_COLUMNS.STATUS], lateDeduction: Number(a[DB_COLUMNS.LATE_DEDUCTION] || 0),
          otPay: Number(a[DB_COLUMNS.OT_PAY] || 0), cashAdvance: Number(a[DB_COLUMNS.CASH_ADVANCE] || 0),
          isHalfDay: Boolean(a[DB_COLUMNS.IS_HALF_DAY]),
        })));
      });
  }, [previewBranchId]);

  // Fetch vault data for the previewed branch so View As renders correctly
  useEffect(() => {
    if (!previewBranchId || !supabase) { setPreviewBranchVault(null); return; }
    supabase
      .from('branch_vaults')
      .select('branch_id, target, balance, initial_balance, last_deposited_date, start_date')
      .eq('branch_id', previewBranchId)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) { setPreviewBranchVault(null); return; }
        setPreviewBranchVault({
          branchId: data.branch_id,
          target: Number(data.target ?? 0),
          balance: Number(data.balance ?? 0),
          initialBalance: Number(data.initial_balance ?? 0),
          lastDepositedDate: data.last_deposited_date ?? null,
          startDate: data.start_date ?? null,
        });
      });
  }, [previewBranchId]);

  const isSupabaseConfigured = !!supabase;

  // TIME SYNC: Synchronize with server time on startup and periodically
  useEffect(() => {
    let mounted = true;
    const performSync = async () => {
      const success = await syncWithServerTime();
      if (mounted) {
        setIsTimeSynced(true);
        if (!success) {
          console.error("⚠️ Time synchronization failed. System will use local device time.");
        }
      }
    };
    
    performSync();

    // Periodic re-sync every 10 minutes — only while tab is visible
    let interval: ReturnType<typeof setInterval> | null = null;
    let lastSyncAt = Date.now();
    const SYNC_COOLDOWN_MS = 60 * 1000; // at most once per minute on tab focus

    const startInterval = () => {
      if (interval) clearInterval(interval);
      interval = setInterval(() => { performSync(); lastSyncAt = Date.now(); }, 10 * 60 * 1000);
    };
    const stopInterval = () => {
      if (interval) { clearInterval(interval); interval = null; }
    };

    // Re-sync when tab returns to foreground — skip if synced recently
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastSyncAt >= SYNC_COOLDOWN_MS) {
          performSync();
          lastSyncAt = Date.now();
        }
        startInterval();
      } else {
        stopInterval();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    startInterval();

    return () => {
      mounted = false;
      stopInterval();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // VERSION CHECK: Detect when PM2 restarts with a new build and prompt reload
  useEffect(() => {
    let knownVersion: string | null = null;

    const checkVersion = async () => {
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        if (!res.ok) return;
        const { version } = await res.json();
        if (!knownVersion) {
          knownVersion = version;
        } else if (version !== knownVersion) {
          setHasNewVersion(true);
        }
      } catch { /* server unreachable — ignore */ }
    };

    checkVersion();
    const interval = setInterval(checkVersion, 5 * 60 * 1000); // every 5 min

    const onVisible = () => {
      if (document.visibilityState === 'visible') checkVersion();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Modular Auth Hub First
  const {
    auth, previousBranchId,
    handleLogin, handleLogout: _handleLogout, handleSwitchBranch
  } = useAuth();

  const handleLogout = useCallback(() => {
    setPreviewBranchId(null);
    _handleLogout();
  }, [_handleLogout]);

  // Pass actual auth state to Data Hub
  const {
    branches, transactions, expenses,
    attendance, employees, salesReports, salesReportsLoading, auditLogs, requests, branchVault, vaultTransactions, employeeComplaints,
    systemLogo, systemVersion, systemLatest, apkUrl, dynamicAppName, autoRefreshTime, fontFamily, isPaymongoEnabled, loading, dataLoading, error, globalSync, setGlobalSync, forceLogoutRegistry, refreshDatabase, fetchSystemConfig, excludedBranches
  } = useGlobalData(auth);

  // Stable ref so the effect can read the latest employees without it being a reactive dependency
  const employeesRef = React.useRef(employees);
  employeesRef.current = employees;

  // Clear face data when exiting preview
  useEffect(() => {
    if (!previewBranchId) setPreviewFaceData([]);
  }, [previewBranchId]);

  // Fetch face descriptors for the previewed branch so Face ID enrollment status is accurate in preview
  useEffect(() => {
    if (!previewBranchId || !supabase) return;
    const previewBranch = branches.find(b => b.id === previewBranchId);
    const managerName = previewBranch?.manager?.toUpperCase();
    const tempManagerName = previewBranch?.tempManager?.toUpperCase();
    const ids = employeesRef.current
      .filter(e => {
        const isHomeBranch = e.branchId === previewBranchId;
        const isAuthorized = e.branchAllowances && typeof e.branchAllowances === 'object' && previewBranchId in (e.branchAllowances as any);
        const isDesignatedManager = !!managerName && e.name?.toUpperCase() === managerName;
        const isTempManager = !!tempManagerName && e.name?.toUpperCase() === tempManagerName;
        return isHomeBranch || isAuthorized || isDesignatedManager || isTempManager;
      })
      .map(e => e.id);
    if (ids.length === 0) return;
    supabase
      .from(DB_TABLES.EMPLOYEES)
      .select(`${DB_COLUMNS.ID}, ${DB_COLUMNS.FACE_DESCRIPTORS}`)
      .in(DB_COLUMNS.ID, ids)
      .then(({ data }) => setPreviewFaceData((data || []) as { id: string; face_descriptors: number[][] | null }[]));
  }, [previewBranchId, branches]);

  // Merge preview face descriptors into employees for the preview BranchManagerDashboard
  const previewEmployees = useMemo(() => {
    if (!previewBranchId || previewFaceData.length === 0) return employees;
    const faceMap = new Map(previewFaceData.map(r => [r.id, r.face_descriptors]));
    return employees.map(emp =>
      faceMap.has(emp.id) ? { ...emp, faceDescriptors: faceMap.get(emp.id) ?? undefined } : emp
    );
  }, [employees, previewFaceData, previewBranchId]);

const [gmailPromptDismissed, setGmailPromptDismissed] = useState(false);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [hasNewVersion, setHasNewVersion] = useState(false);

  // SW_UPDATED message from service worker means a new bundle has been activated.
  // Show a brief banner then reload so users always run the latest version.
  useEffect(() => {
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'SW_UPDATED') setSwUpdateReady(true);
    };
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onSwMessage);
  }, []);
  useEffect(() => {
    const goOnline = () => setIsOffline(false);
    const goOffline = () => setIsOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, []);

  // Derive identity from synchronized data
  const currentEmployee = useMemo(() =>
          auth.user?.employeeId ? employees.find(e => e.id === auth.user?.employeeId) : null
      , [auth.user?.employeeId, employees]);

  const currentBranch = useMemo(() =>
          auth.user?.branchId ? branches.find(b => b.id === auth.user?.branchId) : null
      , [auth.user?.branchId, branches]);

  const identifiedEmployee = useMemo(() => {
    if (auth.user?.employeeId) {
      return employees.find(e => e.id === auth.user.employeeId) || null;
    }
    if (currentBranch?.manager) {
      return employees.find(e => e.name.toUpperCase() === currentBranch.manager.toUpperCase()) || null;
    }
    return null;
  }, [auth.user?.employeeId, currentBranch?.manager, employees]);

  // FORCE LOGOUT WATCHER — primary path: refresh_signal on branches (realtime-backed)
  // Branches table has Realtime enabled, so this fires within seconds of the admin triggering it.
  useEffect(() => {
    if (!auth.user || !branches.length) return;
    const sessionStart = auth.user.sessionStart;
    const hit = branches.find(b => b.refreshSignal && b.refreshSignal > sessionStart);
    if (hit) {
      handleLogout();
    }
  }, [branches, auth.user, handleLogout]);

  // FORCE LOGOUT WATCHER — fallback path: system_config registry (polled every 15 s)
  // Covers portal/superadmin users whose branch scope may be empty or restricted.
  useEffect(() => {
    if (auth.user) {
      const globalForceTime = forceLogoutRegistry['GLOBAL'] || 0;
      const branchForceTime = auth.user.branchId ? (forceLogoutRegistry[auth.user.branchId] || 0) : 0;
      const latestForceTime = Math.max(globalForceTime, branchForceTime);
      if (latestForceTime > auth.user.sessionStart) {
        handleLogout();
      }
    }
  }, [auth.user, forceLogoutRegistry, handleLogout]);

  // BRANDING SYNC: Update browser tab title and favicon from system configuration
  useEffect(() => {
    if (dynamicAppName) {
      document.title = dynamicAppName;
    }
  }, [dynamicAppName]);

  // MOBILE BACK BUTTON BOOTSTRAP: Ensure we have a root state to return to
  useEffect(() => {
    if (window.history.state === null) {
      window.history.replaceState({ root: true }, '');
    }
  }, []);

  // HANDLE LOGOUT MODAL BACK BUTTON: Sync modal state with browser history
  useEffect(() => {
    if (showLogoutConfirm) {
      window.history.pushState({ modal: 'logout' }, '');
      const handlePopState = () => setShowLogoutConfirm(false);
      window.addEventListener('popstate', handlePopState);
      return () => window.removeEventListener('popstate', handlePopState);
    }
  }, [showLogoutConfirm]);

  useEffect(() => {
    if (systemLogo) {
      const favicon = document.querySelector('link[rel="icon"]') as HTMLLinkElement;
      if (favicon) {
        favicon.href = systemLogo;
      } else {
        // Fallback create if not exists
        const link = document.createElement('link');
        link.rel = 'icon';
        link.href = systemLogo;
        document.head.appendChild(link);
      }
    }
  }, [systemLogo]);

  // FONT SYNC: Apply global font family from system configuration.
  // Only apply after login — the NodeSelector page uses Space Grotesk by default.
  useEffect(() => {
    if (fontFamily && auth.user) {
      document.body.style.fontFamily = `'${fontFamily}', sans-serif`;
      
      // Also update tailwind config dynamically if possible, but body style is usually enough for inheritance
      // If we want to be thorough, we can inject a style tag
      const styleId = 'dynamic-font-style';
      let styleTag = document.getElementById(styleId) as HTMLStyleElement;
      if (!styleTag) {
        styleTag = document.createElement('style');
        styleTag.id = styleId;
        document.head.appendChild(styleTag);
      }
      styleTag.innerHTML = `
        *, *::before, *::after, body, button, input, select, textarea {
          font-family: '${fontFamily}', sans-serif !important;
        }
      `;
    } else if (!auth.user) {
      // Clear injected font on logout so NodeSelector reverts to Space Grotesk
      document.body.style.fontFamily = '';
      const styleTag = document.getElementById('dynamic-font-style');
      if (styleTag) styleTag.innerHTML = '';
    }
  }, [fontFamily, auth.user]);

  // SECURITY FIX: Explicitly reset UI state on identity change
  useEffect(() => {
    if (auth.user) {
      setShowLogoutConfirm(false);
    }
  }, [auth.user?.branchId, auth.user?.employeeId, auth.user?.role]);


  // THEME: dark mode only when authenticated — login screen is always light
  useEffect(() => {
    if (isDark && !!auth.user) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark, auth.user]);

  // GLOBAL FETCH ERROR HANDLER
  useEffect(() => {
    const handleError = (event: ErrorEvent | PromiseRejectionEvent) => {
      const message = (event as any).message || (event as any).reason?.message || '';
      if (message.includes('Failed to fetch') || message.includes('NetworkError')) {
        console.error('🌐 Global Network Error Detected:', message);
        setIsNetworkError(true);
      }
    };

    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleError);
    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleError);
    };
  }, []);

  // WEBTONATIVE BACK BUTTON SYNC: Handle hardware back button behavior
  useEffect(() => {
    const handleBack = () => {
      // 1. If logout confirmation is visible, we let the popstate listener handle it
      // by calling history.back(), or we can handle it directly.
      // Since we added a popstate listener for showLogoutConfirm, calling back() is enough.
      
      // 2. If user is NOT logged in (Login Page), close the app
      if (!auth.user) {
        if ((window as any).webToNative?.closeApp) {
          (window as any).webToNative.closeApp();
        } else {
          console.warn("WebToNative bridge not found. App closure simulated.");
        }
        return;
      }

      // 3. If logged in, navigate back in history
      // This will trigger popstate listeners in sub-components (like BranchManagerDashboard tabs)
      // or the logout modal listener we just added.
      window.history.back();
    };

    // Register the hook for WebToNative
    (window as any).onBackPressed = handleBack;

    return () => {
      (window as any).onBackPressed = null;
    };
  }, [auth.user, showLogoutConfirm]);

  const handleCancelPinChange = () => {
    if (previousBranchId) {
      handleSwitchBranch(previousBranchId);
    } else {
      handleLogout();
    }
  };

  // Safe Logout Trigger: Prevents ghost clicks from 'Authorize' button tap-through
  const triggerLogoutConfirm = (e: React.MouseEvent) => {
    setShowLogoutConfirm(true);
  };

  const isRelief = useMemo(() => {
    if (!auth.user || auth.user.role === UserRole.SUPERADMIN || auth.user.role === UserRole.PORTAL_USER || !currentBranch) return false;
    const sessionEmpName = currentEmployee?.name || '';
    if (!sessionEmpName) return false;

    const isPrimaryManager = currentBranch.manager?.toUpperCase() === sessionEmpName.toUpperCase();
    const isTempManager = currentBranch.tempManager?.toUpperCase() === sessionEmpName.toUpperCase();

    // A user is only a relief manager if they are NOT the primary manager but ARE the temp manager
    return !isPrimaryManager && isTempManager;
  }, [auth.user, currentBranch, currentEmployee]);

  const identityDisplay = useMemo(() => {
    if (!auth.user) return 'SYSTEM ADMIN';
    if (auth.user.role === UserRole.SUPERADMIN) return `${(auth.user.username || 'ADMIN').toUpperCase()} — ADMIN`;
    if (auth.user.role === UserRole.PORTAL_USER) return `${(auth.user.username || 'PORTAL USER').toUpperCase()} — PORTAL`;
    if (!currentBranch) return 'NODE OPERATOR';
    
    const username = auth.user.username || 'NODE OPERATOR';
    const branchName = currentBranch?.name?.replace(/BRANCH - /i, '') || 'ACTIVE';
    const roleLabel = isRelief ? 'DELEGATE' : 'MANAGER';
    
    return `${username.toUpperCase()} (${roleLabel}) @ ${branchName.toUpperCase()}`;
  }, [auth.user, currentBranch, isRelief]);

  if (!isSupabaseConfigured) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl border border-rose-100 p-8 flex flex-col items-center text-center gap-6">
          <div className="w-16 h-16 bg-rose-50 rounded-full flex items-center justify-center">
            <svg className="w-8 h-8 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-black text-slate-900 uppercase tracking-tight">Configuration Error</h1>
            <p className="text-sm text-slate-500 leading-relaxed">
              Supabase credentials are missing or invalid. Please check your environment variables in the settings.
            </p>
          </div>
          <div className="w-full p-4 bg-slate-50 rounded-xl border border-slate-100 text-left space-y-3">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Required Variables:</p>
            <ul className="space-y-2">
              <li className="flex items-center gap-2 text-[11px] font-mono text-slate-600">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-400"></span>
                VITE_SUPABASE_URL
              </li>
              <li className="flex items-center gap-2 text-[11px] font-mono text-slate-600">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-400"></span>
                VITE_SUPABASE_ANON_KEY
              </li>
            </ul>
          </div>
          <p className="text-[9px] font-medium text-slate-400 uppercase tracking-widest leading-relaxed">
            The application cannot initialize core systems without these credentials.
          </p>
        </div>
      </div>
    );
  }

  if (swUpdateReady) {
    return (
      <SwUpdateBanner onReload={() => window.location.reload()} />
    );
  }

  if (loading) {
    return <SplashScreen />;
  }

  if (!auth.user) {
    const handleLoginAndClearPreview: typeof handleLogin = (...args) => {
      setPreviewBranchId(null);
      handleLogin(...args);
    };
    return <Login onLogin={handleLoginAndClearPreview} branches={branches} employees={employees} onlineUsers={{}} logo={systemLogo} version={systemVersion} appName={dynamicAppName} connectionError={error} systemLatest={systemLatest} apkUrl={apkUrl} />;
  }

  if (auth.user.role === UserRole.BRANCH_MANAGER) {
    if (!currentBranch || (auth.user.employeeId && !currentEmployee)) {
      const isReliefManager = auth.user.role === UserRole.BRANCH_MANAGER && employees.length > 0 && !currentEmployee;
      
      return (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-md flex items-center justify-center p-5 z-[9999]">
          <div className="bg-slate-900 border border-white/10 rounded-3xl shadow-2xl w-full max-w-sm p-7 space-y-6 text-center relative overflow-hidden">
            {/* Ambient glow */}
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-24 bg-emerald-500/10 blur-3xl rounded-full pointer-events-none" />

            {/* Icon */}
            <div className="relative inline-block">
              <div className="absolute -inset-3 bg-emerald-500/15 rounded-full blur-xl animate-pulse" />
              <div className="w-16 h-16 bg-slate-800 rounded-2xl flex items-center justify-center text-3xl shadow-xl border border-white/10 relative">
                {loading ? '🔐' : error ? '⚠️' : '👤'}
              </div>
            </div>

            {/* Title */}
            <div className="space-y-1.5">
              <h2 className="text-lg font-black text-white uppercase tracking-tight leading-none">
                {loading ? 'Syncing Identity...' : error ? 'Connection Failed' : 'Identity Verification'}
              </h2>
              <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-widest leading-relaxed">
                {loading ? 'Establishing encrypted link' : error ? 'The secure channel was interrupted' : 'Validating credentials against branch node'}
              </p>
            </div>

            {/* Status card */}
            <div className="bg-white/5 border border-white/8 rounded-2xl p-4 space-y-4 text-left">
              <div className="space-y-2">
                <div className="flex justify-between items-center text-[9px] font-black uppercase tracking-widest">
                  <span className="text-slate-400">Registry Status</span>
                  <span className={loading ? 'text-emerald-400 animate-pulse' : error ? 'text-rose-400' : 'text-emerald-400'}>
                    {loading ? 'Synchronizing...' : error ? 'Offline' : 'Online'}
                  </span>
                </div>
                <div className="h-1 w-full bg-white/5 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full transition-all duration-1000 ${error ? 'bg-rose-500 w-full' : loading ? 'bg-emerald-500 w-2/3 animate-pulse' : 'bg-emerald-500 w-full'}`} />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-2.5 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${branches.length > 0 ? 'bg-emerald-500' : 'bg-slate-700'}`} />
                  Branch Registry: {branches.length > 0 ? 'Loaded' : 'Waiting...'}
                </div>
                <div className="flex items-center gap-2.5 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${employees.length > 0 ? 'bg-emerald-500' : 'bg-slate-700'}`} />
                  Personnel Data: {employees.length > 0 ? 'Loaded' : 'Waiting...'}
                </div>
                {isReliefManager && (
                  <div className="mt-2 p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-xl">
                    <p className="text-[9px] font-bold text-amber-400 uppercase tracking-widest leading-relaxed">
                      Relief Manager Detected — Home branch profile being mapped.
                    </p>
                  </div>
                )}
                {error && (
                  <div className="mt-2 p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-xl">
                    <p className="text-[9px] font-bold text-rose-400 uppercase tracking-widest leading-relaxed">
                      {error instanceof Error ? error.message : 'Unknown connection error'}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-col gap-2">
              <button
                onClick={() => refreshDatabase?.(true)}
                disabled={loading}
                className="w-full py-3.5 bg-white text-slate-950 font-black text-[11px] uppercase tracking-widest rounded-2xl shadow-lg hover:bg-emerald-400 transition-all active:scale-[0.98] disabled:opacity-40 disabled:grayscale"
              >
                {loading ? 'Syncing...' : 'Retry Sync'}
              </button>
              <button
                onClick={handleLogout}
                className="w-full py-2.5 text-[10px] font-bold text-slate-500 uppercase tracking-widest hover:text-slate-300 transition-colors"
              >
                Logout
              </button>
            </div>
          </div>
        </div>
      );
    }
    if (!currentBranch.isPinChanged || (currentEmployee && (!currentEmployee.hasPinSet || (currentEmployee.requestReset && currentEmployee.resetApproved)))) {
      return <ProfileSetup branch={currentBranch} employee={identifiedEmployee || undefined} providedPin={auth.user.loginPin} onSetupComplete={refreshDatabase as any} onRefresh={refreshDatabase} onCancel={handleCancelPinChange} />;
    }

    if (currentEmployee?.requestReset && !currentEmployee?.resetApproved) {
      return (
        <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-[48px] p-10 text-center space-y-6">
            <div className="w-20 h-20 bg-amber-100 rounded-3xl flex items-center justify-center text-3xl mx-auto">⏳</div>
            <h2 className="text-2xl font-black text-slate-900 uppercase tracking-tighter">Reset Pending</h2>
            <p className="text-slate-500 text-[11px] font-bold uppercase tracking-widest leading-relaxed">
              Your password reset request has been transmitted to the Superadmin. Please wait for approval before continuing.
            </p>
            <button onClick={handleLogout} className="w-full py-4 bg-slate-100 text-slate-500 font-black text-[10px] uppercase tracking-widest rounded-2xl hover:bg-slate-200 transition-all">
              Logout
            </button>
          </div>
        </div>
      );
    }
  }

  return (
      <div className="min-h-screen w-full flex flex-col bg-slate-50 overflow-x-clip">
        <GlobalLoadingOverlay isVisible={globalSync} />


        {/* Gmail Prompt — non-portal, non-superadmin users without a registered email */}
        {!gmailPromptDismissed && currentEmployee && !currentEmployee.details?.gmail &&
          auth.user?.role !== UserRole.PORTAL_USER && auth.user?.role !== UserRole.SUPERADMIN && (
          <GmailPromptModal
            employee={currentEmployee}
            required={auth.user?.role === UserRole.BRANCH_MANAGER && !isRelief}
            onSaved={() => { setGmailPromptDismissed(true); refreshDatabase(); }}
            onSkip={() => setGmailPromptDismissed(true)}
          />
        )}

        {isNetworkError && (
          <div className="fixed inset-0 z-[10000] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="max-w-2xl w-full animate-in zoom-in-95 duration-300">
              <div className="bg-white rounded-3xl shadow-2xl overflow-hidden">
                <div className="bg-rose-600 p-6 text-white flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-white/20 rounded-xl flex items-center justify-center">
                      <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                      </svg>
                    </div>
                    <div>
                      <h2 className="text-lg font-black uppercase tracking-tight">Connection Interrupted</h2>
                      <p className="text-[10px] font-bold text-rose-100 uppercase tracking-widest">Network request failed</p>
                    </div>
                  </div>
                  <button 
                    onClick={() => setIsNetworkError(false)}
                    className="p-2 hover:bg-white/10 rounded-full transition-colors"
                  >
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <div className="p-6">
                  <p className="text-sm text-slate-600 mb-6 leading-relaxed">
                    The application encountered a network error while communicating with the server. This usually happens due to an unstable internet connection or a firewall blocking the service.
                  </p>
                  <NetworkDiagnostic />
                  <div className="mt-8 flex flex-col sm:flex-row gap-3">
                    <button 
                      onClick={() => window.location.reload()}
                      className="flex-1 bg-slate-900 text-white font-black py-4 rounded-2xl text-[11px] uppercase tracking-widest shadow-lg active:scale-95 transition-all"
                    >
                      Reload Application
                    </button>
                    <button 
                      onClick={() => setIsNetworkError(false)}
                      className="flex-1 bg-slate-100 text-slate-600 font-black py-4 rounded-2xl text-[11px] uppercase tracking-widest hover:bg-slate-200 transition-all"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Force-update gate for already-logged-in users */}
        {!systemLatest && <UpdatePopup apkUrl={apkUrl} />}

        {showLogoutConfirm && (
          <div className={UI_THEME.layout.modalWrapper}>
            <div className={`w-full max-w-xs bg-white shadow-2xl animate-in zoom-in-95 duration-200 ${UI_THEME.radius.modal} overflow-hidden`}>

              {/* Dark header */}
              <div className="relative bg-slate-900 px-8 pt-8 pb-12 overflow-hidden text-center">
                <div className="absolute -top-8 -right-8 w-32 h-32 rounded-full bg-rose-500/10 pointer-events-none" />
                <div className="absolute -bottom-8 -left-6 w-24 h-24 rounded-full bg-slate-800 pointer-events-none" />
                <div className="relative z-10">
                  <div className="w-14 h-14 mx-auto mb-4 bg-rose-500/15 border border-rose-500/25 rounded-2xl flex items-center justify-center">
                    <svg className="w-7 h-7 text-rose-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
                  </div>
                  <h4 className="text-xl font-black text-white uppercase tracking-tighter">Exit Terminal?</h4>
                  <p className="text-[9px] font-bold text-slate-500 uppercase tracking-widest mt-1.5">{identityDisplay}</p>
                </div>
              </div>

              {/* Action area */}
              <div className="bg-white px-6 py-5 flex gap-3">
                <button
                  onClick={() => window.history.back()}
                  className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-slate-200 transition-all active:scale-95"
                >
                  Cancel
                </button>
                <button
                  onClick={handleLogout}
                  className="flex-1 py-3 bg-rose-600 text-white rounded-xl font-black text-[10px] uppercase tracking-widest hover:bg-rose-700 transition-all active:scale-95 shadow-md"
                >
                  Logout
                </button>
              </div>
            </div>
          </div>
        )}

        <header className="sticky top-0 left-0 right-0 z-[1001] no-print w-full bg-white border-b border-slate-100 shadow-sm">
          <div className={`${UI_THEME.layout.maxContent} px-6 sm:px-10 lg:px-12 py-3 sm:py-4 flex items-center justify-between gap-3`}>
            {/* Left: logo + name */}
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <img src={systemLogo || '/icon.png'} alt="Logo" className="w-8 h-8 sm:w-9 sm:h-9 object-contain rounded-xl shrink-0" decoding="async" loading="eager" />
              <div className="min-w-0 flex-1">
                <h1 className="font-black text-sm sm:text-base tracking-tight text-slate-900 truncate leading-none">{dynamicAppName}</h1>
                <p className="text-xs font-medium text-slate-400 truncate mt-0.5 leading-none">{identityDisplay}</p>
              </div>
            </div>

            {/* Right: preview + theme toggle + logout */}
            <div className="flex items-center gap-2 shrink-0">
              {auth.user?.role === UserRole.SUPERADMIN && (
                <div className="relative">
                  <button
                    onClick={() => setShowBranchPicker(v => !v)}
                    className={`w-9 h-9 flex items-center justify-center rounded-xl active:scale-95 transition-all relative ${previewBranchId ? 'bg-indigo-600 text-white shadow-md shadow-indigo-500/30' : 'bg-slate-100 text-indigo-500 hover:bg-indigo-50 dark:bg-slate-800 dark:text-indigo-400 dark:border dark:border-slate-600 dark:hover:bg-slate-700'}`}
                    title="View as Branch"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </svg>
                    {previewBranchId && (
                      <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-emerald-400 rounded-full border-2 border-white" />
                    )}
                  </button>
                  {showBranchPicker && (
                    <>
                      <div className="fixed inset-0 z-[9998]" onClick={() => setShowBranchPicker(false)} />
                      <div className="absolute right-0 top-full mt-1.5 w-56 bg-white rounded-2xl border border-slate-200 shadow-xl z-[9999] overflow-hidden dark:bg-slate-800 dark:border-slate-700">
                        <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-700">
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">View as Branch</p>
                        </div>
                        <div className="max-h-64 overflow-y-auto py-1">
                          {branches.filter(b => b.isActive !== false).map(b => (
                            <button
                              key={b.id}
                              onClick={() => { setPreviewBranchId(b.id); setShowBranchPicker(false); }}
                              className="w-full text-left px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors flex items-center gap-2.5"
                            >
                              <div className="w-6 h-6 rounded-lg bg-indigo-50 dark:bg-indigo-900/40 flex items-center justify-center shrink-0">
                                <span className="text-[10px] font-black text-indigo-600 dark:text-indigo-400">{b.name.charAt(0)}</span>
                              </div>
                              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{b.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
              <button
                onClick={toggleTheme}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 active:scale-95 transition-all dark:bg-slate-800 dark:text-slate-400 dark:border dark:border-slate-600 dark:hover:bg-slate-700"
                title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                onClick={triggerLogoutConfirm}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-slate-100 text-slate-500 hover:bg-rose-50 hover:text-rose-600 active:scale-95 transition-all dark:bg-slate-800 dark:text-slate-400 dark:border dark:border-slate-600 dark:hover:bg-slate-700 dark:hover:text-rose-400"
                title="Logout"
              >
                <Power className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>
        <OfflineBanner isOffline={isOffline} />

        {hasNewVersion && (
          <div className="fixed top-0 left-0 right-0 z-[99999] bg-emerald-600 text-white text-center text-xs font-black uppercase tracking-widest py-3 flex items-center justify-center gap-3 shadow-lg no-print">
            <span>New version available</span>
            <button
              onClick={() => window.location.reload()}
              className="bg-white text-emerald-700 font-black text-xs uppercase tracking-widest px-3 py-1 rounded-lg active:scale-95 transition-all"
            >
              Reload
            </button>
          </div>
        )}

        <main className="flex-1 w-full flex flex-col relative">
          <Suspense fallback={<div className="flex-1 flex items-center justify-center min-h-screen"><div className="w-10 h-10 border-4 border-emerald-600/20 border-t-emerald-600 rounded-full animate-spin"></div></div>}>
            {(auth.user?.role === UserRole.SUPERADMIN || auth.user?.role === UserRole.PORTAL_USER) && previewBranchId ? (() => {
              const previewBranch = branches.find(b => b.id === previewBranchId);
              if (!previewBranch || !auth.user) return null;
              const previewUser = { ...auth.user, role: UserRole.BRANCH_MANAGER, branchId: previewBranchId };
              return (
                <>
                  {/* Preview mode banner */}
                  <div className="sticky top-14 sm:top-[4.5rem] z-[999] bg-indigo-600 text-white no-print">
                    <div className={`${UI_THEME.layout.maxContent} px-6 sm:px-10 lg:px-12 py-2 flex items-center justify-between gap-3`}>
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                        </svg>
                        <div className="min-w-0">
                          <p className="text-xs font-black uppercase tracking-wide leading-none">Previewing as Manager</p>
                          <p className="text-xs font-semibold text-indigo-200 truncate leading-snug">{previewBranch.name}</p>
                        </div>
                      </div>
                      <button
                        onClick={() => setPreviewBranchId(null)}
                        className="shrink-0 text-xs font-black uppercase tracking-wide bg-white/20 hover:bg-white/30 px-3 py-1 rounded-full transition-colors active:scale-95"
                      >
                        Exit Preview
                      </button>
                    </div>
                  </div>
                  <BranchManagerDashboard key={previewBranchId} user={previewUser as any} branch={previewBranch} isRelief={false} branches={branches} transactions={previewTransactions} expenses={expenses} attendance={previewAttendance} employees={previewEmployees} salesReports={salesReports} salesReportsLoading={salesReportsLoading} vaultTransactions={vaultTransactions} auditLogs={auditLogs} autoRefreshTime={autoRefreshTime} isPaymongoEnabled={isPaymongoEnabled} branchVault={previewBranchVault} requests={requests} complaints={employeeComplaints} onRefresh={refreshDatabase} onSyncStatusChange={setGlobalSync} loading={loading} isPreview={true} excludedBranches={excludedBranches} />
                </>
              );
            })() : (auth.user?.role === UserRole.SUPERADMIN || auth.user?.role === UserRole.PORTAL_USER) ? (
                <SuperAdminDashboard user={auth.user!} branches={branches} transactions={transactions} expenses={expenses} employees={employees} attendance={attendance} auditLogs={auditLogs} requests={requests} complaints={employeeComplaints} onlineUsers={{}} salesReports={salesReports} salesReportsLoading={salesReportsLoading} vaultTransactions={vaultTransactions} onRefresh={refreshDatabase} onSyncStatusChange={setGlobalSync} fetchSystemConfig={fetchSystemConfig} permissions={auth.user.role === UserRole.PORTAL_USER ? (auth.user.permissions ?? { tabs: {} }) : undefined} onPreviewBranch={setPreviewBranchId} excludedBranches={excludedBranches} />
            ) : (
                auth.user && currentBranch && <BranchManagerDashboard user={auth.user} branch={currentBranch} isRelief={isRelief} branches={branches} transactions={transactions} expenses={expenses} attendance={attendance} employees={employees} salesReports={salesReports} salesReportsLoading={salesReportsLoading} vaultTransactions={vaultTransactions} auditLogs={auditLogs} autoRefreshTime={autoRefreshTime} isPaymongoEnabled={isPaymongoEnabled} branchVault={branchVault} requests={requests} complaints={employeeComplaints} onRefresh={refreshDatabase} onSwitchBranch={handleSwitchBranch} onSyncStatusChange={setGlobalSync} loading={loading} dataLoading={dataLoading} excludedBranches={excludedBranches} />
            )}
          </Suspense>
        </main>
      </div>
  );
};

export default App;