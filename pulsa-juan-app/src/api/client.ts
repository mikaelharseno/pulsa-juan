import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { getToken } from '../storage';

function defaultBase(): string {
  const configured = process.env.EXPO_PUBLIC_API_BASE ?? (Constants.expoConfig?.extra as { apiBase?: string } | undefined)?.apiBase;
  const base = configured ?? 'http://localhost:3030/api';
  // Android emulator reaches the host machine via 10.0.2.2
  if (Platform.OS === 'android' && base.includes('localhost')) return base.replace('localhost', '10.0.2.2');
  return base;
}

export const IS_MOCK = process.env.EXPO_PUBLIC_MOCK === '1';
/** Time limit for one API request; the slowest server call (an OtomaX check) gives up after 15 s. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Time limit for one photo upload (KTP, selfie, transfer proof) over a slow connection. */
const UPLOAD_TIMEOUT_MS = 120_000;
/** sent as X-App-Version; the server's forced-update gate compares it with the dashboard minimum */
export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
export const API_BASE = IS_MOCK ? 'mock (data demo)' : defaultBase();

export class ApiError extends Error {
  status: number;
  code?: string;
  extra: Record<string, unknown>;
  authDenied: boolean;
  constructor(status: number, body: Record<string, unknown> | null) {
    super((body?.error as string) ?? `HTTP ${status}`);
    this.status = status;
    this.code = body?.code as string | undefined;
    this.authDenied = !!body?.authDenied;
    this.extra = body ?? {};
  }
}

let onUpdateRequired: ((info: { min: string; url: string }) => void) | null = null;
export function setUpdateRequiredHandler(fn: typeof onUpdateRequired) {
  onUpdateRequired = fn;
}

let onAuthDenied: ((err: ApiError) => void) | null = null;
export function setAuthDeniedHandler(fn: (err: ApiError) => void) {
  onAuthDenied = fn;
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown; query?: Record<string, unknown> } = {}): Promise<T> {
  if (IS_MOCK) {
    const { mockApi } = await import('./mock');
    const res = await mockApi(path, init.method ?? 'GET', init.json, init.query);
    if (res.status >= 400) throw new ApiError(res.status, res.body as Record<string, unknown>);
    return res.body as T;
  }
  const token = await getToken();
  const headers: Record<string, string> = { Accept: 'application/json', 'X-App-Version': APP_VERSION, ...(init.headers as Record<string, string>) };
  if (token) headers.Authorization = 'Bearer ' + token;
  let body = init.body;
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  }
  let url = API_BASE + path;
  if (init.query) {
    const qs = Object.entries(init.query)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
      .join('&');
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  // Time limit for this request: React Native's fetch has none, so a stalled connection would leave a screen loading forever.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { ...init, headers, body, signal: controller.signal });
    text = await res.text();
  } catch (e) {
    if (controller.signal.aborted) throw new Error('Koneksi lambat atau terputus. Coba lagi.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const err = new ApiError(res.status, parsed);
    if (err.authDenied && onAuthDenied) onAuthDenied(err);
    if (res.status === 426 && onUpdateRequired) onUpdateRequired({ min: String(parsed?.minAppVersion ?? ''), url: String(parsed?.appDownloadUrl ?? '') });
    throw err;
  }
  return parsed as T;
}

export const get = <T>(path: string, query?: Record<string, unknown>) => api<T>(path, { method: 'GET', query });
export const post = <T>(path: string, json?: unknown) => api<T>(path, { method: 'POST', json: json ?? {} });
export const put = <T>(path: string, json?: unknown) => api<T>(path, { method: 'PUT', json: json ?? {} });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });
/** multipart POST (fetch sets the boundary) */
export const upload = <T>(path: string, form: FormData) => api<T>(path, { method: 'POST', body: form });
