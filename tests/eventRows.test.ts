import { beforeAll, describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';

import { SimClock, EARLIEST_JD, LATEST_JD } from '../src/core/clock';
import { DEG, julianDayFromDate } from '../src/core/units';
import { bodyById } from '../src/data/bodies';
import {
  ONGOING_DAYS,
  coveredUntil,
  describeEvent,
  upcomingEvents,
  visibleRows,
  visibleUntil,
} from '../src/data/events';
import { setLanguage } from '../src/i18n';
import {
  geocentricLongitude,
  heliocentric,
  planetParades,
  satelliteEclipses,
  satelliteShadows,
  solarEclipses,
} from '../src/physics/events';

/**
 * События как строки списка и как готовые виды.
 *
 * Поиск отвечает на вопрос «когда», а здесь проверяется «что человек увидит,
 * если щёлкнет по строке». У парада это не пустяк: смотреть на него надо не на
 * Землю, а с Земли наружу, и если камера развёрнута не туда, список показывает
 * пустое небо, оставаясь при этом совершенно правым по датам.
 */

const jd = (iso: string) => julianDayFromDate(new Date(iso));

/** Эклиптический вектор в оси сцены - тот же перевод, что и во всей сцене. */
function toScene(v: { x: number; y: number; z: number }): Vector3 {
  return new Vector3(v.x, v.z, -v.y);
}

/**
 * Куда смотрит камера свободного вида.
 *
 * Углы разворачиваются ровно так же, как это делает `applySceneState` в
 * main.ts: порядок YXZ, взгляд вдоль −z. Повторено здесь нарочно - проверка
 * обязана ловить расхождение с тем, как сцена читает эти два числа.
 */
function forwardOf(view: { yaw: number; pitch: number }): Vector3 {
  const orientation = new Quaternion().setFromEuler(
    new Euler(view.pitch * DEG, view.yaw * DEG, 0, 'YXZ'),
  );
  return new Vector3(0, 0, -1).applyQuaternion(orientation);
}

/** Единственный парад пяти планет на ближайшее столетие: сентябрь 2040. */
function parade2040() {
  const found = planetParades(jd('2040-08-01T00:00:00Z'), jd('2040-11-01T00:00:00Z'));
  return found.find((event) => event.bodies.length === 5)!;
}

describe('парад в списке событий', () => {
  it('назван числом планет и описан настоящей дугой', () => {
    const row = describeEvent(parade2040());

    expect(row.title).toContain('Парад планет');
    expect(row.title).toContain('все пять');
    // В строке стоит та же дуга, что и мера события: девять градусов.
    expect(row.hint).toContain('в дуге 9°');
    expect(row.hint).toContain('Меркурий');
    expect(row.hint).toContain('Сатурн');
  });

  it('камера встаёт у Земли и смотрит на середину дуги', () => {
    const event = parade2040();
    const row = describeEvent(event);

    expect(row.state.view.kind).toBe('free');
    if (row.state.view.kind !== 'free') return;

    const earth = toScene(heliocentric('earth', event.jd));
    const camera = new Vector3(...row.state.view.position);

    // Рядом с Землёй, но не внутри неё: сотни тысяч километров против ста
    // пятидесяти миллионов до Солнца - на направлении это не сказывается.
    const offset = camera.distanceTo(earth);
    expect(offset).toBeGreaterThan(6378 * 2);
    expect(offset).toBeLessThan(6378 * 200);

    // Каждая из пяти планет попадает в кадр: угол до неё меньше половины поля
    // зрения. Это и есть проверка разворота - ошибка в знаке любого из двух
    // углов уводит камеру в пустое небо, а даты при этом остаются верными.
    const forward = forwardOf(row.state.view);

    for (const id of event.bodies) {
      const toPlanet = toScene(heliocentric(id, event.jd)).sub(camera).normalize();
      const degrees = Math.acos(Math.min(1, forward.dot(toPlanet))) / DEG;

      expect(degrees, id).toBeLessThan(25);
    }
  });

  it('Земля остаётся за спиной, а не заслоняет кадр', () => {
    const event = parade2040();
    const row = describeEvent(event);
    if (row.state.view.kind !== 'free') throw new Error('ожидался свободный вид');

    const earth = toScene(heliocentric('earth', event.jd));
    const camera = new Vector3(...row.state.view.position);
    const toEarth = earth.clone().sub(camera).normalize();

    expect(forwardOf(row.state.view).dot(toEarth)).toBeLessThan(0);
  });

  it('сторона неба названа по положению относительно Солнца', () => {
    const event = parade2040();
    const row = describeEvent(event);

    const sunLongitude = geocentricLongitude('sun', event.jd);
    const difference =
      ((geocentricLongitude(event.bodies[0]!, event.jd) - sunLongitude + 540) % 360) - 180;

    // Восточнее Солнца - заходит после него, значит небо вечернее.
    expect(row.hint).toContain(difference > 0 ? 'вечернего' : 'утреннего');
  });
});

describe('ближайшие события', () => {
  it('в списке от 1 января 2030 года затмение 14 ноября 2031 года подписано как полное', () => {
    // Начало окна задаёт сетку поиска. Узкое окно вокруг затмения даёт
    // немного другой момент максимума, поэтому повторяем выборку из #260.
    const rows = upcomingEvents(jd('2030-01-01T00:00:00Z'));
    // Ключ строки с #295 включает участников: у солнечного затмения это
    // Луна и Земля.
    const row = rows.find((item) => item.id === 'solar-eclipse-moon-earth-2031-11-14T21');
    expect(row?.title).toBe('Полное солнечное затмение');
  });

  // Кольцеобразное затмение 17 февраля 2026 года: момент берётся из самого
  // поиска, чтобы проверка мерила запас списка, а не точность эфемерид.
  const eclipse = solarEclipses(jd('2026-02-01T00:00:00Z'), jd('2026-03-01T00:00:00Z'))[0]!;
  const HOUR = 1 / 24;
  const eclipseIn = (rows: readonly { jd: number; id: string }[]) =>
    rows.some((row) => row.id.startsWith('solar-eclipse') && Math.abs(row.jd - eclipse.jd) < HOUR);

  it('затмение за пару часов до максимума стоит в списке', () => {
    expect(eclipseIn(upcomingEvents(eclipse.jd - 2 * HOUR, 0.1))).toBe(true);
  });

  it('идущее прямо сейчас затмение тоже стоит в списке', () => {
    expect(eclipseIn(upcomingEvents(eclipse.jd + 2 * HOUR, 0.1))).toBe(true);
  });

  it('прошедшее накануне затмение в список не попадает', () => {
    expect(eclipseIn(upcomingEvents(eclipse.jd + 1, 0.1))).toBe(false);
  });
});

/**
 * Тени быстрых спутников в начале поиска (#259).
 *
 * На двух началах окна, разнесённых на десять минут, список показывал разное
 * ближайшее затмение: часовое уточнение момента съезжало с истинного, и в
 * одном случае тень Фобоса 12 марта 2026 года пропадала вовсе, уступая место
 * 16 марта, в другом - стояла на десять минут позже. Первая строка у обоих
 * начал обязана быть одним и тем же событием.
 */
describe('тень Фобоса в начале поиска', () => {
  const starts = ['2026-03-12T00:00:00Z', '2026-03-12T00:10:00Z'];
  let windows: ReturnType<typeof visibleRows>[];
  beforeAll(() => {
    windows = starts.map((start) => {
      const from = jd(start);
      return visibleRows(upcomingEvents(from), from);
    });
  }, 60_000);

  const firstInEachWindow = (key: string) =>
    windows.map((rows) => rows.find((row) => row.key === key));

  it('штатное пятилетнее окно даёт одну и ту же тень 12 марта около 04:17', () => {
    const shadows = firstInEachWindow('satellite-shadow-phobos-mars');
    const expected = Date.parse('2026-03-12T04:17:00Z');

    for (const [i, shadow] of shadows.entries()) {
      expect(shadow, starts[i]).toBeDefined();
      // По координатам модели ось тени проходит через диск Марса в 04:17 UTC.
      expect(Math.abs(shadow!.date.getTime() - expected), starts[i]).toBeLessThan(2 * 60_000);
    }
    // И строка одна и та же: та же тень, а не соседняя через оборот.
    expect(shadows[0]!.id).toBe(shadows[1]!.id);
  });

  it('затмение самого Фобоса в тени Марса - тоже одно и то же при обоих началах', () => {
    const eclipses = firstInEachWindow('satellite-eclipse-mars-phobos');
    const expected = Date.parse('2026-03-12T00:32:00Z');

    for (const [i, eclipse] of eclipses.entries()) {
      expect(eclipse, starts[i]).toBeDefined();
      expect(Math.abs(eclipse!.date.getTime() - expected), starts[i]).toBeLessThan(2 * 60_000);
    }
    expect(Math.abs(eclipses[0]!.jd - eclipses[1]!.jd) * 24 * 60).toBeLessThan(2);
  });
});

/**
 * Окно поиска в границах диапазона дат.
 *
 * Строка списка - это ещё и предложение поставить сцену на её дату, а дата
 * сцены ограничена `EARLIEST_JD` и `LATEST_JD`. Строка за краем обещает то,
 * чего сцена сделать не может: `clock.jd` зажимает дату, камера уходит на
 * событие, а часы остаются на прежней дате - положение камеры и положение
 * планет начинают относиться к разным суткам (#227).
 */
describe('окно поиска в границах диапазона дат', () => {
  /** Год в сутках - та же мера, что в `searchWindow`. */
  const YEAR = 365.25;

  it('у последней даты в списке нет событий за пределом диапазона', () => {
    const rows = upcomingEvents(LATEST_JD, 0.1);

    expect(rows.filter((row) => row.jd > LATEST_JD).map((row) => row.date.toISOString())).toEqual(
      [],
    );
  });

  it('последние часы диапазона дают пустой список', () => {
    // До 12:00 31 декабря 2600 года окно сжимается до трёх часов, и они пусты:
    // ближайшее событие - тень Мимаса на Сатурне - наступает в 13:34, уже за
    // краем. Честный ответ здесь - «ничего не найдено», а не пять лет 2601 года.
    expect(upcomingEvents(LATEST_JD, 0.1)).toEqual([]);
  });

  it('у первой даты в списке нет событий раньше начала диапазона', () => {
    // Запас назад на ONGOING_DAYS нужен идущим событиям, но не право выходить
    // за 1600 год: 31.12.1599, 22:05 - тень Фобоса, которую сцена поставить
    // не может.
    const rows = upcomingEvents(EARLIEST_JD, 0.1);

    expect(rows.filter((row) => row.jd < EARLIEST_JD).map((row) => row.date.toISOString())).toEqual(
      [],
    );
  });

  it('каждую показанную у края строку можно открыть на её дату', () => {
    // Дата строки проходит через тот же setter, что и выбор из списка: если он
    // её изменил, строка обещала дату, которой не будет.
    const rows = upcomingEvents(LATEST_JD - 40, 0.1);
    expect(rows.length).toBeGreaterThan(0);

    const clock = new SimClock(new Date(Date.UTC(2026, 0, 1)), 1);
    for (const row of rows) {
      clock.jd = row.jd;
      expect(clock.jd, `${row.title} на ${row.date.toISOString()}`).toBe(row.jd);
    }
  });

  it('в середине диапазона окно остаётся полным', () => {
    const from = jd('2026-06-01T00:00:00Z');
    const rows = upcomingEvents(from, 0.1);
    const dates = rows.map((row) => row.jd);

    expect(rows.length).toBeGreaterThan(0);
    expect(Math.min(...dates)).toBeGreaterThanOrEqual(from - ONGOING_DAYS);
    expect(Math.max(...dates)).toBeLessThanOrEqual(from + 0.1 * YEAR);
    // И вперёд окно смотрит на годы, а не на дни: иначе список кончался бы
    // раньше, чем человек успевает его прочесть.
    expect(Math.max(...dates)).toBeGreaterThan(from + 30);
  });
});

describe('затмения у других планет в списке', () => {
  const from = jd('2026-11-27T00:00:00Z');
  const ioShadow = satelliteShadows('io', from, from + 3)[0]!;
  const phobosShadow = satelliteShadows('phobos', from, from + 3)[0]!;
  const ioEclipse = satelliteEclipses('io', from, from + 3)[0]!;

  it('названы по участникам на обоих языках', () => {
    try {
      expect(describeEvent(ioShadow).title).toBe('Тень Ио на Юпитере');
      expect(describeEvent(phobosShadow).title).toBe('Тень Фобоса на Марсе');
      expect(describeEvent(ioEclipse).title).toBe('Ио в тени Юпитера');
      expect(describeEvent(phobosShadow).hint).toContain('кольцеобразное');

      setLanguage('en');
      expect(describeEvent(ioShadow).title).toBe("Io's shadow on Jupiter");
      expect(describeEvent(ioEclipse).title).toBe("Io in Jupiter's shadow");
      expect(describeEvent(phobosShadow).hint).toContain('annular');
    } finally {
      setLanguage('ru');
    }
  });

  it('камера летит к планете, на которую легла тень, и время идёт реальное', () => {
    const row = describeEvent(ioShadow);
    expect(row.body).toBe('jupiter');
    expect(row.state.timeScale).toBeCloseTo(1 / 86_400, 12);
    expect(row.state.paused).toBe(false);

    // Наблюдателя ставит на ось тени: с его точки Солнце и Ио лежат на одном
    // луче, и тень висит ровно над головой. Камера округлена до точности
    // адреса, поэтому луч не строго совпадает, а расходится на доли градуса.
    const view = row.state.view;
    if (view.kind !== 'free') throw new Error('вид тени должен быть свободным');
    const camera = new Vector3(...view.position);
    const toIo = toScene(heliocentric('io', ioShadow.jd));
    const apartDeg = (camera.angleTo(toIo) * 180) / Math.PI;
    expect(apartDeg).toBeLessThan(0.01);
    // И стоит при этом на самой планете, а не в нескольких радиусах снаружи:
    // до центра Юпитера меньше полутора его радиусов.
    const toJupiter = toScene(heliocentric('jupiter', ioShadow.jd));
    const radius = bodyById('jupiter')!.radius;
    expect(camera.distanceTo(toJupiter)).toBeLessThan(1.5 * radius);
  });

  it('стоят своей группой, отдельно от событий земного неба', () => {
    expect(describeEvent(ioShadow).group).toBe('planets');
    expect(describeEvent(ioEclipse).group).toBe('planets');
    const earth = solarEclipses(jd('2026-08-01T00:00:00Z'), jd('2026-09-01T00:00:00Z'))[0]!;
    expect(describeEvent(earth).group).toBe('sky');
  });

  it('спутник в тени: камера у самого спутника', () => {
    expect(describeEvent(ioEclipse).body).toBe('io');
  });

  it('ключи строк различаются у двух теней в один и тот же час', () => {
    const europa = { ...ioShadow, bodies: ['europa', 'jupiter'] };
    expect(describeEvent(ioShadow).id).not.toBe(describeEvent(europa).id);
  });
});

/*
 * Ключ строки списка событий земного неба (#295).
 *
 * visibleRows оставляет из строк с одним ключом первую: так у Ио следующая
 * тень встаёт на место прошедшей без нового поиска. Значит два разных события
 * с одним ключом показываются одной строкой - второе исчезает. Час UTC пары
 * тел не различает, и тела обязаны стоять в ключе.
 */
describe('ключ строки различает события одного часа', () => {
  const at = jd('2026-02-21T05:20:00Z');

  /**
   * Два сближения разных пар, уложившиеся в один час UTC. Проверка смотрит на
   * ключи, а не на небо: взятые планеты в этот момент могли бы и не сблизиться.
   */
  const twoConjunctions = () => [
    describeEvent({ kind: 'conjunction', jd: at, bodies: ['venus', 'saturn'], value: 0.4 }),
    describeEvent({
      kind: 'conjunction',
      jd: at + 20 / 1440,
      bodies: ['jupiter', 'mars'],
      value: 0.6,
    }),
  ];

  it('у двух сближений разных пар разные id и key', () => {
    const [first, second] = twoConjunctions();

    expect(first!.id).not.toBe(second!.id);
    expect(first!.key).not.toBe(second!.key);
  });

  it('оба сближения остаются в списке, а не сливаются в одну строку', () => {
    expect(visibleRows(twoConjunctions(), at)).toHaveLength(2);
  });
});

describe('что из найденного показать сейчас', () => {
  const from = jd('2026-11-27T00:00:00Z');
  const rows = upcomingEvents(from, 0.2);
  const io = <T extends { key: string }>(list: readonly T[]) =>
    list.filter((r) => r.key === 'satellite-shadow-io-jupiter');

  it('от спутника одна строка - ближайшая', () => {
    expect(io(rows).length).toBeGreaterThan(5);
    const shown = io(visibleRows(rows, from));
    expect(shown).toHaveLength(1);
    expect(shown[0]).toBe(io(rows)[0]);
  });

  it('когда тень прошла, на её место встаёт следующая, без нового поиска', () => {
    const [first, second] = io(rows);
    const later = visibleRows(rows, first!.jd + ONGOING_DAYS + 0.01);
    expect(io(later)).toEqual([second]);
    // Земное событие, которое ещё впереди, при этом остаётся.
    expect(later.some((r) => r.group === 'sky')).toBe(true);
  });

  it('идущее событие ещё стоит в списке, кончившееся уходит', () => {
    const [first] = io(rows);
    expect(io(visibleRows(rows, first!.jd + ONGOING_DAYS - 0.01))[0]).toBe(first);
    expect(io(visibleRows(rows, first!.jd + ONGOING_DAYS + 0.01))[0]).not.toBe(first);
  });

  it('показанное устаревает, когда уходит первая из показанных строк', () => {
    const shown = visibleRows(rows, from);
    expect(visibleUntil(shown)).toBeCloseTo(Math.min(...shown.map((r) => r.jd)) + ONGOING_DAYS, 9);
  });

  it('новый поиск нужен, когда у какого-то спутника кончились найденные затмения', () => {
    const covered = coveredUntil(rows);
    // Когда уходит первая из показанных строк, найденного ещё хватает: её
    // место займёт следующая из того же поиска. Раньше всех кончаются
    // затмения Каллисто - у неё одно-два в месяц, но и их хватает больше
    // чем на месяц.
    expect(covered).toBeGreaterThan(visibleUntil(visibleRows(rows, from)));
    expect(covered).toBeGreaterThan(from + 30);
    // А после него строка какого-то спутника опустела бы.
    const keys = new Set(rows.filter((r) => r.group === 'planets').map((r) => r.key));
    const left = new Set(visibleRows(rows, covered + 0.01).filter((r) => r.group === 'planets').map((r) => r.key));
    expect(left.size).toBeLessThan(keys.size);
  });
});
