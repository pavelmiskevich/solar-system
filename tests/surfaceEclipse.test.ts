import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';

import { DEG, julianDayFromDate } from '../src/core/units';
import { bodyById } from '../src/data/bodies';
import { describeEvent, upcomingEvents, visibleRows } from '../src/data/events';
import { scenarioById } from '../src/data/scenarios';
import { setLanguage } from '../src/i18n';
import type { AstronomicalEvent } from '../src/physics/events';
import { heliocentric, satelliteShadows } from '../src/physics/events';
import {
  OBSERVER_ALTITUDE_KM,
  shadowAxisGroundPoint,
  surfaceEclipse,
  surfaceEclipseView,
} from '../src/physics/surfaceEclipse';

/**
 * Затмение глазами наблюдателя на планете.
 *
 * Строки «Тень Ио на Юпитере» и «Тень Фобоса на Марсе» до сих пор показывали
 * тень снаружи: камеру на трёх радиусах, где пятно видно на диске. Для того же
 * кадра снизу наблюдатель стоит на самой оси тени - и проверка здесь ровно та,
 * что отличает одно от другого: точка лежит на поверхности, направление на
 * Солнце из неё проходит сквозь спутник, и диски относятся друг к другу так,
 * как видно с планеты, а не с орбиты.
 *
 * Числа тел настоящие: радиусы из данных, положения из того же расчёта, что
 * ищет события. Ни одна величина не подсмотрена из самой постановки.
 */

const jd = (iso: string) => julianDayFromDate(new Date(iso));

/** Эклиптический вектор в оси сцены - тот же перевод, что и во всей сцене. */
function toScene(v: { x: number; y: number; z: number }): Vector3 {
  return new Vector3(v.x, v.z, -v.y);
}

/** Положение тела в осях сцены. */
function place(id: string, when: number): Vector3 {
  return toScene(heliocentric(id, when));
}

/** Настоящий радиус тела, км. */
function radiusOf(id: string): number {
  return bodyById(id)!.radius;
}

/** Первое событие рода на окне; отсутствие - ошибка теста, а не повод молчать. */
function first(
  found: AstronomicalEvent[],
  what: string,
): AstronomicalEvent {
  const event = found[0];
  if (!event) throw new Error(`${what} не найдено`);
  return event;
}

/** Тень Ио на Юпитере 13 августа 2026 года - тот самый кадр готового вида. */
function ioShadow(): AstronomicalEvent {
  return first(
    satelliteShadows('io', jd('2026-08-13T00:00:00Z'), jd('2026-08-14T00:00:00Z')),
    'тень Ио 13 августа 2026 года',
  );
}

/** Первое кольцеобразное прохождение Фобоса по Солнцу в августе 2026 года. */
function phobosTransit(): AstronomicalEvent {
  const found = satelliteShadows('phobos', jd('2026-08-01T00:00:00Z'), jd('2026-08-10T00:00:00Z'));
  const event = found.find((row) => row.phase === 'annular');
  if (!event) throw new Error('кольцеобразное прохождение Фобоса не найдено');
  return event;
}

describe('точка на поверхности под осью тени', () => {
  const event = ioShadow();

  it('лежит на поверхности планеты ровно там, куда упирается ось тени' , () => {
    const point = shadowAxisGroundPoint('io', 'jupiter', event.jd);
    if (!point) throw new Error('ось тени Ио должна упираться в Юпитер');

    const jupiter = place('jupiter', event.jd);
    const distance = toScene(point).distanceTo(jupiter);
    expect(Math.abs(distance - radiusOf('jupiter')) / radiusOf('jupiter')).toBeLessThan(1e-6);

    // Из двух пересечений оси со сферой нужна точка на дневной стороне.
    const up = toScene(point).sub(jupiter).normalize();
    const toSun = toScene({ x: 0, y: 0, z: 0 }).sub(toScene(point)).normalize();
    expect(up.dot(toSun)).toBeGreaterThan(Math.cos(70 * DEG));
  });

  it('Солнце над горизонтом наблюдателя под тенью Ио', () => {
    const g = surfaceEclipse('io', 'jupiter', event.jd)!;
    const observer = toScene(g.observer);
    const up = observer.clone().sub(place('jupiter', event.jd));
    const elevation = 90 - up.angleTo(observer.clone().negate()) / DEG;
    expect(elevation).toBeGreaterThan(0);
    expect(g.sunElevationDeg).toBeCloseTo(elevation, 6);
  });

  it('направление на Солнце из этой точки проходит через центр спутника', () => {
    const g = surfaceEclipse('io', 'jupiter', event.jd);
    expect(g).not.toBeNull();

    // Ио закрывает Солнце целиком: угловой радиус спутника больше солнечного,
    // и расхождение центров не оставляет Солнцу ни пяди за краем диска.
    expect(g!.satelliteRadiusDeg).toBeGreaterThan(g!.sunRadiusDeg);
    expect(g!.separationDeg).toBeLessThan(g!.satelliteRadiusDeg - g!.sunRadiusDeg);
  });

  it('рядом с подспутниковой точкой: ось тени падает почти отвесно' , () => {
    const g = surfaceEclipse('io', 'jupiter', event.jd)!;
    const jupiter = place('jupiter', event.jd);

    const up = toScene(g.ground).sub(jupiter).normalize();
    const toSatellite = place('io', event.jd).sub(jupiter).normalize();
    const apart = Math.acos(Math.min(1, Math.max(-1, up.dot(toSatellite)))) / DEG;
    expect(apart).toBeLessThan(15);
  });

  it('когда ось тени проходит мимо планеты, точки нет' , () => {
    // Тень Ио идёт по Юпитеру каждые два суток с лишним; через сутки после
    // максимума ось уходит за край диска.
    const apart = event.jd + 1.0;
    expect(shadowAxisGroundPoint('io', 'jupiter', apart)).toBeNull();
    expect(surfaceEclipse('io', 'jupiter', apart)).toBeNull();
    expect(surfaceEclipseView('io', 'jupiter', apart)).toBeNull();
  });
});

describe('диски с точки наблюдателя', () => {
  it('с Юпитера Ио закрывает Солнце с запасом, а диск Солнца мал', () => {
    const g = surfaceEclipse('io', 'jupiter', ioShadow().jd)!;

    // Юпитер впятеро дальше Земли: угловой радиус Солнца около трёх сотых
    // градуса - не третий, как с Земли, а ровно во столько раз меньше.
    expect(g.sunRadiusDeg).toBeGreaterThan(0.03);
    expect(g.sunRadiusDeg).toBeLessThan(0.08);

    // Ио примерно вчетверо крупнее этого диска: затмение полное с большим
    // запасом, полутени над головой наблюдателя нет.
    expect(g.satelliteRadiusDeg).toBeGreaterThan(g.sunRadiusDeg * 3);
  });

  it('Фобос мельче солнечного диска, и кольцо света остаётся целиком', () => {
    const event = phobosTransit();
    const g = surfaceEclipse('phobos', 'mars', event.jd);
    expect(g, 'ось тени Фобоса должна попадать на Марс').not.toBeNull();

    // Кольцеобразное: диск спутника меньше солнечного и не дотягивается до
    // его края ни с одной стороны - отсюда яркое кольцо вокруг кружка.
    expect(g!.satelliteRadiusDeg).toBeLessThan(g!.sunRadiusDeg);
    expect(g!.separationDeg + g!.satelliteRadiusDeg).toBeLessThan(g!.sunRadiusDeg);
  });
});

describe('вид с поверхности', () => {
  it('ставит камеру в нескольких сотнях километров над точкой входа оси' , () => {
    const event = ioShadow();
    const view = surfaceEclipseView('io', 'jupiter', event.jd)!;
    expect(view.kind).toBe('free');

    const jupiter = place('jupiter', event.jd);
    const position = new Vector3(...view.position);
    const altitude = position.distanceTo(jupiter) - radiusOf('jupiter');
    expect(altitude).toBeGreaterThan(OBSERVER_ALTITUDE_KM - 1);
    expect(altitude).toBeLessThan(OBSERVER_ALTITUDE_KM + 1);
  });

  it('разворачивает камеру на Солнце: углы читаются так же, как сценой' , () => {
    const event = ioShadow();
    const g = surfaceEclipse('io', 'jupiter', event.jd)!;
    const view = surfaceEclipseView('io', 'jupiter', event.jd)!;

    // Ровно тот способ, каким свободный вид читает сцена: порядок YXZ,
    // взгляд вдоль −z. Расхождение направлений - ошибка перевода углов.
    const orientation = new Quaternion().setFromEuler(
      new Euler(view.pitch * DEG, view.yaw * DEG, 0, 'YXZ'),
    );
    const forward = new Vector3(0, 0, -1).applyQuaternion(orientation);
    const toSun = toScene(g.toSun);
    expect(Math.acos(Math.min(1, Math.max(-1, forward.dot(toSun)))) / DEG).toBeLessThan(0.01);
  });

  it('строка тени спутника ведёт наблюдателя на поверхность', () => {
    const total = ioShadow();
    expect(total.phase).toBe('total');

    const row = describeEvent(total);
    expect(row.state.view.kind).toBe('free');
    const view = row.state.view;
    if (view.kind !== 'free') return;

    const altitude = new Vector3(...view.position).distanceTo(place('jupiter', total.jd));
    expect(Math.abs(altitude - radiusOf('jupiter') - OBSERVER_ALTITUDE_KM)).toBeLessThan(1);
  });

  it('вид называет планету, на которой стоит наблюдатель', () => {
    const event = ioShadow();
    expect(surfaceEclipseView('io', 'jupiter', event.jd)?.host).toBe('jupiter');

    // Строка списка предлагает тот же кадр - и обязана нести хозяина: без него
    // показанному виду не удерживать камеру под собой.
    const row = describeEvent(event).state.view;
    if (row.kind !== 'free') throw new Error('строка тени спутника не ведёт на поверхность');
    expect(row.host).toBe('jupiter');
  });

  it('для частной тени Деймоса 4 января 2026 года список предлагает внешний вид Марса', () => {
    const start = jd('2026-01-04T00:00:00Z');
    const row = visibleRows(upcomingEvents(start, 0.01), start).find(
      (item) => item.key === 'satellite-shadow-deimos-mars',
    );
    if (!row) throw new Error('В списке нет тени Деймоса на Марсе');
    expect(row.date.toISOString().slice(0, 10)).toBe('2026-01-04');
    // Ось проходит выше поверхности, но ниже высоты камеры. Пересечения
    // со сферой радиуса R + h недостаточно, чтобы предложить вид с планеты.
    const axis = place('deimos', row.jd).normalize();
    const distance = place('mars', row.jd).cross(axis).length();
    expect(distance).toBeGreaterThan(radiusOf('mars'));
    expect(distance).toBeLessThan(radiusOf('mars') + OBSERVER_ALTITUDE_KM);
    expect(shadowAxisGroundPoint('deimos', 'mars', row.jd)).toBeNull();
    expect(surfaceEclipse('deimos', 'mars', row.jd)).toBeNull();
    expect(surfaceEclipseView('deimos', 'mars', row.jd)).toBeNull();
    expect(row.state.view).toMatchObject({ kind: 'body', body: 'mars', radii: 3 });
    expect(row.hint).toMatch(/полутень/i);
    expect(row.hint).toMatch(/снаружи/i);
    try {
      setLanguage('en');
      expect(row.hint).toMatch(/penumbra/i);
      expect(row.hint).toMatch(/outside/i);
    } finally {
      setLanguage('ru');
    }
  });
});

describe('готовый вид «Затмение с Юпитера»', () => {
  it('ставит наблюдателя на Юпитер, где Ио закрывает Солнце', () => {
    const scenario = scenarioById('io-eclipse-from-jupiter');
    expect(scenario, 'готового вида с поверхности у Юпитера нет').toBeDefined();
    if (!scenario) return;

    expect(scenario.name, 'имя вида берётся из словаря').toBeTruthy();
    expect(scenario.state.view.kind).toBe('free');
    const view = scenario.state.view;
    if (view.kind !== 'free') return;

    const jdOfView = scenario.state.jd!;
    const g = surfaceEclipse('io', 'jupiter', jdOfView);
    expect(g, 'на дату вида ось тени Ио должна упираться в Юпитер').not.toBeNull();

    // Камера - там же, куда ведёт геометрия: у точки входа оси, на высоте глаз.
    const altitude =
      new Vector3(...view.position).distanceTo(place('jupiter', jdOfView)) - radiusOf('jupiter');
    expect(altitude).toBeGreaterThan(OBSERVER_ALTITUDE_KM - 1);
    expect(altitude).toBeLessThan(OBSERVER_ALTITUDE_KM + 1);

    // И солнце закрыто: тот самый кадр, ради которого вид заведён.
    expect(g!.separationDeg + g!.sunRadiusDeg).toBeLessThan(g!.satelliteRadiusDeg);
  });
});
