const subjects = [
  { id: 'linguistics', title: 'Основы языкознания', topics: ['Лекция 1. Языкознание как наука', 'Лекция 2. Знаковая природа языка'] },
  { id: 'grammar', title: 'Практическая грамматика английского языка', topics: ['Порядок слов в предложении'] },
  { id: 'teamwork', title: 'Психология командной работы и лидерства', topics: ['Коллективы, команды в социальной психологии'] },
  { id: 'history', title: 'История России', topics: ['Лекции 2–3', 'Лекция 4'] },
];
const isAdmin = new URLSearchParams(location.search).get('admin') === '1';
const entries = new Map();
const fixtures = [
  ['linguistics', 0, 'Языкознание.txt', 'Языкознание как наука\n\nЯзыкознание изучает устройство языка, его развитие и употребление. Вводная лекция знакомит с тем, какие вопросы задают лингвисты.\n\nДля обсуждения на занятии\n\nЧем язык отличается от отдельного высказывания? Какие данные помогают сравнивать языки?'],
  ['teamwork', 0, 'Работа в команде.txt', 'Коллективы и команды\n\nНа занятии обсудим, как общая цель влияет на взаимодействие в группе.\n\nЗадание\n\nВспомни пример совместной работы и опиши, как участники распределяли задачи.'],
];

for (const [subject, topicIndex, filename, text] of fixtures) {
  const topic = subjects.find((entry) => entry.id === subject).topics[topicIndex];
  const file = new File([text], filename, { type: 'text/plain; charset=utf-8' });
  save(`demo-${subject}`, subject, topic, file, true);
}

function save(id, subjectId, topic, file, published) {
  const subject = subjects.find((entry) => entry.id === subjectId);
  const card = {
    id, subject_id: subjectId, subject: subject.title, topic, filename: file.name,
    format: file.name.split('.').at(-1).toUpperCase(), size: file.size, published,
  };
  entries.set(id, { card, file });
  if (published && !subject.topics.includes(topic)) subject.topics.push(topic);
  return card;
}

export function upload(path, subject, topic, file, key, onProgress) {
  onProgress(100);
  return save(key, subject, topic, file, path === '/materials');
}

export function request(path, options) {
  const route = new URL(path, location.origin);
  switch (route.pathname) {
    case '/config': return Response.json({ maxUploadBytes: 150_000_000 });
    case '/me': return Response.json({ isAdmin });
    case '/subjects': return Response.json(subjects);
    case '/materials': return Response.json([...entries.values()].map(({ card }) => card).filter(({ published }) => published));
  }
  const [, area, id, action] = route.pathname.split('/');
  const entry = entries.get(area === 'admin' ? action : id);
  if (entry && area === 'admin' && id === 'materials' && isAdmin) {
    if (options.method === 'PUT') {
      const { published } = JSON.parse(options.body);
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
