import { fmtDate } from '../api';

/** One CSV column: the header text and how to read its cell from a row. */
export interface CsvColumn<T> {
  header: string;
  value: (row: T) => string | number | boolean | null | undefined;
}

/** Quote a cell when it holds a comma, quote or line break (RFC 4180). */
export function csvCell(v: string | number | boolean | null | undefined) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Date cell in the dashboard's local format (dd/mm/yyyy hh:mm), empty when missing. */
export const csvDate = (iso: string | null | undefined) => (iso ? fmtDate(iso) : '');

/** Today as YYYY-MM-DD in the browser's local time, for file names. */
export function todayStamp() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Save ``rows`` as ``<name>-YYYY-MM-DD.csv`` with a UTF-8 BOM, so Excel opens it with the right characters. */
export function downloadCsv<T>(name: string, columns: CsvColumn<T>[], rows: T[]) {
  const lines = [columns.map((c) => csvCell(c.header)).join(','), ...rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(','))];
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-${todayStamp()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Most rows one export fetches from a server-paged list. */
export const EXPORT_ROW_CAP = 20_000;

/**
 * Fetch every page of a server-paged list, 200 rows a time, up to ``EXPORT_ROW_CAP`` rows.
 * ``truncated`` is true when the list has more rows than the cap.
 */
export async function fetchAllPages<T>(fetchPage: (page: number, pageSize: number) => Promise<{ rows: T[]; total: number }>) {
  const pageSize = 200;
  const rows: T[] = [];
  let total = 0;
  for (let page = 1; rows.length < EXPORT_ROW_CAP; page++) {
    const res = await fetchPage(page, pageSize);
    total = res.total;
    rows.push(...res.rows);
    if (res.rows.length < pageSize || rows.length >= total) break;
  }
  return { rows: rows.slice(0, EXPORT_ROW_CAP), truncated: total > EXPORT_ROW_CAP };
}
