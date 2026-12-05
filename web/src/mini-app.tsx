'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, api, errorMessage, getTelegram, json, loadTelegram, localPreview, openExternal, upload } from './api';
import { guide } from './guide';
import type { AppConfig, Field, FileCard, GuideCard, GuideLink, Subject as CatalogSubject } from './types';

const tabs = [
  ['catalog', 'Материалы'], ['guide', 'Новичкам'], ['offer', 'Предложить'],
] as const;

type Screen =
  | { name: 'catalog' | 'guide' | 'sent' | 'admin' | 'publish' }
  | { name: 'offer'; subject?: string }
  | { name: 'subject'; subject: CatalogSubject }
  | { name: 'topic'; file: FileCard }
  | { name: 'read'; file: FileCard }
  | { name: 'guideDetail'; item: GuideCard }
  | { name: 'proposal'; id: string };

type Navigate = (screen: Screen, replace?: boolean) => void;
type LoadState<T> = { status: 'loading' } | { status: 'failed'; error: string } | { status: 'ready'; data: T };
const screenRoot: Screen = { name: 'catalog' };

export default function MiniApp() {
  const [config, setConfig] = useState<AppConfig>({ maxUploadBytes: 150_000_000 });
  const [isAdmin, setAdmin] = useState(false);
  const [auth, setAuth] = useState<'waiting' | 'outside' | 'failed' | 'ready'>('waiting');
  const [subjects, setSubjects] = useState<CatalogSubject[]>([]);
  const [materials, setMaterials] = useState<FileCard[]>([]);
  const [catalog, setCatalog] = useState<'waiting' | 'failed' | 'ready'>('waiting');
  const [stack, setStack] = useState<Screen[]>([screenRoot]);
  const [search, setSearch] = useState('');
  const scroll = useRef(0);
  const active = stack.at(-1) ?? screenRoot;
  const isDeep = stack.length > 1 || active.name === 'admin';

  const loadCatalog = useCallback(async () => {
    setCatalog('waiting');
    try {
      const [nextSubjects, nextFiles] = await Promise.all([json<CatalogSubject[]>('/subjects'), json<FileCard[]>('/materials')]);
      setSubjects(nextSubjects);
      setMaterials(nextFiles);
      setCatalog('ready');
    } catch (error) {
      setCatalog('failed');
      if (error instanceof ApiError && error.status === 401) setAuth('outside');
    }
  }, []);

  const signIn = useCallback(async () => {
    setAuth('waiting');
    try {
      const profile = await json<{ isAdmin: boolean }>('/me');
      setAdmin(profile.isAdmin);
      setAuth('ready');
      const initialProposal = new URLSearchParams(window.location.search).get('proposal');
      if (initialProposal && profile.isAdmin) setStack([screenRoot, { name: 'proposal', id: initialProposal }]);
      await loadCatalog();
    } catch (error) {
      setAuth(error instanceof ApiError && error.status === 401 ? 'outside' : 'failed');
    }
  }, [loadCatalog]);

  useEffect(() => {
    let active = true;
    const updateInsets = () => {
      const telegram = getTelegram();
      for (const edge of ['top', 'bottom', 'left', 'right'] as const) {
        const inset = (telegram?.safeAreaInset?.[edge] || 0) + (telegram?.contentSafeAreaInset?.[edge] || 0);
        document.documentElement.style.setProperty(`--safe-${edge}`, `${inset}px`);
      }
    };
    json<AppConfig>('/config').then(setConfig).catch(() => {});
    void loadTelegram().then((telegram) => {
      if (!active) return;
      telegram?.ready();
      telegram?.expand();
      updateInsets();
      telegram?.onEvent?.('safeAreaChanged', updateInsets);
      telegram?.onEvent?.('contentSafeAreaChanged', updateInsets);
      if (localPreview || telegram?.initData) void signIn();
      else setAuth('outside');
    });
    return () => {
      active = false;
      const telegram = getTelegram();
      telegram?.offEvent?.('safeAreaChanged', updateInsets);
      telegram?.offEvent?.('contentSafeAreaChanged', updateInsets);
    };
  }, [signIn]);

  const back = useCallback(() => {
    setStack((current) => current.length > 1 ? current.slice(0, -1) : [screenRoot]);
  }, []);

  useEffect(() => {
    const button = getTelegram()?.BackButton;
    if (!isDeep || !button) return;
    button.onClick(back);
    button.show();
    return () => { button.offClick(back); button.hide(); };
  }, [isDeep, back]);

  useLayoutEffect(() => {
    window.scrollTo(0, active.name === 'catalog' ? scroll.current : 0);
  }, [active]);

  function navigate(next: Screen, replace = false) {
    if (active.name === 'catalog') scroll.current = window.scrollY;
    setStack((current) => replace ? [next] : [...current, next]);
  }

  if (auth === 'outside') return <main className="gate">
    <Brand />
    <h1>Открой приложение через Telegram</h1>
    {config.botUrl && <a className="button primary" href={config.botUrl}>Открыть бота</a>}
  </main>;

  if (auth !== 'ready') return <main className="gate">
    <Brand />
    {auth === 'waiting' ? <p role="status">Загрузка…</p> : <Retry action={signIn} text="Не удалось открыть приложение." />}
  </main>;

  const selectedTab = stack[0].name;
  const formProps = { subjects, maxBytes: config.maxUploadBytes, retry: loadCatalog };
  return <>
    <header className="top">
      <div className="container top-inner">
        <Brand />
        {isAdmin && active.name !== 'admin' && <button className="quiet" onClick={() => navigate({ name: 'admin' })}>Админка</button>}
      </div>
    </header>
    <main className="container content" id="content">
      {localPreview && <div className="preview-note">
        <span>Локальный просмотр. Отправка в Telegram отключена.</span>
        <a href={isAdmin ? './' : '?admin=1'}>{isAdmin ? 'Режим студента' : 'Режим администратора'}</a>
      </div>}
      {isDeep && <button className="back" onClick={back}>Назад</button>}
      {active.name === 'catalog' && <>
        <Heading title="Материалы" subtitle="Лекции, практика и учебники для первокурсников." />
        {catalog === 'waiting' ? <p role="status">Загрузка…</p> : catalog === 'failed' ? <Retry action={loadCatalog} /> :
          <Catalog subjects={subjects} materials={materials} search={search} setSearch={setSearch} navigate={navigate} />}
      </>}
      {active.name === 'subject' && <Subject screen={active} materials={materials} navigate={navigate} />}
      {active.name === 'topic' && <Topic screen={active} materials={materials} navigate={navigate} />}
      {active.name === 'read' && <Reader file={active.file} />}
      {active.name === 'guide' && <>
        <Heading title="Новичкам" />
        <div className="card-list">{guide.map((item) => <Row key={item.title} title={item.title} detail={item.subtitle} action={() => navigate({ name: 'guideDetail', item })} />)}</div>
      </>}
      {active.name === 'guideDetail' && <GuideDetail item={active.item} />}
      {active.name === 'offer' && <>
        <Heading title="Предложить файл" subtitle={localPreview ? 'Выбери предмет, тему и тестовый файл.' : 'Выбери предмет и тему. Бот отправит файл администратору.'} />
        <FileForm key="proposal-upload" {...formProps} preset={active.subject} onDone={() => navigate({ name: 'sent' }, true)} />
      </>}
      {active.name === 'sent' && <>
        <Heading title={localPreview ? 'Форма проверена' : 'Файл отправлен'}
          subtitle={localPreview ? 'Тестовый файл остался в браузере.' : 'Администратор получил предложение в Telegram.'} />
        <button className="button primary" onClick={() => navigate(screenRoot, true)}>К материалам</button>
      </>}
      {active.name === 'admin' && isAdmin && <>
        <Heading title="Админка" subtitle="Публикация материалов в общем каталоге." />
        <button className="button primary" onClick={() => navigate({ name: 'publish' })}>Добавить материал</button>
        <AdminMaterials navigate={navigate} />
      </>}
      {active.name === 'publish' && isAdmin && <>
        <Heading title="Добавить материал" />
        <FileForm key="admin-upload" admin {...formProps} onDone={() => { loadCatalog(); back(); }} />
      </>}
      {active.name === 'proposal' && isAdmin && <Publication id={active.id} onChange={loadCatalog} />}
    </main>
    <nav className="tabs" aria-label="Разделы">
      <div className="container nav-inner">
        {tabs.map(([name, label]) => <button key={name} onClick={() => navigate({ name }, true)}
          aria-current={selectedTab === name || (name === 'offer' && selectedTab === 'sent') ? 'page' : undefined}>{label}</button>)}
      </div>
    </nav>
  </>;
}

function Brand() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true">ДГТУ</span><span>Прикладная лингвистика</span></div>;
}

function Heading({ title, subtitle }: { title: string; subtitle?: string }) {
  return <div className="heading"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>;
}

function Retry({ action, text = 'Не удалось загрузить материалы.' }: { action: () => void; text?: string }) {
  return <div className="notice" role="alert"><p>{text}</p><button className="button secondary" onClick={action}>Повторить</button></div>;
}

function Row({ title, detail, action, trailing }: { title: string; detail?: string; action: () => void; trailing?: number }) {
  return <button className="row" type="button" onClick={action}>
    <span><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
    {trailing && <span className="row-note">{trailing}</span>}
  </button>;
}

interface CatalogProps {
  subjects: CatalogSubject[];
  materials: FileCard[];
  search: string;
  setSearch: (search: string) => void;
  navigate: Navigate;
}

function Catalog({ subjects, materials, search, setSearch, navigate }: CatalogProps) {
  const query = search.trim().toLocaleLowerCase('ru');
  const visibleSubjects = subjects.filter(({ title }) => title.toLocaleLowerCase('ru').includes(query));
  const groups = new Map<string, FileCard>();
  if (query) for (const file of materials) {
    if (!file.topic.toLocaleLowerCase('ru').includes(query)) continue;
    groups.set(`${file.subject_id}:${file.topic}`, file);
  }
  return <>
    <input className="search" type="search" aria-label="Найти предмет или тему" placeholder="Найти предмет или тему"
      value={search} onChange={(event) => setSearch(event.target.value)} />
    {!materials.length && !query && <div className="notice"><p>Здесь пока нет материалов.</p>
      <button className="button secondary" onClick={() => navigate({ name: 'offer' }, true)}>Предложить материал</button></div>}
    {query && !visibleSubjects.length && !groups.size && <div className="notice">
      <p>Ничего не нашли. Попробуй другое название.</p><button className="button secondary" onClick={() => setSearch('')}>Сбросить поиск</button>
    </div>}
    {Boolean(visibleSubjects.length) && <>
      <h2>Предметы</h2>
      <div className="card-list">{visibleSubjects.map((subject) => <Row key={subject.id} title={subject.title}
        trailing={materials.filter((file) => file.subject_id === subject.id).length || undefined}
        action={() => navigate({ name: 'subject', subject })} />)}</div>
    </>}
    {Boolean(groups.size) && <>
      <h2>Темы</h2>
      <div className="card-list">{[...groups.values()].map((file) => <Row key={file.id} title={file.topic} detail={file.subject}
        action={() => navigate({ name: 'topic', file })} />)}</div>
    </>}
  </>;
}

type CatalogScreenProps<Name extends 'subject' | 'topic'> = {
  screen: Extract<Screen, { name: Name }>;
  materials: FileCard[];
  navigate: Navigate;
};

function Subject({ screen, materials, navigate }: CatalogScreenProps<'subject'>) {
  const subject = screen.subject;
  const topics = new Map<string, FileCard[]>();
  for (const file of materials) {
    if (file.subject_id !== subject.id) continue;
    const files = topics.get(file.topic);
    if (files) files.push(file);
    else topics.set(file.topic, [file]);
  }
  return <>
    <Heading title={subject.title} />
    {topics.size ? <div className="card-list">{[...topics].map(([title, files]) => <Row key={title} title={title}
      detail={[...new Set(files.map((file) => file.format === 'TXT' ? 'Расшифровка' : file.format))].join(' · ')}
      action={() => navigate({ name: 'topic', file: files[0] })} />)}</div> : <div className="notice">
      <p>Здесь пока нет материалов.</p><button className="button secondary" onClick={() => navigate({ name: 'offer', subject: subject.id })}>Предложить материал</button>
    </div>}
  </>;
}

function Topic({ screen, materials, navigate }: CatalogScreenProps<'topic'>) {
  const { file } = screen;
  const files = materials.filter((entry) => entry.subject_id === file.subject_id && entry.topic === file.topic);
  return <>
    <Heading title={file.topic} subtitle={file.subject} />
    {!files.length && <p role="status">Материал сейчас недоступен.</p>}
    <div className="card-list">{files.map((entry) => <section key={entry.id} className="panel file-card">
      <strong>{entry.filename}</strong><p className="meta">{entry.format} · {sizeLabel(entry.size)}</p>
      <div className="actions">
        {entry.format === 'TXT' && <button className="button primary" onClick={() => navigate({ name: 'read', file: entry })}>Читать расшифровку</button>}
        <Download file={entry} />
      </div>
    </section>)}</div>
  </>;
}

function Reader({ file }: { file: FileCard }) {
  const [state, setState] = useState<LoadState<string>>({ status: 'loading' });
  const load = useCallback(() => {
    setState({ status: 'loading' });
    api(`/materials/${file.id}/text`).then((response) => response.text()).then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить расшифровку.') }));
  }, [file.id]);
  useEffect(load, [load]);
  return <>
    <Heading title={file.topic} subtitle="Расшифровка лекции" />
    {state.status === 'loading' ? <p role="status">Загрузка…</p> : state.status === 'failed' ? <Retry action={load} text={state.error} /> : <>
      <Download file={file} />
      <article className="reader">{state.data.split(/\r?\n\s*\r?\n/).map((part, index) => <p key={index}>{part}</p>)}</article>
    </>}
  </>;
}

function Download({ file, admin = false }: { file: FileCard; admin?: boolean }) {
  const [waiting, setWaiting] = useState(false);
  const [fallback, setFallback] = useState('');
  const [error, setError] = useState('');
  const label = { PDF: 'Скачать PDF', PPTX: 'Скачать презентацию', DOCX: 'Скачать DOCX', TXT: 'Скачать TXT' }[file.format];
  async function prepare() {
    setWaiting(true);
    setError('');
    try {
      const link = await json<{ url: string; filename: string }>(`/materials/${file.id}/link${admin ? '?admin=true' : ''}`, { method: 'PUT' });
      const telegram = getTelegram();
      if (telegram?.downloadFile && telegram?.isVersionAtLeast?.('8.0')) {
        telegram.downloadFile({ url: link.url, file_name: link.filename }, (accepted) => { if (!accepted) setFallback(link.url); });
      } else {
        setFallback(link.url);
      }
    } catch {
      setError('Не удалось открыть скачивание. Попробуй ещё раз.');
    } finally {
      setWaiting(false);
    }
  }
  return <div className="download">
    {fallback ? <a href={fallback} download={file.filename} target="_blank" rel="noreferrer" className="button secondary" onClick={() => {
      window.setTimeout(() => setFallback(''), 0);
    }}>Открыть скачивание</a> : <button className="button secondary" disabled={waiting} onClick={prepare}>{waiting ? 'Готовим файл…' : label}</button>}
    {error && <span className="field-error" role="alert">{error}</span>}
  </div>;
}

interface FileFormProps {
  subjects: CatalogSubject[];
  preset?: string;
  maxBytes: number;
  onDone: () => void;
  admin?: boolean;
  retry: () => void;
}

function FileForm({ subjects, preset = '', maxBytes, onDone, admin = false, retry }: FileFormProps) {
  const [subject, setSubject] = useState(preset);
  const [choice, setChoice] = useState('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<{ message: string; field?: Field } | null>(null);
  const key = useRef<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const topics = subjects.find((entry) => entry.id === subject)?.topics || [];
  const topic = choice === '__new' ? title.trim() : choice.replace(/^topic:/, '');
  const busy = progress !== null;

  function changed() {
    key.current = undefined;
    setError(null);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!subject) return setError({ field: 'subject', message: 'Выбери предмет.' });
    if (!topic) return setError({ field: 'topic', message: 'Выбери или укажи тему.' });
    if (!file) return setError({ field: 'file', message: 'Прикрепи файл.' });
    if (!/\.(pdf|pptx|docx|txt)$/i.test(file.name)) return setError({ field: 'file', message: 'Поддерживаются PDF, PPTX, DOCX и TXT.' });
    if (file.size > maxBytes) return setError({ field: 'file', message: 'Файл больше 150 МБ. Выбери файл меньшего размера.' });
    key.current ||= crypto.randomUUID();
    setProgress(0);
    setError(null);
    try {
      await upload(admin ? '/materials' : '/proposals', subject, topic, file, key.current, setProgress);
      onDone();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure : { message: errorMessage(failure, 'Не удалось отправить. Проверь интернет и попробуй ещё раз.') });
    } finally {
      setProgress(null);
    }
  }

  function fieldError(field: Field) {
    return error?.field === field && <span id={`${field}-error`} className="field-error" role="alert">{error.message}</span>;
  }

  if (!subjects.length) return <Retry action={retry} text="Не удалось загрузить предметы." />;
  return <form className="panel form" onSubmit={send} noValidate>
    <fieldset disabled={busy}>
      <label htmlFor="subject">Предмет</label>
      <select id="subject" value={subject} aria-invalid={error?.field === 'subject'} aria-describedby={error?.field === 'subject' ? 'subject-error' : undefined}
        onChange={(event) => { setSubject(event.target.value); setChoice(''); setTitle(''); changed(); }}>
        <option value="">Выбери предмет</option>
        {subjects.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
      </select>
      {fieldError('subject')}
      <label htmlFor="topic">Тема</label>
      <select id="topic" value={choice} disabled={!subject} aria-invalid={error?.field === 'topic'}
        aria-describedby={error?.field === 'topic' ? 'topic-error' : undefined} onChange={(event) => { setChoice(event.target.value); changed(); }}>
        <option value="">Выбери тему</option>
        {topics.map((item) => <option key={item} value={`topic:${item}`}>{item}</option>)}
        <option value="__new">Указать новую тему</option>
      </select>
      {choice === '__new' && <input type="text" maxLength={200} aria-label="Название темы" placeholder="Название темы" value={title}
        onChange={(event) => { setTitle(event.target.value); changed(); }} />}
      {fieldError('topic')}
      <label htmlFor="attachment">Файл</label>
      <span className="meta" id="file-types">PDF, PPTX, DOCX или TXT · до 150 МБ</span>
      <input id="attachment" ref={input} className="visually-hidden" tabIndex={-1} aria-describedby={error?.field === 'file' ? 'file-types file-error' : 'file-types'}
        type="file" accept=".pdf,.pptx,.docx,.txt" onChange={(event) => { setFile(event.target.files?.[0] ?? null); changed(); }} />
      {file && <div className="picked-file"><strong>{file.name}</strong><span className="meta">{sizeLabel(file.size)}</span></div>}
      <div className="actions">
        <button type="button" className="button secondary" onClick={() => input.current?.click()}>{file ? 'Заменить файл' : 'Выбрать файл'}</button>
        {file && <button type="button" className="quiet" onClick={() => { if (input.current) input.current.value = ''; setFile(null); changed(); }}>Убрать файл</button>}
      </div>
      {fieldError('file')}
      {error && !error.field && <span className="field-error" role="alert">{error.message}</span>}
      <button type="submit" className="button primary submit">
        {busy ? 'Отправляем…' : error && !error.field ? 'Повторить' : admin ? 'Опубликовать' : 'Отправить на проверку'}
      </button>
    </fieldset>
    {busy && <div className="upload-status" role="status">
      {progress >= 100 ? 'Отправляем…' : `Загружаем файл… ${progress}%`}
      <progress max={100} value={progress} aria-label="Загрузка файла" />
    </div>}
  </form>;
}

function AdminMaterials({ navigate }: { navigate: Navigate }) {
  const [state, setState] = useState<LoadState<FileCard[]>>({ status: 'loading' });
  const load = useCallback(() => {
    setState({ status: 'loading' });
    json<FileCard[]>('/admin/materials').then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить материалы.') }));
  }, []);
  useEffect(load, [load]);

  if (state.status === 'loading') return <p role="status">Загрузка…</p>;
  if (state.status === 'failed') return <Retry action={load} text={state.error} />;
  if (!state.data.length) return <p className="muted">Здесь пока нет материалов.</p>;
  return <div className="card-list">{state.data.map((file) =>
    <Row key={file.id} title={file.topic} detail={`${file.filename} · ${file.published ? 'Опубликован' : 'Не опубликован'}`}
      action={() => navigate({ name: 'proposal', id: file.id })} />
  )}</div>;
}

type PublicationDetails = { file: FileCard; sender: string };

function Publication({ id, onChange }: { id: string; onChange: () => void }) {
  const [state, setState] = useState<LoadState<PublicationDetails>>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const load = useCallback(() => {
    setState({ status: 'loading' });
    json<PublicationDetails>(`/admin/materials/${id}`).then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить материал.') }));
  }, [id]);
  useEffect(load, [load]);
  async function toggle() {
    if (state.status !== 'ready') return;
    setBusy(true);
    setNotice('');
    try {
      const file = await json<FileCard>(`/admin/materials/${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published: !state.data.file.published }),
      });
      setState({ status: 'ready', data: { ...state.data, file } });
      setNotice(file.published ? 'Материал опубликован' : 'Материал снят с публикации');
      onChange();
    } catch {
      setNotice('Не удалось сохранить изменения. Повтори попытку.');
    } finally {
      setBusy(false);
    }
  }
  if (state.status === 'loading') return <p role="status">Загрузка…</p>;
  if (state.status === 'failed') return <Retry action={load} text={state.error} />;
  const { file, sender } = state.data;
  return <>
    <Heading title={file.topic} subtitle={file.subject} />
    <section className="panel file-card">
      <strong>{file.filename}</strong>
      <p className="meta">{file.format} · {sizeLabel(file.size)} · {sender}</p>
      <div className="actions">
        <Download file={file} admin />
        <button className="button primary" disabled={busy} onClick={toggle}>{file.published ? 'Снять с публикации' : 'Опубликовать'}</button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </section>
  </>;
}

function GuideDetail({ item }: { item: GuideCard }) {
  return <>
    <Heading title={item.heading || item.title} subtitle={item.subtitle} />
    <div className="panel prose">
      <p>{item.text}</p>
      {item.links && <GuideLinks links={item.links} />}
      {item.details?.map((detail) => <details key={detail.title}>
        <summary>{detail.title}</summary><p>{detail.text}</p><GuideLinks links={detail.links} />
      </details>)}
    </div>
  </>;
}

function GuideLinks({ links }: { links: GuideLink[] }) {
  return <div className="actions">{links.map(([label, url]) => <a key={label} className="button secondary" href={url}
    onClick={(event) => openExternal(event, url)}>{label}</a>)}</div>;
}

function sizeLabel(size: number) {
  const unit = size >= 1_000_000 ? 'МБ' : 'КБ';
  const amount = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(size / (unit === 'МБ' ? 1_000_000 : 1000));
  return `${amount} ${unit}`;
}
