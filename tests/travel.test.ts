import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';

import { FlightControls } from '../src/camera/flight';
import {
  TravelController,
  easeInOut,
  interpolateDistance,
  slerpDirection,
  travelDuration,
} from '../src/camera/travel';
import { pickBody, type PickCandidate } from '../src/ui/picking';
import { AU } from '../src/core/units';

const DEG = Math.PI / 180;

describe('travelDuration', () => {
  it('короткий прыжок укладывается в нижнюю границу', () => {
    // От Земли к Луне: сближение всего в два порядка.
    expect(travelDuration(384400, 5900)).toBeGreaterThanOrEqual(2.5);
    expect(travelDuration(384400, 5900)).toBeLessThan(4);
  });

  it('бросок через всю систему длиннее, но не в тысячу раз', () => {
    const short = travelDuration(384400, 5900);
    const long = travelDuration(28 * AU, 87000);

    expect(long).toBeGreaterThan(short);
    expect(long).toBeLessThanOrEqual(7);
  });

  it('длительность ограничена сверху даже при абсурдном сближении', () => {
    expect(travelDuration(1e13, 1)).toBeLessThanOrEqual(7);
  });

  it('перелёт «на месте» не даёт отрицательной длительности', () => {
    expect(travelDuration(1000, 100000)).toBeGreaterThanOrEqual(2.5);
  });
});

describe('interpolateDistance', () => {
  it('концы отрезка воспроизводятся точно', () => {
    expect(interpolateDistance(1e9, 1e5, 0)).toBeCloseTo(1e9, 0);
    expect(interpolateDistance(1e9, 1e5, 1)).toBeCloseTo(1e5, 0);
  });

  it('середина пути - среднее геометрическое, а не арифметическое', () => {
    // Ровно в этом смысл: тело растёт на экране равномерно, а не рывком в конце.
    expect(interpolateDistance(1e8, 1e4, 0.5)).toBeCloseTo(1e6, 0);
  });

  it('за пределами отрезка значение не убегает', () => {
    expect(interpolateDistance(1e8, 1e4, 2)).toBeCloseTo(1e4, 0);
    expect(interpolateDistance(1e8, 1e4, -1)).toBeCloseTo(1e8, 0);
  });
});

describe('easeInOut', () => {
  it('начинается и заканчивается с нулевой скоростью', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    // Производная на концах: приращение у края много меньше, чем в середине.
    const atStart = easeInOut(0.02) - easeInOut(0);
    const atMiddle = easeInOut(0.52) - easeInOut(0.5);
    expect(atStart).toBeLessThan(atMiddle / 5);
  });

  it('монотонна и зажата в отрезок', () => {
    let previous = -1;
    for (let t = -0.5; t <= 1.5; t += 0.05) {
      const value = easeInOut(t);
      expect(value).toBeGreaterThanOrEqual(previous - 1e-9);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      previous = value;
    }
  });
});

describe('slerpDirection', () => {
  it('концы дуги воспроизводятся', () => {
    const from = new Vector3(1, 0, 0);
    const to = new Vector3(0, 1, 0);

    expect(slerpDirection(from, to, 0).angleTo(from)).toBeCloseTo(0, 9);
    expect(slerpDirection(from, to, 1).angleTo(to)).toBeCloseTo(0, 9);
  });

  it('середина дуги равноудалена от концов', () => {
    const from = new Vector3(1, 0, 0);
    const to = new Vector3(0, 0, 1);
    const middle = slerpDirection(from, to, 0.5);

    expect(middle.angleTo(from)).toBeCloseTo(middle.angleTo(to), 9);
    expect(middle.angleTo(from)).toBeCloseTo(Math.PI / 4, 9);
  });

  it('длина сохраняется - иначе камера проваливалась бы внутрь планеты', () => {
    const from = new Vector3(1, 0, 0);
    const to = new Vector3(-1, 0.02, 0).normalize();

    for (let t = 0; t <= 1; t += 0.1) {
      expect(slerpDirection(from, to, t).length()).toBeCloseTo(1, 9);
    }
  });

  it('противоположные направления обходятся по дуге, а не через ноль', () => {
    const from = new Vector3(1, 0, 0);
    const to = new Vector3(-1, 0, 0);
    const middle = slerpDirection(from, to, 0.5);

    expect(middle.length()).toBeCloseTo(1, 9);
    expect(Math.abs(middle.dot(from))).toBeLessThan(1e-6);
  });

  /**
   * Почти противоположные направления (#258).
   *
   * Для скалярного произведения ниже -0,9995 поворот брался ровно на π·t вокруг
   * любой перпендикулярной оси, значит на t = 1 выходило `-from`. Когда угол не
   * 180°, а 179°, камера приходила на целый градус мимо заданного вида - 334 км
   * на трёх радиусах Земли - и оставалась там после конца перелёта.
   */
  it('прибытие точное при 178°, 179°, 179.9°, 180° и 180.000001°', () => {
    // 178° - обычная ветка (dot = -0.99939), 179° и выше - прежняя ветка π·t;
    // 180.000001° - уже за точным 180°, обычная ветка с отсечкой скалярного
    // произведения от -1, плоскость при этом всё ещё определена.
    for (const deg of [178, 179, 179.9, 179.999999, 180, 180.000001]) {
      const from = new Vector3(1, 0, 0);
      const to = new Vector3(Math.cos(deg * DEG), Math.sin(deg * DEG), 0);

      expect(slerpDirection(from, to, 1).angleTo(to), `${deg}°`).toBeLessThan(1e-9);
    }
  });

  it('учитывается фактическая плоскость, а не любая перпендикулярная ось', () => {
    // Векторы не лежат в одной координатной плоскости, и произвольная ось
    // уводила середину дуги в сторону. Для равных по длине векторов середина
    // дуги - нормированная сумма: она лежит в их плоскости и равноудалена от
    // концов, и ни та, ни другая проверка из формулы поворота не следует.
    const from = new Vector3(1, 0, 0);
    const to = new Vector3(-1, 0.01, 0.02).normalize();
    const middle = slerpDirection(from, to, 0.5);

    expect(middle.distanceTo(from.clone().add(to).normalize())).toBeLessThan(1e-9);
    expect(middle.angleTo(from)).toBeCloseTo(middle.angleTo(to), 9);
  });

  it('длины единичны, а шаги вдоль дуги равномерны и у порога тоже', () => {
    const STEPS = 240;

    for (const deg of [178, 179, 179.9, 180, 180.000001]) {
      const from = new Vector3(1, 0, 0);
      const to = new Vector3(Math.cos(deg * DEG), Math.sin(deg * DEG), 0.01).normalize();
      const whole = from.angleTo(to);

      let previous: Vector3 | null = null;
      for (let i = 0; i <= STEPS; i += 1) {
        const step = slerpDirection(from, to, i / STEPS);

        // Длина важнее всего: с ней на середине пути камера оказывалась бы
        // внутри планеты.
        expect(Math.abs(step.length() - 1), `${deg}°`).toBeLessThan(1e-9);
        if (previous) {
          // Ход по дуге равномерный, и скачок у порога было бы видно как рывок
          // камеры на последнем кадре перелёта.
          expect(step.angleTo(previous), `${deg}°`).toBeLessThanOrEqual((whole / STEPS) * 1.000001);
        }
        previous = step.clone();
      }
    }

    // Отдельно точно противоположные без тангажа: только они попадают в
    // вырожденную ветку, где ход π·t равномерен по построению.
    const anti = slerpDirection(new Vector3(1, 0, 0), new Vector3(-1, 0, 0), 0.5);
    expect(anti.length()).toBeCloseTo(1, 9);
    expect(Math.abs(anti.dot(new Vector3(1, 0, 0)))).toBeLessThan(1e-6);
  });

  it('значения t вне 0…1 стоят на конце дуги, а не разворачиваются назад', () => {
    // Кадр перелёта считает t из easeInOut и всегда попадает в 0…1, но функция
    // экспортируется: вне отрезка она обязана держать конец дуги. Без
    // ограничения интерполяция при t < 0 разворачивалась от from прочь -
    // направление выходило противоположным, при единичной длине.
    for (const deg of [0.0001, 60, 179, 180]) {
      const from = new Vector3(1, 0, 0);
      const to = new Vector3(Math.cos(deg * DEG), Math.sin(deg * DEG), 0);

      expect(slerpDirection(from, to, -0.5).distanceTo(from), `${deg}°`).toBeLessThan(1e-9);
      expect(slerpDirection(from, to, 1.5).distanceTo(to), `${deg}°`).toBeLessThan(1e-9);
    }
  });
});

describe('pickBody', () => {
  const WIDTH = 1600;
  const HEIGHT = 900;

  function camera(): PerspectiveCamera {
    const c = new PerspectiveCamera(55, WIDTH / HEIGHT, 1e-3, 1e13);
    c.position.set(0, 0, 0);
    c.updateMatrixWorld(true);
    return c;
  }

  function candidate(id: string, position: Vector3, radius: number, drawn = true): PickCandidate {
    return { id, renderPosition: position, radius, isDrawn: () => drawn };
  }

  it('точка размером меньше пикселя всё равно выбирается по допуску', () => {
    const far = candidate('pluto', new Vector3(0, 0, -1e9), 1188);
    const hit = pickBody(WIDTH / 2, HEIGHT / 2, [far], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('pluto');
  });

  it('промах дальше допуска ничего не возвращает', () => {
    const far = candidate('pluto', new Vector3(0, 0, -1e9), 1188);
    const hit = pickBody(WIDTH / 2 + 60, HEIGHT / 2, [far], camera(), WIDTH, HEIGHT);

    expect(hit).toBeNull();
  });

  it('по крупному диску можно попасть далеко от его центра', () => {
    // Земля с двух радиусов занимает почти весь кадр: клик в край - тоже клик.
    const earth = candidate('earth', new Vector3(0, 0, -12756), 6378);
    const hit = pickBody(WIDTH / 2 + 200, HEIGHT / 2, [earth], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('невидимое тело выбрать нельзя', () => {
    const hidden = candidate('pluto', new Vector3(0, 0, -1e9), 1188, false);

    expect(pickBody(WIDTH / 2, HEIGHT / 2, [hidden], camera(), WIDTH, HEIGHT)).toBeNull();
  });

  it('тело за спиной не выбирается, хотя его проекция попала бы в центр', () => {
    const behind = candidate('mars', new Vector3(0, 0, 1e8), 3396);

    expect(pickBody(WIDTH / 2, HEIGHT / 2, [behind], camera(), WIDTH, HEIGHT)).toBeNull();
  });

  it('из двух тел на одном луче выбирается ближнее', () => {
    const near = candidate('near', new Vector3(0, 0, -1e6), 3000);
    const far = candidate('far', new Vector3(0, 0, -1e9), 3000);

    const hit = pickBody(WIDTH / 2, HEIGHT / 2, [far, near], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('near');
  });

  it('точку за диском закрывает сам диск', () => {
    // Далёкая точка ровно под курсором, но её место на экране накрыто диском
    // ближней планеты. В кадре в этом месте видна планета, её и выбираем.
    const point = candidate('point', new Vector3(0, 0, -1e9), 1000);
    const disc = candidate('disc', new Vector3(-3000, 0, -12756), 6378);

    const hit = pickBody(WIDTH / 2, HEIGHT / 2, [disc, point], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('disc');
  });

  it('точка перед диском остаётся выбираемой', () => {
    // Спутник на фоне своей планеты: он ближе камеры и потому виден.
    const moon = candidate('moon', new Vector3(0, 0, -8000), 1737);
    const planet = candidate('planet', new Vector3(0, 0, -400000), 71492);

    const hit = pickBody(WIDTH / 2, HEIGHT / 2, [planet, moon], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('moon');
  });

  it('из нескольких точек в одном пикселе выбирается самая крупная', () => {
    // С орбиты Земли Юпитер и Ганимед стоят в одном пикселе. Клик по этому
    // пикселю означает Юпитер, даже если спутник оказался ближе к курсору.
    const jupiter = candidate('jupiter', new Vector3(0, 0, -6.3e8), 71492);
    const ganymede = candidate('ganymede', new Vector3(1e5, 0, -6.3e8), 2631);

    const hit = pickBody(WIDTH / 2, HEIGHT / 2, [ganymede, jupiter], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('jupiter');
  });
});

/**
 * Начало перелёта после смены даты.
 *
 * Готовый вид и событие сначала ставят дату сцены, а тела переезжают на новую
 * дату только со следующим кадром. Стартовые направление и расстояние, снятые
 * против прежнего положения цели, на этом же кадре прибавляются к новому:
 * камера скачет на сотни миллионов километров, а лететь ей после этого от
 * точки, которой никогда не было (#226).
 */
describe('начало перелёта после смены даты', () => {
  /**
   * Заглушки на события. Полёт при создании подписывается на мышь и клавиатуру,
   * а больше ничего от страницы не берёт: здесь проверяется его математика.
   */
  const listeners = { addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { document: listeners, window: listeners });

  /** Тело, которое можно передвинуть, - так же, как это делает пересчёт орбит. */
  const body = (id: string, position: Vector3, radius: number) => ({
    id,
    name: id,
    worldPosition: position,
    radius,
  });

  const SUN = new Vector3(0, 0, 0);
  const EARTH_RADIUS = 6371;
  /**
   * Начало 2026 года и то же тело через 223 суток: оба положения на орбите,
   * между ними 281 млн км - ровно тот скачок, что мерился в репродукции.
   */
  const earthOn = (days: number) =>
    new Vector3(Math.cos((days / 365.25) * 2 * Math.PI), Math.sin((days / 365.25) * 2 * Math.PI), 0)
      .multiplyScalar(AU);
  const EARTH_BEFORE = earthOn(0);
  const EARTH_AFTER = earthOn(223);
  /** Камера в 3.4 радиуса от Солнца - вид «Солнце» из репродукции. */
  const atSun = () => new Vector3(0, 0, 3.4 * 696000);
  const ARRIVAL = { direction: new Vector3(0, 1, 0), distance: EARTH_RADIUS * 3.4 };

  const flightAt = (position: Vector3) => {
    const flight = new FlightControls(listeners as unknown as HTMLElement);
    flight.worldPosition.copy(position);
    return flight;
  };

  it('нулевой кадр после перестановки тела оставляет камеру на месте', () => {
    const earth = body('earth', EARTH_BEFORE.clone(), EARTH_RADIUS);
    const from = atSun();
    const travel = new TravelController();
    const flight = flightAt(from);

    travel.start(earth, flight.worldPosition, SUN, ARRIVAL);
    // Так и происходит в кадре: дата уже новая, а орбиты ещё не пересчитаны.
    earth.worldPosition.copy(EARTH_AFTER);
    travel.update(0, flight, SUN);

    // Скачок был бы виден как вспышка на полэкрана; здесь - меньше километра.
    expect(flight.worldPosition.distanceTo(from)).toBeLessThan(1);
  });

  it('перелёт после смены даты приходит в точку прибытия у нового положения тела', () => {
    const earth = body('earth', EARTH_BEFORE.clone(), EARTH_RADIUS);
    const travel = new TravelController();
    const flight = flightAt(atSun());

    travel.start(earth, flight.worldPosition, SUN, ARRIVAL);
    earth.worldPosition.copy(EARTH_AFTER);
    for (let frame = 0; travel.isActive && frame < 1000; frame += 1) travel.update(1 / 60, flight, SUN);

    const arrival = earth.worldPosition.clone().addScaledVector(ARRIVAL.direction, ARRIVAL.distance);
    expect(travel.isActive).toBe(false);
    expect(flight.worldPosition.distanceTo(arrival)).toBeLessThan(1);
  });

  it('без смены даты расстояние до цели убывает весь перелёт', () => {
    const earth = body('earth', EARTH_BEFORE.clone(), EARTH_RADIUS);
    const travel = new TravelController();
    const flight = flightAt(atSun());

    travel.start(earth, flight.worldPosition, SUN, ARRIVAL);

    let before = earth.worldPosition.distanceTo(flight.worldPosition);
    let frame = 0;
    while (travel.isActive && frame < 1000) {
      travel.update(1 / 60, flight, SUN);
      const now = earth.worldPosition.distanceTo(flight.worldPosition);
      // Логарифмическая интерполяция обязана идти в одну сторону: путь то
      // вперёд, то назад выглядел бы как дёрганье на фоне общего сближения.
      expect(now, `кадр ${frame}`).toBeLessThanOrEqual(before * 1.000000001);
      before = now;
      frame += 1;
    }

    expect(travel.isActive).toBe(false);
    expect(before).toBeCloseTo(ARRIVAL.distance, 0);
  });
});

/**
 * Перелёт на почти противоположную сторону (#258).
 *
 * Готовый вид «солнечное затмение» ставит камеру с азимутом -115° и высотой 64°,
 * а стартует она с азимута 65° и высоты -63°. Между этими направлениями 179°, а
 * не 180°, и поворот на π вместо фактического угла означал прийти на 1° мимо
 * заданного вида: высота оставалась 63°, промах - 334 км при трёх радиусах.
 */
describe('перелёт на почти противоположную сторону', () => {
  const listeners = { addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { document: listeners, window: listeners });

  const RADIUS = 6378.137;
  const BODY = new Vector3(150000000, 0, 0);
  const SUN = new Vector3(0, 0, 0);
  const DISTANCE = 3 * RADIUS;
  const START = { azimuth: 65, elevation: -63 };
  const FINISH = { azimuth: -115, elevation: 64 };

  /** Направление по азимуту и высоте - та же формула, что у готовых видов. */
  const direction = (azimuth: number, elevation: number) =>
    new Vector3(
      Math.sin(azimuth * DEG) * Math.cos(elevation * DEG),
      Math.sin(elevation * DEG),
      Math.cos(azimuth * DEG) * Math.cos(elevation * DEG),
    );

  const flightAt = (position: Vector3) => {
    const flight = new FlightControls(listeners as unknown as HTMLElement);
    flight.worldPosition.copy(position);
    return flight;
  };

  const target = () => ({ id: 'earth', name: 'Земля', worldPosition: BODY.clone(), radius: RADIUS });

  it('между началом и заданным видом 179°, а не 180°', () => {
    // Ровно этот градус и теряла ветка, которая поворачивает на π.
    const angle = direction(START.azimuth, START.elevation).angleTo(
      direction(FINISH.azimuth, FINISH.elevation),
    );
    expect(angle / DEG).toBeCloseTo(179, 6);
  });

  it('камера приходит в заданный вид, а не в противоположную ему точку', () => {
    const travel = new TravelController();
    const flight = flightAt(
      BODY.clone().addScaledVector(direction(START.azimuth, START.elevation), DISTANCE),
    );
    const arrival = { direction: direction(FINISH.azimuth, FINISH.elevation), distance: DISTANCE };

    travel.start(target(), flight.worldPosition, SUN, arrival);
    for (let frame = 0; travel.isActive && frame < 1000; frame += 1) {
      travel.update(1 / 60, flight, SUN);
    }

    const offset = flight.worldPosition.clone().sub(BODY);
    expect(travel.isActive).toBe(false);
    // Азимут (-115 = 65 - 180) старый код угадывал, а высоту недобирал до 64°.
    expect(Math.atan2(offset.x, offset.z) / DEG).toBeCloseTo(FINISH.azimuth, 6);
    expect(Math.asin(offset.y / offset.length()) / DEG).toBeCloseTo(FINISH.elevation, 6);
    expect(offset.length()).toBeCloseTo(DISTANCE, 3);
  });
});
