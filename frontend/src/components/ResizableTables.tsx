import { useEffect } from 'react';

/**
 * Makes the columns of EVERY data table in the app resizable by dragging the
 * right edge of a column header (like a spreadsheet). Double-click the edge to
 * reset that table. Widths are remembered per table (by its column titles).
 *
 * Works for plain HTML tables on all screens without changing each screen.
 * AG Grid tables already resize on their own; receipts and print layouts are
 * left alone.
 */

const STORAGE_KEY = 'pos_table_widths_v1';
const SKIP = '.receipt-print-wrapper, .no-resize, .print-only, .print-only-container, .ag-root-wrapper';

type Saved = Record<string, number[]>;

const load = (): Saved => {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; }
};
const save = (all: Saved) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(all)); } catch { /* storage full */ }
};

function headerRow(table: HTMLTableElement): HTMLTableRowElement | null {
  const thead = table.tHead;
  if (!thead || thead.rows.length === 0) return null;
  return thead.rows[thead.rows.length - 1];
}

function tableKey(table: HTMLTableElement, row: HTMLTableRowElement) {
  const titles = Array.from(row.cells).map(c => (c.textContent || '').trim().slice(0, 24)).join('|');
  return titles;
}

/** Fixes every column at its current width so one column can change alone. */
function freeze(table: HTMLTableElement, row: HTMLTableRowElement, widths?: number[]) {
  const cells = Array.from(row.cells);
  const w = widths && widths.length === cells.length ? widths : cells.map(c => Math.round(c.getBoundingClientRect().width));
  cells.forEach((c, i) => {
    c.style.width = `${w[i]}px`;
    c.style.minWidth = `${Math.min(w[i], 40)}px`;
  });
  table.style.tableLayout = 'fixed';
  table.style.width = `${w.reduce((a, b) => a + b, 0)}px`;
  table.style.minWidth = '100%';
  return w;
}

const restored = new WeakSet<HTMLTableElement>();

function enhance(table: HTMLTableElement) {
  if (table.closest(SKIP)) return;
  const row = headerRow(table);
  if (!row || row.cells.length < 2) return;
  const key = tableKey(table, row);

  if (!restored.has(table)) {
    restored.add(table);
    const saved = load()[key];
    // Apply after layout so the table has its real size.
    if (saved) requestAnimationFrame(() => freeze(table, row, saved));
  }

  Array.from(row.cells).forEach((cell, index) => {
    // Screens may re-draw their headers: add a handle wherever one is missing.
    if (cell.querySelector(':scope > .col-resize-handle')) return;
    if (getComputedStyle(cell).position === 'static') cell.style.position = 'relative';
    const handle = document.createElement('span');
    handle.className = 'col-resize-handle';
    handle.title = 'Drag to resize column (double-click to reset)';
    handle.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const liveRow = headerRow(table) || row;
      const widths = freeze(table, liveRow, Array.from(liveRow.cells).map(c => Math.round(c.getBoundingClientRect().width)));
      const startX = ev.clientX;
      const startW = widths[index];
      document.body.classList.add('col-resizing');
      const move = (e: MouseEvent) => {
        widths[index] = Math.max(36, startW + (e.clientX - startX));
        freeze(table, liveRow, widths);
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        document.body.classList.remove('col-resizing');
        const all = load();
        all[tableKey(table, liveRow)] = widths;
        save(all);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    handle.addEventListener('click', (e) => e.stopPropagation());
    handle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const liveRow = headerRow(table) || row;
      const all = load();
      delete all[tableKey(table, liveRow)];
      save(all);
      Array.from(liveRow.cells).forEach(c => { c.style.width = ''; c.style.minWidth = ''; });
      table.style.tableLayout = '';
      table.style.width = '';
      table.style.minWidth = '';
    });
    cell.appendChild(handle);
  });
}

const ResizableTables: React.FC = () => {
  useEffect(() => {
    const scan = () => document.querySelectorAll('table').forEach(t => enhance(t as HTMLTableElement));
    scan();
    let pending = false;
    const observer = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; scan(); });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return null;
};

export default ResizableTables;
