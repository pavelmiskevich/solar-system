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
import { directionFromAngles } from '../src/camera/viewPresenter';
import { pickBody, type PickCandidate } from '../src/ui/picking';
import { AU, DEG } from '../src/core/units';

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

  it('у противоположных направлений в наклонной плоскости середина остаётся на сфере', () => {
    const from = new Vector3(1, 1, 0).normalize();
    const middle = slerpDirection(from, from.clone().negate(), 0.5);
    expect(middle.length()).toBeCloseTo(1, 12);
    expect(middle.dot(from)).toBeCloseTo(0, 12);
  });

  it('сохраняет плоскость и угол, даже если скалярное произведение округлилось до −1', () => {
    const from = new Vector3(1, 0, 0);
    const to = new Vector3(-1, 0, 1e-8).normalize();
    const middle = slerpDirection(from, to, 0.5);
    expect(middle.z).toBeCloseTo(1, 12);
    expect(middle.x).toBeCloseTo(5e-9, 12);
    expect(slerpDirection(from, to, 1).distanceTo(to)).toBeLessThan(1e-12);
  });

  it('при угле почти 180° последний шаг остаётся плавным и на наклонной оси', () => {
    const from = new Vector3(2, 7, 9).normalize();
    const to = from.clone().negate();
    to.z += 1e-12;
    to.normalize();
    const step = 1e-8;
    const before = slerpDirection(from, to, 1 - step);
    expect(before.distanceTo(to)).toBeLessThan(Math.PI * step * 1.05);
  });

  it('за границами перелёта сохраняет начальное или конечное направление', () => {
    const from = new Vector3(1, 0, 0);
    for (const x of [1, 0, -1]) {
      const to = new Vector3(x, 0.01, 0).normalize();
      expect(slerpDirection(from, to, -0.1)).toEqual(from);
      expect(slerpDirection(from, to, 1.1)).toEqual(to);
    }
  });

  /** Единичная пара с заданным скалярным произведением в наклонной плоскости. */
  function pairWithDot(dot: number): { from: Vector3; to: Vector3 } {
    const from = new Vector3(1, 0, 0);
    const u = new Vector3(0, 0.6, 0.8).normalize();
    const angle = Math.acos(dot);
    const to = from.clone()
      .multiplyScalar(Math.cos(angle))
      .addScaledVector(u, Math.sin(angle))
      .normalize();
    return { from, to };
  }

  /**
   * Почти противоположные направления (#258).
   *
   * Прежняя ветвь для dot < −0,9995 всегда вела поворот на π вокруг
   * произвольной оси, и при t = 1 выходило −from вместо to даже при угле
   * 179°: промах в заданный вид оставался после конца перелёта. Теперь
   * фактические плоскость и угол считаются везде, где дуга существует.
   */
  it('у почти противоположных берёт фактическую плоскость и фактический угол', () => {
    const cases: Array<{ name: string; from: Vector3; to: Vector3 }> = [
      // Вид из сценария затмения: азимут +180°, а возвышение не противоположное,
      // между направлениями 179°, скалярное произведение −0,99985.
      {
        name: '179°',
        from: directionFromAngles(65, -63, new Vector3()),
        to: directionFromAngles(-115, 64, new Vector3()),
      },
      { name: '180° ровно', from: new Vector3(1, 0, 0), to: new Vector3(-1, 0, 0) },
      { name: '−0,9994 - выше порога', ...pairWithDot(-0.9994) },
      { name: '−0,9996 - ниже порога', ...pairWithDot(-0.9996) },
    ];

    for (const c of cases) {
      const total = c.from.angleTo(c.to);
      const normal = new Vector3().crossVectors(c.from, c.to);
      const plane = normal.lengthSq() > 1e-12 ? normal.normalize() : null;
      let previous = slerpDirection(c.from, c.to, 0);

      for (let i = 1; i <= 100; i += 1) {
        const t = i / 100;
        const v = slerpDirection(c.from, c.to, t);
        const where = `${c.name}, t = ${t}`;

        expect(v.length(), where).toBeCloseTo(1, 9);

        // Непрерывность последних шагов: скачок за кадр не длиннее дуги,
        // которую камера проходит за этот кадр.
        if (t > 0.9) {
          expect(v.distanceTo(previous), where).toBeLessThan((total / 100) * 1.05 + 1e-9);
        }

        // Дуга лежит в плоскости векторов, а не в первой попавшейся.
        if (plane) {
          expect(Math.abs(v.dot(plane)), where).toBeLessThan(1e-6);
        }
        previous = v;
      }

      expect(slerpDirection(c.from, c.to, 0).angleTo(c.from), c.name).toBeLessThan(1e-7);
      expect(slerpDirection(c.from, c.to, 1).angleTo(c.to), c.name).toBeLessThan(1e-7);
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
describe('перелёт к заданному виду', () => {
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
  const ARRIVAL = { direction: new Vector3(0, 1, 0), distanceInRadii: 3.4 };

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

    const arrival = earth.worldPosition
      .clone()
      .addScaledVector(ARRIVAL.direction, ARRIVAL.distanceInRadii * earth.radius);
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
    expect(before).toBeCloseTo(ARRIVAL.distanceInRadii * EARTH_RADIUS, 0);
  });

  // Перелёт на 179° (#258): стартовая точка почти ровно напротив заданного
  // вида, и прибытие проверяется и по углам, и по расстоянию. Дистанция
  // прихода живёт в радиусах цели (#251), поэтому километры остаются только в
  // ожидаемой точке, а перелёт получает то же расстояние в радиусах живого
  // радиуса Земли.
  it('после перелёта на 179° камера приходит в заданный вид затмения (#258)', () => {
    const earth = body('earth', new Vector3(150000000, 0, 0), 6378.137);
    const distance = earth.radius * 3;
    const start = directionFromAngles(65, -63, new Vector3())
      .normalize()
      .multiplyScalar(distance)
      .add(earth.worldPosition);
    const direction = directionFromAngles(-115, 64, new Vector3()).normalize();
    const arrival = earth.worldPosition.clone().addScaledVector(direction, distance);

    const travel = new TravelController();
    const flight = flightAt(start);

    travel.start(earth, flight.worldPosition, SUN, {
      direction,
      distanceInRadii: distance / earth.radius,
    });
    for (let frame = 0; travel.isActive && frame < 1000; frame += 1) {
      travel.update(1 / 60, flight, SUN);
    }

    const d = flight.worldPosition.clone().sub(earth.worldPosition).normalize();
    expect(travel.isActive).toBe(false);
    expect(Math.atan2(d.x, d.z) / DEG).toBeCloseTo(-115, 6);
    expect(Math.asin(d.y) / DEG).toBeCloseTo(64, 6);
    expect(flight.worldPosition.distanceTo(arrival)).toBeLessThan(1);
  });
});

/**
 * Смена видимого размера цели в середине перелёта к готовому виду (#251).
 *
 * Готовый вид задаёт дистанцию в радиусах, а перелёт хранил её один раз
 * переведённой в километры - против радиуса на старте. Переключение масштаба
 * тел (клавиша M) в середине перелёта меняет радиус, а дистанция остаётся
 * прежней: после ×10 точка прибытия оказывается на 0.3 нового радиуса, внутри
 * планеты, и орбитальный режим с её края отодвигает камеру до своего минимума.
 * При обычном перелёте радиус читается заново каждый кадр - заданная точка
 * прибытия не должна быть исключением.
 */
describe('смена размера цели в ходе перелёта к заданной точке', () => {
  /** Та же заглушка на события, что выше: полёт подписывается на окно и всё. */
  const listeners = { addEventListener() {}, removeEventListener() {} };
  Object.assign(globalThis, { document: listeners, window: listeners });

  const SUN = new Vector3(0, 0, 0);
  const EARTH_RADIUS = 6371;
  const VIEW_RADII = 3;
  const earthAt = (radius: number) => ({
    id: 'earth',
    name: 'Земля',
    worldPosition: new Vector3(1, 0, 0).multiplyScalar(AU),
    radius,
  });
  /** Вид из репродукции: az=-115, el=64, три радиуса. */
  const AZ = (-115 * Math.PI) / 180;
  const EL = (64 * Math.PI) / 180;
  const DIRECTION = new Vector3(
    Math.sin(AZ) * Math.cos(EL),
    Math.sin(EL),
    Math.cos(AZ) * Math.cos(EL),
  );

  const atSunPosition = () => new Vector3(0, 0, 3.4 * 696000);
  const flightFar = () => {
    const flight = new FlightControls(listeners as unknown as HTMLElement);
    flight.worldPosition.copy(atSunPosition());
    return flight;
  };

  /** Перелёт с заданной точкой прибытия; стартовая дистанция - от Солнца. */
  const startView = (earth: ReturnType<typeof earthAt>, flight: FlightControls) => {
    const travel = new TravelController();
    travel.start(earth, flight.worldPosition, SUN, {
      direction: DIRECTION.clone(),
      distanceInRadii: VIEW_RADII,
    });
    return travel;
  };

  it('после ×10 в середине перелёта приходит в три новых радиуса', () => {
    const earth = earthAt(EARTH_RADIUS);
    const flight = flightFar();
    const travel = startView(earth, flight);

    // Так делает клавиша M на середине перелёта: тело и его радиус вырастают.
    for (let frame = 0; travel.isActive && frame < 30; frame += 1) travel.update(1 / 60, flight, SUN);
    earth.radius = EARTH_RADIUS * 10;
    for (let frame = 0; travel.isActive && frame < 1000; frame += 1) travel.update(1 / 60, flight, SUN);

    expect(travel.isActive).toBe(false);
    const radii = earth.worldPosition.distanceTo(flight.worldPosition) / earth.radius;
    // До правки здесь 0.3 - старая дистанция против нового радиуса.
    expect(radii).toBeCloseTo(VIEW_RADII, 6);
  });

  it('после обратного переключения масштаба тоже приходит в три радиуса', () => {
    // Та же клавиша M по кругу: ×1 → ×10 → ×100 → ×1000 → ×1. Уменьшение
    // подмечает дефект в обратную сторону - камера осталась бы далеко.
    const earth = earthAt(EARTH_RADIUS);
    const flight = flightFar();
    const travel = startView(earth, flight);

    for (let frame = 0; travel.isActive && frame < 30; frame += 1) travel.update(1 / 60, flight, SUN);
    earth.radius = EARTH_RADIUS / 10;
    for (let frame = 0; travel.isActive && frame < 1000; frame += 1) travel.update(1 / 60, flight, SUN);

    expect(travel.isActive).toBe(false);
    const radii = earth.worldPosition.distanceTo(flight.worldPosition) / earth.radius;
    expect(radii).toBeCloseTo(VIEW_RADII, 6);
  });

  it('углы заданного вида при этом не меняются', () => {
    const earth = earthAt(EARTH_RADIUS);
    const flight = flightFar();
    const travel = startView(earth, flight);

    for (let frame = 0; travel.isActive && frame < 30; frame += 1) travel.update(1 / 60, flight, SUN);
    earth.radius = EARTH_RADIUS * 10;
    for (let frame = 0; travel.isActive && frame < 1000; frame += 1) travel.update(1 / 60, flight, SUN);

    const offset = flight.worldPosition.clone().sub(earth.worldPosition).normalize();
    expect(offset.dot(DIRECTION)).toBeCloseTo(1, 9);
  });
});
