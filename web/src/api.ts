import type { MouseEvent } from 'react';
import type { Field } from './types';

type Insets = Record<'top' | 'bottom' | 'left' | 'right', number>;
type TelegramEvent = 'safeAreaChanged' | 'contentSafeAreaChanged' | 'viewportChanged';

export interface TelegramWebApp {
  initData: string;
  viewportHeight?: number;
  viewportStableHeight?: number;
  ready(): void;
  expand(): void;
  safeAreaInset?: Insets;
  contentSafeAreaInset?: Insets;
  onEvent?(event: TelegramEvent, handler: () => void): void;
  offEvent?(event: TelegramEvent, handler: () => void): void;
  BackButton?: {
    onClick(handler: () => void): void;
    offClick(handler: () => void): void;
    show(): void;
    hide(): void;
  };
  downloadFile?(file: { url: string; file_name: string }, callback: (accepted: boolean) => void): void;
  isVersionAtLeast?(version: string): boolean;
  openLink?(url: string): void;
  openTelegramLink?(url: string): void;
}

declare global {
  interface Window { Telegram?: { WebApp?: TelegramWebApp } }
}

export type UploadPath = '/materials' | '/proposals';
export const localPreview = process.env.NODE_ENV === 'development' && process.env.NEXT_PUBLIC_LOCAL_PREVIEW === '1';
export const telegramSdkUrl = 'https://telegram.org/js/telegram-web-app.js';
const failed = 'Не удалось отправить. Проверь интернет и попробуй ещё раз.';
let loadingTelegram: Promise<TelegramWebApp | undefined> | undefined;

export function getTelegram() {
  return window.Telegram?.WebApp;
}

export function loadTelegram(): Promise<TelegramWebApp | undefined> {
  if (localPreview) return Promise.resolve(undefined);
  const active = getTelegram();
  if (active) return Promise.resolve(active);
  loadingTelegram ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = telegramSdkUrl;
    const timeout = window.setTimeout(settle, 4_000);
    function settle() {
      window.clearTimeout(timeout);
      resolve(getTelegram());
      loadingTelegram = undefined;
    }
    script.onload = settle;
    script.onerror = settle;
    document.head.append(script);
  });
  return loadingTelegram;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly field?: Field) {
    super(message);
  }
}

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function responseError(payload: unknown, status: number, fallback: string) {
  const error = payload && typeof payload === 'object' ? payload : {};
  const message = 'message' in error && typeof error.message === 'string' ? error.message : fallback;
  const field = 'field' in error && (error.field === 'subject' || error.field === 'topic' || error.field === 'text' || error.field === 'file')
    ? error.field : undefined;
  return new ApiError(message, status, field);
}

export async function api(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  const initData = getTelegram()?.initData;
  if (initData) headers.set('Authorization', `tma ${initData}`);
  const response = localPreview
    ? await (await import('./preview')).request(path, options)
    : await fetch(`/api${path}`, { ...options, headers, cache: 'no-store' });
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => undefined);
    throw responseError(error, response.status, 'Не удалось загрузить материалы.');
  }
  return response;
}

export async function json<T>(path: string, options?: RequestInit): Promise<T> {
  return (await api(path, options)).json();
}

export async function upload(path: UploadPath, subject: string, topic: string, file: File, note: string, key: string, onProgress: (progress: number) => void): Promise<void> {
  if (localPreview) {
    await (await import('./preview')).upload(path, subject, topic, file, note, key, onProgress);
    return;
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}?${new URLSearchParams({ subject, topic })}`);
    xhr.setRequestHeader('Authorization', `tma ${getTelegram()?.initData ?? ''}`);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('Idempotency-Key', key);
    let body: File | FormData = file;
    if (note) {
      body = new FormData();
      // A file part preserves the student's line breaks during multipart encoding.
      body.append('text', new Blob([note], { type: 'text/plain;charset=utf-8' }), 'text.txt');
      body.append('file', file);
    } else {
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.floor(event.loaded / event.total * 100));
    };
    xhr.upload.onload = () => onProgress(100);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      let body: unknown;
      try { body = JSON.parse(xhr.responseText); } catch { body = undefined; }
      reject(responseError(body, xhr.status, failed));
    };
    xhr.onerror = () => reject(new Error(failed));
    xhr.onabort = () => reject(new Error(failed));
    xhr.send(body);
  });
}

export function openExternal(event: MouseEvent<HTMLAnchorElement>, url: string) {
  const telegram = getTelegram();
  if (telegram?.openTelegramLink && url.startsWith('https://t.me/')) {
    event.preventDefault();
    telegram.openTelegramLink(url);
  } else if (telegram?.openLink && url.startsWith('https://')) {
    event.preventDefault();
    telegram.openLink(url);
  }
}
