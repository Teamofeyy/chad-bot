import type { FileCard, Subject } from './types';

export function searchCatalog(subjects: Subject[], materials: FileCard[], search: string) {
  const query = search.trim().toLocaleLowerCase('ru');
  const matches = (value: string) => value.toLocaleLowerCase('ru').includes(query);
  const topics = new Map<string, FileCard>();
  const files: FileCard[] = [];
  if (query) for (const file of materials) {
    if (matches(file.topic)) {
      const key = JSON.stringify([file.subject_id, file.topic]);
      if (!topics.has(key)) topics.set(key, file);
    }
    if (matches(file.filename)) files.push(file);
  }
  return { subjects: subjects.filter(({ title }) => matches(title)), topics: [...topics.values()], files };
}
