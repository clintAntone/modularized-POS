import React, { useState } from 'react';
import { X, FileDown, Loader2 } from 'lucide-react';
import jsPDF from 'jspdf';
import { Employee, Branch } from '../../../types';
import { getTrueDate } from '../../../lib/time';
import { supabase } from '../../../lib/supabase';

interface Props {
  employee: Employee;
  branches: Branch[];
  onClose: () => void;
}

function manilaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(getTrueDate());
}

function fmtDate(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr.includes('T') ? dateStr : dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

function fmtDateShort(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr.includes('T') ? dateStr : dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function calcTenure(startDateStr?: string): string {
  if (!startDateStr) return '—';
  const start = new Date(startDateStr.includes('T') ? startDateStr : startDateStr + 'T00:00:00');
  const now = getTrueDate();
  const totalMonths = Math.floor((now.getTime() - start.getTime()) / (1000 * 60 * 60 * 24 * 30.44));
  if (totalMonths < 0) return '—';
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  if (years === 0 && months === 0) return 'less than a month';
  const parts: string[] = [];
  if (years > 0) parts.push(`${years} year${years !== 1 ? 's' : ''}`);
  if (months > 0) parts.push(`${months} month${months !== 1 ? 's' : ''}`);
  return parts.join(' and ');
}


export const COEModal: React.FC<Props> = ({ employee, branches, onClose }) => {
  const [isExporting, setIsExporting] = useState(false);
  const [purpose, setPurpose] = useState('whatever legal purpose it may serve');
  const [withCompensation, setWithCompensation] = useState(false);
  const [compensationInput, setCompensationInput] = useState('');

  // Start date — default from created_at, editable for COE purposes
  const defaultStartDate = employee.timestamp
    ? new Date(employee.timestamp).toISOString().slice(0, 10)
    : manilaToday();
  const [startDateInput, setStartDateInput] = useState(defaultStartDate);

  const today = manilaToday();
  const homeBranch = branches.find(b => b.id === employee.branchId);
  const startDateStr = startDateInput || employee.timestamp;
  const startDateDisplay = fmtDate(startDateStr);
  const tenure = calcTenure(startDateStr);
  const statusText = employee.onLeave ? 'currently on leave' : employee.isActive ? 'currently employed' : 'formerly employed';

  const empId = employee.timestamp
    ? (() => {
        const d = new Date(employee.timestamp);
        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(d.getUTCDate()).padStart(2, '0');
        return `EMP-${mm}-${dd}-${employee.id}`;
      })()
    : employee.id;

  async function generatePDF() {
    setIsExporting(true);
    try {
      const loadBase64 = async (url: string): Promise<{ data: string; format: string } | null> => {
        try {
          const res = await fetch(url);
          const blob = await res.blob();
          const format = blob.type.includes('jpeg') || blob.type.includes('jpg') ? 'JPEG' : 'PNG';
          const data = await new Promise<string>(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.readAsDataURL(blob);
          });
          return { data, format };
        } catch { return null; }
      };

      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 20;
      const contentW = pageW - margin * 2;

      // ── Load logo + signature in parallel ────────────────────────────────
      let logoData: string | null = null;
      let logoFormat: string = 'PNG';
      const cachedLogo = localStorage.getItem('hilot_cached_logo');
      if (cachedLogo) {
        try {
          if (cachedLogo.startsWith('data:image/jpeg') || cachedLogo.startsWith('data:image/jpg')) logoFormat = 'JPEG';
          else if (cachedLogo.startsWith('data:image/webp')) logoFormat = 'WEBP';
          logoData = cachedLogo;
        } catch {}
      }

      // Fetch owner_signature + owner_name from system_config
      let sigResult: { data: string; format: string } | null = null;
      let ownerName = 'Authorized Signatory';
      try {
        const [{ data: sigRow }, { data: nameRow }] = await Promise.all([
          supabase.from('system_config').select('value').eq('key', 'owner_signature').maybeSingle(),
          supabase.from('system_config').select('value').eq('key', 'owner_name').maybeSingle(),
        ]);
        if (nameRow?.value) ownerName = nameRow.value;
        if (sigRow?.value) {
          const url = sigRow.value as string;
          // Extract bucket + path from Supabase Storage URL
          // Pattern: /storage/v1/object/public/{bucket}/{path}
          const match = url.match(/\/storage\/v1\/object\/(?:public|authenticated)\/([^/?]+)\/(.+?)(?:\?.*)?$/);
          if (match) {
            const bucket = match[1];
            const path = decodeURIComponent(match[2]);
            const { data: blob } = await supabase.storage.from(bucket).download(path);
            if (blob) {
              const format = blob.type.includes('jpeg') || blob.type.includes('jpg') ? 'JPEG' : 'PNG';
              const data = await new Promise<string>(resolve => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as string);
                reader.readAsDataURL(blob);
              });
              sigResult = { data, format };
            }
          } else {
            // fallback: try direct fetch (public bucket with custom domain, etc.)
            sigResult = await loadBase64(url);
          }
        }
      } catch {}

      // ── Outer border ─────────────────────────────────────────────────────
      doc.setDrawColor(16, 185, 129);
      doc.setLineWidth(0.8);
      doc.rect(10, 10, pageW - 20, pageH - 20);
      doc.setDrawColor(200, 230, 210);
      doc.setLineWidth(0.3);
      doc.rect(12, 12, pageW - 24, pageH - 24);

      // ── Header strip (44mm) ───────────────────────────────────────────────
      const headerH = 44;
      doc.setFillColor(15, 23, 42);
      doc.rect(10, 10, pageW - 20, headerH, 'F');

      // Green accent strip at bottom of header
      doc.setFillColor(16, 185, 129);
      doc.rect(10, 10 + headerH - 2, pageW - 20, 2, 'F');

      // Logo (28×28mm, vertically centered)
      const logoSize = 28;
      const logoY = 10 + (headerH - 2 - logoSize) / 2;
      if (logoData) {
        try {
          doc.addImage(logoData, logoFormat, margin + 2, logoY, logoSize, logoSize);
        } catch {}
      }

      const textAreaW = pageW - margin - (margin + 2 + logoSize);
      const textCenterX = logoData
        ? margin + 2 + logoSize + textAreaW / 2 - textAreaW * 0.10
        : pageW / 2;
      const textMidY = 10 + (headerH - 2) / 2;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(18);
      doc.setTextColor(255, 255, 255);
      doc.text('HILOT CENTER', textCenterX, textMidY - 3, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(100, 185, 140);
      doc.text('Traditional Filipino Healing  \xB7  Nationwide', textCenterX, textMidY + 5, { align: 'center' });

      // ── BOTTOM-ANCHORED elements (render first so we know the boundary) ──
      const footY      = pageH - 15;
      const sigImgW    = 180;
      const sigImgH    = 100;
      const sigLineY   = pageH - 45;           // leaves room: line + 3 labels + footer
      const closingY   = sigLineY - 20;        // disclaimer sits 20mm above sig line

      // Footer
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(148, 163, 184);
      doc.text('Hilot Center — Certificate of Employment', margin, footY);
      doc.text(`Generated: ${fmtDateShort(today)}`, pageW - margin, footY, { align: 'right' });

      // Signature block
      const sigX = pageW - margin - 65;
      const sigBlockCenterX = sigX + 30;

      doc.setDrawColor(30, 41, 59);
      doc.setLineWidth(0.4);
      doc.line(sigX, sigLineY, sigX + 60, sigLineY);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text(ownerName, sigX + 30, sigLineY + 6, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('Hilot Center - CEO', sigX + 30, sigLineY + 12, { align: 'center' });
      doc.text(`Date: ${fmtDateShort(today)}`, sigX + 30, sigLineY + 18, { align: 'center' });

      // Closing disclaimer
      const closingText = 'This certification is issued in good faith and is valid as of the date of issue. Any falsification or misuse of this document is subject to legal action.';
      const closingLines: string[] = doc.splitTextToSize(closingText, contentW - 4);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(closingLines, margin, closingY);

      // ── TOP-DOWN content ─────────────────────────────────────────────────
      let y = 10 + headerH + 12;

      // Title
      const docTitle = withCompensation ? 'CERTIFICATE OF EMPLOYMENT WITH COMPENSATION' : 'CERTIFICATE OF EMPLOYMENT';
      const titleFontSize = withCompensation ? 11 : 13;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(titleFontSize);
      doc.setTextColor(15, 23, 42);
      doc.text(docTitle, pageW / 2, y, { align: 'center' });
      // Green underline
      const titleW = doc.getTextWidth(docTitle);
      const titleX = (pageW - titleW) / 2;
      doc.setDrawColor(16, 185, 129);
      doc.setLineWidth(0.8);
      doc.line(titleX, y + 2, titleX + titleW, y + 2);

      y += 16;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(`Ref No.: ${empId.toUpperCase()}`, margin, y);
      doc.text(`Date Issued: ${fmtDateShort(today)}`, pageW - margin, y, { align: 'right' });

      y += 12;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(30, 41, 59);
      doc.text('To Whom It May Concern:', margin, y);

      // ── Body paragraphs ───────────────────────────────────────────────────
      const empName = (employee.name || 'UNNAMED').toUpperCase();
      const role = (employee.role || 'STAFF').toUpperCase();
      const branch = homeBranch?.name?.toUpperCase() ?? 'HILOT CENTER';
      // line height in mm for 10pt with lhf 1.5
      const lh10 = 10 * 0.3528 * 1.5;

      // compensation value — if plain number, format with commas
      // Use "PHP" instead of "₱" in PDF body text: jsPDF Helvetica is Latin-1
      // encoded and renders ₱ (U+20B1) as ± causing glyph-spacing corruption
      const rawComp = compensationInput.trim();
      const compensationDisplay = rawComp
        ? (/^\d[\d,]*(\.\d+)?$/.test(rawComp)
            ? `PHP ${Number(rawComp.replace(/,/g, '')).toLocaleString('en-PH')}`
            : rawComp.replace(/₱/g, 'PHP '))
        : `PHP ${employee.allowance.toLocaleString('en-PH')} per session`;

      // Use plain ASCII dash to avoid jsPDF Helvetica encoding issues with em-dash
      const branchLabel = `Hilot Center - ${branch}`;

      y += 9;
      doc.setFontSize(10);
      doc.setTextColor(30, 41, 59);

      // Inline mixed bold/normal text renderer with word-wrap
      const drawMixedText = (
        segs: { text: string; bold: boolean }[],
        sx: number, sy: number, maxW: number, lhMm: number
      ): number => {
        type Tok = { text: string; bold: boolean; w: number; isSp: boolean };
        doc.setFontSize(10);
        const toks: Tok[] = [];
        for (const s of segs) {
          const re = /\S+|\s+/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(s.text)) !== null) {
            const isSp = /^\s+$/.test(m[0]);
            doc.setFont('helvetica', (!isSp && s.bold) ? 'bold' : 'normal');
            toks.push({ text: m[0], bold: s.bold && !isSp, w: doc.getTextWidth(m[0]), isSp });
          }
        }
        const lines: Tok[][] = [];
        let cur: Tok[] = [];
        let curW = 0;
        for (const tok of toks) {
          if (tok.isSp) {
            if (cur.length === 0) continue;
            cur.push(tok);
            curW += tok.w;
          } else {
            if (cur.length > 0 && curW + tok.w > maxW) {
              while (cur.length && cur[cur.length - 1].isSp) cur.pop();
              lines.push(cur);
              cur = [tok];
              curW = tok.w;
            } else {
              cur.push(tok);
              curW += tok.w;
            }
          }
        }
        while (cur.length && cur[cur.length - 1].isSp) cur.pop();
        if (cur.length) lines.push(cur);
        let cy = sy;
        for (const line of lines) {
          let cx = sx;
          for (const tok of line) {
            doc.setFont('helvetica', tok.bold ? 'bold' : 'normal');
            doc.text(tok.text, cx, cy);
            cx += tok.w;
          }
          cy += lhMm;
        }
        return lines.length * lhMm;
      };

      const bodySegs = withCompensation ? [
        { text: 'This is to certify that ', bold: false },
        { text: empName, bold: true },
        { text: ', bearing Employee ID ', bold: false },
        { text: empId.toUpperCase(), bold: true },
        { text: `, is ${statusText} as a `, bold: false },
        { text: role, bold: true },
        { text: ` at ${branchLabel} branch since ${startDateDisplay}, with a total service tenure of ${tenure}, receiving a compensation of `, bold: false },
        { text: compensationDisplay, bold: true },
        { text: '.', bold: false },
      ] : [
        { text: 'This is to certify that ', bold: false },
        { text: empName, bold: true },
        { text: ', bearing Employee ID ', bold: false },
        { text: empId.toUpperCase(), bold: true },
        { text: `, is ${statusText} as a `, bold: false },
        { text: role, bold: true },
        { text: ` at ${branchLabel} branch since ${startDateDisplay}, with a total service tenure of ${tenure}.`, bold: false },
      ];

      const bodyH = drawMixedText(bodySegs, margin, y, contentW - 4, lh10);
      y += bodyH + 6;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(30, 41, 59);
      const purposeLines: string[] = doc.splitTextToSize(
        `This Certificate of Employment is issued upon the request of the aforementioned employee for ${purpose}.`,
        contentW - 4
      );
      doc.text(purposeLines, margin, y, { lineHeightFactor: 1.5 });
      y += purposeLines.length * lh10 + 8;

      // ── Details table ─────────────────────────────────────────────────────
      const rows: [string, string][] = [
        ['Full Name', empName],
        ['Employee ID', empId.toUpperCase()],
        ['Position / Role', role],
        ['Branch', branch],
        ['Date of Employment', startDateDisplay],
        ['Length of Service', tenure],
        ['Employment Status', employee.onLeave ? 'On Leave' : employee.isActive ? 'Active / Regular' : 'Inactive'],
      ];
      if (withCompensation) {
        rows.push(['Compensation', compensationDisplay]);
      }
      if (employee.details?.contactNumber) rows.push(['Contact Number', employee.details.contactNumber]);
      if (employee.details?.address) rows.push(['Address', employee.details.address]);

      const col1W = 55;
      const valMaxW = contentW - col1W - 4;
      const baseRowH = 7;
      const lineH = 7 * 0.3528 * 1.2; // ~2.96mm per extra line at 7pt

      let rowY = y;
      rows.forEach(([label, value], i) => {
        doc.setFontSize(7.5);
        const valLines: string[] = doc.splitTextToSize(value, valMaxW);
        const rowH = Math.max(baseRowH, baseRowH + (valLines.length - 1) * lineH);

        doc.setFillColor(i % 2 === 0 ? 248 : 255, i % 2 === 0 ? 250 : 255, i % 2 === 0 ? 252 : 255);
        doc.rect(margin, rowY - 4.5, contentW, rowH, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setTextColor(100, 116, 139);
        doc.text(label.toUpperCase(), margin + 3, rowY);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(15, 23, 42);
        doc.text(valLines, margin + col1W, rowY, { lineHeightFactor: 1.2 });

        rowY += rowH;
      });

      // ── Signature image — rendered last so it overlays everything ────────
      if (sigResult) {
        try {
          doc.addImage(
            sigResult.data, sigResult.format,
            sigBlockCenterX - sigImgW / 2,
            sigLineY - sigImgH + 45,
            sigImgW, sigImgH
          );
        } catch {}
      }

      doc.save(`coe-${(employee.name || 'unknown').toLowerCase().replace(/\s+/g, '-')}-${today}.pdf`);
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md flex flex-col max-h-[90dvh] animate-in zoom-in-95 duration-200">

        {/* Header */}
        <div className="bg-slate-900 px-6 pt-6 pb-5 rounded-t-3xl flex items-start justify-between gap-3 shrink-0">
          <div>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Certificate of Employment</p>
            <h3 className="text-white font-black text-base uppercase tracking-tight leading-none mt-1">{employee.name || 'UNNAMED'}</h3>
            <p className="text-slate-500 text-[10px] font-mono mt-0.5">{empId.toUpperCase()}</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors shrink-0">
            <X className="w-4 h-4 text-white" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto no-scrollbar px-6 py-5 space-y-4">

          {/* Preview summary */}
          <div className="bg-slate-50 rounded-2xl p-4 space-y-2.5">
            {[
              ['Position', employee.role || '—'],
              ['Branch', homeBranch?.name ?? '—'],
              ['Since', startDateDisplay],
              ['Tenure', tenure],
              ['Status', employee.onLeave ? 'On Leave' : employee.isActive ? 'Active' : 'Inactive'],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{label}</p>
                <p className="text-xs font-bold text-slate-800 uppercase text-right">{value}</p>
              </div>
            ))}
          </div>

          {/* Type toggle */}
          <div className="flex gap-2">
            {[
              { value: false, label: 'Standard COE' },
              { value: true, label: 'With Compensation' },
            ].map(opt => (
              <button
                key={String(opt.value)}
                onClick={() => setWithCompensation(opt.value)}
                className={`flex-1 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest border transition-all ${
                  withCompensation === opt.value
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-white border-slate-200 text-slate-400 hover:border-slate-300'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Compensation input — only when with compensation */}
          {withCompensation && (
            <div>
              <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
                Compensation
              </label>
              <input
                type="text"
                value={compensationInput}
                onChange={e => setCompensationInput(e.target.value)}
                placeholder={`e.g. ₱${employee.allowance.toLocaleString('en-PH')} per session`}
                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 transition-all bg-white"
              />
              <p className="text-[10px] text-slate-300 mt-1.5 font-medium">Will appear in the certificate body and table. Leave blank to use default.</p>
            </div>
          )}

          {/* Start date field */}
          <div>
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
              Start Date
            </label>
            <div className="relative">
              <input
                type="date"
                value={startDateInput}
                onChange={e => setStartDateInput(e.target.value)}
                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 transition-all bg-white"
              />
              {startDateInput !== defaultStartDate && (
                <button
                  onClick={() => setStartDateInput(defaultStartDate)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-black text-emerald-600 uppercase tracking-widest hover:text-emerald-800 transition-colors"
                >
                  Reset
                </button>
              )}
            </div>
            {startDateInput !== defaultStartDate && (
              <p className="text-[10px] text-amber-500 mt-1.5 font-bold">Modified from original ({fmtDate(defaultStartDate)})</p>
            )}
          </div>

          {/* Purpose field */}
          <div>
            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
              Purpose (optional)
            </label>
            <input
              type="text"
              value={purpose}
              onChange={e => setPurpose(e.target.value || 'whatever legal purpose it may serve')}
              placeholder="e.g. loan application, visa requirements…"
              className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 transition-all bg-white"
            />
            <p className="text-[10px] text-slate-300 mt-1.5 font-medium">Will appear in the certificate body.</p>
          </div>

        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-100 shrink-0 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 py-3 border border-slate-200 text-slate-500 rounded-2xl text-xs font-bold uppercase tracking-widest hover:bg-slate-50 transition-all"
          >
            Cancel
          </button>
          <button
            onClick={generatePDF}
            disabled={isExporting}
            className="flex-1 py-3 bg-emerald-600 text-white rounded-2xl text-xs font-bold uppercase tracking-widest hover:bg-emerald-700 transition-all disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
            {isExporting ? 'Generating…' : 'Download COE'}
          </button>
        </div>

      </div>
    </div>
  );
};
