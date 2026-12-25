import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

import { setLanguage } from '../src/i18n';
import { NAMED_STARS } from '../src/data/sky.generated';
import { SCENARIOS } from '../src/data/scenarios';

/**
 * Документация расходится с кодом незаметно: цифры в бейджах зеленеют сами,
 * команда из инструкции выглядит правдоподобно и ломается только на живом
 * сервере. Этот тест сверяет описания с их источниками правды - package.json,
 * .nvmrc, генератором неба и списком готовых видов.
 */

setLanguage('ru');

// Документы в рабочей копии Windows могут лежать с CRLF; проверкам важен текст.
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

const readme = read('README.md');
const roadmap = read('ROADMAP.md');
const contributing = read('CONTRIBUTING.md');
const deployGuide = read('deploy/README.md');
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  dependencies: { three: string };
  scripts: { typecheck: string };
};
const nodeFromNvmrc = readFileSync('.nvmrc', 'utf8').trim();

test('README называет ту версию Node, которую требует проект', () => {
  // Требование берётся из .nvmrc: на более старой Node vitest не запускается,
  // и «Node 20 или новее» в описании отправляет новичка на мгновенный отказ.
  expect(readme).toContain(`Node ${nodeFromNvmrc} или новее`);
});

test('бейдж three.js не отстаёт от версии в package.json', () => {
  // three.js r187 живёт в npm как 0.187.0 - номер релиза есть в средней части.
  const release = Number(pkg.dependencies.three.replace(/^\^0\./, '').replace(/\.\d+$/, ''));
  expect(readme).toContain(`three.js-r${release}-`);
});

test('числа тестов в бейдже, README и ROADMAP не противоречат друг другу', () => {
  // Само противоречие и есть дефект: бейдж говорит «350 + 87», текст рядом -
  // «567 + 181». Оба устарели одновременно, но по отдельности, и ни один
  // прогон это не связывает.
  const badge = readme.match(/%D1%82%D0%B5%D1%81%D1%82%D1%8B-(\d+)%20%2B%20(\d+)/);
  expect(badge, 'бейдж тестов в README').not.toBeNull();

  const unitInReadme = Number(readme.match(/(\d+) юнит-тест/)?.[1]);
  const e2eInReadme = Number(readme.match(/(\d+) сквозн/)?.[1]);
  const roadmapPair = roadmap.match(/(\d+) юнит\S* и (\d+) сквозных/);
  expect(roadmapPair, 'число тестов в ROADMAP').not.toBeNull();

  expect([unitInReadme, e2eInReadme], 'README: число против бейджа').toEqual([
    Number(badge![1]),
    Number(badge![2]),
  ]);
  expect([Number(roadmapPair![1]), Number(roadmapPair![2])], 'ROADMAP: число против README').toEqual([
    unitInReadme,
    e2eInReadme,
  ]);
});

test('имён звёзд столько, сколько генератор положил в небо', () => {
  // 40 ярчайших плюс Полярная, добавленная ALWAYS_NAMED: «40 имён» в таблице
  // обещает на одно меньше, чем рисует сцена.
  expect(NAMED_STARS).toHaveLength(41);
  expect(readme).toContain(`${NAMED_STARS.length} имя`);
  expect(readme).not.toContain('40 имён звёзд');
});

test('README перечисляет все готовые виды', () => {
  // Список видов в README - витрина; пропущенный вид зритель не найдёт,
  // хотя ссылка на него работает. Абзацы в README свёрстаны переносом строк,
  // поэтому сравнивать по тексту без переводов строк.
  const flat = readme.replace(/\s+/g, ' ');
  for (const scenario of SCENARIOS) {
    expect(flat, `вид «${scenario.name}» (${scenario.id})`).toContain(scenario.name);
  }
});

test('схема меток во всей документации четырёхосная', () => {
  // CONTRIBUTING описал четыре оси (type, priority, size, area); README и
  // ROADMAP всё ещё пересказывали старую трёхосную.
  expect(contributing).toContain('четырёх осей');
  expect(readme).not.toContain('тремя осями');
  expect(readme).toContain('четырьмя осями');
  expect(roadmap).not.toContain('тремя осями');
  expect(roadmap).toContain('четырьмя осями');
});

test('настройка ключа выкладки создаёт .ssh и чинит права на сервере', () => {
  // adduser не создаёт /home/deploy/.ssh - tee в README падал с «No such file
  // or directory». А chmod, вынесенный за кавычки ssh, выполнялся на локальной
  // машине, оставляя права на сервере нетронутыми.
  const block = deployGuide.match(/```bash\n([^`]*authorized_keys[^`]*)```/);
  const blockText = block?.[1] ?? '';
  expect(blockText, 'блок настройки authorized_keys').not.toBe('');

  // Команды до «ssh СЕРВЕР '» выполняются на локальной машине - там нет
  // /home/deploy. Всё, что трогает /home/deploy, обязано быть внутри
  // удалённой команды.
  const [local = '', remote = ''] = blockText.split(/ssh СЕРВЕР\s+'/);
  expect(remote, 'настройка .ssh идёт через ssh СЕРВЕР').not.toBe('');
  for (const cmd of ['mkdir -p /home/deploy/.ssh', 'chmod 700', 'chmod 600', 'tee -a']) {
    expect(remote, `«${cmd}» должна выполняться на сервере`).toContain(cmd);
    expect(local, `«${cmd}» не должна выполняться локально`).not.toContain(cmd);
  }
});

test('typecheck описан двумя проходами, как он и устроен', () => {
  // Первый проход - только код (tsconfig.json), второй - тесты и конфиги
  // (tsconfig.node.json). «tsc --noEmit» в CONTRIBUTING выглядело одним.
  const passes = pkg.scripts.typecheck.split('&&').length;
  expect(passes, 'скрипт typecheck в package.json').toBe(2);

  const contributingLine = contributing.match(/npm run typecheck\s+# (.+)/);
  expect(contributingLine, 'комментарий к typecheck в CONTRIBUTING').not.toBeNull();
  expect(contributingLine![1]).toContain('проход');

  const readmeLine = readme.match(/npm run typecheck\s+# (.+)/);
  expect(readmeLine, 'комментарий к typecheck в README').not.toBeNull();
  expect(readmeLine![1]).toContain('src/');
});
