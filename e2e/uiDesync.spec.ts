import { expect, test, type Page } from '@playwright/test';

import { expectNoErrors, openScene, pauseAt, waitForFrames } from './helpers';

/**
 * Согласованность состояния интерфейса (#296).
 *
 * Один и тот же поступок, сделанный клавишей и кнопкой, обязан оставлять сцену
 * в одном состоянии: закрытая справка не должна обрывать перелёт, а закрытая
 * плашка поздравления - снимать орбитальный режим. Рядом то, что показывает
 * состояние, которого у сцены уже нет: подсветка прерванного перелёта,
 * подсказка управления после закрытой плашки, подсказки переключателей единиц
 * и поле даты, зажатое краем диапазона.
 */

/** Сколько строк подсвечено как выбранные в каждом из трёх списков. */
async function activeRows(page: Page): Promise<{ bodies: number; views: number; events: number }> {
  return page.evaluate(() => ({
    bodies: document.querySelectorAll('#bodies-list .active').length,
    views: document.querySelectorAll('#views-list .active').length,
    events: document.querySelectorAll('#events-list .active').length,
  }));
}

/**
 * Кадр смотрит в пустоту: щелчок по небу не должен унести камеру к телу,
 * иначе вместо «взял мышь» тест получил бы перелёт.
 */
async function aimAtEmptySky(page: Page): Promise<void> {
  await page.evaluate(() => window.sim.lookAt([0, 0, -4e10], [0, 0, -1e11]));
  await waitForFrames(page, 5);
}

/**
 * Позиция элемента в порядке разметки среди тех, куда встаёт фокус: 0 - самое
 * начало страницы. `-1` - фокус на элементе, который в обход не попадает.
 */
async function focusOrder(page: Page): Promise<number> {
  return page.evaluate(() => {
    const items = [
      ...document.querySelectorAll<HTMLElement>('button, a[href], input, select, [tabindex]'),
    ].filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.closest('[inert]') &&
        element.getBoundingClientRect().height > 0,
    );
    return items.indexOf(document.activeElement as HTMLElement);
  });
}

/**
 * Открывает сцену по адресу с поздравлением, оставив плашку на экране.
 *
 * `openScene` по умолчанию закрывает справку клавишей Esc, а та закрывает и
 * плашку. Справку здесь трогать не надо: адрес с поздравлением убирает её сам,
 * ещё до того как плашка появилась.
 */
async function openSceneWithGreeting(page: Page, url: string): Promise<string[]> {
  const errors = await openScene(page, { url, keepHelp: true });
  await expect(page.locator('#greeting-card')).toBeVisible();
  return errors;
}

/**
 * Отпускает мышь, которую забрал щелчок по пустому небу.
 *
 * Пока холст держит захват, все щелчки достаются ему, и кнопка поверх кадра
 * клика не увидит.
 */
async function releaseMouse(page: Page): Promise<void> {
  await page.evaluate(() => document.exitPointerLock?.());
  await expect
    .poll(() => page.evaluate(() => document.pointerLockElement === null))
    .toBe(true);
}

test.describe('Esc поверх сцены', () => {
  test('закрытая клавишей справка не прерывает перелёт и не гасит подсветку', async ({ page }) => {
    const errors = await openScene(page);

    // Далёкая цель: перелёт к Нептуну длится секунды, и проверка заведомо
    // приходится на его середину, а не на конец.
    await page.evaluate(() => window.sim.travelTo('neptune'));
    await expect.poll(() => page.evaluate(() => window.sim.travel.isActive)).toBe(true);
    expect((await activeRows(page)).bodies, 'цель не подсвечена').toBe(1);

    await page.keyboard.press('KeyH');
    await expect(page.locator('#help')).not.toHaveClass(/closed/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#help')).toHaveClass(/closed/);

    // Ровно то же самое оставляет кнопка ✕: перелёт летит, цель подсвечена.
    expect(await page.evaluate(() => window.sim.travel.isActive)).toBe(true);
    expect(await activeRows(page)).toEqual({ bodies: 1, views: 0, events: 0 });

    expectNoErrors(errors);
  });

  test('закрытая клавишей плашка оставляет орбитальный режим', async ({ page }) => {
    const errors = await openSceneWithGreeting(page, '/?greeting=primer&b=earth&r=3&az=0&el=0');

    await expect.poll(() => page.evaluate(() => window.sim.orbit.isActive)).toBe(true);

    await page.keyboard.press('Escape');
    await expect(page.locator('#greeting-card')).toHaveCount(0);
    // Крестик открытки орбитальный режим не трогает - и клавиша не должна.
    expect(await page.evaluate(() => window.sim.orbit.isActive)).toBe(true);

    expectNoErrors(errors);
  });
});

test.describe('перелёт поверх поздравления', () => {
  test('перелёт убирает плашку, надпись на небе и поздравление из адреса', async ({ page }) => {
    const errors = await openSceneWithGreeting(page, '/?greeting=primer');

    expect(await page.evaluate(() => window.sim.inscription.isShown)).toBe(true);

    await page.evaluate(() => window.sim.travelTo('mars'));
    await waitForFrames(page, 5);

    await expect(page.locator('#greeting-card')).toHaveCount(0);
    expect(await page.evaluate(() => window.sim.inscription.isShown)).toBe(false);
    // Поздравление кончилось - адрес обязан отпустить и `greeting=`, и сутки
    // надписи: иначе перезагрузка вернула бы вид, к которому камера уже не летит.
    await expect.poll(() => page.url()).not.toContain('greeting=');

    expectNoErrors(errors);
  });

  test('прерванный клавишей перелёт гасит подсветку во всех списках', async ({ page }) => {
    const errors = await openScene(page);

    await page.keyboard.press('KeyV');
    const row = page.locator('[data-scenario="uranus-tilt"]');
    await expect(row).toBeVisible();
    await row.click();
    await expect.poll(() => page.evaluate(() => window.sim.travel.isActive)).toBe(true);
    expect((await activeRows(page)).views, 'вид не подсвечен').toBe(1);

    await page.keyboard.press('KeyW');
    await waitForFrames(page, 3);

    expect(await page.evaluate(() => window.sim.travel.isActive)).toBe(false);
    // Перелёт вёл готовый вид, а гасла только подсветка тела: строка вида
    // обещала бы камеру, к которой уже никто не летит.
    expect(await activeRows(page)).toEqual({ bodies: 0, views: 0, events: 0 });

    expectNoErrors(errors);
  });

  test('подсказка не остаётся висеть после закрытия плашки', async ({ page }) => {
    const errors = await openSceneWithGreeting(page, '/?greeting=primer');

    await aimAtEmptySky(page);

    // Щелчок по пустому небу во время поздравления: человек взял мышь.
    await page.mouse.click(650, 120);
    await waitForFrames(page, 3);
    await releaseMouse(page);

    // Плашка стояла на месте подсказки; закрываясь, она возвращает её на экран.
    await page.locator('#greeting-card .greeting-close').click();
    await expect(page.locator('#greeting-card')).toHaveCount(0);
    const hintIsShown = () =>
      page.evaluate(() => !document.getElementById('hint')!.classList.contains('hidden'));
    expect(await hintIsShown(), 'плашка ушла, а подсказка не вернулась').toBe(true);

    // И первый же щелчок по небу гасит её снова - слушатель переживает плашку.
    await page.mouse.click(650, 120);
    await expect.poll(hintIsShown, 'подсказка осталась после щелчка').toBe(false);
    await releaseMouse(page);

    expectNoErrors(errors);
  });
});

test.describe('фокус после закрытых карточек', () => {
  test('Esc из справки, открытой поверх поддержки, возвращает фокус в начало', async ({ page }) => {
    const errors = await openScene(page);

    await page.locator('.support-toggle').click();
    await expect(page.locator('#support')).not.toHaveClass(/closed/);

    // Справка открылась клавишей поверх поддержки и закрыла её: кнопка поддержки
    // стала инертной, и вернуться на неё нельзя.
    await page.keyboard.press('KeyH');
    await expect(page.locator('#help')).not.toHaveClass(/closed/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#help')).toHaveClass(/closed/);

    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body))
      .toBe(true);

    await page.keyboard.press('Tab');
    // Точка отсчёта Tab - начало страницы, а не кнопка в закрытой поддержке:
    // иначе первый же Tab уходил в середину разметки, минуя половину интерфейса.
    expect(await focusOrder(page), 'Tab начался не с начала страницы').toBe(0);

    expectNoErrors(errors);
  });
});

test.describe('виджеты, показывающие общее состояние', () => {
  test('подсказка у всех переключателей единиц следует общему выбору', async ({ page }) => {
    const errors = await openScene(page);

    const titles = () =>
      page
        .locator('.unit-toggle')
        .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).title));

    const before = await titles();
    expect(before.length, 'переключателей единиц нет на экране').toBeGreaterThanOrEqual(2);
    expect(new Set(before).size, 'подсказки разошлись ещё до переключения').toBe(1);

    await page.locator('.unit-toggle').first().click();

    const after = await titles();
    // Единицы на все места одни, а подсказок у них столько, сколько показаний:
    // после щелчка обновиться обязаны все, а не тот, по кому попали.
    expect(new Set(after).size, `подсказки разошлись: ${after.join(' / ')}`).toBe(1);
    expect(after[0]).not.toBe(before[0]);

    expectNoErrors(errors);
  });

  test('поле даты показывает дату, зажатую краем диапазона', async ({ page }) => {
    // Поле даты стоит в справке, а часы тут же ставятся на паузу: сравнение
    // поля с бегущей датой зависело бы от того, успел ли кадр пройти сутки.
    const errors = await openScene(page, { keepHelp: true });
    await page.keyboard.press('KeyP');

    const field = page.locator('.date-input');
    await expect(field).toBeVisible();

    // Год вне диапазона: часы зажмут его нижней границей, а поле, пока оно
    // в фокусе, само не обновляется - обязано показать то, на чём встала сцена.
    await field.fill('0010-01-01T00:00');
    await waitForFrames(page, 3);

    const shown = await field.inputValue();
    const clock = await page.evaluate(() => window.sim.clock.date.toISOString().slice(0, 16));
    expect(shown.slice(0, 16), `поле показывает ${shown}, сцена - ${clock}`).toBe(clock);
    expect(Number(shown.slice(0, 4)), 'поле осталось с набранным годом').toBeGreaterThanOrEqual(1600);

    expectNoErrors(errors);
  });

  test('на ровной минуте поле даты не перезаписывается каждый кадр', async ({ page }) => {
    // Браузер хранит `datetime-local` без нулевых секунд: на ровной минуте
    // значение поля короче строки, которую показывает сцена. Сравнение обязано
    // учитывать это, иначе на каждой ровной минуте панель сочтёт поле чужим и
    // будет писать его заново 60 раз в секунду, трогая поле без надобности (#296).
    const errors = await openScene(page, { keepHelp: true });
    await pauseAt(page, '2026-08-14T12:00:00Z');

    // Счётчик записей в `value` самого поля: запись равного значения глазами
    // не видна, а контракт панели именно в том, что записей нет.
    await page.evaluate(() => {
      const field = document.querySelector('.date-input') as HTMLInputElement;
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
      let writes = 0;
      Object.defineProperty(field, 'value', {
        get() {
          return desc.get!.call(this);
        },
        set(value) {
          writes += 1;
          desc.set!.call(this, value);
        },
      });
      (window as unknown as { __dateWrites: () => number }).__dateWrites = () => writes;
    });

    await waitForFrames(page, 30);
    expect(
      await page.evaluate(() => (window as unknown as { __dateWrites: () => number }).__dateWrites()),
      'поле даты перезаписывалось, хотя в нём стоит то же время',
    ).toBe(0);

    expectNoErrors(errors);
  });
});
