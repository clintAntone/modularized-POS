import React, { useState, useMemo, useEffect } from 'react';
import { useDebounce } from '../../hooks/useDebounce';
import { useQuery } from '@tanstack/react-query';
import ReactDOM from 'react-dom';
import { Branch, BranchVault, SalesReport, Employee } from '../../types';
import { UI_THEME } from '../../constants/ui_designs';
import { playSound, resumeAudioContext } from '../../lib/audio';
import { ReportDashboardModal } from '../dashboard/sections/reports-master/ReportDashboardModal';
import { Pagination } from '../dashboard/sections/common/Pagination';
import { parseDate, toDateStr } from '@/src/utils/reportUtils';
import { getTrueDate, getManilaTodayStr } from '../../lib/time';
import { supabase } from '../../lib/supabase';
import { DB_TABLES, DB_COLUMNS } from '../../constants/db_schema';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

interface SalesHubProps {
  branches: Branch[];
  salesReports: SalesReport[];
  salesReportsLoading?: boolean;
  employees: Employee[];
  onRefresh?: (quiet?: boolean) => void;
}

type SortKey = 'name' | 'sessions' | 'gross' | 'staffPay' | 'operational' | 'vault' | 'net';

export const SalesHub: React.FC<SalesHubProps> = ({ branches, salesReports, salesReportsLoading = false, employees, onRefresh }) => {
  const [selectedDate, setSelectedDate] = useState<string>(getManilaTodayStr());
  const [searchTerm, setSearchTerm] = useState<string>(() => {
    const saved = localStorage.getItem('live_filter_search') || '';
    // If the saved search would hide every available branch, discard it.
    // This prevents a superadmin's leftover filter from blanking the view for a
    // portal user whose assigned branches don't match that search term.
    if (saved && branches.length > 0) {
      const term = saved.toUpperCase();
      const anyMatch = branches.some(b => (b.name || '').toUpperCase().includes(term) || (b.id || '').toUpperCase().includes(term));
      if (!anyMatch) return '';
    }
    return saved;
  });
  const debouncedSearch = useDebounce(searchTerm, 300);
  const [lastSync, setLastSync] = useState<Date>(getTrueDate());
  const [isSyncing, setIsSyncing] = useState(false);
  const [mobileSortBy, setMobileSortBy] = useState<SortKey>('gross');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [selectedReport, setSelectedReport] = useState<{ report: SalesReport; branch: Branch } | null>(null);
  const [liveFilter, setLiveFilter] = useState<'all' | 'live' | 'closed'>('live');
  const [managerFilter, setManagerFilter] = useState<'all' | 'has_manager' | 'no_manager'>('all');
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const [showDownloadConfirm, setShowDownloadConfirm] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showLateOpenDropdown, setShowLateOpenDropdown] = useState(false);
  const [showTopBranches, setShowTopBranches] = useState(false);
  const [showTopBranchesModal, setShowTopBranchesModal] = useState(false);
  const [showMissingModal, setShowMissingModal] = useState(false);
  
  // Pagination State
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(50);

  useEffect(() => {
    setCurrentPage(1); // Reset to first page on search/sort change
  }, [searchTerm, mobileSortBy, selectedDate, managerFilter, liveFilter]);

  useEffect(() => {
    localStorage.setItem('live_filter_search', searchTerm);
  }, [searchTerm]);

  useEffect(() => {
    const interval = setInterval(() => {
      setLastSync(getTrueDate());
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const { data: branchVaults = [] } = useQuery<BranchVault[]>({
    queryKey: ['all_branch_vaults'],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from(DB_TABLES.BRANCH_VAULTS)
        .select(`${DB_COLUMNS.BRANCH_ID}, ${DB_COLUMNS.VAULT_TARGET}, ${DB_COLUMNS.VAULT_BALANCE}, ${DB_COLUMNS.VAULT_INITIAL_BALANCE}, ${DB_COLUMNS.VAULT_START_DATE}`);
      if (error) throw error;
      return (data || []).map((r: any) => ({
        branchId: r[DB_COLUMNS.BRANCH_ID],
        target: Number(r[DB_COLUMNS.VAULT_TARGET] ?? 0),
        balance: Number(r[DB_COLUMNS.VAULT_BALANCE] ?? 0),
        initialBalance: Number(r[DB_COLUMNS.VAULT_INITIAL_BALANCE] ?? 0),
        lastDepositedDate: null,
        startDate: r[DB_COLUMNS.VAULT_START_DATE] ?? null,
      }));
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  // Auto-refresh data every 30 seconds
  useEffect(() => {
    if (!onRefresh) return;
    const interval = setInterval(() => {
      onRefresh();
      setLastSync(getTrueDate());
    }, 30000);
    return () => clearInterval(interval);
  }, [onRefresh]);

  const handleDateShift = (days: number) => {
    const d = parseDate(selectedDate);
    d.setDate(d.getDate() + days);
    setSelectedDate(toDateStr(d));
    playSound('click');
  };

  // Index reports by "branchId|date" for O(1) lookup — avoids O(n²) inside branchStats and missedDaysMap
  const reportIndex = useMemo(() => {
    const map = new Map<string, SalesReport>();
    for (const r of salesReports) {
      map.set(`${r.branchId}|${r.reportDate}`, r);
    }
    return map;
  }, [salesReports]);

  // Index report dates per branch for O(1) existence checks in missedDaysMap
  const reportDatesByBranch = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const r of salesReports) {
      if (!map.has(r.branchId)) map.set(r.branchId, new Set());
      map.get(r.branchId)!.add(r.reportDate);
    }
    return map;
  }, [salesReports]);

  // Compute consecutive days without a report (going back from Manila today) per branch
  const missedDaysMap = useMemo(() => {
    const manilaToday = getManilaTodayStr();
    const map: Record<string, number> = {};
    branches.forEach(branch => {
      let count = 0;
      const d = new Date(manilaToday + 'T12:00:00');
      const branchDates = reportDatesByBranch.get(branch.id);
      for (let i = 0; i < 30; i++) {
        const dateStr = toDateStr(d);
        if (branchDates?.has(dateStr)) break;
        count++;
        d.setDate(d.getDate() - 1);
      }
      map[branch.id] = count;
    });
    return map;
  }, [branches, reportDatesByBranch]);

  const branchStats = useMemo(() => {
    // Ensure we process ALL branches in the registry
    const manilaToday = getManilaTodayStr();
    let stats = branches.map(branch => {
      const report = reportIndex.get(`${branch.id}|${selectedDate}`);
      const todayReport = selectedDate === manilaToday ? report : reportIndex.get(`${branch.id}|${manilaToday}`);
      const todayGross = todayReport?.grossSales || 0;
      const todaySessions = todayReport ? (todayReport.sessionCount ?? todayReport.sessionData?.length ?? 0) : 0;
      const todayStaffPay = todayReport?.totalStaffPay || 0;
      // A branch is "live today" if:
      //  - isOpen=true AND opened today (normal case), OR
      //  - isOpen=true AND has any real activity today (gross, sessions, or attendance/payroll).
      // Stale nodes (isOpen=true from a prior day) with zero activity → offline.
      const isLiveToday = branch.isOpen && (branch.isOpenDate === manilaToday || todayGross > 0 || todaySessions > 0 || todayStaffPay > 0);

      const gross = report?.grossSales || 0;
      const sessions = report ? (report.sessionCount ?? report.sessionData?.length ?? 0) : 0;
      const staffPay = report?.totalStaffPay || 0;

      return {
        id: branch.id,
        name: branch.name,
        isEnabled: branch.isEnabled,
        isOpen: branch.isOpen,
        isLiveToday,
        manager: branch.manager,
        tempManager: branch.tempManager,
        dailyProvisionAmount: branch.dailyProvisionAmount,
        sessions,
        gross,
        staffPay,
        isLegacy: !branch.vaultEnabled,
        operational: (() => {
          const base = (report?.totalExpenses || 0) + (branch.vaultEnabled ? 0 : (report?.totalVaultProvision || 0));
          if (!branch.vaultEnabled) return base;
          // For vault branches: subtract vault-covered portion when totalExpenses was saved
          // as the full amount (transition reports without VAULT_WITHDRAWAL records in expense_data).
          const expData: any[] = report?.expenseData || [];
          const hasVaultRecords = expData.some((e: any) => e.category === 'VAULT_WITHDRAWAL');
          if (hasVaultRecords) return base; // totalExpenses already ROI-only
          const vaultCovered = expData
            .filter((e: any) => e.category === 'OPERATIONAL')
            .reduce((s: number, e: any) => s + Number(e.from_vault || 0), 0);
          return base - vaultCovered;
        })(),
        vault: report?.totalVaultProvision || 0,
        net: report?.netRoi || 0,
        rawReport: report,
        missedDays: missedDaysMap[branch.id] ?? 0,
      };
    });

    // Apply Live Filter
    // For today: use isLiveToday (branch is currently open)
    // For past dates: use whether the branch has a report for that date (gross > 0 or sessions > 0)
    if (liveFilter !== 'all') {
      const isPastDate = selectedDate !== manilaToday;
      stats = stats.filter(b => {
        if (!b.isEnabled) return false;
        const hasReportForDate = b.gross > 0 || b.sessions > 0;
        const isActive = isPastDate ? hasReportForDate : b.isLiveToday;
        return liveFilter === 'live' ? isActive : !isActive;
      });
    }

    // Apply Manager Filter
    if (managerFilter !== 'all') {
      if (managerFilter === 'no_manager') {
        stats = stats.filter(b => !b.manager && !b.tempManager);
      } else if (managerFilter === 'has_manager') {
        stats = stats.filter(b => b.manager || b.tempManager);
      }
    }

    // Apply Search Filter
    if (debouncedSearch.trim()) {
      const term = debouncedSearch.toUpperCase();
      stats = stats.filter(b => (b.name || '').toUpperCase().includes(term) || (b.id || '').toUpperCase().includes(term));
    }

    // Apply Sort
    const dir = sortDir === 'asc' ? 1 : -1;
    return stats.sort((a, b) => {
      if (!a || !b) return 0;
      if (mobileSortBy === 'name') return dir * (a.name || '').localeCompare(b.name || '');
      return dir * ((a[mobileSortBy] || 0) - (b[mobileSortBy] || 0));
    });
  }, [branches, reportIndex, selectedDate, mobileSortBy, sortDir, debouncedSearch, managerFilter, liveFilter, missedDaysMap]);

  const paginatedStats = useMemo(() => {
    const start = (currentPage - 1) * itemsPerPage;
    return branchStats.slice(start, start + itemsPerPage);
  }, [branchStats, currentPage]);

  const totalPages = Math.ceil(branchStats.length / itemsPerPage);

  // Top 10 by sessions — always all branches for selected date, ignores search/live filters
  const topBranches = useMemo(() => {
    return branches
      .map(branch => {
        const report = reportIndex.get(`${branch.id}|${selectedDate}`);
        const sessions = report ? (report.sessionCount ?? report.sessionData?.length ?? 0) : 0;
        return { id: branch.id, name: branch.name, sessions };
      })
      .filter(b => b.sessions > 0)
      .sort((a, b) => b.sessions - a.sessions)
      .slice(0, 10);
  }, [branches, reportIndex, selectedDate]);

  const networkTotals = useMemo(() => {
    // Totals should always reflect the filtered view or the whole network if no filter
    return branchStats.reduce((acc, curr) => ({
      gross: acc.gross + curr.gross,
      staffPay: acc.staffPay + curr.staffPay,
      operational: acc.operational + curr.operational,
      vault: acc.vault + curr.vault,
      net: acc.net + curr.net,
      sessions: acc.sessions + curr.sessions
    }), { gross: 0, staffPay: 0, operational: 0, vault: 0, net: 0, sessions: 0 });
  }, [branchStats]);

  const lateToOpenBranches = useMemo(() => {
    const manilaToday = getManilaTodayStr();
    if (selectedDate !== manilaToday) return [];
    const manilaTime = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(lastSync);
    return branches.filter(branch => {
      if (!branch.isEnabled) return false;
      if (branch.isOpen) return false;
      if (!branch.openingTime) return false;
      if ((branch.name || '').toUpperCase().includes('TEST')) return false;
      // If the branch already has a report for today, it opened at some point — don't flag it
      if (reportIndex.has(`${branch.id}|${manilaToday}`)) return false;
      return manilaTime > branch.openingTime;
    });
  }, [branches, reportIndex, selectedDate, lastSync]);


  const isToday = selectedDate === getManilaTodayStr();

  // Branches with no report filed for the selected date (enabled, non-test)
  const missingReportBranches = useMemo(() => {
    if (!isToday || salesReportsLoading) return [];
    const manilaTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(getTrueDate());
    return branches.filter(b => {
      if (!b.isEnabled) return false;
      if ((b.name || '').toUpperCase().includes('TEST')) return false;
      // Only flag branches whose opening time has already passed
      if (b.openingTime && manilaTime < b.openingTime) return false;
      return !reportIndex.has(`${b.id}|${selectedDate}`);
    }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [branches, reportIndex, salesReportsLoading, selectedDate, isToday, lastSync]);

  const formattedDisplayDate = useMemo(() => {
    const d = parseDate(selectedDate);
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase();
  }, [selectedDate]);

  const handleSortChange = (key: SortKey) => {
    resumeAudioContext();
    playSound('click');
    if (mobileSortBy === key) {
      setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    } else {
      setMobileSortBy(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const handleRowClick = (b: any) => {
    if (b.rawReport) {
      playSound('click');
      const branch = branches.find(br => br.id === b.id);
      if (branch) {
        setSelectedReport({ report: b.rawReport, branch });
      }
    }
  };

  const handleExportPDF = () => {
    resumeAudioContext();
    playSound('success');
    
    const doc = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4'
    });

    // Header
    doc.setFontSize(18);
    doc.setTextColor(15, 23, 42); // slate-900
    doc.text('DAILY NETWORK SALES REPORT', 14, 20);
    
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139); // slate-500
    doc.text(`DATE: ${formattedDisplayDate}`, 14, 28);
    doc.text(`GENERATED AT: ${getTrueDate().toLocaleString()}`, 14, 33);

    const tableData = branchStats.map(b => [
      b.name || 'UNNAMED',
      b.rawReport ? 'SUBMITTED' : 'NO REPORT',
      `P${b.gross.toLocaleString()}`,
      `P${b.staffPay.toLocaleString()}`,
      `P${b.operational.toLocaleString()}`,
      `P${b.vault.toLocaleString()}`,
      `P${b.net.toLocaleString()}`
    ]);

    autoTable(doc, {
      head: [['Branch Node', 'Report', 'Gross', 'Payroll', 'Expenses', 'Vault', 'Net ROI']],
      body: tableData,
      startY: 40,
      theme: 'grid',
      styles: {
        fontSize: 8,
        cellPadding: 3,
        font: 'helvetica',
        valign: 'middle'
      },
      headStyles: {
        fillColor: [5, 150, 105], // emerald-600
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        halign: 'center'
      },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 50 },
        1: { halign: 'center' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right', fontStyle: 'bold' }
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 1) {
          if (data.cell.raw === 'NO REPORT') {
            data.cell.styles.textColor = [225, 29, 72]; // rose-600
            data.cell.styles.fontStyle = 'bold';
          }
        }
      }
    });

    // Summary Section
    const finalY = (doc as any).lastAutoTable.finalY + 10;
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('NETWORK CONSOLIDATED TOTALS:', 14, finalY);
    
    const summaryData = [
      ['Total Units', networkTotals.sessions.toString()],
      ['Total Gross Yield', `P${networkTotals.gross.toLocaleString()}`],
      ['Total Payroll', `P${networkTotals.staffPay.toLocaleString()}`],
      ['Total Expenses', `P${networkTotals.operational.toLocaleString()}`],
      ['Total Vault Fund', `P${networkTotals.vault.toLocaleString()}`],
      ['Total Net ROI', `P${networkTotals.net.toLocaleString()}`]
    ];

    autoTable(doc, {
      body: summaryData,
      startY: finalY + 5,
      theme: 'plain',
      styles: { fontSize: 9, cellPadding: 2 },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 50 },
        1: { halign: 'left', fontStyle: 'bold' }
      }
    });

    doc.save(`Daily_Network_Report_${selectedDate}.pdf`);
    setShowDownloadConfirm(false);
  };

  const handleExportExcel = () => {
    setShowExportMenu(false);
    playSound('click');
    const headers = ['Branch', 'Report Status', 'Gross', 'Payroll', 'Expenses', 'Vault', 'Net ROI', 'Sessions'];
    const rows = branchStats.map(b => [
      b.name || 'Unnamed',
      b.rawReport ? 'Submitted' : 'No Report',
      b.gross,
      b.staffPay,
      b.operational,
      b.vault,
      b.net,
      b.sessions ?? '',
    ]);
    const escape = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers, ...rows].map(r => r.map(escape).join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Daily_Network_Report_${selectedDate}.csv`;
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
    return () => clearTimeout(t);
  }, [showExportMenu]);

  const getFontSize = (value: number) => {
    const len = Math.abs(value).toLocaleString().length;
    if (len > 14) return 'text-lg sm:text-xl';
    if (len > 11) return 'text-xl sm:text-2xl';
    if (len > 8) return 'text-2xl sm:text-3xl';
    return 'text-3xl sm:text-4xl';
  };

  const getMobileFontSize = (value: number) => {
    const len = Math.abs(value).toLocaleString().length;
    if (len > 12) return 'text-sm';
    if (len > 10) return 'text-base';
    return 'text-lg';
  };

  return (
    <div className="relative pb-32">
        {/* Missing report modal */}
        {showMissingModal && ReactDOM.createPortal(
          <div className="fixed inset-0 z-[9999] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200" onClick={() => setShowMissingModal(false)}>
            <div className="bg-white rounded-2xl w-full max-w-md shadow-xl overflow-hidden animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
              {/* Header */}
              <div className="px-6 pt-6 pb-4 border-b border-slate-100">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-black text-amber-500 uppercase tracking-widest mb-1">Today — {formattedDisplayDate}</p>
                    <h3 className="text-[15px] font-black text-slate-900 uppercase tracking-tight leading-tight">
                      {missingReportBranches.length} Branch{missingReportBranches.length !== 1 ? 'es' : ''} Not Yet Open
                    </h3>
                  </div>
                  <button onClick={() => setShowMissingModal(false)} className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400 hover:bg-slate-200 hover:text-slate-700 transition-all shrink-0">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                </div>
              </div>
              {/* List */}
              <div className="relative">
                <div className="max-h-[60vh] overflow-y-auto divide-y divide-slate-50" id="missing-branches-list">
                  {missingReportBranches.map((b, i) => (
                    <div key={b.id} className="flex items-center gap-3 px-6 py-3.5">
                      <span className="text-xs font-black text-slate-300 w-5 shrink-0">{i + 1}</span>
                      <div className="w-7 h-7 rounded-xl bg-amber-50 border border-amber-100 flex items-center justify-center shrink-0">
                        <svg className="w-3.5 h-3.5 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2m6-2a10 10 0 11-20 0 10 10 0 0120 0z" />
                        </svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-black text-slate-800 uppercase tracking-tight truncate leading-none">{b.name}</p>
                        <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">
                          {b.manager ? `MGR: ${b.manager}` : 'No manager assigned'}
                          {b.openingTime ? ` · Opens ${b.openingTime}` : ''}
                        </p>
                      </div>
                      <div className={`shrink-0 w-2 h-2 rounded-full ${b.isOpen ? 'bg-emerald-400' : 'bg-slate-300'}`} />
                    </div>
                  ))}
                </div>
                {/* Fade hint — only shown when list is long enough to scroll */}
                {missingReportBranches.length > 7 && (
                  <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-10 bg-gradient-to-t from-slate-900 to-transparent" />
                )}
              </div>
              {/* Footer */}
              <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end">
                <button
                  onClick={() => setShowMissingModal(false)}
                  className="h-10 px-6 rounded-2xl bg-slate-900 text-white text-xs font-semibold uppercase tracking-wide hover:bg-slate-700 active:scale-95 transition-all"
                >
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {showTopBranchesModal && ReactDOM.createPortal(
          <div className="fixed inset-0 z-[9999] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200" onClick={() => setShowTopBranchesModal(false)}>
            <div className="bg-white rounded-2xl w-full max-w-md shadow-xl overflow-hidden animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
              <div className="px-6 pt-6 pb-4 border-b border-slate-100 flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-black text-amber-500 uppercase tracking-widest mb-1">🏆 Top Branches</p>
                  <h3 className="text-[15px] font-black text-slate-900 uppercase tracking-tight leading-tight">Most Clients · {formattedDisplayDate}</h3>
                </div>
                <button onClick={() => setShowTopBranchesModal(false)} className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400 hover:bg-slate-200 hover:text-slate-700 transition-all shrink-0">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
              <div className="divide-y divide-slate-50">
                {topBranches.map((b, i) => (
                  <div key={b.id} className="flex items-center gap-4 px-6 py-3.5">
                    <span className={`w-6 text-center text-xs font-black shrink-0 ${i === 0 ? 'text-amber-500' : i === 1 ? 'text-slate-400' : i === 2 ? 'text-orange-400' : 'text-slate-300'}`}>{i + 1}</span>
                    <p className="flex-1 text-xs font-black text-slate-800 uppercase tracking-tight truncate">{b.name}</p>
                    <span className="text-sm font-black text-slate-900 tabular-nums shrink-0">{b.sessions} <span className="text-xs font-medium text-slate-400">clients</span></span>
                  </div>
                ))}
              </div>
              <div className="px-6 py-4 border-t border-slate-100 flex justify-end">
                <button onClick={() => setShowTopBranchesModal(false)} className="h-10 px-6 rounded-2xl bg-slate-900 text-white text-xs font-semibold uppercase tracking-wide hover:bg-slate-700 active:scale-95 transition-all">Close</button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {showDownloadConfirm && ReactDOM.createPortal(
          <div className="fixed inset-0 z-[9999] bg-slate-950/95 flex items-center justify-center p-4 animate-in fade-in duration-300" onClick={() => setShowDownloadConfirm(false)}>
            <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl p-8 space-y-6 animate-in zoom-in duration-300" onClick={e => e.stopPropagation()}>
              <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center text-3xl mx-auto shadow-inner">📄</div>
              <div className="text-center space-y-2">
                <h4 className="text-lg font-black text-slate-900 uppercase tracking-tighter">Confirm Export</h4>
                <p className="text-xs font-medium text-slate-400 uppercase tracking-wide leading-relaxed">
                  Generate and download the network sales report for <span className="text-slate-900">{formattedDisplayDate}</span>?
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <button
                  onClick={handleExportPDF}
                  className="w-full bg-emerald-600 text-white font-black py-4 rounded-xl uppercase tracking-widest text-xs shadow-lg hover:bg-emerald-700 transition-all active:scale-95"
                >
                  Confirm Export
                </button>
                <button
                  onClick={() => setShowDownloadConfirm(false)}
                  className="w-full bg-slate-100 text-slate-400 font-black py-4 rounded-xl uppercase tracking-widest text-xs hover:bg-slate-200 transition-all"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
        {selectedReport && (
            <ReportDashboardModal
                report={selectedReport.report}
                branch={selectedReport.branch}
                branchName={selectedReport.branch.name}
                employees={employees}
                onClose={() => setSelectedReport(null)}
                canEdit={false}
                canValidate={true}
                isSuperAdmin={true}
                branches={branches}
                branchVaults={branchVaults}
            />
        )}
        
        {/* ── Main content ─────────────────────────────────────────── */}
        <div className="space-y-6">

        {/* UNIFIED COMMAND BAR */}
        <div className={`bg-white p-4 md:px-8 md:py-6 ${UI_THEME.radius.card} border border-slate-200 shadow-sm no-print space-y-6`}>
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center shadow-lg">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0" /></svg>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-black text-slate-900 uppercase tracking-tighter">Live Sales Hub</h3>
                  <div className="flex items-center gap-1.5 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                    <div className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse"></div>
                    <span className="text-xs font-black text-emerald-800 uppercase tracking-widest">LIVE</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">
                    Last Sync: {lastSync.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </p>
                  <button
                    onClick={() => {
                      if (isSyncing || !onRefresh) return;
                      setIsSyncing(true);
                      onRefresh();
                      setLastSync(getTrueDate());
                      setTimeout(() => setIsSyncing(false), 1500);
                    }}
                    disabled={isSyncing}
                    title="Manual sync"
                    className="flex items-center justify-center w-5 h-5 rounded-full text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 transition-all disabled:opacity-50"
                  >
                    <svg className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* SEARCH + FILTER TOGGLE ROW */}
          <div className="flex flex-row items-center gap-2 sm:gap-4">
            <div className="relative flex-1 group">
              <div className="absolute left-4 md:left-5 top-1/2 -translate-y-1/2 text-slate-300 group-focus-within:text-emerald-500 transition-colors">
                <svg className="w-5 h-5 md:w-6 md:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
              </div>
              <input
                  type="text"
                  placeholder="Search branch name..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-12 md:pl-14 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium focus:bg-white focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/5 transition-all outline-none placeholder:text-slate-300"
              />
            </div>

            <button
              onClick={() => { setIsFiltersOpen(!isFiltersOpen); playSound('click'); }}
              className={`flex items-center gap-2 px-4 py-3 rounded-xl border transition-all text-xs font-semibold uppercase tracking-wide shrink-0 ${isFiltersOpen ? 'bg-slate-900 text-white border-slate-900 shadow-lg' : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-500 hover:text-emerald-600'}`}
            >
              <svg className={`w-4 h-4 transition-transform duration-300 ${isFiltersOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3"><path d="M19 9l-7 7-7-7" /></svg>
              <span className="hidden sm:inline">{isFiltersOpen ? 'Hide Filters' : 'Filters'}</span>
              {liveFilter !== 'all' && !isFiltersOpen && <span className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse"></span>}
            </button>
          </div>

          {isFiltersOpen && (
            <div className="animate-in fade-in slide-in-from-top-2 duration-300 pt-4 border-t border-slate-100">
              <div className="flex flex-col sm:flex-row items-start sm:items-end gap-4">

                {/* Date navigator */}
                <div className="space-y-1.5 flex-1 min-w-0">
                  <p className="text-xs font-medium text-slate-400 uppercase tracking-wide ml-1">Target Date</p>
                  <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 shadow-inner h-10">
                    <button
                      onClick={() => handleDateShift(-1)}
                      className="w-9 h-full flex items-center justify-center hover:bg-white hover:shadow-sm rounded-lg transition-all text-slate-400 hover:text-emerald-600 active:scale-90 shrink-0"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3"><path d="M15 19l-7-7 7-7" /></svg>
                    </button>
                    <div className="relative flex-1 text-center flex items-center justify-center h-full px-2 cursor-pointer">
                      <input
                        type="date"
                        value={selectedDate}
                        onChange={(e) => { setSelectedDate(e.target.value); playSound('click'); }}
                        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-10"
                      />
                      <span className="font-black text-xs text-slate-900 uppercase tracking-tight whitespace-nowrap leading-none pointer-events-none">
                        {formattedDisplayDate}
                      </span>
                    </div>
                    <button
                      onClick={() => handleDateShift(1)}
                      className="w-9 h-full flex items-center justify-center hover:bg-white hover:shadow-sm rounded-lg transition-all text-slate-400 hover:text-emerald-600 active:scale-90 shrink-0"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3"><path d="M9 5l7 7-7 7" /></svg>
                    </button>
                  </div>
                </div>

                {/* Live Status */}
                <div className="space-y-1.5 shrink-0">
                  <p className="text-xs font-medium text-slate-400 uppercase tracking-wide ml-1">Live Status</p>
                  <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 shadow-inner h-10 w-48">
                    {(['all', 'live', 'closed'] as const).map((val) => (
                      <button key={val} onClick={() => { setLiveFilter(val); playSound('click'); }}
                        className={`flex-1 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${liveFilter === val ? 'bg-white text-slate-900 shadow-sm border border-slate-100' : 'text-slate-400 hover:text-slate-600'}`}>
                        {val === 'all' ? 'All' : val === 'live' ? 'Live' : 'Off'}
                      </button>
                    ))}
                  </div>
                </div>

              </div>
            </div>
          )}
        </div>


        {/* ── Top 10 + Missing report — inline row ── */}
        {(topBranches.length > 0 || (isToday && missingReportBranches.length > 0)) && (
          <div className="flex flex-col gap-2">
            <div className="flex gap-2">
              {topBranches.length > 0 && (
                <div className="flex-1 flex items-center gap-3 px-4 py-3 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl min-w-0">
                  <span className="text-sm leading-none shrink-0">🏆</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-black text-slate-900 dark:text-white leading-none truncate">{topBranches[0].name}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-semibold mt-0.5 truncate">
                      {topBranches.slice(1, 2).map(b => b.name).join(', ')}{topBranches.length > 2 ? ` +${topBranches.length - 2} more` : ''}
                    </p>
                  </div>
                  <button
                    onClick={() => { setShowTopBranchesModal(true); playSound('click'); }}
                    className="shrink-0 h-8 px-3 rounded-xl bg-amber-500 text-white text-xs font-black uppercase tracking-wide hover:bg-amber-600 active:scale-95 transition-all"
                  >
                    Show
                  </button>
                </div>
              )}
              {isToday && missingReportBranches.length > 0 && (
                <div className="flex items-center gap-3 px-4 py-3 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl min-w-0">
                  <span className="text-xs leading-none shrink-0">⚠️</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-black text-slate-900 dark:text-white leading-none uppercase tracking-wide">{missingReportBranches.length} STILL CLOSED</p>
                  </div>
                  <button
                    onClick={() => { setShowMissingModal(true); playSound('click'); }}
                    className="shrink-0 h-8 px-3 rounded-xl bg-amber-500 text-white text-xs font-black uppercase tracking-wide hover:bg-amber-600 active:scale-95 transition-all"
                  >
                    Show
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* KPI HUB */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {salesReportsLoading ? (
            <>
              {/* ROI skeleton — full width */}
              <div className={`col-span-2 lg:col-span-4 p-5 sm:p-6 ${UI_THEME.radius.card} border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm flex flex-col justify-center gap-3`}>
                <div className="h-3 w-32 bg-slate-100 dark:bg-slate-700 rounded-full animate-pulse" />
                <div className="h-10 w-48 bg-slate-100 dark:bg-slate-700 rounded-xl animate-pulse" />
              </div>
              {/* 4 equal metric skeletons */}
              {[...Array(4)].map((_, i) => (
                <div key={i} className={`p-5 sm:p-6 ${UI_THEME.radius.card} border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm flex flex-col justify-center gap-3`}>
                  <div className="h-3 w-24 bg-slate-100 dark:bg-slate-700 rounded-full animate-pulse" />
                  <div className="h-8 w-32 bg-slate-100 dark:bg-slate-700 rounded-xl animate-pulse" />
                </div>
              ))}
            </>
          ) : (
            <>
              {/* ROI — full width on both mobile and desktop */}
              <div className={`col-span-2 lg:col-span-4 p-5 sm:p-6 ${UI_THEME.radius.card} border-2 flex flex-col justify-center transition-all duration-500 ${networkTotals.net >= 0 ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}`}>
                <p className={`text-xs font-semibold uppercase tracking-widest ${networkTotals.net >= 0 ? 'text-emerald-500' : 'text-rose-400'}`}>Consolidated ROI</p>
                <p className={`font-bold tabular-nums tracking-tighter mt-2 whitespace-nowrap leading-none ${getFontSize(networkTotals.net)} ${networkTotals.net >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                  {networkTotals.net < 0 ? '−' : ''}₱{Math.abs(networkTotals.net).toLocaleString()}
                </p>
              </div>

              {/* 4 equal metric cards — clean 2×2 on mobile, 1×4 on desktop */}
              <div className={`bg-white dark:bg-slate-800 p-5 sm:p-6 ${UI_THEME.radius.card} border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-center`}>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-widest">Gross Yield</p>
                <p className={`font-bold text-slate-900 dark:text-white mt-2 tabular-nums tracking-tighter whitespace-nowrap leading-none ${getFontSize(networkTotals.gross)}`}>₱{networkTotals.gross.toLocaleString()}</p>
              </div>

              <div className={`bg-white dark:bg-slate-800 p-5 sm:p-6 ${UI_THEME.radius.card} border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-center`}>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-widest">Payroll Total</p>
                <p className={`font-bold text-amber-600 mt-2 tabular-nums tracking-tighter whitespace-nowrap leading-none ${getFontSize(networkTotals.staffPay)}`}>₱{networkTotals.staffPay.toLocaleString()}</p>
              </div>

              <div className={`bg-white dark:bg-slate-800 p-5 sm:p-6 ${UI_THEME.radius.card} border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-center`}>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-widest">Expenses</p>
                <p className={`font-bold text-rose-500 mt-2 tabular-nums tracking-tighter whitespace-nowrap leading-none ${getFontSize(networkTotals.operational)}`}>₱{networkTotals.operational.toLocaleString()}</p>
              </div>

              <div className={`bg-white dark:bg-slate-800 p-5 sm:p-6 ${UI_THEME.radius.card} border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-center`}>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-widest">Rent & Bills</p>
                <p className={`font-bold text-indigo-600 mt-2 tabular-nums tracking-tighter whitespace-nowrap leading-none ${getFontSize(networkTotals.vault)}`}>₱{networkTotals.vault.toLocaleString()}</p>
              </div>
            </>
          )}
        </div>

        <div className="px-1 sm:px-2">
          <Pagination
              currentPage={currentPage}
              totalPages={totalPages}
              onPageChange={setCurrentPage}
              totalItems={branchStats.length}
              itemsPerPage={itemsPerPage}
              onItemsPerPageChange={(n) => { setItemsPerPage(n); setCurrentPage(1); }}
              rightSlot={
                <div className="relative shrink-0">
                  <div className="flex h-8 rounded-xl overflow-hidden">
                    <button onClick={() => { setShowExportMenu(false); setShowDownloadConfirm(true); }} className="flex items-center gap-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold uppercase tracking-wide transition-all active:scale-95">
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                      <span className="hidden sm:inline">Export</span>
                    </button>
                    <div className="w-px bg-emerald-700" />
                    <button onClick={() => setShowExportMenu(v => !v)} className="px-2 bg-emerald-600 hover:bg-emerald-700 text-white transition-all active:scale-95">
                      <svg className={`w-3 h-3 transition-transform ${showExportMenu ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" /></svg>
                    </button>
                  </div>
                  {showExportMenu && (
                    <div className="absolute right-0 top-full mt-2 w-44 bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-700 overflow-hidden z-50">
                      <button onMouseDown={e => e.stopPropagation()} onClick={() => { setShowExportMenu(false); setShowDownloadConfirm(true); }} className="w-full flex items-center gap-3 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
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
              }
          />
        </div>

        {/* DESKTOP TABLE VIEW - ENHANCED READABILITY */}
        <div className={`hidden md:block bg-white ${UI_THEME.radius.card} border border-slate-200 shadow-sm overflow-hidden`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left border-collapse">
              <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                {([
                  { key: 'name',        label: 'Branch Node',  align: 'left',   px: 'px-8', w: 'w-[22%]' },
                  ...(isToday ? [{ key: null, label: 'Status', align: 'center', px: 'px-4', w: 'w-[10%]' }] : []),
                  { key: 'sessions',    label: 'Units',        align: 'right',  px: 'px-4', w: 'w-[8%]'  },
                  { key: 'gross',       label: 'Gross Yield',  align: 'right',  px: 'px-4', w: 'w-[13%]' },
                  { key: 'staffPay',    label: 'Payroll',      align: 'right',  px: 'px-4', w: 'w-[13%]' },
                  { key: 'operational', label: 'Expenses',     align: 'right',  px: 'px-4', w: 'w-[13%]' },
                  { key: 'vault',       label: 'Rent & Bills', align: 'right',  px: 'px-4', w: 'w-[13%]' },
                  { key: 'net',         label: 'Net ROI',      align: 'right',  px: 'px-8', w: 'w-[14%]' },
                ] as { key: SortKey | null; label: string; align: string; px: string; w: string }[]).map(col => (
                  <th key={col.label} className={`${col.px} py-5 ${col.w} text-${col.align} ${UI_THEME.text.metadata} ${col.key ? 'cursor-pointer select-none hover:text-slate-700 group' : ''}`}
                    onClick={col.key ? () => handleSortChange(col.key!) : undefined}
                  >
                    <span className="inline-flex items-center gap-1 justify-end">
                      {col.label}
                      {col.key && mobileSortBy === col.key && (
                        <svg className="w-3 h-3 shrink-0 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3">
                          {sortDir === 'desc'
                            ? <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                            : <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />}
                        </svg>
                      )}
                      {col.key && mobileSortBy !== col.key && (
                        <svg className="w-3 h-3 shrink-0 opacity-0 group-hover:opacity-30 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                        </svg>
                      )}
                    </span>
                  </th>
                ))}
              </tr>
              </thead>
              <tbody>
              {salesReportsLoading ? (
                [...Array(8)].map((_, i) => (
                  <tr key={i}>
                    <td className="px-8 py-6">
                      <div className="space-y-2">
                        <div className="h-3.5 w-36 bg-slate-100 rounded-full animate-pulse" />
                        <div className="h-2.5 w-24 bg-slate-100 rounded-full animate-pulse" />
                      </div>
                    </td>
                    {isToday && <td className="px-4 py-6 text-center"><div className="h-6 w-16 bg-slate-100 rounded-full animate-pulse mx-auto" /></td>}
                    <td className="px-4 py-6 text-right"><div className="h-3.5 w-8 bg-slate-100 rounded-full animate-pulse ml-auto" /></td>
                    <td className="px-4 py-6 text-right"><div className="h-3.5 w-16 bg-slate-100 rounded-full animate-pulse ml-auto" /></td>
                    <td className="px-4 py-6 text-right"><div className="h-3.5 w-16 bg-slate-100 rounded-full animate-pulse ml-auto" /></td>
                    <td className="px-4 py-6 text-right"><div className="h-3.5 w-16 bg-slate-100 rounded-full animate-pulse ml-auto" /></td>
                    <td className="px-4 py-6 text-right"><div className="h-3.5 w-16 bg-slate-100 rounded-full animate-pulse ml-auto" /></td>
                    <td className="pl-4 pr-10 py-6 text-right"><div className="h-8 w-24 bg-slate-100 rounded-xl animate-pulse ml-auto" /></td>
                  </tr>
                ))
              ) : paginatedStats.length > 0 ? paginatedStats.map((b) => {
                const isPositive = b.net >= 0;
                return (
                    <tr
                        key={b.id}
                        onClick={() => handleRowClick(b)}
                        className={`border-b border-slate-100 last:border-b-0 transition-colors group cursor-pointer ${b.rawReport ? 'hover:bg-slate-50/80 dark:hover:bg-slate-700/40' : 'opacity-50 grayscale cursor-not-allowed'}`}
                    >
                      <td className="px-8 py-6">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 uppercase text-sm tracking-tight truncate group-hover:text-emerald-700 transition-colors">{b.name}</p>
                          <p className="text-xs font-semibold text-slate-400 uppercase tracking-widest mt-1">{b.id.toUpperCase()}</p>
                        </div>
                      </td>
                      {isToday && (
                        <td className="px-4 py-6 text-center">
                          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-slate-100 bg-white">
                            <div className={`w-1.5 h-1.5 rounded-full ${b.isLiveToday ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}`}></div>
                            <span className={`text-xs font-bold uppercase tracking-wider ${b.isLiveToday ? 'text-emerald-600' : 'text-slate-400'}`}>{b.isLiveToday ? 'Live' : 'Off'}</span>
                          </div>
                        </td>
                      )}
                      <td className="px-4 py-6 text-right">
                        <span className="text-sm font-semibold text-slate-900 tabular-nums">{b.sessions}</span>
                      </td>
                      <td className="px-4 py-6 text-right">
                        <span className="text-sm font-bold text-slate-900 tabular-nums">₱{b.gross.toLocaleString()}</span>
                      </td>
                      <td className="px-4 py-6 text-right">
                        <span className="text-sm font-semibold text-amber-600 tabular-nums">₱{b.staffPay.toLocaleString()}</span>
                      </td>
                      <td className="px-4 py-6 text-right">
                        <span className="text-sm font-semibold text-rose-500 tabular-nums">₱{b.operational.toLocaleString()}</span>
                      </td>
                      <td className="px-4 py-6 text-right">
                        <span className="text-sm font-semibold text-indigo-700 tabular-nums">₱{b.vault.toLocaleString()}</span>
                      </td>
                      <td className="pl-4 pr-10 py-6 text-right">
                        <div
                            className={`inline-flex items-center px-4 py-2 rounded-xl border transition-all ${isPositive ? 'bg-emerald-50 border-emerald-100' : 'bg-rose-50 border-rose-100'}`}
                        >
                        <span className={`text-base font-bold tabular-nums leading-none truncate max-w-[120px] block ${isPositive ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {b.net < 0 ? '−' : ''}₱{Math.abs(b.net).toLocaleString()}
                        </span>
                        </div>
                      </td>
                    </tr>
                );
              }) : (
                  <tr>
                    <td colSpan={8} className="py-32 text-center">
                      <div className="flex flex-col items-center gap-4 opacity-20">
                        <div className="text-6xl">🏢</div>
                        <p className="text-sm font-bold uppercase tracking-wide">No matching terminals in registry</p>
                      </div>
                    </td>
                  </tr>
              )}
              </tbody>
            </table>
          </div>
        </div>

        {/* MOBILE CARD VIEW */}
        <div className="md:hidden flex items-center gap-3 px-3">
          <div className="flex-1 h-px bg-slate-200"></div>
          <span className="text-xs font-medium text-slate-400 uppercase tracking-wide shrink-0">Branch Sales Reports</span>
          <div className="flex-1 h-px bg-slate-200"></div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:hidden px-3">
          {paginatedStats.map((b) => (
            <div
              key={b.id}
              onClick={() => handleRowClick(b)}
              className={`bg-white ${UI_THEME.radius.card} border border-slate-200 shadow-sm flex flex-col overflow-hidden transition-all duration-200 ${!b.isEnabled ? 'grayscale opacity-70' : ''} ${b.rawReport ? 'cursor-pointer active:scale-[0.98]' : 'cursor-not-allowed opacity-50'}`}
            >
              {/* Header */}
              <div className="px-4 pt-4 pb-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-black text-slate-900 uppercase text-sm tracking-tight leading-tight truncate">{b.name}</h3>
                  {isToday && (
                    <div className="flex items-center gap-1.5 mt-1">
                      <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${b.isLiveToday ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}`} />
                      <span className={`text-xs font-medium uppercase tracking-wide ${b.isLiveToday ? 'text-emerald-600' : 'text-slate-400'}`}>{b.isLiveToday ? 'Live' : 'Offline'}</span>
                    </div>
                  )}
                </div>
                {b.sessions > 0 && (
                  <div className="shrink-0 bg-slate-100 rounded-lg px-2 py-1 text-xs font-black text-slate-600 uppercase tracking-wide">
                    {b.sessions} clients
                  </div>
                )}
              </div>

              {/* Top 3 metric tiles */}
              <div className="grid grid-cols-3 gap-1.5 px-3 pb-1.5">
                <div className="bg-slate-50 dark:bg-slate-700/50 rounded-xl px-2.5 py-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Gross</p>
                  <p className="text-xs font-black text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 truncate">₱{b.gross.toLocaleString()}</p>
                </div>
                <div className="bg-amber-50 dark:bg-amber-900/30 rounded-xl px-2.5 py-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-amber-500 dark:text-amber-400">Salary</p>
                  <p className="text-xs font-black text-amber-600 dark:text-amber-300 tabular-nums mt-0.5 truncate">₱{b.staffPay.toLocaleString()}</p>
                </div>
                <div className="bg-rose-50 dark:bg-rose-900/30 rounded-xl px-2.5 py-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-rose-400 dark:text-rose-400">Expenses</p>
                  <p className="text-xs font-black text-rose-500 dark:text-rose-300 tabular-nums mt-0.5 truncate">₱{b.operational.toLocaleString()}</p>
                </div>
              </div>

              {/* Bottom bento: vault deposit + net ROI */}
              <div className={`mx-3 mb-3 rounded-xl flex items-center justify-between px-4 py-3 border ${
                b.vault > 0
                  ? 'bg-slate-50 border-slate-200 dark:bg-slate-700/50 dark:border-slate-600'
                  : b.net >= 0 ? 'bg-emerald-50 border-emerald-200 dark:bg-emerald-900/30 dark:border-emerald-800' : 'bg-rose-50 border-rose-200 dark:bg-rose-900/30 dark:border-rose-800'
              }`}>
                {b.vault > 0 ? (
                  <>
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-indigo-400 dark:text-indigo-400">Vault Deposit</p>
                      <p className="text-sm font-black text-indigo-600 dark:text-indigo-300 tabular-nums mt-0.5">₱{b.vault.toLocaleString()}</p>
                    </div>
                    <div className="text-right">
                      <p className={`text-xs font-medium uppercase tracking-wide ${b.net >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-400'}`}>Net ROI</p>
                      <p className={`font-black tabular-nums leading-none mt-0.5 ${getMobileFontSize(b.net)} ${b.net >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
                        {b.net < 0 ? '−' : ''}₱{Math.abs(b.net).toLocaleString()}
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <span className={`text-xs font-medium uppercase tracking-wide ${b.net >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-400'}`}>Net ROI</span>
                    <p className={`font-black tabular-nums leading-none ${getMobileFontSize(b.net)} ${b.net >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
                      {b.net < 0 ? '−' : ''}₱{Math.abs(b.net).toLocaleString()}
                    </p>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* MINI STATUS INDICATOR */}
        <div className="flex flex-col items-center gap-2 pt-8 opacity-20 group">
          <p className="text-xs font-black text-slate-400 uppercase tracking-[0.5em]">Synchronized Global Registry v5.2</p>
        </div>

        </div>{/* end main content */}


        {/* ── Late-to-open floating toggle (fixed, desktop only) ── */}
        {lateToOpenBranches.length > 0 && ReactDOM.createPortal(
          <div className="hidden lg:block fixed top-24 right-6 z-50">
            <div className="relative">
              <button
                onClick={() => { setShowLateOpenDropdown(p => !p); playSound('click'); }}
                className="flex items-center gap-2 px-3 py-2 bg-white border border-amber-200 rounded-2xl shadow-sm hover:bg-amber-50 transition-colors whitespace-nowrap"
              >
                <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
                <span className="text-xs font-black text-amber-700 uppercase tracking-widest">
                  {lateToOpenBranches.length} Late
                </span>
                <svg
                  className={`w-3 h-3 text-amber-400 transition-transform duration-200 ${showLateOpenDropdown ? 'rotate-180' : ''}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {showLateOpenDropdown && (
                <div className="absolute top-full right-0 mt-2 w-64 bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xl z-50">
                  <div className="px-4 py-3 border-b border-slate-100">
                    <p className="text-xs font-black text-amber-700 uppercase tracking-widest leading-none">Late to Open</p>
                    <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">Branches not yet opened today</p>
                  </div>
                  <div className="divide-y divide-slate-50 max-h-[50vh] overflow-y-auto">
                    {lateToOpenBranches.map(b => (
                      <div key={b.id} className="px-4 py-3 flex items-center gap-3">
                        <div className="w-6 h-6 rounded-lg bg-amber-50 border border-amber-100 flex items-center justify-center shrink-0">
                          <svg className="w-3 h-3 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2m6-2a10 10 0 11-20 0 10 10 0 0120 0z" />
                          </svg>
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-black text-slate-800 uppercase truncate leading-none">{b.name}</p>
                          <p className="text-xs font-medium text-slate-400 uppercase tracking-wide mt-0.5">
                            {b.openingTime ? `Since ${b.openingTime}` : 'Not opened today'}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}

      </div>
  );
};