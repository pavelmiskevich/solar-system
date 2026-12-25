import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

/**
 * Конфиг сборки и скрипты scripts/ не видны браузерным тестам: Vite молча
 * печатает предупреждение на каждый запуск, а скрипт, чей формат данных давно
 * ушёл, молча падает кодом 1, когда до него наконец дойдёт очередь. Эти
 * проверки привязывают их к фактическому состоянию.
 */

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

test('vite.config читает package.json так, как требует нативный ESM', () => {
  // Именованный импорт из JSON запрещён в нативном загрузчике конфигурации
  // (configLoader: 'native') даже с атрибутом, а без атрибута Vite 8 ругается
  // на каждом запуске. Живой вариант - импорт по умолчанию с атрибутом.
  const viteConfig = read('vite.config.ts');
  expect(viteConfig).toContain("import pkg from './package.json' with { type: 'json' };");
  expect(viteConfig).toMatch(/pkg\.version/);
  expect(viteConfig).not.toMatch(/import\s*\{[^}]*\}\s*from\s*'\.\/package\.json'/);
});

test('scripts roadmap:issues убран вместе с планом, который он разбирал', () => {
  // Скрипт ищет в ROADMAP.md заголовки «### N. Название - Размер», которых там
  // нет с переезда плана в задачи GitHub: любой запуск падает с кодом 1, а
  // --dry-run ещё и пропускает сверку с существующими задачами.
  const pkg = JSON.parse(read('package.json'));
  expect(pkg.scripts['roadmap:issues'], 'скрипт в package.json').toBeUndefined();
  expect(existsSync('scripts/roadmap-to-issues.mjs'), 'файл скрипта').toBe(false);
  expect(read('CONTRIBUTING.md'), 'упоминание в CONTRIBUTING').not.toContain('roadmap-to-issues');
  expect(read('ROADMAP.md'), 'упоминание в ROADMAP').not.toContain('roadmap:issues');
});

test('shots.mjs не снимает часы с паузы на время перелёта', () => {
  // Перелёт идёт по настенному dt и не привязан к clock.paused. Пауза, снятая
  // на время перелёта, гонит время съёмки со скоростью часов (сутки в секунду),
  // и interface.png с events.png снимаются на случайной дате - кадр перестаёт
  // быть повторяемым, хотя вся съёмка ради этого и зафиксирована.
  expect(read('scripts/shots.mjs')).not.toContain('clock.paused = false');
});

test('events.png ждёт строки событий, а не фиксированные секунды', () => {
  // Список событий считает воркер, и фиксированная пауза снимает либо пустую
  // панель, либо пустую же панель после лишней минуты ожидания. Строка списка
  // появляется в DOM, только когда расчёт кончился.
  expect(read('scripts/shots.mjs')).toContain('[data-event]');
});
