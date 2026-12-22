import { expect, test, type Page } from '@playwright/test';

import { openScene, waitForFrames } from './helpers';

/**
 * Открыть сцену и заморозить адаптивное качество на полном разрешении: на
 * программном рендерере оно срезает разрешение само, и плотность буфера
 * менялась бы посреди проверки.
 */
async function openAtFullResolution(page: Page): Promise<void> {
  await openScene(page);
  await page.evaluate(() => {
    window.sim.quality.update = () => false;
    window.sim.viewport.setResolutionScale(1);
  });
}

/** Что знает сцена о плотности пикселей: буфер, bloom и точки звёзд. */
async function sizes(page: Page) {
  return page.evaluate(() => {
    const sim = window.sim;
    return {
      ratio: sim.viewport.renderer.getPixelRatio() as number,
      composer: sim.viewport.composer.renderTarget1.width as number,
      bloom: sim.viewport.bloom.renderTargetsHorizontal[0].width as number,
      stars: sim.starfield.points.material.uniforms.uPixelRatio.value as number,
      asteroids: sim.asteroids.points.material.uniforms.uPixelRatio.value as number,
    };
  });
}

for (const scale of [1, 2]) {
  test.describe(`плотность пикселей ${scale}`, () => {
    test.use({ deviceScaleFactor: scale, viewport: { width: 1200, height: 800 } });

    test('bloom считается от буфера композитора, а не от размера в точках CSS', async ({
      page,
    }) => {
      // Первый уровень bloom - половина буфера: так его строит сам
      // UnrealBloomPass. Прежде лишний вызов задавал половину размера в
      // точках CSS, и на плотности 2 свечение считалось вчетверо грубее.
      await openAtFullResolution(page);
      const now = await sizes(page);

      expect(now.composer).toBe(1200 * scale);
      expect(now.bloom).toBe(now.composer / 2);
    });
  });
}

test.describe('смена плотности пикселей', () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 1200, height: 800 } });

  /*
   * Окно переехало на экран с плотностью 1, размер окна тот же. Headless
   * Chromium такой переезд изобразить не умеет: плотность через CDP меняется,
   * но ни resize, ни запрос по плотности при этом не срабатывают. Поэтому
   * плотность подменяется в самой странице, а событие посылается руками - по
   * одному на каждый путь, которым смена доходит до сцены в браузере.
   */
  async function moveToDensityOne(page: Page, signal: 'resize' | 'density'): Promise<void> {
    await page.evaluate((how) => {
      Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
      if (how === 'resize') window.dispatchEvent(new Event('resize'));
      else (window.sim.viewport as unknown as { onDensityChange: () => void }).onDensityChange();
    }, signal);
    await waitForFrames(page, 2);
  }

  for (const signal of ['resize', 'density'] as const) {
    test(`звёзды и астероиды следуют за плотностью буфера (${signal})`, async ({ page }) => {
      await openAtFullResolution(page);
      const before = await sizes(page);
      expect(before.ratio).toBe(2);
      expect(before.stars).toBe(2);
      expect(before.asteroids).toBe(2);

      await moveToDensityOne(page, signal);

      const after = await sizes(page);
      expect(after.ratio).toBe(1);
      expect(after.composer).toBe(1200);
      expect(after.bloom).toBe(600);
      expect(after.stars).toBe(1);
      expect(after.asteroids).toBe(1);
    });
  }

  test('срез разрешения качеством уменьшает и точки: на экране они того же размера', async ({
    page,
  }) => {
    await openAtFullResolution(page);
    await page.evaluate(() => window.sim.viewport.setResolutionScale(0.75));

    const now = await sizes(page);
    expect(now.ratio).toBeCloseTo(1.5);
    expect(now.stars).toBeCloseTo(1.5);
    expect(now.asteroids).toBeCloseTo(1.5);
  });
});

/*
 * Точки-билборды далёких планет и нижняя граница короны Солнца считают
 * угловой размер делением на переданную высоту кадра. Если передать высоту
 * буфера в физических пикселях, на Retina билборды вдвое мельче, а при
 * срезе качества внезапно вырастают - звёзды так не делают: их размер в
 * шейдере умножается на uPixelRatio и привязан к CSS-пикселям.
 */

/**
 * Метрики двух билбордов в пересчёте на CSS-пиксель.
 *
 * Абсолютный размер короны выразить нельзя (её геометрия знает константы
 * модуля), поэтому метрика - масштаб, поделённый на угловой радиан кадра:
 * константы сокращаются при сравнении конфигураций, а зависимость от
 * плотности остаётся. Планеты берутся внешними: отCamera в ~30 а.е. их диски
 * заметно меньше пикселя, и нижней границей правит фотометрическая шкала.
 */
async function billboardMetrics(page: Page) {
  return page.evaluate(() => {
    const sim = window.sim;
    const fovRad = (sim.viewport.camera.fov * Math.PI) / 180;
    const radiansPerPixel = fovRad / sim.viewport.renderer.domElement.clientHeight;

    const coronaDistance = sim.sun.group.position.length();
    const coronaMetric = (sim.sun.corona.scale.x * (1 / radiansPerPixel)) / coronaDistance;

    for (const id of ['jupiter', 'saturn', 'uranus', 'neptune']) {
      const point = sim.system.find(id)?.point;
      if (!point?.mesh.visible) continue;
      return {
        id,
        planetPx: point.mesh.scale.x / point.mesh.position.length() / radiansPerPixel,
        coronaMetric,
      };
    }
    throw new Error('ни одна внешняя планета не рисуется точкой');
  });
}

test.describe('билборды Солнца и планет живут в CSS-пикселях', () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 1200, height: 800 } });

  test('плотность пикселей и ступень качества не меняют их размер', async ({ page }) => {
    await openAtFullResolution(page);
    // Часы прочь: планеты за прогоны не сдвигаются, и метрики совпадают
    // вплоть до цифр порядка машинного epsilon.
    await page.evaluate(() => {
      window.sim.clock.paused = true;
      // 30 а.е. от Солнца: естественная корона там ~0,4 пикселя, и нижней
      // границе 2,5 пикселя есть что делать; внешние планеты - точки.
      window.sim.lookAt([30 * 1.496e8, 0, 0]);
    });
    await waitForFrames(page, 3);
    const atDensity2 = await billboardMetrics(page);

    // Тот же приём, что выше: headless не умеет переезд между экранами,
    // плотность подменяется в странице, событие посылается руками.
    await page.evaluate(() => {
      Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
      window.dispatchEvent(new Event('resize'));
    });
    await waitForFrames(page, 3);
    const atDensity1 = await billboardMetrics(page);
    expect(atDensity1.id).toBe(atDensity2.id);

    await page.evaluate(() => window.sim.viewport.setResolutionScale(0.75));
    await waitForFrames(page, 3);
    const atQualityCut = await billboardMetrics(page);

    // На дефектной базе отношения равны 2 и 4/3: размер привязан к буферу.
    expect(atDensity1.planetPx / atDensity2.planetPx).toBeCloseTo(1, 6);
    expect(atDensity1.coronaMetric / atDensity2.coronaMetric).toBeCloseTo(1, 6);
    expect(atQualityCut.planetPx / atDensity1.planetPx).toBeCloseTo(1, 6);
    expect(atQualityCut.coronaMetric / atDensity1.coronaMetric).toBeCloseTo(1, 6);
  });
});
