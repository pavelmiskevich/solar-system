import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/*
 * Инварианты выпускового конвейера (#300).
 *
 * Шаги release.yml живут на сервере и в юнит-тестах не воспроизводятся, но их
 * поведение полностью задано текстом файла. Здесь проверяются порядок и флаги,
 * которые выглядели правильно, но ничего не берегли: проверка абсолютности
 * пути шла после mkdir, rsync и rm -rf, сборка пекла коммит события вместо
 * коммита тега, а первая же неудачная grep в проверке сайта роняла шаг раньше
 * сообщения. Падение любой проверки ниже - сигнал править workflow, а не тест.
 *
 * Файлы читаются как текст, а не как YAML: проверяем порядок внутри
 * многострочных run-скриптов, которому YAML-парсер ничем не помог бы. В git хранится
 * LF, но checkout под Windows приносит CRLF - перевод строки нормализуется,
 * иначе проверка зависела бы от настроек рабочей копии.
 */

const read = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

const release = read('../.github/workflows/release.yml');
const codeql = read('../.github/workflows/codeql.yml');

/** Текст шага: от `- name: <name>` до следующего шага этого же задания. */
function step(workflow: string, name: string): string {
  const start = workflow.indexOf(`- name: ${name}\n`);
  expect(start, `шаг «${name}» не найден`).toBeGreaterThan(-1);
  const rest = workflow.slice(start);
  const next = rest.indexOf('\n      - ');
  return next === -1 ? rest : rest.slice(0, next);
}

/** Текст задания: от `  <job>:` до следующего задания или конца файла. */
function job(workflow: string, name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `задание «${name}» не найдено`).toBeGreaterThan(-1);
  // Отсчёт от заголовка задания: сам заголовок не ищется, ему предшествует \n,
  // а у следующего задания той же вложенности - предшествует тоже \n.
  const body = workflow.slice(start + 1);
  const next = body.search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? body : body.slice(0, next);
}

describe('выкладка в release.yml', () => {
  it('абсолютность DEPLOY_PATH проверяется до первой команды на сервере', () => {
    const place = step(release, 'Выкладка');
    const guard = place.indexOf('case "$ROOT"');
    expect(guard, 'в шаге «Выкладка» нет проверки абсолютности DEPLOY_PATH').toBeGreaterThan(-1);

    // Первый настоящий заход на сервер - `mkdir` по ssh или rsync. Комментариями
    // пренебрегаем: они начинаются с #, а не с команды.
    const firstRemote = place.search(/(?:^|\n)\s*(?:\$SSH|rsync)\b/);
    expect(firstRemote, 'в шаге «Выкладка» нет обращений к серверу').toBeGreaterThan(-1);
    expect(guard, 'проверка пути стоит уже после того, как сервер тронули').toBeLessThan(firstRemote);
  });

  it('rsync защищает путь с пробелом от разбиения на аргументы', () => {
    const place = step(release, 'Выкладка');
    const rsync = place.split('\n').find((line) => /^\s*rsync\s/.test(line)) ?? '';
    expect(rsync, 'строка rsync не найдена').not.toBe('');
    expect(rsync, 'rsync без --protect-args: путь с пробелом разорвётся на аргументы').toMatch(
      /--protect-args/,
    );
  });

  it('ручной выпуск допускается только из main', () => {
    // workflow_dispatch выбирает ветку, и шаги идут с копией этого файла из
    // выбранной ветки: недопроверенная ветка пересобрала бы и перезаписала
    // релиз правилами, которых нет в main.
    const verify = job(release, 'verify');
    expect(verify, 'verify не различает события запуска').toMatch(/workflow_dispatch/);
    expect(verify, 'ручной запуск не ограничен main').toMatch(/refs\/heads\/main/);
  });

  it('сборка печёт коммит проверенного тега, а не коммит события', () => {
    const build = job(release, 'release');
    const bake = build.indexOf('git rev-parse HEAD');
    expect(bake, 'перед сборкой нет GITHUB_SHA из HEAD').toBeGreaterThan(-1);
    expect(bake, 'запекание стоит до checkout - HEAD неизвестен').toBeGreaterThan(
      build.indexOf('actions/checkout'),
    );
    expect(bake, 'после запекания коммита сборка всё равно берёт коммит события').toBeLessThan(
      build.indexOf('npm run build'),
    );
  });

  it('пустой поиск имени бандла сообщает о себе, а не роняет шаг молча', () => {
    const serve = step(release, 'Сайт отдаёт новую сборку');
    // Под `set -euo pipefail` ненулевой код grep уходит из $() наружу и шаг
    // умирает до `[ -n "$BUNDLE" ]`. Подавление должно быть внутри захвата.
    expect(serve, 'grep имени бандла не подавлена внутри $()').toMatch(/BUNDLE=\$\(grep[^\n]*\|\| true\)/);
    expect(serve).toContain('не нашлось имени бандла');
  });
});

describe('codeql.yml', () => {
  it('анализ ограничен по времени, как и остальные задания', () => {
    const analyze = job(codeql, 'analyze');
    expect(analyze, 'задание analyze без timeout-minutes зависнет на 6 часов').toMatch(
      /timeout-minutes:\s*\d+/,
    );
  });
});
