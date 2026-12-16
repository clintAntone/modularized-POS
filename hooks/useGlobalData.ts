import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Branch, BranchVault, Transaction, Expense, Employee, SalesReport, AuditLog, Attendance, AuthState, UserRole, EmployeeComplaint } from '../types';
import { APP_NAME } from '../constants';
import { DB_TABLES, DB_COLUMNS } from '../constants/db_schema';
import { supabase } from '../lib/supabase';
import { playSound } from '../lib/audio';
import { getTrueDate } from '../lib/time';
import { normalizeDateStr } from '../src/utils/reportUtils';
import { withOfflineCache, putOne, putBatch, getAll, setLastSync, STORES } from '../lib/offlineDb';

const OFFLINE_QUEUE_KEY = 'hilot_core_pending_sync_v1';


// Explicit column lists — avoids over-fetching with select('*')
const COLS = {
    branches: [
        DB_COLUMNS.ID, DB_COLUMNS.NAME, DB_COLUMNS.PIN, DB_COLUMNS.IS_PIN_CHANGED,
        DB_COLUMNS.IS_ENABLED, DB_COLUMNS.IS_OPEN, DB_COLUMNS.IS_OPEN_DATE,
        DB_COLUMNS.MANAGER, DB_COLUMNS.TEMP_MANAGER, DB_COLUMNS.SERVICES,
        DB_COLUMNS.WEEKLY_CUTOFF, DB_COLUMNS.CYCLE_START_DATE, DB_COLUMNS.DAILY_PROVISION_AMOUNT,
        DB_COLUMNS.OPENING_TIME, DB_COLUMNS.CLOSING_TIME,
        DB_COLUMNS.ADDRESS, DB_COLUMNS.PIN_LOCATION,
        DB_COLUMNS.SHIFT2_OPENING_TIME, DB_COLUMNS.SHIFT2_CLOSING_TIME,
        DB_COLUMNS.CONTACT_NUMBER,
        DB_COLUMNS.OWNERS, DB_COLUMNS.OWNERS_HISTORY, DB_COLUMNS.GROUP_LEVY, DB_COLUMNS.RANKING_BOOST, DB_COLUMNS.REFRESH_SIGNAL, DB_COLUMNS.VAULT_ENABLED, DB_COLUMNS.COOP_OWNED, DB_COLUMNS.CUTOFF_HISTORY, DB_COLUMNS.DISCOUNT_PERCENTAGE,
    ].join(','),
    employees: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.NAME, DB_COLUMNS.FIRST_NAME,
        DB_COLUMNS.MIDDLE_NAME, DB_COLUMNS.LAST_NAME, DB_COLUMNS.USERNAME, DB_COLUMNS.LOGIN_PIN,
        DB_COLUMNS.REQUEST_RESET, DB_COLUMNS.ROLE, DB_COLUMNS.ALLOWANCE, DB_COLUMNS.IS_ACTIVE,
        DB_COLUMNS.PROFILE, DB_COLUMNS.BRANCH_ALLOWANCES, DB_COLUMNS.TIMESTAMP, DB_COLUMNS.CREATED_AT,
        DB_COLUMNS.DETAILS,
        DB_COLUMNS.ON_LEAVE, DB_COLUMNS.LEAVE_TYPE, DB_COLUMNS.LEAVE_START_DATE, DB_COLUMNS.LEAVE_END_DATE,
    ].join(','),
    transactions: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.TIMESTAMP,
        DB_COLUMNS.CLIENT_NAME, DB_COLUMNS.THERAPIST_NAME, DB_COLUMNS.THERAPIST_ID,
        DB_COLUMNS.BONESETTER_NAME, DB_COLUMNS.BONESETTER_ID,
        DB_COLUMNS.SERVICE_ID, DB_COLUMNS.SERVICE_NAME, DB_COLUMNS.BASE_PRICE,
        DB_COLUMNS.DISCOUNT, DB_COLUMNS.VOUCHER_VALUE,
        DB_COLUMNS.PRIMARY_COMMISSION, DB_COLUMNS.SECONDARY_COMMISSION,
        DB_COLUMNS.TOTAL, DB_COLUMNS.PAYMENT_METHOD, DB_COLUMNS.PAYMENT_STATUS,
        DB_COLUMNS.PAYMONGO_LINK_ID, DB_COLUMNS.NOTE,
    ].join(','),
    expenses: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.TIMESTAMP,
        DB_COLUMNS.NAME, DB_COLUMNS.AMOUNT, DB_COLUMNS.CATEGORY, DB_COLUMNS.RECEIPT_IMAGE,
    ].join(','),
    // salesReports columns are role-dependent — built dynamically in the query below
    salesReportsBranchManager: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.REPORT_DATE, DB_COLUMNS.SUBMITTED_AT,
        DB_COLUMNS.GROSS_SALES, DB_COLUMNS.TOTAL_STAFF_PAY, DB_COLUMNS.TOTAL_EXPENSES,
        DB_COLUMNS.TOTAL_VAULT_PROVISION, DB_COLUMNS.NET_ROI,
        DB_COLUMNS.BACKFILLED,
    ].join(','),
    // session_data, staff_breakdown and vault_data are lazy-loaded per-tab via
    // useReportStaffBreakdown / useReportVaultData to avoid fetching
    // large JSON blobs for all 4,500+ reports on every login.
    // session_count is a DB generated column (jsonb_array_length of session_data).
    salesReportsSuperAdmin: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.REPORT_DATE, DB_COLUMNS.SUBMITTED_AT,
        DB_COLUMNS.GROSS_SALES, DB_COLUMNS.TOTAL_STAFF_PAY, DB_COLUMNS.TOTAL_EXPENSES,
        DB_COLUMNS.TOTAL_VAULT_PROVISION, DB_COLUMNS.NET_ROI,
        DB_COLUMNS.BACKFILLED,
        DB_COLUMNS.SESSION_COUNT, DB_COLUMNS.EXPENSE_DATA,
    ].join(','),
    vaultTransactions: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.REPORT_ID, DB_COLUMNS.TYPE,
        DB_COLUMNS.AMOUNT, DB_COLUMNS.NAME, DB_COLUMNS.TIMESTAMP,
        DB_COLUMNS.PERFORMED_BY, DB_COLUMNS.RECEIPT_IMAGE, DB_COLUMNS.CREATED_AT,
    ].join(','),
    auditLogs: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.TIMESTAMP,
        DB_COLUMNS.ACTIVITY_TYPE, DB_COLUMNS.ENTITY_TYPE, DB_COLUMNS.ENTITY_ID,
        DB_COLUMNS.DESCRIPTION, DB_COLUMNS.AMOUNT, DB_COLUMNS.PERFORMER_NAME,
    ].join(','),
    attendance: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.EMPLOYEE_ID,
        DB_COLUMNS.STAFF_NAME, DB_COLUMNS.DATE, DB_COLUMNS.CLOCK_IN, DB_COLUMNS.CLOCK_OUT,
        DB_COLUMNS.CLOCK_IN_METHOD, DB_COLUMNS.CLOCK_IN_PHOTO_URL, DB_COLUMNS.STATUS, DB_COLUMNS.LATE_DEDUCTION, DB_COLUMNS.OT_PAY,
        DB_COLUMNS.CASH_ADVANCE, DB_COLUMNS.IS_HALF_DAY, DB_COLUMNS.CREATED_AT, DB_COLUMNS.SHIFT,
    ].join(','),
    requests: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.TIMESTAMP,
        DB_COLUMNS.TYPE, DB_COLUMNS.STATUS, DB_COLUMNS.DATA,
        DB_COLUMNS.REQUESTER_ID, DB_COLUMNS.REQUESTER_NAME,
        DB_COLUMNS.REVIEWED_BY, DB_COLUMNS.REVIEW_NOTE, DB_COLUMNS.UPDATED_AT,
    ].join(','),
    branchVault: [
        DB_COLUMNS.BRANCH_ID, DB_COLUMNS.VAULT_TARGET, DB_COLUMNS.VAULT_BALANCE,
        DB_COLUMNS.VAULT_INITIAL_BALANCE, DB_COLUMNS.VAULT_LAST_DEPOSITED_DATE, DB_COLUMNS.VAULT_START_DATE,
    ].join(','),
    employeeComplaints: [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.EMPLOYEE_ID, DB_COLUMNS.EMPLOYEE_NAME,
        DB_COLUMNS.REPORT_TYPE, DB_COLUMNS.INCIDENT_DATE, DB_COLUMNS.DESCRIPTION,
        DB_COLUMNS.FILED_BY_ID, DB_COLUMNS.FILED_BY_NAME, DB_COLUMNS.FILED_AT,
        DB_COLUMNS.STATUS, DB_COLUMNS.ACTION_TAKEN, DB_COLUMNS.JUDGMENT, DB_COLUMNS.RESOLUTION,
        DB_COLUMNS.REVIEWED_BY, DB_COLUMNS.REVIEWED_AT,
    ].join(','),
};

export const useGlobalData = (auth: AuthState) => {
    const queryClient = useQueryClient();
    const [systemLogo, setSystemLogo] = useState<string | null>(() => localStorage.getItem('hilot_cached_logo'));
    const [systemVersion, setSystemVersion] = useState<string | null>(null);
    const [dynamicAppName, setDynamicAppName] = useState<string>(APP_NAME);
    const [autoRefreshTime, setAutoRefreshTime] = useState<string>('00:00');
    const [fontFamily, setFontFamily] = useState<string>('Outfit');
    const [isPaymongoEnabled, setIsPaymongoEnabled] = useState<boolean>(false);
    const [systemLatest, setSystemLatest] = useState<boolean>(true);
    const [apkUrl, setApkUrl] = useState<string | null>(null);
    const [globalSync, setGlobalSync] = useState(false);
    const [connStatus, setConnStatus] = useState<'connecting' | 'connected' | 'error' | 'offline'>('connecting');
    const [pendingSyncCount, setPendingSyncCount] = useState(0);
    const [forceLogoutRegistry, setForceLogoutRegistry] = useState<Record<string, number>>({});
    const [displayChanges, setDisplayChanges] = useState(false);
    const [faceIdDisabledBranches, setFaceIdDisabledBranches] = useState<string[]>([]);
    const [excludedBranches, setExcludedBranches] = useState<string[]>([]);
    // Heavy queries (transactions, expenses, etc.) are deferred until branches+employees finish
    // loading to avoid a network congestion spike on login.
    const [deferredEnabled, setDeferredEnabled] = useState(false);
    // Sales reports are the heaviest query (paginated, thousands of rows). Delay them 1.5s
    // after the POS-critical data (transactions, expenses, attendance) has started loading,
    // so the POS tab is interactive before the Reports tab data arrives.
    const [historyEnabled, setHistoryEnabled] = useState(false);
    // Non-critical background queries (audit logs, complaints) — fired 4s after deferred phase
    // so they don't compete with POS-critical bandwidth at startup.
    const [slowEnabled, setSlowEnabled] = useState(false);

    // Guard against double-invoke of fetchSystemConfig (React StrictMode + refreshDatabase no-key path)
    const configFetchInFlight = useRef(false);

    const isSyncingQueue = useRef(false);

    // OFFLINE SYNC ENGINE
    const flushOfflineQueue = useCallback(async () => {
        if (isSyncingQueue.current || !navigator.onLine) {
            const saved = localStorage.getItem(OFFLINE_QUEUE_KEY);
            if (saved) {
                try { setPendingSyncCount(JSON.parse(saved).length); } catch { setPendingSyncCount(0); }
            } else {
                setPendingSyncCount(0);
            }
            return;
        }

        const saved = localStorage.getItem(OFFLINE_QUEUE_KEY);
        if (!saved) {
            setPendingSyncCount(0);
            return;
        }

        try {
            const queue: { table: string; data: any; audit?: any; conflictKey?: string; isNew?: boolean }[] = JSON.parse(saved);
            if (queue.length === 0) {
                setPendingSyncCount(0);
                return;
            }

            isSyncingQueue.current = true;

            const remainingQueue = [...queue];
            const processedIndices: number[] = [];

            for (let i = 0; i < remainingQueue.length; i++) {
                const item = remainingQueue[i];
                try {
                    // Branch-scoped validation: non-superadmin users may only sync
                    // items that belong to their own branch. Drop anything that doesn't match.
                    const userBranchId = auth.user?.branchId;
                    const itemBranchId = item.data?.[DB_COLUMNS.BRANCH_ID];
                    if (
                        auth.user?.role !== UserRole.SUPERADMIN &&
                        userBranchId &&
                        itemBranchId &&
                        itemBranchId !== userBranchId
                    ) {
                        console.warn('[offlineQueue] Dropped item — branchId mismatch:', item.table, itemBranchId);
                        processedIndices.push(i);
                        continue;
                    }

                    const conflictTarget = item.conflictKey ?? (item.table === DB_TABLES.SYSTEM_CONFIG ? 'key' : 'id');

                    // Skip if the record was deleted server-side while we were offline —
                    // BUT only for update-style items (isNew: false), not for new inserts.
                    // New records (isNew: true or unset for backwards compat) always proceed.
                    // This prevents accidentally dropping offline clock-ins and other new records.
                    const itemId = item.data?.[conflictTarget];
                    const isNewRecord = item.isNew === true;
                    if (!isNewRecord && itemId && item.table !== DB_TABLES.SYSTEM_CONFIG && item.table !== DB_TABLES.BRANCH_VAULTS) {
                        const { data: existing } = await supabase
                            .from(item.table)
                            .select(conflictTarget)
                            .eq(conflictTarget, itemId)
                            .maybeSingle();
                        // If the record no longer exists (was deleted), drop this queue item silently
                        if (existing === null) {
                            console.warn('[offlineQueue] Dropping item — record deleted server-side:', item.table, itemId);
                            processedIndices.push(i);
                            continue;
                        }
                    }

                    const { error } = await supabase.from(item.table).upsert(item.data, { onConflict: conflictTarget });

                    if (!error) {
                        if (item.audit) await supabase.from(DB_TABLES.AUDIT_LOGS).insert(item.audit);
                        processedIndices.push(i);
                    }
                } catch (e) {
                    console.error("Sync partial failure for item", i, e);
                }
            }

            const newQueue = remainingQueue.filter((_, idx) => !processedIndices.includes(idx));
            if (newQueue.length === 0) {
                localStorage.removeItem(OFFLINE_QUEUE_KEY);
                setPendingSyncCount(0);
                playSound('success');
            } else {
                localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(newQueue));
                setPendingSyncCount(newQueue.length);
            }
        } catch (err) {
            console.error("Critical Sync Engine Failure:", err);
        } finally {
            isSyncingQueue.current = false;
        }
    }, []);

    const mapDbBranch = (db: any): Branch => {
        let services = [];
        try {
            services = typeof db[DB_COLUMNS.SERVICES] === 'string' 
                ? JSON.parse(db[DB_COLUMNS.SERVICES]) 
                : (db[DB_COLUMNS.SERVICES] || []);
            if (!Array.isArray(services)) services = [];
        } catch (e) {
            console.error("Failed to parse services for branch", db[DB_COLUMNS.ID], e);
            services = [];
        }

        return {
            id: db[DB_COLUMNS.ID],
            name: db[DB_COLUMNS.NAME],
            pin: db[DB_COLUMNS.PIN] || '',
            isPinChanged: Boolean(db[DB_COLUMNS.IS_PIN_CHANGED]),
            isEnabled: Boolean(db[DB_COLUMNS.IS_ENABLED]),
            isOpen: Boolean(db[DB_COLUMNS.IS_OPEN]),
            isOpenDate: db[DB_COLUMNS.IS_OPEN_DATE] ?? '',
            manager: db[DB_COLUMNS.MANAGER] || '',
            tempManager: db[DB_COLUMNS.TEMP_MANAGER] || '',
            services,
            weeklyCutoff: Number(db[DB_COLUMNS.WEEKLY_CUTOFF] ?? 0),
            cycleStartDate: db[DB_COLUMNS.CYCLE_START_DATE] ?? '',
            dailyProvisionAmount: Number(db[DB_COLUMNS.DAILY_PROVISION_AMOUNT] ?? 800),
            openingTime: db[DB_COLUMNS.OPENING_TIME] ?? '09:00',
            address: db[DB_COLUMNS.ADDRESS] ?? undefined,
            pinLocation: db[DB_COLUMNS.PIN_LOCATION] ?? undefined,
            closingTime: db[DB_COLUMNS.CLOSING_TIME] ?? '22:00',
            shift2OpeningTime: db[DB_COLUMNS.SHIFT2_OPENING_TIME] || undefined,
            shift2ClosingTime: db[DB_COLUMNS.SHIFT2_CLOSING_TIME] || undefined,
            contactNumber: db[DB_COLUMNS.CONTACT_NUMBER] || undefined,
            owners: typeof db[DB_COLUMNS.OWNERS] === 'string'
                ? JSON.parse(db[DB_COLUMNS.OWNERS])
                : (db[DB_COLUMNS.OWNERS] || []),
            groupLevy: (() => {
                const raw = db[DB_COLUMNS.GROUP_LEVY];
                if (!raw) return null;
                try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
            })(),
            rankingBoost: db[DB_COLUMNS.RANKING_BOOST] != null ? Number(db[DB_COLUMNS.RANKING_BOOST]) : null,
            refreshSignal: db[DB_COLUMNS.REFRESH_SIGNAL] ? Number(db[DB_COLUMNS.REFRESH_SIGNAL]) : null,
            vaultEnabled: Boolean(db[DB_COLUMNS.VAULT_ENABLED]),
            coopOwned: Boolean(db[DB_COLUMNS.COOP_OWNED]),
            cutoffHistory: (() => {
                const raw = db[DB_COLUMNS.CUTOFF_HISTORY];
                if (!raw) return [];
                try { return typeof raw === 'string' ? JSON.parse(raw) : (Array.isArray(raw) ? raw : []); } catch { return []; }
            })(),
            discountPercentage: db[DB_COLUMNS.DISCOUNT_PERCENTAGE] != null ? Number(db[DB_COLUMNS.DISCOUNT_PERCENTAGE]) : null,
            ownersHistory: (() => {
                const raw = db[DB_COLUMNS.OWNERS_HISTORY];
                if (!raw) return [];
                try { return typeof raw === 'string' ? JSON.parse(raw) : (Array.isArray(raw) ? raw : []); } catch { return []; }
            })(),
        };
    };

    const mapDbEmployee = (db: any): Employee => {
        let branchAllowances = {};
        try {
            branchAllowances = typeof db[DB_COLUMNS.BRANCH_ALLOWANCES] === 'string' 
                ? JSON.parse(db[DB_COLUMNS.BRANCH_ALLOWANCES]) 
                : (db[DB_COLUMNS.BRANCH_ALLOWANCES] || {});
            if (typeof branchAllowances !== 'object' || branchAllowances === null) branchAllowances = {};
        } catch (e) {
            console.warn("branchAllowances is null or invalid for employee", db[DB_COLUMNS.ID], "— defaulting to {}");
            branchAllowances = {};
        }

        return {
            id: db[DB_COLUMNS.ID],
            branchId: db[DB_COLUMNS.BRANCH_ID],
            name: db[DB_COLUMNS.NAME],
            firstName: db[DB_COLUMNS.FIRST_NAME],
            middleName: db[DB_COLUMNS.MIDDLE_NAME],
            lastName: db[DB_COLUMNS.LAST_NAME],
            username: db[DB_COLUMNS.USERNAME],
            // Credentials are not stored in the global cache — only a presence flag is kept.
            // The actual hash is fetched directly at login time via a targeted query.
            hasPinSet: Boolean(db[DB_COLUMNS.LOGIN_PIN]),
            requestReset: Boolean(db[DB_COLUMNS.REQUEST_RESET]),
            role: db[DB_COLUMNS.ROLE],
            allowance: Number(db[DB_COLUMNS.ALLOWANCE] || 0),
            isActive: db[DB_COLUMNS.IS_ACTIVE] !== false,
            profile: db[DB_COLUMNS.PROFILE],
            branchAllowances,
            details: db[DB_COLUMNS.DETAILS] || null,
            faceDescriptors: undefined, // lazy-loaded in FaceTimeInModal on demand
            timestamp: db[DB_COLUMNS.TIMESTAMP] || db[DB_COLUMNS.CREATED_AT],
            ...(() => {
                const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(getTrueDate());
                const dbOnLeave = db[DB_COLUMNS.ON_LEAVE] === true;
                const endDate: string | null = db[DB_COLUMNS.LEAVE_END_DATE] ?? null;
                // Auto-return: if leave_end_date is set and has passed, treat as no longer on leave
                const onLeave = dbOnLeave && (!endDate || endDate >= today);
                return {
                    onLeave,
                    leaveType: db[DB_COLUMNS.LEAVE_TYPE] ?? undefined,
                    leaveStartDate: db[DB_COLUMNS.LEAVE_START_DATE] ?? undefined,
                    leaveEndDate: endDate ?? undefined,
                };
            })(),
        };
    };

    // React Query Queries
    const { data: branches = [], isLoading: branchesLoading, error: branchesError } = useQuery({
        queryKey: ['branches'],
        queryFn: () => withOfflineCache(STORES.BRANCHES, async () => {
            if (!supabase) return [];
            const { data, error } = await supabase.from(DB_TABLES.BRANCHES).select(COLS.branches).order(DB_COLUMNS.NAME, { ascending: true });
            if (error) throw error;
            return data.map(mapDbBranch);
        }),
        enabled: !!supabase && !!auth.user,
        staleTime: 5 * 60 * 1000, // 5 min — branches change rarely; realtime covers live updates
    });

    const { data: rawEmployees = [], isLoading: employeesLoading, error: employeesError } = useQuery({
        queryKey: ['employees', auth.user?.branchId, auth.user?.employeeId],
        queryFn: () => withOfflineCache(STORES.EMPLOYEES, async () => {
            if (!supabase) return [];
            // Fetch all employees to ensure we get those authorized via branch_allowances
            // Filtering is handled client-side in the components
            const { data, error } = await supabase.from(DB_TABLES.EMPLOYEES).select(COLS.employees).order(DB_COLUMNS.NAME, { ascending: true });
            if (error) throw error;
            return data.map(mapDbEmployee);
        }),
        enabled: !!supabase && !!auth.user,
        staleTime: 5 * 60 * 1000
    });

    // Reset deferred flag on logout; enable it once the lightweight core queries settle.
    // Guard: require branches.length > 0 to avoid a race where both loading flags are
    // briefly false before React Query actually starts the fetch (enabled just became true).
    useEffect(() => {
        if (!auth.user) { setDeferredEnabled(false); setHistoryEnabled(false); setSlowEnabled(false); return; }
        if (!branchesLoading && !employeesLoading && branches.length > 0) {
            setDeferredEnabled(true);
            // Delay sales reports (heaviest query) so POS-critical data gets bandwidth first
            const t1 = setTimeout(() => setHistoryEnabled(true), 1500);
            // Audit logs + employee complaints are non-critical — fire last to avoid competing
            const t2 = setTimeout(() => setSlowEnabled(true), 4000);
            return () => { clearTimeout(t1); clearTimeout(t2); };
        }
    }, [auth.user, branchesLoading, employeesLoading, branches.length]);

    const isBranchManager = auth.user?.role === UserRole.BRANCH_MANAGER;

    // Transactions are only fetched for branch managers — they power the POS tab,
    // payroll calculations, and backfill requests, all scoped to a single branch.
    // Superadmins do NOT receive global transactions: fetching all branches × 30 days
    // is wasteful since no superadmin tab needs it at startup. PayrollHub fetches its
    // own branch-scoped transactions on demand when the Payroll tab activates.
    const { data: transactions = [], isLoading: transactionsLoading, error: transactionsError } = useQuery({
        queryKey: ['transactions', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.TRANSACTIONS, async () => {
            if (!supabase || !auth.user?.branchId) return [];
            const lookbackDate = getTrueDate();
            lookbackDate.setDate(lookbackDate.getDate() - 30);
            const lookbackIso = lookbackDate.toISOString();

            const { data, error } = await supabase
                .from(DB_TABLES.TRANSACTIONS)
                .select(COLS.transactions)
                .order(DB_COLUMNS.TIMESTAMP, { ascending: false })
                .gte(DB_COLUMNS.TIMESTAMP, lookbackIso)
                .eq(DB_COLUMNS.BRANCH_ID, auth.user.branchId)
                .limit(2000);
            if (error) throw error;
            return data.map(t => ({
                id: t[DB_COLUMNS.ID], branchId: t[DB_COLUMNS.BRANCH_ID], timestamp: t[DB_COLUMNS.TIMESTAMP],
                clientName: t[DB_COLUMNS.CLIENT_NAME], therapistName: t[DB_COLUMNS.THERAPIST_NAME], therapistId: t[DB_COLUMNS.THERAPIST_ID], bonesetterName: t[DB_COLUMNS.BONESETTER_NAME], bonesetterId: t[DB_COLUMNS.BONESETTER_ID],
                serviceId: t[DB_COLUMNS.SERVICE_ID], serviceName: t[DB_COLUMNS.SERVICE_NAME], basePrice: Number(t[DB_COLUMNS.BASE_PRICE] || 0),
                discount: Number(t[DB_COLUMNS.DISCOUNT] || 0), voucherValue: Number(t[DB_COLUMNS.VOUCHER_VALUE] || 0),
                primaryCommission: Number(t[DB_COLUMNS.PRIMARY_COMMISSION] || 0), secondaryCommission: Number(t[DB_COLUMNS.SECONDARY_COMMISSION] || 0),
                total: Number(t[DB_COLUMNS.TOTAL] || 0),
                paymentMethod: t[DB_COLUMNS.PAYMENT_METHOD],
                paymentStatus: t[DB_COLUMNS.PAYMENT_STATUS],
                paymongoLinkId: t[DB_COLUMNS.PAYMONGO_LINK_ID],
                note: t[DB_COLUMNS.NOTE],
                signatureUrl: undefined
            }));
        }),
        enabled: !!supabase && deferredEnabled && isBranchManager,
        staleTime: 30 * 1000,
        refetchInterval: 30 * 1000, // polling fallback if realtime drops on mobile
    });

    // Expenses are only fetched for branch managers — superadmin hubs (ExpensesHub,
    // PayrollHub) self-fetch per-branch on demand. Fetching all branches × 90 days
    // on login contributes to the HTTP/2 connection burst.
    const { data: expenses = [], isLoading: expensesLoading, error: expensesError } = useQuery({
        queryKey: ['expenses', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.EXPENSES, async () => {
            if (!supabase || !auth.user?.branchId) return [];
            const lookbackDate = getTrueDate();
            lookbackDate.setDate(lookbackDate.getDate() - 90);
            const lookbackIso = lookbackDate.toISOString();

            const { data, error } = await supabase
                .from(DB_TABLES.EXPENSES)
                .select(COLS.expenses)
                .order(DB_COLUMNS.TIMESTAMP, { ascending: false })
                .gte(DB_COLUMNS.TIMESTAMP, lookbackIso)
                .eq(DB_COLUMNS.BRANCH_ID, auth.user.branchId)
                .limit(1000);
            if (error) throw error;
            return data.map(e => ({
                id: e[DB_COLUMNS.ID], branchId: e[DB_COLUMNS.BRANCH_ID], timestamp: e[DB_COLUMNS.TIMESTAMP],
                name: e[DB_COLUMNS.NAME], amount: Number(e[DB_COLUMNS.AMOUNT] || 0), category: e[DB_COLUMNS.CATEGORY], receiptImage: e[DB_COLUMNS.RECEIPT_IMAGE]
            }));
        }),
        enabled: !!supabase && deferredEnabled && isBranchManager,
        staleTime: 30 * 1000,
        refetchInterval: 60 * 1000,
    });

    // Shared mapper for sales_reports rows → SalesReport objects
    const mapSalesReportRow = (r: any): SalesReport => ({
        id: r[DB_COLUMNS.ID], branchId: r[DB_COLUMNS.BRANCH_ID], reportDate: normalizeDateStr(r[DB_COLUMNS.REPORT_DATE]), submittedAt: r[DB_COLUMNS.SUBMITTED_AT],
        grossSales: Number(r[DB_COLUMNS.GROSS_SALES] ?? 0), totalStaffPay: Number(r[DB_COLUMNS.TOTAL_STAFF_PAY] ?? 0),
        totalExpenses: Number(r[DB_COLUMNS.TOTAL_EXPENSES] ?? 0), totalVaultProvision: Number(r[DB_COLUMNS.TOTAL_VAULT_PROVISION] ?? 0),
        netRoi: Number(r[DB_COLUMNS.NET_ROI] ?? 0),
        backfilled: r[DB_COLUMNS.BACKFILLED] === true,
        locked: r[DB_COLUMNS.LOCKED] === true,
        sessionData: [], // not fetched in global load — use drill-down fetch when needed
        sessionCount: Number(r[DB_COLUMNS.SESSION_COUNT] ?? 0),
        staffBreakdown: [], // lazy — use useReportStaffBreakdown() (ReportAuditHub)
        expenseData: typeof r[DB_COLUMNS.EXPENSE_DATA] === 'string' ? JSON.parse(r[DB_COLUMNS.EXPENSE_DATA]) : (r[DB_COLUMNS.EXPENSE_DATA] || []),
        vaultData: [], // lazy — use useReportVaultData() (SalesReportHub, ExpensesHub)
    });

    const toYmd = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    // HOT query — last 10 days (superadmin) or 90 days (branch manager).
    // This unblocks the UI: salesReportsLoading becomes false as soon as this resolves.
    // Today's data is always in this slice so SalesHub renders immediately after.
    const { data: salesReportsHot = [], isLoading: salesReportsHotLoading, error: salesReportsError } = useQuery({
        queryKey: ['salesReportsHot', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.SALES_REPORTS, async () => {
            if (!supabase) return [];
            if (isBranchManager) {
                const lookbackDate = getTrueDate();
                lookbackDate.setDate(lookbackDate.getDate() - 90);
                const { data, error } = await supabase
                    .from(DB_TABLES.SALES_REPORTS)
                    .select(COLS.salesReportsBranchManager)
                    .order(DB_COLUMNS.REPORT_DATE, { ascending: false })
                    .order(DB_COLUMNS.SUBMITTED_AT, { ascending: false })
                    .gte(DB_COLUMNS.REPORT_DATE, toYmd(lookbackDate))
                    .eq(DB_COLUMNS.BRANCH_ID, auth.user!.branchId!)
                    .limit(500);
                if (error) throw error;
                return (data || []).map(mapSalesReportRow);
            }
            // Superadmin: last 10 days split into two 5-day chunks.
            // A single gte(today-10) lte(today) spans 11 days inclusive, which exceeds
            // PostgREST's default max_rows (≈1000) on large networks (100+ branches),
            // causing the oldest day (today-10) to be truncated by ORDER BY DESC + limit.
            // Two 5-day chunks (each ≤600 rows for 100 branches) stay safely under the cap.
            const hotResults = await Promise.all([0, 1].map(i => {
                const end = getTrueDate();
                end.setDate(end.getDate() - i * 5);
                const start = getTrueDate();
                start.setDate(start.getDate() - (i + 1) * 5);
                const q = supabase
                    .from(DB_TABLES.SALES_REPORTS)
                    .select(COLS.salesReportsSuperAdmin)
                    .order(DB_COLUMNS.REPORT_DATE, { ascending: false })
                    .order(DB_COLUMNS.SUBMITTED_AT, { ascending: false })
                    .gte(DB_COLUMNS.REPORT_DATE, toYmd(start))
                    .limit(2000);
                // i=0: include today (lte); i=1: exclude today-5 boundary (lt) to avoid overlap
                return i === 0
                    ? q.lte(DB_COLUMNS.REPORT_DATE, toYmd(end))
                    : q.lt(DB_COLUMNS.REPORT_DATE, toYmd(end));
            }));
            const hotRows: any[] = [];
            for (const { data, error } of hotResults) {
                if (error) throw error;
                if (data) hotRows.push(...data);
            }
            return hotRows.map(mapSalesReportRow);
        }),
        enabled: !!supabase && historyEnabled,
        staleTime: 2 * 60 * 1000,
    });

    // WARM query — superadmin only, 10-30 days ago, loads in background.
    // Does not block the UI. Merged into salesReports once available.
    const { data: salesReportsWarm = [] } = useQuery({
        queryKey: ['salesReportsWarm', auth.user?.branchId],
        queryFn: async () => {
            if (!supabase) return [];
            // Use lt (exclusive) for upper bound so slices don't overlap:
            // hot:      [today-10, today]    (lte today)
            // warm i=1: [today-20, today-10) (lt today-10, excludes the boundary date)
            // warm i=2: [today-30, today-20) (lt today-20, excludes the boundary date)
            const results = await Promise.all([1, 2].map(i => {
                const sliceEnd = getTrueDate();
                sliceEnd.setDate(sliceEnd.getDate() - i * 10);
                const sliceStart = getTrueDate();
                sliceStart.setDate(sliceStart.getDate() - (i + 1) * 10);
                return supabase
                    .from(DB_TABLES.SALES_REPORTS)
                    .select(COLS.salesReportsSuperAdmin)
                    .order(DB_COLUMNS.REPORT_DATE, { ascending: false })
                    .order(DB_COLUMNS.SUBMITTED_AT, { ascending: false })
                    .gte(DB_COLUMNS.REPORT_DATE, toYmd(sliceStart))
                    .lt(DB_COLUMNS.REPORT_DATE, toYmd(sliceEnd))  // exclusive — no overlap with prior slice
                    .limit(2000);
            }));
            const rows: any[] = [];
            for (const { data, error } of results) {
                if (error) throw error;
                if (data) rows.push(...data);
            }
            return rows.map(mapSalesReportRow);
        },
        enabled: !!supabase && historyEnabled && !isBranchManager,
        staleTime: 5 * 60 * 1000,
    });

    // Face descriptors — branch manager only.
    // Covers: own-branch employees, relievers (branchAllowances), and name-matched managers
    // whose employee.branchId may differ from the current branch.
    // Kept separate from the global employees fetch (which omits face_descriptors for speed).
    // Only used by StaffCard to show Register Face vs Clock In button.
    const faceDescriptorIds = useMemo(() => {
        if (!auth.user?.branchId || !isBranchManager || rawEmployees.length === 0) return [];
        const branchId = auth.user.branchId;
        const currentBranch = branches.find(b => b.id === branchId);
        const managerName = currentBranch?.manager?.toUpperCase();
        const tempManagerName = currentBranch?.tempManager?.toUpperCase();
        return rawEmployees
            .filter(e => {
                const isHomeBranch = e.branchId === branchId;
                const isAuthorized = e.branchAllowances && typeof e.branchAllowances === 'object' && branchId in (e.branchAllowances as any);
                const isDesignatedManager = !!managerName && e.name?.toUpperCase() === managerName;
                const isTempManager = !!tempManagerName && e.name?.toUpperCase() === tempManagerName;
                return isHomeBranch || isAuthorized || isDesignatedManager || isTempManager;
            })
            .map(e => e.id);
    }, [rawEmployees, auth.user?.branchId, isBranchManager, branches]);

    const { data: branchFaceData = [] } = useQuery({
        queryKey: ['face_descriptors', auth.user?.branchId, faceDescriptorIds.join(',')],
        queryFn: async () => {
            if (!supabase || faceDescriptorIds.length === 0) return [];
            const { data } = await supabase
                .from(DB_TABLES.EMPLOYEES)
                .select(`${DB_COLUMNS.ID}, ${DB_COLUMNS.FACE_DESCRIPTORS}`)
                .in(DB_COLUMNS.ID, faceDescriptorIds);
            return (data || []) as { id: string; face_descriptors: number[][] | null }[];
        },
        enabled: !!supabase && faceDescriptorIds.length > 0 && isBranchManager,
        staleTime: 5 * 60 * 1000,
    });

    const employees = useMemo(() => {
        if (!isBranchManager || branchFaceData.length === 0) return rawEmployees;
        const faceMap = new Map(branchFaceData.map(r => [r.id, r.face_descriptors as number[][] | null | undefined]));
        return rawEmployees.map(emp =>
            faceMap.has(emp.id) ? { ...emp, faceDescriptors: faceMap.get(emp.id) ?? undefined } : emp
        );
    }, [rawEmployees, branchFaceData, isBranchManager]);

    // Merge hot + warm, deduplicating by id
    const salesReports = useMemo(() => {
        if (salesReportsWarm.length === 0) return salesReportsHot;
        const hotIds = new Set(salesReportsHot.map((r: SalesReport) => r.id));
        return [...salesReportsHot, ...salesReportsWarm.filter((r: SalesReport) => !hotIds.has(r.id))];
    }, [salesReportsHot, salesReportsWarm]);

    // Treat "not yet enabled" (historyEnabled=false) the same as actively loading.
    // Only block on the hot query — warm loads silently in the background.
    const salesReportsLoading = !historyEnabled || salesReportsHotLoading;

    const { data: vaultTransactions = [] } = useQuery({
        queryKey: ['vaultTransactions', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.VAULT_TRANSACTIONS, async () => {
            if (!supabase) return [];
            const vtLookback = getTrueDate();
            // Branch managers get 90 days (needed for RemittanceSection orphan detection).
            // Superadmin gets 30 days — VaultFundHub drills down per-branch on demand.
            vtLookback.setDate(vtLookback.getDate() - (isBranchManager ? 90 : 30));
            const vtLookbackIso = vtLookback.toISOString();
            let query = supabase
                .from(DB_TABLES.VAULT_TRANSACTIONS)
                .select(COLS.vaultTransactions)
                .order(DB_COLUMNS.TIMESTAMP, { ascending: false })
                .gte(DB_COLUMNS.TIMESTAMP, vtLookbackIso)
                .limit(1000);
            if (auth.user?.role === UserRole.BRANCH_MANAGER && auth.user.branchId) {
                query = query.eq(DB_COLUMNS.BRANCH_ID, auth.user.branchId);
            }
            const { data, error } = await query;
            if (error) throw error;
            return (data || []).map((r: any) => ({
                id: r[DB_COLUMNS.ID],
                branchId: r[DB_COLUMNS.BRANCH_ID],
                reportId: r[DB_COLUMNS.REPORT_ID] ?? null,
                type: r[DB_COLUMNS.TYPE],
                amount: Number(r[DB_COLUMNS.AMOUNT] ?? 0),
                name: r[DB_COLUMNS.NAME] ?? null,
                timestamp: r[DB_COLUMNS.TIMESTAMP],
                performedBy: r[DB_COLUMNS.PERFORMED_BY] ?? null,
                receiptImage: r[DB_COLUMNS.RECEIPT_IMAGE] ?? null,
                createdAt: r[DB_COLUMNS.CREATED_AT],
            }));
        }),
        enabled: !!supabase && deferredEnabled,
        staleTime: 2 * 60 * 1000,
    });

    const { data: auditLogs = [], isLoading: auditLogsLoading, error: auditLogsError } = useQuery({
        queryKey: ['auditLogs', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.AUDIT_LOGS, async () => {
            if (!supabase) return [];
            const lookbackDate = getTrueDate();
            lookbackDate.setDate(lookbackDate.getDate() - 90);
            const lookbackIso = lookbackDate.toISOString();

            let query = supabase.from(DB_TABLES.AUDIT_LOGS).select(COLS.auditLogs).order(DB_COLUMNS.TIMESTAMP, { ascending: false }).gte(DB_COLUMNS.TIMESTAMP, lookbackIso).limit(500);
            if (auth.user?.role === UserRole.BRANCH_MANAGER && auth.user.branchId) {
                query = query.eq(DB_COLUMNS.BRANCH_ID, auth.user.branchId);
            }
            const { data, error } = await query;
            if (error) throw error;
            return data.map(au => ({
                id: String(au[DB_COLUMNS.ID]), branchId: au[DB_COLUMNS.BRANCH_ID], timestamp: au[DB_COLUMNS.TIMESTAMP],
                activityType: au[DB_COLUMNS.ACTIVITY_TYPE], entityType: au[DB_COLUMNS.ENTITY_TYPE], entityId: au[DB_COLUMNS.ENTITY_ID],
                description: au[DB_COLUMNS.DESCRIPTION], amount: Number(au[DB_COLUMNS.AMOUNT] || 0), performerName: au[DB_COLUMNS.PERFORMER_NAME]
            }));
        }),
        enabled: !!supabase && slowEnabled,
        staleTime: 2 * 60 * 1000
    });

    // Attendance is only fetched for branch managers — AttendanceHub and PayrollHub
    // self-fetch per-branch on demand. Cross-branch attendance (all branches × 90 days)
    // on login is the largest single query burst for superadmin.
    // 30 days is sufficient for managers: PayrollSection computes per-employee payroll
    // from salesReports.staffBreakdown (not from this table). Attendance is only used
    // as a name-lookup fallback for deleted employees — an edge case.
    const { data: attendance = [], isLoading: attendanceLoading, error: attendanceError } = useQuery({
        queryKey: ['attendance', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.ATTENDANCE, async () => {
            if (!supabase || !auth.user?.branchId) return [];
            const lookbackDate = getTrueDate();
            lookbackDate.setDate(lookbackDate.getDate() - 30);
            const lookbackIso = lookbackDate.toISOString();

            const { data, error } = await supabase
                .from(DB_TABLES.ATTENDANCE)
                .select(COLS.attendance)
                .order(DB_COLUMNS.CLOCK_IN, { ascending: false })
                .gte(DB_COLUMNS.CLOCK_IN, lookbackIso)
                .eq(DB_COLUMNS.BRANCH_ID, auth.user.branchId)
                .limit(1000);
            if (error) throw error;
            return data.map(att => ({
                id: att[DB_COLUMNS.ID], branchId: att[DB_COLUMNS.BRANCH_ID], employeeId: att[DB_COLUMNS.EMPLOYEE_ID],
                staffName: att[DB_COLUMNS.STAFF_NAME], date: att[DB_COLUMNS.DATE], clockIn: att[DB_COLUMNS.CLOCK_IN],
                clockOut: att[DB_COLUMNS.CLOCK_OUT], clockInMethod: att[DB_COLUMNS.CLOCK_IN_METHOD] ?? undefined,
                clockInPhotoUrl: att[DB_COLUMNS.CLOCK_IN_PHOTO_URL] ?? undefined,
                status: att[DB_COLUMNS.STATUS], lateDeduction: Number(att[DB_COLUMNS.LATE_DEDUCTION] || 0),
                otPay: Number(att[DB_COLUMNS.OT_PAY] || 0), cashAdvance: Number(att[DB_COLUMNS.CASH_ADVANCE] || 0),
                isHalfDay: Boolean(att[DB_COLUMNS.IS_HALF_DAY]),
                createdAt: att[DB_COLUMNS.CREATED_AT],
                shift: att[DB_COLUMNS.SHIFT] ? Number(att[DB_COLUMNS.SHIFT]) as 1 | 2 : undefined
            }));
        }),
        enabled: !!supabase && deferredEnabled && isBranchManager,
        // Attendance is clock-in/out sensitive — poll every 30s as a safety net behind
        // the realtime subscription (missed WebSocket events won't leave the UI stale).
        staleTime: 30 * 1000,
        refetchInterval: 30 * 1000,
    });

    const { data: requests = [], isLoading: requestsLoading, error: requestsError } = useQuery({
        queryKey: ['requests', auth.user?.branchId],
        queryFn: () => withOfflineCache(STORES.REQUESTS, async () => {
            if (!supabase) return [];
            const lookbackDate = getTrueDate();
            lookbackDate.setDate(lookbackDate.getDate() - 90);
            const lookbackIso = lookbackDate.toISOString();

            let query = supabase.from(DB_TABLES.REQUESTS).select(COLS.requests).order(DB_COLUMNS.TIMESTAMP, { ascending: false }).gte(DB_COLUMNS.TIMESTAMP, lookbackIso).limit(500);
            if (auth.user?.role === UserRole.BRANCH_MANAGER && auth.user.branchId) {
                query = query.eq(DB_COLUMNS.BRANCH_ID, auth.user.branchId);
            }
            const { data, error } = await query;
            if (error) throw error;
            return data.map(r => ({
                id: r[DB_COLUMNS.ID],
                branchId: r[DB_COLUMNS.BRANCH_ID],
                timestamp: r[DB_COLUMNS.TIMESTAMP],
                type: r[DB_COLUMNS.TYPE],
                status: r[DB_COLUMNS.STATUS],
                data: r[DB_COLUMNS.DATA],
                requesterId: r[DB_COLUMNS.REQUESTER_ID],
                requesterName: r[DB_COLUMNS.REQUESTER_NAME],
                reviewedBy: r[DB_COLUMNS.REVIEWED_BY],
                reviewNote: r[DB_COLUMNS.REVIEW_NOTE],
                updatedAt: r[DB_COLUMNS.UPDATED_AT]
            }));
        }),
        enabled: !!supabase && deferredEnabled,
        staleTime: 60 * 1000, // realtime handles live updates; polling every 30s is excessive
    });

    const { data: employeeComplaints = [] } = useQuery<EmployeeComplaint[]>({
        queryKey: ['employeeComplaints', auth.user?.branchId],
        queryFn: (): Promise<EmployeeComplaint[]> => withOfflineCache(STORES.EMPLOYEE_COMPLAINTS, async () => {
            if (!supabase) return [];
            const ecLookback = getTrueDate();
            ecLookback.setDate(ecLookback.getDate() - 90);
            const ecLookbackIso = ecLookback.toISOString();
            let query = supabase
                .from(DB_TABLES.EMPLOYEE_COMPLAINTS)
                .select(COLS.employeeComplaints)
                .order(DB_COLUMNS.FILED_AT, { ascending: false })
                .gte(DB_COLUMNS.FILED_AT, ecLookbackIso)
                .limit(500);
            if (auth.user?.role === UserRole.BRANCH_MANAGER && auth.user.branchId) {
                const branchId = auth.user.branchId;
                // Reuse the already-loaded employees from React Query cache — avoids an
                // extra round trip since employeeComplaints only runs after employees are loaded.
                const cachedEmployees = queryClient.getQueryData<Employee[]>(
                    ['employees', auth.user.branchId, auth.user.employeeId]
                );
                const empIds = (cachedEmployees || [])
                    .filter(e => e.branchId === branchId)
                    .map(e => e.id);
                if (empIds.length > 0) {
                    query = query.or(
                        `${DB_COLUMNS.BRANCH_ID}.eq.${branchId},${DB_COLUMNS.EMPLOYEE_ID}.in.(${empIds.join(',')})`
                    );
                } else {
                    query = query.eq(DB_COLUMNS.BRANCH_ID, branchId);
                }
            }
            const { data, error } = await query;
            if (error) throw error;
            return (data || []).map((c: any) => ({
                id: c[DB_COLUMNS.ID],
                branchId: c[DB_COLUMNS.BRANCH_ID],
                employeeId: c[DB_COLUMNS.EMPLOYEE_ID],
                employeeName: c[DB_COLUMNS.EMPLOYEE_NAME],
                reportType: c[DB_COLUMNS.REPORT_TYPE],
                incidentDate: c[DB_COLUMNS.INCIDENT_DATE],
                description: c[DB_COLUMNS.DESCRIPTION],
                filedById: c[DB_COLUMNS.FILED_BY_ID],
                filedByName: c[DB_COLUMNS.FILED_BY_NAME],
                filedAt: c[DB_COLUMNS.FILED_AT],
                status: c[DB_COLUMNS.STATUS] as EmployeeComplaint['status'],
                actionTaken: (c[DB_COLUMNS.ACTION_TAKEN] ?? 'NONE') as EmployeeComplaint['actionTaken'],
                judgment: c[DB_COLUMNS.JUDGMENT] ?? undefined,
                resolution: c[DB_COLUMNS.RESOLUTION] ?? undefined,
                reviewedBy: c[DB_COLUMNS.REVIEWED_BY] ?? undefined,
                reviewedAt: c[DB_COLUMNS.REVIEWED_AT] ?? undefined,
            }));
        }),
        enabled: !!supabase && slowEnabled,
        staleTime: 2 * 60 * 1000,
    });

    // Branch vault — one row per branch, loaded for branch managers only
    const { data: branchVault = null } = useQuery<BranchVault | null>({
        queryKey: ['branchVault', auth.user?.branchId],
        queryFn: async (): Promise<BranchVault | null> => {
            const branchId = auth.user?.branchId;
            if (!supabase || !branchId) return null;

            if (!navigator.onLine) {
                const cached = await getAll<BranchVault>(STORES.BRANCH_VAULTS);
                return cached.find(v => v.branchId === branchId) ?? null;
            }

            try {
                const { data, error } = await supabase
                    .from(DB_TABLES.BRANCH_VAULTS)
                    .select(COLS.branchVault)
                    .eq(DB_COLUMNS.BRANCH_ID, branchId)
                    .maybeSingle();
                if (error) throw error;
                if (!data) return null;
                const mapped: BranchVault = {
                    branchId: data[DB_COLUMNS.BRANCH_ID],
                    target: Number(data[DB_COLUMNS.VAULT_TARGET] ?? 0),
                    balance: Number(data[DB_COLUMNS.VAULT_BALANCE] ?? 0),
                    initialBalance: Number(data[DB_COLUMNS.VAULT_INITIAL_BALANCE] ?? 0),
                    lastDepositedDate: data[DB_COLUMNS.VAULT_LAST_DEPOSITED_DATE] ?? null,
                    startDate: data[DB_COLUMNS.VAULT_START_DATE] ?? null,
                };
                // Write-through
                putOne(STORES.BRANCH_VAULTS, mapped).catch(console.warn);
                return mapped;
            } catch (err) {
                const cached = await getAll<BranchVault>(STORES.BRANCH_VAULTS);
                return cached.find(v => v.branchId === branchId) ?? null;
            }
        },
        enabled: !!supabase && !!auth.user && auth.user.role === UserRole.BRANCH_MANAGER,
        staleTime: 2 * 60 * 1000
    });

    const fetchSystemConfig = useCallback(async () => {
        if (!supabase) return;
        // Prevent concurrent duplicate fetches (React StrictMode double-invoke, refreshDatabase no-key path)
        if (configFetchInFlight.current) return;
        configFetchInFlight.current = true;

        // Offline: restore system config from IndexedDB cache
        if (!navigator.onLine) {
            configFetchInFlight.current = false;
            const cachedRows = await getAll<{ key: string; value: string }>(STORES.SYSTEM_CONFIG);
            if (cachedRows.length > 0) {
                const find = (k: string) => cachedRows.find(c => c.key === k)?.value;
                const nameVal = find('app_name');
                const fontVal = find('font_family');
                const paymongoEnabledVal = find('paymongo_enabled');
                const latestVal = find('latest');
                const displayChangesVal = find('display_changes');
                const faceIdDisabledVal = find('face_id_disabled_branches');
                const logoutRegistryVal = find('force_logout_registry');
                const refreshTimeVal = find('auto_refresh_daily_audit');
                const version = find('version');
                setDisplayChanges(displayChangesVal === 'true');
                try { setFaceIdDisabledBranches(faceIdDisabledVal ? JSON.parse(faceIdDisabledVal) : []); } catch { setFaceIdDisabledBranches([]); }
                const excludedVal = find('excluded_branches');
                try { setExcludedBranches(excludedVal ? JSON.parse(excludedVal) : []); } catch { setExcludedBranches([]); }
                if (nameVal) setDynamicAppName(nameVal);
                if (version) setSystemVersion(version);
                if (fontVal) setFontFamily(fontVal);
                if (paymongoEnabledVal) setIsPaymongoEnabled(paymongoEnabledVal === 'true');
                if (latestVal) setSystemLatest(latestVal !== 'false');
                if (logoutRegistryVal) { try { setForceLogoutRegistry(JSON.parse(logoutRegistryVal)); } catch { setForceLogoutRegistry({}); } }
                if (refreshTimeVal) setAutoRefreshTime(refreshTimeVal);
            }
            return;
        }

        // Fetch config rows and APK storage listing in parallel — they're independent
        let configData: any[] | null = null;
        let apkFiles: any[] | null = null;
        try {
            const [configRes, apkRes] = await Promise.all([
                supabase.from(DB_TABLES.SYSTEM_CONFIG).select('*'),
                supabase.storage.from('apk').list().catch(() => ({ data: null })),
            ]);
            configData = configRes.data;
            apkFiles = apkRes.data;
        } finally {
            configFetchInFlight.current = false;
        }
        if (configData) {
            // Write-through: persist config rows to IDB for offline use
            putBatch(STORES.SYSTEM_CONFIG, configData.map((c: any) => ({ key: c[DB_COLUMNS.KEY], value: c.value }))).catch(console.warn);

            let logoVal = configData.find(c => c[DB_COLUMNS.KEY] === 'logo')?.value;
            const version = configData.find(c => c[DB_COLUMNS.KEY] === 'version')?.value;
            const nameVal = configData.find(c => c[DB_COLUMNS.KEY] === 'app_name')?.value;
            const refreshTimeVal = configData.find(c => c[DB_COLUMNS.KEY] === 'auto_refresh_daily_audit')?.value;
            const logoutRegistryVal = configData.find(c => c[DB_COLUMNS.KEY] === 'force_logout_registry')?.value;
            const fontVal = configData.find(c => c[DB_COLUMNS.KEY] === 'font_family')?.value;
            const paymongoEnabledVal = configData.find(c => c[DB_COLUMNS.KEY] === 'paymongo_enabled')?.value;
            const latestVal = configData.find(c => c[DB_COLUMNS.KEY] === 'latest')?.value;
            const apkFilenameVal = configData.find(c => c[DB_COLUMNS.KEY] === 'apk_filename')?.value;
            const displayChangesVal = configData.find(c => c[DB_COLUMNS.KEY] === 'display_changes')?.value;
            setDisplayChanges(displayChangesVal === 'true');
            const faceIdDisabledVal = configData.find(c => c[DB_COLUMNS.KEY] === 'face_id_disabled_branches')?.value;
            try { setFaceIdDisabledBranches(faceIdDisabledVal ? JSON.parse(faceIdDisabledVal) : []); } catch { setFaceIdDisabledBranches([]); }
            const excludedBranchesVal = configData.find(c => c[DB_COLUMNS.KEY] === 'excluded_branches')?.value;
            try { setExcludedBranches(excludedBranchesVal ? JSON.parse(excludedBranchesVal) : []); } catch { setExcludedBranches([]); }
            if (nameVal) { setDynamicAppName(nameVal); localStorage.setItem('hilot_cached_app_name', nameVal); }
            if (version) setSystemVersion(version);
            if (fontVal) setFontFamily(fontVal);
            if (paymongoEnabledVal) setIsPaymongoEnabled(paymongoEnabledVal === 'true');
            if (latestVal) setSystemLatest(latestVal !== 'false');

            // Resolve APK URL using the already-fetched storage listing
            try {
                const files = apkFiles;
                let targetFilename = null;
                if (files && files.length > 0) {
                    const latestFile = files.find((f: any) => f.name.includes('Latest'));
                    if (latestFile) {
                        targetFilename = latestFile.name;
                    } else if (apkFilenameVal) {
                        targetFilename = apkFilenameVal;
                    } else {
                        targetFilename = files[0].name;
                    }
                }
                if (targetFilename) {
                    const { data } = supabase.storage.from('apk').getPublicUrl(targetFilename);
                    setApkUrl(data.publicUrl);
                }
            } catch (err) {
                console.error('Failed to resolve APK URL:', err);
            }
            if (logoutRegistryVal) {
                try { setForceLogoutRegistry(JSON.parse(logoutRegistryVal)); } catch { setForceLogoutRegistry({}); }
            }
            if (refreshTimeVal) setAutoRefreshTime(refreshTimeVal);

            if (logoVal) {
                if (!logoVal.startsWith('http')) {
                    const parts = logoVal.split('/');
                    if (parts.length >= 2) {
                        const bucket = parts[0];
                        const filePath = parts.slice(1).join('/');
                        const { data } = supabase.storage.from(bucket).getPublicUrl(filePath);
                        logoVal = data.publicUrl;
                    }
                }
                setSystemLogo(logoVal);
                localStorage.setItem('hilot_cached_logo', logoVal);
            }
        }
    }, []);

    useEffect(() => {
        fetchSystemConfig();
    }, [fetchSystemConfig]);


    const refreshDatabase = useCallback(async (key?: string | string[]) => {
        if (!navigator.onLine) {
            setConnStatus('offline');
            return;
        }
        
        if (key) {
            // Targeted refetch
            const queryKey = Array.isArray(key) ? key : [key];
            await queryClient.refetchQueries({ queryKey });
        } else {
            // Full refetch (legacy behavior)
            await queryClient.refetchQueries();
            await fetchSystemConfig();
        }
        
        setConnStatus('connected');
    }, [queryClient, fetchSystemConfig]);

    // CONNECTIVITY & SYNC SENTINEL
    useEffect(() => {
        const handleOnline = () => {
            setConnStatus('connecting');
            refreshDatabase();
            flushOfflineQueue();
        };
        const handleOffline = () => setConnStatus('offline');

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        flushOfflineQueue();

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, [refreshDatabase, flushOfflineQueue]);

    useEffect(() => {
        // Create a dedicated channel for high-priority global sync events
        const channel = supabase.channel('global_network_sync_v2')
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.BRANCHES }, () => refreshDatabase('branches'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.TRANSACTIONS }, () => refreshDatabase('transactions'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.EXPENSES }, () => refreshDatabase('expenses'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.EMPLOYEES }, () => refreshDatabase('employees'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.ATTENDANCE }, () => refreshDatabase('attendance'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.SALES_REPORTS }, () => { refreshDatabase('salesReportsHot'); refreshDatabase('salesReportsWarm'); })
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.SERVICE_CATALOGS }, () => refreshDatabase('service_catalogs'))
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: DB_TABLES.REQUESTS }, (payload: any) => {
                refreshDatabase('requests');
                // When a CREATE_EMPLOYEE or DISABLE_EMPLOYEE request is approved/rejected,
                // force-refresh employees immediately so the staff tab updates without a manual refresh
                const type = payload.new?.type;
                const status = payload.new?.status;
                if ((type === 'CREATE_EMPLOYEE' || type === 'DISABLE_EMPLOYEE') && (status === 'APPROVED' || status === 'REJECTED')) {
                    refreshDatabase('employees');
                }
            })
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: DB_TABLES.REQUESTS }, () => refreshDatabase('requests'))
            .on('postgres_changes', { event: 'DELETE', schema: 'public', table: DB_TABLES.REQUESTS }, () => refreshDatabase('requests'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.EMPLOYEE_COMPLAINTS }, () => refreshDatabase('employeeComplaints'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.VAULT_TRANSACTIONS }, () => refreshDatabase('vaultTransactions'))
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: DB_TABLES.BRANCH_VAULTS }, () => refreshDatabase('branchVault'))
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: DB_TABLES.AUDIT_LOGS }, () => refreshDatabase('auditLogs'))
            .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.SYSTEM_CONFIG }, () => fetchSystemConfig())
            .subscribe((status) => {
                if (status === 'SUBSCRIBED') {
                }
            });

        return () => { 
            supabase.removeChannel(channel); 
        };
    }, [refreshDatabase, fetchSystemConfig, queryClient]);

    // Only block the splash on branches — Login only needs branches to render.
    // Employees load in the background; the dashboard handles its own loading state.
    const loading = branchesLoading;
    // dataLoading: true while POS-critical data is still fetching.
    // Used by useAutoSaveReport to prevent saving a zero-value report when
    // transactions/expenses/attendance haven't loaded yet (slow network).
    const dataLoading = transactionsLoading || expensesLoading || attendanceLoading;
    const error = branchesError || employeesError || transactionsError || expensesError || salesReportsError || auditLogsError || attendanceError || requestsError;

    // Sentinel removed — employee time-out is manual only via STAFF tab

    useEffect(() => {
        if (loading) {
        }
    }, [loading, branchesLoading, employeesLoading, transactionsLoading, expensesLoading, salesReportsLoading, auditLogsLoading, attendanceLoading]);

    const branchesWithFaceId = useMemo(() =>
        branches.map(b => ({ ...b, faceIdEnabled: !faceIdDisabledBranches.includes(b.id) })),
        [branches, faceIdDisabledBranches]
    );

    return {
        branches: branchesWithFaceId, fetchSystemConfig, transactions, expenses, attendance, employees,
        salesReports, salesReportsLoading, auditLogs, requests, branchVault, vaultTransactions, employeeComplaints,
        systemLogo, systemVersion, systemLatest, apkUrl,
        dynamicAppName, autoRefreshTime, fontFamily, isPaymongoEnabled, loading, dataLoading, error, globalSync, setGlobalSync, connStatus,
        pendingSyncCount, forceLogoutRegistry, refreshDatabase, excludedBranches
    };
};