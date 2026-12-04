import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, canOpenApp, json, localPreview, openExternal, telegram, upload } from './api';
import { guide } from './guide';
import './style.css';

const tabs = [
  ['catalog', 'Материалы'], ['guide', 'Новичкам'], ['offer', 'Предложить'],
];
const screenRoot = { name: 'catalog' };
const initialProposal = new URLSearchParams(window.location.search).get('proposal');

function App() {
  const [config, setConfig] = useState({ maxUploadBytes: 150_000_000 });
  const [isAdmin, setAdmin] = useState(false);
  const [auth, setAuth] = useState(canOpenApp ? 'waiting' : 'outside');
  const [subjects, setSubjects] = useState([]);
  const [materials, setMaterials] = useState([]);
  const [catalog, setCatalog] = useState('waiting');
  const [stack, setStack] = useState([screenRoot]);
  const [search, setSearch] = useState('');
  const scroll = useRef(0);
  const active = stack.at(-1);
  const isDeep = stack.length > 1 || active.name === 'admin';

  const loadCatalog = useCallback(async () => {
    setCatalog('waiting');
    try {
      const [nextSubjects, nextFiles] = await Promise.all([json('/subjects'), json('/materials')]);
      setSubjects(nextSubjects);
      setMaterials(nextFiles);
      setCatalog('ready');
    } catch (error) {
      setCatalog('failed');
      if (error.status === 401) setAuth('outside');
    }
  }, []);

  const signIn = useCallback(async () => {
    setAuth('waiting');
    try {
      const profile = await json('/me');
      setAdmin(profile.isAdmin);
      setAuth('ready');
      if (initialProposal && profile.isAdmin) setStack([screenRoot, { name: 'proposal', id: initialProposal }]);
      await loadCatalog();
    } catch (error) {
      setAuth(error.status === 401 ? 'outside' : 'failed');
    }
  }, [loadCatalog]);

  useEffect(() => {
    function updateInsets() {
      for (const edge of ['top', 'bottom', 'left', 'right']) {
        const inset = (telegram?.safeAreaInset?.[edge] || 0) + (telegram?.contentSafeAreaInset?.[edge] || 0);
        document.documentElement.style.setProperty(`--safe-${edge}`, `${inset}px`);
      }
    }
    telegram?.ready();
    telegram?.expand();
    updateInsets();
    telegram?.onEvent?.('safeAreaChanged', updateInsets);
    telegram?.onEvent?.('contentSafeAreaChanged', updateInsets);
    json('/config').then(setConfig).catch(() => {});
    if (canOpenApp) signIn();
    return () => {
      telegram?.offEvent?.('safeAreaChanged', updateInsets);
      telegram?.offEvent?.('contentSafeAreaChanged', updateInsets);
    };
  }, [signIn]);

  const back = useCallback(() => {
    setStack((current) => current.length > 1 ? current.slice(0, -1) : [screenRoot]);
  }, []);

  useEffect(() => {
    const button = telegram?.BackButton;
    if (!isDeep || !button) return;
    button.onClick(back);
    button.show();
    return () => { button.offClick(back); button.hide(); };
  }, [isDeep, back]);

  useLayoutEffect(() => {
    window.scrollTo(0, active.name === 'catalog' ? scroll.current : 0);
  }, [active]);

  function navigate(next, replace = false) {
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
        <h2>Опубликованные материалы</h2>
        {catalog === 'failed' ? <Retry action={loadCatalog} /> : catalog === 'waiting' ? <p role="status">Загрузка…</p> :
          <div className="card-list">{materials.length ? materials.map((file) =>
            <Row key={file.id} title={file.topic} detail={file.filename} action={() => navigate({ name: 'proposal', id: file.id })} />
          ) : <p className="muted">Здесь пока нет материалов.</p>}</div>}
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

function Heading({ title, subtitle }) {
  return <div className="heading"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>;
}

function Retry({ action, text = 'Не удалось загрузить материалы.' }) {
  return <div className="notice" role="alert"><p>{text}</p><button className="button secondary" onClick={action}>Повторить</button></div>;
}

function Row({ title, detail, action, trailing }) {
  return <button className="row" type="button" onClick={action}>
    <span><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
    {trailing && <span className="row-note">{trailing}</span>}
  </button>;
}

function Catalog({ subjects, materials, search, setSearch, navigate }) {
  const query = search.trim().toLocaleLowerCase('ru');
  const visibleSubjects = subjects.filter(({ title }) => title.toLocaleLowerCase('ru').includes(query));
  const groups = new Map();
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

function Subject({ screen, materials, navigate }) {
  const subject = screen.subject;
  const topics = new Map();
  for (const file of materials) {
    if (file.subject_id !== subject.id) continue;
    if (!topics.has(file.topic)) topics.set(file.topic, []);
    topics.get(file.topic).push(file);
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

function Topic({ screen, materials, navigate }) {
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

function Reader({ file }) {
  const [state, setState] = useState({ loading: true });
  const load = useCallback(() => {
    setState({ loading: true });
    api(`/materials/${file.id}/text`).then((response) => response.text()).then((text) => setState({ text }))
      .catch((error) => setState({ error: error.message }));
  }, [file.id]);
  useEffect(load, [load]);
  return <>
    <Heading title={file.topic} subtitle="Расшифровка лекции" />
    {state.loading ? <p role="status">Загрузка…</p> : state.error ? <Retry action={load} text={state.error} /> : <>
      <Download file={file} />
      <article className="reader">{state.text.split(/\r?\n\s*\r?\n/).map((part, index) => <p key={index}>{part}</p>)}</article>
    </>}
  </>;
}

function Download({ file, admin = false }) {
  const [waiting, setWaiting] = useState(false);
  const [fallback, setFallback] = useState('');
  const [error, setError] = useState('');
  const label = { PDF: 'Скачать PDF', PPTX: 'Скачать презентацию', TXT: 'Скачать TXT' }[file.format];
  async function prepare() {
    setWaiting(true);
    setError('');
    try {
      const link = await json(`/materials/${file.id}/link${admin ? '?admin=true' : ''}`, { method: 'PUT' });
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

function FileForm({ subjects, preset = '', maxBytes, onDone, admin = false, retry }) {
  const [subject, setSubject] = useState(preset);
  const [choice, setChoice] = useState('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const key = useRef();
  const input = useRef();
  const topics = subjects.find((entry) => entry.id === subject)?.topics || [];
  const topic = choice === '__new' ? title.trim() : choice.replace(/^topic:/, '');
  const busy = progress !== null;

  function changed() {
    key.current = undefined;
    setError(null);
  }

  async function send(event) {
    event.preventDefault();
    if (busy) return;
    if (!subject) return setError({ field: 'subject', message: 'Выбери предмет.' });
    if (!topic) return setError({ field: 'topic', message: 'Выбери или укажи тему.' });
    if (!file) return setError({ field: 'file', message: 'Прикрепи файл.' });
    if (!/\.(pdf|pptx|txt)$/i.test(file.name)) return setError({ field: 'file', message: 'Поддерживаются PDF, PPTX и TXT.' });
    if (file.size > maxBytes) return setError({ field: 'file', message: 'Файл больше 150 МБ. Выбери файл меньшего размера.' });
    key.current ||= crypto.randomUUID();
    setProgress(0);
    setError(null);
    try {
      const result = await upload(admin ? '/materials' : '/proposals', subject, topic, file, key.current, setProgress);
      onDone(result);
    } catch (failure) {
      setError(failure);
    } finally {
      setProgress(null);
    }
  }

  function fieldError(field) {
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
      <span className="meta" id="file-types">PDF, PPTX или TXT · до 150 МБ</span>
      <input id="attachment" ref={input} className="visually-hidden" tabIndex={-1} aria-describedby={error?.field === 'file' ? 'file-types file-error' : 'file-types'}
        type="file" accept=".pdf,.pptx,.txt" onChange={(event) => { setFile(event.target.files[0] || null); changed(); }} />
      {file && <div className="picked-file"><strong>{file.name}</strong><span className="meta">{sizeLabel(file.size)}</span></div>}
      <div className="actions">
        <button type="button" className="button secondary" onClick={() => input.current.click()}>{file ? 'Заменить файл' : 'Выбрать файл'}</button>
        {file && <button type="button" className="quiet" onClick={() => { input.current.value = ''; setFile(null); changed(); }}>Убрать файл</button>}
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

function Publication({ id, onChange }) {
  const [state, setState] = useState({ loading: true });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const load = useCallback(() => {
    setState({ loading: true });
    json(`/admin/materials/${id}`).then(setState).catch((error) => setState({ error: error.message }));
  }, [id]);
  useEffect(load, [load]);
  async function toggle() {
    setBusy(true);
    setNotice('');
    try {
      const file = await json(`/admin/materials/${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published: !state.file.published }),
      });
      setState({ ...state, file });
      setNotice(file.published ? 'Материал опубликован' : 'Материал снят с публикации');
      onChange();
    } catch {
      setNotice('Не удалось сохранить изменения. Повтори попытку.');
    } finally {
      setBusy(false);
    }
  }
  if (state.loading) return <p role="status">Загрузка…</p>;
  if (state.error) return <Retry action={load} text={state.error} />;
  const { file, sender } = state;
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

function GuideDetail({ item }) {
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

function GuideLinks({ links }) {
  return <div className="actions">{links.map(([label, url]) => <a key={label} className="button secondary" href={url}
    onClick={(event) => openExternal(event, url)}>{label}</a>)}</div>;
}

function sizeLabel(size) {
  const unit = size >= 1_000_000 ? 'МБ' : 'КБ';
  const amount = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(size / (unit === 'МБ' ? 1_000_000 : 1000));
  return `${amount} ${unit}`;
}

createRoot(document.getElementById('root')).render(<App />);
