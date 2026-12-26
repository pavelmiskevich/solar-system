import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { AU } from '../src/core/units';
import { BodyPoint } from '../src/scene/bodyPoint';

/**
 * Точка-билборд во время покрытий.
 *
 * Тело, стоящее между наблюдателем и Солнцем, показывает камере ночную
 * сторону: отражать там нечего. Но нижний предел фотометрии (photometry.ts)
 * не даёт телу потемнеть, и на близком расстоянии над тёмным силуэтом
 * вырастает яркая точка: Ио с поверхности Юпитера - минус седьмая, Фобос
 * с Марса, Венера на фоне Солнца. Прохождения и затмения с поверхности
 * смотрятся штатным полем зрения, где тела меньше пяти пикселей, - именно
 * там точку и видно.
 */

/** Штатные параметры кадра: тестовый вьюпорт 900×600,fov = 55°. */
const FOV = 55;
const HEIGHT_PX = 600;

const camera = new PerspectiveCamera(FOV, 1.5, 1, 1e13);

/**
 * Тело на расстоянии distanceKm от камеры (камера в нуле, тело на -z) и
 * Солнце под фазовым углом, дающим ровно phase: доля освещённого диска
 * (1 + cos угла между направлениями) / 2.
 */
function place(phase: number, distanceKm: number): { body: Vector3; sun: Vector3 } {
  const body = new Vector3(0, 0, -distanceKm);
  // Направление от тела на Солнце: от оси -z отклонено на угол A, где
  // cos A = 1 - 2·phase.
  const cosA = 1 - 2 * phase;
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const sun = body
    .clone()
    .addScaledVector(new Vector3(sinA, 0, -cosA), 3 * AU);
  return { body, sun };
}

function brightnessOf(point: BodyPoint): number {
  return point.mesh.material.uniforms.uBrightness!.value as number;
}

describe('точка-билборд при покрытии тела Солнцем', () => {
  // Геометрия штатного вида io-eclipse-from-jupiter: наблюдатель на
  // Юпитере под осью тени Ио, 350 108 км до спутника.
  const IO = { radius: 1821.6, albedo: 0.63, distanceKm: 350_108, sunKm: 5.2 * AU };
  // Кольцеобразное прохождение Фобоса: наблюдатель на Марсе, ~6 800 км.
  const PHOBOS = { radius: 11.267, albedo: 0.071, distanceKm: 6_800, sunKm: 1.524 * AU };
  // Прохождение Венеры по Солнцу: Земля между ними, 0,277 а. е. до Венеры.
  const VENUS = { radius: 6051.8, albedo: 0.689, distanceKm: 0.2767 * AU, sunKm: 0.723 * AU };

  const transits: Array<[string, typeof IO]> = [
    ['Ио, затмевающая Солнце с поверхности Юпитера', IO],
    ['Фобос в кольцеобразном прохождении с Марса', PHOBOS],
    ['Венера на фоне солнечного диска', VENUS],
  ];

  it.each(transits)('%s не рисует светящуюся точку на тёмном силуэте', (_name, body) => {
    const point = new BodyPoint(0xffffff, body.albedo, body.radius);
    const { body: pos, sun } = place(0, body.distanceKm);
    point.update(pos, body.radius, body.sunKm, sun, camera, HEIGHT_PX, 1);

    expect(point.mesh.visible, 'ночная сторона тела не светится').toBe(false);
    expect(brightnessOf(point), 'яркость точки обнулена').toBeLessThanOrEqual(0);
  });

  it('то же тело в полной фазе видно - погаска держится только контрового света', () => {
    const point = new BodyPoint(0xffffff, IO.albedo, IO.radius);
    const { body: pos, sun } = place(1, IO.distanceKm);
    point.update(pos, IO.radius, IO.sunKm, sun, camera, HEIGHT_PX, 1);

    expect(point.mesh.visible).toBe(true);
    expect(brightnessOf(point)).toBeGreaterThan(0);
  });

  it('точке убывает плавно: близко к новолунию - тише, и без разрыва на пределе фотометрии', () => {
    const point = new BodyPoint(0xffffff, IO.albedo, IO.radius);
    const light = (phase: number) => {
      const { body: pos, sun } = place(phase, IO.distanceKm);
      point.update(pos, IO.radius, IO.sunKm, sun, camera, HEIGHT_PX, 1);
      return point.mesh.visible ? brightnessOf(point) : 0;
    };

    // 0,002…0,015 - зона гашения: на её старте точки нет, к концу фотометрия
    // выходит на прежний пол. Пол соответствия 0,015, так что выше него
    // гашение обязано кончиться: иначе в кадре появится скачок.
    expect(light(0.0015)).toBe(0);
    expect(light(0.005)).toBeLessThan(light(0.015) * 0.5);
    expect(light(0.015)).toBeGreaterThan(light(0.05) * 0.5);
  });
});
