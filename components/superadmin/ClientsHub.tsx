import React, { useState, useEffect, useCallback } from 'react';
import { Branch } from '../../types';
import { supabase } from '../../lib/supabase';
import { DB_TABLES, DB_COLUMNS } from '../../constants/db_schema';
import { formatManilaDate, getManilaTodayStr } from '../../lib/time';

interface ClientsHubProps {
  branches: Branch[];
}

interface ClientSummary {
  name: string;
  visitCount: number;
  totalSpend: number;
  lastVisit: string;
  branchIds: Set<string>;
  transactions: ClientTx[];
}

interface ClientTx {
  id: string;
  branchId: string;
  timestamp: string;
  serviceName: string;
  therapistName: string;
  total: number;
  discount: number;
  paymentMethod?: string;
  note?: string;
}

const fmt = (n: number) =>
  '₱' + n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function safeFormatDate(ts: string): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '—';
  return formatManilaDate(d);
}

function subtractDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

export function ClientsHub({ branches }: ClientsHubProps) {
  const today = getManilaTodayStr();

  // Search + filters
  const [nameQuery, setNameQuery]       = useState('');
  const [branchFilter, setBranchFilter] = useState('');           // branch id or ''
  const [dateFrom, setDateFrom]         = useState(subtractDays(today, 30));
  const [dateTo, setDateTo]             = useState(today);
  const [serviceFilter, setServiceFilter] = useState('');
  const [concernFilter, setConcernFilter] = useState('');

  // Results
  const [clients, setClients]       = useState<ClientSummary[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [resultLabel, setResultLabel] = useState('');
  const [expandedClient, setExpandedClient] = useState<string | null>(null);

  const branchMap = Object.fromEntries(
    branches.map(b => [b.id, b.name.replace(/BRANCH\s*-\s*/i, '').trim()])
  );
  const sortedBranches = [...branches].sort((a, b) => a.name.localeCompare(b.name));

  const runSearch = useCallback(async (opts: {
    name: string;
    branchId: string;
    from: string;
    to: string;
    service: string;
    concern: string;
    label: string;
  }) => {
    setIsSearching(true);
    setExpandedClient(null);

    try {
      let q = supabase
        .from(DB_TABLES.TRANSACTIONS)
        .select(`${DB_COLUMNS.ID}, ${DB_COLUMNS.BRANCH_ID}, ${DB_COLUMNS.TIMESTAMP}, ${DB_COLUMNS.CLIENT_NAME}, ${DB_COLUMNS.SERVICE_NAME}, ${DB_COLUMNS.THERAPIST_NAME}, ${DB_COLUMNS.TOTAL}, ${DB_COLUMNS.DISCOUNT}, ${DB_COLUMNS.PAYMENT_METHOD}, ${DB_COLUMNS.NOTE}`)
        .order(DB_COLUMNS.TIMESTAMP, { ascending: false })
        .limit(1500);

      if (opts.name.trim().length >= 2)
        q = q.ilike(DB_COLUMNS.CLIENT_NAME, `%${opts.name.trim()}%`);
      if (opts.branchId)
        q = q.eq(DB_COLUMNS.BRANCH_ID, opts.branchId);
      if (opts.from)
        q = q.gte(DB_COLUMNS.TIMESTAMP, opts.from + 'T00:00:00+08:00');
      if (opts.to)
        q = q.lte(DB_COLUMNS.TIMESTAMP, opts.to + 'T23:59:59+08:00');
      if (opts.service.trim().length >= 2)
        q = q.ilike(DB_COLUMNS.SERVICE_NAME, `%${opts.service.trim()}%`);
      if (opts.concern.trim().length >= 2)
        q = q.ilike(DB_COLUMNS.NOTE, `%${opts.concern.trim()}%`);

      const { data, error } = await q;
      if (error) throw error;

      const map = new Map<string, ClientSummary>();
      for (const t of data ?? []) {
        const raw: string = t[DB_COLUMNS.CLIENT_NAME] || '';
        if (!raw.trim()) continue;
        const key = raw.trim().toUpperCase();
        if (!map.has(key)) {
          map.set(key, { name: raw.trim(), visitCount: 0, totalSpend: 0, lastVisit: '', branchIds: new Set(), transactions: [] });
        }
        const c = map.get(key)!;
        c.visitCount++;
        c.totalSpend += Number(t[DB_COLUMNS.TOTAL] ?? 0);
        if (!c.lastVisit || t[DB_COLUMNS.TIMESTAMP] > c.lastVisit) c.lastVisit = t[DB_COLUMNS.TIMESTAMP];
        c.branchIds.add(t[DB_COLUMNS.BRANCH_ID]);
        c.transactions.push({
          id: t[DB_COLUMNS.ID],
          branchId: t[DB_COLUMNS.BRANCH_ID],
          timestamp: t[DB_COLUMNS.TIMESTAMP],
          serviceName: t[DB_COLUMNS.SERVICE_NAME] || '',
          therapistName: t[DB_COLUMNS.THERAPIST_NAME] || '',
          total: Number(t[DB_COLUMNS.TOTAL] ?? 0),
          discount: Number(t[DB_COLUMNS.DISCOUNT] ?? 0),
          paymentMethod: t[DB_COLUMNS.PAYMENT_METHOD] || undefined,
          note: t[DB_COLUMNS.NOTE] || undefined,
        });
      }

      const sorted = [...map.values()].sort((a, b) => b.lastVisit.localeCompare(a.lastVisit));
      setClients(sorted);
      setResultLabel(opts.label);
    } catch (err) {
      console.error('ClientsHub search error:', err);
    } finally {
      setIsSearching(false);
    }
  }, []);

  // Auto-load recent clients on mount
  useEffect(() => {
    runSearch({ name: '', branchId: '', from: subtractDays(today, 30), to: today, service: '', concern: '', label: 'Recent clients — last 30 days' });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearch = () => {
    const parts: string[] = [];
    if (nameQuery.trim().length >= 2) parts.push(`name "${nameQuery.trim()}"`);
    if (branchFilter) parts.push(branchMap[branchFilter] || branchFilter);
    if (dateFrom || dateTo) parts.push(`${dateFrom || '…'} → ${dateTo || '…'}`);
    if (serviceFilter.trim().length >= 2) parts.push(`service "${serviceFilter.trim()}"`);
    if (concernFilter.trim().length >= 2) parts.push(`concern "${concernFilter.trim()}"`);
    const label = parts.length ? parts.join(' · ') : 'All clients';

    runSearch({ name: nameQuery, branchId: branchFilter, from: dateFrom, to: dateTo, service: serviceFilter, concern: concernFilter, label });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); handleSearch(); }
  };

  const toggleClient = (name: string) =>
    setExpandedClient(prev => (prev === name ? null : name));

  return (
    <div className="max-w-4xl mx-auto space-y-4">

      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-sky-50 flex items-center justify-center flex-shrink-0">
          <svg className="w-5 h-5 text-sky-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </div>
        <div>
          <h1 className="text-lg font-black text-slate-900 tracking-tight">Client Search</h1>
          <p className="text-xs text-slate-500">Search and filter clients across all branches</p>
        </div>
      </div>

      {/* Search + Filter Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">

        {/* Name search row */}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <circle cx="11" cy="11" r="8"/><path strokeLinecap="round" d="M21 21l-4.35-4.35"/>
            </svg>
            <input
              type="search"
              value={nameQuery}
              onChange={e => setNameQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Client name (optional)…"
              autoComplete="off"
              autoCorrect="off"
              className="w-full pl-9 pr-4 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-transparent"
            />
          </div>
          <button
            type="button"
            onClick={handleSearch}
            disabled={isSearching}
            className="px-5 py-2.5 text-sm font-semibold bg-sky-600 text-white rounded-lg hover:bg-sky-700 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            {isSearching ? 'Searching…' : 'Search'}
          </button>
        </div>

        {/* Filter grid */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">

          {/* Branch */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Branch</label>
            <select
              value={branchFilter}
              onChange={e => setBranchFilter(e.target.value)}
              onKeyDown={handleKeyDown}
              className="w-full text-sm border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500 bg-white text-slate-700"
            >
              <option value="">All Branches</option>
              {sortedBranches.map(b => (
                <option key={b.id} value={b.id}>{b.name.replace(/BRANCH\s*-\s*/i, '').trim()}</option>
              ))}
            </select>
          </div>

          {/* Date From */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">From</label>
            <input
              type="date"
              value={dateFrom}
              max={dateTo || today}
              onChange={e => setDateFrom(e.target.value)}
              onKeyDown={handleKeyDown}
              className="w-full text-sm border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500 bg-white text-slate-700"
            />
          </div>

          {/* Date To */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">To</label>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              max={today}
              onChange={e => setDateTo(e.target.value)}
              onKeyDown={handleKeyDown}
              className="w-full text-sm border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500 bg-white text-slate-700"
            />
          </div>

          {/* Service */}
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Service</label>
            <input
              type="text"
              value={serviceFilter}
              onChange={e => setServiceFilter(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="e.g. Hilot…"
              autoComplete="off"
              className="w-full text-sm border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500 bg-white placeholder:text-slate-300"
            />
          </div>

          {/* Concerns (note / medical history) */}
          <div className="space-y-1 col-span-2 md:col-span-4">
            <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Concerns / Medical History</label>
            <input
              type="text"
              value={concernFilter}
              onChange={e => setConcernFilter(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="e.g. Hypertension, Back pain, Diabetes…"
              autoComplete="off"
              className="w-full text-sm border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500 bg-white placeholder:text-slate-300"
            />
          </div>
        </div>

        {/* Quick date presets */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-slate-400 mr-1">Quick:</span>
          {[
            { label: '7d', days: 7 },
            { label: '30d', days: 30 },
            { label: '90d', days: 90 },
            { label: '6mo', days: 180 },
            { label: '1yr', days: 365 },
          ].map(p => (
            <button
              key={p.label}
              type="button"
              onClick={() => { setDateFrom(subtractDays(today, p.days)); setDateTo(today); }}
              className={`px-2 py-0.5 text-[11px] font-medium rounded-md border transition-colors ${
                dateFrom === subtractDays(today, p.days) && dateTo === today
                  ? 'bg-sky-600 text-white border-sky-600'
                  : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => { setDateFrom(''); setDateTo(''); }}
            className="px-2 py-0.5 text-[11px] font-medium rounded-md border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 transition-colors"
          >
            All time
          </button>
        </div>
      </div>

      {/* Loading */}
      {isSearching && (
        <div className="flex items-center justify-center py-12">
          <div className="w-6 h-6 border-2 border-slate-200 border-t-sky-600 rounded-full animate-spin" />
        </div>
      )}

      {/* Result meta */}
      {!isSearching && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">{resultLabel}</p>
          {clients.length > 0 && (
            <p className="text-xs font-semibold text-slate-700">{clients.length} client{clients.length !== 1 ? 's' : ''}</p>
          )}
        </div>
      )}

      {!isSearching && clients.length === 0 && resultLabel && (
        <div className="text-center py-12 text-slate-400 text-sm">No clients found</div>
      )}

      {/* Client cards */}
      {!isSearching && clients.map(client => {
        const isExpanded = expandedClient === client.name;
        const branchNames = [...client.branchIds].map(id => branchMap[id] || id).filter(Boolean);

        // Collect unique concerns from this client's transactions
        const allConcerns = client.transactions
          .flatMap(tx => (tx.note || '').split(',').map(s => s.trim()).filter(Boolean))
          .filter((v, i, a) => a.indexOf(v) === i)
          .slice(0, 5);

        return (
          <div key={client.name} className="bg-white border border-slate-200 rounded-xl overflow-hidden">

            {/* Summary row */}
            <button
              type="button"
              onClick={() => toggleClient(client.name)}
              className="w-full text-left px-4 py-3.5 flex items-center gap-3 hover:bg-slate-50 transition-colors"
            >
              <div className="w-9 h-9 rounded-full bg-sky-100 text-sky-700 flex items-center justify-center flex-shrink-0 font-bold text-sm">
                {client.name.charAt(0).toUpperCase()}
              </div>

              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate uppercase tracking-wide">{client.name}</p>
                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                  <p className="text-xs text-slate-500 truncate">{branchNames.join(' · ')}</p>
                  {allConcerns.length > 0 && (
                    <span className="text-[10px] text-rose-500 bg-rose-50 px-1.5 py-0.5 rounded font-medium truncate max-w-[180px]">
                      {allConcerns.slice(0, 2).join(', ')}{allConcerns.length > 2 ? ' …' : ''}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-4 flex-shrink-0 text-right">
                <div className="hidden sm:block">
                  <p className="text-[10px] text-slate-400 uppercase tracking-wide">Visits</p>
                  <p className="text-sm font-bold text-slate-800">{client.visitCount}</p>
                </div>
                <div className="hidden sm:block">
                  <p className="text-[10px] text-slate-400 uppercase tracking-wide">Spent</p>
                  <p className="text-sm font-bold text-slate-800">{fmt(client.totalSpend)}</p>
                </div>
                <div>
                  <p className="text-[10px] text-slate-400 uppercase tracking-wide">Last Visit</p>
                  <p className="text-xs font-semibold text-slate-700">{safeFormatDate(client.lastVisit)}</p>
                </div>
                <svg
                  className={`w-4 h-4 text-slate-400 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7"/>
                </svg>
              </div>
            </button>

            {/* Mobile stats strip */}
            {!isExpanded && (
              <div className="sm:hidden flex divide-x divide-slate-100 border-t border-slate-100 text-center text-xs">
                <div className="flex-1 py-1.5">
                  <span className="text-slate-400">Visits </span>
                  <span className="font-bold text-slate-800">{client.visitCount}</span>
                </div>
                <div className="flex-1 py-1.5">
                  <span className="text-slate-400">Total </span>
                  <span className="font-bold text-slate-800">{fmt(client.totalSpend)}</span>
                </div>
              </div>
            )}

            {/* Expanded detail */}
            {isExpanded && (
              <div className="border-t border-slate-100">

                {/* Summary bar */}
                <div className="flex divide-x divide-slate-100 bg-slate-50 text-center text-xs">
                  <div className="flex-1 py-2.5">
                    <p className="text-slate-400 uppercase tracking-wide text-[10px]">Total Visits</p>
                    <p className="font-black text-slate-900 text-sm mt-0.5">{client.visitCount}</p>
                  </div>
                  <div className="flex-1 py-2.5">
                    <p className="text-slate-400 uppercase tracking-wide text-[10px]">Total Spend</p>
                    <p className="font-black text-emerald-700 text-sm mt-0.5">{fmt(client.totalSpend)}</p>
                  </div>
                  <div className="flex-1 py-2.5">
                    <p className="text-slate-400 uppercase tracking-wide text-[10px]">Avg / Visit</p>
                    <p className="font-black text-slate-900 text-sm mt-0.5">{fmt(client.totalSpend / client.visitCount)}</p>
                  </div>
                  <div className="flex-1 py-2.5">
                    <p className="text-slate-400 uppercase tracking-wide text-[10px]">Branches</p>
                    <p className="font-black text-slate-900 text-sm mt-0.5">{client.branchIds.size}</p>
                  </div>
                </div>

                {/* All concerns */}
                {allConcerns.length > 0 && (
                  <div className="px-4 py-2.5 border-b border-slate-100 bg-rose-50/40 flex items-start gap-2">
                    <svg className="w-3.5 h-3.5 text-rose-400 mt-0.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M12 3a9 9 0 110 18A9 9 0 0112 3z"/>
                    </svg>
                    <div>
                      <p className="text-[10px] font-semibold text-rose-500 uppercase tracking-wide mb-1">Medical History / Concerns</p>
                      <div className="flex flex-wrap gap-1">
                        {client.transactions
                          .flatMap(tx => (tx.note || '').split(',').map(s => s.trim()).filter(Boolean))
                          .filter((v, i, a) => a.indexOf(v) === i)
                          .map(c => (
                            <span key={c} className="text-xs bg-rose-100 text-rose-700 px-2 py-0.5 rounded-full">{c}</span>
                          ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Transaction list */}
                <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                  {client.transactions.map(tx => (
                    <div key={tx.id} className="px-4 py-2.5 flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-slate-800 truncate">{tx.serviceName}</p>
                        <p className="text-xs text-slate-500">
                          {branchMap[tx.branchId] || tx.branchId} · {tx.therapistName}
                          {tx.paymentMethod && (
                            <span className={`ml-1 font-medium ${tx.paymentMethod === 'GCASH' ? 'text-blue-500' : 'text-slate-400'}`}>
                              · {tx.paymentMethod}
                            </span>
                          )}
                        </p>
                        {tx.note && (
                          <p className="text-[11px] text-rose-400 mt-0.5 truncate">{tx.note}</p>
                        )}
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="text-sm font-bold text-slate-900">{fmt(tx.total)}</p>
                        {tx.discount > 0 && <p className="text-[11px] text-rose-500">-{fmt(tx.discount)}</p>}
                        <p className="text-[11px] text-slate-400">{safeFormatDate(tx.timestamp)}</p>
                      </div>
                    </div>
                  ))}
                </div>

              </div>
            )}
          </div>
        );
      })}

    </div>
  );
}
