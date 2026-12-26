import { expect, test, type Page } from '@playwright/test';
import {
  emptyScreenPoint,
  expectNoErrors,
  openScene,
  pauseAt,
  waitForArrival,
  waitForFrames,
} from './helpers';

/**
 * Перелёт при захваченной мыши.
 *
 * Захват мыши - свободный полёт с прицелом: курсора нет, им нельзя ни тащить
 * орбиту, ни крутить колесо рядом с прилетевшим телом. Поэтому любое событие,
 * которое забирает камеру у полёта - перелёт по выбору, экскурсия, - обязано
 * вернуть курсор. До правки (#281) захват переживал и то и другое: прицел
 * оставался, протаскивание и колесо слушались полёта, а не орбиты.
 *
 * Файл отделён от navigation.spec.ts ради одной строки ниже: захваты ловит
 * только полный Chromium - в облегчённом headless-shell под Linux браузер
 * после захвата сам шлёт потоки синтетических мышиных событий (см.
 * hover-locked.spec.ts, задача #100). Канал выбирается на весь файл, и в
 * navigation.spec.ts его не поменять, не угробив половину suites.
 */
test.use({ channel: 'chromium' });

const pointerLocked = (page: Page) => page.evaluate(() => document.pointerLockElement !== null);

test.describe('перелёт при захваченной мыши', () => {
  test('щелчок по телу под прицелом снимает захват, а по прибытии работают протаскивание и колесо', async ({
    page,
  }) => {
    const errors = await openScene(page);
    await pauseAt(page, '2026-11-14T12:00:00Z');

    // Встать так, чтобы Земля держала середину кадра: под прицелом, которым
    // человек целятся при захваченной мыши, - центр, а не курсор.
    await page.evaluate(() => window.sim.goTo('earth'));
    await waitForFrames(page, 2);

    // Захват - как руками: щелчок по пустому небу.
    const sky = await emptyScreenPoint(page);
    await page.mouse.click(sky.x, sky.y);
    await expect.poll(() => pointerLocked(page)).toBe(true);

    const box = (await page.locator('#viewport canvas').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    // Курсор возвращён сразу, не по прибытии: до тела лететь секунды, и всё
    // это время человек без курсора - заложник прицела.
    await expect.poll(() => pointerLocked(page)).toBe(false);
    expect(await page.evaluate(() => window.sim.travel.targetId)).toBe('earth');

    await waitForArrival(page, 'earth');
    expect(await page.evaluate(() => window.sim.orbit.isActive)).toBe(true);

    // Протаскивание осматривает тело, а не игнорируется захватом.
    const facing = await page.evaluate(() => window.sim.orbit.azimuthAngle as number);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 6; i += 1) await page.mouse.move(box.x + box.width / 2 + i * 24, box.y + box.height / 2);
    await page.mouse.up();
    await expect
      .poll(
        async () =>
          Math.abs((await page.evaluate(() => window.sim.orbit.azimuthAngle as number)) - facing),
        { message: 'протаскивание не поворачивает тело' },
      )
      .toBeGreaterThan(0.2);

    // Колесо приближает тело, а не разгоняет несуществующий полёт.
    const before = await page.evaluate(() => window.sim.orbit.radius as number);
    await page.mouse.wheel(0, -240);
    await expect
      .poll(() => page.evaluate(() => window.sim.orbit.radius as number), {
        message: 'колесо не приближает',
      })
      .toBeLessThan(before * 0.98);

    expectNoErrors(errors);
  });

  test('экскурсия, начатая при захваченной мыши, возвращает курсор', async ({ page }) => {
    const errors = await openScene(page);

    await page.evaluate(() => window.sim.flight.requestLook());
    await expect.poll(() => pointerLocked(page)).toBe(true);

    await page.keyboard.press('KeyT');

    await expect.poll(() => page.evaluate(() => window.sim.tour.isActive)).toBe(true);
    await expect.poll(() => pointerLocked(page)).toBe(false);

    expectNoErrors(errors);
  });
});
