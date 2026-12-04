export const telegram = window.Telegram?.WebApp;
const initData = telegram?.initData;

export const inTelegram = Boolean(initData);
const failed = 'Не удалось отправить. Проверь интернет и попробуй ещё раз.';

export async function api(path, options = {}) {
  const headers = new Headers(options.headers);
  if (initData) headers.set('Authorization', `tma ${initData}`);
  const response = await fetch(`/api${path}`, { ...options, headers, cache: 'no-store' });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.message || 'Не удалось загрузить материалы.'), error, { status: response.status });
  }
  return response;
}

export async function json(path, options) {
  return (await api(path, options)).json();
}

export function upload(path, subject, topic, file, key, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}?${new URLSearchParams({ subject, topic })}`);
    xhr.setRequestHeader('Authorization', `tma ${initData}`);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('Idempotency-Key', key);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100));
    };
    xhr.onload = () => {
      let body;
      try { body = JSON.parse(xhr.responseText); } catch { body = {}; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(Object.assign(new Error(body.message || failed), body));
    };
    xhr.onerror = () => reject(new Error(failed));
    xhr.onabort = () => reject(new Error(failed));
    xhr.send(file);
  });
}

export function openExternal(event, url) {
  if (telegram?.openLink && url.startsWith('https://')) {
    event.preventDefault();
    telegram.openLink(url);
  }
}
