import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';

import { DEG, SUN_RADIUS, julianDayFromDate } from '../src/core/units';
import { describeEvent } from '../src/data/events';
import type { EventRow } from '../src/data/events';
import { bodyById } from '../src/data/bodies';
import type { AstronomicalEvent } from '../src/physics/events';
import {
  conjunctions,
  heliocentric,
  oppositions,
  satelliteShadows,
  solarEclipses,
  transits,
} from '../src/physics/events';

/**
 * Куда камера ставит наблюдателя на события из двух тел.
 *
 * Прохождение и сближение - это взаимное положение тел на земном небе, и вся
 * их суть в угле между ними. Если наблюдателя поставить в нескольких радиусах
 * от первого тела, оно разрастается до углового радиуса asin(1/radii) и второе
 * тело уходит под его диск: строка обещает чёрную точку на Солнце, а в кадре -
 * один раздутый Меркурий. Поэтому здесь проверяется не вид как таковой, а
 * картинка с точки зрения наблюдателя: угловые радиусы тел и расстояние между
 * ними.
 *
 * Числа тел берутся настоящие - радиусы из данных, положения из того же расчёта,
 * что ищет события. Ничего подсмотренного из самой постановки здесь нет.
 */

const jd = (iso: string) => julianDayFromDate(new Date(iso));

/** Эклиптический вектор в оси сцены - тот же перевод, что и во всей сцене. */
function toScene(v: { x: number; y: number; z: number }): Vector3 {
  return new Vector3(v.x, v.z, -v.y);
}

/** Положение тела в осях сцены на заданный момент. */
function place(id: string, when: number): Vector3 {
  return toScene(heliocentric(id, when));
}

/** Видимый радиус тела, км - тот, которым тело нарисовано при масштабе ×1. */
function radiusOf(id: string): number {
  return id === 'sun' ? SUN_RADIUS : bodyById(id)!.radius;
}

/** Угловой радиус тела, если смотреть на него из точки `from`, градусы. */
function angularRadius(from: Vector3, id: string, when: number): number {
  const distance = place(id, when).distanceTo(from);
  return Math.asin(Math.min(1, radiusOf(id) / distance)) / DEG;
}

/** Угол между направлениями на два тела из точки `from`, градусы. */
function angularDistance(from: Vector3, a: string, b: string, when: number): number {
  const da = place(a, when).sub(from).normalize();
  const db = place(b, when).sub(from).normalize();
  return Math.acos(Math.min(1, Math.max(-1, da.dot(db)))) / DEG;
}

/**
 * Точка, где стоит камера строки события.
 *
 * И тем и другим способом её ставит main.ts: вид на тело - это расстояние в
 * радиусах тела и два угла вокруг него, свободный вид - готовые координаты.
 */
function cameraOf(row: EventRow): Vector3 {
  const view = row.state.view;

  if (view.kind === 'free') return new Vector3(...view.position);

  const az = view.azimuth * DEG;
  const el = view.elevation * DEG;
  const direction = new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));

  return direction.multiplyScalar(view.radii * radiusOf(view.body)).add(place(view.body, row.jd));
}

/**
 * Куда смотрит камера строки.
 *
 * Свободный вид разворачивается ровно так же, как его читает `applySceneState`:
 * порядок YXZ, взгляд вдоль −z. Вид на тело всегда смотрит в центр того тела, к
 * которому привязан.
 */
function forwardOf(row: EventRow): Vector3 {
  const view = row.state.view;

  if (view.kind === 'free') {
    const orientation = new Quaternion().setFromEuler(
      new Euler(view.pitch * DEG, view.yaw * DEG, 0, 'YXZ'),
    );
    return new Vector3(0, 0, -1).applyQuaternion(orientation);
  }

  return place(view.body, row.jd).sub(cameraOf(row)).normalize();
}

/** Угол между взглядом и направлением на тело, градусы. */
function offAxis(row: EventRow, id: string): number {
  const toBody = place(id, row.jd).sub(cameraOf(row)).normalize();
  return Math.acos(Math.min(1, forwardOf(row).dot(toBody))) / DEG;
}

/**
 * Половина вертикального поля зрения камеры с запасом: базовый fov - 55°,
 * см. core/renderer.ts. Тело под бо́льшим углом в кадре не окажется.
 */
const HALF_FRAME = 25;

/** Прохождение Меркурия 13 ноября 2032 года - тот самый кадр из задачи. */
function mercuryTransit(): AstronomicalEvent {
  const found = transits('mercury', jd('2032-11-01T00:00:00Z'), jd('2032-11-30T00:00:00Z'));
  const event = found[0];
  if (!event) throw new Error('прохождение Меркурия в ноябре 2032 года не найдено');
  return event;
}

/** Сближение Венеры и Юпитера 7 февраля 2032 года - второй кадр из задачи. */
function venusJupiterConjunction(): AstronomicalEvent {
  const found = conjunctions('venus', 'jupiter', jd('2032-01-25T00:00:00Z'), jd('2032-02-20T00:00:00Z'));
  const event = found[0];
  if (!event) throw new Error('сближение Венеры и Юпитера в феврале 2032 года не найдено');
  return event;
}

describe('прохождение планеты на фоне Солнца', () => {
  const event = mercuryTransit();
  const row = describeEvent(event);
  const camera = cameraOf(row);

  it('Солнце видно диском, а силуэт Меркурия лежит внутри него', () => {
    const sun = angularRadius(camera, 'sun', event.jd);
    const mercury = angularRadius(camera, 'mercury', event.jd);
    const apart = angularDistance(camera, 'mercury', 'sun', event.jd);

    // Диск Солнца больше силуэта и силуэт целиком укладывается в его границы:
    // ровно то, что обещает подсказка про чёрную точку.
    expect(mercury).toBeLessThan(sun);
    expect(apart + mercury).toBeLessThan(sun);

    // Солнце при этом не закрывает половину неба - наблюдатель не у Меркурия.
    expect(sun).toBeLessThan(HALF_FRAME);
  });

  it('наблюдатель стоит у Земли, чьё небо описывает подсказка', () => {
    const earth = place('earth', event.jd);

    // Угловой радиус Солнца здесь тот же, что с центра Земли, с запасом на
    // сдвиг камеры: прохождение измеряется с Земли, и с другой точки это уже
    // другое событие.
    const fromEarth = angularRadius(earth, 'sun', event.jd);
    expect(angularRadius(camera, 'sun', event.jd)).toBeLessThan(fromEarth * 1.1);

    // Рядом с Землёй, но не внутри неё: Земля не должна закрывать кадр.
    expect(camera.distanceTo(earth)).toBeGreaterThan(radiusOf('earth') * 2);
    expect(camera.distanceTo(earth)).toBeLessThan(60 * radiusOf('earth'));
  });

  it('Меркурий между наблюдателем и Солнцем, и оба в кадре', () => {
    expect(place('mercury', event.jd).distanceTo(camera)).toBeLessThan(
      place('sun', event.jd).distanceTo(camera),
    );

    // Углы вида считаются из положений тел: ошибка в знаке уводит камеру в
    // пустое небо, а даты при этом остаются верными.
    expect(offAxis(row, 'sun')).toBeLessThan(HALF_FRAME);
    expect(offAxis(row, 'mercury')).toBeLessThan(HALF_FRAME);
  });
});

describe('сближение двух планет', () => {
  const event = venusJupiterConjunction();
  const row = describeEvent(event);
  const camera = cameraOf(row);

  it('в кадре обе планеты, ни одна не закрыта другой', () => {
    const venus = angularRadius(camera, 'venus', event.jd);
    const jupiter = angularRadius(camera, 'jupiter', event.jd);
    const apart = angularDistance(camera, 'venus', 'jupiter', event.jd);

    // Диск одной планеты не налегает на диск другой: между краями есть воздух.
    expect(apart).toBeGreaterThan(venus + jupiter);

    expect(offAxis(row, 'venus')).toBeLessThan(HALF_FRAME);
    expect(offAxis(row, 'jupiter')).toBeLessThan(HALF_FRAME);
  });

  it('угол между планетами тот же, что назван в подсказке', () => {
    // Мера события - угловое расстояние с Земли, из него же сложена строка
    // («Между ними 21′»). Кадр обязуется показать именно этот угол.
    expect(row.hint).toContain(`${(event.value * 60).toFixed(0)}′`);
    expect(Math.abs(angularDistance(camera, 'venus', 'jupiter', event.jd) - event.value)).toBeLessThan(
      event.value * 0.01,
    );
  });
});

describe('остальные роды событий', () => {
  it('летят к телу, как летели: их виды эта постановка не касается', () => {
    const eclipse = solarEclipses(jd('2026-02-01T00:00:00Z'), jd('2026-03-01T00:00:00Z'))[0]!;
    const opposition = oppositions('mars', jd('2027-01-01T00:00:00Z'), jd('2027-12-31T00:00:00Z'))[0]!;

    for (const event of [eclipse, opposition]) {
      expect(describeEvent(event).state.view.kind, event.kind).toBe('body');
    }
  });

  it('тень спутника больше не летит к телу: она ставит наблюдателя на планету', () => {
    // Прежний вид показывал пятно снаружи, со стороны Солнца. Теперь тень
    // спутника ведёт на саму планету, под ось тени, и это свободный вид;
    // наружу она уходит только когда ось проходит мимо диска (частная тень) -
    // встать там некуда.
    const ioShadow = satelliteShadows('io', jd('2026-11-27T00:00:00Z'), jd('2026-11-30T00:00:00Z'))[0]!;
    expect(describeEvent(ioShadow).state.view.kind).toBe('free');
  });
});
