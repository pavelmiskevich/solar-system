import { describe, expect, it } from 'vitest';

import {
  MAX_ECCENTRICITY_BYTE,
  REQUIRED_COLUMNS,
  eccentricityToByte,
  parseBodies,
  toCommonEpoch,
} from '../scripts/asteroid-catalog.mjs';

/**
 * Разбор ответа базы малых тел.
 *
 * Ответ подставной: настоящий вызов требует сети, а проверяется здесь то, что
 * раньше портило каталог, - как разбор ведёт себя с неполной или мусорной
 * строкой. Сценарий взят из разбора ошибки: API штатно отдаёт строки, где
 * обязательного элемента нет совсем, и такой ответ раньше превращался в каталог
 * тел с нулевой полуосью на нулевой же эпохе.
 */

/** Колонки, которые скрипт просит у API. */
const FIELDS = [...REQUIRED_COLUMNS];

/** Одна правильная запись: (12345) Пример, a = 2.5, e = 0.4. */
const GOOD = ['(12345) Пример', '2.5', '0.4', '12', '90', '20', '40', '22.1', '2460400.5'];

/** Запись, у которой отдельных значений нет: `null`, `''`, `'   '` или `undefined`. */
function gaps(overrides: Record<number, unknown>): unknown[] {
  return GOOD.map((value, i) => (i in overrides ? overrides[i] : value));
}

/** Разбор без проверки отказов: только тела. */
function parse(...records: unknown[][]) {
  return parseBodies(FIELDS, records).bodies;
}

describe('разбор каталога малых тел', () => {
  it('читает правильные строки', () => {
    const bodies = parse(GOOD, ['(6789) Другой', '3.1', '0.15', '4', '200', '30', '300', '14.2', '2460400.5']);

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual({
      name: '(12345) Пример',
      a: 2.5,
      e: 0.4,
      i: 12,
      om: 90,
      w: 20,
      ma: 40,
      H: 22.1,
      epoch: 2460400.5,
    });
    expect(bodies[1]).toMatchObject({ name: '(6789) Другой', a: 3.1 });
  });

  it('принимает числа с пробелами по краям', () => {
    const { bodies, dropped } = parseBodies(FIELDS, [
      ['(1) Церера', ' 2.7675 ', '0.076 ', ' 10.59', '80.3', ' 73.6', '95.99 ', ' 3.34', '2459200.5 '],
    ]);

    expect(dropped.total).toBe(0);
    expect(bodies[0]).toMatchObject({ a: 2.7675, e: 0.076, i: 10.59, H: 3.34, epoch: 2459200.5 });
  });

  it('не требует имени: его в каталоге нет', () => {
    const { bodies, dropped } = parseBodies(FIELDS, [gaps({ 0: null })]);

    expect(dropped.total).toBe(0);
    expect(bodies[0]).toMatchObject({ a: 2.5, name: '' });
  });

  it('отбрасывает строку с пропущенным элементом, а не ставит ему ноль', () => {
    // Строка из разбора ошибки: excent и epoch отсутствуют.
    const { bodies, dropped } = parseBodies(FIELDS, [
      ['incomplete', '2.5', null, '4', '90', '20', '40', '12', null],
    ]);

    expect(bodies).toEqual([]);
    expect(dropped.incomplete).toBe(1);
  });

  it('считает пропуском и отсутствие колонки, и пустоту, и пробел', () => {
    for (const gap of [undefined, null, '', '   ']) {
      const { bodies, dropped } = parseBodies(FIELDS, [gaps({ 3: gap })]);
      expect(bodies).toEqual([]);
      expect(dropped.incomplete).toBe(1);
    }
  });

  it('короткая строка без хвостовых колонок - неполная', () => {
    const { bodies, dropped } = parseBodies(FIELDS, [GOOD.slice(0, 6)]);

    expect(bodies).toEqual([]);
    expect(dropped.incomplete).toBe(1);
  });

  it('отбрасывает мусор вместо числа', () => {
    const { bodies, dropped } = parseBodies(FIELDS, [
      gaps({ 1: 'нет' }),
      gaps({ 2: 'NaN' }),
      gaps({ 4: 'Infinity' }),
    ]);

    expect(bodies).toEqual([]);
    expect(dropped.incomplete).toBe(0);
    expect(dropped.invalid).toBe(3);
  });

  it('отбрасывает элементы, которые нечего упаковать', () => {
    // полуось вне диапазона упаковки, отрицательный или единичный
    // эксцентриситет, наклонение вне 0…180° - всё это другое тело, чем просили.
    const bad = [
      gaps({ 1: '0' }),
      gaps({ 1: '6' }),
      gaps({ 1: '-2.5' }),
      gaps({ 2: '1' }),
      gaps({ 2: '-0.1' }),
      gaps({ 3: '200' }),
      gaps({ 3: '-1' }),
    ];
    const { bodies, dropped } = parseBodies(FIELDS, bad);

    expect(bodies).toEqual([]);
    expect(dropped.invalid).toBe(bad.length);
  });

  it('не путает пропуск и брак', () => {
    const { dropped } = parseBodies(FIELDS, [
      GOOD,
      gaps({ 8: null }),
      gaps({ 1: 'нет' }),
      gaps({ 1: '9' }),
    ]);

    expect(dropped).toMatchObject({ incomplete: 1, invalid: 2, total: 3 });
  });

  it('называет колонки, которых в ответе нет', () => {
    const fields = FIELDS.filter((name) => name !== 'e' && name !== 'epoch');

    expect(() => parseBodies(fields, [GOOD])).toThrow(/\be\b/);
    expect(() => parseBodies(fields, [GOOD])).toThrow(/epoch/);
  });

  it('не жалуется на лишние колонки', () => {
    const { bodies, dropped } = parseBodies([...FIELDS, 'remarks'], [[...GOOD, '']]);

    expect(dropped.total).toBe(0);
    expect(bodies).toHaveLength(1);
  });

  it('называет первые отброшенные записи', () => {
    const { dropped } = parseBodies(FIELDS, [gaps({ 1: '0' }), gaps({ 8: null })]);

    expect(dropped.samples).toHaveLength(2);
    expect(dropped.samples.join(' ')).toContain('12345');
  });
});

describe('приведение к общей эпохе', () => {
  it('выбирает самую частую эпоху', () => {
    const { epoch, shifted } = toCommonEpoch(
      parse(gaps({ 8: '2460400.5' }), gaps({ 8: '2460400.5' }), gaps({ 8: '2460500.5' })),
    );

    expect(epoch).toBe(2460400.5);
    expect(shifted).toBe(1);
  });

  it('переносит чужую эпоху средним движением', () => {
    // a = 1 а.е. → гауссово среднее движение 0.9856076686°/сут; на десять
    // суток вперёд средняя аномалия обязана вырасти на 9.856°.
    const { epoch, shifted, bodies } = toCommonEpoch(
      parse(gaps({ 1: '1', 6: '0', 8: '2460390.5' }), gaps({ 1: '1', 6: '0' }), gaps({ 1: '1', 6: '0' })),
    );

    expect([epoch, shifted]).toEqual([2460400.5, 1]);
    expect(bodies[0]).toMatchObject({ epoch: 2460400.5 });
    expect(bodies[0]!.ma).toBeCloseTo(9.856076686, 6);
  });

  it('держит среднюю аномалию в круге', () => {
    const { bodies } = toCommonEpoch(
      parse(gaps({ 1: '1', 6: '359', 8: '2460390.5' }), gaps({ 1: '1', 6: '0' }), gaps({ 1: '1', 6: '0' })),
    );

    expect(bodies[0]!.ma).toBeGreaterThanOrEqual(0);
    expect(bodies[0]!.ma).toBeLessThan(360);
    expect(bodies[0]!.ma).toBeCloseTo(8.856076686, 6);
  });

  it('не выдумывает эпоху, когда тел нет', () => {
    expect(() => toCommonEpoch([])).toThrow();
  });
});

describe('пустой ответ и предел упаковки', () => {
  it('ответ без поля data - это ноль тел, а не падение внутри разбора', () => {
    // Так выглядит население, по которому JPL вернул 0 строк: поля `data` нет.
    const { bodies, dropped } = parseBodies(FIELDS, null);

    expect(bodies).toEqual([]);
    expect(dropped.total).toBe(0);
  });

  it('ответ без колонок называет их, а не падает на строках', () => {
    expect(() => parseBodies(undefined, [])).toThrow(/В ответе нет колонок/);
  });

  it('пустой ответ без колонок говорит о пустом населении, а не только о колонках', () => {
    // JPL опускает и `fields`, и `data`, когда строк ноль: колонок нет потому,
    // что нет населения, и сообщение должно называть эту причину.
    expect(() => parseBodies(undefined, [])).toThrow(/население пустое/);
  });

  it('эксцентриситет не квантуется в 255: это ровно 1.0 и деление на ноль', () => {
    // Байт 255 при разборе даёт e = 1, а при M = 0 - деление на ноль в solveKepler.
    // Так квантовало раньше: 0.99804 * 255 = 254.5, Math.round даёт 255.
    expect(Math.round(0.99804 * 255)).toBe(255);
    expect(eccentricityToByte(0.99804)).toBe(MAX_ECCENTRICITY_BYTE);
    expect(eccentricityToByte(1)).toBe(MAX_ECCENTRICITY_BYTE);
    expect(eccentricityToByte(0)).toBe(0);
    expect(MAX_ECCENTRICITY_BYTE / 255).toBeLessThan(1);
  });
});
