import { expect, test } from '@playwright/test';

import { SCENARIOS } from '../src/data/scenarios';

import { distanceInRadii, expectNoErrors, openScene, waitForFrames } from './helpers';

/**
 * Готовые виды.
 *
 * Проверяется то, что обещано списком: щелчок по строке приводит камеру к
 * названному телу и не роняет ошибок. Красоту кадра проверить нечем - она
 * смотрится глазами, и снимки каждого вида лежат в описании работы.
 */

/** Что должно оказаться под камерой после каждого вида. */
const EXPECTED: Record<string, string> = {
  'earth-moon': 'earth',
  'jupiter-moons': 'jupiter',
  'saturn-rings-edge': 'saturn',
  'solar-eclipse': 'earth',
  'lunar-eclipse': 'moon',
  'io-shadow': 'jupiter',
  earthshine: 'moon',
  'inner-system': 'sun',
  'uranus-tilt': 'uranus',
};

test.describe('готовые виды', () => {
  test('список открывается кнопкой и клавишей V', async ({ page }) => {
    await openScene(page);

    // Именно эта панель: в колонке рядом стоит такая же со списком событий.
    const panel = page.locator('[data-panel="views"]');
    await expect(panel).toHaveClass(/closed/);
    await expect(panel.locator('.views-row')).toHaveCount(SCENARIOS.length);

    await page.getByRole('button', { name: /Виды/ }).click();
    await expect(panel).not.toHaveClass(/closed/);

    await page.keyboard.press('KeyV');
    await expect(panel).toHaveClass(/closed/);

    await page.keyboard.press('KeyV');
    await expect(panel).not.toHaveClass(/closed/);

    // Свёрнутая панель не должна ловить мышь: иначе она перехватывала бы
    // клики по небу в своём углу, а её самой не видно.
    await page.keyboard.press('KeyV');
    expect(
      await panel.locator('.views-list').evaluate((node) => getComputedStyle(node).pointerEvents),
    ).toBe('none');
  });

  for (const [id, body] of Object.entries(EXPECTED)) {
    test(`вид «${id}» доводит камеру до тела ${body}`, async ({ page }) => {
      const errors = await openScene(page);

      await page.getByRole('button', { name: /Виды/ }).click();
      await page.locator(`[data-scenario="${id}"]`).click();

      // Перелёт занимает секунды модельного времени - но настенных секунд
      // на них уходит тем больше, чем реже идут кадры. На машине без
      // видеокарты те же семь секунд перелёта растягиваются на полминуты,
      // поэтому срок здесь тот же, что у общего помощника ожидания прилёта.
      await page.waitForFunction(() => window.sim.travel.isActive === false, null, {
        timeout: 60_000,
      });
      await waitForFrames(page, 3);

      // Привязка к системе отсчёта тоже ждётся, а не снимается сразу: вид
      // ставит камеру, а подхватывает её кадровый цикл, и на загруженной
      // машине между одним и другим проходит больше трёх кадров. Отсюда
      // падение «targetId: null» в полном прогоне при зелёном одиночном.
      await page.waitForFunction((id) => window.sim.frame.targetId === id, body, {
        timeout: 20_000,
      });

      // Камера встала на расстоянии, которое задал вид, а не на том, куда
      // её ставит обычный перелёт: у каждого вида своё, и 3.4 радиуса среди
      // них нет ни одного.
      const radii = await distanceInRadii(page, body);
      const plannedView = SCENARIOS.find((scenario) => scenario.id === id)!.state.view;
      // Каждый проверяемый вид привязан к телу; свободных (с поверхности) здесь
      // нет - их проверяет отдельный сквозной тест, где нет расстояния в радиусах.
      if (plannedView.kind !== 'body') throw new Error(`вид ${id} обязан быть привязан к телу`);
      const planned = plannedView.radii;

      expect(radii, `вид ${id} привёл камеру не туда`).toBeCloseTo(planned, 0);

      expectNoErrors(errors);
    });
  }
});
