import { expect, test, type Page } from '@playwright/test';

import { expectNoErrors, frameLight, openScene, waitForFrames } from './helpers';

/**
 * Затмение глазами наблюдателя на планете.
 *
 * Обычные затмения в этих тестах смотрят на тень снаружи: камера висит над
 * планетой и видит чёрное пятно на её диске. Здесь - обратная точка: камера
 * стоит на самой планете, под осью тени, и смотрит вверх, на Солнце, которое
 * закрывает спутник. И снова меряются пиксели: закрыто Солнце или нет, решают
 * в шейдере, наружу это не выходит.
 *
 * Сравнение всегда с контрольным кадром: та же точка наблюдения чуть в стороне
 * от оси тени, где спутник уже не накрывает Солнце. Тёмный центр сам по себе
 * ничего не значит - небосвод и без затмения черен; значение имеет разность.
 */

/** Момент наибольшей фазы: тень Ио на Юпитере, Солнце почти в зените. */
const IO_MAXIMUM = '2026-08-13T13:35:57Z';
/** Кольцеобразное прохождение Фобоса по Солнцу. */
const PHOBOS_MAXIMUM = '2026-08-08T04:38:38Z';

/** Насколько отойти от оси тени в контрольной точке, км. */
const IO_ASIDE_KM = 3000;
const PHOBOS_ASIDE_KM = 60;

interface Vec {
  x: number;
  y: number;
  z: number;
}

/**
 * Точка на высоте наблюдения, куда упирается ось тени, - или null, если ось
 * проходит мимо планеты. Расчёт здесь свой, прямой: тест проверяет картинку
 * независимой геометрией, а не тем же кодом, который проверяет.
 */
async function axisPoint(page: Page, date: string, caster: string, target: string): Promise<Vec | null> {
  return page.evaluate(
    ({ date, caster, target }) => {
      const sim = window.sim;
      sim.setDate(date);
      sim.clock.paused = true;

      const s = sim.system.find(caster).worldPosition;
      const t = sim.system.find(target);
      const h = t.worldPosition;

      const L = Math.hypot(s.x, s.y, s.z) || 1;
      const a = { x: s.x / L, y: s.y / L, z: s.z / L };

      const radius = t.visualRadius + 200;
      const along = h.x * a.x + h.y * a.y + h.z * a.z;
      const c = h.x * h.x + h.y * h.y + h.z * h.z - radius * radius;
      const discriminant = along * along - c;
      if (discriminant < 0) return null;

      const t0 = along - Math.sqrt(discriminant);
      return { x: a.x * t0, y: a.y * t0, z: a.z * t0 };
    },
    { date, caster, target },
  );
}

/** Встать в точку на высоте наблюдения и смотреть на Солнце; выждать exposure. */
async function lookAtSunFrom(page: Page, point: Vec, fovDeg = 6): Promise<void> {
  await page.evaluate(
    ({ point, fovDeg }) => {
      const sim = window.sim;
      sim.viewport.baseFov = fovDeg;
      sim.lookAt([point.x, point.y, point.z], [0, 0, 0]);
    },
    { point, fovDeg },
  );

  // Экспозиция подтягивается полторы секунды; без паузы мерили бы полпути.
  await page.waitForTimeout(2500);
  await waitForFrames(page, 3);
}

/** Точка на том же расстоянии от центра планеты, но в стороне от оси тени. */
async function asideOf(page: Page, point: Vec, km: number): Promise<Vec> {
  return page.evaluate(({ point, km }) => {
    const r = Math.hypot(point.x, point.y, point.z);
    const n = { x: point.x / r, y: point.y / r, z: point.z / r };
    // Любое направление, перпендикулярное оси: берём координатную ось,
    // наименее выровненную с n, - иначе векторное произведение вырождается.
    const base =
      Math.abs(n.x) < 0.5 ? { x: 1, y: 0, z: 0 } : Math.abs(n.y) < 0.5 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
    let p = {
      x: n.y * base.z - n.z * base.y,
      y: n.z * base.x - n.x * base.z,
      z: n.x * base.y - n.y * base.x,
    };
    const L = Math.hypot(p.x, p.y, p.z) || 1;
    p = { x: p.x / L, y: p.y / L, z: p.z / L };
    const shifted = { x: point.x + p.x * km, y: point.y + p.y * km, z: point.z + p.z * km };
    const k = r / Math.hypot(shifted.x, shifted.y, shifted.z);
    return { x: shifted.x * k, y: shifted.y * k, z: shifted.z * k };
  }, { point, km });
}

test.describe('затмение с поверхности планеты', () => {
  test('готовый вид ставит наблюдателя на Юпитер, и там Ио закрывает Солнце', async ({
    page,
  }) => {
    const errors = await openScene(page);

    await page.getByRole('button', { name: /Виды/ }).click();
    await page.locator('[data-scenario="io-eclipse-from-jupiter"]').click();
    await page.waitForTimeout(1500);
    await waitForFrames(page, 3);

    // Камеру ставит на саму планету: до центра Юпитера чуть больше его
    // радиуса, а не три радиуса, как у наружного облёта.
    const altitude = await page.evaluate(() => {
      const sim = window.sim;
      const jupiter = sim.system.find('jupiter');
      const d = sim.flight.worldPosition.distanceTo(jupiter.worldPosition);
      return d / jupiter.visualRadius;
    });
    expect(altitude).toBeGreaterThan(1);
    expect(altitude).toBeLessThan(1.2);

    // Вид на Солнце близок к зениту, поэтому в кадре только небо: тёмное
    // пятно в центре может значить только одно - спутник на Солнце. Но
    // чернота сама по себе не доказательство (небо черно и без затмения),
    // так что рядом ставим контроль: та же точка в 3 000 км от оси тени,
    // где Ио уходит за край солнечного диска и небо вспыхивает.
    const axis = await axisPoint(page, IO_MAXIMUM, 'io', 'jupiter');
    expect(axis, 'ось тени Ио должна упираться в Юпитер').not.toBeNull();

    // Положение - сверка с точкой, посчитанной в обход сцены: вид с округлён
    // до точности адреса, поэтому расходиться им положено на доли метра.
    const deviation = await page.evaluate(
      (point) => {
        const p = window.sim.flight.worldPosition;
        return Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z);
      },
      axis!,
    );
    expect(deviation, 'вид поставил наблюдателя не на ось тени').toBeLessThan(1);

    // Приближение - только зумом, без перестановки: кадр меряют там же, куда
    // поставил щелчок по виду, а не там, куда поставил тест.
    await page.evaluate(() => {
      window.sim.viewport.baseFov = 6;
    });
    await page.waitForTimeout(2500);
    await waitForFrames(page, 3);
    const eclipsed = await frameLight(page, 0.03, 6);

    await lookAtSunFrom(page, await asideOf(page, axis!, IO_ASIDE_KM));
    const control = await frameLight(page, 0.03, 6);

    expect(control.red, 'вне оси тени Солнце с Юпитера ярко видно').toBeGreaterThan(40);
    // Угловой радиус Ио вшестеро больше солнечного и вдвое больше короны:
    // закрыто всё, что светит, - центр кадра чернее контроля в десятки раз.
    expect(eclipsed.red).toBeLessThan(control.red * 0.15);
    expect(eclipsed.min).toBeLessThan(control.min * 0.25);

    expectNoErrors(errors);
  });

  test('с Марса Фобос оставляет тёмный диск внутри кольца света', async ({ page }) => {
    const errors = await openScene(page);

    const axis = await axisPoint(page, PHOBOS_MAXIMUM, 'phobos', 'mars');
    expect(axis, 'ось тени Фобоса должна упираться в Марс').not.toBeNull();

    // Солнце с Марса почти вдвое больше Фобоса, поэтому тот не закрывает его:
    // посреди сияния остаётся чёрный диск, и это кольцеобразное затмение.
    // fov 6°: Фобос ~12 px, солнечный диск ~21 px, корона ~73 px.
    await lookAtSunFrom(page, axis!);
    const centre = await frameLight(page, 0.017, 3);
    const ring = await frameLight(page, 0.06, 6);

    await lookAtSunFrom(page, await asideOf(page, axis!, PHOBOS_ASIDE_KM));
    const control = await frameLight(page, 0.017, 3);

    // Контроль - тот же вид в стороне от оси: там в центре кадра Солнце
    // целиком, и самых тёмных пикселей почти нет.
    expect(control.min, 'вне оси тени центр кадра - солнечный диск').toBeGreaterThan(100);
    // А на оси в центре кадра - тело: даже с учётом ореола вокруг Фобоса
    // заметно темнее, чем Солнце на том же месте в паре десятков километров.
    expect(centre.min).toBeLessThan(control.min * 0.5);
    expect(centre.red).toBeLessThan(control.red * 0.6);
    // И при этом вокруг диска светло: затмение кольцеобразное, не полное.
    expect(ring.red, 'кольцо света вокруг Фобоса').toBeGreaterThan(40);

    expectNoErrors(errors);
  });

  test('когда ось тени проходит мимо планеты, встать некуда', async ({ page }) => {
    await openScene(page);

    // В день максимума ось на Юпитере, а спустя полсуток Ио уходит так,
    // что тень проходит мимо: наблюдателю на поверхности смотреть некуда.
    expect(await axisPoint(page, IO_MAXIMUM, 'io', 'jupiter')).not.toBeNull();
    expect(await axisPoint(page, '2026-08-14T06:00:00Z', 'io', 'jupiter')).toBeNull();
    expect(await axisPoint(page, '2026-08-13T01:00:00Z', 'io', 'jupiter')).toBeNull();
  });
});
