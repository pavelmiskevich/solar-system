import { expect, test } from '@playwright/test';

import {
  distanceInRadii,
  EVENT_ROWS_TIMEOUT_MS,
  expectNoErrors,
  openScene,
  waitForFrames,
} from './helpers';

/**
 * Парад планет в списке событий.
 *
 * Юнит-тесты проверяют дату и дугу, а здесь - то, что видно человеку: строка
 * есть в списке, щелчок по ней останавливает время на нужном моменте и
 * разворачивает камеру так, что названные планеты действительно в кадре.
 *
 * Последнее юнит-тестом недостижимо. Между углами вида и картинкой лежит вся
 * сцена: плавающее начало координат, разбор состояния и постановка камеры.
 * Ошибка в любом из трёх оставит даты верными, а кадр - пустым.
 */

test.describe('парад планет', () => {
  test('при выборе парада после увеличения тел камера остаётся вне Земли', async ({ page }) => {
    const errors = await openScene(page, { url: '/?d=2026-01-01T00:00:00Z&p=1&lang=ru' });
    const scale = () => page.evaluate(() => window.sim.system.getSizeExaggeration());
    const sunRadius = () => page.evaluate(() => window.sim.sun.visualRadius);
    const realSun = await sunRadius();
    await page.keyboard.press('KeyM');
    await page.keyboard.press('KeyM');
    expect(await scale()).toBe(100);

    await page.keyboard.press('KeyE');
    const parade = page.locator('[data-event^="planet-parade"][data-event$="2026-04-20T12"]');
    await expect(parade).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
    await parade.click();
    await waitForFrames(page, 3);
    expect(await distanceInRadii(page, 'earth')).toBeCloseTo(20, 2);
    expect(await scale()).toBe(1);
    expect(await sunRadius()).toBe(realSun);

    // После возврата к ×1 клавиша M должна продолжить с ×10, а не с ×1000.
    await page.keyboard.press('KeyM');
    expect(await scale()).toBe(10);
    expect(await sunRadius()).toBe(realSun * 10);
    expectNoErrors(errors);
  });

  test('строка есть в списке и названа числом планет', async ({ page }) => {
    const errors = await openScene(page);
    await page.keyboard.press('KeyE');

    const parade = page.locator('[data-event^="planet-parade"]').first();
    await expect(parade).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    // В названии - сколько планет, в пояснении - дуга и сторона неба.
    await expect(parade).toContainText('Парад планет');
    await expect(parade.locator('.views-hint')).toContainText(/в дуге \d+°/);
    await expect(parade.locator('.views-hint')).toContainText(/(утреннего|вечернего) неба|обе стороны/);

    expectNoErrors(errors);
  });

  test('щелчок останавливает время на моменте парада', async ({ page }) => {
    await openScene(page);
    await page.keyboard.press('KeyE');

    const parade = page.locator('[data-event^="planet-parade"]').first();
    await expect(parade).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const caption = (await parade.locator('.views-hint').textContent()) ?? '';
    await parade.click();
    await waitForFrames(page, 5);

    // Парад - положение, а не процесс: при сутках в секунду он разошёлся бы
    // на глазах, и человек увидел бы уже не то, что обещано в строке.
    await expect(page.locator('#hud')).toContainText('пауза');

    // Дата сцены - та самая, что стояла в строке.
    const listed = caption.slice(0, caption.indexOf(' г.,'));
    await expect(page.locator('#hud')).toContainText(listed);
  });

  test('все названные планеты оказываются в кадре', async ({ page }) => {
    await openScene(page);
    await page.keyboard.press('KeyE');

    const parade = page.locator('[data-event^="planet-parade"]').first();
    await expect(parade).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const caption = (await parade.locator('.views-hint').textContent()) ?? '';
    await parade.click();
    await waitForFrames(page, 5);

    const measured = await page.evaluate(() => {
      const sim = window.sim;
      const camera = sim.viewport.camera;

      // Направление взгляда и направления на тела берутся в координатах
      // отрисовки, где камера стоит в начале: мировые координаты здесь не
      // годятся вовсе - плавающее начало сдвигает сцену каждый кадр.
      const forward = new (sim.flight.worldPosition.constructor)(0, 0, -1).applyQuaternion(
        camera.quaternion,
      );

      const ids = ['mercury', 'venus', 'mars', 'jupiter', 'saturn'];
      const angles: Record<string, number> = {};

      for (const id of ids) {
        const body = sim.system.find(id);
        const direction = body.renderPosition
          ? body.renderPosition.clone().normalize()
          : body.group.position.clone().normalize();
        angles[id] = (Math.acos(Math.min(1, forward.dot(direction))) * 180) / Math.PI;
      }

      return {
        angles,
        earthBehind: forward.dot(sim.system.find('earth').group.position.clone().normalize()) < 0,
        fov: camera.fov,
      };
    });

    // Участники парада названы в той же строке списка, по которой щёлкнули.
    const named = (
      [
        ['Меркурий', 'mercury'],
        ['Венера', 'venus'],
        ['Марс', 'mars'],
        ['Юпитер', 'jupiter'],
        ['Сатурн', 'saturn'],
      ] as const
    )
      .filter(([russian]) => caption.includes(russian))
      .map(([, id]) => id);

    expect(named.length).toBeGreaterThanOrEqual(3);

    for (const id of named) {
      // Половина поля зрения по вертикали: тело за этим углом в кадр не попало
      // бы даже краем.
      expect(measured.angles[id], id).toBeLessThan(measured.fov / 2);
    }

    // Смотрим с Земли наружу, а не на Землю: иначе парад остался бы за спиной.
    expect(measured.earthBehind).toBe(true);
  });

  test('широкий парад 22 октября 2028 влезает в кадр в обоих форматах экрана', async ({
    page,
  }) => {
    // Окно телефона: вертикальное поле 55° даёт здесь горизонтальное около 27°,
    // а дуга парада занимает 44° - без подбора кадра трое из четверых останутся
    // за краем (issue #255).
    await page.setViewportSize({ width: 390, height: 844 });
    // Открываем сцену за сутки до парада и на паузе: список строится от нынешней
    // даты, а без паузы секунды загрузки сами проматывают её дальше парада
    // (в сутках в секунду и минута загрузки - месяц сцены).
    const errors = await openScene(page, { url: '/?d=2028-10-21T12:00:00Z&p=1' });
    await page.keyboard.press('KeyE');

    // Дата в строке - короткая, «22 окт. 2028 г., 14:23».
    const parade = page
      .locator('[data-event^="planet-parade"]')
      .filter({ hasText: /22 окт\. 2028/ });
    await expect(parade).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const caption = (await parade.locator('.views-hint').textContent()) ?? '';
    const named = (
      [
        ['Меркурий', 'mercury'],
        ['Венера', 'venus'],
        ['Марс', 'mars'],
        ['Юпитер', 'jupiter'],
        ['Сатурн', 'saturn'],
      ] as const
    )
      .filter(([russian]) => caption.includes(russian))
      .map(([, id]) => id);
    expect(named).toHaveLength(4);

    await parade.click();
    await waitForFrames(page, 5);

    const baseFov = () => page.evaluate(() => window.sim.viewport.baseFov as number);

    // Экранная проекция каждого участника: обе координаты в −1..1 и тело
    // впереди камеры. Меряем в координатах отрисовки - плавающее начало
    // сдвигает сцену каждый кадр.
    const measure = () =>
      page.evaluate((ids: string[]) => {
        const sim = window.sim;
        const camera = sim.viewport.camera;
        const forward = new (sim.flight.worldPosition.constructor)(0, 0, -1).applyQuaternion(
          camera.quaternion,
        );

        const out: Record<string, { x: number; y: number; front: boolean }> = {};
        for (const id of ids) {
          const body = sim.system.find(id);
          const direction = (
            body.renderPosition ? body.renderPosition : body.group.position
          ).clone();
          const point = direction.clone().project(camera);
          out[id] = { x: point.x, y: point.y, front: forward.dot(direction.normalize()) > 0 };
        }
        return out;
      }, named);

    // В портрете поле зрения обязано расшириться сверх обычных 55°.
    expect(await baseFov(), 'портрет раздвигает поле зрения').toBeGreaterThan(55);
    const portrait = await measure();
    for (const id of named) {
      const point = portrait[id];
      expect(point, `${id} (портрет 390 × 844)`).toBeDefined();
      if (!point) continue;
      expect(point.front, `${id} перед камерой (портрет 390 × 844)`).toBe(true);
      expect(point.x, `${id} по X (портрет 390 × 844)`).toBeGreaterThanOrEqual(-1);
      expect(point.x, `${id} по X (портрет 390 × 844)`).toBeLessThanOrEqual(1);
      expect(point.y, `${id} по Y (портрет 390 × 844)`).toBeGreaterThanOrEqual(-1);
      expect(point.y, `${id} по Y (портрет 390 × 844)`).toBeLessThanOrEqual(1);
    }

    // Поворот в ландшафт - без повторного щелчка по строке: поле возвращается к 55°.
    await page.setViewportSize({ width: 1280, height: 600 });
    await waitForFrames(page, 5);
    expect(await baseFov(), 'ландшафт возвращает обычное поле 55°').toBe(55);
    const landscape = await measure();
    for (const id of named) {
      const point = landscape[id];
      expect(point, `${id} (ландшафт 1280 × 600)`).toBeDefined();
      if (!point) continue;
      expect(point.front, `${id} перед камерой (ландшафт 1280 × 600)`).toBe(true);
      expect(point.x, `${id} по X (ландшафт 1280 × 600)`).toBeGreaterThanOrEqual(-1);
      expect(point.x, `${id} по X (ландшафт 1280 × 600)`).toBeLessThanOrEqual(1);
      expect(point.y, `${id} по Y (ландшафт 1280 × 600)`).toBeGreaterThanOrEqual(-1);
      expect(point.y, `${id} по Y (ландшафт 1280 × 600)`).toBeLessThanOrEqual(1);
    }

    // Обратно в портрет - подбор снова расширяет поле; затем взятие рулей обязано
    // вернуть обычные 55° и больше не реагировать на resize.
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForFrames(page, 5);
    expect(await baseFov(), 'возврат в портрет снова раздвигает поле').toBeGreaterThan(55);

    await page.keyboard.press('KeyW');
    await waitForFrames(page, 3);
    expect(await baseFov(), 'уход с парада клавишей полёта возвращает 55°').toBe(55);

    expectNoErrors(errors);
  });
});
