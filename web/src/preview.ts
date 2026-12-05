import type { UploadPath } from './api';
import type { FileCard, Subject } from './types';

const subjects: Subject[] = [
  { id: 'linguistics', title: 'Основы языкознания', topics: ['Лекция 1. Языкознание как наука', 'Лекция 2. Знаковая природа языка'] },
  { id: 'grammar', title: 'Практическая грамматика английского языка', topics: ['Порядок слов в предложении'] },
  { id: 'teamwork', title: 'Психология командной работы и лидерства', topics: ['Коллективы, команды в социальной психологии'] },
  { id: 'history', title: 'История России', topics: ['Лекции 2–3', 'Лекция 4'] },
  { id: 'phonetics', title: 'Практическая фонетика английского языка', topics: [] },
  { id: 'ancient', title: 'Древние языки и культуры', topics: ['Лекция 1. Язык и мир древнего земледельца'] },
  { id: 'communication', title: 'Деловая коммуникация', topics: ['Деловые коммуникации'] },
];
const options = new URLSearchParams(location.search);
const isOwner = options.get('admin') === '1';
const isAdmin = isOwner || options.get('admin') === 'member';
const adminMembers = new Set(['1001']);
let failUpload = options.get('failUpload') === '1';
const entries = new Map<string, { card: FileCard; file: File }>();
const fixtures: [id: string, subject: string, topicIndex: number, filename: string, text: string, published: boolean][] = [
  ['demo-linguistics', 'linguistics', 0, 'Языкознание.txt', 'Языкознание как наука\n\nЯзыкознание изучает устройство языка, его развитие и употребление. Вводная лекция знакомит с тем, какие вопросы задают лингвисты.\n\nДля обсуждения на занятии\n\nЧем язык отличается от отдельного высказывания? Какие данные помогают сравнивать языки?', true],
  ['demo-notes', 'linguistics', 0, 'Языкознание как наука — конспект вводной лекции и вопросы для самостоятельной подготовки.txt', 'Вопросы для подготовки\n\nКак различаются описательный и исторический подходы к языку? Что можно узнать из сравнения речевых примеров?', true],
  ['demo-teamwork', 'teamwork', 0, 'Работа в команде.txt', 'Коллективы и команды\n\nНа занятии обсудим, как общая цель влияет на взаимодействие в группе.\n\nЗадание\n\nВспомни пример совместной работы и опиши, как участники распределяли задачи.', true],
  ['demo-proposal', 'linguistics', 1, 'Знаки и их значение.txt', 'Примеры знаков для обсуждения на семинаре.', false],
];

for (const [id, subject, topicIndex, filename, text, published] of fixtures) {
  const topic = subjects.find((entry) => entry.id === subject)?.topics[topicIndex];
  if (!topic) throw new Error('Не найдена тема демонстрационного материала.');
  const file = new File([text], filename, { type: 'text/plain; charset=utf-8' });
  save(id, subject, topic, file, published);
}

function save(id: string, subjectId: string, topic: string, file: File, published: boolean) {
  const subject = subjects.find((entry) => entry.id === subjectId);
  if (!subject) throw new Error('Выбери предмет.');
  const format = file.name.split('.').at(-1)?.toUpperCase();
  if (format !== 'PDF' && format !== 'PPTX' && format !== 'DOCX' && format !== 'TXT') {
    throw new Error('Поддерживаются PDF, PPTX, DOCX и TXT.');
  }
  const card: FileCard = {
    id, subject_id: subjectId, subject: subject.title, topic, filename: file.name,
    format, size: file.size, published,
  };
  entries.set(id, { card, file });
  if (published && !subject.topics.includes(topic)) subject.topics.push(topic);
  return card;
}

export async function upload(path: UploadPath, subject: string, topic: string, file: File, key: string, onProgress: (progress: number) => void) {
  if (path === '/materials' && !isAdmin) throw new Error('Доступ только для администратора.');
  await new Promise((resolve) => setTimeout(resolve, 350));
  onProgress(60);
  await new Promise((resolve) => setTimeout(resolve, 500));
  onProgress(100);
  if (path === '/proposals' && failUpload) {
    failUpload = false;
    throw new Error('Не удалось отправить. Попробуй ещё раз.');
  }
  return save(key, subject, topic, file, path === '/materials');
}

export function request(path: string, requestOptions: RequestInit) {
  const route = new URL(path, location.origin);
  switch (route.pathname) {
    case '/config': return Response.json({ maxUploadBytes: 150_000_000 });
    case '/me': return Response.json({ isAdmin, canManageAdmins: isOwner });
    case '/subjects': return Response.json(subjects);
    case '/materials': return Response.json([...entries.values()].map(({ card }) => card).filter(({ published }) => published));
    case '/admin/materials': return isAdmin
      ? Response.json([...entries.values()].map(({ card }) => card))
      : Response.json({ message: 'Доступ только для администратора.' }, { status: 403 });
    case '/admin/members': return isOwner
      ? Response.json({ owner: '42', members: [...adminMembers] })
      : Response.json({ message: 'Списком управляет главный администратор.' }, { status: 403 });
  }
  const [, area, id, action] = route.pathname.split('/');
  if (area === 'admin' && id === 'members' && requestOptions.method === 'PUT') {
    if (!isOwner) return Response.json({ message: 'Списком управляет главный администратор.' }, { status: 403 });
    if (action === '42') return Response.json({ message: 'Главный администратор задаётся в настройках сервера.' }, { status: 400 });
    const { enabled } = JSON.parse(typeof requestOptions.body === 'string' ? requestOptions.body : '{}');
    if (enabled) adminMembers.add(action);
    else adminMembers.delete(action);
    return new Response(null, { status: 204 });
  }
  const entry = entries.get(area === 'admin' ? action : id);
  if (entry && area === 'admin' && id === 'materials' && isAdmin) {
    if (requestOptions.method === 'PUT') {
      const { published } = JSON.parse(typeof requestOptions.body === 'string' ? requestOptions.body : '{}');
      if (typeof published !== 'boolean') return Response.json({ message: 'Не удалось сохранить изменения.' }, { status: 400 });
      return Response.json(save(entry.card.id, entry.card.subject_id, entry.card.topic, entry.file, published));
    }
    return Response.json({ file: entry.card, sender: 'Локальный просмотр' });
  }
  if (area === 'materials' && entry && (entry.card.published || (isAdmin && route.searchParams.has('admin')))) {
    if (action === 'text' && entry.card.format === 'TXT') return new Response(entry.file);
    if (action === 'link') return Response.json({ url: URL.createObjectURL(entry.file), filename: entry.card.filename });
  }
  return Response.json({ message: 'Материал сейчас недоступен.' }, { status: 404 });
}
