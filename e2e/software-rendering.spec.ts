import { expect, test } from '@playwright/test';

import { swiftShaderOptions } from './browser';
import { openScene } from './helpers';

// Параметры запуска браузера задаются для всего файла. Остальные тесты
// рендеринга в Windows должны по-прежнему пользоваться видеокартой.
test.use({ launchOptions: swiftShaderOptions });

// Единственная спека GPU-прогона, где сцену рисует процессор. На Windows
// Chromium с --use-angle=swiftshader компилирует шейдеры на CPU: старт идёт
// десятки секунд на свободной машине и больше четырёх минут под рабочим фоном,
// поэтому проверка падает сроком даже с щедрыми бюджетами (#341 - замер в
// комментарии к ишью). Сценарий «посетитель без видеокарты» от этого не теряется:
// тот же код CI гоняет на Linux, где SwiftShader стартует мгновенно, и в локальном
// программном прогоне (SOLAR_SWIFTSHADER=1), где эта спека штатна. Пропускаем
// только Windows-прогон на видеокарте - ради его стабильной зелёности.
// Условие - отражение useGpu в playwright.config.ts: там GPU-прогон, тут пропуск.
test.skip(process.platform === 'win32' && !process.env.CI && process.env.SOLAR_SWIFTSHADER !== '1',
  'программный рендерер на Windows стартует минутами (#341); покрыт CI и SOLAR_SWIFTSHADER=1');

test('на программном рендерере сцена начинает без сглаживания', async ({ page }) => {
  // CI рисует через SwiftShader - тот же путь, что у посетителя без
  // видеокарты. Сглаживание там роняет кадр до единиц в секунду, и сцена
  // обязана узнать это сама, а не ждать, пока заметит адаптивное качество.
  await openScene(page);

  const start = await page.evaluate(() => ({
    software: window.sim.viewport.softwareRendered as boolean,
    level: window.sim.quality.levelIndex as number,
    samples: window.sim.viewport.composer.renderTarget1.samples as number,
  }));

  expect(start.software).toBe(true);
  expect(start.level).toBeGreaterThanOrEqual(1);
  expect(start.samples).toBe(0);
});
