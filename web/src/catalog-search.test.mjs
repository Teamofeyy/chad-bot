import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchCatalog } from './catalog-search.ts';

test('поиск по предмету, теме и имени файла без учёта регистра', () => {
  const subject = { id: 'linguistics', title: 'Основы языкознания', topics: ['Знаки'] };
  const lecture = { id: '1', subject_id: subject.id, topic: 'Знаки', filename: 'Лекция.DOCX' };
  const transcript = { ...lecture, id: '2', filename: 'Расшифровка.txt' };
  const files = [lecture, transcript];
  assert.deepEqual(searchCatalog([subject], files, ' ЯЗЫКОЗНАНИЯ '), { subjects: [subject], topics: [], files: [] });
  assert.deepEqual(searchCatalog([subject], files, 'ЗНАКИ').topics, [lecture]);
  assert.deepEqual(searchCatalog([subject], files, 'лекция.docx').files, [lecture]);
  assert.deepEqual(searchCatalog([subject], files, ' '), { subjects: [subject], topics: [], files: [] });
  assert.deepEqual(searchCatalog([subject], files, 'несуществующее'), { subjects: [], topics: [], files: [] });
});
