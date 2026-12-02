
import React, { useState, useMemo, useEffect, useRef, useTransition } from 'react';
import { Branch, BranchVault, SalesReport } from '../../../types';
import { UI_THEME } from '../../../constants/ui_designs';
import { playSound } from '../../../lib/audio';
import { supabase } from '../../../lib/supabase';
import { DB_TABLES, DB_COLUMNS } from '../../../constants/db_schema';

// Modular Imports
import { ReportFilters } from './reports-master/ReportFilters';
import { ReportTable } from './reports-master/ReportTable';
import { ReportDashboardModal } from './reports-master/ReportDashboardModal';
import { ExportPDFDialog } from './reports-master/ExportPDFDialog';
import { toDateStr, getWeekRange, getReportMonth, parseDate, normalizeDateStr } from '@/src/utils/reportUtils';
import { getManilaTodayStr, getTrueISOString } from '../../../lib/time';
import { logAudit } from '../../../lib/audit';

const manilaYMD = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(d);

interface ReportsMasterProps {
  branch: Branch;
  salesReports: SalesReport[];
  isLoading?: boolean;
  branches?: Branch[];
  branchVaults?: BranchVault[];
  employees?: any[];
  canEdit?: boolean;
  canValidate?: boolean;
  branchVault?: BranchVault | null;
  canDelete?: boolean;
  onDeleted?: () => void;
  onStartDateChange?: (date: string) => void;
}

export type ReportViewType = 'daily' | 'weekly' | 'monthly';
type SortField = 'identity' | 'terminal' | 'yield' | 'payroll' | 'expenses' | 'reserve' | 'roi';
type SortOrder = 'asc' | 'desc';

// Helper to get ISO Week number
// Removed local helpers as they are now in reportUtils

export const ReportsMasterSection: React.FC<ReportsMasterProps> = ({ branch, salesReports, isLoading = false, branches = [], branchVaults = [], employees = [], canEdit = false, canValidate = false, branchVault = null, canDelete = false, onDeleted, onStartDateChange }) => {
  // Merge single branchVault into the array so per-branch lookups work even in branch-manager view
  const effectiveBranchVaults = branchVaults.length > 0
    ? branchVaults
    : branchVault ? [branchVault] : [];

  const [view, setView] = useState<ReportViewType>('daily');
  const [, startTransition] = useTransition();
  const [selectedReport, setSelectedReport] = useState<SalesReport | null>(null);
  const [constituents, setConstituents] = useState<SalesReport[]>([]);
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>('identity');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [showWeeklyBreakdown, setShowWeeklyBreakdown] = useState(false);
  
  // Infinite scroll state
  const PAGE_SIZE = 25;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showMissingPanel, setShowMissingPanel] = useState(false);
  const [showMissingSidebar, setShowMissingSidebar] = useState(false);
  const [fetchingRowId, setFetchingRowId] = useState<string | null>(null);
  const [ignorePendingKey, setIgnorePendingKey] = useState<string | null>(null); // "branchId|date"
  const [ignoringKey, setIgnoringKey] = useState<string | null>(null); // submitting

  const handleIgnoreMissing = async (branchId: string, branchName: string, date: string) => {
    const key = `${branchId}|${date}`;
    setIgnoringKey(key);
    try {
      const id = `report_${branchId}_${date}_IGNORED_${Date.now()}`;
      const { error } = await supabase.from(DB_TABLES.SALES_REPORTS).insert({
        [DB_COLUMNS.ID]:                   id,
        [DB_COLUMNS.BRANCH_ID]:            branchId,
        [DB_COLUMNS.REPORT_DATE]:          date,
        [DB_COLUMNS.SUBMITTED_AT]:         getTrueISOString(),
        [DB_COLUMNS.GROSS_SALES]:          0,
        [DB_COLUMNS.TOTAL_STAFF_PAY]:      0,
        [DB_COLUMNS.TOTAL_EXPENSES]:       0,
        [DB_COLUMNS.TOTAL_VAULT_PROVISION]:0,
        [DB_COLUMNS.NET_ROI]:              0,
        [DB_COLUMNS.SESSION_DATA]:         [],
        [DB_COLUMNS.STAFF_BREAKDOWN]:      [],
        [DB_COLUMNS.EXPENSE_DATA]:         [],
        [DB_COLUMNS.VAULT_DATA]:           [],
        [DB_COLUMNS.BACKFILLED]:           true,
      });
      if (error) throw error;
      await logAudit({
        activityType: 'CREATE',
        entityType:   'SALES_REPORT',
        entityId:     id,
        description:  `Missing report for ${branchName} on ${date} marked as ignored (zero-value entry created)`,
        branchId,
        performerName: 'SUPERADMIN',
      });
      playSound('success');
      setIgnorePendingKey(null);
      onDeleted?.();
    } catch (err: any) {
      console.error('handleIgnoreMissing failed:', err);
      playSound('warning');
    } finally {
      setIgnoringKey(null);
    }
  };

  // Close the floating missing-reports dropdown on scroll so it doesn't trail behind
  useEffect(() => {
    if (!showMissingSidebar) return;
    const close = () => setShowMissingSidebar(false);
    window.addEventListener('scroll', close, { passive: true, capture: true });
    return () => window.removeEventListener('scroll', close, { capture: true });
  }, [showMissingSidebar]);

  // Debounce search: wait 300 ms after the user stops typing before filtering
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearchQuery(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // Notify parent (ArchiveHub) when startDate changes so it can load older data if needed
  useEffect(() => {
    onStartDateChange?.(startDate);
  }, [startDate]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setVisibleCount(PAGE_SIZE); // Reset on view/filter change
  }, [view, debouncedSearchQuery, startDate, endDate]);


  useEffect(() => {
    if (selectedReport) {
      window.history.pushState({ modal: 'report-detail' }, '');
      const handlePop = () => {
        setSelectedReport(null);
        setConstituents([]);
      };
      window.addEventListener('popstate', handlePop);
      return () => window.removeEventListener('popstate', handlePop);
    }
  }, [selectedReport]);

  const handleCloseModal = () => {
    setSelectedReport(null);
    setConstituents([]);
    playSound('click');
    if (window.history.state?.modal === 'report-detail') {
      window.history.back();
    }
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('desc');
    }
    playSound('click');
  };

  // ── Pass 1: filter only (does NOT depend on `view`) ──────────────────────
  const filteredReports = useMemo(() => {
    return (salesReports || []).filter(r => {
      if (branch.id !== 'all' && r.branchId !== branch.id) return false;

      const reportDate = parseDate(r.reportDate);
      if (isNaN(reportDate.getTime())) return false;

      if (startDate && r.reportDate < startDate) return false;
      if (endDate && r.reportDate > endDate) return false;

      if (debouncedSearchQuery.trim()) {
        const q = debouncedSearchQuery.toUpperCase();
        const branchName = (branches.find(b => b.id === r.branchId)?.name || '').toUpperCase();
        const dateStr = r.reportDate.toUpperCase();
        const monthName = reportDate.toLocaleDateString(undefined, { month: 'long' }).toUpperCase();
        const yearStr = reportDate.getFullYear().toString();
        const traceId = r.id.toUpperCase();
        const grossStr = r.grossSales.toString();
        const netStr = r.netRoi.toString();
        const payStr = r.totalStaffPay.toString();
        const expStr = r.totalExpenses.toString();

        if (
          !branchName.includes(q) && !dateStr.includes(q) && !monthName.includes(q) &&
          !yearStr.includes(q) && !traceId.includes(q) && !grossStr.includes(q) &&
          !netStr.includes(q) && !payStr.includes(q) && !expStr.includes(q)
        ) return false;
      }

      return true;
    });
  }, [salesReports, branch.id, debouncedSearchQuery, startDate, endDate, branches]);

  // ── Pass 2: pre-compute ALL three views at once so tab switching is instant ─
  const allViews = useMemo(() => {
    const aggregate = (mode: 'weekly' | 'monthly') => {
      const aggregated: Record<string, SalesReport> = {};
      const subGroups: Record<string, SalesReport[]> = {};
      filteredReports.forEach(r => {
        const d = parseDate(r.reportDate);
        let key = '', label = '', sortDate = '', periodEnd = '';
        const reportType = mode;
        if (mode === 'weekly') {
          const targetBranch = branches.find(b => b.id === r.branchId) || branch;
          const { weekStart, weekEnd, label: weekLabel } = getWeekRange(d, targetBranch);
          const isConsolidated = branch.id === 'all' && !showWeeklyBreakdown;
          key = isConsolidated ? toDateStr(weekStart) : `${r.branchId}-${toDateStr(weekStart)}`;
          label = weekLabel; sortDate = toDateStr(weekStart); periodEnd = toDateStr(weekEnd);
        } else {
          const { month, year } = getReportMonth(d);
          const isConsolidatedMonthly = branch.id === 'all' && !showWeeklyBreakdown;
          key = isConsolidatedMonthly ? `${year}-M${month}` : `${r.branchId}-${year}-M${month}`;
          label = new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }).toUpperCase();
          sortDate = toDateStr(new Date(year, month - 1, 1)); periodEnd = toDateStr(new Date(year, month, 0));
        }
        if (!aggregated[key]) {
          aggregated[key] = { ...r, id: key, branchId: branch.id === 'all' && !showWeeklyBreakdown ? 'all' : r.branchId, reportDate: label, reportType: reportType as any, sortDate, periodEnd, grossSales: 0, totalStaffPay: 0, totalExpenses: 0, totalVaultProvision: 0, netRoi: 0, sessionData: [], sessionCount: 0, staffBreakdown: [], expenseData: [], vaultData: [], backfilled: false };
          subGroups[key] = [];
        }
        const t = aggregated[key];
        t.grossSales += r.grossSales; t.totalStaffPay += r.totalStaffPay;
        t.totalExpenses += r.totalExpenses; t.totalVaultProvision += r.totalVaultProvision; t.netRoi += r.netRoi;
        subGroups[key].push(r);
      });
      return { displayData: Object.values(aggregated), groupedConstituents: subGroups };
    };
    return {
      daily:   { displayData: filteredReports as SalesReport[], groupedConstituents: {} as Record<string, SalesReport[]> },
      weekly:  aggregate('weekly'),
      monthly: aggregate('monthly'),
    };
  }, [filteredReports, branch.id, branches, showWeeklyBreakdown]);

  const { displayData, groupedConstituents } = allViews[view];

  const sortedData = useMemo(() => {
    return [...displayData].sort((a, b) => {
      let valA: any, valB: any;
      switch (sortField) {
        case 'identity': valA = a.sortDate || a.reportDate; valB = b.sortDate || b.reportDate; break;
        case 'terminal':
          valA = branches.find(br => br.id === a.branchId)?.name || '';
          valB = branches.find(br => br.id === b.branchId)?.name || '';
          break;
        case 'yield': valA = a.grossSales; valB = b.grossSales; break;
        case 'payroll': valA = a.totalStaffPay; valB = b.totalStaffPay; break;
        case 'expenses': valA = a.totalExpenses; valB = b.totalExpenses; break;
        case 'reserve': valA = a.totalVaultProvision; valB = b.totalVaultProvision; break;
        case 'roi': valA = a.netRoi; valB = b.netRoi; break;
        default: valA = a.reportDate; valB = b.reportDate;
      }
      let primary: number;
      if (typeof valA === 'string') {
        primary = sortOrder === 'asc' ? (valA || '').localeCompare(valB || '') : (valB || '').localeCompare(valA || '');
      } else {
        primary = sortOrder === 'asc' ? valA - valB : valB - valA;
      }
      // Tiebreaker: sort by branch name asc when primary values are equal
      if (primary !== 0) return primary;
      const nameA = branches.find(br => br.id === a.branchId)?.name || '';
      const nameB = branches.find(br => br.id === b.branchId)?.name || '';
      return nameA.localeCompare(nameB);
    });
  }, [displayData, sortField, sortOrder, branches]);

  // IntersectionObserver to load more when sentinel enters viewport.
  // Depends on both visibleCount AND sortedData.length so it re-attaches when:
  //   (a) a batch finishes loading (visibleCount ticks up), OR
  //   (b) new data arrives from props while visibleCount hasn't changed yet
  //       (e.g. ArchiveHub loads older records and sortedData grows).
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries[0].isIntersecting) {
          setVisibleCount(c => c + PAGE_SIZE);
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, sortedData.length]);

  const visibleData = useMemo(() => sortedData.slice(0, visibleCount), [sortedData, visibleCount]);

  const handleExportExcel = () => {
    setShowExportMenu(false);
    playSound('click');
    const getBranchName = (id: string) => branches.find(b => b.id === id)?.name || id;
    const headers = ['Date / Period', 'Branch', 'Sessions', 'Gross', 'Payroll', 'Expenses', 'Vault', 'Net ROI'];
    const rows = sortedData.map((r: any) => [
      r.sortDate || r.reportDate || '',
      getBranchName(r.branchId || ''),
      r.sessionData?.length ?? '',
      r.grossSales ?? '',
      r.totalStaffPay ?? '',
      r.totalExpenses ?? '',
      r.totalVaultProvision ?? '',
      r.netRoi ?? '',
    ]);
    const escape = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers, ...rows].map(r => r.map(escape).join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Reports_${view}_${getManilaTodayStr()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    playSound('success');
  };

  useEffect(() => {
    if (!showExportMenu) return;
    const t = setTimeout(() => {
      const close = () => setShowExportMenu(false);
      document.addEventListener('mousedown', close);
      return () => document.removeEventListener('mousedown', close);
    }, 0);
    return () => { clearTimeout(t); };
  }, [showExportMenu]);

  // Maps a raw Supabase row (snake_case) to the SalesReport shape (camelCase)
  const mapRawReport = (r: any): SalesReport => ({
    id: r[DB_COLUMNS.ID],
    branchId: r[DB_COLUMNS.BRANCH_ID],
    reportDate: normalizeDateStr(r[DB_COLUMNS.REPORT_DATE]),
    submittedAt: r[DB_COLUMNS.SUBMITTED_AT],
    grossSales: Number(r[DB_COLUMNS.GROSS_SALES] ?? 0),
    totalStaffPay: Number(r[DB_COLUMNS.TOTAL_STAFF_PAY] ?? 0),
    totalExpenses: Number(r[DB_COLUMNS.TOTAL_EXPENSES] ?? 0),
    totalVaultProvision: Number(r[DB_COLUMNS.TOTAL_VAULT_PROVISION] ?? 0),
    netRoi: Number(r[DB_COLUMNS.NET_ROI] ?? 0),
    backfilled: r[DB_COLUMNS.BACKFILLED] === true,
    sessionData: typeof r[DB_COLUMNS.SESSION_DATA] === 'string' ? JSON.parse(r[DB_COLUMNS.SESSION_DATA]) : (r[DB_COLUMNS.SESSION_DATA] || []),
    staffBreakdown: typeof r[DB_COLUMNS.STAFF_BREAKDOWN] === 'string' ? JSON.parse(r[DB_COLUMNS.STAFF_BREAKDOWN]) : (r[DB_COLUMNS.STAFF_BREAKDOWN] || []),
    expenseData: typeof r[DB_COLUMNS.EXPENSE_DATA] === 'string' ? JSON.parse(r[DB_COLUMNS.EXPENSE_DATA]) : (r[DB_COLUMNS.EXPENSE_DATA] || []),
    vaultData: typeof r[DB_COLUMNS.VAULT_DATA] === 'string' ? JSON.parse(r[DB_COLUMNS.VAULT_DATA]) : (r[DB_COLUMNS.VAULT_DATA] || []),
  });


  // Missing reports: days within the current weekly cycle (cycleStart → yesterday) with no report.
  // Each branch has its own cutoff day — cycle starts the day after cutoff.
  // Cap the lookback at 90 days to match the data fetch window — dates older than that
  // are simply outside the loaded range and should not be flagged as missing.
  const missingBranches = useMemo(() => {
    const manilaToday = getManilaTodayStr();
    const todayDate = new Date(manilaToday + 'T12:00:00+08:00');
    const todayDOW = todayDate.getDay();

    const yesterdayDate = new Date(todayDate);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterdayStr = manilaYMD(yesterdayDate);

    // 90-day fetch boundary — never flag dates older than this as "missing"
    const fetchBoundaryDate = new Date(todayDate);
    fetchBoundaryDate.setDate(fetchBoundaryDate.getDate() - 90);
    const fetchBoundaryStr = manilaYMD(fetchBoundaryDate);

    const targetBranches = (branch.id === 'all' ? branches : branches.filter(b => b.id === branch.id))
      .filter(b => !b.name.toUpperCase().includes('TEST'))
      .filter(b => b.isEnabled !== false);  // skip inactive branches
    const result: { branch: Branch; missingDates: string[] }[] = [];

    targetBranches.forEach(b => {
      // Cycle starts the day after the weekly cutoff
      const cutoff = Number(b.weeklyCutoff ?? 0);
      const cycleStartDOW = (cutoff + 1) % 7;

      // How many days ago did the current cycle start?
      const daysAgo = (todayDOW - cycleStartDOW + 7) % 7;

      // If daysAgo === 0, cycle just started today — nothing to check yet
      if (daysAgo === 0) return;

      const cycleStart = new Date(todayDate);
      cycleStart.setDate(cycleStart.getDate() - daysAgo);
      const cycleStartStr = manilaYMD(cycleStart);

      // Find this branch's earliest report — don't flag gaps before it was operating.
      // If no reports at all, the branch is brand-new and should be skipped entirely.
      const branchReports = salesReports.filter(r => r.branchId === b.id);
      if (branchReports.length === 0) return;
      const firstReportDate = branchReports.reduce(
        (min, r) => (r.reportDate < min ? r.reportDate : min),
        branchReports[0].reportDate
      );

      // Respect the branch's overall data start date, but never go further back
      // than the 90-day fetch boundary — reports beyond that aren't loaded.
      const effectiveStart = [
        cycleStartStr,
        b.cycleStartDate,
        fetchBoundaryStr,
        firstReportDate,
      ].filter(Boolean).reduce((latest, d) => (d! > latest ? d! : latest), cycleStartStr);

      // Walk each day from effectiveStart → yesterday and find missing ones
      const missingDates: string[] = [];
      const cursor = new Date(effectiveStart + 'T12:00:00+08:00');

      while (cursor <= yesterdayDate) {
        const dateStr = manilaYMD(cursor);
        const report = salesReports.find(r => r.branchId === b.id && r.reportDate === dateStr);
        if (!report) missingDates.push(dateStr);
        cursor.setDate(cursor.getDate() + 1);
      }

      if (missingDates.length > 0) result.push({ branch: b, missingDates });
    });

    return result.sort((a, b) => b.missingDates.length - a.missingDates.length);
  }, [branches, branch.id, salesReports]);

  // A filter is active when the user has typed a search, selected dates, or narrowed to a single branch.
  // Showing "missing reports" while filtered is misleading — hide it.
  const isFiltered = !!(debouncedSearchQuery.trim() || startDate || endDate || branch.id !== 'all');


  return (
      <div className={`${UI_THEME.layout.maxContent} flex flex-col lg:flex-row gap-6 lg:gap-8 lg:items-start`}>
        {selectedReport && (
            <ReportDashboardModal
                report={selectedReport}
                constituents={constituents}
                branchName={branch.id === 'all' ? (selectedReport.branchId === 'all' ? 'NETWORK CONSOLIDATED' : (branches.find(b => b.id === selectedReport.branchId)?.name || 'BRANCH NODE')) : branch.name}
                employees={employees}
                onClose={handleCloseModal}
                canEdit={canEdit}
                canValidate={canValidate}
                branch={branches.find(b => b.id === selectedReport.branchId) || branch}
                branches={branches}
                branchVaults={effectiveBranchVaults}
                vaultStartDate={
                  effectiveBranchVaults.find(v => v.branchId === selectedReport.branchId)?.startDate ??
                  branchVault?.startDate ?? null
                }
            />
        )}

        {/* ── Main content ─────────────────────────────────────────────── */}
        <div className="flex-1 min-w-0 space-y-6 md:space-y-8">

        <ReportFilters
            view={view}
            setView={(v) => startTransition(() => setView(v))}
            activeDropdown={activeDropdown}
            setActiveDropdown={setActiveDropdown}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            startDate={startDate}
            setStartDate={setStartDate}
            endDate={endDate}
            setEndDate={setEndDate}
            showBreakdown={showWeeklyBreakdown}
            setShowBreakdown={setShowWeeklyBreakdown}
            isNetworkView={branch.id === 'all'}
        />

        {/* Missing Reports — mobile/tablet inline panel (hidden when filtered or read-only) */}
        {missingBranches.length > 0 && !isFiltered && canEdit && (
          <div className="lg:hidden rounded-2xl border border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/30 overflow-hidden">
            <div className="flex items-center gap-3 px-4 py-3">
              <div className="w-9 h-9 rounded-xl bg-rose-100 dark:bg-rose-900/50 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4 text-rose-500 dark:text-rose-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-black text-rose-800 dark:text-rose-400 uppercase tracking-widest leading-none">Missing Reports</p>
                <p className="text-xs font-bold text-rose-400 dark:text-rose-500 uppercase tracking-widest mt-0.5">
                  {missingBranches.length} {missingBranches.length === 1 ? 'branch has' : 'branches have'} missing reports
                </p>
              </div>
              <button
                onClick={() => { setShowMissingPanel(p => !p); playSound('click'); }}
                className="w-8 h-8 rounded-xl bg-rose-100 dark:bg-rose-900/50 hover:bg-rose-200 dark:hover:bg-rose-900 flex items-center justify-center transition-colors shrink-0"
              >
                <svg
                  className={`w-4 h-4 text-rose-500 dark:text-rose-400 transition-transform duration-200 ${showMissingPanel ? 'rotate-180' : ''}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
            </div>
            {showMissingPanel && (
              <div className="px-4 pb-4 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {missingBranches.map(({ branch: b, missingDates }) => (
                    <div key={b.id} className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/50 rounded-xl px-3 py-2.5">
                      <p className="text-xs font-black text-slate-800 dark:text-slate-100 uppercase tracking-wide truncate">{b.name}</p>
                      <div className="flex flex-col gap-1 mt-1.5">
                        {missingDates.map(d => {
                          const key = `${b.id}|${d}`;
                          const isPending = ignorePendingKey === key;
                          const isSubmitting = ignoringKey === key;
                          return (
                            <div key={d} className="flex items-center gap-2">
                              <span className="flex items-center gap-1 text-xs font-bold text-amber-700 dark:text-amber-400 shrink-0">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 dark:bg-amber-400 shrink-0" />
                                {new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                              </span>
                              {!isPending ? (
                                <button
                                  onClick={() => setIgnorePendingKey(key)}
                                  className="text-[10px] font-black text-amber-400 hover:text-amber-600 dark:text-amber-500 dark:hover:text-amber-300 uppercase tracking-wide transition-colors"
                                >
                                  Ignore
                                </button>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <button
                                    onClick={() => handleIgnoreMissing(b.id, b.name, d)}
                                    disabled={!!isSubmitting}
                                    className="text-[10px] font-black text-white bg-amber-500 hover:bg-amber-600 px-1.5 py-0.5 rounded transition-colors disabled:opacity-50"
                                  >
                                    {isSubmitting ? '…' : 'Confirm'}
                                  </button>
                                  <button
                                    onClick={() => setIgnorePendingKey(null)}
                                    className="text-[10px] font-black text-slate-400 hover:text-slate-600 uppercase tracking-wide transition-colors"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-row items-center gap-4 px-1 sm:px-2">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">
              Showing {Math.min(visibleCount, sortedData.length).toLocaleString()} of {sortedData.length.toLocaleString()} reports
            </p>
          </div>

          <div className="relative shrink-0">
            <div className={`flex h-9 rounded-xl overflow-hidden shadow-sm ${sortedData.length === 0 ? 'opacity-40 pointer-events-none' : ''}`}>
              <button onClick={() => { setShowExportMenu(false); setShowExportDialog(true); playSound('click'); }} className="flex items-center gap-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold uppercase tracking-wide transition-all active:scale-95">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                <span className="hidden sm:inline">Export</span>
              </button>
              <div className="w-px bg-emerald-700" />
              <button onClick={() => setShowExportMenu(v => !v)} className="px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white transition-all active:scale-95">
                <svg className={`w-3 h-3 transition-transform ${showExportMenu ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" /></svg>
              </button>
            </div>
            {showExportMenu && (
              <div className="absolute right-0 top-full mt-2 w-44 bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-700 overflow-hidden z-50">
                <button onMouseDown={e => e.stopPropagation()} onClick={() => { setShowExportMenu(false); setShowExportDialog(true); playSound('click'); }} className="w-full flex items-center gap-3 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
                  <svg className="w-4 h-4 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                  Export PDF
                </button>
                <div className="h-px bg-slate-100 dark:bg-slate-700" />
                <button onMouseDown={e => e.stopPropagation()} onClick={handleExportExcel} className="w-full flex items-center gap-3 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
                  <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                  Export Excel
                </button>
              </div>
            )}
          </div>
        </div>

        {showExportDialog && (
          <ExportPDFDialog
            view={view}
            branches={branches}
            salesReports={salesReports}
            currentBranch={branch}
            onClose={() => setShowExportDialog(false)}
          />
        )}

        <div className="md:hidden flex items-center gap-3 px-1">
          <div className="flex-1 h-px bg-slate-200"></div>
          <span className="text-xs font-medium text-slate-400 uppercase tracking-wide shrink-0">Reports</span>
          <div className="flex-1 h-px bg-slate-200"></div>
        </div>

        {isLoading && salesReports.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 gap-4">
            <div className="w-10 h-10 border-[3px] border-slate-100 border-t-slate-400 rounded-full animate-spin" />
            <p className="text-xs font-black text-slate-300 uppercase tracking-widest">Loading reports…</p>
          </div>
        ) : (
          <>
            <ReportTable
                reports={visibleData}
                branches={branches}
                branchVaults={branchVaults}
                viewMode={view}
                currentBranchId={branch.id}
                sortField={sortField}
                sortOrder={sortOrder}
                onSort={handleSort}
                vaultStartDate={branchVault?.startDate ?? null}
                canDelete={canDelete}
                onDeleted={onDeleted}
                loadingRowId={fetchingRowId}
                onSelect={async (r) => {
                  playSound('click');
                  if (view === 'daily' && supabase) {
                    // Fetch full report data (including session_data) on demand
                    setFetchingRowId(r.id);
                    const { data } = await supabase
                      .from(DB_TABLES.SALES_REPORTS)
                      .select('*')
                      .eq(DB_COLUMNS.ID, r.id)
                      .maybeSingle();
                    setFetchingRowId(null);
                    setSelectedReport(data ? mapRawReport(data) : r);
                  } else {
                    const constituentIds = (groupedConstituents[r.id] || [])
                      .map(c => c.id)
                      .filter(id => !id.includes('-'));
                    if (constituentIds.length > 0 && supabase) {
                      setFetchingRowId(r.id);
                      const { data } = await supabase
                        .from(DB_TABLES.SALES_REPORTS)
                        .select('*')
                        .in(DB_COLUMNS.ID, constituentIds);
                      setFetchingRowId(null);
                      setConstituents(data ? data.map(mapRawReport) : (groupedConstituents[r.id] || []));
                    } else {
                      setConstituents(groupedConstituents[r.id] || []);
                    }
                    setSelectedReport(r);
                  }
                }}
            />

            {/* Infinite scroll sentinel */}
            {visibleCount < sortedData.length && (
              <div ref={sentinelRef} className="flex justify-center py-6">
                <div className="flex gap-1.5">
                  {[0,1,2].map(i => (
                    <div key={i} className="w-1.5 h-1.5 rounded-full bg-slate-300 animate-pulse" style={{ animationDelay: `${i * 150}ms` }} />
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        <div className="flex flex-col items-center gap-2 pt-8 opacity-20 group">
          <div className="flex gap-2">
            {[1,2,3].map(i => <div key={i} className="w-1 h-1 rounded-full bg-slate-400"></div>)}
          </div>
          <p className="text-xs font-black text-slate-400 uppercase tracking-[0.5em]">Network Data Finalized v3.2</p>
        </div>

        </div>{/* end main content */}

        {/* ── Missing reports floating toggle (desktop only) — does NOT affect table width ── */}
        {branch.id === 'all' && !isFiltered && canEdit && missingBranches.length > 0 && (
          <div className="hidden lg:block shrink-0 sticky top-24">
            <div className="relative">
              {/* Toggle pill */}
              <button
                onClick={() => { setShowMissingSidebar(p => !p); playSound('click'); }}
                className="flex items-center gap-2 px-3 py-2 bg-white border border-rose-200 rounded-2xl shadow-sm hover:bg-rose-50 transition-colors whitespace-nowrap"
              >
                <div className="w-2 h-2 rounded-full bg-rose-400 animate-pulse shrink-0" />
                <span className="text-xs font-black text-rose-700 uppercase tracking-widest">
                  {missingBranches.length} Missing
                </span>
                <svg
                  className={`w-3 h-3 text-rose-400 transition-transform duration-200 ${showMissingSidebar ? 'rotate-180' : ''}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {/* Floating dropdown — absolutely positioned, doesn't push table */}
              {showMissingSidebar && (
                <div className="absolute top-full right-0 mt-2 w-64 bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xl z-50">
                  <div className="px-4 py-3 border-b border-slate-100">
                    <p className="text-xs font-black text-rose-700 uppercase tracking-widest leading-none">Missing Reports</p>
                    <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">Within current weekly cycle</p>
                  </div>
                  <div className="divide-y divide-slate-50 max-h-[50vh] overflow-y-auto">
                    {missingBranches.map(({ branch: b, missingDates }) => (
                      <div key={b.id} className="px-4 py-3">
                        <div className="flex items-center gap-2 mb-1.5">
                          <div className="w-6 h-6 rounded-lg bg-rose-50 border border-rose-100 flex items-center justify-center shrink-0">
                            <svg className="w-3 h-3 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                            </svg>
                          </div>
                          <p className="text-xs font-black text-slate-800 uppercase truncate leading-none flex-1">{b.name}</p>
                          <span className="text-xs font-black text-rose-500 bg-rose-50 border border-rose-100 px-1.5 py-0.5 rounded-full shrink-0">{missingDates.length}d</span>
                        </div>
                        <div className="flex flex-col gap-1 pl-8">
                          {missingDates.map(d => {
                            const key = `${b.id}|${d}`;
                            const isPending = ignorePendingKey === key;
                            const isSubmitting = ignoringKey === key;
                            return (
                              <div key={d} className="flex items-center gap-1.5">
                                <span className="text-xs font-bold text-slate-400 bg-slate-50 border border-slate-100 px-1.5 py-0.5 rounded-md shrink-0">
                                  {new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                                </span>
                                {!isPending ? (
                                  <button
                                    onClick={() => setIgnorePendingKey(key)}
                                    className="text-[10px] font-black text-slate-300 hover:text-amber-500 uppercase tracking-wide transition-colors"
                                  >
                                    Ignore
                                  </button>
                                ) : (
                                  <div className="flex items-center gap-1">
                                    <button
                                      onClick={() => handleIgnoreMissing(b.id, b.name, d)}
                                      disabled={!!isSubmitting}
                                      className="text-[10px] font-black text-white bg-amber-500 hover:bg-amber-600 px-1.5 py-0.5 rounded transition-colors disabled:opacity-50"
                                    >
                                      {isSubmitting ? '…' : 'Confirm'}
                                    </button>
                                    <button
                                      onClick={() => setIgnorePendingKey(null)}
                                      className="text-[10px] font-black text-slate-400 hover:text-slate-600 uppercase tracking-wide transition-colors"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

      </div>
  );
};
