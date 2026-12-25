import { expect, test, type Page } from '@playwright/test';
import {
  EVENT_ROWS_TIMEOUT_MS,
  expectNoErrors,
  openScene,
  pauseAt,
  recordCaptions,
  touchGesture,
  waitForArrival,
  waitForFrames,
  type Point,
} from './helpers';

/** Подпись остановки: она же подсказка внизу экрана. */
const caption = (page: Page) => page.locator('#hint:not(.hidden)');

test.describe('экскурсия', () => {
  /**
   * Остановки маршрута - в том порядке, в каком их ведёт `TourController`.
   *
   * Имена берутся здесь, а не считываются из страницы: маршрут, сокращённый
   * или переставленный в `src/camera/tour.ts`, обязан быть замечен именно как
   * изменение маршрута, а не как само собой разумеющееся.
   */
  const ROUTE = [
    'sun',
    'mercury',
    'venus',
    'earth',
    'moon',
    'mars',
    'jupiter',
    'saturn',
    'uranus',
    'neptune',
    'pluto',
  ];

  test('проходит все точки маршрута и завершается', async ({ page }) => {
    // Восемь секунд у каждой из одиннадцати остановок - это минута настенного
    // времени, а на машине без видеокарты и больше: шаг модельного времени
    // ограничен сверху, и кадры редки. Стоянку укорачивает поле `dwellSeconds`,
    // для этого и сделанное. Прежнее ускорение множило на десять весь `dt`, а
    // тем же шагом экскурсия отмеряет и срок перелёта: через две секунды
    // первого же взлёта таймер доходил до двадцати, экскурсия отменялась, не
    // посмотрев ни одной остановки, - и проверка `isActive === false`
    // оказывалась зелёной ровно потому, что маршрут оборвался.
    test.setTimeout(420_000);

    const errors = await openScene(page);
    await pauseAt(page, '2026-08-14T12:00:00Z');

    // За порядком остановок следит сама страница: `stop` - это то тело, к
    // которому экскурсия летит или у которого стоит, и записывается оно каждый
    // кадр, пока идёт `update`. Отмерять стоянки секундомером бессмысленно: на
    // загруженной машине те же доли секунды модельного времени длятся втрое
    // дольше настенного.
    await page.evaluate(() => {
      const tour = window.sim.tour;
      tour.dwellSeconds = 0.5;

      const seen: string[] = [];
      (window as unknown as { tourStops: string[] }).tourStops = seen;
      const update = tour.update.bind(tour);
      tour.update = (dt: number) => {
        const stop = tour.stop as string | null;
        if (stop && seen.at(-1) !== stop) seen.push(stop);
        update(dt);
      };
    });

    await page.keyboard.press('KeyT');
    expect(await page.evaluate(() => window.sim.tour.isActive)).toBe(true);

    // Триста шестьдесят секунд: одиннадцать перелётов по две-семь секунд плюс
    // стоянки, и всё это модельным временем, которое на медленной машине
    // идёт медленнее настенного. Прежние двести сорок были запасом в две
    // секунды: на CI весь тест шёл 4m12s, и из них на сам опрос пришлось
    // 238 с. Runner чуть медленнее уронил бы проверку молча - не потому, что
    // маршрут сломался, а потому, что машине не хватило времени.
    await expect
      .poll(() => page.evaluate(() => window.sim.tour.isActive), { timeout: 360_000 })
      .toBe(false);

    // Главное - не то, что экскурсия кончилась: она кончается и брошенная на
    // первом же перелёте. Кончиться она должна маршрутом.
    const visited = await page.evaluate(() => (window as unknown as { tourStops: string[] }).tourStops);
    expect(visited.join(' → '), 'экскурсия прошла не весь маршрут').toBe(ROUTE.join(' → '));

    expectNoErrors(errors);
  });

  test('нажатие клавиши прерывает её немедленно', async ({ page }) => {
    await openScene(page);

    await page.keyboard.press('KeyT');
    expect(await page.evaluate(() => (window as any).sim.tour.isActive)).toBe(true);

    await page.keyboard.press('KeyW');
    await waitForFrames(page, 2);

    expect(await page.evaluate(() => (window as any).sim.tour.isActive)).toBe(false);
  });

  test('стрелки переводят по остановкам, не досматривая текущую', async ({ page }) => {
    const errors = await openScene(page);

    await page.keyboard.press('KeyT');
    await expect(caption(page)).toContainText('Солнце', { timeout: 60_000 });

    // Запоминаем все подписи, какие успеют показаться. По ним и видно, что
    // остановки пропущены: у брошенной остановки подписи не бывает вовсе -
    // она появляется только по прибытии.
    const captionsSeen = await recordCaptions(page);

    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');

    await expect(caption(page)).toContainText('Земля', { timeout: 60_000 });
    expect(await page.evaluate(() => window.sim.tour.isActive)).toBe(true);

    const shown = (await captionsSeen()).join(' | ');
    // Сначала - что список вообще собрался: пустой прошёл бы любые проверки
    // на отсутствие, ничего не проверив.
    expect(shown).toContain('Солнце');
    expect(shown).toContain('Земля');
    // И главное: через Меркурий и Венеру экскурсия прошла, ни на одной не
    // задержавшись, - будь иначе, их подписи оказались бы здесь же.
    expect(shown).not.toContain('Меркурий');
    expect(shown).not.toContain('Венера');

    // Шаг назад возвращает на предыдущую остановку.
    await page.keyboard.press('ArrowLeft');
    await expect(caption(page)).toContainText('Венера', { timeout: 60_000 });

    expectNoErrors(errors);
  });
});

/**
 * Выбор зрителя кончает экскурсию.
 *
 * Всё начинается с первой остановки: там экскурсия уже рассказывает и
 * поворачивает тело сама, и именно оттуда она потом уводит камеру к
 * следующей, если её не остановить.
 */
test.describe('экскурсия уступает зрителю', () => {
  async function startAtSun(page: Page): Promise<void> {
    await page.keyboard.press('KeyT');
    await expect(caption(page)).toContainText('Солнце', { timeout: 60_000 });
  }

  /** Экскурсия кончилась вся: и в сцене, и на экране. */
  async function expectTourOver(page: Page): Promise<void> {
    await expect
      .poll(() => page.evaluate(() => window.sim.tour.isActive))
      .toBe(false);
    await expect(page.locator('#hint')).toHaveClass(/hidden/);
    await expect(page.getByRole('button', { name: 'Экскурсия ▶' })).toBeVisible();
  }

  /**
   * Камера стоит у выбранного тела и никуда не собирается.
   *
   * Одного прибытия мало: экскурсия, оставшись жить, дала бы долететь и
   * увела бы камеру позже, досмотрев свою остановку. Поэтому после прибытия
   * ещё три десятка кадров, и за них никто не должен начать новый перелёт.
   */
  async function expectStaysAt(page: Page, id: string): Promise<void> {
    await waitForArrival(page, id);
    await waitForFrames(page, 30);
    expect(
      await page.evaluate(() => ({
        travel: window.sim.travel.isActive,
        frame: window.sim.frame.targetId,
      })),
    ).toEqual({ travel: false, frame: id });
  }

  test('выбор тела в списке', async ({ page }) => {
    const errors = await openScene(page);
    await startAtSun(page);

    await page.getByRole('button', { name: 'Тела ☰' }).click();
    await page
      .locator('.bodies-row')
      .filter({ has: page.locator('.name', { hasText: /^Нептун$/ }) })
      .click();

    await expectTourOver(page);
    await expectStaysAt(page, 'neptune');
    expectNoErrors(errors);
  });

  test('выбор тела на перелёте к остановке', async ({ page }) => {
    const errors = await openScene(page);

    // Список открыт заранее: перелёт к Солнцу длится секунды, и тратить их
    // на кнопку незачем.
    await page.getByRole('button', { name: 'Тела ☰' }).click();

    // Сразу после запуска экскурсия летит к Солнцу. Её отмена обрывает
    // перелёт - и не должна оборвать тот, что заказал зритель.
    await page.keyboard.press('KeyT');
    await page.waitForFunction(() => window.sim.travel.targetId === 'sun');

    await page
      .locator('.bodies-row')
      .filter({ has: page.locator('.name', { hasText: /^Марс$/ }) })
      .click();

    await expectTourOver(page);
    await expectStaysAt(page, 'mars');
    expectNoErrors(errors);
  });

  test('выбор готового вида', async ({ page }) => {
    const errors = await openScene(page);
    await startAtSun(page);

    await page.getByRole('button', { name: /Виды/ }).click();
    await page.locator('[data-scenario="uranus-tilt"]').click();

    await expectTourOver(page);
    await expectStaysAt(page, 'uranus');
    expectNoErrors(errors);
  });

  test('выбор события', async ({ page }) => {
    const errors = await openScene(page);
    await startAtSun(page);

    await page.keyboard.press('KeyE');
    const eclipse = page.locator('[data-event^="solar-eclipse"]').first();
    await expect(eclipse).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
    await eclipse.click();

    await expectTourOver(page);
    await expectStaysAt(page, 'earth');
    expectNoErrors(errors);
  });

  test('протаскивание мышью поворачивает тело, а не переводит остановку', async ({ page }) => {
    const errors = await openScene(page);
    await startAtSun(page);

    // Движение горизонтальное и далеко за порогом свайпа: пальцем такое
    // перевело бы экскурсию к Меркурию. Мышью это осмотр.
    await page.mouse.move(450, 300);
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(450 - i * 25, 302);
    await page.mouse.up();

    await expectTourOver(page);
    await expectStaysAt(page, 'sun');
    expectNoErrors(errors);
  });
});

/**
 * Свайп по остановкам.
 *
 * Жест подаётся настоящими касаниями через CDP: Playwright умеет только
 * одиночное касание, а здесь важно именно движение пальца - по нему код и
 * отличает перемотку от осмотра.
 */
test.describe('экскурсия на сенсорном экране', () => {
  test.use({ hasTouch: true, viewport: { width: 420, height: 760 } });

  /** Провести одним пальцем из `from` в `to`. */
  const drag = (page: Page, from: Point, to: Point) => touchGesture(page, [from], [to], 8);

  /** Начать экскурсию, в которой сама она дальше первой остановки не пойдёт. */
  async function startEndlessTour(page: Page): Promise<void> {
    // Раньше «перевёл свайп» и «пришла сама, досмотрев» различали по срокам
    // и подписям: подпись показывается по прибытии, и у перемотанной
    // остановки её быть не должно. Но на загруженной машине каждый свайп
    // через CDP шёл дольше перелёта к Меркурию, его подпись успевала
    // показаться, и проверка падала при исправных свайпах. С бесконечной
    // стоянкой сроки не нужны: любой шаг вперёд сделал свайп.
    await page.evaluate(() => {
      window.sim.tour.dwellSeconds = Infinity;
    });
    await page.keyboard.press('KeyT');
    await expect(caption(page)).toContainText('Солнце', { timeout: 60_000 });
  }

  /**
   * Три свайпа подряд ведут на три остановки вперёд, каждый - сразу, не
   * дожидаясь ни прибытия, ни конца рассказа.
   *
   * Свайп срабатывает на первом же сдвиге сверх порога и на этом тратится,
   * так что каждый перевод - отдельное касание, отдельный вызов drag.
   */
  async function swipeThreeStops(page: Page, from: Point): Promise<void> {
    for (const stop of ['mercury', 'venus', 'earth']) {
      await drag(page, from, { x: 80, y: 386 });
      await expect
        .poll(() => page.evaluate(() => window.sim.tour.stop), {
          message: `после свайпа экскурсия должна идти к ${stop}`,
        })
        .toBe(stop);
    }

    await expect(caption(page)).toContainText('Земля', { timeout: 60_000 });
    expect(await page.evaluate(() => window.sim.tour.isActive)).toBe(true);
  }

  test('горизонтальные свайпы переводят по остановкам, не досматривая их', async ({ page }) => {
    const errors = await openScene(page);
    await startEndlessTour(page);
    await swipeThreeStops(page, { x: 320, y: 380 });
    expectNoErrors(errors);
  });

  test('свайп, начатый на подписи тела, тоже переводит по остановкам', async ({ page }) => {
    // Подписи лежат поверх холста, и касание подписи холст не видит. Какая
    // подпись окажется под пальцем в проверке выше, решает положение планет
    // на сегодня: в один день свайп пропадал через раз, в другой ни разу.
    //
    // Настоящую подпись под палец не подгадать - у Солнца диск закрывает
    // кадр, а подписи прячутся под кнопками. Поэтому подпись кладётся под
    // палец нарочно: элемент с тем же классом, по которому приложение и
    // отличает подпись от холста, туда, где начинается свайп. Сцена его не
    // двигает, и все три свайпа начинаются на нём.
    const errors = await openScene(page);
    await startEndlessTour(page);

    const from = { x: 320, y: 380 };
    const onLabel = await page.evaluate(({ x, y }) => {
      const real = document.querySelector<HTMLElement>('.label')!;
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = 'подпись под пальцем';
      Object.assign(label.style, {
        position: 'absolute',
        left: `${x - 60}px`,
        top: `${y - 20}px`,
        width: '120px',
        height: '40px',
        transform: 'none',
        opacity: '1',
        pointerEvents: 'auto',
      });
      real.parentElement!.appendChild(label);
      return document.elementFromPoint(x, y) === label;
    }, from);
    expect(onLabel, 'под пальцем должна оказаться подпись, а не холст').toBe(true);

    await swipeThreeStops(page, from);
    expectNoErrors(errors);
  });

  /*
   * Путь протаскивания не переживает свой жест (#282).
   *
   * Поворот пальцем оставляет за собой путь, по которому подавитель щелчков
   * узнаёт конец протаскивания, - но само касательное протаскивание щелчка не
   * даёт, и гасить ему нечего. Во время экскурсии касание осмотру не
   * отдаётся и путь не обнуляется, поэтому первый щелчок тапа списывался на
   * прежний жест: экскурсия обрывалась, а тело под пальцем не отзывалось.
   */
  test('тап по телу после поворота пальцем долетает до него', async ({ page }) => {
    const errors = await openScene(page);

    await drag(page, { x: 200, y: 260 }, { x: 210, y: 520 });

    await startEndlessTour(page);
    // Экскурсия пришла и стоит у Солнца: его диск держит середину кадра.
    expect(await page.evaluate(() => window.sim.tour.stop)).toBe('sun');

    await page.touchscreen.tap(210, 380);

    await expect.poll(() => page.evaluate(() => window.sim.travel.targetId)).toBe('sun');
    expect(await page.evaluate(() => window.sim.tour.isActive)).toBe(false);

    expectNoErrors(errors);
  });

  test('вертикальное протаскивание по-прежнему обрывает её', async ({ page }) => {
    const errors = await openScene(page);

    await page.keyboard.press('KeyT');
    await expect(caption(page)).toContainText('Солнце', { timeout: 60_000 });

    await drag(page, { x: 210, y: 250 }, { x: 216, y: 560 });

    await expect
      .poll(() => page.evaluate(() => window.sim.tour.isActive), { timeout: 30_000 })
      .toBe(false);

    expectNoErrors(errors);
  });
});
