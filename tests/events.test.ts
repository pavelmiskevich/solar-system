import { beforeAll, describe, expect, it } from 'vitest';

import { dateFromJulianDay, julianDayFromDate } from '../src/core/units';
import {
  conjunctions,
  findMinima,
  findRoots,
  lunarEclipses,
  nearestChunk,
  oppositions,
  PARADE_LIMITS,
  arcSpan,
  elongationFromSun,
  geocentricLongitude,
  planetParades,
  ringMaximumOpening,
  ringOpeningToEarth,
  ringPlaneCrossings,
  SATELLITE_IDS,
  SEASON_CHUNK_DAYS,
  COVER_DAYS,
  findEvents,
  heliocentric,
  inSeason,
  satelliteEclipses,
  satelliteShadows,
  shadowAxisSurfacePoint,
  solarEclipses,
  transits,
} from '../src/physics/events';
import { scenarioById } from '../src/data/scenarios';

/**
 * Поиск астрономических событий.
 *
 * Проверять здесь надо не «нашлось ли что-нибудь», а совпадает ли найденное с
 * тем, что независимо от этого кода напечатано в справочниках. Даты ниже взяты
 * из каталога затмений NASA и таблиц противостояний; ни одна из них нигде в
 * коде не записана - все они получаются из элементов орбит.
 *
 * Точность у разных родов событий разная, и это не небрежность, а свойство
 * задачи: у затмения тень пробегает Землю за часы, и момент наибольшей фазы
 * определён остро. У пересечения плоскости колец Сатурна раскрытие меняется на
 * 0.05° в сутки, и ошибка в направлении оси Сатурна всего в сотую долю градуса
 * уводит дату на пять часов. Требовать там часа значило бы требовать от модели
 * того, чего в ней нет.
 */

const jd = (iso: string) => julianDayFromDate(new Date(iso));
const iso = (value: number) => dateFromJulianDay(value).toISOString();
/** Расхождение с справочным моментом в минутах - так его удобнее читать. */
const minutesFrom = (value: number, reference: string) =>
  Math.abs(value - jd(reference)) * 24 * 60;

describe('поиск минимумов и нулей', () => {
  it('находит минимум параболы и уточняет его до минуты', () => {
    // Вершина в 10.3: грубый перебор с шагом в сутки её не видит, уточнение
    // обязано довести до минуты. Грубее нельзя: фазу затмения решает сравнение
    // с порогом, и полчаса ошибки переводят полное затмение в частное (#295).
    const found = findMinima((x) => (x - 10.3) * (x - 10.3), 0, 20, 1);

    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]! - 10.3)).toBeLessThan(1 / 1440);
  });

  it('не выдумывает минимум там, где функция только растёт', () => {
    expect(findMinima((x) => x, 0, 20, 1)).toHaveLength(0);
  });

  it('находит оба нуля синуса на периоде', () => {
    const found = findRoots((x) => Math.sin(x), 0.1, 6.6, 0.5);

    expect(found).toHaveLength(2);
    expect(Math.abs(found[0]! - Math.PI)).toBeLessThan(1 / 24);
    expect(Math.abs(found[1]! - 2 * Math.PI)).toBeLessThan(1 / 24);
  });

  it('минимум, попавший между узлами перебора, не теряется', () => {
    // Узел в 10.0 и 11.0, вершина в 10.5 - ровно посередине. Тройка узлов её
    // всё равно обязана заметить: средний узел ниже обоих краёв.
    const found = findMinima((x) => Math.abs(x - 10.5), 0, 20, 1);

    expect(found.length).toBeGreaterThan(0);
    expect(found[0]!).toBeCloseTo(10.5, 1);
  });

  it('минимум в первом полушаге после начала не теряется', () => {
    // Вершина в 0.2 шага от начала: значение в первом узле после начала уже
    // выше, чем в самом начале, и тройка, начатая с него, вершины не видит.
    const found = findMinima((x) => Math.abs(x - 10.2), 10, 20, 1);

    expect(found).toHaveLength(1);
    expect(found[0]!).toBeCloseTo(10.2, 1);
  });

  it('минимум в последнем полушаге перед концом не теряется', () => {
    const found = findMinima((x) => Math.abs(x - 19.8), 10, 20, 1);

    expect(found).toHaveLength(1);
    expect(found[0]!).toBeCloseTo(19.8, 1);
  });

  it('минимум за краями отрезка не выдаётся', () => {
    // Начинать перебор на шаг раньше - не повод возвращать то, о чём не
    // спрашивали: вершина в 9.8 лежит до начала, в 20.2 - после конца.
    expect(findMinima((x) => Math.abs(x - 9.8), 10, 20, 1)).toHaveLength(0);
    expect(findMinima((x) => Math.abs(x - 20.2), 10, 20, 1)).toHaveLength(0);
  });

  it('минимум ровно в узле перебора не теряется', () => {
    // Вершина параболы попала точно на узел сетки: соседние узлы стоят от неё
    // на одинаковом расстоянии, и тройка обязана это увидеть.
    const found = findMinima((x) => (x - 10) ** 2, 0, 20, 1);

    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]! - 10)).toBeLessThan(1 / 24);
  });

  it('минимум ровно на правом краю отрезка не теряется', () => {
    // Край 20.0 - он же узел сетки, он же вершина. Лишний узел за краем не
    // должен превращать одно событие в два.
    const found = findMinima((x) => Math.abs(x - 20), 10, 20, 1);

    expect(found).toHaveLength(1);
    expect(found[0]!).toBeCloseTo(20, 1);
  });

  it('минимум в последнем неполном шаге не теряется', () => {
    // Правый край 1.9, а ближайший узел после него - 2.0. Без тройки, средней в
    // этом узле, вершина в 1.8 терялась целиком (задача #232).
    const found = findMinima((x) => (x - 1.8) ** 2, 0, 1.9, 1);

    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]! - 1.8)).toBeLessThan(1 / 24);
  });

  it('минимум в последнем неполном шаге находится один раз', () => {
    // Лишний узел за правым краем не должен удваивать событие: вершина в 19.6
    // лежит внутри отрезка, узел 20.0 - уже за его концом 19.8.
    const found = findMinima((x) => Math.abs(x - 19.6), 10, 19.8, 1);

    expect(found).toHaveLength(1);
    expect(found[0]!).toBeCloseTo(19.6, 1);
  });

  it('у разрыва возвращается лучшая измеренная точка, а не середина интервала', () => {
    // Отсечка видимости по элонгации - разрыв: за минуту дуга парада прыгает с
    // 44° до «никак». Уточнение стекается к такому краю, как к всякому краю
    // области допустимого, и последний интервал висит над обрывом: его середина
    // с шансом около половины попадает на худшую сторону, где значения нет
    // вовсе. Возвращать надо лучшую из точек, замеренных при сужении (#294).
    const cliff = 1.6075;
    const f = (x: number) => (x < cliff ? 50 - x * 0.3 : 360);

    const found = findMinima(f, -2, 2, 1, 0.25);

    expect(found).toHaveLength(1);
    expect(found[0]!, `значение в точке: ${f(found[0]!)}`).toBeLessThan(cliff);
  });

  it('корень ровно в узле перебора находится один раз', () => {
    // Шаг в единицу попадает ровно в ноль. Узел с нулевым значением раньше
    // пропускали - и пересечение исчезало вместе с обоими соседними шагами.
    const found = findRoots((x) => x - 1, 0, 2, 1);

    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]! - 1)).toBeLessThan(1 / 24);
  });

  it('касание нуля пересечением не считается', () => {
    // (x - 1)^2 обращается в ноль ровно в узле, но знака не меняет. Ноль в узле
    // перестал быть пропуском - и нельзя выдать за пересечение касание.
    expect(findRoots((x) => (x - 1) ** 2, 0, 2, 1)).toHaveLength(0);
  });

  it('смена знака в последнем неполном шаге не теряется', () => {
    // Узлы 0, 0.7, 1.4: до конца отрезка остаётся полшага, и без замера в самой
    // точке `to` ноль в 1.5 выпадал.
    const found = findRoots((x) => x - 1.5, 0, 1.8, 0.7);

    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]! - 1.5)).toBeLessThan(1 / 24);
  });

  it('корень ровно на краю отрезка находится', () => {
    // Ноль в 2.0 - это и правый край отрезка, и узел сетки; ноль в 0 - левый
    // край. За краем перебор теперь тоже замеряет знак: без него не отличить
    // пересечение от касания.
    const right = findRoots((x) => x - 2, 0, 2, 1);
    const left = findRoots((x) => x, 0, 2, 1);

    expect(right).toHaveLength(1);
    expect(Math.abs(right[0]! - 2)).toBeLessThan(1 / 24);
    expect(left).toHaveLength(1);
    expect(Math.abs(left[0]! - 0)).toBeLessThan(1 / 24);
  });

  it('корень за краями отрезка не выдаётся', () => {
    // Заходы за края нужны только знаку: нули в 9.8 и в 20.2 остались за
    // пределами отрезка, и о них не спрашивали.
    expect(findRoots((x) => x - 9.8, 10, 20, 1)).toHaveLength(0);
    expect(findRoots((x) => x - 20.2, 10, 20, 1)).toHaveLength(0);
  });
});

describe('событие, до которого осталось меньше шага перебора', () => {
  // Кольцеобразное затмение 17 февраля 2026 года и противостояние Марса
  // 19 февраля 2027 года. На них задача #160 и была замечена: начатый за
  // несколько часов до максимума поиск их не находил.
  const eclipse = solarEclipses(jd('2026-02-01T00:00:00Z'), jd('2026-03-01T00:00:00Z'))[0]!;
  const opposition = oppositions('mars', jd('2027-01-01T00:00:00Z'), jd('2027-04-01T00:00:00Z'))[0]!;
  const HOUR = 1 / 24;

  it('затмение находится за три часа, за час и за четверть часа', () => {
    for (const before of [3, 1, 0.25]) {
      const from = eclipse.jd - before * HOUR;
      const found = solarEclipses(from, from + 30);

      expect(found, `${before} ч`).toHaveLength(1);
      expect(Math.abs(found[0]!.jd - eclipse.jd), `${before} ч`).toBeLessThan(HOUR);
    }
  });

  it('затмение не находится, если искать с суток после него', () => {
    const from = eclipse.jd + 1;
    expect(solarEclipses(from, from + 30)).toHaveLength(0);
  });

  it('противостояние находится за шесть и за два часа', () => {
    for (const before of [6, 2]) {
      const from = opposition.jd - before * HOUR;
      const found = oppositions('mars', from, from + 60);

      expect(found, `${before} ч`).toHaveLength(1);
      expect(Math.abs(found[0]!.jd - opposition.jd), `${before} ч`).toBeLessThan(HOUR);
    }
  });

  it('затмение находится, если после максимума осталось меньше шага до конца окна', () => {
    // Зеркальный случай задачи #160 (#232): окно обрывается через час после
    // максимума. Последний узел перебора лежит до максимума, следующий - уже за
    // концом окна, и тройка вершину не видит: затмение терялось.
    const found = solarEclipses(eclipse.jd - 30.2, eclipse.jd + HOUR);

    expect(found).toHaveLength(1);
    expect(Math.abs(found[0]!.jd - eclipse.jd)).toBeLessThan(HOUR);
  });
});

describe('пересечение оси тени с поверхностью', () => {
  const caster = { x: 150_000_000, y: 0, z: 0 };

  it('при смещении оси берётся ближний к Солнцу конец хорды', () => {
    // Треугольник 3–4–5. Вычитание квадратов расстояний до Солнца
    // на такой шкале уже теряет точность.
    const center = { x: caster.x + 100, y: 3, z: 0 };
    const point = shadowAxisSurfacePoint(caster, center, 5);
    expect(point).toEqual({ x: center.x - 4, y: 0, z: 0 });
    expect(shadowAxisSurfacePoint(caster, center, 2.99)).toBeNull();
  });

  it('за планетой спутник не отбрасывает на неё тень', () => {
    const center = { x: caster.x - 100, y: 0, z: 0 };
    expect(shadowAxisSurfacePoint(caster, center, 5)).toBeNull();
  });
});

describe('солнечные затмения', () => {
  it('двенадцатого августа 2026 года, с точностью до часа', () => {
    const found = solarEclipses(jd('2026-08-01T00:00:00Z'), jd('2026-09-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    // Каталог NASA: наибольшая фаза 17:46:01 UTC, гамма 0.8977.
    expect(minutesFrom(found[0]!.jd, '2026-08-12T17:46:01Z')).toBeLessThan(60);
    expect(found[0]!.phase).toBe('total');
    expect(found[0]!.value).toBeCloseTo(0.898, 1);
  });

  it('все восемь затмений 2025-2028 годов, в порядке и с родом', () => {
    // Список полный: столько солнечных затмений за эти четыре года и было.
    // Промахнись поиск хоть одним - длина разойдётся, а лишний минимум,
    // мимо которого полутень прошла стороной, отсеется сам.
    const found = solarEclipses(jd('2025-01-01T00:00:00Z'), jd('2029-01-01T00:00:00Z'));

    expect(found.map((e) => `${iso(e.jd).slice(0, 10)} ${e.phase}`)).toEqual([
      '2025-03-29 partial',
      '2025-09-21 partial',
      '2026-02-17 annular',
      '2026-08-12 total',
      '2027-02-06 annular',
      '2027-08-02 total',
      '2028-01-26 annular',
      '2028-07-22 total',
    ]);
  });

  it('кольцеобразное отличается от полного размером Луны, а не глубиной', () => {
    const february = solarEclipses(jd('2027-01-01T00:00:00Z'), jd('2027-04-01T00:00:00Z'));
    expect(february).toHaveLength(1);
    const annular = february[0]!;
    expect(iso(annular.jd).slice(0, 10)).toBe('2027-02-06');
    const total = solarEclipses(jd('2027-07-01T00:00:00Z'), jd('2027-10-01T00:00:00Z'))[0]!;

    // Оба центральные - ось тени проходит близко к центру Земли, - и всё же
    // одно кольцеобразное, а другое полное: Луна в феврале дальше от Земли.
    expect(annular.value).toBeLessThan(1);
    expect(total.value).toBeLessThan(1);
    expect(annular.phase).toBe('annular');
    expect(total.phase).toBe('total');
  });

  it('14 ноября 2031 года наблюдатель под осью видит полное затмение', () => {
    // Из центра Земли Луна в модели чуть мельче Солнца, а с дневной стороны
    // под осью тени уже закрывает его целиком (#260).
    const found = solarEclipses(jd('2031-11-01T00:00:00Z'), jd('2031-12-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    expect(iso(found[0]!.jd).slice(0, 10)).toBe('2031-11-14');
    expect(found[0]!.value).toBeLessThan(1); // центральное: ось попала в диск
    expect(found[0]!.phase).toBe('total');
  });

  it('в частном затмении ось не касается поверхности - фаза остаётся частной', () => {
    // Двадцать девятого марта 2025 года ось тени проходит мимо земного диска
    // (гамма 1,053): центральной точки на поверхности нет, сравнивать нечего,
    // и род не пересматривается.
    const found = solarEclipses(jd('2025-03-01T00:00:00Z'), jd('2025-04-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    expect(found[0]!.value).toBeGreaterThan(1);
    expect(found[0]!.phase).toBe('partial');
  });
});

describe('лунные затмения', () => {
  it('третьего марта 2026 года Луна входит в тень целиком', () => {
    const found = lunarEclipses(jd('2026-02-15T00:00:00Z'), jd('2026-03-20T00:00:00Z'));

    expect(found).toHaveLength(1);
    // Каталог NASA: наибольшая фаза 11:33:47 UTC.
    expect(minutesFrom(found[0]!.jd, '2026-03-03T11:33:47Z')).toBeLessThan(60);
    expect(found[0]!.phase).toBe('total');
  });

  it('полутеневое затмение отделено от настоящего', () => {
    // Двадцатого февраля 2027 года Луна проходит только сквозь полутень:
    // потемнение едва заметно глазом, и называть это затмением наравне с
    // полным значило бы обмануть того, кто придёт смотреть.
    const found = lunarEclipses(jd('2027-02-01T00:00:00Z'), jd('2027-03-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    expect(found[0]!.phase).toBe('penumbral');
  });

  it('за 2026 год ровно два: полное в марте и частное в августе', () => {
    const found = lunarEclipses(jd('2026-01-01T00:00:00Z'), jd('2027-01-01T00:00:00Z'));

    expect(found.map((e) => `${iso(e.jd).slice(0, 10)} ${e.phase}`)).toEqual([
      '2026-03-03 total',
      '2026-08-28 partial',
    ]);
  });
});

describe('противостояния', () => {
  it('великое противостояние Марса 2035 года', () => {
    const found = oppositions('mars', jd('2035-01-01T00:00:00Z'), jd('2036-01-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    expect(iso(found[0]!.jd).slice(0, 7)).toBe('2035-09');
    // Великим противостояние делает не дата, а расстояние: оно приходится на
    // перигелий Марса, и до него остаётся 0.38 а.е. вместо обычных 0.6.
    expect(found[0]!.value).toBeLessThan(0.39);
    expect(found[0]!.value).toBeGreaterThan(0.37);
  });

  it('оно ближе всех соседних', () => {
    const found = oppositions('mars', jd('2030-01-01T00:00:00Z'), jd('2042-01-01T00:00:00Z'));
    const great = found.reduce((a, b) => (a.value < b.value ? a : b));

    expect(iso(great.jd).slice(0, 4)).toBe('2035');
    // Противостояния Марса повторяются раз в двадцать шесть месяцев.
    for (let i = 1; i < found.length; i++) {
      const months = ((found[i]!.jd - found[i - 1]!.jd) / 365.25) * 12;
      expect(months).toBeGreaterThan(24);
      expect(months).toBeLessThan(28);
    }
  });

  it('у внешних планет они бывают чаще раза в год, у Земли - никогда', () => {
    const year = [jd('2030-01-01T00:00:00Z'), jd('2031-01-01T00:00:00Z')] as const;

    expect(oppositions('jupiter', ...year)).toHaveLength(1);
    expect(oppositions('saturn', ...year)).toHaveLength(1);
    // Своё собственное противостояние - бессмыслица: угол всегда ноль.
    expect(oppositions('earth', ...year)).toHaveLength(0);
  });
});

describe('прохождения по диску Солнца', () => {
  it('Меркурий 13 ноября 2032 года и 7 ноября 2039-го', () => {
    const found = transits('mercury', jd('2030-01-01T00:00:00Z'), jd('2040-01-01T00:00:00Z'));

    expect(found.map((e) => iso(e.jd).slice(0, 10))).toEqual(['2032-11-13', '2039-11-07']);
  });

  it('Венера за это время по диску не проходит', () => {
    // Прохождения Венеры идут парами раз в столетие с лишним: после 2012 года
    // следующее - в 2117-м. Пустой список здесь и есть верный ответ.
    expect(transits('venus', jd('2030-01-01T00:00:00Z'), jd('2040-01-01T00:00:00Z'))).toEqual([]);
  });
});

describe('соединения', () => {
  it('великое соединение Юпитера и Сатурна 2020 года', () => {
    const found = conjunctions('jupiter', 'saturn', jd('2020-11-01T00:00:00Z'), jd('2021-02-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    expect(iso(found[0]!.jd).slice(0, 7)).toBe('2020-12');
    // Шесть угловых минут: ближе они не сходились с 1623 года.
    expect(found[0]!.value).toBeLessThan(0.2);
  });

  it('широкие сближения в список не идут', () => {
    // Пять градусов - предел, за которым сближение перестаёт читаться как
    // событие: такое на небе бывает почти всегда.
    const all = conjunctions('mars', 'saturn', jd('2030-01-01T00:00:00Z'), jd('2035-01-01T00:00:00Z'));

    for (const event of all) expect(event.value).toBeLessThan(5);
  });
});

describe('кольца Сатурна', () => {
  it('плоскость колец пересекается трижды подряд на рубеже 2038-2039 годов', () => {
    // Земля переходит с одной стороны колец на другую и обратно: у пересечений
    // это бывает тройками, потому что Земля успевает обежать Солнце, пока
    // Сатурн проходит свой узел.
    const found = ringPlaneCrossings(jd('2037-01-01T00:00:00Z'), jd('2040-01-01T00:00:00Z'));

    expect(found).toHaveLength(3);
    expect(iso(found[0]!.jd).slice(0, 7)).toBe('2038-10');
    expect(iso(found[1]!.jd).slice(0, 7)).toBe('2039-03');
    expect(iso(found[2]!.jd).slice(0, 7)).toBe('2039-07');
  });

  it('в момент пересечения раскрытие обращается в ноль и меняет знак', () => {
    const crossing = ringPlaneCrossings(jd('2038-01-01T00:00:00Z'), jd('2039-01-01T00:00:00Z'))[0]!;

    expect(Math.abs(ringOpeningToEarth(crossing.jd))).toBeLessThan(0.005);
    expect(
      Math.sign(ringOpeningToEarth(crossing.jd - 30)) *
        Math.sign(ringOpeningToEarth(crossing.jd + 30)),
    ).toBe(-1);
  });

  it('час здесь недостижим, и вот почему', () => {
    const crossing = ringPlaneCrossings(jd('2038-01-01T00:00:00Z'), jd('2039-01-01T00:00:00Z'))[0]!;
    const perDay = Math.abs(ringOpeningToEarth(crossing.jd + 0.5) - ringOpeningToEarth(crossing.jd - 0.5));

    // Раскрытие меняется на пять сотых градуса в сутки. Ось Сатурна задана
    // постоянными полюса без вековых поправок, и ошибка в сотую долю градуса
    // уводит дату на несколько часов. Проверка сторожит саму эту оценку: если
    // геометрия однажды поедет, число разойдётся, и станет видно.
    expect(perDay).toBeGreaterThan(0.04);
    expect(perDay).toBeLessThan(0.07);
    expect((0.01 / perDay) * 24).toBeGreaterThan(3);
  });

  it('пересечение колец в последнем неполном шаге окна не теряется', () => {
    // Пятилетнее окно кончается 9 мая 2054 года, а Земля переходит плоскость
    // колец 7 мая: до конца окна оставалось два дня при шаге перебора в десять
    // суток. Без замера в самой точке `to` пересечение выпадало, хотя вопрос был
    // именно о нём (задача #232).
    const from = 2469571.21484375;
    const to = 2471397.46484375;

    const found = ringPlaneCrossings(from, to);

    expect(found).toHaveLength(1);
    // Ровно та дата, которую даёт окно, продлённое на шаг, и каталожное
    // пересечение плоскости колец; лишний замер за краем не удвоил событие.
    expect(Math.abs(found[0]!.jd - 2471395.21875)).toBeLessThan(0.05);
    expect(iso(found[0]!.jd).slice(0, 10)).toBe('2054-05-07');
    expect(found[0]!.jd).toBeGreaterThan(from);
    expect(found[0]!.jd).toBeLessThan(to);
  });

  it('наибольшее раскрытие к Солнцу равно наклону оси Сатурна', () => {
    const found = ringMaximumOpening(jd('2028-01-01T00:00:00Z'), jd('2036-01-01T00:00:00Z'));

    expect(found).toHaveLength(1);
    // 26.7° - наклон оси Сатурна к плоскости его орбиты. Выше кольца к Солнцу
    // не раскрываются никогда, и совпадение этих двух чисел не совпадение.
    expect(found[0]!.value).toBeGreaterThan(26);
    expect(found[0]!.value).toBeLessThan(27.5);
    expect(iso(found[0]!.jd).slice(0, 4)).toBe('2032');
  });
});

/**
 * Парады планет.
 *
 * У «парада» нет канонического определения, поэтому оно назначено здесь и в
 * `planetParades`: k ярких планет в одной дуге геоцентрической долготы, каждая
 * дальше 15° от Солнца. Пределы дуги - 20° для трёх, 45° для четырёх, 60° для
 * пяти.
 *
 * Проверять такое определение на себе бессмысленно, поэтому главная проверка
 * здесь одна: сентябрь 2040 года. Это известное соединение всех пяти ярких
 * планет в дуге меньше десяти градусов, и оно нигде в коде не записано -
 * поиск обязан прийти к нему сам, из элементов орбит.
 */

/**
 * Срок для проверок, которые просматривают тридцать лет эфемерид.
 *
 * Утверждения вида «за тридцать лет пятёрок всего две» без тридцатилетнего
 * просмотра не проверить, а сужать отрезок нельзя: изменится само
 * утверждение. Один такой поиск занимает около трёх секунд на свободной
 * машине, а в полном прогоне, где воркеры делят процессор, доходил до девяти.
 * Умолчание vitest в пять секунд придумано не для них, и проверки падали по
 * сроку через раз, хотя по сути были верны. Тридцать секунд - втрое больше
 * худшего замера: запас на медленную машину, но зависший поиск всё равно
 * будет пойман.
 */
const THIRTY_YEARS_BUDGET_MS = 30_000;

/**
 * Просмотр тридцати лет на весь файл один: он дорог, а утверждений на нём три.
 *
 * Прогоны внутри файла идут последовательно, поэтому вторая и третья проверки
 * получают тот же список из кэша мгновенно.
 */
let thirtyYears: ReturnType<typeof planetParades> | null = null;

const paradesOverThirtyYears = () =>
  (thirtyYears ??= planetParades(jd('2020-01-01T00:00:00Z'), jd('2050-01-01T00:00:00Z')));

describe('парады планет', () => {
  it('находит редчайшее соединение пяти планет в сентябре 2040 года', () => {
    const found = planetParades(jd('2040-01-01T00:00:00Z'), jd('2041-01-01T00:00:00Z'));
    const five = found.filter((event) => event.bodies.length === 5);

    expect(five).toHaveLength(1);
    expect(iso(five[0]!.jd).slice(0, 7)).toBe('2040-09');
    // Дуга меньше десяти градусов: пять планет умещаются в кулак вытянутой руки.
    expect(five[0]!.value).toBeLessThan(10);
    expect([...five[0]!.bodies].sort()).toEqual([
      'jupiter',
      'mars',
      'mercury',
      'saturn',
      'venus',
    ]);
  });

  it('за тридцать лет пятёрок всего две, и это не недоработка поиска', () => {
    // Пять ярких планет действительно собираются редко. Число сторожит
    // пределы: расширение дуги сделает парадом то, что им не является, и
    // тогда их станет вдесятеро больше.
    const found = paradesOverThirtyYears();

    expect(found.filter((event) => event.bodies.length === 5)).toHaveLength(2);
  }, THIRTY_YEARS_BUDGET_MS);

  it('состав списка не зависит от начала окна', () => {
    // Минимум дуги стекается к краю области допустимого - к границе
    // видимости в 15° от Солнца. Таким был «пятёрка» 10 октября 2042 года:
    // дуга входила в предел только на часы, когда Меркурий выползал из
    // лучей, и её наличие в списке зависело от того, с какой минуты
    // началось окно (#295). Окна со сдвигами начала обязаны давать один и
    // тот же состав событий.
    const base = jd('2042-01-01T00:00:00Z');
    const lists = [0, 0.11, 0.37, 1.37, 2.6, 7.9].map((shift) =>
      planetParades(base + shift, base + shift + 365).map(
        (event) => `${event.bodies.length}-${Math.round((event.jd - base) * 10) / 10}`,
      ),
    );

    // Момент округлён до десятой суток: это с запасом перекрывает остаточную
    // ошибку уточнения, но различает отдельные эпизоды, стоящие неделя к
    // неделе. Пороговая пятёрка 10 октября здесь отсутствовала бы в любом
    // окне, настоящая - 4 сентября - стоит во всех.
    for (const list of lists) expect(list).toEqual(['5-246.2', '4-266']);
  }, THIRTY_YEARS_BUDGET_MS);

  it('настоящий парад не теряется, когда дуга уходит в край отрезка', () => {
    // Минимум дуги нередко лежит на краю того времени, пока парад виден:
    // планета сползает в лучи Солнца и теснит дугу до последней минуты перед
    // отсечкой в 15°. В июле 2038 года четвёрка стояла больше двух недель при
    // дуге 36° из предела 45°, но уточнённый момент попадал ровно на вечер
    // распада. Любая проверка с фиксированным запасом в обе стороны от пика
    // такой парад выбрасывает: пик стоит на самом краю (#294).
    const from = jd('2038-07-01T00:00:00Z');
    const peak = jd('2038-07-13T19:40:00Z');

    for (const shift of [0, 0.11, 0.31, 0.47, 1.37, 2.6, 7.9]) {
      const found = planetParades(from + shift, from + shift + 24);
      const four = found.filter((event) => Math.abs(event.jd - peak) < 1);

      expect(four, `сдвиг ${shift}`).toHaveLength(1);
      expect(four[0]!.bodies).toHaveLength(4);
      expect(four[0]!.value).toBeLessThan(PARADE_LIMITS[4]!);
    }
  });

  it('пороговый шум не попадает в список ни при каком начале окна', () => {
    // Пятёрка октября 2042 и четвёрка ноября 2043 существуют по 15-19 часов:
    // последняя планета стоит ровно на границе видимости (у пятёрки Венера
    // 15.0° при дуге 59.2° из 60, у четвёрки Сатурн 15.0° при 44.1° из 45).
    // Собрание на один вечер, висящее на пороге, парадом называть нечестно, а
    // раньше его наличие в списке зависело ещё и от начала окна (#294).
    const cases: Array<[string, string, number, string]> = [
      ['2042-10-01T00:00:00Z', '2042-10-10T23:37:00Z', 5, '2042'],
      ['2043-11-15T00:00:00Z', '2043-11-30T06:55:00Z', 4, '2043'],
    ];

    for (const [fromIso, peakIso, count, label] of cases) {
      const from = jd(fromIso);
      const peak = jd(peakIso);

      for (const shift of [0, 0.11, 0.31, 0.47, 1.37, 2.6, 7.9]) {
        const found = planetParades(from + shift, from + shift + 24);
        const noisy = found.filter(
          (event) => Math.abs(event.jd - peak) < 1 && event.bodies.length === count,
        );
        expect(noisy, `${label} сдвиг ${shift}`).toHaveLength(0);
      }
    }
  });

  it('окно из issue сохраняет состав при любом его начале', () => {
    // #294: на этих трёх окнах список менялся от сдвига начала на семь с
    // небольшим часов. Теперь состав обязан быть одним и тем же - и по числу
    // участников, и по моменту найденного события.
    const cases: Array<[string, number, number[]]> = [
      // Октябрь 2042: пятёрка держалась 15 часов при Венере ровно на 15.0° от
      // Солнца. Собрание на один вечер парадом называть нечестно, поэтому в
      // списке её нет ни при каком начале окна.
      ['2042-10-01T00:00:00Z', 20, []],
      // Июль 2038: четвёрка с дугой 36° из предела 45° стояла больше двух
      // недель, и именно её поиск терял при сдвиге начала.
      ['2038-07-01T00:00:00Z', 24, [4]],
      // Ноябрь 2043: четвёрка на 19 часов при Сатурне на 15.0° - тот же шум у
      // порога видимости. В списке остаётся тройка, видная и до неё.
      ['2043-11-15T00:00:00Z', 24, [3]],
    ];

    for (const [fromIso, days, expected] of cases) {
      const from = jd(fromIso);
      const base = planetParades(from, from + days);

      for (const shift of [0, 0.11, 0.31, 0.47, 1.37, 2.6, 7.9]) {
        const found = planetParades(from + shift, from + shift + days);
        const label = `${fromIso.slice(0, 10)} сдвиг ${shift}`;

        expect(found.map((event) => event.bodies.length), label).toEqual(expected);

        // И это тот же эпизод, а не другой его край: момент уточняется до
        // минуты, поэтому разброс в четырнадцать минут говорит о другом корне.
        for (let i = 0; i < found.length; i += 1) {
          const drift = Math.abs(found[i]!.jd - base[i]!.jd);
          expect(drift, `${label}, событие ${i}`).toBeLessThan(0.01);
        }
      }
    }
  });

  it('число пятёрок на пятилетнем окне не зависит от его начала', () => {
    // Третье наблюдение из #294: на окне 2040-2045 сдвиг начала на 0,31 сут
    // менял число парадов пяти планет с двух на три. Третья - октябрьский шум
    // 2042 года, настоящих пятёрок здесь ровно две. Три просмотра по пять лет
    // стоят примерно столько же, сколько один тридцатилетний, - срок тот же.
    const from = jd('2040-01-01T00:00:00Z');

    for (const shift of [0, 0.31, 0.47]) {
      const found = planetParades(from + shift, from + shift + 5 * 365.25);
      const fives = found
        .filter((event) => event.bodies.length === 5)
        .map((event) => iso(event.jd).slice(0, 7));

      expect(fives, `сдвиг ${shift}`).toEqual(['2040-09', '2042-09']);
    }
  }, THIRTY_YEARS_BUDGET_MS);

  it('тридцатилетний список не теряет парады, стоявшие несколько суток', () => {
    // Потеря, которую заметит зритель: собрание, видимое неделями, не мелькнёт
    // и не исчезнет незаметно - его просто уберут из списка. Каждое из пяти
    // стоит внутри предела больше суток, поэтому правило простоя их не
    // задевает: в списке они обязаны быть (#294).
    const expected: Array<[string, number]> = [
      ['2036-06-13', 3],
      ['2038-07-13', 4],
      ['2045-01-10', 4],
      ['2047-02-04', 4],
      ['2049-09-21', 4],
    ];

    const found = paradesOverThirtyYears();

    // Число сторожит определение: список не должен ни терять парады, ни
    // набирать их молча. Их ровно столько же, сколько было до правки: два
    // шумовых собрания у порога видимости из списка ушли, зато в нём
    // появилась тройка конца ноября 2043 года, которую четвёрка-шум раньше
    // заглушала схлопыванием.
    expect(found).toHaveLength(45);

    for (const [date, count] of expected) {
      const hit = found.filter((event) => iso(event.jd).slice(0, 10) === date);

      expect(hit, date).toHaveLength(1);
      expect(hit[0]!.bodies, date).toHaveLength(count);
    }
  }, THIRTY_YEARS_BUDGET_MS);

  it('планета вплотную к Солнцу в парад не идёт', () => {
    const found = paradesOverThirtyYears();

    for (const event of found) {
      for (const id of event.bodies) {
        // Ближе 15° к Солнцу планета тонет в заре, и собрание, которого никто
        // не увидит, парадом называть нечестно.
        expect(elongationFromSun(id, event.jd), `${id} ${iso(event.jd)}`).toBeGreaterThan(15);
      }
    }
  }, THIRTY_YEARS_BUDGET_MS);

  it('из двух наложившихся эпизодов остаётся богатейший', () => {
    // Четвёрка почти всегда содержит в себе тройку, и без схлопывания список
    // показывал бы одно и то же событие дважды подряд.
    const found = planetParades(jd('2026-09-01T00:00:00Z'), jd('2031-09-01T00:00:00Z'));

    for (let i = 1; i < found.length; i += 1) {
      const days = found[i]!.jd - found[i - 1]!.jd;
      expect(days, `${iso(found[i - 1]!.jd)} и ${iso(found[i]!.jd)}`).toBeGreaterThan(15);
    }
  });

  it('мера события - настоящая дуга, вмещающая всех участников', () => {
    const found = planetParades(jd('2026-09-01T00:00:00Z'), jd('2031-09-01T00:00:00Z'));

    expect(found.length).toBeGreaterThan(0);

    for (const event of found) {
      const longitudes = event.bodies.map((id) => geocentricLongitude(id, event.jd));
      const span = arcSpan(longitudes);

      // Пересчёт по долготам участников - тот же ответ, что в мере события.
      expect(span, iso(event.jd)).toBeCloseTo(event.value, 6);
      // И он укладывается в предел, назначенный для такого числа планет.
      expect(event.value).toBeLessThan(PARADE_LIMITS[event.bodies.length]!);
    }
  });
});

/*
 * Затмения у других планет (#69).
 *
 * Справочники дают время для земного наблюдателя, а поиск - геометрическое,
 * когда тень в самом деле лежит на облаках. Поэтому из справочного времени
 * здесь вычитается путь света от планеты до Земли.
 */
describe('затмения у других планет', () => {
  const geometric = (when: string, lightMinutes: number) => jd(when) - lightMinutes / (24 * 60);

  it('тройная тень Ио, Европы и Каллисто на Юпитере 24 января 2015 года', () => {
    // С Земли все три тени были на диске с 06:27 до 06:52 UT, свет шёл 36 минут.
    const from = geometric('2015-01-24T06:27:00Z', 36);
    const to = geometric('2015-01-24T06:52:00Z', 36);
    for (const id of ['io', 'europa', 'callisto']) {
      const [shadow] = satelliteShadows(id, from - 0.5, to + 0.5);
      expect(shadow, id).toBeDefined();
      expect(shadow!.phase, id).toBe('total');
      // Тень идёт по диску два-три часа, и максимум каждой лежит не дальше
      // этого от общего для трёх окна.
      expect(Math.abs(shadow!.jd - (from + to) / 2) * 24, id).toBeLessThan(2);
    }
  });

  it('тень Титана на Сатурне в день снимка Хаббла, 24 февраля 2009 года', () => {
    const found = satelliteShadows('titan', jd('2009-02-24T00:00:00Z'), jd('2009-02-25T00:00:00Z'));
    expect(found).toHaveLength(1);
    expect(found[0]!.bodies).toEqual(['titan', 'saturn']);
  });

  it('готовый вид «Тень Ио на Юпитере» стоит внутри найденного прохождения', () => {
    // Вид подобран по сцене руками, поиск находит тень сам. Тень идёт по
    // диску два с половиной часа, и момент вида обязан лечь в эти часы.
    const view = scenarioById('io-shadow')!.state.jd!;
    const [shadow] = satelliteShadows('io', view - 1, view + 1);
    expect(shadow).toBeDefined();
    expect(Math.abs(shadow!.jd - view) * 24).toBeLessThan(1.25);
  });

  it('Фобос мельче Солнца и даёт кольцеобразные затмения, Ганимед - полные', () => {
    const from = jd('2026-11-27T00:00:00Z');
    const phobos = satelliteShadows('phobos', from, from + 3);
    const ganymede = satelliteShadows('ganymede', from, from + 30);
    expect(phobos.length).toBeGreaterThan(0);
    expect(ganymede.length).toBeGreaterThan(0);
    expect(new Set(phobos.map((e) => e.phase))).toEqual(new Set(['annular']));
    expect(ganymede.every((e) => e.phase === 'total' || e.phase === 'partial')).toBe(true);
  });

  it('тени Титана бывают у равноденствий Сатурна и пропадают к солнцестоянию', () => {
    const year = (y: number) => satelliteShadows('titan', jd(`${y}-01-01T00:00:00Z`), jd(`${y + 1}-01-01T00:00:00Z`));
    // Равноденствия - август 2009 и май 2025, солнцестояние - май 2017.
    expect(year(2009).length).toBeGreaterThan(5);
    expect(year(2025).length).toBeGreaterThan(5);
    expect(year(2017)).toHaveLength(0);
  });

  it('у спутников Урана сезон раз в 42 года, у равноденствий 2007 и 2049 годов', () => {
    for (const id of ['titania', 'oberon']) {
      const around = (y: number) => satelliteShadows(id, jd(`${y - 2}-01-01T00:00:00Z`), jd(`${y + 2}-01-01T00:00:00Z`));
      expect(around(2007).length, id).toBeGreaterThan(0);
      expect(around(2049).length, id).toBeGreaterThan(0);
      expect(around(2028), id).toHaveLength(0);
    }
  });

  it('спутник в тени планеты: Ио гаснет каждый оборот', () => {
    const from = jd('2026-11-27T00:00:00Z');
    const found = satelliteEclipses('io', from, from + 30);
    // За месяц Ио обходит Юпитер семнадцать раз и каждый раз уходит в тень.
    expect(found.length).toBeGreaterThanOrEqual(16);
    expect(found.length).toBeLessThanOrEqual(18);
    expect(found.every((e) => e.phase === 'total')).toBe(true);
    expect(found[0]!.bodies).toEqual(['jupiter', 'io']);
  });

  /*
   * Уточнение быстрых спутниковых событий (#259).
   *
   * Ось тени Фобоса пробегает Марс со скоростью его орбитального движения,
   * и часовая гранула уточнения уводит ось на сотни км - реального события
   * как будто нет. Сверяем момент самым грубым способом, независимым от
   * findMinima: поминутным перебором расстояния до оси тени.
   */

  /** Расстояние от центра цели до оси тени, км: та же мера, что в поиске. */
  function axisDistance(caster: string, target: string, at: number): number {
    const c = heliocentric(caster, at);
    const p = heliocentric(target, at);
    const axisLength = Math.hypot(c.x, c.y, c.z);
    if (axisLength === 0) return Infinity;
    const along = ((p.x - c.x) * c.x + (p.y - c.y) * c.y + (p.z - c.z) * c.z) / axisLength;
    if (along <= 0) return Infinity;
    return Math.hypot(
      p.x - c.x - (along * c.x) / axisLength,
      p.y - c.y - (along * c.y) / axisLength,
      p.z - c.z - (along * c.z) / axisLength,
    );
  }

  /** Момент минимума с разрешением в минуту: грубый перебор без всякой хитрости. */
  function minuteMinimum(f: (jd: number) => number, from: number, to: number): number {
    let best = from;
    for (let t = from; t <= to; t += 1 / 1440) {
      if (f(t) < f(best)) best = t;
    }
    return best;
  }

  it('тень Фобоса не теряется при сдвиге сетки на десять минут и стоит на перебранной минуте', () => {
    const truth = minuteMinimum(
      (t) => axisDistance('phobos', 'mars', t),
      jd('2026-03-12T03:00:00Z'),
      jd('2026-03-12T05:30:00Z'),
    );

    // Те же две фазы сетки, что разошлись в #259: сдвиг начала поиска на
    // десять минут вместе с запасом назад на идущие события.
    for (const shift of [0, 10 / (24 * 60)]) {
      const from = jd('2026-03-12T00:00:00Z') - 3 / 24 + shift;
      const found = satelliteShadows('phobos', from, from + SEASON_CHUNK_DAYS);
      // Тени Фобоса идут раз в оборот (7,7 ч), так что в получасовой окрестности
      // перебранного минимума событие может быть только одно.
      const near = found.filter((e) => Math.abs(e.jd - truth) < 0.5 / 24);

      // Уточнение обязано привести к той же минуте, что даёт поминутный
      // перебор; расхождение - половина гранулы уточнения плюс шаг перебора.
      expect(near, `сдвиг ${shift * 24 * 60} мин`).toHaveLength(1);
      expect(near[0]!.phase).toBe('annular');
      expect(minutesFrom(near[0]!.jd, iso(truth)), `сдвиг ${shift * 24 * 60} мин`).toBeLessThan(3);
    }
  });

  it('Фобос в тени Марса: уточнённый момент совпадает с поминутным перебором', () => {
    const from = jd('2026-03-12T00:00:00Z');
    const found = satelliteEclipses('phobos', from, from + 2);

    expect(found.length).toBeGreaterThan(0);
    for (const event of found) {
      // Полпериода Фобоса - 3,8 ч, окно в 0,05 сут не задевает соседний минимум.
      const truth = minuteMinimum(
        (t) => axisDistance('mars', 'phobos', t),
        event.jd - 0.05,
        event.jd + 0.05,
      );
      expect(minutesFrom(event.jd, iso(truth)), iso(event.jd)).toBeLessThan(3);
    }
  });

  it('отсев по сезону не теряет ни одного события', () => {
    // У каждого спутника окно на краях его сезона: там отсев ближе всего к
    // ошибке. Перебирать все спутники во всех окнах слишком долго: Фобос
    // один даёт тысячи событий за несколько лет.
    const windows: [string, string, string[]][] = [
      ['1985-01-01', '1991-01-01', ['charon']],
      ['1950-01-01', '1960-01-01', ['triton']],
      ['2006-01-01', '2010-06-01', ['titania', 'oberon', 'titan']],
      ['2024-01-01', '2027-01-01', ['titan', 'mimas', 'enceladus']],
      ['2026-06-01', '2028-06-01', ['callisto']],
      ['2026-11-01', '2027-01-01', ['io', 'europa', 'ganymede']],
      ['2027-06-01', '2028-06-01', ['phobos', 'deimos']],
    ];
    // Ни один спутник не забыт.
    expect(new Set(windows.flatMap(([, , ids]) => ids))).toEqual(new Set(SATELLITE_IDS));

    for (const [a, b, ids] of windows) {
      for (const id of ids) {
        for (const search of [satelliteShadows, satelliteEclipses]) {
          for (const event of search(id, jd(`${a}T00:00:00Z`), jd(`${b}T00:00:00Z`))) {
            // Событие может оказаться в любом месте куска перебора.
            for (const shift of [0, 0.25, 0.5, 0.75, 1]) {
              const start = event.jd - shift * SEASON_CHUNK_DAYS;
              expect(inSeason(id, start, start + SEASON_CHUNK_DAYS), `${id} ${iso(event.jd)}`).toBe(true);
            }
          }
        }
      }
    }
  });

  it('вне сезона отсев действительно отсеивает', () => {
    expect(inSeason('titan', jd('2017-05-01T00:00:00Z'), jd('2017-05-31T00:00:00Z'))).toBe(false);
    expect(inSeason('titania', jd('2028-01-01T00:00:00Z'), jd('2028-01-31T00:00:00Z'))).toBe(false);
  });

  it('в общий список от каждого спутника идут два месяца событий, а не пять лет', () => {
    const from = jd('2026-11-27T00:00:00Z');
    const events = findEvents(from, from + 5 * 365.25).filter((e) => e.kind.startsWith('satellite-'));
    const byKey = new Map<string, number[]>();
    for (const e of events) {
      const key = `${e.kind} ${e.bodies.join(' ')}`;
      byKey.set(key, [...(byKey.get(key) ?? []), e.jd]);
    }
    // Все события одного спутника и рода - в пределах запаса от первого: Ио
    // за пять лет дала бы тысячу строк.
    for (const [key, moments] of byKey) {
      expect(Math.max(...moments) - Math.min(...moments), key).toBeLessThanOrEqual(COVER_DAYS + SEASON_CHUNK_DAYS);
    }
    // Галилеевы спутники - все четыре, и оба рода у каждого.
    for (const id of ['io', 'europa', 'ganymede', 'callisto']) {
      expect([...byKey.keys()], id).toContain(`satellite-shadow ${id} jupiter`);
      expect([...byKey.keys()], id).toContain(`satellite-eclipse jupiter ${id}`);
    }
    // Луна считается своими родами, солнечным и лунным затмением.
    expect(events.some((e) => e.bodies.includes('moon'))).toBe(false);
  });
});

/*
 * Стык 30-суточных кусков поиска (#295).
 *
 * nearestChunk ищет события каждого спутника независимо в кусках по
 * SEASON_CHUNK_DAYS, а 30 суток не делятся на шаг перебора спутника: у
 * соседних кусков разная фаза сетки. Уточнённый момент минимума известен с
 * ошибкой до половины ширины интервала уточнения, и тень у самого стыка
 * первый кусок относит за правый край, а второй - за левый: её нет ни там ни
 * там. Если же обе оценки попадают в свои отрезки, в списке стоят две строки
 * одной тени, уточнённые на минуты друг от друга.
 */
describe('стык 30-суточных кусков', () => {
  const HOUR = 1 / 24;

  /** Тени спутника, найденные так же, как их ищет findEvents: кусками. */
  const chunked = (id: string, from: number, to: number) =>
    nearestChunk((a, b) => satelliteShadows(id, a, b), from, to, () => true)
      .filter((e) => e.bodies[0] === id)
      .sort((x, y) => x.jd - y.jd);

  /**
   * Границу первого куска ставим ровно на момент истинного максимума: худший
   * случай стыка и тот самый, что назван в #295.
   */
  let seams: { id: string; at: number; found: ReturnType<typeof chunked> }[] = [];

  beforeAll(() => {
    for (const id of ['io', 'europa', 'callisto', 'phobos']) {
      const probe = satelliteShadows(id, jd('2026-03-01T00:00:00Z'), jd('2026-03-20T00:00:00Z'));
      for (const event of probe.slice(0, 6)) {
        const from = event.jd - SEASON_CHUNK_DAYS;
        seams.push({ id, at: event.jd, found: chunked(id, from, from + COVER_DAYS - 5) });
      }
    }
    expect(seams.length).toBeGreaterThan(0);
  }, 120_000);

  it('тень на границе куска не теряется', () => {
    for (const { id, at, found } of seams) {
      expect(found.some((e) => Math.abs(e.jd - at) < 2 / 24), `${id} ${iso(at)}`).toBe(true);
    }
  });

  it('тень на границе куска не стоит в списке дважды', () => {
    for (const { id, at, found } of seams) {
      for (let i = 1; i < found.length; i++) {
        // Соседние тени одного спутника разделены часами. Ближе часа - это одна
        // и та же тень, которую два куска уточнили по-разному.
        expect(found[i]!.jd - found[i - 1]!.jd, `${id} у ${iso(at)}`).toBeGreaterThan(HOUR);
      }
    }
  });

  it('общий поиск находит тень на стыке и не дублирует её', () => {
    // Даты из #295 и дата того же дефекта на текущем коде: у Европы граница
    // первого куска приходится ровно на тень 6 марта 2026 года.
    for (const [id, start, at] of [
      ['io', '2026-08-03T00:50:35.125Z', '2026-09-02T00:55:11Z'],
      ['europa', '2026-02-04T01:51:07.077Z', '2026-03-06T01:51:07Z'],
    ] as [string, string, string][]) {
      const from = jd(start);
      const near = (e: { jd: number }) => Math.abs(e.jd - jd(at)) < 2 / 24;
      const found = findEvents(from, from + 180).filter(
        (e) => e.kind === 'satellite-shadow' && e.bodies[0] === id,
      );

      // Без кусков тень находится всегда - только от кусков и зависит, найдётся
      // ли она в общем поиске.
      expect(satelliteShadows(id, from, from + 180).some(near), `${id} без кусков`).toBe(true);
      expect(found.some(near), `${id} в общем поиске`).toBe(true);
    }

    for (const [id, start] of [
      ['io', '2026-08-03T00:50:35.125Z'],
      ['europa', '2026-08-04T07:45:39.463Z'],
      ['europa', '2026-02-04T01:51:07.077Z'],
    ] as [string, string][]) {
      const from = jd(start);
      const found = findEvents(from, from + 180)
        .filter((e) => e.kind === 'satellite-shadow' && e.bodies[0] === id)
        .sort((x, y) => x.jd - y.jd);

      expect(found.length, id).toBeGreaterThan(0);
      for (let i = 1; i < found.length; i++) {
        expect(found[i]!.jd - found[i - 1]!.jd, `${id} ${iso(found[i]!.jd)}`).toBeGreaterThan(HOUR);
      }
    }
  });
});

/*
 * Одна и та же фаза при любом начале окна (#295).
 *
 * Фазу затмения решает сравнение расстояния до оси тени с порогом, и у
 * перечисленных ниже затмений порог стоит в сотых долях от этого расстояния.
 * Ошибка уточнения в полчаса уносит тень на сотни-тысячи км - и реальное
 * полное или кольцеобразное затмение становится частным. Момент обязан
 * сходиться к одному значению, как бы ни началось окно.
 */
describe('фаза не зависит от начала окна', () => {
  /** Начало окна сдвигают на доли суток: ровно так же сдвигает его сцена. */
  const shifts = [0, 0.11, 0.37, 1.37];

  function expectSameAnswer(
    name: string,
    expected: string,
    search: (from: number, to: number) => { phase?: string; jd: number }[],
    at: number,
    within: number,
  ) {
    const moments: number[] = [];

    for (const shift of shifts) {
      const from = at - 3 + shift;
      const near = search(from, from + 10).filter((e) => Math.abs(e.jd - at) < within);
      const label = `${name} при начале окна со сдвигом ${shift} сут`;

      expect(near, label).toHaveLength(1);
      expect(near[0]!.phase, label).toBe(expected);
      moments.push(near[0]!.jd);
    }

    // Одно событие - один момент. Минута здесь не придумана: именно она
    // разделяет в этих затмениях две фазы.
    expect((Math.max(...moments) - Math.min(...moments)) * 24 * 60, name).toBeLessThan(1);
  }

  it('лунное затмение 26 мая 2021 года - полное при любом начале окна', () => {
    expectSameAnswer('лунное 2021-05-26', 'total', (a, b) => lunarEclipses(a, b), jd('2021-05-26T11:13:00Z'), 2);
  });

  it('солнечное затмение 31 мая 2003 года - кольцеобразное', () => {
    expectSameAnswer('солнечное 2003-05-31', 'annular', (a, b) => solarEclipses(a, b), jd('2003-05-31T04:00:00Z'), 2);
  });

  it('солнечное затмение 28 февраля 2044 года - кольцеобразное', () => {
    expectSameAnswer('солнечное 2044-02-28', 'annular', (a, b) => solarEclipses(a, b), jd('2044-02-28T20:13:00Z'), 2);
  });

  it('тень Деймоса 25 августа 2026 года - кольцеобразная, а не частная', () => {
    expectSameAnswer(
      'тень Деймоса 2026-08-25',
      'annular',
      (a, b) => satelliteShadows('deimos', a, b),
      jd('2026-08-25T00:30:00Z'),
      0.2,
    );
  });
});
