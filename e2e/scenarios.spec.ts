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

  /**
   * Масштаб тел в начале перелёта к виду (#251).
   *
   * Вид задаёт дистанцию в радиусах, а перелёт переводил её в километры один
   * раз - против радиуса на старте. Нажатая в начале перелёта клавиша M
   * раздувает тела в десять раз, и прежнее расстояние становится 0.3 нового
   * радиуса: прибытие - внутри планеты, а орбитальный режим с её края
   * отодвигает камеру до своего минимума (1.15 радиуса вместо трёх).
   */
  test('смена масштаба тел в начале перелёта оставляет вид на его радиусах', async ({
    page,
  }) => {
    const errors = await openScene(page, { url: '/?d=2026-01-01T00:00:00Z&b=earth&r=3&az=0&el=0&p=1' });

    await page.getByRole('button', { name: /Виды/ }).click();
    await page.locator('[data-scenario="solar-eclipse"]').click();
    // Тот же шаг, что в репродукции: M сразу после выбора вида, ×1 → ×10.
    await page.keyboard.press('KeyM');

    await page.waitForFunction(() => window.sim.travel.isActive === false, null, { timeout: 60_000 });
    await waitForFrames(page, 3);

    const arrival = await distanceInRadii(page, 'earth');
    expect(arrival, 'прибытие не в трёх радиусах ×10').toBeCloseTo(3, 0);

    // После стабилизации орбитальный режим не должен уводить камеру: на
    // дефекте он поднимал её до своего минимума - 1.15 радиуса.
    await waitForFrames(page, 30);
    expect(await distanceInRadii(page, 'earth'), 'расстояние уплыло после прибытия').toBeCloseTo(3, 0);

    // Привязку ждём так же, как в тесте выше по файлу: она наступает через
    // несколько кадров после прибытия, и адрес с `r` появляется только с ней.
    await page.waitForFunction((id) => window.sim.frame.targetId === id, 'earth', { timeout: 20_000 });
    // Адрес отражает вид: тот же r, что задал вид, а не 0.893 из репродукции.
    expect(new URL(page.url()).searchParams.get('r')).toMatch(/^3(\.\d+)?$/);

    expectNoErrors(errors);
  });
});
