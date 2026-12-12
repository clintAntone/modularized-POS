import React, { useState, useMemo, useEffect, useRef, useTransition, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Branch, SalesReport } from '../../types';
import { playSound } from '../../lib/audio';
import { getWeekRange, parseDate, normalizeDateStr } from '../../src/utils/reportUtils';
import { getTrueDate, getManilaTodayStr, formatPeso, getTrueISOString } from '../../lib/time';
import { supabase } from '../../lib/supabase';
import { DB_TABLES, DB_COLUMNS } from '../../constants/db_schema';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { FileDown, CheckCircle, XCircle, Plus, Minus, Trash2, ArrowLeftRight, Landmark } from 'lucide-react';
import { BranchCheckboxDropdown } from '../shared/BranchCheckboxDropdown';

interface WeeklyRemittancesHubProps {
  branches: Branch[];
  salesReports: SalesReport[];
  onRefresh?: () => void;
  isReadOnly?: boolean;
  addedBy?: string;
}

interface RemittanceAdjustment {
  id: string;
  branchId: string;
  periodLabel: string;
  description: string;
  amount: number;
  targetOwner?: string | null;
  addedBy?: string | null;
  createdAt: string;
}

type SubmissionStatus = 'submitted' | 'validated' | 'approved' | 'remitted' | 'rejected' | 'for_verification' | null; // 'validated'/'remitted' kept for legacy records
interface RemittanceSubmission {
  id: string;
  branchId: string;
  periodLabel: string;
  status: SubmissionStatus;
  reviewNote?: string | null;
  submittedAt: string;
}

const fmt = formatPeso;
// Normalise period label dash so DB records saved with en-dash (–) match
// labels computed with em-dash (—) and vice versa.
const normLabel = (l: string) => l.replace(/\s*[—–]\s*/g, ' — ');

/** Normalizes owner names to Title Case regardless of how they were saved. */
function toTitleCase(str: string): string {
  return str.trim().replace(/[-\s]+/g, m => m).split(/(\s+|-)/).map(part =>
    part === '-' || part.trim() === '' ? part : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
  ).join('');
}

type BranchSummary = {
  branchId: string; branchName: string; cutoffDay: number; totalPeriods: number;
  pending: number; approved: number; rejected: number; totalRoi: number;
  grossSales: number; totalStaffPay: number; totalExpenses: number;
  latestPeriodRoi: number; latestPeriodLabel: string;
  latestGrossSales: number; latestStaffPay: number; latestExpenses: number;
  latestVaultProvision: number;
  latestAdjustments: { description: string; amount: number }[];
  owners: { name: string; percentage: number }[];
  latestOwnerShares: { name: string; percentage: number; share: number }[];
};

interface BranchListTableProps {
  sorted: BranchSummary[];
  tableSortKey: 'branch' | 'gross' | 'salary' | 'expenses' | 'roi' | 'pending';
  tableSortDir: 'asc' | 'desc';
  onSort: (key: 'branch' | 'gross' | 'salary' | 'expenses' | 'roi' | 'pending') => void;
  onBranchClick: (branchId: string) => void;
}

const BranchListTable = React.memo(({ sorted, tableSortKey, tableSortDir, onSort, onBranchClick }: BranchListTableProps) => {
  const SortIcon = ({ k }: { k: typeof tableSortKey }) => (
    tableSortKey === k ? <span className="ml-0.5 text-xs">{tableSortDir === 'asc' ? '▲' : '▼'}</span> : null
  );
  return (
    <>
      {/* Desktop table */}
      <div className="hidden lg:block bg-white rounded-2xl border border-slate-100 overflow-hidden">
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/50">
              <th onClick={() => onSort('branch')} className="text-left px-6 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide cursor-pointer hover:text-slate-600 select-none">Branch<SortIcon k="branch" /></th>
              <th onClick={() => onSort('pending')} className="text-center px-3 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide cursor-pointer hover:text-slate-600 select-none">Status<SortIcon k="pending" /></th>
              <th onClick={() => onSort('gross')} className="text-right px-3 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide cursor-pointer hover:text-slate-600 select-none">Gross<SortIcon k="gross" /></th>
              <th onClick={() => onSort('salary')} className="text-right px-3 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide cursor-pointer hover:text-slate-600 select-none">Salary<SortIcon k="salary" /></th>
              <th onClick={() => onSort('expenses')} className="text-right px-3 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide cursor-pointer hover:text-slate-600 select-none">Expenses<SortIcon k="expenses" /></th>
              <th className="text-left px-3 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide select-none">Owners</th>
              <th onClick={() => onSort('roi')} className="text-right px-6 py-3 text-xs font-medium text-slate-400 uppercase tracking-wide cursor-pointer hover:text-slate-600 select-none">Latest ROI<SortIcon k="roi" /></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50">
            {sorted.map(b => (
              <tr
                key={b.branchId}
                onClick={() => onBranchClick(b.branchId)}
                className="hover:bg-slate-50 cursor-pointer transition-colors group"
              >
                <td className="px-6 py-3.5">
                  <p className="text-xs font-black text-slate-900 uppercase tracking-tight group-hover:text-emerald-700 transition-colors">
                    {b.branchName.replace(' BRANCH', '')}
                  </p>
                  <p className="text-xs font-bold text-slate-400 mt-0.5">{b.totalPeriods} week{b.totalPeriods !== 1 ? 's' : ''}</p>
                </td>
                <td className="text-center px-3 py-3.5">
                  <div className="inline-flex items-center gap-2">
                    {b.pending > 0 && <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-amber-400" /><span className="text-xs font-black text-amber-600">{b.pending}</span></span>}
                    {b.approved > 0 && <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /><span className="text-xs font-black text-emerald-600">{b.approved}</span></span>}
                    {b.pending === 0 && b.approved === 0 && <span className="text-slate-300">—</span>}
                  </div>
                </td>
                <td className="text-right px-3 py-3.5 text-xs font-bold text-slate-700 tabular-nums">{fmt(b.latestGrossSales)}</td>
                <td className="text-right px-3 py-3.5 text-xs font-bold text-rose-500 tabular-nums">{fmt(b.latestStaffPay)}</td>
                <td className="text-right px-3 py-3.5 text-xs font-bold text-rose-500 tabular-nums">{fmt(b.latestExpenses)}</td>
                <td className="px-3 py-3.5">
                  {b.owners.length === 0
                    ? <span className="text-xs text-slate-300">—</span>
                    : <div className="flex flex-col gap-1.5">
                        {b.latestOwnerShares.map((o, i) => {
                          const share = o.share;
                          return (
                            <div key={i} className="flex items-center justify-between gap-3">
                              <span className="text-[10px] font-medium text-slate-300 uppercase tracking-widest whitespace-nowrap">{o.name.trim().toUpperCase()}</span>
                              <span className={`text-base font-black tabular-nums ${share < 0 ? 'text-rose-500' : 'text-emerald-500'}`}>{fmt(share)}</span>
                            </div>
                          );
                        })}
                      </div>
                  }
                </td>
                <td className="text-right px-6 py-3.5">
                  <span className={`text-xs font-black tabular-nums block ${b.latestPeriodRoi < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{fmt(b.latestPeriodRoi)}</span>
                  {b.latestPeriodLabel && <span className="text-xs font-medium text-slate-400 uppercase tracking-wide">{b.latestPeriodLabel}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {sorted.length === 0 && (
          <div className="p-16 text-center">
            <p className="text-xs font-black text-slate-300 uppercase tracking-wider">No branches found</p>
          </div>
        )}
      </div>

      {/* Mobile cards */}
      <div className="lg:hidden space-y-3">
        {sorted.map(b => (
          <button
            key={b.branchId}
            onClick={() => onBranchClick(b.branchId)}
            className="w-full text-left bg-white rounded-2xl border border-slate-100 px-5 py-4 hover:bg-slate-50 active:bg-slate-100 transition-colors shadow-sm"
          >
            {/* Header row */}
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-black text-slate-900 uppercase tracking-tight truncate">{b.branchName.replace(' BRANCH', '')}</p>
                {b.latestPeriodLabel && <p className="text-[11px] font-medium text-slate-400 uppercase tracking-wide mt-0.5">{b.latestPeriodLabel}</p>}
              </div>
              <div className="text-right shrink-0">
                <span className={`text-sm font-black tabular-nums block ${b.latestGrossSales < 0 ? 'text-rose-600' : 'text-slate-800'}`}>{fmt(b.latestGrossSales)}</span>
                <span className="text-[10px] font-medium text-slate-400 uppercase tracking-wide">Gross</span>
              </div>
            </div>

            {/* Stats list */}
            <div className="divide-y divide-slate-50 -mx-5 px-5 mb-3">
              {[
                { label: 'Gross', value: fmt(b.latestGrossSales), color: 'text-slate-700' },
                { label: 'Salary', value: fmt(b.latestStaffPay), color: 'text-rose-500' },
                { label: 'Expenses', value: fmt(b.latestExpenses), color: 'text-rose-500' },
                { label: 'Vault', value: fmt(b.latestVaultProvision), color: 'text-violet-500' },
              ].map(s => (
                <div key={s.label} className="flex items-center justify-between py-2">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wide">{s.label}</span>
                  <span className={`text-xs font-black tabular-nums ${s.color}`}>{s.value}</span>
                </div>
              ))}
              {b.latestAdjustments.slice(0, 2).map((a, i) => (
                <div key={i} className="flex items-center justify-between py-2">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wide truncate max-w-[55%]">{a.description}</span>
                  <span className={`text-xs font-black tabular-nums ${a.amount < 0 ? 'text-rose-500' : 'text-emerald-600'}`}>{fmt(a.amount)}</span>
                </div>
              ))}
              {b.latestAdjustments.length > 2 && (
                <div className="py-2">
                  <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wide">+{b.latestAdjustments.length - 2} more adjustment{b.latestAdjustments.length - 2 !== 1 ? 's' : ''}</span>
                </div>
              )}
            </div>

            {/* Owners */}
            {b.owners.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-2 border-t border-slate-100">
                {b.latestOwnerShares.map((o, i) => {
                  const share = o.share;
                  return (
                    <div key={i} className="flex items-center justify-between">
                      <span className="text-[10px] font-medium text-slate-300 uppercase tracking-widest">{o.name.trim().toUpperCase()}</span>
                      <span className={`text-base font-black tabular-nums underline decoration-1 underline-offset-2 ${share < 0 ? 'text-rose-500 decoration-rose-300' : 'text-emerald-500 decoration-emerald-300'}`}>{fmt(share)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </button>
        ))}
        {sorted.length === 0 && (
          <div className="bg-white rounded-2xl border border-slate-100 p-12 text-center">
            <p className="text-xs font-black text-slate-300 uppercase tracking-wider">No branches found</p>
          </div>
        )}
      </div>
    </>
  );
});

export const WeeklyRemittancesHub: React.FC<WeeklyRemittancesHubProps> = ({ branches, salesReports: _salesReportsProp, onRefresh, isReadOnly, addedBy }) => {
  // Fetch ALL reports with scalar fields only (no JSON blobs) — paginated to bypass PostgREST row cap
  const { data: allSalesReports = _salesReportsProp } = useQuery<SalesReport[]>({
    queryKey: ['remittances_all_reports'],
    queryFn: async () => {
      if (!supabase) return [];
      const cols = [
        DB_COLUMNS.ID, DB_COLUMNS.BRANCH_ID, DB_COLUMNS.REPORT_DATE, DB_COLUMNS.SUBMITTED_AT,
        DB_COLUMNS.GROSS_SALES, DB_COLUMNS.TOTAL_STAFF_PAY, DB_COLUMNS.TOTAL_EXPENSES,
        DB_COLUMNS.TOTAL_VAULT_PROVISION, DB_COLUMNS.NET_ROI,
      ].join(',');

      const PAGE = 1000;
      const allRows: any[] = [];
      let from = 0;
      // Keep fetching pages until a page comes back with fewer rows than PAGE_SIZE
      while (true) {
        const { data, error } = await supabase
          .from(DB_TABLES.SALES_REPORTS)
          .select(cols)
          .order(DB_COLUMNS.REPORT_DATE, { ascending: false })
          .order(DB_COLUMNS.SUBMITTED_AT, { ascending: false })
          .range(from, from + PAGE - 1);
        if (error) throw error;
        if (data && data.length > 0) allRows.push(...data);
        if (!data || data.length < PAGE) break;
        from += PAGE;
      }

      return allRows.map((r: any) => ({
        id: r[DB_COLUMNS.ID],
        branchId: r[DB_COLUMNS.BRANCH_ID],
        reportDate: normalizeDateStr(r[DB_COLUMNS.REPORT_DATE]),
        submittedAt: r[DB_COLUMNS.SUBMITTED_AT],
        grossSales: Number(r[DB_COLUMNS.GROSS_SALES] ?? 0),
        totalStaffPay: Number(r[DB_COLUMNS.TOTAL_STAFF_PAY] ?? 0),
        totalExpenses: Number(r[DB_COLUMNS.TOTAL_EXPENSES] ?? 0),
        totalVaultProvision: Number(r[DB_COLUMNS.TOTAL_VAULT_PROVISION] ?? 0),
        netRoi: Number(r[DB_COLUMNS.NET_ROI] ?? 0),
        sessionData: [], sessionCount: 0, staffBreakdown: [], expenseData: [], vaultData: [],
      }));
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  // Scope reports to the branches passed as prop — this ensures portal users only
  // see data for their assigned branches even though the query fetches all reports.
  const allowedBranchIdSet = useMemo(() => new Set(branches.map(b => b.id)), [branches]);
  const salesReports = useMemo(
    () => allSalesReports.filter(r => allowedBranchIdSet.has(r.branchId)),
    [allSalesReports, allowedBranchIdSet]
  );

  const [selectedPeriods, setSelectedPeriods] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('rem_filter_periods') || '[]'); } catch { return []; }
  });
  const [branchSearch, setBranchSearch] = useState('');
  const [periodDropdownOpen, setPeriodDropdownOpen] = useState(false);
  const periodDropdownRef = useRef<HTMLDivElement>(null);
  const [, startTransition] = useTransition();
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const branchDropdownRef = useRef<HTMLDivElement>(null);
  const [selectedBranchIds, setSelectedBranchIds] = useState<string[]>(() => {
    try {
      const saved: string[] = JSON.parse(localStorage.getItem('rem_filter_branches') || '[]');
      const branchIdSet = new Set(branches.map(b => b.id));
      // Clamp to branches available in this session — prevents stale superadmin
      // filter from hiding branches that a portal user was explicitly assigned to.
      return saved.filter(id => branchIdSet.has(id));
    } catch { return []; }
  });
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'approved' | 'none' | 'for_verification'>(() => {
    const s = localStorage.getItem('rem_filter_status');
    return (s === 'ALL' || s === 'approved' || s === 'none' || s === 'for_verification') ? s : 'none';
  });
  const [levyOnly, setLevyOnly] = useState(() => localStorage.getItem('rem_filter_levy') === 'true');
  const [negativeOnly, setNegativeOnly] = useState(() => localStorage.getItem('rem_filter_negative') === 'true');
  const [lastWeekOnly, setLastWeekOnly] = useState(() => localStorage.getItem('rem_filter_last_week') === 'true');
  const [lastWeekSubmittedOnly, setLastWeekSubmittedOnly] = useState(() => localStorage.getItem('rem_filter_last_week_submitted') === 'true');
  const [includeTestBranches, setIncludeTestBranches] = useState(() => localStorage.getItem('rem_include_test') === 'true');
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [flagsDropdownOpen, setFlagsDropdownOpen] = useState(false);
  const statusDropdownRef = useRef<HTMLDivElement>(null);
  const flagsDropdownRef = useRef<HTMLDivElement>(null);
  const [adjustments, setAdjustments] = useState<RemittanceAdjustment[]>([]);
  const [submissions, setSubmissions] = useState<RemittanceSubmission[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isReviewing, setIsReviewing] = useState(false);
  const [isBackfilling, setIsBackfilling] = useState(false);
  const [backfillProgress, setBackfillProgress] = useState<{ done: number; total: number } | null>(null);
  const [remitConfirm, setRemitConfirm] = useState<{ submissionId: string | null; branchId: string; periodLabel: string; branchName: string; grossSales: number; salary: number; expenses: number; snapshotAdjustedRoi: number } | null>(null);
  const [unmarkConfirm, setUnmarkConfirm] = useState<{ submissionId: string; branchName: string; periodLabel: string; hasVaultAdj: boolean } | null>(null);
  const [markAllConfirm, setMarkAllConfirm] = useState(false);
  const [openGrossBreakdown, setOpenGrossBreakdown] = useState<string | null>(null);
  const [paymentTotalsCache, setPaymentTotalsCache] = useState<Record<string, { cash: number; gcash: number }>>({});
  const [loadingPaymentKeys, setLoadingPaymentKeys] = useState<Set<string>>(new Set());
  const [adjFormKey, setAdjFormKey] = useState<string | null>(null);
  const [adjExpandedKeys, setAdjExpandedKeys] = useState<Set<string>>(new Set());
  const [adjFormMode, setAdjFormMode] = useState<'add' | 'deduct' | 'transfer'>('add');
  const [adjForm, setAdjForm] = useState({ description: '', amount: '' });
  const [isSavingAdj, setIsSavingAdj] = useState(false);
  const [adjTargetOwner, setAdjTargetOwner] = useState<string>('');
  const [adjTransferFrom, setAdjTransferFrom] = useState('');
  const [adjTransferTo, setAdjTransferTo] = useState('');
  const [activeBranchId, setActiveBranchId] = useState<string | null>(() => {
    // Portal users with exactly one branch go straight to detail view
    if (branches.length === 1 && branches[0]?.id) return branches[0].id;
    return null;
  });
  const [tableSortKey, setTableSortKey] = useState<'branch' | 'gross' | 'salary' | 'expenses' | 'roi' | 'pending'>('branch');
  const [tableSortDir, setTableSortDir] = useState<'asc' | 'desc'>('asc');
  const [showExportPreview, setShowExportPreview] = useState(false);

  // Stable callbacks so BranchListTable (React.memo) skips re-render when dropdowns open/close
  const handleBranchListSort = useCallback((key: 'branch' | 'gross' | 'salary' | 'expenses' | 'roi' | 'pending') => {
    setTableSortKey(prev => {
      if (prev !== key) { setTableSortDir('desc'); return key; }
      setTableSortDir(d => d === 'asc' ? 'desc' : 'asc');
      return prev;
    });
    playSound('click');
  }, []);

  const handleBranchCardClick = useCallback((branchId: string) => {
    setActiveBranchId(branchId);
    setBranchSearch('');
    setBackfillProgress(null);
    playSound('click');
  }, []);

  const [mainView, setMainView] = useState<'remittances' | 'deductions' | 'owners'>('remittances');
  const [deductionAmountSearch, setDeductionAmountSearch] = useState('');
  const [ownerSearch, setOwnerSearch] = useState('');
  const [expandedOwners, setExpandedOwners] = useState<Set<string>>(new Set());

  // Vault deposit state
  const [vaultRows, setVaultRows] = useState<Record<string, { balance: number; target: number }>>({});
  const [savingDepositKey, setSavingDepositKey] = useState<string | null>(null);
  const [isVaultDeposit, setIsVaultDeposit] = useState(false);

  // Branch admin notes
  const [branchNotes, setBranchNotes] = useState<Record<string, string>>({}); // key: "branchId::periodLabel"
  const [savingNoteKey, setSavingNoteKey] = useState<string | null>(null);

  // Email report state
  const [emailReportModal, setEmailReportModal] = useState(false);
  const [emailReportAddr, setEmailReportAddr] = useState('');
  const [emailReportSending, setEmailReportSending] = useState(false);
  const [emailReportDone, setEmailReportDone] = useState<string | null>(null);

  // Pre-fill email from system_config owner_email
  useEffect(() => {
    supabase.from('system_config').select('value').eq('key', 'owner_email').maybeSingle()
      .then(({ data }) => { if (data?.value) setEmailReportAddr(data.value); });
  }, []);

  // Fetch vault balances for deposit button
  useEffect(() => {
    if (!supabase) return;
    supabase
      .from(DB_TABLES.BRANCH_VAULTS)
      .select(`${DB_COLUMNS.BRANCH_ID}, ${DB_COLUMNS.VAULT_BALANCE}, ${DB_COLUMNS.VAULT_TARGET}`)
      .then(({ data }) => {
        if (!data) return;
        const map: Record<string, { balance: number; target: number }> = {};
        data.forEach((r: any) => { map[r[DB_COLUMNS.BRANCH_ID]] = { balance: Number(r[DB_COLUMNS.VAULT_BALANCE] ?? 0), target: Number(r[DB_COLUMNS.VAULT_TARGET] ?? 0) }; });
        setVaultRows(map);
      });
  }, []);


  const mapSubmission = (r: any): RemittanceSubmission => ({
    id: r.id, branchId: r.branch_id, periodLabel: r.period_label,
    status: r.status, reviewNote: r.review_note, submittedAt: r.submitted_at,
  });

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (periodDropdownRef.current && !periodDropdownRef.current.contains(e.target as Node)) {
        setPeriodDropdownOpen(false);
      }
      if (branchDropdownRef.current && !branchDropdownRef.current.contains(e.target as Node)) {
        setBranchDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  useEffect(() => {
    const adjCutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
    Promise.all([
      supabase
        .from(DB_TABLES.REMITTANCE_ADJUSTMENTS)
        .select('*')
        .gte(DB_COLUMNS.CREATED_AT, adjCutoff)
        .order(DB_COLUMNS.CREATED_AT, { ascending: false })
        .limit(5000),
      supabase
        .from(DB_TABLES.REMITTANCE_SUBMISSIONS)
        .select('id, branch_id, period_label, status, review_note, submitted_at')
        .order(DB_COLUMNS.SUBMITTED_AT, { ascending: false })
        .limit(5000)
    ]).then(([adjResult, subResult]) => {
      const adjData = adjResult.data || [];
      setAdjustments(adjData.map((r: any) => ({
        id: r.id, branchId: r.branch_id, periodLabel: r.period_label,
        description: r.description, amount: Number(r.amount),
        targetOwner: r.target_owner || null,
        addedBy: r.added_by || null,
        createdAt: r.created_at
      })));
      if (subResult.data) setSubmissions(subResult.data.map(mapSubmission));
      setIsLoading(false);
    }).catch(() => setIsLoading(false));

    supabase.from('remittance_notes').select('branch_id, period_label, note')
      .then(({ data }) => {
        if (data) {
          const map: Record<string, string> = {};
          data.forEach((r: any) => { map[`${r.branch_id}::${r.period_label}`] = r.note || ''; });
          setBranchNotes(map);
        }
      });

    // Realtime: update submission list whenever a branch submits or a review is saved
    const channel = supabase
      .channel('remittance_submissions_superadmin')
      .on('postgres_changes', { event: '*', schema: 'public', table: DB_TABLES.REMITTANCE_SUBMISSIONS }, payload => {
        const row = payload.new as any;
        if (!row?.id) return;
        const updated = mapSubmission(row);
        setSubmissions(prev => {
          const exists = prev.some(s => s.id === updated.id);
          if (exists) return prev.map(s => s.id === updated.id ? updated : s);
          return [updated, ...prev];
        });
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, []);


  // Persist filters across tab changes
  useEffect(() => { localStorage.setItem('rem_filter_periods', JSON.stringify(selectedPeriods)); }, [selectedPeriods]);
  useEffect(() => { localStorage.setItem('rem_filter_branches', JSON.stringify(selectedBranchIds)); }, [selectedBranchIds]);
  useEffect(() => { localStorage.setItem('rem_filter_status', statusFilter); }, [statusFilter]);
  useEffect(() => { localStorage.setItem('rem_filter_levy', String(levyOnly)); }, [levyOnly]);
  useEffect(() => { localStorage.setItem('rem_filter_negative', String(negativeOnly)); }, [negativeOnly]);
  useEffect(() => { localStorage.setItem('rem_filter_last_week', String(lastWeekOnly)); }, [lastWeekOnly]);
  useEffect(() => { localStorage.setItem('rem_filter_last_week_submitted', String(lastWeekSubmittedOnly)); }, [lastWeekSubmittedOnly]);
  useEffect(() => { localStorage.setItem('rem_include_test', String(includeTestBranches)); }, [includeTestBranches]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (statusDropdownRef.current && !statusDropdownRef.current.contains(e.target as Node)) setStatusDropdownOpen(false);
      if (flagsDropdownRef.current && !flagsDropdownRef.current.contains(e.target as Node)) setFlagsDropdownOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const handleReview = async (submissionId: string | null, branchId: string, periodLabel: string, status: 'approved' | 'rejected' | 'for_verification', note?: string, grossSales = 0, snapshotAdjustedRoi = 0, salary = 0, expenses = 0) => {
    setIsReviewing(true);
    try {
      const now = getTrueISOString();
      let snapshot: Record<string, any> = {};
      if (status === 'approved') {
        const periodAdjs = adjustments.filter(a => a.branchId === branchId && a.periodLabel === periodLabel);
        const adjSnapshot = periodAdjs.map(a => ({ description: a.description, amount: a.amount, target_owner: a.targetOwner ?? null }));
        snapshot = {
          gross_sales: grossSales,
          [DB_COLUMNS.ADJUSTED_ROI]: snapshotAdjustedRoi,
          [DB_COLUMNS.SALARY]: salary,
          [DB_COLUMNS.EXPENSES]: expenses,
          [DB_COLUMNS.NOTES]: branchNotes[`${branchId}::${periodLabel}`] ?? null,
          [DB_COLUMNS.ADJUSTMENTS]: adjSnapshot,
        };
      }
      if (submissionId) {
        const { error } = await supabase
          .from(DB_TABLES.REMITTANCE_SUBMISSIONS)
          .update({ status, review_note: note || null, reviewed_at: now, ...snapshot })
          .eq(DB_COLUMNS.ID, submissionId);
        if (error) throw error;
        setSubmissions(prev => prev.map(s =>
          s.id === submissionId ? { ...s, status, reviewNote: note || null } : s
        ));
      } else {
        const { data, error } = await supabase
          .from(DB_TABLES.REMITTANCE_SUBMISSIONS)
          .upsert({ branch_id: branchId, period_label: periodLabel, status, review_note: note || null, submitted_at: now, reviewed_at: now, ...snapshot }, { onConflict: 'branch_id,period_label' })
          .select().single();
        if (error) throw error;
        setSubmissions(prev => [mapSubmission(data), ...prev]);
      }
      playSound('success');
    } catch (err) {
      console.error(err);
      playSound('warning');
    } finally {
      setIsReviewing(false);
    }
  };

  const handleUnmarkRemitted = async (submissionId: string) => {
    setIsReviewing(true);
    try {
      const { error } = await supabase
        .from(DB_TABLES.REMITTANCE_SUBMISSIONS)
        .update({ status: 'submitted', reviewed_at: null })
        .eq(DB_COLUMNS.ID, submissionId);
      if (error) throw error;
      setSubmissions(prev => prev.map(s => s.id === submissionId ? { ...s, status: 'submitted', reviewNote: null } : s));
      playSound('success');
    } catch (err) {
      console.error(err);
      playSound('warning');
    } finally {
      setIsReviewing(false);
      setUnmarkConfirm(null);
    }
  };

  const handleDeleteAdjustment = async (id: string) => {
    const toDelete = adjustments.find(a => a.id === id);
    try {
      await supabase.from(DB_TABLES.REMITTANCE_ADJUSTMENTS).delete().eq(DB_COLUMNS.ID, id);
      setAdjustments(prev => prev.filter(a => a.id !== id));
      playSound('click');
      // Sync snapshot columns on the submission if it's already approved
      if (toDelete) {
        const sub = subLookup[`${toDelete.branchId}::${normLabel(toDelete.periodLabel)}`];
        if (sub?.status === 'approved' || sub?.status === 'remitted') {
          let agg: any = null;
          for (const group of allGroupedReports) {
            const r = group.reports.find((r: any) => r.branchId === toDelete.branchId && (r.branchLabel || group.label) === toDelete.periodLabel);
            if (r) { agg = r; break; }
          }
          if (agg) {
            const remainingAdjs = adjustments.filter(a =>
              a.id !== id && a.branchId === toDelete.branchId && a.periodLabel === toDelete.periodLabel &&
              a.description !== 'VAULT DEPOSIT' && !/[→←]/.test(a.description) && !a.targetOwner
            );
            const remainingAllAdjs = adjustments.filter(a => a.id !== id && a.branchId === toDelete.branchId && a.periodLabel === toDelete.periodLabel);
            const adjSnapshot = remainingAllAdjs.map(a => ({ description: a.description, amount: a.amount, target_owner: a.targetOwner ?? null }));
            await supabase.from(DB_TABLES.REMITTANCE_SUBMISSIONS)
              .update({
                [DB_COLUMNS.ADJUSTED_ROI]: agg.netRoi + remainingAdjs.reduce((s, a) => s + a.amount, 0),
                [DB_COLUMNS.ADJUSTMENTS]: adjSnapshot,
              })
              .eq(DB_COLUMNS.ID, sub.id);
          }
        }
      }
    } catch (err) {
      console.error(err);
      playSound('warning');
    }
  };

  const handleTransferAdjustment = async (branchId: string, periodLabel: string) => {
    const raw = parseFloat(adjForm.amount);
    if (!adjTransferFrom || !adjTransferTo || adjTransferFrom === adjTransferTo) return;
    if (!adjForm.description.trim() || isNaN(raw) || raw <= 0) return;
    setIsSavingAdj(true);
    try {
      const reason = adjForm.description.trim().toUpperCase();
      const [{ data: d1, error: e1 }, { data: d2, error: e2 }] = await Promise.all([
        supabase.from(DB_TABLES.REMITTANCE_ADJUSTMENTS)
          .insert({ branch_id: branchId, period_label: periodLabel, description: `${reason} → ${adjTransferTo}`, amount: -raw, target_owner: adjTransferFrom, added_by: addedBy || null })
          .select().single(),
        supabase.from(DB_TABLES.REMITTANCE_ADJUSTMENTS)
          .insert({ branch_id: branchId, period_label: periodLabel, description: `${reason} ← ${adjTransferFrom}`, amount: raw, target_owner: adjTransferTo, added_by: addedBy || null })
          .select().single(),
      ]);
      if (e1) throw e1;
      if (e2) throw e2;
      setAdjustments(prev => [
        ...prev,
        { id: d1.id, branchId: d1.branch_id, periodLabel: d1.period_label, description: d1.description, amount: Number(d1.amount), targetOwner: adjTransferFrom, addedBy: addedBy || null, createdAt: d1.created_at },
        { id: d2.id, branchId: d2.branch_id, periodLabel: d2.period_label, description: d2.description, amount: Number(d2.amount), targetOwner: adjTransferTo, addedBy: addedBy || null, createdAt: d2.created_at },
      ]);
      setAdjForm({ description: '', amount: '' });
      setAdjTransferFrom('');
      setAdjTransferTo('');
      setAdjFormKey(null);
      playSound('success');
    } catch (err) {
      console.error(err);
      playSound('warning');
    } finally {
      setIsSavingAdj(false);
    }
  };

  const handleMarkAllRemitted = async () => {
    setMarkAllConfirm(false);
    setIsReviewing(true);
    try {
      const now = getTrueISOString();
      for (const { report, group, sub } of quickProcessItems) {
        const periodLabel = report.branchLabel || group.label;
        const rowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === periodLabel);
        const snapshotAdj = rowAdj
          .filter(a => a.description !== 'VAULT DEPOSIT' && !/[→←]/.test(a.description) && !a.targetOwner)
          .reduce((s, a) => s + a.amount, 0);
        const adjSnapshot = rowAdj.map(a => ({ description: a.description, amount: a.amount, target_owner: a.targetOwner ?? null }));
        const noteKey = `${report.branchId}::${periodLabel}`;
        const snapshot = {
          gross_sales: report.grossSales,
          [DB_COLUMNS.ADJUSTED_ROI]: report.netRoi + snapshotAdj,
          [DB_COLUMNS.SALARY]: report.totalStaffPay,
          [DB_COLUMNS.EXPENSES]: report.totalExpenses,
          [DB_COLUMNS.NOTES]: branchNotes[noteKey] ?? null,
          [DB_COLUMNS.ADJUSTMENTS]: adjSnapshot,
        };
        if (sub?.id) {
          await supabase.from(DB_TABLES.REMITTANCE_SUBMISSIONS)
            .update({ status: 'approved', reviewed_at: now, ...snapshot })
            .eq(DB_COLUMNS.ID, sub.id);
          setSubmissions(prev => prev.map(s => s.id === sub.id ? { ...s, status: 'approved' } : s));
        } else {
          const { data } = await supabase.from(DB_TABLES.REMITTANCE_SUBMISSIONS)
            .insert({ branch_id: report.branchId, period_label: periodLabel, status: 'approved', submitted_at: now, reviewed_at: now, ...snapshot })
            .select().single();
          if (data) setSubmissions(prev => [mapSubmission(data), ...prev]);
        }
      }
      playSound('success');
    } catch (err) {
      console.error(err);
      playSound('warning');
    } finally {
      setIsReviewing(false);
    }
  };

  const handleSaveNote = async (branchId: string, periodLabel: string, note: string) => {
    const key = `${branchId}::${periodLabel}`;
    setSavingNoteKey(key);
    try {
      await supabase.from('remittance_notes').upsert(
        { branch_id: branchId, period_label: periodLabel, note: note.trim(), updated_at: getTrueISOString() },
        { onConflict: 'branch_id,period_label' }
      );
      setBranchNotes(prev => ({ ...prev, [key]: note.trim() }));
      // Sync notes snapshot on the submission if it's already approved
      const sub = subLookup[key];
      if (sub?.status === 'approved' || sub?.status === 'remitted') {
        await supabase.from(DB_TABLES.REMITTANCE_SUBMISSIONS)
          .update({ [DB_COLUMNS.NOTES]: note.trim() || null })
          .eq(DB_COLUMNS.ID, sub.id);
      }
    } catch (e) { console.error('Note save error', e); playSound('warning'); }
    finally { setSavingNoteKey(null); }
  };

  // Backfill gross_sales + adjusted_roi on approved submissions visible in the current
  // loaded window. Pass a branchId to scope to a single branch, or omit for all branches.
  // Run once per branch (or globally) after deploying the snapshot columns migration.
  const handleBackfillSnapshots = async (branchId?: string) => {
    if (isBackfilling) return;
    setIsBackfilling(true);
    setBackfillProgress(null);
    playSound('click');
    const toUpdate: { subId: string; grossSales: number; salary: number; expenses: number; adjustedRoi: number; notes: string | null; adjSnapshot: any[] }[] = [];
    allGroupedReports.forEach(group => {
      group.reports.forEach((report: any) => {
        if (branchId && report.branchId !== branchId) return;
        const effLabel = report.branchLabel || group.label;
        const sub = subLookup[`${report.branchId}::${effLabel}`];
        if (!sub || sub.status !== 'approved') return;
        const rowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === effLabel);
        const snapshotAdj = rowAdj
          .filter(a => a.description !== 'VAULT DEPOSIT' && !/[→←]/.test(a.description) && !a.targetOwner)
          .reduce((s, a) => s + a.amount, 0);
        const adjSnapshot = rowAdj.map(a => ({ description: a.description, amount: a.amount, target_owner: a.targetOwner ?? null }));
        const noteKey = `${report.branchId}::${effLabel}`;
        toUpdate.push({
          subId: sub.id,
          grossSales: report.grossSales,
          salary: report.totalStaffPay,
          expenses: report.totalExpenses,
          adjustedRoi: report.netRoi + snapshotAdj,
          notes: branchNotes[noteKey] ?? null,
          adjSnapshot,
        });
      });
    });
    setBackfillProgress({ done: 0, total: toUpdate.length });
    let done = 0;
    for (const item of toUpdate) {
      await supabase.from(DB_TABLES.REMITTANCE_SUBMISSIONS)
        .update({
          gross_sales: item.grossSales,
          [DB_COLUMNS.ADJUSTED_ROI]: item.adjustedRoi,
          [DB_COLUMNS.SALARY]: item.salary,
          [DB_COLUMNS.EXPENSES]: item.expenses,
          [DB_COLUMNS.NOTES]: item.notes,
          [DB_COLUMNS.ADJUSTMENTS]: item.adjSnapshot,
        })
        .eq(DB_COLUMNS.ID, item.subId);
      done++;
      setBackfillProgress({ done, total: toUpdate.length });
    }
    setIsBackfilling(false);
    playSound('success');
  };

  const handleAddAdjustment = async (branchId: string, periodLabel: string, adjustedRoi: number) => {
    const raw = parseFloat(adjForm.amount);
    if (!adjForm.description.trim() || isNaN(raw) || raw === 0) return;
    if (isVaultDeposit && Math.abs(raw) > adjustedRoi) { playSound('warning'); return; }
    const amt = adjFormMode === 'deduct' ? -Math.abs(raw) : Math.abs(raw);
    setIsSavingAdj(true);
    try {
      const targetOwnerVal = isVaultDeposit ? null : (adjTargetOwner || null);
      const { data, error } = await supabase
        .from(DB_TABLES.REMITTANCE_ADJUSTMENTS)
        .insert({
          branch_id: branchId,
          period_label: periodLabel,
          description: adjForm.description.trim().toUpperCase(),
          amount: amt,
          target_owner: targetOwnerVal,
          added_by: addedBy || null,
        })
        .select().single();
      if (error) throw error;
      setAdjustments(prev => [...prev, {
        id: data.id, branchId: data.branch_id, periodLabel: data.period_label,
        description: data.description, amount: Number(data.amount),
        targetOwner: data.target_owner || null,
        addedBy: data.added_by || null,
        createdAt: data.created_at,
      }]);

      // Sync snapshot columns on the submission if it's already approved
      const sub = subLookup[`${branchId}::${periodLabel}`];
      if (sub?.status === 'approved' || sub?.status === 'remitted') {
        let agg: any = null;
        for (const group of allGroupedReports) {
          const r = group.reports.find((r: any) => r.branchId === branchId && (r.branchLabel || group.label) === periodLabel);
          if (r) { agg = r; break; }
        }
        if (agg) {
          const prevAdjTotal = adjustments
            .filter(a => a.branchId === branchId && a.periodLabel === periodLabel && a.description !== 'VAULT DEPOSIT' && !/[→←]/.test(a.description) && !a.targetOwner)
            .reduce((s, a) => s + a.amount, 0);
          const newContrib = (data.description !== 'VAULT DEPOSIT' && !/[→←]/.test(data.description) && !targetOwnerVal) ? amt : 0;
          // Build new adjustments snapshot — include the newly inserted entry
          const allPeriodAdjs = [
            ...adjustments.filter(a => a.branchId === branchId && a.periodLabel === periodLabel),
            { description: data.description, amount: Number(data.amount), targetOwner: data.target_owner ?? null },
          ];
          const adjSnapshot = allPeriodAdjs.map(a => ({ description: a.description, amount: a.amount, target_owner: 'targetOwner' in a ? (a as any).targetOwner : null }));
          await supabase.from(DB_TABLES.REMITTANCE_SUBMISSIONS)
            .update({
              [DB_COLUMNS.ADJUSTED_ROI]: agg.netRoi + prevAdjTotal + newContrib,
              [DB_COLUMNS.ADJUSTMENTS]: adjSnapshot,
            })
            .eq(DB_COLUMNS.ID, sub.id);
        }
      }

      // If this is a vault deposit, also write to vault_transactions + update vault_balance
      if (isVaultDeposit) {
        const depositAmt = Math.abs(raw);
        const vault = vaultRows[branchId];
        const liveBalance = vault?.balance ?? 0;
        const newBalance = liveBalance + depositAmt;
        const todayManilaDate = getManilaTodayStr();
        const timestamp = `${todayManilaDate}T23:59:30+08:00`;
        const txId = `vault_admin_deposit_${branchId}_${todayManilaDate}`;
        setSavingDepositKey(rKeyRef.current);
        await Promise.all([
          supabase.from(DB_TABLES.VAULT_TRANSACTIONS).upsert({
            [DB_COLUMNS.ID]: txId,
            [DB_COLUMNS.BRANCH_ID]: branchId,
            [DB_COLUMNS.TYPE]: 'ADMIN_DEPOSIT',
            [DB_COLUMNS.AMOUNT]: depositAmt,
            [DB_COLUMNS.NAME]: 'VAULT DEPOSIT (REMITTANCE)',
            [DB_COLUMNS.TIMESTAMP]: timestamp,
            [DB_COLUMNS.PERFORMED_BY]: addedBy ?? 'SUPERADMIN',
          }, { onConflict: DB_COLUMNS.ID }),
          supabase.from(DB_TABLES.BRANCH_VAULTS).upsert({
            [DB_COLUMNS.BRANCH_ID]: branchId,
            [DB_COLUMNS.VAULT_BALANCE]: newBalance,
          }, { onConflict: DB_COLUMNS.BRANCH_ID }),
        ]);
        setVaultRows(prev => ({ ...prev, [branchId]: { ...prev[branchId], balance: newBalance } }));
        setSavingDepositKey(null);
        onRefresh?.();
      }

      setAdjForm({ description: '', amount: '' });
      setAdjTargetOwner('');
      setIsVaultDeposit(false);
      setAdjFormKey(null);
      playSound('success');
    } catch (err) {
      console.error(err);
      playSound('warning');
    } finally {
      setIsSavingAdj(false);
    }
  };

  // Ref to track current rKey inside handleAddAdjustment closure
  const rKeyRef = React.useRef('');

  // Exclude test branches unless explicitly opted in
  const activeBranches = useMemo(() =>
    branches.filter(b => b.isEnabled && (includeTestBranches || !/^test/i.test(b.name.trim()))),
    [branches, includeTestBranches]
  );

  // Shared O(1) branch lookup — used by useMemos and render to avoid O(n) find inside loops
  const branchById = useMemo(() => new Map(branches.map(b => [b.id, b])), [branches]);

  // Returns the ownership snapshot that was in effect on the given period end date.
  // ownersHistory entries: { effectiveDate: string, owners: [...] }[]
  // Each entry records what the owners became starting from effectiveDate.
  // We pick the latest entry whose effectiveDate ≤ periodDate, falling back to branch.owners.
  const getEffectiveOwners = useCallback((branch: Branch, periodDate: Date): { name: string; percentage: number }[] => {
    const history = branch.ownersHistory || [];
    const fallback = Array.isArray(branch.owners) ? branch.owners : [];
    if (history.length === 0) return fallback;
    const sorted = [...history].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    let result: { name: string; percentage: number }[] = fallback;
    for (const entry of sorted) {
      const entryDate = new Date(entry.effectiveDate + 'T00:00:00');
      if (entryDate <= periodDate) result = Array.isArray(entry.owners) ? entry.owners : result;
    }
    return result;
  }, []);

  const allGroupedReports = useMemo(() => {
    const groups: Record<string, { label: string; weekEnd: Date; cutoffDay: number; branchAggregates: Record<string, any> }> = {};
    const now = getTrueDate();
    const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    salesReports.forEach(report => {
      const branch = branchById.get(report.branchId);
      if (!branch || !branch.isEnabled) return;
      const date = parseDate(report.reportDate);
      const { label, weekStart, weekEnd } = getWeekRange(date, branch);
      const weekStartDate = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate());
      if (weekStartDate > todayDate) return;
      const key = weekStart.getTime().toString();

      const cutoffDay = weekEnd.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
      if (!groups[key]) groups[key] = { label, weekEnd, cutoffDay, branchAggregates: {} };
      if (weekEnd > groups[key].weekEnd) groups[key].weekEnd = weekEnd;

      if (!groups[key].branchAggregates[report.branchId]) {
        groups[key].branchAggregates[report.branchId] = {
          branchId: report.branchId, branchName: branch.name, owners: getEffectiveOwners(branch, weekEnd),
          groupLevy: branch.groupLevy || null,
          grossSales: 0, totalStaffPay: 0, totalExpenses: 0, totalVaultProvision: 0, netRoi: 0,
          reportIds: [],
          dailyReports: [] as { reportDate: string; grossSales: number }[],
          branchLabel: label,
        };
      }

      const agg = groups[key].branchAggregates[report.branchId];
      agg.grossSales          += report.grossSales || 0;
      agg.totalStaffPay       += report.totalStaffPay || 0;
      agg.totalExpenses       += report.totalExpenses || 0;
      agg.totalVaultProvision += report.totalVaultProvision || 0;
      agg.netRoi              += report.netRoi || 0;
      agg.reportIds.push(report.id);
      agg.dailyReports.push({ reportDate: report.reportDate, grossSales: report.grossSales || 0 });
    });

    return Object.keys(groups)
      .sort((a, b) => Number(b) - Number(a))
      .map(key => ({
        label: groups[key].label,
        weekEnd: groups[key].weekEnd,
        cutoffDay: groups[key].cutoffDay,
        reports: Object.values(groups[key].branchAggregates)
          .sort((a: any, b: any) => a.branchName.localeCompare(b.branchName))
      }));
  }, [salesReports, branchById, activeBranches]);

  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const cutoffTabs = useMemo(() => {
    const dayMap: Record<number, Set<string>> = {};
    activeBranches.forEach(b => {
      const cutoff = Number(b.weeklyCutoff ?? 0);
      if (!dayMap[cutoff]) dayMap[cutoff] = new Set();
      dayMap[cutoff].add(b.id);
    });
    return Object.entries(dayMap)
      .map(([day, ids]) => ({ day: Number(day), label: DAYS[Number(day)], count: ids.size }))
      .sort((a, b) => b.count - a.count);
  }, [branches]);

  // Pre-build submission lookup to avoid O(n²) scans
  const subLookup = useMemo(() => {
    const map: Record<string, RemittanceSubmission> = {};
    submissions.forEach(s => { map[`${s.branchId}::${normLabel(s.periodLabel)}`] = s; });
    return map;
  }, [submissions]);

  // Branches whose most-recent completed period has no approved submission
  const lastWeekUnremittedIds = useMemo(() => {
    const selectedCutoffs = selectedPeriods.map(Number);
    const now = getTrueDate();
    const ids = new Set<string>();
    activeBranches.forEach(branch => {
      if (selectedCutoffs.length > 0 && !selectedCutoffs.includes(Number(branch.weeklyCutoff ?? 0))) return;
      // allGroupedReports is sorted most-recent first
      for (const group of allGroupedReports) {
        const branchReport = group.reports.find((r: any) => r.branchId === branch.id);
        if (!branchReport) continue;
        if (group.weekEnd >= now) continue; // skip current / future
        // Use per-branch label (branchLabel) — group.label may come from a different branch
        // that shares the same weekStart timestamp but has a different weekEnd.
        const effLabel = branchReport.branchLabel || group.label;
        const sub = subLookup[`${branch.id}::${effLabel}`];
        const isRemitted = sub?.status === 'approved' || sub?.status === 'remitted';
        if (!sub || !isRemitted) ids.add(branch.id);
        break; // only the first (most-recent) completed period matters
      }
    });
    return ids;
  }, [allGroupedReports, subLookup, branches, selectedPeriods]);

  // Branches whose most-recent completed period has been remitted (approved)
  const lastWeekSubmittedIds = useMemo(() => {
    const selectedCutoffs = selectedPeriods.map(Number);
    const now = getTrueDate();
    const ids = new Set<string>();
    activeBranches.forEach(branch => {
      if (selectedCutoffs.length > 0 && !selectedCutoffs.includes(Number(branch.weeklyCutoff ?? 0))) return;
      for (const group of allGroupedReports) {
        const branchReport = group.reports.find((r: any) => r.branchId === branch.id);
        if (!branchReport) continue;
        if (group.weekEnd >= now) continue;
        const effLabel = branchReport.branchLabel || group.label;
        const sub = subLookup[`${branch.id}::${effLabel}`];
        if (sub?.status === 'approved' || sub?.status === 'remitted') ids.add(branch.id);
        break;
      }
    });
    return ids;
  }, [allGroupedReports, subLookup, branches, selectedPeriods]);

  // Branch summary for the branch list view — respects cutoff filter
  const branchSummaries = useMemo(() => {
    const selectedCutoffs = selectedPeriods.map(Number);
    const now = getTrueDate();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const map: Record<string, BranchSummary> = {};
    // allGroupedReports is sorted most-recent first.
    // We only use a completed week (weekEnd < today) as the "latest" snapshot — branches
    // that already have day-1 reports for the current in-progress week would otherwise
    // show the new week's label even though the previous week is still pending.
    const latestSeen = new Set<string>();
    allGroupedReports.forEach(group => {
      const weekEndMidnight = new Date(group.weekEnd.getFullYear(), group.weekEnd.getMonth(), group.weekEnd.getDate());
      const weekCompleted = weekEndMidnight < todayMidnight;
      group.reports.forEach((r: any) => {
        const branchObj = branchById.get(r.branchId);
        const branchCutoff = Number(branchObj?.weeklyCutoff ?? 0);
        if (selectedCutoffs.length > 0 && !selectedCutoffs.includes(branchCutoff)) return;
        if (!map[r.branchId]) {
          map[r.branchId] = { branchId: r.branchId, branchName: r.branchName, cutoffDay: branchCutoff, totalPeriods: 0, pending: 0, approved: 0, rejected: 0, totalRoi: 0, grossSales: 0, totalStaffPay: 0, totalExpenses: 0, latestPeriodRoi: 0, latestPeriodLabel: '', latestGrossSales: 0, latestStaffPay: 0, latestExpenses: 0, latestVaultProvision: 0, latestAdjustments: [], latestOwnerShares: [], owners: Array.isArray(branchObj?.owners) ? branchObj.owners : [] };
        }
        map[r.branchId].totalPeriods += 1;
        map[r.branchId].totalRoi += r.netRoi || 0;
        map[r.branchId].grossSales += r.grossSales || 0;
        map[r.branchId].totalStaffPay += r.totalStaffPay || 0;
        map[r.branchId].totalExpenses += r.totalExpenses || 0;
        const effLabel = r.branchLabel || group.label;
        const sub = subLookup[`${r.branchId}::${effLabel}`];
        if (sub?.status === 'approved' || sub?.status === 'remitted') map[r.branchId].approved += 1;
        else if (sub?.status === 'rejected') map[r.branchId].rejected += 1;
        else map[r.branchId].pending += 1;
        // Only snapshot financials from a fully-completed week so the label always
        // reflects a settled period, not today's partial in-progress data.
        if (!latestSeen.has(r.branchId) && weekCompleted) {
          latestSeen.add(r.branchId);
          map[r.branchId].latestPeriodRoi = r.netRoi || 0;
          map[r.branchId].latestPeriodLabel = effLabel;
          map[r.branchId].latestGrossSales = r.grossSales || 0;
          map[r.branchId].latestStaffPay = r.totalStaffPay || 0;
          map[r.branchId].latestExpenses = r.totalExpenses || 0;
          map[r.branchId].latestVaultProvision = r.totalVaultProvision || 0;
          const branchAdjs = adjustments.filter(a => a.branchId === r.branchId && a.periodLabel === effLabel);
          const globalAdjs = branchAdjs.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT');
          const ownerAdjs  = branchAdjs.filter(a => !!a.targetOwner && a.description !== 'VAULT DEPOSIT');
          map[r.branchId].latestAdjustments = globalAdjs.map(a => ({ description: a.description || 'Adjustment', amount: a.amount }));
          const globalAdjSum = globalAdjs.reduce((s, a) => s + a.amount, 0);
          const adjustedRoi = (r.netRoi || 0) + globalAdjSum;
          const levy = branchObj?.groupLevy as { name?: string; percentage?: number } | null;
          const levyCut = levy ? Math.max(0, adjustedRoi) * ((Number(levy.percentage) || 0) / 100) : 0;
          const distributableRoi = adjustedRoi - levyCut;
          map[r.branchId].latestOwnerShares = (Array.isArray(branchObj?.owners) ? branchObj!.owners : []).map((o: { name: string; percentage: number }) => {
            const ownerAdj = ownerAdjs.filter(a => a.targetOwner === o.name).reduce((s, a) => s + a.amount, 0);
            return { name: o.name, percentage: o.percentage, share: distributableRoi * (o.percentage / 100) + ownerAdj };
          });
        }
      });
    });
    return Object.values(map).sort((a, b) => a.branchName.localeCompare(b.branchName));
  }, [allGroupedReports, subLookup, selectedPeriods, branchById, adjustments]);

  // ── Early remitter rankings (scoped to the active cutoff-day filter) ─────────
  const branchRankings = useMemo(() => {
    const now = getTrueDate();
    const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const parsePeriodEnd = (label: string, refYear: number): Date | null => {
      // Label format: "Jul 6 — Jul 12" (em dash) — split on em dash or regular hyphen
      const parts = label.split(/\s*[—–-]\s*/);
      if (parts.length < 2) return null;
      const endStr = parts[parts.length - 1].trim();
      const d = new Date(`${endStr} ${refYear}`);
      return isNaN(d.getTime()) ? null : d;
    };

    const selectedCutoffs = selectedPeriods.map(Number);

    // Build a map of branchId → most recent COMPLETED period label (weekEnd < today).
    // allGroupedReports is sorted most-recent first, so first match wins.
    const branchLatestDuePeriod: Record<string, string> = {};
    for (const group of allGroupedReports) {
      const groupEnd = new Date(group.weekEnd.getFullYear(), group.weekEnd.getMonth(), group.weekEnd.getDate());
      if (groupEnd >= todayDate) continue; // skip current / future periods
      if (selectedCutoffs.length > 0 && !selectedCutoffs.includes(group.cutoffDay)) continue;
      for (const report of group.reports as any[]) {
        if (!branchLatestDuePeriod[report.branchId]) {
          branchLatestDuePeriod[report.branchId] = group.label;
        }
      }
    }

    // Build a map of "branchId::periodLabel" → netRoi from allGroupedReports
    const periodRoiMap: Record<string, number> = {};
    for (const group of allGroupedReports) {
      for (const report of group.reports as any[]) {
        periodRoiMap[`${report.branchId}::${group.label}`] = report.netRoi ?? 0;
      }
    }

    // Build a set of branchIds that have submitted their most recent due period.
    // Branches that are overdue on the latest period are excluded entirely.
    const subLookupLocal = new Set(
      submissions
        .filter(s => s.status === 'approved' || s.status === 'remitted')
        .map(s => `${s.branchId}::${s.periodLabel}`)
    );
    const qualifiedBranchIds = new Set(
      Object.entries(branchLatestDuePeriod)
        .filter(([branchId, label]) => {
          if (!subLookupLocal.has(`${branchId}::${label}`)) return false;
          // Also require the latest period had something to actually remit
          const roi = periodRoiMap[`${branchId}::${label}`] ?? 0;
          return roi > 0;
        })
        .map(([branchId]) => branchId)
    );

    // Rank only by the most recent completed period submission per branch.
    const results: { branchId: string; branchName: string; daysLate: number; periodLabel: string; submittedAt: string }[] = [];

    for (const branchId of qualifiedBranchIds) {
      const latestLabel = branchLatestDuePeriod[branchId];
      const sub = submissions.find(
        s => s.branchId === branchId &&
             s.periodLabel === latestLabel &&
             (s.status === 'approved' || s.status === 'remitted')
      );
      if (!sub) continue;
      const submittedDate = new Date(sub.submittedAt);
      const periodEnd = parsePeriodEnd(latestLabel, submittedDate.getFullYear());
      if (!periodEnd) continue;
      const submittedDay = new Date(submittedDate.getFullYear(), submittedDate.getMonth(), submittedDate.getDate());
      const periodEndDay  = new Date(periodEnd.getFullYear(), periodEnd.getMonth(), periodEnd.getDate());
      const daysLate = Math.round((submittedDay.getTime() - periodEndDay.getTime()) / 86_400_000);
      results.push({
        branchId,
        branchName: branchById.get(branchId)?.name ?? branchId,
        daysLate,
        periodLabel: latestLabel,
        submittedAt: sub.submittedAt,
      });
    }

    return results
      .sort((a, b) => a.daysLate - b.daysLate || a.submittedAt.localeCompare(b.submittedAt))
      .map((item, idx) => ({
        branchId: item.branchId,
        branchName: item.branchName,
        avgDaysLate: item.daysLate,
        fastestDaysLate: item.daysLate,
        submissionCount: 1,
        periodLabel: item.periodLabel,
        rank: idx + 1,
      }));
  }, [submissions, branches, selectedPeriods, allGroupedReports]);

  // Effective branch filter: use activeBranchId when in detail view, otherwise use manual selection
  const effectiveBranchIds = activeBranchId ? [activeBranchId] : selectedBranchIds;

  const displayGroups = useMemo(() => {
    const selectedCutoffDays = selectedPeriods.map(Number);
    // Cutoff filter only applies on the branch list view — detail view must show all periods for the branch
    let groups = (selectedCutoffDays.length === 0 || activeBranchId) ? allGroupedReports : allGroupedReports.filter(g => selectedCutoffDays.includes(g.cutoffDay));
    if (effectiveBranchIds.length > 0) {
      groups = groups.map(g => ({
        ...g,
        reports: g.reports.filter((r: any) => effectiveBranchIds.includes(r.branchId))
      })).filter(g => g.reports.length > 0);
    }
    if (statusFilter !== 'ALL' && !activeBranchId) {
      groups = groups.map(g => ({
        ...g,
        reports: g.reports.filter((r: any) => {
          const sub = subLookup[`${r.branchId}::${g.label}`];
          const status = sub?.status ?? null;
          if (statusFilter === 'none') return status === null || status === 'submitted' || status === 'validated';
          if (statusFilter === 'for_verification') return status === 'for_verification';
          if (statusFilter === 'approved') return status === 'approved' || status === 'remitted';
          return status === statusFilter;
        })
      })).filter(g => g.reports.length > 0);
    }
    if (levyOnly) {
      groups = groups.map(g => ({
        ...g,
        reports: g.reports.filter((r: any) => !!r.groupLevy),
      })).filter(g => g.reports.length > 0);
    }
    if (negativeOnly) {
      groups = groups.map(g => ({
        ...g,
        reports: g.reports.filter((r: any) => {
          const rowAdj = adjustments.filter(a => a.branchId === r.branchId && a.periodLabel === g.label);
          const totalGlobalAdj = rowAdj.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
          return (r.netRoi + totalGlobalAdj) < 0;
        }),
      })).filter(g => g.reports.length > 0);
    }
    if (branchSearch.trim()) {
      const q = branchSearch.trim().toLowerCase();
      groups = groups.map(g => ({
        ...g,
        reports: g.reports.filter((r: any) => {
          if (r.branchName.toLowerCase().includes(q)) return true;
          if (g.label.toLowerCase().includes(q)) return true;
          if ((r.owners || []).some((o: any) => o.name.toLowerCase().includes(q))) return true;
          const sub = subLookup[`${r.branchId}::${g.label}`];
          const statusStr = (sub?.status === 'approved' || sub?.status === 'remitted') ? 'remitted' : sub?.status === 'rejected' ? 'rejected' : sub?.status === 'submitted' ? 'submitted' : 'pending';
          return statusStr.includes(q);
        })
      })).filter(g => g.reports.length > 0);
    }
    const applyLastWeekFilter = (ids: Set<string>) => {
      const now = getTrueDate();
      const seenBranches = new Set<string>();
      const filteredGroups: typeof groups = [];
      for (const group of groups) {
        if (group.weekEnd >= now) continue;
        const matchingReports = group.reports.filter((r: any) => {
          if (!ids.has(r.branchId)) return false;
          if (seenBranches.has(r.branchId)) return false;
          seenBranches.add(r.branchId);
          return true;
        });
        if (matchingReports.length > 0) filteredGroups.push({ ...group, reports: matchingReports });
        if (seenBranches.size === ids.size) break;
      }
      return filteredGroups;
    };
    if (lastWeekOnly && !activeBranchId) return applyLastWeekFilter(lastWeekUnremittedIds);
    if (lastWeekSubmittedOnly && !activeBranchId) return applyLastWeekFilter(lastWeekSubmittedIds);
    return groups;
  }, [allGroupedReports, selectedPeriods, effectiveBranchIds, statusFilter, submissions, branchSearch, levyOnly, negativeOnly, adjustments, activeBranchId, lastWeekOnly, lastWeekUnremittedIds, lastWeekSubmittedOnly, lastWeekSubmittedIds]);

  // Lazy-fetch session_data for all visible cards when drilling into a branch
  useEffect(() => {
    if (!activeBranchId) return; // Only fetch when drilled into a specific branch — prevents URL overflow
    const allReportIds: string[] = [];
    const idToPeriodKey: Record<string, string> = {};
    const newKeys: string[] = [];
    displayGroups.forEach(group => {
      group.reports.forEach((report: any) => {
        const key = `${report.branchId}::${group.label}`;
        if (!paymentTotalsCache[key]) {
          newKeys.push(key);
          (report.reportIds || []).forEach((id: string) => {
            allReportIds.push(id);
            idToPeriodKey[id] = key;
          });
        }
      });
    });
    if (!allReportIds.length || !supabase) return;
    setLoadingPaymentKeys(prev => { const next = new Set(prev); newKeys.forEach(k => next.add(k)); return next; });
    // Batch into chunks of 100 to avoid URL length limit (CORS error on oversized GET requests)
    const CHUNK = 100;
    const chunks: string[][] = [];
    for (let i = 0; i < allReportIds.length; i += CHUNK) chunks.push(allReportIds.slice(i, i + CHUNK));
    Promise.all(chunks.map(chunk =>
      supabase
        .from(DB_TABLES.SALES_REPORTS)
        .select(`${DB_COLUMNS.ID}, ${DB_COLUMNS.SESSION_DATA}`)
        .in(DB_COLUMNS.ID, chunk)
        .then(({ data }) => data || [])
    )).then(results => {
      // Always clear loading keys — even on failure — so skeleton doesn't persist
      setLoadingPaymentKeys(prev => { const next = new Set(prev); newKeys.forEach(k => next.delete(k)); return next; });
      const allRows = results.flat();
      const totals: Record<string, { cash: number; gcash: number }> = {};
      allRows.forEach(row => {
        const key = idToPeriodKey[row[DB_COLUMNS.ID]];
        if (!key) return;
        if (!totals[key]) totals[key] = { cash: 0, gcash: 0 };
        const sessions: any[] = typeof row[DB_COLUMNS.SESSION_DATA] === 'string'
          ? JSON.parse(row[DB_COLUMNS.SESSION_DATA])
          : (row[DB_COLUMNS.SESSION_DATA] || []);
        sessions.forEach(t => {
          const total = Number(t.total || 0);
          if (t.paymentMethod === 'GCASH') totals[key].gcash += total;
          else totals[key].cash += total;
        });
      });
      setPaymentTotalsCache(prev => ({ ...prev, ...totals }));
    }).catch(() => {
      setLoadingPaymentKeys(prev => { const next = new Set(prev); newKeys.forEach(k => next.delete(k)); return next; });
    });
  }, [activeBranchId, displayGroups.length]);

  // Pending branches for the quick-process strip (respects period + branch filter, ignores status filter)
  const quickProcessItems = useMemo(() => {
    const selectedCutoffDays2 = selectedPeriods.map(Number);
    let groups = selectedCutoffDays2.length === 0 ? allGroupedReports : allGroupedReports.filter(g => selectedCutoffDays2.includes(g.cutoffDay));
    if (effectiveBranchIds.length > 0) {
      groups = groups.map(g => ({ ...g, reports: g.reports.filter((r: any) => effectiveBranchIds.includes(r.branchId)) })).filter(g => g.reports.length > 0);
    }
    const items: { report: any; group: any; sub: RemittanceSubmission | undefined; adjustedRoi: number }[] = [];
    groups.forEach(group => {
      group.reports.forEach((report: any) => {
        const effLabel = report.branchLabel || group.label;
        const sub = subLookup[`${report.branchId}::${effLabel}`];
        if (sub?.status === 'approved' || sub?.status === 'remitted' || sub?.status === 'rejected') return;
        const rowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === effLabel);
        const totalGlobalAdj = rowAdj.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
        items.push({ report, group, sub, adjustedRoi: report.netRoi + totalGlobalAdj });
      });
    });
    return items;
  }, [allGroupedReports, selectedPeriods, effectiveBranchIds, subLookup, adjustments]);

  const handleExportPDF = () => {
    playSound('click');
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const dateStr = getTrueDate().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
      const p = (n: number) => `₱${n.toLocaleString()}`;

      // Document header
      doc.setFontSize(18);
      doc.setTextColor(15, 23, 42);
      doc.text('WEEKLY REMITTANCES REPORT', 14, 20);
      doc.setFontSize(10);
      doc.setTextColor(100, 116, 139);
      doc.text('Owner Distribution & Remittance Summary', 14, 27);
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(`Generated: ${dateStr}`, pageWidth - 14, 20, { align: 'right' });

      // Consolidated accumulators
      let totalGross = 0, totalSalary = 0, totalExpenses = 0, totalVault = 0, totalNet = 0, totalAdjRoi = 0;

      let currentY = 35;
      let tableRendered = false;

      displayGroups.forEach((group) => {
        // Only export pending and remitted branches (exclude "nothing to remit")
        const exportReports = group.reports.filter((report: any) => {
          const sub = subLookup[`${report.branchId}::${group.label}`];
          const rowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === group.label);
          const totalAdj = rowAdj.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
          if (!sub && report.netRoi + totalAdj <= 0) return false;
          return true;
        });
        if (exportReports.length === 0) return;

        if (tableRendered) currentY = (doc as any).lastAutoTable.finalY + 12;

        // Period section label
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text(group.label.toUpperCase(), 14, currentY);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text(`${exportReports.length} branch${exportReports.length !== 1 ? 'es' : ''}`, 14 + doc.getTextWidth(group.label.toUpperCase()) + 4, currentY);

        // Collect unique owner names for this period
        const ownerNames: string[] = [];
        exportReports.forEach((report: any) => {
          report.owners?.forEach((o: any) => {
            if (!ownerNames.includes(o.name)) ownerNames.push(o.name);
          });
        });

        const hasLevy = exportReports.some((r: any) => r.groupLevy);
        const head = [
          'Branch', 'Gross', 'Salary', 'Expenses', 'Vault', 'Net ROI', 'Adj.', 'Adj. ROI',
          ...(hasLevy ? ['Levy'] : []),
          ...ownerNames,
          'Status'
        ];
        const statusColIdx = head.length - 1;

        const body = exportReports.map((report: any) => {
          const rowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === group.label);
          const globalAdj = rowAdj.filter(a => !a.targetOwner).reduce((s, a) => s + a.amount, 0);
          const ownerAdj = rowAdj.filter(a => !!a.targetOwner && a.description !== 'VAULT DEPOSIT');
          const adjustedRoi = report.netRoi + globalAdj;
          const levy = report.groupLevy as { name: string; percentage: number } | null;
          const levyCut = levy ? Math.max(0, adjustedRoi) * (levy.percentage / 100) : 0;
          const distributableRoi = adjustedRoi - levyCut;
          const sub = subLookup[`${report.branchId}::${group.label}`];
          const status = (sub?.status === 'approved' || sub?.status === 'remitted') ? 'REMITTED' : sub?.status === 'rejected' ? 'REJECTED' : sub?.status === 'submitted' ? 'SUBMITTED' : 'PENDING';

          totalGross    += report.grossSales;
          totalSalary   += report.totalStaffPay;
          totalExpenses += report.totalExpenses;
          totalVault    += report.totalVaultProvision;
          totalNet      += report.netRoi;
          totalAdjRoi   += adjustedRoi;

          return [
            report.branchName.replace('BRANCH - ', ''),
            p(report.grossSales), p(report.totalStaffPay), p(report.totalExpenses), p(report.totalVaultProvision),
            p(report.netRoi), globalAdj !== 0 ? p(globalAdj) : '—', p(adjustedRoi),
            ...(hasLevy ? [levy ? p(-levyCut) : '—'] : []),
            ...ownerNames.map(name => {
              const owner = report.owners?.find((o: any) => o.name === name);
              if (!owner) return '—';
              const totalPct = (report.owners || []).reduce((s: number, o: any) => s + (o.percentage || 0), 0) || 100;
              const ot = ownerAdj.filter(a => a.targetOwner === name).reduce((s, a) => s + a.amount, 0);
              return p(distributableRoi * (owner.percentage / totalPct) + ot);
            }),
            status
          ];
        });

        // Build column styles dynamically
        const colStyles: Record<number, any> = {
          0: { fontStyle: 'bold', cellWidth: 36 },
          1: { halign: 'right' }, 2: { halign: 'right' },
          3: { halign: 'right' }, 4: { halign: 'right' },
          5: { halign: 'right' }, 6: { halign: 'right' },
          7: { halign: 'right', fontStyle: 'bold' },
        };
        let ci = 8;
        if (hasLevy) { colStyles[ci] = { halign: 'right' }; ci++; }
        ownerNames.forEach((_, i) => { colStyles[ci + i] = { halign: 'right' }; });
        colStyles[statusColIdx] = { halign: 'center', fontStyle: 'bold' };

        autoTable(doc, {
          startY: currentY + 4,
          head: [head],
          body,
          theme: 'grid',
          styles: { fontSize: 8, cellPadding: 3, font: 'helvetica', valign: 'middle' },
          headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'center' },
          columnStyles: colStyles,
          didParseCell: (data: any) => {
            if (data.section === 'body' && data.column.index === statusColIdx) {
              const val = data.cell.raw;
              if (val === 'REMITTED')  data.cell.styles.textColor = [5, 150, 105];
              else if (val === 'REJECTED')  data.cell.styles.textColor = [220, 38, 38];
              else if (val === 'SUBMITTED') data.cell.styles.textColor = [99, 102, 241];
              else                          data.cell.styles.textColor = [100, 116, 139];
            }
          }
        });
        tableRendered = true;
      });

      // Consolidated totals summary
      const finalY = (doc as any).lastAutoTable.finalY + 12;
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text('CONSOLIDATED TOTALS:', 14, finalY);
      doc.setFont('helvetica', 'normal');

      autoTable(doc, {
        body: [
          ['Total Gross Sales',      p(totalGross)],
          ['Total Salary',           p(totalSalary)],
          ['Total Expenses',         p(totalExpenses)],
          ['Total Vault Provision',  p(totalVault)],
          ['Total Net ROI',          p(totalNet)],
          ['Total Adjusted ROI',     p(totalAdjRoi)],
        ],
        startY: finalY + 5,
        theme: 'plain',
        styles: { fontSize: 9, cellPadding: 2 },
        columnStyles: {
          0: { fontStyle: 'bold', cellWidth: 50 },
          1: { halign: 'left', fontStyle: 'bold' }
        }
      });

      doc.save(`Weekly_Remittances_${getManilaTodayStr()}.pdf`);
      playSound('success');
    } catch (err) {
      console.error('PDF export failed:', err);
      playSound('warning');
    }
  };

  // The most recent period label across all grouped reports (for email report context)
  const latestPeriodLabel: string | undefined = allGroupedReports[0]?.label;

  // Preview data — mirrors the edge function's classification logic so the user
  // can see exactly what will be in the email before sending.
  const emailPreview = useMemo(() => {
    const now = getTrueDate();
    const rows: Array<{
      name: string; period: string;
      status: 'remitted' | 'pending' | 'no_data' | 'nothing_to_remit';
      distributableRoi: number;
      ownerShares: { name: string; amount: number }[];
    }> = [];

    const selectedCutoffs = selectedPeriods.map(Number);
    for (const branch of activeBranches) {
      if (selectedCutoffs.length > 0 && !selectedCutoffs.includes(Number(branch.weeklyCutoff ?? 0))) continue;
      for (const group of allGroupedReports) {
        const report = group.reports.find((r: any) => r.branchId === branch.id);
        if (!report) continue;
        if (group.weekEnd >= now) continue;

        const effLabel = report.branchLabel || group.label;
        const sub = subLookup[`${branch.id}::${effLabel}`];
        const pureNetRoi = report.netRoi;

        const branchAdjs = adjustments.filter(a => a.branchId === branch.id && a.periodLabel === effLabel);
        const globalAdj  = branchAdjs.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
        const ownerAdjs  = branchAdjs.filter(a => !!a.targetOwner && a.description !== 'VAULT DEPOSIT');
        const adjustedRoi = pureNetRoi + globalAdj;
        const levy = branch.groupLevy as { name?: string; percentage?: number } | null;
        const levyCut = levy ? Math.max(0, adjustedRoi) * ((Number(levy.percentage) || 0) / 100) : 0;
        const distributableRoi = adjustedRoi - levyCut;

        const owners: { name: string; percentage: number }[] = getEffectiveOwners(branch, group.weekEnd);
        const ownerShares = owners.map(o => {
          const base = distributableRoi * (o.percentage / 100);
          const ot = ownerAdjs.filter(a => a.targetOwner === o.name).reduce((s, a) => s + a.amount, 0);
          return { name: o.name, amount: base + ot };
        });

        let status: 'remitted' | 'pending' | 'no_data' | 'nothing_to_remit';
        if (sub?.status === 'approved' || sub?.status === 'remitted')  status = 'remitted';
        else if (pureNetRoi <= 0)        status = 'nothing_to_remit';
        else if (!sub)                   status = 'no_data';
        else                             status = 'pending';

        rows.push({
          name: branch.name.replace(/BRANCH\s*-\s*/i, '').trim(),
          period: effLabel, status, distributableRoi,
          ownerShares: status === 'remitted' ? ownerShares : [],
        });
        break; // most recent completed period only
      }
    }

    // Aggregate owner totals (case-insensitive dedup)
    const ownerMap: Record<string, { displayName: string; amount: number }> = {};
    for (const row of rows) {
      if (row.status !== 'remitted') continue;
      for (const o of row.ownerShares) {
        const key = o.name.trim().toLowerCase();
        if (ownerMap[key]) ownerMap[key].amount += o.amount;
        else ownerMap[key] = { displayName: o.name.trim(), amount: o.amount };
      }
    }

    const remitted       = rows.filter(r => r.status === 'remitted');
    const pending        = rows.filter(r => r.status === 'pending' || r.status === 'no_data');
    const nothingToRemit = rows.filter(r => r.status === 'nothing_to_remit');
    const totalRoi       = remitted.reduce((s, r) => s + r.distributableRoi, 0);
    const ownerEntries   = Object.values(ownerMap).sort((a, b) => b.amount - a.amount);

    return { remitted, pending, nothingToRemit, totalRoi, ownerEntries };
  }, [activeBranches, allGroupedReports, subLookup, adjustments, selectedPeriods]);

  // All approved submissions with computed distributable ROI — the primary data source for Deposits tab
  const remittedDeposits = useMemo(() => {
    const result: { branchId: string; branchName: string; periodLabel: string; amount: number; submittedAt: string }[] = [];
    for (const sub of submissions) {
      if (sub.status !== 'approved') continue;
      const branch = branchById.get(sub.branchId);
      if (!branch) continue;
      const group = allGroupedReports.find(g => g.label === sub.periodLabel);
      if (!group) continue;
      const report = (group.reports as any[]).find((r: any) => r.branchId === sub.branchId);
      if (!report) continue;
      const branchAdjs = adjustments.filter(a => a.branchId === sub.branchId && a.periodLabel === sub.periodLabel);
      const globalAdj = branchAdjs.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
      const adjustedRoi = report.netRoi + globalAdj;
      const levy = branch.groupLevy as { name?: string; percentage?: number } | null;
      const levyCut = levy ? Math.max(0, adjustedRoi) * ((Number(levy.percentage) || 0) / 100) : 0;
      const distributableRoi = adjustedRoi - levyCut;
      result.push({ branchId: sub.branchId, branchName: (branch.name || '').replace(/BRANCH\s*-\s*/i, '').trim(), periodLabel: sub.periodLabel, amount: distributableRoi, submittedAt: sub.submittedAt });
    }
    // Sort by period order then branch name
    const periodOrder = new Map<string, number>(allGroupedReports.map((g, i) => [g.label, i] as [string, number]));
    return result.sort((a, b) => {
      const pi = (periodOrder.get(a.periodLabel) ?? 9999) - (periodOrder.get(b.periodLabel) ?? 9999);
      return pi !== 0 ? pi : a.branchName.localeCompare(b.branchName);
    });
  }, [submissions, branchById, allGroupedReports, adjustments]);

  // Flat list of every owner's computed share per approved period — used for amount search in Deposits tab
  const ownerDistributions = useMemo(() => {
    const result: { branchId: string; branchName: string; periodLabel: string; ownerName: string; amount: number }[] = [];
    const now = getTrueDate();
    for (const branch of activeBranches) {
      if ((branch.owners || []).length === 0 && (branch.ownersHistory || []).length === 0) continue;
      const levy = branch.groupLevy as { name?: string; percentage?: number } | null;
      for (const group of allGroupedReports) {
        if (group.weekEnd >= now) continue;
        const report = (group.reports as any[]).find((r: any) => r.branchId === branch.id);
        if (!report) continue;
        const effLabelOD = report.branchLabel || group.label;
        const sub = subLookup[`${branch.id}::${effLabelOD}`];
        if (sub?.status !== 'approved') continue;
        const branchAdjs = adjustments.filter(a => a.branchId === branch.id && a.periodLabel === effLabelOD);
        const globalAdj = branchAdjs.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
        const ownerAdjs  = branchAdjs.filter(a => !!a.targetOwner && a.description !== 'VAULT DEPOSIT');
        const adjustedRoi = report.netRoi + globalAdj;
        const levyCut = levy ? Math.max(0, adjustedRoi) * ((Number(levy.percentage) || 0) / 100) : 0;
        const distributableRoi = adjustedRoi - levyCut;
        const owners = getEffectiveOwners(branch, group.weekEnd);
        const totalPctA = owners.reduce((s, o: any) => s + (o.percentage || 0), 0) || 100;
        for (const owner of owners) {
          const ownerAdj = ownerAdjs.filter(a => a.targetOwner === owner.name).reduce((s, a) => s + a.amount, 0);
          const share = distributableRoi * ((owner as any).percentage / totalPctA) + ownerAdj;
          if (share <= 0) continue;
          result.push({ branchId: branch.id, branchName: branch.name.replace(/BRANCH\s*-\s*/i, '').trim(), periodLabel: effLabelOD, ownerName: owner.name.trim(), amount: share });
        }
      }
    }
    return result.sort((a, b) => b.periodLabel.localeCompare(a.periodLabel));
  }, [activeBranches, allGroupedReports, subLookup, adjustments]);

  // Owner ROI data — aggregated across ALL approved periods (not just last week)
  const ownerRoiData = useMemo(() => {
    const ownerMap: Record<string, { displayName: string; totalShare: number; entries: { branchName: string; period: string; share: number }[] }> = {};
    const now = getTrueDate();

    // Branch-first iteration — identical pattern to emailPreview so numbers always match.
    // Group-first iteration caused divergence when a branch appeared in multiple groups.
    const selectedCutoffs = selectedPeriods.map(Number);
    for (const branch of activeBranches) {
      // Respect the cutoff filter: skip branches not in the selected cutoff days.
      if (selectedCutoffs.length > 0 && !selectedCutoffs.includes(Number(branch.weeklyCutoff ?? 0))) continue;
      for (const group of allGroupedReports) {
        const report = (group.reports as any[]).find((r: any) => r.branchId === branch.id);
        if (!report) continue;
        if (group.weekEnd >= now) continue; // skip current / future

        const effLabelOR = report.branchLabel || group.label;
        const sub = subLookup[`${branch.id}::${effLabelOR}`];
        if (sub?.status !== 'approved') break; // most recent period not remitted — stop

        const branchAdjs = adjustments.filter(a => a.branchId === branch.id && a.periodLabel === effLabelOR);
        const globalAdj  = branchAdjs.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
        const ownerAdjs  = branchAdjs.filter(a => !!a.targetOwner && a.description !== 'VAULT DEPOSIT');

        const adjustedRoi      = report.netRoi + globalAdj;
        const levy             = branch.groupLevy as { name?: string; percentage?: number } | null;
        const levyCut          = levy ? adjustedRoi * ((Number(levy.percentage) || 0) / 100) : 0;
        const distributableRoi = adjustedRoi - levyCut;

        const owners: { name: string; percentage: number }[] = getEffectiveOwners(branch, group.weekEnd);
        const totalPctB = owners.reduce((s, o) => s + (o.percentage || 0), 0) || 100;
        for (const owner of owners) {
          const ownerAdj = ownerAdjs.filter(a => a.targetOwner === owner.name).reduce((s, a) => s + a.amount, 0);
          const share = distributableRoi * (owner.percentage / totalPctB) + ownerAdj;
          const key = owner.name.trim().toLowerCase();
          if (!ownerMap[key]) ownerMap[key] = { displayName: owner.name.trim(), totalShare: 0, entries: [] };
          ownerMap[key].totalShare += share;
          ownerMap[key].entries.push({ branchName: report.branchName, period: effLabelOR, share });
        }
        break; // only the most recent completed period per branch
      }
    }

    return Object.values(ownerMap)
      .map(o => ({
        ...o,
        entries: [...o.entries].sort((a, b) => {
          const periodCmp = b.period.localeCompare(a.period);
          return periodCmp !== 0 ? periodCmp : a.branchName.localeCompare(b.branchName);
        }),
      }))
      .sort((a, b) => b.totalShare - a.totalShare);
  }, [activeBranches, allGroupedReports, subLookup, adjustments, selectedPeriods]);

  // Lifted out of the render IIFE so the array reference is stable between
  // renders that only change dropdown-open state (no data change).
  const sortedBranchList = useMemo(() => {
    const filtered = branchSummaries.filter(b => {
      if (effectiveBranchIds.length > 0 && !effectiveBranchIds.includes(b.branchId)) return false;
      if (branchSearch.trim() && !b.branchName.toLowerCase().includes(branchSearch.trim().toLowerCase())) return false;
      if (lastWeekOnly && !lastWeekUnremittedIds.has(b.branchId)) return false;
      if (lastWeekSubmittedOnly && !lastWeekSubmittedIds.has(b.branchId)) return false;
      return true;
    });
    const dir = tableSortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (tableSortKey) {
        case 'branch': return dir * a.branchName.localeCompare(b.branchName);
        case 'gross': return dir * (a.latestGrossSales - b.latestGrossSales);
        case 'salary': return dir * (a.latestStaffPay - b.latestStaffPay);
        case 'expenses': return dir * (a.latestExpenses - b.latestExpenses);
        case 'roi': return dir * (a.latestPeriodRoi - b.latestPeriodRoi);
        case 'pending': return dir * (a.pending - b.pending);
        default: return 0;
      }
    });
  }, [branchSummaries, effectiveBranchIds, branchSearch, lastWeekOnly, lastWeekUnremittedIds, lastWeekSubmittedOnly, lastWeekSubmittedIds, tableSortKey, tableSortDir]);

  const handleSendEmailReport = async () => {
    if (!emailReportAddr || emailReportSending) return;
    setEmailReportSending(true);
    setEmailReportDone(null);
    try {
      const ownerSummary = ownerRoiData.map(o => ({ name: o.displayName, amount: o.totalShare }));
      const networkRoi = ownerRoiData.reduce((s, o) => s + o.totalShare, 0);
      const selectedCutoffs = selectedPeriods.map(Number);
      const { data, error } = await supabase.functions.invoke('send-remittance-report', {
        body: { email: emailReportAddr, ownerSummary, networkRoi, selectedCutoffs },
      });
      if (error) throw error;
      if (data?.ok) {
        setEmailReportDone(`Report sent! ${data.remitted} remitted, ${data.pending} pending.`);
        playSound('success');
      } else {
        setEmailReportDone(`Error: ${data?.error || 'Unknown error'}`);
        playSound('warning');
      }
    } catch (err: any) {
      setEmailReportDone(`Error: ${err?.message || 'Failed to send report'}`);
      playSound('warning');
    } finally {
      setEmailReportSending(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-4 animate-in fade-in duration-300">
        <div className="bg-white p-6 sm:p-8 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 bg-slate-200/60 rounded-2xl animate-pulse shrink-0" />
          <div className="space-y-2 flex-1">
            <div className="h-4 bg-slate-200/60 rounded-lg animate-pulse w-1/3" />
            <div className="h-3 bg-slate-200/60 rounded-lg animate-pulse w-1/2" />
          </div>
        </div>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="bg-white rounded-2xl border border-slate-100 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="h-4 bg-slate-200/60 rounded-lg animate-pulse w-1/3" />
              <div className="h-7 bg-slate-200/60 rounded-xl animate-pulse w-20" />
            </div>
            <div className="h-3 bg-slate-200/60 rounded-lg animate-pulse w-1/2" />
            <div className="h-3 bg-slate-200/60 rounded-lg animate-pulse w-1/4" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={activeBranchId ? 'space-y-3' : 'space-y-3'}>

      {/* ── Single Remit Confirmation Modal ── */}
      {remitConfirm && createPortal(
        <div className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4" onClick={() => setRemitConfirm(null)}>
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl animate-in zoom-in-95 duration-200 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="px-7 pt-7 pb-5">
              <div className="w-12 h-12 rounded-2xl bg-emerald-100 flex items-center justify-center mb-4">
                <CheckCircle className="w-6 h-6 text-emerald-600" />
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight leading-tight mb-1">Confirm Remittance</h3>
              <p className="text-sm text-slate-600">
                Mark <span className="font-black text-slate-900">{remitConfirm.branchName.replace('BRANCH - ', '')}</span> as remitted for period <span className="font-black text-slate-900">{remitConfirm.periodLabel}</span>?
              </p>
              <p className="text-xs text-slate-400 mt-2">This will record the remittance as approved. You can still reject it afterward if needed.</p>
            </div>
            <div className="px-7 pb-7 flex gap-3 justify-end">
              <button onClick={() => setRemitConfirm(null)} className="px-6 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-900 transition-all">
                Cancel
              </button>
              <button
                onClick={() => { handleReview(remitConfirm.submissionId, remitConfirm.branchId, remitConfirm.periodLabel, 'approved', undefined, remitConfirm.grossSales, remitConfirm.snapshotAdjustedRoi, remitConfirm.salary, remitConfirm.expenses); setRemitConfirm(null); }}
                disabled={isReviewing}
                className="px-7 py-3 bg-emerald-600 text-white rounded-2xl text-xs font-semibold uppercase tracking-wide hover:bg-emerald-700 transition-all active:scale-95 disabled:opacity-50 flex items-center gap-2"
              >
                <CheckCircle className="w-4 h-4" /> Confirm Remitted
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── Export Preview Modal ── */}
      {showExportPreview && createPortal(
        (() => {
          type PreviewEntry = { branchName: string; status: 'pending' | 'remitted'; periodLabel: string };
          const previewEntries: PreviewEntry[] = [];
          displayGroups.forEach((group: any) => {
            group.reports.forEach((report: any) => {
              const effLabel = report.branchLabel || group.label;
              const sub = subLookup[`${report.branchId}::${effLabel}`];
              const rowAdj = adjustments.filter((a: any) => a.branchId === report.branchId && a.periodLabel === effLabel);
              const totalAdj = rowAdj.filter((a: any) => !a.targetOwner || a.description === 'VAULT DEPOSIT').reduce((s: number, a: any) => s + a.amount, 0);
              if (!sub && report.netRoi + totalAdj <= 0) return;
              const status: 'pending' | 'remitted' = sub?.status === 'approved' ? 'remitted' : 'pending';
              previewEntries.push({ branchName: report.branchName || report.branchId, status, periodLabel: effLabel });
            });
          });
          const pending = previewEntries.filter(e => e.status === 'pending');
          const remitted = previewEntries.filter(e => e.status === 'remitted');
          return (
            <div className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4" onClick={() => setShowExportPreview(false)}>
              <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md shadow-xl animate-in zoom-in-95 duration-200 overflow-hidden" onClick={e => e.stopPropagation()}>
                <div className="bg-slate-900 px-6 py-4 flex items-center justify-between">
                  <div>
                    <h3 className="text-white font-black text-sm uppercase tracking-widest">Export Preview</h3>
                    <p className="text-slate-400 text-xs mt-0.5">{previewEntries.length} branch{previewEntries.length !== 1 ? 'es' : ''} will be exported</p>
                  </div>
                  <button onClick={() => setShowExportPreview(false)} className="text-slate-400 hover:text-white transition-colors">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                </div>
                <div className="px-6 py-4 max-h-80 overflow-y-auto space-y-4">
                  {pending.length > 0 && (
                    <div>
                      <p className="text-xs font-black text-amber-600 uppercase tracking-widest mb-2">Pending ({pending.length})</p>
                      <div className="space-y-1">
                        {pending.map((e, i) => (
                          <div key={i} className="flex items-center justify-between py-1.5 px-3 bg-amber-50 rounded-xl">
                            <span className="text-sm font-semibold text-slate-800">{e.branchName}</span>
                            <span className="text-xs text-amber-600 font-bold">{e.periodLabel}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {remitted.length > 0 && (
                    <div>
                      <p className="text-xs font-black text-emerald-600 uppercase tracking-widest mb-2">Remitted ({remitted.length})</p>
                      <div className="space-y-1">
                        {remitted.map((e, i) => (
                          <div key={i} className="flex items-center justify-between py-1.5 px-3 bg-emerald-50 rounded-xl">
                            <span className="text-sm font-semibold text-slate-800">{e.branchName}</span>
                            <span className="text-xs text-emerald-600 font-bold">{e.periodLabel}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {previewEntries.length === 0 && (
                    <p className="text-sm text-slate-400 text-center py-4">No pending or remitted branches to export.</p>
                  )}
                </div>
                <div className="px-6 py-4 border-t border-slate-100 dark:border-white/10 flex gap-3 justify-end">
                  <button onClick={() => setShowExportPreview(false)} className="px-4 h-9 rounded-xl text-sm font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-all">Cancel</button>
                  <button
                    onClick={() => { setShowExportPreview(false); handleExportPDF(); }}
                    disabled={previewEntries.length === 0}
                    className="flex items-center gap-2 px-4 h-9 bg-slate-900 text-white rounded-xl font-black text-xs uppercase tracking-widest hover:bg-slate-700 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    Confirm Export
                  </button>
                </div>
              </div>
            </div>
          );
        })(),
        document.body
      )}

      {/* ── Unmark Remitted Confirmation Modal ── */}
      {unmarkConfirm && createPortal(
        <div className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4" onClick={() => setUnmarkConfirm(null)}>
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl animate-in zoom-in-95 duration-200 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="px-7 pt-7 pb-5">
              <div className="w-12 h-12 rounded-2xl bg-amber-100 flex items-center justify-center mb-4">
                <XCircle className="w-6 h-6 text-amber-600" />
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight leading-tight mb-1">Unmark Remitted</h3>
              <p className="text-sm text-slate-600 mb-2">
                Remove the remitted status for <span className="font-black text-slate-900">{unmarkConfirm.branchName.replace('BRANCH - ', '')}</span> — period <span className="font-black text-slate-900">{unmarkConfirm.periodLabel}</span>?
              </p>
              {unmarkConfirm.hasVaultAdj && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 text-xs text-amber-800 leading-relaxed">
                  <span className="font-black block mb-0.5">⚠ Vault Deposit Attached</span>
                  This period has a vault deposit adjustment. Unmarking will NOT reverse the vault transaction — you must handle that manually if needed.
                </div>
              )}
              {!unmarkConfirm.hasVaultAdj && (
                <p className="text-xs text-slate-400">The status will revert to submitted. Adjustments will be preserved.</p>
              )}
            </div>
            <div className="px-7 pb-7 flex gap-3 justify-end">
              <button onClick={() => setUnmarkConfirm(null)} className="px-6 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-900 transition-all">
                Cancel
              </button>
              <button
                onClick={() => handleUnmarkRemitted(unmarkConfirm.submissionId)}
                disabled={isReviewing}
                className="px-7 py-3 bg-amber-500 text-white rounded-2xl text-xs font-semibold uppercase tracking-wide hover:bg-amber-600 transition-all active:scale-95 disabled:opacity-50 flex items-center gap-2"
              >
                <XCircle className="w-4 h-4" /> Unmark Remitted
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── Mark All Confirmation Modal ── */}
      {markAllConfirm && createPortal(
        <div className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4" onClick={() => setMarkAllConfirm(false)}>
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl animate-in zoom-in-95 duration-200 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="px-7 pt-7 pb-5">
              <div className="w-12 h-12 rounded-2xl bg-emerald-100 flex items-center justify-center mb-4">
                <CheckCircle className="w-6 h-6 text-emerald-600" />
              </div>
              <h3 className="text-base font-black text-slate-900 uppercase tracking-tight leading-tight mb-1">Mark All Remitted</h3>
              <p className="text-sm text-slate-600">
                This will mark all <span className="font-black text-slate-900">{quickProcessItems.length} pending branch{quickProcessItems.length !== 1 ? 'es' : ''}</span> as remitted for the selected period.
              </p>
              <p className="text-xs text-slate-400 mt-2">This action applies to all branches currently visible in the pending list.</p>
            </div>
            <div className="px-7 pb-7 flex gap-3 justify-end">
              <button onClick={() => setMarkAllConfirm(false)} className="px-6 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-900 transition-all">
                Cancel
              </button>
              <button
                onClick={handleMarkAllRemitted}
                disabled={isReviewing}
                className="px-7 py-3 bg-emerald-600 text-white rounded-2xl text-xs font-semibold uppercase tracking-wide hover:bg-emerald-700 transition-all active:scale-95 disabled:opacity-50 flex items-center gap-2"
              >
                <CheckCircle className="w-4 h-4" /> Confirm All
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── Header ── */}
      <div className="bg-white px-5 py-4 rounded-2xl border border-slate-200 shadow-sm">
        {/* Title row */}
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center shrink-0">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight leading-none">Weekly Remittances</h3>
            <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">Owner Distributions & Validation</p>
          </div>
          {!activeBranchId && (
            <div className="hidden lg:flex items-center gap-2 shrink-0">
              <button
                onClick={() => { setEmailReportDone(null); setEmailReportModal(true); playSound('click'); }}
                className="flex items-center gap-2 px-4 h-8 bg-indigo-600 text-white rounded-xl font-black text-xs uppercase tracking-widest hover:bg-indigo-700 transition-all active:scale-95"
                title="Email Remittance Report"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
                Email Report
              </button>
              <button
                onClick={() => { setShowExportPreview(true); playSound('click'); }}
                className="flex items-center gap-2 px-4 h-8 bg-slate-900 text-white rounded-xl font-black text-xs uppercase tracking-widest hover:bg-slate-700 transition-all active:scale-95"
              >
                <FileDown className="w-3.5 h-3.5" />
                Export
              </button>
            </div>
          )}
        </div>

        {/* View toggle — hidden for portal users */}
        {!activeBranchId && !isReadOnly && (
          <div className="flex w-full lg:w-fit bg-slate-100 dark:bg-white/5 p-1 rounded-2xl border border-slate-200 dark:border-white/10 mt-3">
            {(['remittances', 'deductions'] as const).map(v => (
              <button
                key={v}
                onClick={() => { setMainView(v); playSound('click'); }}
                className={`flex-1 lg:flex-none lg:px-6 py-2 rounded-xl text-xs font-semibold uppercase tracking-wide transition-all ${mainView === v ? 'bg-white dark:bg-white/15 text-slate-900 dark:text-white shadow-sm' : 'text-slate-500 dark:text-white/40 hover:text-slate-700 dark:hover:text-white/70'}`}
              >
                {v === 'remittances' ? 'Remittances' : 'Deposits'}
              </button>
            ))}
          </div>
        )}

      </div>

      {/* ── Adjustments View ── */}
      {!activeBranchId && mainView === 'deductions' && (() => {
        const normalizeAmt = (s: string) => s.replace(/[^0-9.]/g, '');
        const needle = normalizeAmt(deductionAmountSearch.trim());
        const matchesNeedle = (amount: number) => {
          if (!needle) return true;
          const haystack = normalizeAmt(Math.abs(amount).toFixed(2));
          return haystack.startsWith(needle) || haystack.replace('.', '').startsWith(needle);
        };

        const matchedRemitted = deductionAmountSearch.trim() ? remittedDeposits.filter(d => matchesNeedle(d.amount)) : remittedDeposits;
        const matchedDists    = deductionAmountSearch.trim() ? ownerDistributions.filter(d => matchesNeedle(d.amount)) : [];
        const totalMatches    = matchedRemitted.length + matchedDists.length;
        const dot = <span className="text-white/20 text-xs">·</span>;

        // Group remitted deposits by period
        const periodGroups = new Map<string, typeof remittedDeposits>();
        for (const d of matchedRemitted) {
          if (!periodGroups.has(d.periodLabel)) periodGroups.set(d.periodLabel, []);
          periodGroups.get(d.periodLabel)!.push(d);
        }

        return (
          <div className="space-y-4 animate-in fade-in duration-200">
            {/* Search input */}
            <div className="bg-white/5 rounded-2xl border border-white/10 px-5 py-5">
              <p className="text-xs font-black text-white/30 uppercase tracking-widest mb-3">Search by amount</p>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-base font-black text-white/40 pointer-events-none">₱</span>
                <input
                  autoFocus
                  type="text"
                  inputMode="numeric"
                  value={deductionAmountSearch}
                  onChange={e => setDeductionAmountSearch(e.target.value)}
                  placeholder="Type an amount..."
                  className={`w-full pl-9 pr-10 py-3.5 border-2 rounded-xl text-base font-black tabular-nums outline-none transition-all placeholder:font-normal placeholder:text-sm placeholder:tracking-normal placeholder:normal-case ${
                    deductionAmountSearch
                      ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-300 placeholder:text-emerald-500/40'
                      : 'bg-white/5 border-white/10 text-white focus:border-white/30 placeholder:text-white/20'
                  }`}
                />
                {deductionAmountSearch && (
                  <button onClick={() => setDeductionAmountSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-white/30 hover:text-white/60 transition-colors">
                    <XCircle className="w-4 h-4" />
                  </button>
                )}
              </div>
              {deductionAmountSearch && (
                <p className="mt-2 text-xs font-medium text-white/40">
                  {totalMatches} {totalMatches === 1 ? 'match' : 'matches'} for <span className="font-black text-emerald-400">₱{deductionAmountSearch}</span>
                </p>
              )}
            </div>

            {/* Results */}
            {deductionAmountSearch.trim() && totalMatches === 0 ? (
              <div className="bg-white/5 rounded-2xl border border-white/10 p-16 text-center">
                <p className="text-xs font-black text-white/20 uppercase tracking-widest">No entries found for that amount</p>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Remitted branches grouped by period */}
                {Array.from(periodGroups.entries()).map(([period, entries]) => (
                  <div key={period} className="bg-white/5 rounded-2xl border border-white/10 overflow-hidden">
                    <div className="px-5 py-2.5 bg-white/5 border-b border-white/10 flex items-center justify-between">
                      <p className="text-xs font-black text-white/60 uppercase tracking-widest">{period}</p>
                      <p className="text-[10px] font-black text-white/20 uppercase tracking-widest">{entries.length} {entries.length === 1 ? 'branch' : 'branches'}</p>
                    </div>
                    <div className="divide-y divide-white/5">
                      {entries.map((d, i) => (
                        <div key={i} className="flex items-center gap-4 px-5 py-3.5 hover:bg-white/5 transition-colors">
                          <span className="text-sm font-black text-white uppercase tracking-tight flex-1 min-w-0 truncate">{d.branchName}</span>
                          <span className="shrink-0 text-base font-black tabular-nums text-emerald-400">{fmt(d.amount)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}

                {/* Owner distributions — only shown when searching */}
                {matchedDists.length > 0 && (
                  <div className="bg-white/5 rounded-2xl border border-white/10 overflow-hidden divide-y divide-white/5">
                    <div className="px-5 py-2.5 bg-white/5 border-b border-white/10">
                      <p className="text-[10px] font-black text-white/30 uppercase tracking-widest">Owner distributions — {matchedDists.length}</p>
                    </div>
                    {matchedDists.map((d, i) => (
                      <div key={i} className="flex items-center gap-4 px-5 py-3.5 hover:bg-white/5 transition-colors">
                        <div className="min-w-0 flex-1">
                          <span className="text-sm font-black text-white uppercase tracking-tight">{d.branchName}</span>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-xs font-mono text-white/40">{d.periodLabel}</span>
                            {dot}
                            <span className="text-xs font-black text-indigo-400 uppercase tracking-tight">{d.ownerName.toUpperCase()}</span>
                          </div>
                        </div>
                        <span className="shrink-0 text-base font-black tabular-nums text-indigo-400">{fmt(d.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Owners View ── */}
      {!activeBranchId && mainView === 'owners' && (() => {
        const networkTotal = ownerRoiData.reduce((s, o) => s + o.totalShare, 0);
        const filtered = ownerRoiData.filter(o =>
          ownerSearch.trim() === '' || toTitleCase(o.displayName).toLowerCase().includes(ownerSearch.trim().toLowerCase())
        );

        const toggleOwner = (key: string) => {
          setExpandedOwners(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
        };

        return (
          <div className="space-y-4 animate-in fade-in duration-200">
            {/* Summary stat */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-emerald-50 border border-emerald-100 rounded-2xl px-4 py-3">
                <p className="text-xs font-black text-emerald-400 uppercase tracking-widest leading-none mb-1">Network ROI (Remitted)</p>
                <p className={`text-xl font-black tabular-nums ${networkTotal >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{fmt(networkTotal)}</p>
              </div>
              <div className="bg-slate-50 border border-slate-100 rounded-2xl px-4 py-3">
                <p className="text-xs font-medium text-slate-400 uppercase tracking-widest leading-none mb-1">Network Total (Owners)</p>
                <p className="text-xl font-black text-slate-700 tabular-nums">{filtered.length}</p>
              </div>
            </div>

            {/* Search */}
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm px-4 py-3">
              <p className="text-xs font-black text-slate-300 uppercase tracking-widest ml-1 mb-1.5">Filter by Owner</p>
              <input
                type="text"
                value={ownerSearch}
                onChange={e => setOwnerSearch(e.target.value)}
                placeholder="TYPE OWNER NAME..."
                className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-xs font-medium bg-slate-50 text-slate-700 outline-none focus:border-slate-400 focus:bg-white transition-all"
              />
            </div>

            {/* Owner cards */}
            {filtered.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-100 p-16 text-center">
                <p className="text-xs font-black text-slate-300 uppercase tracking-widest">No owners found</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filtered.map(owner => {
                  const key = owner.displayName.trim().toLowerCase();
                  const isExpanded = expandedOwners.has(key);
                  return (
                    <div key={key} className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
                      {/* Card header — click to expand */}
                      <button
                        className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-slate-50/60 transition-colors"
                        onClick={() => { toggleOwner(key); playSound('click'); }}
                      >
                        <div>
                          <p className="text-xs font-black text-slate-400 uppercase tracking-widest leading-none mb-1">Owner</p>
                          <p className="text-sm font-black text-slate-900 uppercase tracking-tight">{toTitleCase(owner.displayName)}</p>
                          <p className="text-xs font-medium text-slate-400 mt-0.5">{owner.entries.length} period{owner.entries.length !== 1 ? 's' : ''} across {Array.from(new Set(owner.entries.map(e => e.branchName))).length} branch{Array.from(new Set(owner.entries.map(e => e.branchName))).length !== 1 ? 'es' : ''}</p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <p className={`text-xl font-black tabular-nums ${owner.totalShare >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{fmt(owner.totalShare)}</p>
                          {/* Chevron */}
                          <svg
                            className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                            fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                          </svg>
                        </div>
                      </button>

                      {/* Breakdown table */}
                      {isExpanded && (
                        <div className="border-t border-slate-100">
                          {/* Desktop */}
                          <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-left">
                              <thead>
                                <tr className="bg-slate-50 border-b border-slate-100">
                                  <th className="px-5 py-2.5 text-xs font-bold text-slate-400 uppercase tracking-widest">Branch</th>
                                  <th className="px-4 py-2.5 text-xs font-bold text-slate-400 uppercase tracking-widest">Period</th>
                                  <th className="px-5 py-2.5 text-xs font-bold text-slate-400 uppercase tracking-widest text-right">Amount</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-50">
                                {owner.entries.map((entry, idx) => (
                                  <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                                    <td className="px-5 py-3">
                                      <span className="text-xs font-black text-slate-800 uppercase tracking-tight">{entry.branchName.replace(/BRANCH\s*-\s*/i, '').trim()}</span>
                                    </td>
                                    <td className="px-4 py-3">
                                      <span className="text-xs font-semibold text-slate-600 uppercase tracking-tight">{entry.period}</span>
                                    </td>
                                    <td className="px-5 py-3 text-right">
                                      <span className={`text-sm font-black tabular-nums ${entry.share >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{fmt(entry.share)}</span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {/* Mobile */}
                          <div className="md:hidden divide-y divide-slate-50">
                            {owner.entries.map((entry, idx) => (
                              <div key={idx} className="px-5 py-3 flex items-center justify-between gap-4">
                                <div className="min-w-0">
                                  <p className="text-xs font-black text-slate-800 uppercase tracking-tight truncate">{entry.branchName.replace(/BRANCH\s*-\s*/i, '').trim()}</p>
                                  <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">{entry.period}</p>
                                </div>
                                <span className={`text-sm font-black tabular-nums shrink-0 ${entry.share >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{fmt(entry.share)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── Branch List View ── */}
      {!activeBranchId && mainView === 'remittances' && (() => {
        const sorted = sortedBranchList;
        return (
        <div className="space-y-4">
          {/* Filters panel */}
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm px-4 py-3 space-y-2">
            <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Filters</p>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
              {/* Cutoff */}
              <div className="space-y-1">
                <p className="text-xs font-black text-slate-400 uppercase tracking-widest ml-1">Cutoff</p>
                <div ref={periodDropdownRef} className="relative w-full">
                  <button
                    onClick={() => { setPeriodDropdownOpen(o => !o); playSound('click'); }}
                    className={`h-10 flex items-center justify-between gap-2 px-3.5 rounded-xl border text-xs font-semibold uppercase tracking-wide transition-all outline-none w-full ${
                      periodDropdownOpen
                        ? 'bg-white border-indigo-500 ring-4 ring-indigo-500/10 text-slate-900'
                        : selectedPeriods.length > 0 ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-slate-50 border-slate-200 hover:border-slate-300 text-slate-500'
                    }`}
                  >
                    <span className="truncate">
                      {selectedPeriods.length === 0 ? 'All Cutoffs' : selectedPeriods.length === 1 ? DAYS[Number(selectedPeriods[0])] : `${selectedPeriods.length} Cutoffs`}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {selectedPeriods.length > 0 && <span className="w-4 h-4 rounded-full bg-rose-500 text-white text-xs font-black flex items-center justify-center leading-none">{selectedPeriods.length}</span>}
                      <svg className={`w-3 h-3 transition-transform duration-200 ${periodDropdownOpen ? 'rotate-180 text-indigo-500' : 'text-slate-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M19 9l-7 7-7-7" /></svg>
                    </div>
                  </button>
                  {periodDropdownOpen && (
                    <div className="absolute z-[200] top-[calc(100%+6px)] left-0 w-72 bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 ring-1 ring-slate-900/5">
                      <div className="max-h-72 overflow-y-auto overscroll-contain">
                        <label className="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-slate-50 border-b border-slate-100 group">
                          <span className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${selectedPeriods.length === 0 ? 'bg-indigo-500 border-indigo-500' : 'border-slate-300 group-hover:border-indigo-400'}`}>
                            {selectedPeriods.length === 0 && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" d="M5 13l4 4L19 7" /></svg>}
                          </span>
                          <input type="checkbox" checked={selectedPeriods.length === 0} onChange={() => { playSound('click'); startTransition(() => setSelectedPeriods([])); }} className="sr-only" />
                          <span className={`text-xs font-semibold uppercase tracking-wide ${selectedPeriods.length === 0 ? 'text-indigo-600' : 'text-slate-500'}`}>All Cutoffs</span>
                        </label>
                        {cutoffTabs.map(tab => {
                          const key = String(tab.day);
                          const checked = selectedPeriods.includes(key);
                          const toggle = () => { playSound('click'); startTransition(() => setSelectedPeriods(prev => checked ? prev.filter(p => p !== key) : [...prev, key])); };
                          return (
                            <label key={key} className="flex items-center gap-3 px-4 py-2.5 cursor-pointer group hover:bg-slate-50">
                              <span className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${checked ? 'bg-indigo-500 border-indigo-500' : 'border-slate-300 group-hover:border-indigo-400'}`}>
                                {checked && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" d="M5 13l4 4L19 7" /></svg>}
                              </span>
                              <input type="checkbox" checked={checked} onChange={toggle} className="sr-only" />
                              <div className="flex-1 min-w-0">
                                <p className={`text-xs font-semibold uppercase tracking-wide ${checked ? 'text-slate-900' : 'text-slate-500'}`}>{tab.label}</p>
                                <span className="text-xs font-bold text-slate-400">{tab.count} week{tab.count !== 1 ? 's' : ''}</span>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                      {selectedPeriods.length > 0 && (
                        <div className="border-t border-slate-100 px-4 py-2">
                          <button onClick={() => { playSound('click'); startTransition(() => setSelectedPeriods([])); }} className="text-xs font-medium text-slate-400 uppercase tracking-wide hover:text-rose-500 transition-colors">Clear selection</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {/* Branch */}
              <div className="space-y-1">
                <p className="text-xs font-black text-slate-400 uppercase tracking-widest ml-1">Branch</p>
                <div ref={branchDropdownRef} className="relative w-full">
                  <button
                    onClick={() => { setBranchDropdownOpen(o => !o); playSound('click'); }}
                    className={`h-10 flex items-center justify-between gap-2 px-3.5 rounded-xl border text-xs font-semibold uppercase tracking-wide transition-all outline-none w-full ${
                      branchDropdownOpen
                        ? 'bg-white border-indigo-500 ring-4 ring-indigo-500/10 text-slate-900'
                        : effectiveBranchIds.length > 0 ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-slate-50 border-slate-200 hover:border-slate-300 text-slate-500'
                    }`}
                  >
                    <span className="truncate">
                      {effectiveBranchIds.length === 0
                        ? 'All Branches'
                        : effectiveBranchIds.length === 1
                          ? branches.find(b => b.id === effectiveBranchIds[0])?.name.replace(/\s*BRANCH\s*/i, '').trim() ?? 'Branch'
                          : `${effectiveBranchIds.length} Branches`}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {effectiveBranchIds.length > 0 && (
                        <span
                          role="button"
                          onClick={e => { e.stopPropagation(); startTransition(() => setSelectedBranchIds([])); setBranchSearch(''); playSound('click'); }}
                          className="w-4 h-4 rounded-full bg-rose-500 text-white text-xs font-black flex items-center justify-center leading-none hover:bg-rose-700 transition-colors cursor-pointer"
                        >✕</span>
                      )}
                      <svg className={`w-3 h-3 transition-transform duration-200 ${branchDropdownOpen ? 'rotate-180 text-indigo-500' : 'text-slate-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M19 9l-7 7-7-7" /></svg>
                    </div>
                  </button>
                  {branchDropdownOpen && (
                    <div className="absolute z-[200] top-[calc(100%+6px)] left-0 w-full min-w-[220px] bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 ring-1 ring-slate-900/5">
                      <div className="p-2 border-b border-slate-100">
                        <input
                          autoFocus
                          value={branchSearch}
                          onChange={e => setBranchSearch(e.target.value)}
                          placeholder="Search branches..."
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-medium text-slate-900 placeholder:text-slate-300 focus:ring-2 focus:ring-indigo-400 focus:border-indigo-400 focus:outline-none"
                        />
                      </div>
                      <div className="max-h-56 overflow-y-auto overscroll-contain">
                        {!branchSearch && (
                          <button
                            onClick={() => { setBranchDropdownOpen(false); setBranchSearch(''); playSound('click'); startTransition(() => setSelectedBranchIds([])); }}
                            className={`w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 border-b border-slate-100 ${effectiveBranchIds.length === 0 ? 'bg-slate-50' : ''}`}
                          >
                            <span className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 ${effectiveBranchIds.length === 0 ? 'bg-indigo-500 border-indigo-500' : 'border-slate-300'}`}>
                              {effectiveBranchIds.length === 0 && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" d="M5 13l4 4L19 7" /></svg>}
                            </span>
                            <span className={`text-xs font-semibold uppercase tracking-wide ${effectiveBranchIds.length === 0 ? 'text-indigo-600' : 'text-slate-500'}`}>All Branches</span>
                          </button>
                        )}
                        {activeBranches.filter(b => !branchSearch || b.name.toLowerCase().includes(branchSearch.toLowerCase())).map(b => {
                          const selected = effectiveBranchIds.includes(b.id);
                          return (
                            <button
                              key={b.id}
                              onClick={() => { setBranchSearch(''); playSound('click'); startTransition(() => setSelectedBranchIds(prev => prev.includes(b.id) ? prev.filter(id => id !== b.id) : [...prev, b.id])); }}
                              className={`w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50 ${selected ? 'bg-slate-50' : ''}`}
                            >
                              <span className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 ${selected ? 'bg-indigo-500 border-indigo-500' : 'border-slate-300'}`}>
                                {selected && <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" d="M5 13l4 4L19 7" /></svg>}
                              </span>
                              <span className={`text-xs font-semibold uppercase tracking-wide truncate ${selected ? 'text-slate-900' : 'text-slate-500'}`}>
                                {b.name.replace(/\s*BRANCH\s*/i, '').trim()}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {/* Pending Remittance */}
              <div className="space-y-1">
                <p className="text-xs font-black text-slate-400 uppercase tracking-widest ml-1">Status</p>
                <div className="flex gap-1.5">
                  <button onClick={() => { setLastWeekOnly(v => !v); setLastWeekSubmittedOnly(false); playSound('click'); }} className={`h-10 flex items-center justify-center gap-1.5 px-2.5 rounded-xl border text-xs font-semibold uppercase tracking-wide transition-all whitespace-nowrap ${lastWeekOnly ? 'bg-rose-600 border-rose-600 text-white shadow-sm' : 'bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-300'}`}>
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${lastWeekOnly ? 'bg-white' : 'bg-rose-400'}`} />
                    Pending
                    {lastWeekUnremittedIds.size > 0 && <span className={`text-xs font-black px-1.5 py-0.5 rounded-full shrink-0 ${lastWeekOnly ? 'bg-white/20 text-white' : 'bg-rose-100 text-rose-600'}`}>{lastWeekUnremittedIds.size}</span>}
                  </button>
                  <button onClick={() => { setLastWeekSubmittedOnly(v => !v); setLastWeekOnly(false); playSound('click'); }} className={`h-10 flex items-center justify-center gap-1.5 px-2.5 rounded-xl border text-xs font-semibold uppercase tracking-wide transition-all whitespace-nowrap ${lastWeekSubmittedOnly ? 'bg-blue-600 border-blue-600 text-white shadow-sm' : 'bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-300'}`}>
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${lastWeekSubmittedOnly ? 'bg-white' : 'bg-blue-400'}`} />
                    Remitted
                    {lastWeekSubmittedIds.size > 0 && <span className={`text-xs font-black px-1.5 py-0.5 rounded-full shrink-0 ${lastWeekSubmittedOnly ? 'bg-white/20 text-white' : 'bg-blue-100 text-blue-600'}`}>{lastWeekSubmittedIds.size}</span>}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <BranchListTable
            sorted={sorted}
            tableSortKey={tableSortKey}
            tableSortDir={tableSortDir}
            onSort={handleBranchListSort}
            onBranchClick={handleBranchCardClick}
          />

        </div>
        );
      })()}

      {/* ── Branch Detail View ── */}
      {activeBranchId && (
        <>
        {/* Back + Branch Name header */}
        <div className="bg-white rounded-2xl border border-slate-100 px-4 py-3 flex items-center gap-3">
          <button
            onClick={() => { setActiveBranchId(null); playSound('click'); startTransition(() => setSelectedBranchIds([])); }}
            className="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center transition-colors shrink-0"
          >
            <svg className="w-4 h-4 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-black text-slate-900 uppercase tracking-tight leading-none truncate">
              {branches.find(b => b.id === activeBranchId)?.name?.replace(/\s*BRANCH\s*/i, '').trim() || 'Branch'}
            </p>
            <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">Weekly Remittances</p>
          </div>
          {!isReadOnly && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => handleBackfillSnapshots(activeBranchId ?? undefined)}
                disabled={isBackfilling}
                className="flex items-center gap-1.5 px-3 h-9 bg-slate-100 text-slate-500 rounded-xl font-black text-xs uppercase tracking-widest hover:bg-slate-200 transition-all active:scale-95 disabled:opacity-50"
                title="Backfill snapshot columns for this branch"
              >
                <svg className={`w-3 h-3 shrink-0 ${isBackfilling ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4" />
                </svg>
                <span className="hidden sm:inline">
                  {isBackfilling && backfillProgress
                    ? `${backfillProgress.done}/${backfillProgress.total}`
                    : backfillProgress && !isBackfilling
                      ? `Done (${backfillProgress.total})`
                      : 'Backfill'}
                </span>
              </button>
              <button
                onClick={() => { setShowExportPreview(true); playSound('click'); }}
                className="flex items-center justify-center gap-2 h-9 px-3 sm:px-4 bg-emerald-600 text-white rounded-xl font-black text-xs uppercase tracking-widest hover:bg-emerald-700 transition-all active:scale-95 shrink-0"
                title="Export PDF"
              >
                <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" /></svg>
                <span className="hidden sm:inline">Export PDF</span>
              </button>
            </div>
          )}
        </div>

      {/* ── Quick Process Strip — only on branch list view ── */}
      {!activeBranchId && mainView === 'remittances' && quickProcessItems.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
          <div className="flex items-center justify-between px-6 py-4 bg-slate-50 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-2 h-2 rounded-full bg-amber-400" />
              <span className="text-xs font-black text-slate-900 uppercase tracking-widest">
                Pending — {quickProcessItems.length} branch{quickProcessItems.length !== 1 ? 'es' : ''}
              </span>
            </div>
            {!isReadOnly && (
              <button
                onClick={() => setMarkAllConfirm(true)}
                disabled={isReviewing}
                className="flex items-center gap-1.5 h-9 px-4 bg-emerald-600 text-white rounded-xl text-xs font-semibold uppercase tracking-wide hover:bg-emerald-700 active:scale-95 transition-all disabled:opacity-40"
              >
                <CheckCircle className="w-3 h-3" /> Mark All Remitted
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100 max-h-[400px] overflow-y-auto">
            {quickProcessItems.map(({ report, group, sub, adjustedRoi: itemRoi }) => {
              const qpLabel = report.branchLabel || group.label;
              const qpRowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === qpLabel);
              const qpSnapshotAdj = qpRowAdj
                .filter(a => a.description !== 'VAULT DEPOSIT' && !/[→←]/.test(a.description) && !a.targetOwner)
                .reduce((s, a) => s + a.amount, 0);
              const qpSnapshotAdjustedRoi = report.netRoi + qpSnapshotAdj;
              return (
              <div key={`${report.branchId}::${group.label}`} className="flex items-center gap-4 px-6 py-3 hover:bg-slate-50 transition-colors">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-black text-slate-900 uppercase tracking-tight truncate">
                    {report.branchName.replace('BRANCH - ', '')}
                  </p>
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">{qpLabel}</p>
                </div>
                <div className="shrink-0 text-right w-28">
                  {itemRoi <= 0
                    ? <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Nothing to remit</span>
                    : <span className="text-sm font-black tabular-nums text-slate-900">{fmt(itemRoi)}</span>
                  }
                </div>
                {!isReadOnly && (
                  <button
                    onClick={() => setRemitConfirm({ submissionId: sub?.id ?? null, branchId: report.branchId, periodLabel: qpLabel, branchName: report.branchName, grossSales: report.grossSales, salary: report.totalStaffPay, expenses: report.totalExpenses, snapshotAdjustedRoi: qpSnapshotAdjustedRoi })}
                    disabled={isReviewing}
                    className="flex items-center gap-1.5 h-9 px-4 bg-emerald-600 text-white rounded-xl text-xs font-semibold uppercase tracking-wide hover:bg-emerald-700 active:scale-95 transition-all disabled:opacity-40 shrink-0"
                  >
                    <CheckCircle className="w-3 h-3" /> Remitted
                  </button>
                )}
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Empty ── */}
      {displayGroups.length === 0 ? (
        <div className="bg-white p-20 rounded-3xl border border-slate-100 text-center space-y-4">
          <div className="text-6xl opacity-20">📭</div>
          <p className="text-xs font-black text-slate-300 uppercase tracking-wider">No weekly reports found for remittance.</p>
        </div>
      ) : (
        activeBranchId ? (
        /* ── Branch detail: flat 2-column grid, period label inside each card ── */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {displayGroups.flatMap((group) => group.reports.map((report: any) => ({ report, group }))).map(({ report, group }) => {
                  // Use the per-branch label (branchLabel) as the canonical period key for this card.
                  // group.label is set by whichever branch's report happens to be processed first,
                  // which is non-deterministic when multiple branches share the same weekStart timestamp
                  // (possible when cycleStart clipping produces matching weekStart but different weekEnd values).
                  // report.branchLabel is always computed from getWeekRange for THIS specific branch → stable.
                  const effLabel = report.branchLabel || group.label;
                  const rowAdj = adjustments.filter(a => a.branchId === report.branchId && a.periodLabel === effLabel);
                  const globalAdj = rowAdj.filter(a => !a.targetOwner || a.description === 'VAULT DEPOSIT');
                  const ownerAdj = rowAdj.filter(a => !!a.targetOwner && a.description !== 'VAULT DEPOSIT');
                  const totalGlobalAdj = globalAdj.reduce((s, a) => s + a.amount, 0);
                  const pureNetRoi = report.netRoi;
                  const adjustedRoi = pureNetRoi + totalGlobalAdj;
                  // Analytics-compatible snapshot: excludes vault deposits, includes all branch-level costs
                  const snapshotAdjTotal = rowAdj
                    .filter(a => a.description !== 'VAULT DEPOSIT' && !/[→←]/.test(a.description))
                    .reduce((s, a) => s + a.amount, 0);
                  const snapshotAdjustedRoi = pureNetRoi + snapshotAdjTotal;
                  // Vault deposits via remittance — rolled into Vault/Bills display line
                  const remittanceVaultDepositTotal = rowAdj
                    .filter(a => a.description === 'VAULT DEPOSIT')
                    .reduce((s, a) => s + Math.abs(a.amount), 0);
                  const displayedVaultBills = Math.max(0,
                    report.grossSales - report.totalStaffPay - report.totalExpenses - pureNetRoi + remittanceVaultDepositTotal
                  );
                  const displayedNetRoi = pureNetRoi - remittanceVaultDepositTotal;
                  const nonVaultGlobalAdj = globalAdj.filter(a => a.description !== 'VAULT DEPOSIT').reduce((s, a) => s + a.amount, 0);
                  const levy = report.groupLevy as { name: string; percentage: number } | null;
                  const levyCut = levy ? Math.max(0, adjustedRoi) * (levy.percentage / 100) : 0;
                  const distributableRoi = adjustedRoi - levyCut;
                  const hasAdj = rowAdj.length > 0;
                  const owners: any[] = Array.isArray(report.owners) ? report.owners : [];
                  const sub = subLookup[`${report.branchId}::${effLabel}`];
                  const rKey = `${report.branchId}::${effLabel}`;
                  const cardId = `branch-card-${report.branchId}-${effLabel.replace(/[\s,/]/g, '-')}`;

                  /* ── Simplified card for portal/read-only users ── */
                  if (isReadOnly) {
                    const statusLabel = (sub?.status === 'approved' || sub?.status === 'remitted') ? 'Remitted' : sub?.status === 'rejected' ? 'Rejected' : sub?.status === 'for_verification' ? 'For Review' : adjustedRoi <= 0 ? 'Nothing to Remit' : 'Pending';
                    const statusColor = (sub?.status === 'approved' || sub?.status === 'remitted') ? 'bg-emerald-100 text-emerald-700 border-emerald-200' : sub?.status === 'rejected' ? 'bg-rose-100 text-rose-700 border-rose-200' : sub?.status === 'for_verification' ? 'bg-amber-100 text-amber-700 border-amber-200' : adjustedRoi <= 0 ? 'bg-slate-100 text-slate-500 border-slate-200' : 'bg-amber-50 text-amber-600 border-amber-200';
                    const cardBorder = (sub?.status === 'approved' || sub?.status === 'remitted') ? 'border-emerald-200' : sub?.status === 'rejected' ? 'border-rose-200' : 'border-slate-100';
                    const totalDeductions = report.totalStaffPay + report.totalExpenses + report.totalVaultProvision;
                    const noteKey = `${report.branchId}::${effLabel}`;
                    const noteText = branchNotes[noteKey] || '';
                    const periodLabel = effLabel;

                    return (
                      <div key={`${report.branchId}-${effLabel}`} className={`bg-white rounded-2xl border ${cardBorder} shadow-sm overflow-hidden flex flex-col`}>
                        {/* Header */}
                        <div className={`flex items-center justify-between px-5 py-4 ${(sub?.status === 'approved' || sub?.status === 'remitted') ? 'bg-emerald-50' : sub?.status === 'rejected' ? 'bg-rose-50' : 'bg-slate-50'}`}>
                          <div className="min-w-0">
                            <p className="text-sm font-black text-slate-900 uppercase tracking-tight leading-none truncate">{periodLabel}</p>
                            <p className="text-xs font-medium text-slate-400 mt-0.5">{report.reportIds.length} day{report.reportIds.length !== 1 ? 's' : ''}</p>
                          </div>
                          <span className={`shrink-0 ml-3 px-3 py-1 rounded-xl text-xs font-black uppercase tracking-wide border ${statusColor}`}>
                            {statusLabel}
                          </span>
                        </div>

                        {/* Key numbers */}
                        <div className="px-5 py-4 space-y-3 flex-1">
                          <div className="grid grid-cols-2 gap-3">
                            <div className="bg-slate-50 rounded-xl px-4 py-3">
                              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Gross Sales</p>
                              <p className="text-base font-black text-slate-800 tabular-nums">{fmt(report.grossSales)}</p>
                            </div>
                            <div className="bg-rose-50 rounded-xl px-4 py-3">
                              <p className="text-[10px] font-bold text-rose-400 uppercase tracking-widest mb-1">Deductions</p>
                              <p className="text-base font-black text-rose-600 tabular-nums">-{fmt(totalDeductions)}</p>
                            </div>
                            <div className={`rounded-xl px-4 py-3 ${adjustedRoi < 0 ? 'bg-rose-50' : 'bg-emerald-50'}`}>
                              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Net ROI</p>
                              <p className={`text-base font-black tabular-nums ${adjustedRoi < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{fmt(adjustedRoi)}</p>
                            </div>
                            {owners.length > 0 && (() => {
                              const myBranch = branchById.get(report.branchId);
                              const myOwner = Array.isArray(myBranch?.owners) ? (myBranch!.owners as any[])[0] : null;
                              if (!myOwner) return null;
                              const ownerTargeted = ownerAdj.filter(a => a.targetOwner === myOwner.name).reduce((s, a) => s + a.amount, 0);
                              const share = distributableRoi * (myOwner.percentage / 100) + ownerTargeted;
                              return (
                                <div className="bg-indigo-50 rounded-xl px-4 py-3">
                                  <p className="text-[10px] font-bold text-indigo-400 uppercase tracking-widest mb-1 truncate">Your Share</p>
                                  <p className={`text-base font-black tabular-nums ${share < 0 ? 'text-rose-600' : 'text-indigo-700'}`}>{fmt(share)}</p>
                                </div>
                              );
                            })()}
                          </div>

                          {/* Note (read-only) */}
                          {noteText && (
                            <div className="flex items-start gap-2 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2.5">
                              <svg className="w-3 h-3 text-amber-400 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                              <p className="text-xs text-amber-700 leading-relaxed">{noteText}</p>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={`${report.branchId}-${effLabel}`} id={cardId} className={`bg-white rounded-2xl shadow-sm overflow-hidden border flex flex-col ${
                      (sub?.status === 'approved' || sub?.status === 'remitted')  ? 'border-emerald-300' :
                      sub?.status === 'rejected'  ? 'border-rose-300' :
                      'border-slate-100'
                    }`}>

                      {/* Card header */}
                      <div className={`flex items-center justify-between px-6 py-4 border-b ${
                        (sub?.status === 'approved' || sub?.status === 'remitted') ? 'bg-emerald-50 border-emerald-200' :
                        sub?.status === 'rejected' ? 'bg-rose-50 border-rose-200' :
                        sub?.status === 'for_verification' ? 'bg-amber-50 border-amber-200' :
                        'bg-slate-50 border-slate-100'
                      }`}>
                        <div>
                          <p className="font-black text-slate-900 uppercase tracking-tight text-sm leading-none">
                            {activeBranchId
                              ? effLabel
                              : report.branchName.replace('BRANCH - ', '')}
                          </p>
                          <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide mt-0.5">
                            {report.reportIds.length} day{report.reportIds.length !== 1 ? 's' : ''} aggregated
                          </p>
                        </div>
                        {/* Status indicator + mark remitted checkbox */}
                        <div className="flex items-center gap-3">
                          {(sub?.status === 'approved' || sub?.status === 'remitted') && (
                            <div className="flex items-center gap-1.5">
                              <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span className="text-xs font-black text-emerald-700 uppercase tracking-widest">{adjustedRoi <= 0 ? 'Nothing to Remit' : 'Remitted'}</span>
                            </div>
                          )}
                          {sub?.status === 'rejected' && (
                            <div className="flex items-center gap-1.5">
                              <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                              <span className="text-xs font-black text-rose-600 uppercase tracking-widest">Rejected</span>
                            </div>
                          )}
                          {sub?.status === 'for_verification' && (
                            <div className="flex items-center gap-1.5">
                              <div className="w-2 h-2 rounded-full bg-amber-400 shrink-0 animate-pulse" />
                              <span className="text-xs font-black text-amber-700 uppercase tracking-widest">For Verification</span>
                            </div>
                          )}
                          {(!sub || sub.status === 'submitted' || sub.status === 'validated') && (
                            <div className="flex items-center gap-1.5">
                              <div className={`w-2 h-2 rounded-full shrink-0 ${adjustedRoi <= 0 ? 'bg-slate-400' : 'bg-amber-400'}`} />
                              <span className="text-xs font-semibold text-slate-500 uppercase tracking-widest">
                                {adjustedRoi <= 0 ? 'Nothing To Remit' : 'Pending'}
                              </span>
                            </div>
                          )}
                          {!isReadOnly && (sub?.status === 'approved' || sub?.status === 'remitted') && (
                            <div className="relative group">
                              <input
                                type="checkbox"
                                checked
                                disabled={isReviewing}
                                onChange={() => {
                                  const hasVaultAdj = rowAdj.some(a => a.description === 'VAULT DEPOSIT');
                                  setUnmarkConfirm({ submissionId: sub.id, branchName: report.branchName, periodLabel: effLabel, hasVaultAdj });
                                }}
                                className="w-5 h-5 accent-emerald-600 cursor-pointer disabled:opacity-40"
                                title="Click to unmark remitted"
                              />
                              <span className="pointer-events-none absolute right-full mr-2 top-1/2 -translate-y-1/2 whitespace-nowrap bg-slate-800 text-white text-xs font-bold px-2 py-1 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity">
                                Unmark Remitted
                              </span>
                            </div>
                          )}
                          {!isReadOnly && sub?.status !== 'approved' && sub?.status !== 'remitted' && (
                            <div className="relative group">
                              <input
                                type="checkbox"
                                checked={false}
                                disabled={isReviewing}
                                onChange={() => {
                                  setRemitConfirm({ submissionId: sub?.id ?? null, branchId: report.branchId, periodLabel: effLabel, branchName: report.branchName, grossSales: report.grossSales, salary: report.totalStaffPay, expenses: report.totalExpenses, snapshotAdjustedRoi });
                                }}
                                className="w-5 h-5 accent-emerald-600 cursor-pointer disabled:opacity-40"
                                title="Mark Remitted"
                              />
                              <span className="pointer-events-none absolute right-full mr-2 top-1/2 -translate-y-1/2 whitespace-nowrap bg-slate-800 text-white text-xs font-bold px-2 py-1 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity">
                                Mark Remitted
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* ── For Verification ribbon (legacy status) ── */}
                      {sub?.status === 'for_verification' && !isReadOnly && (
                        <div className="flex items-center justify-end gap-1.5 px-6 py-2 bg-amber-50 border-b border-amber-200">
                          <button onClick={() => handleReview(sub.id, report.branchId, effLabel, 'rejected')} disabled={isReviewing} className="h-9 px-4 bg-white border border-rose-200 text-rose-600 rounded-xl text-xs font-semibold uppercase tracking-wide active:scale-95 transition-all disabled:opacity-40 hover:bg-rose-50">Reject</button>
                          <button onClick={() => setRemitConfirm({ submissionId: sub.id, branchId: report.branchId, periodLabel: effLabel, branchName: report.branchName, grossSales: report.grossSales, salary: report.totalStaffPay, expenses: report.totalExpenses, snapshotAdjustedRoi })} disabled={isReviewing} className="flex items-center gap-1.5 h-9 px-4 bg-emerald-600 text-white rounded-xl text-xs font-semibold uppercase tracking-wide active:scale-95 transition-all disabled:opacity-40 hover:bg-emerald-700"><CheckCircle className="w-3 h-3" /> Approve</button>
                        </div>
                      )}

                      {/* ── Receipt-style body ── */}
                      <div className="px-6 py-5 space-y-0 font-mono text-xs flex-1">

                        {/* Line items */}
                        {(() => {
                          const breakdownKey = `${effLabel}-${report.branchId}`;
                          const isOpen = openGrossBreakdown === breakdownKey;
                          const sorted = [...(report.dailyReports || [])].sort((a, b) => a.reportDate < b.reportDate ? -1 : 1);
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => setOpenGrossBreakdown(isOpen ? null : breakdownKey)}
                                className="w-full flex items-center justify-between py-1.5 group"
                              >
                                <span className="text-slate-500 group-hover:text-slate-700 transition-colors flex items-center gap-1.5">
                                  Gross Sales
                                  <svg className={`w-3 h-3 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7"/>
                                  </svg>
                                </span>
                                <span className="font-bold text-slate-900 tabular-nums group-hover:text-indigo-700 transition-colors">{fmt(report.grossSales)}</span>
                              </button>
                              {isOpen && sorted.length > 0 && (
                                <div className="mb-1 rounded-xl bg-slate-50 border border-slate-100 overflow-hidden">
                                  <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between">
                                    <span className="text-xs font-medium text-slate-400 uppercase tracking-wide">{sorted.length} daily reports</span>
                                    <span className="text-xs font-medium text-slate-400 uppercase tracking-wide">{fmt(report.grossSales)} total</span>
                                  </div>
                                  <div className="divide-y divide-slate-100 max-h-44 overflow-y-auto">
                                    {sorted.map((r, i) => {
                                      const d = parseDate(r.reportDate);
                                      const dayLabel = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).toUpperCase();
                                      return (
                                        <div key={i} className="flex items-center justify-between px-3 py-2">
                                          <span className="text-xs font-bold text-slate-500">{dayLabel}</span>
                                          <span className="text-xs font-black text-slate-800 tabular-nums">{fmt(r.grossSales)}</span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                              {(() => {
                                const pt = paymentTotalsCache[rKey];
                                const isLoadingPt = loadingPaymentKeys.has(rKey);
                                if (isLoadingPt && !pt) {
                                  return (
                                    <div className="pl-3 border-l-2 border-slate-200 mb-1 space-y-0.5">
                                      <div className="flex justify-between py-0.5 items-center">
                                        <div className="h-3 w-10 bg-slate-200 rounded animate-pulse" />
                                        <div className="h-3 w-16 bg-slate-200 rounded animate-pulse" />
                                      </div>
                                    </div>
                                  );
                                }
                                if (!pt || (pt.cash === 0 && pt.gcash === 0)) return null;
                                return (
                                  <div className="pl-3 border-l-2 border-slate-200 mb-1 space-y-0.5">
                                    {pt.cash > 0 && (
                                      <div className="flex justify-between py-0.5">
                                        <span className="text-slate-400 text-xs">↳ Cash</span>
                                        <span className="text-slate-500 tabular-nums text-xs">{fmt(pt.cash)}</span>
                                      </div>
                                    )}
                                    {pt.gcash > 0 && (
                                      <div className="flex justify-between py-0.5">
                                        <span className="text-blue-400 text-xs">↳ GCash</span>
                                        <span className="text-blue-400 tabular-nums text-xs">{fmt(pt.gcash)}</span>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                            </>
                          );
                        })()}
                        <div className="flex justify-between py-1.5">
                          <span className="text-slate-500">Staff Payroll</span>
                          <span className="font-bold text-rose-600 tabular-nums">-{fmt(report.totalStaffPay)}</span>
                        </div>
                        <div className="flex justify-between py-1.5">
                          <span className="text-slate-500">Expenses</span>
                          <span className="font-bold text-rose-600 tabular-nums">-{fmt(report.totalExpenses)}</span>
                        </div>
                        <div className="flex justify-between py-1.5">
                          <span className="text-slate-500">Vault / Bills</span>
                          <span className="font-bold text-rose-600 tabular-nums">-{fmt(displayedVaultBills)}</span>
                        </div>

                        {/* Dotted separator */}
                        <div className="border-t-2 border-dashed border-slate-200 my-2" />

                        {/* Net ROI — always pure arithmetic */}
                        <div className="flex justify-between py-2">
                          <span className="font-black text-slate-900 text-sm uppercase tracking-wide">Net ROI</span>
                          <span className={`font-black text-lg tabular-nums ${displayedNetRoi < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{displayedNetRoi < 0 ? '−' : ''}{fmt(Math.abs(displayedNetRoi))}</span>
                        </div>
                        {nonVaultGlobalAdj !== 0 && (
                          <div className="flex justify-between py-1.5">
                            <span className="text-slate-500 text-xs">Shared Costs</span>
                            <span className={`font-semibold text-xs tabular-nums ${nonVaultGlobalAdj < 0 ? 'text-rose-500' : 'text-emerald-600'}`}>
                              {nonVaultGlobalAdj >= 0 ? '+' : '−'}{fmt(Math.abs(nonVaultGlobalAdj))}
                            </span>
                          </div>
                        )}

                        {(nonVaultGlobalAdj !== 0 || remittanceVaultDepositTotal > 0) && adjustedRoi !== displayedNetRoi && (
                          <div className="flex justify-between py-1.5">
                            <span className="text-xs font-black text-slate-600 uppercase tracking-wide">Adjusted ROI</span>
                            <span className={`text-sm font-black tabular-nums ${adjustedRoi < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{adjustedRoi < 0 ? '−' : ''}{fmt(Math.abs(adjustedRoi))}</span>
                          </div>
                        )}

                        {/* Group levy */}
                        {levy && (
                          <>
                            <div className="border-t border-dotted border-slate-200 my-2" />
                            <div className="flex justify-between py-1.5">
                              <span className="text-indigo-600">{levy.name} ({levy.percentage}%)</span>
                              <span className="font-bold text-indigo-700 tabular-nums">-{fmt(levyCut)}</span>
                            </div>
                          </>
                        )}

                        {/* Dotted separator before owners */}
                        {owners.length > 0 && (
                          <>
                            <div className="border-t-2 border-dashed border-slate-200 my-2" />
                            <div className="text-xs font-medium text-slate-400 uppercase tracking-wider py-1">
                              Owner Distribution{levy ? ` (of ${fmt(distributableRoi)})` : ''}
                            </div>
                            {(() => {
                              const totalPct = owners.reduce((s: number, o: any) => s + (o.percentage || 0), 0) || 100;
                              return owners.map((owner: any, oIdx: number) => {
                                const ownerTargeted = ownerAdj.filter(a => a.targetOwner === owner.name).reduce((s, a) => s + a.amount, 0);
                                const baseShare = distributableRoi * (owner.percentage / totalPct);
                                const takeHome = baseShare + ownerTargeted;
                                return (
                                  <div key={oIdx} className="py-1.5 space-y-0.5">
                                    <div className="flex justify-between">
                                      <span className="text-slate-600 uppercase tracking-wide font-black text-xs">
                                        {owner.name.trim().toUpperCase()} <span className="text-slate-400 font-medium normal-case tracking-normal">({owner.percentage}%)</span>
                                      </span>
                                      {ownerTargeted !== 0
                                        ? <span className="text-xs text-slate-400 tabular-nums">{fmt(baseShare)}</span>
                                        : <span className={`text-xs font-bold tabular-nums ${takeHome < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{fmt(takeHome)}</span>
                                      }
                                    </div>
                                    {ownerTargeted !== 0 && (
                                      <div className="flex justify-between pl-3">
                                        <span className="text-[11px] text-slate-400">Personal adj</span>
                                        <span className={`text-[11px] tabular-nums ${ownerTargeted < 0 ? 'text-rose-400' : 'text-emerald-500'}`}>
                                          {ownerTargeted >= 0 ? '+' : ''}{fmt(ownerTargeted)}
                                        </span>
                                      </div>
                                    )}
                                    {ownerTargeted !== 0 && (
                                      <div className="flex justify-between pl-3 border-t border-dotted border-slate-200 pt-0.5">
                                        <span className="text-xs font-bold text-slate-600">Take-home</span>
                                        <span className={`text-xs font-bold tabular-nums ${takeHome < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{fmt(takeHome)}</span>
                                      </div>
                                    )}
                                  </div>
                                );
                              });
                            })()}
                            {owners.length > 1 && (() => {
                              const totalPct2 = owners.reduce((s: number, o: any) => s + (o.percentage || 0), 0) || 100;
                              const ownerTotal = owners.reduce((s: number, owner: any) => {
                                const ownerTargeted = ownerAdj.filter(a => a.targetOwner === owner.name).reduce((s2: number, a: any) => s2 + a.amount, 0);
                                return s + distributableRoi * (owner.percentage / totalPct2) + ownerTargeted;
                              }, 0);
                              const returnedToBusiness = Math.round((pureNetRoi - ownerTotal) * 100) / 100;
                              return (
                                <>
                                  <div className="border-t border-dotted border-slate-200 my-1" />
                                  <div className="flex justify-between py-1">
                                    <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Total Owner Payout</span>
                                    <span className="font-black text-sm tabular-nums text-slate-800">{fmt(ownerTotal)}</span>
                                  </div>
                                  {returnedToBusiness > 0.01 && (
                                    <div className="flex justify-between py-0.5">
                                      <span className="text-[11px] text-slate-400 italic">Returned to business</span>
                                      <span className="text-[11px] text-slate-400 tabular-nums">+{fmt(returnedToBusiness)}</span>
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </>
                        )}
                        {owners.length === 0 && (
                          <p className="text-xs text-slate-400 italic py-2">No owners configured</p>
                        )}
                      </div>{/* /receipt-body */}

                      {/* ── Adjustments panel — full card width for spacious columnar layout ── */}
                      {(rowAdj.length > 0 || adjFormKey === rKey) && (
                        <div className="border-t border-slate-100 dark:border-slate-700">
                          <button
                            onClick={() => setAdjExpandedKeys(prev => {
                              const next = new Set(prev);
                              next.has(rKey) ? next.delete(rKey) : next.add(rKey);
                              return next;
                            })}
                            className="w-full flex items-center justify-between px-6 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-700/30 transition-colors"
                          >
                            <span className="text-xs font-medium text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                              Adjustments {rowAdj.length > 0 && <span className="ml-1 text-slate-300">({rowAdj.length})</span>}
                            </span>
                            <svg className={`w-3.5 h-3.5 text-slate-400 transition-transform ${adjExpandedKeys.has(rKey) ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                            </svg>
                          </button>
                          {adjExpandedKeys.has(rKey) && <div className="px-6 pb-4 space-y-3">

                          {rowAdj.length > 0 && (() => {
                            const canDelete = !isReadOnly && sub?.status !== 'approved';
                            const ownerNames: string[] = owners.map((o: any) => o.name as string);
                            const nonVaultAdj = rowAdj.filter(a => a.description !== 'VAULT DEPOSIT');
                            const vaultAdj = rowAdj.filter(a => a.description === 'VAULT DEPOSIT');
                            const hasOwnerCols = ownerNames.length >= 2 && nonVaultAdj.some(a => !!a.targetOwner);

                            const renderRow = (adj: RemittanceAdjustment) => (
                              <div key={adj.id} className="flex items-center justify-between gap-3 py-1">
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${adj.amount >= 0 ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-tight">{adj.description}</span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className={`text-xs font-black tabular-nums ${adj.amount < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                                    {adj.amount >= 0 ? '+' : ''}{fmt(adj.amount)}
                                  </span>
                                  {canDelete && (
                                    <button onClick={() => handleDeleteAdjustment(adj.id)} className="text-slate-400 hover:text-rose-400 transition-colors p-0.5">
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );

                            return (
                              <div className="space-y-2">
                                {vaultAdj.map(a => (
                                  <div key={a.id} className="flex items-center gap-2 py-1">
                                    <Landmark className="w-3.5 h-3.5 text-teal-500 shrink-0" />
                                    <span className="text-xs font-black text-teal-600 dark:text-teal-400 uppercase tracking-widest flex-1">Vault Deposit</span>
                                    <span className="text-sm font-black text-teal-600 dark:text-teal-400 tabular-nums">{fmt(Math.abs(a.amount))}</span>
                                  </div>
                                ))}

                                {!hasOwnerCols && <div className="space-y-0.5">{nonVaultAdj.map(renderRow)}</div>}

                                {hasOwnerCols && (() => {
                                  const globalRows = nonVaultAdj.filter(a => !a.targetOwner);
                                  const ownerBuckets = ownerNames.map((name: string) => ({
                                    name,
                                    rows: nonVaultAdj.filter(a => a.targetOwner === name),
                                    net: nonVaultAdj.filter(a => a.targetOwner === name).reduce((s, a) => s + a.amount, 0),
                                  }));
                                  return (
                                    <div className="space-y-3">
                                      {ownerBuckets.map(bucket => bucket.rows.length > 0 && (
                                        <div key={bucket.name} className="space-y-1">
                                          <div className="flex items-center justify-between">
                                            <p className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest">{bucket.name}</p>
                                            <span className={`text-xs font-black tabular-nums ${bucket.net < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                                              {bucket.net >= 0 ? '+' : ''}{fmt(bucket.net)}
                                            </span>
                                          </div>
                                          <div className="pl-3 border-l-2 border-slate-100 dark:border-slate-700 space-y-1">
                                            {bucket.rows.map(adj => (
                                              <div key={adj.id} className="flex items-center justify-between gap-2">
                                                <div className="flex items-center gap-1.5 min-w-0">
                                                  <div className={`w-1 h-1 rounded-full shrink-0 ${adj.amount >= 0 ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                                                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase tracking-tight">{adj.description}</span>
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                  <span className={`text-[11px] font-bold tabular-nums ${adj.amount < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                                                    {adj.amount >= 0 ? '+' : ''}{fmt(adj.amount)}
                                                  </span>
                                                  {canDelete && (
                                                    <button onClick={() => handleDeleteAdjustment(adj.id)} className="text-slate-400 hover:text-rose-400 transition-colors p-0.5">
                                                      <Trash2 className="w-2.5 h-2.5" />
                                                    </button>
                                                  )}
                                                </div>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      ))}
                                      {globalRows.length > 0 && (
                                        <div className="space-y-1 pt-1">
                                          <p className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest">Shared / Global</p>
                                          <div className="pl-3 border-l-2 border-slate-100 dark:border-slate-700 space-y-1">
                                            {globalRows.map(renderRow)}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              </div>
                            );
                          })()}
                          </div>}
                        </div>
                      )}

                      {/* Buttons / adj form — anchored to card bottom */}
                      {!isReadOnly && sub?.status !== 'approved' && (
                        <div className="px-6 pb-4">
                          {adjFormKey !== rKey && (
                            <div className="grid grid-cols-2 gap-2 mt-0">
                              <button
                                onClick={() => { setAdjFormMode('add'); setAdjForm({ description: '', amount: '' }); setAdjTargetOwner(''); setAdjTransferFrom(''); setAdjTransferTo(''); setIsVaultDeposit(false); setAdjFormKey(rKey); }}
                                className="flex flex-col items-start gap-2 p-3 bg-slate-900 text-white rounded-2xl active:scale-95 transition-all hover:bg-slate-700"
                              >
                                <div className="w-7 h-7 rounded-lg bg-white/10 flex items-center justify-center">
                                  <Plus className="w-3.5 h-3.5" />
                                </div>
                                <div>
                                  <p className="text-xs font-black uppercase tracking-wide leading-none">Add</p>
                                  <p className="text-xs font-medium text-white/50 mt-0.5 leading-none">to ROI</p>
                                </div>
                              </button>
                              <button
                                onClick={() => { setAdjFormMode('deduct'); setAdjForm({ description: '', amount: '' }); setAdjTargetOwner(''); setAdjTransferFrom(''); setAdjTransferTo(''); setIsVaultDeposit(false); setAdjFormKey(rKey); }}
                                className="flex flex-col items-start gap-2 p-3 bg-white border border-slate-200 text-slate-700 rounded-2xl active:scale-95 transition-all hover:bg-slate-50"
                              >
                                <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center">
                                  <Minus className="w-3.5 h-3.5 text-slate-500" />
                                </div>
                                <div>
                                  <p className="text-xs font-black uppercase tracking-wide leading-none text-slate-800">Deduct</p>
                                  <p className="text-xs font-medium text-slate-400 mt-0.5 leading-none">from ROI</p>
                                </div>
                              </button>
                              {/* Vault Deposit — only shown if branch has vault enabled */}
                              {branchById.get(report.branchId)?.vaultEnabled && (
                                <button
                                  onClick={() => { setAdjFormMode('deduct'); setIsVaultDeposit(true); setAdjForm({ description: 'VAULT DEPOSIT', amount: '' }); setAdjTargetOwner(''); setAdjTransferFrom(''); setAdjTransferTo(''); setAdjFormKey(rKey); }}
                                  className="col-span-2 flex items-center gap-3 p-3 bg-emerald-50 rounded-2xl active:scale-95 transition-all hover:bg-emerald-100"
                                >
                                  <div className="w-7 h-7 rounded-lg bg-emerald-100 flex items-center justify-center shrink-0">
                                    <svg className="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-black uppercase tracking-wide leading-none text-emerald-800">Vault Deposit</p>
                                    <p className="text-xs font-medium text-emerald-500 mt-0.5 leading-none">Deduct from ROI → credit vault</p>
                                  </div>
                                </button>
                              )}
                              {owners.length >= 2 && (
                                <button
                                  onClick={() => { setAdjFormMode('transfer'); setAdjForm({ description: 'REIMBURSEMENT', amount: '' }); setAdjTargetOwner(''); setAdjTransferFrom(''); setAdjTransferTo(''); setIsVaultDeposit(false); setAdjFormKey(rKey); }}
                                  className="col-span-2 flex items-center gap-3 p-3 bg-indigo-50 border border-indigo-100 rounded-2xl active:scale-95 transition-all hover:bg-indigo-100"
                                >
                                  <div className="w-7 h-7 rounded-lg bg-indigo-100 flex items-center justify-center shrink-0">
                                    <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-600" />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-black uppercase tracking-wide leading-none text-indigo-800">Owner Reimbursement</p>
                                    <p className="text-xs font-medium text-indigo-400 mt-0.5 leading-none">Debit one, credit another</p>
                                  </div>
                                </button>
                              )}
                            </div>
                          )}
                          {adjFormKey === rKey && (() => {
                            rKeyRef.current = rKey;
                            const branchObj = branchById.get(report.branchId);
                            const vaultEligible = adjFormMode === 'deduct' && !!branchObj?.vaultEnabled;

                            if (adjFormMode === 'transfer') return (
                              <div className="border border-indigo-200 bg-indigo-50 rounded-2xl p-4 space-y-2.5">
                                <div className="flex items-center gap-2">
                                  <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                  <span className="text-xs font-semibold text-indigo-700 uppercase tracking-wide">Owner Transfer</span>
                                </div>
                                <p className="text-xs text-indigo-500">Debit one owner and credit another. Net ROI is unchanged.</p>
                                <div className="space-y-2">
                                  <div className="space-y-1">
                                    <p className="text-xs font-semibold text-indigo-600 uppercase tracking-widest pl-1">From (pays)</p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {owners.map((o: any) => (
                                        <button key={o.name} type="button"
                                          onClick={() => { setAdjTransferFrom(o.name); if (o.name === adjTransferTo) setAdjTransferTo(''); }}
                                          className={`px-3 py-1.5 rounded-xl text-xs font-black uppercase tracking-wide transition-all active:scale-95 ${adjTransferFrom === o.name ? 'bg-rose-500 text-white shadow-sm' : 'bg-white border border-indigo-200 text-indigo-700 hover:border-indigo-400'}`}
                                        >{o.name}</button>
                                      ))}
                                    </div>
                                  </div>
                                  <div className="space-y-1">
                                    <p className="text-xs font-semibold text-indigo-600 uppercase tracking-widest pl-1">To (receives)</p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {owners.filter((o: any) => o.name !== adjTransferFrom).map((o: any) => (
                                        <button key={o.name} type="button"
                                          onClick={() => setAdjTransferTo(o.name)}
                                          className={`px-3 py-1.5 rounded-xl text-xs font-black uppercase tracking-wide transition-all active:scale-95 ${adjTransferTo === o.name ? 'bg-emerald-500 text-white shadow-sm' : 'bg-white border border-indigo-200 text-indigo-700 hover:border-indigo-400'}`}
                                        >{o.name}</button>
                                      ))}
                                      {!adjTransferFrom && (
                                        <span className="text-xs font-medium text-indigo-300 italic px-1 py-1.5">Select "From" first</span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                                <input type="text" value={adjForm.description} onChange={e => setAdjForm(f => ({ ...f, description: e.target.value }))} placeholder="Reason (e.g. Reimbursement)" className="w-full bg-white border border-indigo-200 px-4 py-2.5 rounded-xl text-xs font-bold uppercase outline-none focus:border-indigo-400" />
                                <div className="relative">
                                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400">₱</span>
                                  <input type="number" step="0.01" min="0" value={adjForm.amount} onChange={e => setAdjForm(f => ({ ...f, amount: e.target.value }))} placeholder="0.00" className="w-full bg-white border border-indigo-200 pl-8 pr-4 py-2.5 rounded-xl text-sm font-black outline-none focus:border-indigo-400 tabular-nums" />
                                </div>
                                {adjTransferFrom && adjTransferTo && adjForm.amount && (
                                  <div className="bg-white border border-indigo-100 rounded-xl px-3 py-2 text-xs text-indigo-700 space-y-0.5">
                                    <div className="flex justify-between"><span>{adjTransferFrom}</span><span className="font-black text-rose-500">-{fmt(parseFloat(adjForm.amount) || 0)}</span></div>
                                    <div className="flex justify-between"><span>{adjTransferTo}</span><span className="font-black text-emerald-600">+{fmt(parseFloat(adjForm.amount) || 0)}</span></div>
                                  </div>
                                )}
                                <div className="grid grid-cols-2 gap-2">
                                  <button onClick={() => { setAdjFormKey(null); setAdjForm({ description: '', amount: '' }); setAdjTransferFrom(''); setAdjTransferTo(''); }} className="h-10 bg-white border border-slate-200 text-slate-500 rounded-xl text-xs font-semibold uppercase tracking-wide">Cancel</button>
                                  <button onClick={() => handleTransferAdjustment(report.branchId, effLabel)} disabled={isSavingAdj || !adjTransferFrom || !adjTransferTo || !adjForm.description.trim() || !adjForm.amount} className="h-10 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold uppercase tracking-wide disabled:opacity-40">{isSavingAdj ? '…' : 'Transfer'}</button>
                                </div>
                              </div>
                            );

                            return (
                            <div className={`border rounded-2xl p-4 space-y-2.5 ${isVaultDeposit ? 'bg-emerald-50 border-emerald-200' : 'bg-slate-50 border-slate-200'}`}>
                              <div className="flex items-center gap-2">
                                {adjFormMode === 'add' ? <Plus className="w-3.5 h-3.5 text-slate-500 shrink-0" /> : <Minus className="w-3.5 h-3.5 text-slate-500 shrink-0" />}
                                <span className={`text-xs font-semibold uppercase tracking-wide ${isVaultDeposit ? 'text-emerald-700' : 'text-slate-700'}`}>
                                  {adjFormMode === 'add'
                                    ? adjTargetOwner ? `Add to ${adjTargetOwner}` : 'Add to ROI'
                                    : isVaultDeposit ? 'Deposit to Vault' : adjTargetOwner ? `Deduct from ${adjTargetOwner}` : 'Deduct from ROI'}
                                </span>
                              </div>

                              {isVaultDeposit && (
                                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200">
                                  <svg className="w-3.5 h-3.5 text-emerald-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>
                                  <span className="text-xs font-semibold text-emerald-700">Amount will be credited to branch vault</span>
                                </div>
                              )}

                              <input
                                type="text"
                                value={adjForm.description}
                                onChange={e => !isVaultDeposit && setAdjForm(f => ({ ...f, description: e.target.value }))}
                                readOnly={isVaultDeposit}
                                placeholder={adjFormMode === 'add' ? 'Reason (e.g. Boosting)' : 'Reason (e.g. Extra Expense)'}
                                autoFocus={!isVaultDeposit}
                                className={`w-full border px-4 py-2.5 rounded-xl text-xs font-bold uppercase outline-none transition-colors ${isVaultDeposit ? 'bg-emerald-100 border-emerald-200 text-emerald-800 cursor-default' : 'bg-white border-slate-200 focus:border-slate-400'}`}
                              />

                              {/* Hide owners when vault deposit is checked */}
                              {owners.length > 0 && !isVaultDeposit && (
                                <select
                                  value={adjTargetOwner}
                                  onChange={e => setAdjTargetOwner(e.target.value)}
                                  className="w-full bg-white border border-slate-200 px-4 py-2.5 rounded-xl text-xs font-bold uppercase outline-none focus:border-slate-400 transition-colors appearance-none"
                                >
                                  <option value="">All Owners (Global)</option>
                                  {owners.map((o: any) => (
                                    <option key={o.name} value={o.name}>{o.name}</option>
                                  ))}
                                </select>
                              )}

                              <div className="relative">
                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400">₱</span>
                                <input
                                  type="number" step="0.01" min="0"
                                  max={isVaultDeposit ? adjustedRoi : undefined}
                                  value={adjForm.amount}
                                  onChange={e => {
                                    let val = e.target.value;
                                    if (isVaultDeposit) {
                                      const num = parseFloat(val);
                                      if (!isNaN(num) && num > adjustedRoi) val = String(adjustedRoi);
                                    }
                                    setAdjForm(f => ({ ...f, amount: val }));
                                  }}
                                  placeholder="0.00"
                                  autoFocus={isVaultDeposit}
                                  className="w-full bg-white border border-slate-200 pl-8 pr-4 py-2.5 rounded-xl text-sm font-black outline-none focus:border-slate-400 transition-colors tabular-nums"
                                />
                              </div>
                              {isVaultDeposit && (
                                <p className="text-xs font-semibold text-emerald-700">Max: {fmt(adjustedRoi)} (adjusted ROI)</p>
                              )}
                              <div className="grid grid-cols-2 gap-2">
                                <button
                                  onClick={() => { setAdjFormKey(null); setAdjForm({ description: '', amount: '' }); setAdjTargetOwner(''); setIsVaultDeposit(false); }}
                                  className="h-10 bg-white border border-slate-200 text-slate-500 rounded-xl text-xs font-semibold uppercase tracking-wide"
                                >
                                  Cancel
                                </button>
                                <button
                                  onClick={() => handleAddAdjustment(report.branchId, effLabel, adjustedRoi)}
                                  disabled={isSavingAdj || !adjForm.description.trim() || !adjForm.amount}
                                  className={`h-10 text-white rounded-xl text-xs font-semibold uppercase tracking-wide disabled:opacity-40 ${isVaultDeposit ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-slate-900'}`}
                                >
                                  {isSavingAdj ? '…' : isVaultDeposit ? 'Deposit' : 'Save'}
                                </button>
                              </div>
                            </div>
                            );
                          })()}
                        </div>
                      )}

                      {/* Admin Note — always anchored to card bottom */}
                      <div className="border-t border-slate-100 px-6 py-4">
                        <div className="flex items-start gap-2">
                          <svg className="w-3.5 h-3.5 text-slate-300 mt-2.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                          <textarea
                            rows={1}
                            placeholder="Add a note (visible in email report)..."
                            defaultValue={branchNotes[`${report.branchId}::${effLabel}`] || ''}
                            onBlur={e => {
                              const val = e.target.value;
                              const existing = branchNotes[`${report.branchId}::${effLabel}`] || '';
                              if (val !== existing) handleSaveNote(report.branchId, effLabel, val);
                            }}
                            className="flex-1 text-xs text-slate-600 placeholder:text-slate-300 bg-transparent border-none outline-none resize-none leading-relaxed"
                          />
                          {savingNoteKey === `${report.branchId}::${effLabel}` && (
                            <span className="text-xs text-slate-300 shrink-0 mt-2">saving…</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
        </div>
        ) : (
        /* ── Multi-branch: not used in branch detail, placeholder ── */
        null
        )
      )}
      </>
      )}

      {/* ── Email Remittance Report Modal ── */}
      {emailReportModal && createPortal(
        <div
          className="fixed inset-0 z-[9999] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => { if (!emailReportSending) { setEmailReportModal(false); setEmailReportDone(null); } }}
        >
          <div
            className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-lg shadow-xl animate-in zoom-in-95 duration-200 overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="bg-slate-900 px-6 pt-6 pb-5">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-600/20 flex items-center justify-center shrink-0">
                  <svg className="w-5 h-5 text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-base font-black text-white uppercase tracking-tight leading-tight">Email Remittance Report</h3>
                  <p className="text-xs font-medium text-slate-400 mt-0.5">Preview what will be sent before confirming</p>
                </div>
              </div>

              {/* Stat pills */}
              <div className="flex items-center gap-2 mt-1">
                <span className="px-3 py-1.5 bg-amber-500/15 border border-amber-500/30 rounded-lg text-xs font-black text-amber-400 uppercase tracking-wide">{emailPreview.pending.length} Pending</span>
                <span className="px-3 py-1.5 bg-slate-700 border border-slate-600 rounded-lg text-xs font-black text-slate-400 uppercase tracking-wide">{emailPreview.nothingToRemit.length} N/A</span>
                <span className="px-3 py-1.5 bg-emerald-500/15 border border-emerald-500/30 rounded-lg text-xs font-black text-emerald-400 uppercase tracking-wide">{emailPreview.remitted.length} Remitted</span>
              </div>
            </div>

            {/* Body */}
            <div className="px-6 py-5 space-y-4 max-h-[60vh] overflow-y-auto">

              {/* Network summary */}
              {emailPreview.remitted.length > 0 && (
                <div className="bg-slate-900 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-400 uppercase tracking-widest">Total ROI</span>
                    <span className="text-lg font-black text-emerald-400 tabular-nums">{fmt(emailPreview.totalRoi)}</span>
                  </div>
                  {emailPreview.ownerEntries.length > 0 && (
                    <div className="border-t border-slate-700 pt-3 space-y-1.5">
                      <p className="text-xs font-bold text-slate-500 uppercase tracking-widest mb-2">Owner Distribution</p>
                      {emailPreview.ownerEntries.map((o) => (
                        <div key={o.displayName} className="flex items-center justify-between">
                          <span className="text-xs font-black text-slate-300 uppercase tracking-wide">{o.displayName.trim().toUpperCase()}:</span>
                          <span className="text-xs font-black text-white tabular-nums">{fmt(o.amount)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Pending branches */}
              {emailPreview.pending.length > 0 && (
                <div>
                  <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-2">Not Yet Remitted</p>
                  <div className="space-y-1">
                    {emailPreview.pending.map(r => (
                      <div key={r.name} className="flex items-center justify-between px-3 py-2 bg-amber-50 border border-amber-100 rounded-xl">
                        <span className="text-xs font-bold text-slate-700">{r.name}</span>
                        <span className="text-xs text-slate-400">{r.period}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Remitted branches */}
              {emailPreview.remitted.length > 0 && (
                <div>
                  <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-2">Remitted</p>
                  <div className="space-y-1">
                    {emailPreview.remitted.map(r => (
                      <div key={r.name} className="flex items-center justify-between px-3 py-2 bg-emerald-50 border border-emerald-100 rounded-xl">
                        <span className="text-xs font-bold text-slate-700">{r.name}</span>
                        <span className="text-xs font-black text-emerald-600 tabular-nums">{fmt(r.distributableRoi)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Email input */}
              <div className="border-t border-slate-100 pt-4">
                <label className="block text-xs font-black text-slate-500 uppercase tracking-widest mb-1.5">
                  Recipient Email
                </label>
                <input
                  type="email"
                  value={emailReportAddr}
                  onChange={e => setEmailReportAddr(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && emailReportAddr) handleSendEmailReport(); }}
                  placeholder="Enter email address"
                  disabled={emailReportSending}
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-slate-50 text-sm font-medium text-slate-900 placeholder:text-slate-400 outline-none focus:ring-4 focus:ring-indigo-500/10 focus:border-indigo-500 transition-all disabled:opacity-50"
                  autoFocus
                />
              </div>

              {emailReportDone && (
                <div className={`rounded-xl px-4 py-3 text-xs font-semibold leading-relaxed ${emailReportDone.startsWith('Error') ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>
                  {emailReportDone}
                </div>
              )}
            </div>

            {/* Footer */}
            {emailReportDone && !emailReportDone.startsWith('Error') ? (
              <div className="px-6 pb-6 border-t border-slate-100 pt-4">
                <button
                  onClick={() => { setEmailReportModal(false); setEmailReportDone(null); }}
                  className="w-full h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-widest transition-all active:scale-95"
                >
                  Done
                </button>
              </div>
            ) : (
              <div className="px-6 pb-6 flex gap-2 border-t border-slate-100 pt-4">
                <button
                  onClick={() => { setEmailReportModal(false); setEmailReportDone(null); }}
                  disabled={emailReportSending}
                  className="flex-1 h-10 rounded-xl border border-slate-200 text-xs font-black text-slate-600 uppercase tracking-widest hover:bg-slate-50 transition-all disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSendEmailReport}
                  disabled={emailReportSending || !emailReportAddr.trim()}
                  className="flex-1 h-10 rounded-xl bg-indigo-600 text-white text-xs font-black uppercase tracking-widest hover:bg-indigo-700 transition-all active:scale-95 disabled:opacity-40 flex items-center justify-center gap-2"
                >
                  {emailReportSending ? (
                    <>
                      <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      Sending…
                    </>
                  ) : 'Send Report'}
                </button>
              </div>
            )}
          </div>
        </div>,
        document.body
      )}

    </div>
  );
};
