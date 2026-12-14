import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { MOON } from '../src/data/bodies';
import { bodyFacts } from '../src/data/bodyFacts';
import { DEG, JD_J2000 } from '../src/core/units';
import { moonPositionAt } from '../src/physics/moon';
import { orientationAt } from '../src/physics/rotation';

/**
 * Ось вращения Луны.
 *
 * Справочное положение полюса МАС задано для эпохи J2000, но ось Луны на этом
 * не заканчивает: она описывает конус за 18.6 года, оставаясь наклонённой к
 * эклиптике на 1.54°. Постоянные прямое восхождение и склонение этот бег
 * описывают только в один миг - в ту самую эпоху, для которой их вывели.
 */

/** Нормаль эклиптики: в координатах сцены это ось Y. */
const northEcliptic = new Vector3(0, 1, 0);

/** Период кассиниевой прецессии, сутки. */
const PRECESSION_PERIOD = 18.6 * 365.25;

/** Мгновенная ось вращения Луны в координатах сцены. */
function spinAxis(jd: number): Vector3 {
  const q = orientationAt(MOON.rotation, jd, new Quaternion());
  return northEcliptic.clone().applyQuaternion(q);
}

/** Наклон оси к нормали эклиптики, градусы. */
function tiltToEcliptic(jd: number): number {
  return Math.acos(Math.min(1, spinAxis(jd).dot(northEcliptic))) / DEG;
}

/**
 * Точка Луны, повёрнутая к Земле: её долгота и широта в системе тела.
 * Долгота - либрация в долготе, широта - либрация в широте.
 */
function subEarthPoint(jd: number): { lon: number; lat: number } {
  const q = orientationAt(MOON.rotation, jd, new Quaternion());
  const fromMoon = moonPositionAt(jd);
  // Эклиптические координаты -> координаты сцены: (x, y, z) → (x, z, −y).
  const toEarth = new Vector3(-fromMoon.x, -fromMoon.z, fromMoon.y).normalize();
  const local = toEarth.applyQuaternion(q.invert());
  return {
    lon: Math.atan2(-local.z, local.x) / DEG,
    lat: Math.asin(Math.max(-1, Math.min(1, local.y))) / DEG,
  };
}

/** Линия узлов плоскости, заданной нормалью в координатах сцены. */
function nodeLine(normal: Vector3): Vector3 {
  return northEcliptic.clone().cross(normal).normalize();
}

/** Мгновенная нормаль орбиты Луны, координаты сцены. */
function orbitNormal(jd: number): Vector3 {
  const h = 1;
  const now = moonPositionAt(jd);
  const before = moonPositionAt(jd - h);
  const after = moonPositionAt(jd + h);
  const position = new Vector3(now.x, now.y, now.z);
  const velocity = new Vector3(after.x - before.x, after.y - before.y, after.z - before.z);
  const normal = position.cross(velocity).normalize();
  return new Vector3(normal.x, normal.z, -normal.y).normalize();
}

describe('ось Луны', () => {
  it('наклонена к эклиптике на 1.54°, а не стоит перпендикулярно ей', () => {
    // 1.5424° - наклон экватора Луны к эклиптике по отчёту рабочей группы МАС.
    expect(bodyFacts(MOON).axialTiltDeg).toBeCloseTo(1.5424, 1);
    expect(tiltToEcliptic(JD_J2000)).toBeCloseTo(1.5424, 1);
    expect(tiltToEcliptic(2461044.5)).toBeCloseTo(1.5424, 1);
  });

  it('наклон держит, пока ось бежит конусом', () => {
    // Правило Кассини: за 18.6 года ось меняет направление, но не наклон.
    for (let phase = 0; phase < 8; phase += 1) {
      const jd = JD_J2000 + (phase * PRECESSION_PERIOD) / 8;
      expect(tiltToEcliptic(jd)).toBeCloseTo(1.5424, 1);
    }
  });

  it('ось бежит конусом: за четверть периода она отходит на градусы', () => {
    const start = spinAxis(JD_J2000);
    let furthest = 0;
    for (let phase = 1; phase <= 8; phase += 1) {
      const jd = JD_J2000 + (phase * PRECESSION_PERIOD) / 8;
      furthest = Math.max(furthest, Math.acos(Math.min(1, start.dot(spinAxis(jd)))) / DEG);
    }
    // Диаметр конуса - вдвое наклон, около 3.1° на каждую сторону.
    expect(furthest).toBeGreaterThan(2.5);
  });

  it('её экватор пересекает эклиптику там же, где орбита: правило Кассини', () => {
    for (const jd of [JD_J2000, 2443320.5, 2461044.5, 2479999.5]) {
      const equatorNode = nodeLine(spinAxis(jd));
      const orbitNode = nodeLine(orbitNormal(jd));
      // Сравниваются прямые, а не лучи: узел с противоположной стороны тот же.
      const angle = Math.acos(Math.min(1, Math.abs(equatorNode.dot(orbitNode)))) / DEG;
      // Мгновенная нормаль орбиты качается на доли градуса, отсюда допуск.
      expect(angle, `jd ${jd}`).toBeLessThan(1.5);
    }
  });

  it('к Земле повёрнута та же сторона, что у настоящей Луны', () => {
    // Под-земная точка по формуле МАС: эти четыре эпохи - независимый расчёт
    // по полным рядам прямого восхождения, склонения и нулевого меридиана.
    const reference: readonly (readonly [number, number, number])[] = [
      [JD_J2000, 5.03, -6.72],
      [2453000.0, 6.64, 6.68],
      [2461044.5, 4.21, -4.99],
      [2470000.0, 5.65, -1.64],
    ];
    for (const [jd, lon, lat] of reference) {
      const point = subEarthPoint(jd);
      // Четыре члена главного аргумента против полных рядов МАС: доли градуса.
      expect(Math.abs(point.lon - lon), `долгота при jd ${jd}`).toBeLessThan(0.25);
      expect(Math.abs(point.lat - lat), `широта при jd ${jd}`).toBeLessThan(0.15);
    }
  });

  it('ближняя сторона качается в пределах настоящей либрации', () => {
    let lonSpan = 0;
    let latSpan = 0;
    for (let jd = JD_J2000 - 36525; jd <= JD_J2000 + 36525; jd += 1.9) {
      const point = subEarthPoint(jd);
      lonSpan = Math.max(lonSpan, Math.abs(point.lon));
      latSpan = Math.max(latSpan, Math.abs(point.lat));
    }
    // Оптическая либрация Луны по обеим координатам - около 8°.
    expect(lonSpan).toBeLessThan(8.5);
    expect(latSpan).toBeGreaterThan(6.4);
    expect(latSpan).toBeLessThan(7.1);
  });
});
