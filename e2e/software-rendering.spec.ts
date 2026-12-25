import { expect, test } from '@playwright/test';

import { swiftShaderOptions } from './browser';
import { openScene } from './helpers';

// Параметры запуска браузера задаются для всего файла. Остальные тесты
// рендеринга в Windows должны по-прежнему пользоваться видеокартой.
test.use({ launchOptions: swiftShaderOptions });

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
