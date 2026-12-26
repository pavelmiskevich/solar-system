import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { distanceInRadii, expectNoErrors, openScene, waitForArrival } from './helpers';

/**
 * Ступень размеров тел в ссылке (#252).
 *
 * Клавиша `M` меняет кадр не только тем, что тела растут: вместе с ними растут
 * орбиты спутников и качка Земли вокруг барицентра, а координаты камеры адрес
 * хранит уже снятыми при новой ступени. Поэтому потерянный множитель - это не
 * «планеты стали меньше», а другой кадр: та же свободная точка, в которой
 * человек стоял в трёх радиусах от тела, без своей ступени оказывается в
 * десятках радиусов от него.
 *
 * Отсюда и способ проверки: раздуть вид, взять из адреса ссылку, открыть её
 * заново и спросить у сцены, тот же ли это кадр, - и следом проверить, что
 * следующее нажатие `M` продолжает лестницу, а не начинает её заново.
 */

/** Ступень множителя, на которой стоит сцена. */
const exaggerationOf = (page: Page) =>
  page.evaluate(() => window.sim.system.getSizeExaggeration() as number);

/** Расстояние от камеры до центра тела, км: его-то и ломает потерянная ступень. */
const distanceInKm = (page: Page, id: string) =>
  page.evaluate((bodyId) => {
    const body = window.sim.system.find(bodyId);
    return body ? (window.sim.flight.worldPosition.distanceTo(body.worldPosition) as number) : Number.NaN;
  }, id);

/** Дождаться, пока адрес перепишется: он обновляется раз в полсекунды. */
async function waitForParam(page: Page, name: string, value?: string): Promise<void> {
  await page.waitForFunction(
    ([param, want]) => {
      const got = new URLSearchParams(window.location.search).get(param as string);
      return want === null ? got !== null : got === want;
    },
    [name, value ?? null] as const,
    { timeout: 20_000 },
  );
}

/**
 * Открыть ссылку новой страницей той же сцены.
 *
 * Старая закрывается до этого: две сцены на программном рендерере делят одни
 * ядра, и вторая открывалась бы так долго, что тест упирался в свой предел.
 */
async function openLink(context: BrowserContext, url: string): Promise<[Page, string[]]> {
  const page = await context.newPage();
  const errors = await openScene(page, { url });
  return [page, errors];
}

/**
 * Тот же кадр, а не то же число в адресе: отношение расстояния до и после
 * перезагрузки. Допуск в полпромилля покрывает округление самого адреса
 * (километры и три знака радиусов) и не оставляет шанса потерянной ступени -
 * без неё отношение ушло бы в разы.
 */
function expectSameFrame(after: number, before: number, what: string): void {
  const ratio = after / before;
  expect(ratio, `${what}: до ${before}, после ${after}`).toBeCloseTo(1, 3);
}

test.describe('свободный полёт по ссылке', () => {
  test('кадр возвращается со своей ступенью, и следующее M ведёт лестницу дальше', async ({
    page,
    context,
  }) => {
    const errors = await openScene(page);

    await page.keyboard.press('KeyP');
    await page.keyboard.press('KeyM');
    await page.keyboard.press('KeyM');
    expect(await exaggerationOf(page)).toBe(100);

    await waitForParam(page, 'm', '100');
    await waitForParam(page, 'x');

    const shared = page.url();
    const radii = await distanceInRadii(page, 'sun');
    await page.close();

    const [opened, reopened] = await openLink(context, shared);

    expect(await exaggerationOf(opened), 'ступень из ссылки не вернулась').toBe(100);
    await expect(opened.locator('#hud')).toContainText('×100');
    expectSameFrame(await distanceInRadii(opened, 'sun'), radii, 'расстояние в радиусах Солнца');

    await opened.keyboard.press('KeyM');
    expect(await exaggerationOf(opened), 'лестница после ссылки началась заново').toBe(1000);

    expectNoErrors([...errors, ...reopened]);
    await opened.close();
  });

  test('ступень ×1000 возвращается из ссылки, и следующее M замыкает цикл на ×1', async ({
    page,
    context,
  }) => {
    const errors = await openScene(page);

    await page.keyboard.press('KeyP');
    await page.keyboard.press('KeyM');
    await page.keyboard.press('KeyM');
    await page.keyboard.press('KeyM');
    expect(await exaggerationOf(page)).toBe(1000);

    await waitForParam(page, 'm', '1000');
    await waitForParam(page, 'x');

    const shared = page.url();
    const radii = await distanceInRadii(page, 'sun');
    await page.close();

    const [opened, reopened] = await openLink(context, shared);

    expect(await exaggerationOf(opened), 'ступень ×1000 из ссылки не вернулась').toBe(1000);
    await expect(opened.locator('#hud')).toContainText('×1000');
    expectSameFrame(await distanceInRadii(opened, 'sun'), radii, 'расстояние в радиусах Солнца');

    await opened.keyboard.press('KeyM');
    expect(await exaggerationOf(opened), 'после ×1000 цикл не вернулся на ×1').toBe(1);

    expectNoErrors([...errors, ...reopened]);
    await opened.close();
  });
});

test.describe('вид вокруг тела по ссылке', () => {
  test('раздутая Земля возвращается раздутой, со своим расстоянием в километрах', async ({
    page,
    context,
  }) => {
    const errors = await openScene(page);

    await page.evaluate(() => window.sim.travelTo('earth'));
    await waitForArrival(page, 'earth');
    await page.keyboard.press('KeyP');
    await page.keyboard.press('KeyM');
    expect(await exaggerationOf(page)).toBe(10);

    await waitForParam(page, 'm', '10');
    await waitForParam(page, 'b', 'earth');

    const shared = page.url();
    const km = await distanceInKm(page, 'earth');
    await page.close();

    const [opened, reopened] = await openLink(context, shared);

    expect(await exaggerationOf(opened), 'ступень из ссылки не вернулась').toBe(10);
    expectSameFrame(await distanceInKm(opened, 'earth'), km, 'расстояние до Земли, км');
    await expect(opened.locator('#hud')).toContainText('×10');
    expect(await opened.evaluate(() => window.sim.frame.targetId)).toBe('earth');

    await opened.keyboard.press('KeyM');
    expect(await exaggerationOf(opened), 'лестница после ссылки началась заново').toBe(100);
    await waitForParam(opened, 'm', '100');

    expectNoErrors([...errors, ...reopened]);
    await opened.close();
  });
});

test.describe('ссылка без ступени', () => {
  test('старая ссылка и значение вне лестницы открывают настоящие размеры', async ({
    page,
    context,
  }) => {
    await openScene(page);
    await waitForParam(page, 'x');

    const old = new URL(page.url());
    old.searchParams.delete('m');
    const junk = new URL(page.url());
    junk.searchParams.set('m', '7');

    await page.close();

    for (const url of [old.toString(), junk.toString()]) {
      const [opened, errors] = await openLink(context, url);

      expect(await exaggerationOf(opened), url).toBe(1);
      const hud = (await opened.locator('#hud').textContent()) ?? '';
      expect(hud, `${url}: HUD показывает ступень там, где её нет`).not.toMatch(/×\d/);
      expectNoErrors(errors);

      await opened.close();
    }
  });
});
