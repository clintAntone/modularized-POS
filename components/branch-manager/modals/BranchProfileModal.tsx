import React, { useState, useRef, useEffect } from 'react';
import { Branch } from '../../../types';
import { supabase } from '../../../lib/supabase';
import { DB_TABLES, DB_COLUMNS } from '../../../constants/db_schema';
import { MapPin, ChevronDown, Check } from 'lucide-react';

const PH_REGIONS: { label: string; value: string }[] = [
  { value: 'NCR',         label: 'NCR — National Capital Region' },
  { value: 'CAR',         label: 'CAR — Cordillera Administrative Region' },
  { value: 'Region I',    label: 'Region I — Ilocos' },
  { value: 'Region II',   label: 'Region II — Cagayan Valley' },
  { value: 'Region III',  label: 'Region III — Central Luzon' },
  { value: 'Region IV-A', label: 'Region IV-A — CALABARZON' },
  { value: 'Region IV-B', label: 'Region IV-B — MIMAROPA' },
  { value: 'Region V',    label: 'Region V — Bicol' },
  { value: 'Region VI',   label: 'Region VI — Western Visayas' },
  { value: 'Region VII',  label: 'Region VII — Central Visayas' },
  { value: 'Region VIII', label: 'Region VIII — Eastern Visayas' },
  { value: 'Region IX',   label: 'Region IX — Zamboanga Peninsula' },
  { value: 'Region X',    label: 'Region X — Northern Mindanao' },
  { value: 'Region XI',   label: 'Region XI — Davao' },
  { value: 'Region XII',  label: 'Region XII — SOCCSKSARGEN' },
  { value: 'Region XIII', label: 'Region XIII — Caraga' },
  { value: 'BARMM',       label: 'BARMM — Bangsamoro' },
];

interface BranchProfileModalProps {
  branch: Branch;
  onSaved: () => void;
  onDismiss: () => void;
}

export const BranchProfileModal: React.FC<BranchProfileModalProps> = ({ branch, onSaved, onDismiss }) => {
  const needsAddress     = !branch.address;
  const needsPinLocation = !branch.pinLocation;
  const needsRegion      = !branch.region;

  const [address, setAddress]         = useState('');
  const [pinLocation, setPinLocation] = useState('');
  const [region, setRegion]           = useState('');
  const [regionOpen, setRegionOpen]   = useState(false);
  const [saving, setSaving]           = useState(false);
  const [error, setError]             = useState('');
  const regionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (regionRef.current && !regionRef.current.contains(e.target as Node)) setRegionOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const missingLabels = [
    needsAddress     && 'address',
    needsPinLocation && 'pin location',
    needsRegion      && 'region',
  ].filter(Boolean) as string[];

  const handleSave = async () => {
    if (needsAddress && !address.trim()) { setError('Please enter the branch address.'); return; }
    if (needsRegion  && !region)         { setError('Please select a region.'); return; }
    setSaving(true);
    setError('');
    try {
      const updates: Record<string, any> = {};
      if (needsAddress)     updates[DB_COLUMNS.ADDRESS]      = address.trim();
      if (needsPinLocation) updates[DB_COLUMNS.PIN_LOCATION] = pinLocation.trim() || null;
      if (needsRegion)      updates[DB_COLUMNS.REGION]       = region;

      const { error: dbErr } = await supabase
        .from(DB_TABLES.BRANCHES)
        .update(updates)
        .eq(DB_COLUMNS.ID, branch.id);
      if (dbErr) throw dbErr;
      onSaved();
    } catch (err: any) {
      setError(err?.message ?? 'Failed to save. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm px-5">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-100 overflow-hidden animate-in zoom-in-95 duration-200">

        {/* Header */}
        <div className="bg-slate-900 px-6 py-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-emerald-500/20 rounded-2xl flex items-center justify-center shrink-0">
              <MapPin className="w-5 h-5 text-emerald-400" strokeWidth={2.5} />
            </div>
            <div>
              <h3 className="text-sm font-black text-white uppercase tracking-widest">Branch Profile</h3>
              <p className="text-[11px] font-medium text-slate-400 mt-0.5">
                Missing: {missingLabels.join(', ')}
              </p>
            </div>
          </div>
        </div>

        {/* Body — only missing fields */}
        <div className="px-6 py-5 space-y-4">

          {needsAddress && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-black text-slate-500 uppercase tracking-widest ml-0.5">
                Branch Address
              </label>
              <input
                type="text"
                value={address}
                onChange={e => setAddress(e.target.value)}
                placeholder="Street, barangay, city, province"
                className="w-full bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-sm font-medium text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-400 transition-all"
                autoFocus={needsAddress}
              />
            </div>
          )}

          {needsRegion && (
            <div className="space-y-1.5" ref={regionRef}>
              <label className="text-[11px] font-black text-slate-500 uppercase tracking-widest ml-0.5">
                Region
              </label>
              <button
                type="button"
                onClick={() => setRegionOpen(o => !o)}
                className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl border text-sm font-medium transition-all ${
                  region
                    ? 'bg-slate-50 border-slate-200 text-slate-900'
                    : 'bg-slate-50 border-slate-200 text-slate-400'
                } ${regionOpen ? 'ring-2 ring-emerald-500/30 border-emerald-400' : ''}`}
              >
                <span>{PH_REGIONS.find(r => r.value === region)?.label ?? 'Select region…'}</span>
                <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${regionOpen ? 'rotate-180 text-emerald-500' : 'text-slate-400'}`} />
              </button>

              {regionOpen && (
                <div className="rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
                  <div className="max-h-56 overflow-y-auto overscroll-contain divide-y divide-slate-100">
                    {PH_REGIONS.map(r => (
                      <button
                        key={r.value}
                        type="button"
                        onClick={() => { setRegion(r.value); setRegionOpen(false); }}
                        className={`w-full flex items-center justify-between px-4 py-3.5 text-left text-sm font-medium transition-colors hover:bg-slate-50 active:bg-slate-100 ${
                          region === r.value ? 'text-emerald-700 bg-emerald-50' : 'text-slate-700'
                        }`}
                      >
                        <span>{r.label}</span>
                        {region === r.value && <Check className="w-4 h-4 text-emerald-500 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {needsPinLocation && (
            <div className="space-y-1.5">
              <label className="text-[11px] font-black text-slate-500 uppercase tracking-widest ml-0.5">
                Pin Location <span className="text-slate-300 font-medium normal-case tracking-normal">(optional)</span>
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={pinLocation}
                  onChange={e => setPinLocation(e.target.value)}
                  placeholder="Paste Google Maps link here"
                  className="flex-1 min-w-0 bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl text-sm font-medium text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-400 transition-all"
                />
                <a
                  href="https://maps.google.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 flex items-center justify-center w-12 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl transition-all active:scale-95"
                >
                  <MapPin className="w-4 h-4" />
                </a>
              </div>
              <p className="text-[10px] text-slate-400 font-medium ml-0.5">
                Open Google Maps → search your branch → tap Share → copy link
              </p>
            </div>
          )}

          {error && (
            <p className="text-xs font-semibold text-rose-500 bg-rose-50 px-3 py-2 rounded-xl">{error}</p>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 pb-5 flex gap-3">
          <button
            onClick={onDismiss}
            className="flex-1 py-3 rounded-2xl bg-slate-100 text-slate-500 text-xs font-black uppercase tracking-widest hover:bg-slate-200 transition-all active:scale-95"
          >
            Skip for now
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex-1 py-3 rounded-2xl bg-slate-900 text-white text-xs font-black uppercase tracking-widest hover:bg-slate-800 transition-all active:scale-95 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>

      </div>
    </div>
  );
};
