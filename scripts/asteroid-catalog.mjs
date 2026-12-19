// @ts-check

/**
 * Разбор ответа базы малых тел JPL.
 *
 * Отдельно от scripts/fetch-asteroids.mjs, который скачивает и пишет: здесь ни
 * сети, ни файлов - только поля и строки ответа на входе и тела каталога на
 * выходе. Поэтому разбор проверяется юнит-тестом на подставном ответе
 * (tests/asteroidCatalog.test.ts), а не редким ручным запуском скрипта.
 */

/**
 * Колонки, без которых каталог не собрать.
 *
 * Пропавшую колонку раньше не замечали: `record[undefined]` даёт undefined,
 * `Number(undefined)` - NaN, и строки молча отсеивались как неполные. Скрипт
 * недополучал тела и честно писал меньшее число.
 */
export const REQUIRED_COLUMNS = Object.freeze([
  'full_name',
  'a',
  'e',
  'i',
  'om',
  'w',
  'ma',
  'H',
  'epoch',
]);

/** Кванты упаковки - см. комментарий в src/data/asteroids.ts. */
export const A_MAX = 6;

/**
 * Наибольший байт эксцентриситета.
 *
 * Байт 255 при разборе даёт ровно 1.0, а орбита с e = 1 в `solveKepler` при
 * M = 0 делит на ноль. До 255 округляет всё, что выше 254.5/255, то есть
 * 0.99804; самый эксцентричный астероид каталога до этого порога не достаёт
 * (0.9137). Поэтому квант ограничен 254/255 - разница в 0.004 меньше шага,
 * который виден в кольце пояса.
 */
export const MAX_ECCENTRICITY_BYTE = 254;

/**
 * Эксцентриситет в байт упаковки, без выхода на 255.
 *
 * @param {number} e эксцентриситет, 0…1
 */
export function eccentricityToByte(e) {
  const byte = Math.round(e * 255);
  return Math.max(0, Math.min(MAX_ECCENTRICITY_BYTE, byte));
}

/**
 * Окно правдоподобия для юлианского дня: 1841…2136 годы.
 *
 * Ноль здесь не цифра из каталога, а пропущенное значение, ставшее нулём, -
 * именно так сломанный разбор и выдавал себя. Пропуск теперь узнаётся раньше,
 * но окно остаётся второй сеткой: тело с эпохой «около нуля» встало бы в сцене
 * на четыре с половиной тысячи лет назад.
 */
const JD_MIN = 2_300_000;
const JD_MAX = 2_600_000;

/** Гауссова постоянная: средняя суточная долгота при a = 1 а.е., град/сут. */
const GAUSS_DEG_PER_DAY = 0.9856076686;

/** Сколько отброшенных записей показывать: по ним видно, что именно пришло. */
const SAMPLES = 3;

/**
 * @typedef {object} Body
 * @property {string} name полное имя, как его отдал источник; в каталог не входит
 * @property {number} a большая полуось, а.е.
 * @property {number} e эксцентриситет
 * @property {number} i наклонение к эклиптике, градусы
 * @property {number} om долгота восходящего узла, градусы
 * @property {number} w аргумент перицентра, градусы
 * @property {number} ma средняя аномалия на эпоху, градусы
 * @property {number} H абсолютная звёздная величина
 * @property {number} epoch юлианский день
 */

/**
 * @typedef {object} Dropped
 * @property {number} incomplete строк, у которых обязательного элемента нет совсем
 * @property {number} invalid строк, у которых элемент есть, но он не годится
 * @property {number} total
 * @property {string[]} samples первые отброшенные записи
 */

/**
 * Ответ базы → тела каталога.
 *
 * Проверка полноты идёт до преобразования, и в этом весь смысл. `Number(null)`
 * и `Number('')` дают ноль, а ноль - годное на вид число: тело с нулевой
 * полуосью легло бы в центр Солнца, нулевая эпоха ушла бы в заголовок
 * каталога. Пропуск поэтому узнаётся по строке ответа, а не по числу.
 *
 * Различаются два отказа. Пропущенный элемент - это источник прислал короткую
 * строку; брак - это элемент есть, но он не число или число вне того, что
 * имеет смысл для астероида. И те и другие отбрасываются поштучно и в
 * количестве: молча недополучить половину населения так же плохо, как нарисовать
 * мусор.
 *
 * Пустой ответ (без поля `data`, то есть ноль строк) - это не повод падать
 * внутри разбора: он проходит как пустой список, и вызывающий говорит своё
 * «население вернулось пустым».
 *
 * @param {readonly string[] | undefined} fields колонки ответа (`payload.fields`)
 * @param {readonly (readonly unknown[])[] | null | undefined} records строки ответа (`payload.data`)
 * @returns {{ bodies: Body[], dropped: Dropped }}
 */
export function parseBodies(fields, records) {
  const column = new Map((fields ?? []).map((name, i) => [name, i]));
  const missingColumns = REQUIRED_COLUMNS.filter((name) => !column.has(name));
  if (missingColumns.length > 0) {
    const rows = records ?? [];
    // Пустой ответ JPL опускает и `fields`, и `data`: колонок нет потому, что
    // нет самого населения, и сообщение не должно винить в этом колонки.
    const reason =
      rows.length === 0
        ? 'Строк в ответе тоже нет: похоже, население пустое.'
        : 'Без них каталог не собрать: на месте такой колонки приходит пустота, ' +
          'и она стала бы нулями в элементах орбиты.';
    throw new Error(`В ответе нет колонок: ${missingColumns.join(', ')}. ${reason}`);
  }

  /** @type {Body[]} */
  const bodies = [];
  let incomplete = 0;
  let invalid = 0;
  /** @type {string[]} */
  const samples = [];

  (records ?? []).forEach((record, i) => {
    const name = text(record, column.get('full_name'));

    const cells = {
      a: text(record, column.get('a')),
      e: text(record, column.get('e')),
      i: text(record, column.get('i')),
      om: text(record, column.get('om')),
      w: text(record, column.get('w')),
      ma: text(record, column.get('ma')),
      H: text(record, column.get('H')),
      epoch: text(record, column.get('epoch')),
    };

    const label = name || `строка ${i + 1}`;

    const absent = Object.entries(cells).filter(([, value]) => value === '');
    if (absent.length > 0) {
      incomplete += 1;
      if (samples.length < SAMPLES) samples.push(`${label}: нет ${absent.map(([n]) => n).join(', ')}`);
      return;
    }

    const value = {
      a: Number(cells.a),
      e: Number(cells.e),
      i: Number(cells.i),
      om: Number(cells.om),
      w: Number(cells.w),
      ma: Number(cells.ma),
      H: Number(cells.H),
      epoch: Number(cells.epoch),
    };

    // Дальше числа. Нарисовать можно любое конечное число, упаковать - не
    // каждое: за этими границами лежало бы другое тело, чем просили.
    const usable =
      Object.values(value).every(Number.isFinite) &&
      value.a > 0 &&
      value.a < A_MAX &&
      value.e >= 0 &&
      value.e < 1 &&
      value.i >= 0 &&
      value.i <= 180 &&
      value.epoch > JD_MIN &&
      value.epoch < JD_MAX;

    if (!usable) {
      invalid += 1;
      if (samples.length < SAMPLES) samples.push(`${label}: a=${cells.a} e=${cells.e} i=${cells.i} epoch=${cells.epoch}`);
      return;
    }

    bodies.push({ name, ...value });
  });

  return { bodies, dropped: { incomplete, invalid, total: incomplete + invalid, samples } };
}

/**
 * Приводит тела к одной эпохе и возвращает её.
 *
 * JPL отдаёт элементы почти всех тел на одну дату, но «почти» - не то слово,
 * на котором стоит строить каталог: запись с чужой эпохой встала бы в сцене не
 * туда, и заметить это было бы нечем. Эпоха берётся самая частая, а выбившиеся
 * тела доводятся до неё средним движением - третьим законом Кеплера, без масс.
 *
 * Тела меняются на месте: у каталога эпоха после этого одна на всех.
 *
 * @param {Body[]} bodies
 * @returns {{ epoch: number, shifted: number, bodies: Body[] }}
 */
export function toCommonEpoch(bodies) {
  if (bodies.length === 0) {
    throw new Error('Не осталось ни одного тела: общую эпоху брать не с чего');
  }

  const counts = new Map();
  for (const body of bodies) counts.set(body.epoch, (counts.get(body.epoch) ?? 0) + 1);
  let epoch = Number.NaN;
  let most = 0;
  for (const [value, count] of counts) {
    if (count > most) {
      most = count;
      epoch = value;
    }
  }

  let shifted = 0;
  for (const body of bodies) {
    if (body.epoch === epoch) continue;
    const meanMotion = GAUSS_DEG_PER_DAY / Math.pow(body.a, 1.5);
    body.ma = normalizeDegrees(body.ma + meanMotion * (epoch - body.epoch));
    body.epoch = epoch;
    shifted += 1;
  }

  return { epoch, shifted, bodies };
}

/**
 * Значение колонки как текст.
 *
 * `null`, `undefined`, колонка за краем короткой строки и строка из пробелов -
 * всё это пропуск, то есть пустая строка. Пробелы по краям у настоящего числа
 * при этом остаются числом: `Number(' 2.5 ')` годится.
 *
 * @param {readonly unknown[]} record
 * @param {number | undefined} at номер колонки
 */
function text(record, at) {
  if (at === undefined || at < 0 || at >= record.length) return '';
  const cell = record[at];
  if (cell === null || cell === undefined) return '';
  return String(cell).trim();
}

/** @param {number} angle */
function normalizeDegrees(angle) {
  return ((angle % 360) + 360) % 360;
}
