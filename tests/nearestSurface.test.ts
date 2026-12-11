import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';

import { SUN_RADIUS, julianDayFromDate } from '../src/core/units';
import { SolarSystem } from '../src/scene/system';

/**
 * Ближайшая поверхность задаёт скорость полёта, её показывает HUD и по ней
 * камера выбирает опору при смене множителя размеров. Солнце в списке тел
 * системы не числится: его создаёт вызывающая сторона, и обход обязан учитывать
 * его поверхность наравне с планетами. Иначе наблюдатель у светила получает в
 * качестве ближайшего тела Меркурий - до него десятки миллионов километров.
 */

/** Начало гелиоцентрической системы: там же стоит и Солнце. */
const SUN_POSITION = new Vector3(0, 0, 0);

const JD = julianDayFromDate(new Date('2026-01-01T00:00:00Z'));

/** Точка из задачи: 3.397 солнечных радиуса от центра. */
const NEAR_SUN = new Vector3(0, 0, 2_365_380);

function sceneAt(k: number, jd = JD): SolarSystem {
  const system = new SolarSystem();
  system.setSizeExaggeration(k);
  system.update(jd);
  return system;
}

/** Видимый радиус Солнца при том же множителе, что и у системы. */
function sunRadius(k: number): number {
  return SUN_RADIUS * k;
}

describe('ближайшая поверхность', () => {
  it('у Солнца ближайшей считается его поверхность, а не Меркурий', () => {
    const system = sceneAt(1);
    const nearest = system.distanceToNearestSurface(NEAR_SUN, SUN_POSITION, sunRadius(1));

    expect(nearest.id).toBe('sun');
    expect(nearest.distance).toBeCloseTo(2_365_380 - SUN_RADIUS, -3);
  });

  it('внутри орбиты Меркурия ответ не зависит от даты и стороны', () => {
    for (const jd of [
      julianDayFromDate(new Date('2026-01-01T00:00:00Z')),
      julianDayFromDate(new Date('2026-07-01T00:00:00Z')),
      julianDayFromDate(new Date('2031-03-15T00:00:00Z')),
    ]) {
      const system = sceneAt(1, jd);
      for (const direction of [
        new Vector3(0, 0, 1),
        new Vector3(1, 0, 0),
        new Vector3(-0.4, 0.7, 0.2).normalize(),
      ]) {
        const position = direction.clone().multiplyScalar(NEAR_SUN.length());
        const nearest = system.distanceToNearestSurface(position, SUN_POSITION, sunRadius(1));
        expect(nearest.id, jd.toFixed(1)).toBe('sun');
        expect(nearest.distance, jd.toFixed(1)).toBeCloseTo(2_365_380 - SUN_RADIUS, -3);
      }
    }
  });

  it('у тела ближайшим остаётся оно само', () => {
    const system = sceneAt(1);
    const mercury = system.find('mercury')!;
    const outward = mercury.worldPosition.clone().normalize();
    const position = mercury.worldPosition
      .clone()
      .addScaledVector(outward, mercury.visualRadius * 3);

    const nearest = system.distanceToNearestSurface(position, SUN_POSITION, sunRadius(1));
    expect(nearest.id).toBe('mercury');
    expect(nearest.distance).toBeCloseTo(mercury.visualRadius * 2, -3);
  });

  it('Солнце учитывается со своим видимым радиусом', () => {
    // При ×10 поверхность Солнца отодвигается на 6 963 400 км, и точка в пяти
    // миллионах километров от центра оказывается внутри светила. С настоящим
    // радиусом обход вернул бы там «чуть больше четырёх миллионов до
    // ближайшей поверхности»: камера стоит в фотосфере, а скорость полёта
    // считает её открытым космосом.
    const system = sceneAt(10);
    const position = new Vector3(0, 0, 5_000_000);

    const grown = system.distanceToNearestSurface(position, SUN_POSITION, sunRadius(10));
    expect(grown.id).toBe('sun');
    expect(grown.distance).toBeCloseTo(5_000_000 - SUN_RADIUS * 10, -3);
    expect(grown.distance).toBeLessThan(0);

    const real = sceneAt(1).distanceToNearestSurface(position, SUN_POSITION, sunRadius(1));
    expect(real.distance).toBeCloseTo(5_000_000 - SUN_RADIUS, -3);
    expect(real.distance).toBeGreaterThan(0);
  });
});
