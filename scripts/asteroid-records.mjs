// @ts-check

/**
 * Разбор строк ответа базы малых тел JPL.
 *
 * Отдельно от scripts/fetch-asteroids.mjs, который тянет и пишет: здесь нет
 * ни сети, ни файлов, только JSON ответа на входе и массив тел на выходе.
 * Поэтому разбор проверяется юнит-тестом на подставном ответе, а запись
 * случается только тогда, когда собраны все населения.
 */

/** Кванты упаковки - см. комментарий в src/data/asteroids.ts. */
export const A_MAX = 6;

/**
 * Разобранное тело: элементы орбиты после проверки и преобразования.
 *
 * @typedef {object} AsteroidBody
 * @property {string} name полное имя тела
 * @property {number} a большая полуось, а.е.
 * @property {number} e эксцентриситет
 * @property {number} i наклонение, град
 * @property {number} om долгота узла, град
 * @property {number} w аргумент перигелия, град
 * @property {number} ma средняя аномалия, град
 * @property {number} H абсолютная величина
 * @property {number} epoch эпоха элементов, юлианский день
 */

/**
 * Пропуск обязательного элемента: поля нет, оно null или в нём пустота.
 *
 * Проверять надо до Number(...): Number(null), Number('') и Number('   ')
 * дают ровно 0 и проходят проверку на конечномость, так что пропуск молча
 * притворяется осмысленным нулем - круговой орбитой или юлианским днем 0.
 * Настоящий же 0 (числом или строкой "0") пропуском не считается.
 *
 * @param {unknown} value
 */
function isMissing(value) {
  if (value === undefined || value === null) return true;
  return typeof value === 'string' && value.trim() === '';
}

/** Элементы, без которых запись не разобрать. */
const REQUIRED_ELEMENTS = ['a', 'e', 'i', 'om', 'w', 'ma', 'H', 'epoch'];

/**
 * Разобрать ответ по одному населению: поля годных тел, отсортированные по H.
 *
 * Запись без обязательного элемента отбрасывается, а пустая группа - ошибка:
 * неполный каталог хуже отсутствия каталога.
 *
 * @param {{ fields: string[], data: unknown[][] }} payload JSON ответа ssdb_query
 * @param {string} title название населения, для сообщения об ошибке
 * @returns {AsteroidBody[]}
 */
export function parsePopulation(payload, title) {
  const index = Object.fromEntries(payload.fields.map((name, i) => [name, i]));

  /** @type {AsteroidBody[]} */
  const rows = [];
  for (const record of payload.data) {
    // Запись без какого-нибудь элемента нарисовать нельзя, а молча поставить
    // ноль значит положить тело в центр Солнца.
    if (REQUIRED_ELEMENTS.some((name) => isMissing(record[index[name]]))) continue;

    const body = {
      name: record[index.full_name],
      a: Number(record[index.a]),
      e: Number(record[index.e]),
      i: Number(record[index.i]),
      om: Number(record[index.om]),
      w: Number(record[index.w]),
      ma: Number(record[index.ma]),
      H: Number(record[index.H]),
      epoch: Number(record[index.epoch]),
    };

    // Здесь остаются бракованные значения полей: «abc» или «1e999».
    const complete = [body.a, body.e, body.i, body.om, body.w, body.ma, body.H, body.epoch];
    if (!complete.every(Number.isFinite)) continue;
    if (body.a <= 0 || body.a >= A_MAX || body.e >= 1) continue;

    rows.push(body);
  }

  if (rows.length === 0) throw new Error(`Население «${title}» вернулось пустым`);

  // Порядок по размеру: первыми в группе идут самые крупные тела, и глазами
  // проверять сгенерированное проще - в голове списка знакомые имена.
  rows.sort((a, b) => a.H - b.H);
  return rows;
}
