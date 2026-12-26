import { expect, test, type Page } from '@playwright/test';

import {
  distanceInRadii,
  EVENT_ROWS_TIMEOUT_MS,
  expectNoErrors,
  frameLight,
  openScene,
  waitForArrival,
  waitForFrames,
  waitForStableExposure,
} from './helpers';

/**
 * Ближайшие события.
 *
 * Юнит-тесты уже сверили даты со справочниками; здесь проверяется другое -
 * доходит ли найденное до экрана и приводит ли кнопка «перейти» туда, где
 * событие действительно видно. Последнее нельзя проверить числами: тень живёт
 * в шейдере, и остаётся смотреть на пиксели.
 */

const panel = '[data-event]';
/** Сама панель: свёрнутая, она оставляет строки в разметке, и судить надо по ней. */
const aside = '[data-panel="events"]';

/** Что страница поручала фоновым потокам. */
interface WorkerLog {
  /** Адреса скриптов созданных потоков. */
  created: string[];
  requests: number;
  replies: number;
}

/**
 * Вести журнал фоновых потоков страницы с самой загрузки: конструктор
 * `Worker` подменяется обёрткой, которая считает созданные потоки, запросы к
 * ним и ответы от них.
 */
async function logWorkers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log: WorkerLog = { created: [], requests: 0, replies: 0 };
    (window as unknown as { workerLog: WorkerLog }).workerLog = log;

    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      log.requests += 1;
      return (post as (...a: unknown[]) => void).apply(this, args);
    };
    window.Worker = new Proxy(Worker, {
      construct(target, args: ConstructorParameters<typeof Worker>) {
        const worker = new target(...args);
        log.created.push(String(args[0]));
        worker.addEventListener('message', () => (log.replies += 1));
        return worker;
      },
    });
  });
}

async function workerLog(page: Page): Promise<WorkerLog> {
  return page.evaluate(() => (window as unknown as { workerLog: WorkerLog }).workerLog);
}

test.describe('ближайшие события', () => {
  test('список открывается клавишей E и кнопкой', async ({ page }) => {
    const errors = await openScene(page);

    const rows = page.locator(panel);
    await expect(rows).toHaveCount(0);
    await expect(page.locator(aside)).toHaveClass(/closed/);

    await page.keyboard.press('KeyE');
    // Список считается при первом открытии: пять лет поиска занимают доли
    // секунды, и до появления строк проходит заметное время.
    await expect(rows.first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const count = await rows.count();
    // За пять лет событий этих родов набирается несколько десятков. Точное
    // число зависит от сегодняшней даты, и сверять его бессмысленно, а вот
    // порядок величины говорит, что поиск отработал, а не выдал пустоту.
    expect(count).toBeGreaterThan(20);
    expect(count).toBeLessThan(200);

    await page.keyboard.press('KeyE');
    await expect(page.locator(aside)).toHaveClass(/closed/);

    expectNoErrors(errors);
  });

  // Поток поиска может не заработать. Ответа из него тогда не будет никогда,
  // и без запасного пути список навсегда остался бы на «ищу».
  const brokenWorkers = [
    { name: 'скрипт потока не загрузился', response: { status: 500, body: '' } },
    {
      name: 'расчёт в потоке упал',
      response: {
        status: 200,
        contentType: 'text/javascript',
        body: "self.addEventListener('message', () => { throw new Error('поиск упал'); });",
      },
    },
  ];
  for (const broken of brokenWorkers) {
    test(`список заполняется, даже если ${broken.name}`, async ({ page }) => {
      await page.route('**/eventsWorker*', (route) => route.fulfill(broken.response));
      await openScene(page);

      await page.keyboard.press('KeyE');
      await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
      expect(await page.locator(panel).count()).toBeGreaterThan(20);
    });
  }

  test('поиск событий идёт в фоновом потоке', async ({ page }) => {
    // Пять лет поиска идут сотни миллисекунд и на настольной машине, и
    // раньше всё это время стоял кадр: первое открытие списка выглядело как
    // зависание. Теперь поиск в фоновом потоке.
    //
    // Долгие задачи главного потока здесь не мерятся: на программном
    // рендерере сцена и с закрытым списком даёт задачи по 250-330 мс, а
    // поиск в главном потоке давал 345. Предел между ними ничего бы не
    // различал. Проверяется само свойство: запрос ушёл в поток, ответ
    // пришёл оттуда, и по нему собран список.
    await logWorkers(page);
    await openScene(page);

    await page.keyboard.press('KeyE');
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const log = await workerLog(page);
    expect(log.created.some((url) => url.includes('eventsWorker'))).toBe(true);
    expect(log.requests).toBeGreaterThan(0);
    expect(log.replies).toBe(log.requests);
  });

  test('открытый список на высокой скорости времени пересчитывается не чаще раза в три секунды', async ({
    page,
  }) => {
    // На 20 годах в секунду пятилетнее окно поиска проходится за четверть
    // секунды, и открытый список устаревает непрерывно. Раньше он
    // пересчитывался на каждом выходе за окно, прямо в кадре, - и сцена
    // стояла почти всё время.
    //
    // Долгие задачи здесь не мерятся: на этой скорости сцена на программном
    // рендерере даёт задачи по 300 мс и с закрытым списком. Мерится сам
    // пересчёт - сколько поисков ушло в фоновый поток. Пересборки DOM для
    // этого не годятся: на медленном раннере ответ приходит, когда дата уже
    // ушла за окно, и один поиск сворачивается в несколько перестроек
    // списка, даже когда запросы идут строго раз в три секунды.
    await logWorkers(page);
    await openScene(page);
    await page.keyboard.press('KeyE');
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const searchesBefore = (await workerLog(page)).requests;

    await page.evaluate(() => {
      const list = document.querySelector(`[data-panel="events"] .panel-list`)!;
      const log = { rebuilds: 0 };
      (window as unknown as { eventRebuilds: typeof log }).eventRebuilds = log;
      new MutationObserver(() => (log.rebuilds += 1)).observe(list, { childList: true });
      window.sim.clock.timeScale = 20 * 365.25; // сутки модели за секунду
    });
    await page.waitForTimeout(9_000);
    const { rebuilds, requests } = await page.evaluate(() => {
      window.sim.clock.timeScale = 1;
      const w = window as unknown as {
        eventRebuilds: { rebuilds: number };
        workerLog: WorkerLog;
      };
      return { rebuilds: w.eventRebuilds.rebuilds, requests: w.workerLog.requests };
    });

    // За девять секунд - не больше четырёх поисков: первый мог начаться
    // сразу, каждый следующий не раньше чем через три секунды после
    // предыдущего. И хоть один обязателен: на этой скорости список
    // устаревает мгновенно.
    const searches = requests - searchesBefore;
    expect(searches).toBeGreaterThan(0);
    expect(searches).toBeLessThanOrEqual(4);
    // Список не пересобирается на каждом кадре: перестроек за девять секунд
    // меньше, чем было бы при пересчёте в каждом - и при ответе, и при
    // перетасовке строк из прежнего найденного.
    expect(rebuilds).toBeLessThanOrEqual(8);
    // И список при этом живой: в нём строки, а не вечное «ищу».
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
  });

  test('запоздалый ответ поиска не подменяет список пустым состоянием', async ({ page }) => {
    // На медленной машине ответ поиска приходит, когда дата сцены уже ушла за
    // найденное окно: показывать из такого ответа нечего. Прежде между двумя
    // поисками список переписывали пустой строкой - а сказать «событий нет»,
    // когда поиск нашёл целое пятилетнее окно, одно и то же, что соврать.
    //
    // Опоздание здесь не случайное, а сделанное руками: каждый ответ потока
    // задерживается на странице на 1,5 секунды - на скорости 20 лет в секунду
    // это 30 лет модели, надёжнее любого раннера CI.
    await page.addInitScript(() => {
      const delayMs = 1500;
      window.Worker = new Proxy(Worker, {
        construct(target, args: ConstructorParameters<typeof Worker>) {
          const worker = new target(...args);
          const add = Worker.prototype.addEventListener;
          worker.addEventListener = function (
            this: Worker,
            type: string,
            handler: EventListenerOrEventListenerObject | null,
            options?: boolean | AddEventListenerOptions,
          ) {
            if (type === 'message' && typeof handler === 'function') {
              const notify = handler;
              add.call(
                this,
                type,
                (event: Event) => setTimeout(() => notify(event), delayMs),
                options,
              );
              return;
            }
            if (handler) add.call(this, type, handler, options);
          };
          return worker;
        },
      });
    });
    await openScene(page);
    await page.keyboard.press('KeyE');
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    await page.evaluate(() => {
      const list = document.querySelector(`[data-panel="events"] .panel-list`)!;
      const log = { empties: 0 };
      (window as unknown as { eventEmpties: typeof log }).eventEmpties = log;
      new MutationObserver(() => {
        if (!list.querySelector('[data-event]')) log.empties += 1;
      }).observe(list, { childList: true });
      window.sim.clock.timeScale = 20 * 365.25;
    });
    await page.waitForTimeout(9_000);
    const empties = await page.evaluate(() => {
      window.sim.clock.timeScale = 1;
      return (window as unknown as { eventEmpties: { empties: number } }).eventEmpties.empties;
    });
    // Ни одного «нет событий» за девять секунд опозданий: прежние строки
    // переживаются, пока не придёт ответ, на который есть что показать.
    expect(empties).toBe(0);

    // А когда время убавлено, следующий ответ догоняет дату - и первой в
    // списке снова встаёт строка не дальше нескольких часов назад, как в
    // свежем списке.
    //
    // Мера - дата сцены, а не настенное время: девять секунд выше часы шли со
    // скоростью двадцать лет в секунду, и дата уехала на десятилетия вперёд.
    // От `Date.now()` порог оказался бы на сто восемьдесят лет раньше первой
    // строки, и та же строка 2026 года проходила бы её на первом же тике,
    // молчал ли список или нет.
    const sceneTime = (await page.evaluate(() => window.sim.clock.date.getTime())) as number;
    const floor = sceneTime - 4 * 3_600_000;
    await expect
      .poll(
        async () => {
          const key = await page.locator(panel).first().getAttribute('data-event');
          const stamp = /\d{4}-\d{2}-\d{2}T\d{2}$/.exec(key ?? '')?.[0];
          return stamp ? Date.parse(`${stamp}:00:00Z`) : 0;
        },
        { timeout: EVENT_ROWS_TIMEOUT_MS },
      )
      .toBeGreaterThanOrEqual(floor);
  });

  test('в списке есть затмения, противостояния и сближения, и все впереди', async ({ page }) => {
    await openScene(page);
    await page.keyboard.press('KeyE');
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const rows = await page.locator(panel).evaluateAll((nodes) =>
      nodes.map((n) => ({
        id: (n as HTMLElement).dataset.event ?? '',
        group: (n as HTMLElement).dataset.group ?? '',
      })),
    );
    const kinds = rows.map((row) => row.id);

    expect(kinds.some((k) => k.startsWith('solar-eclipse'))).toBe(true);
    expect(kinds.some((k) => k.startsWith('lunar-eclipse'))).toBe(true);
    expect(kinds.some((k) => k.startsWith('opposition'))).toBe(true);
    expect(kinds.some((k) => k.startsWith('conjunction'))).toBe(true);

    // Затмения у других планет - своей группой под всеми остальными: Ио и
    // Фобос дают их каждые сутки-двое, и в общем порядке они заслонили бы
    // ближайшее земное затмение.
    const groups = rows.map((row) => row.group);
    const firstPlanet = groups.indexOf('planets');
    expect(firstPlanet, 'затмений у других планет в списке нет').toBeGreaterThan(0);
    expect(groups.slice(0, firstPlanet).every((g) => g === 'sky')).toBe(true);
    expect(groups.slice(firstPlanet).every((g) => g === 'planets')).toBe(true);
    expect(kinds.slice(firstPlanet).every((k) => k.startsWith('satellite-'))).toBe(true);
    await expect(page.locator(`${aside} .events-heading`)).toHaveText('Затмения у других планет');

    // Ключ строки кончается датой: внутри каждой группы список отсортирован
    // по времени и начинается не раньше нынешнего часа. Ради этого он и
    // называется «ближайшие». Исключение одно: событие, максимум которого
    // прошёл не больше трёх часов назад, ещё идёт и стоит в группе первым.
    // Ещё час - на то, что ключ обрезан до часа.
    for (const group of [kinds.slice(0, firstPlanet), kinds.slice(firstPlanet)]) {
      const dates = group.map((k) => /\d{4}-\d{2}-\d{2}T\d{2}$/.exec(k)?.[0] ?? '');

      expect(dates.every(Boolean)).toBe(true);
      expect(dates).toEqual([...dates].sort());
      const first = Date.parse(`${dates[0]}:00:00Z`);
      expect(first).toBeGreaterThanOrEqual(Date.now() - 4 * 3_600_000);
    }
  });

  test('прошедшие затмения у других планет из открытого списка уходят', async ({ page }) => {
    // От каждого спутника в списке одно ближайшее затмение, у Ио - не дальше
    // двух суток. Раньше список пересчитывался, только когда дата уходила за
    // пятилетнее окно поиска, и строки про Ио висели прошлым годами.
    await openScene(page);
    await page.keyboard.press('KeyP');
    await page.keyboard.press('KeyE');
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    const ioRow = page.locator('[data-event^="satellite-shadow-io-jupiter"]');
    const before = await ioRow.getAttribute('data-event');

    const later = await page.evaluate(() => {
      const date = new Date(window.sim.clock.date.getTime() + 3 * 86_400_000);
      window.sim.clock.date = date;
      return date.getTime();
    });

    // Пересчёт - не чаще раза в три секунды и в фоновом потоке.
    await expect(ioRow).not.toHaveAttribute('data-event', before!, {
      timeout: EVENT_ROWS_TIMEOUT_MS,
    });
    const dates = await page.locator('[data-group="planets"][data-event]').evaluateAll((nodes) =>
      nodes.map((n) => /\d{4}-\d{2}-\d{2}T\d{2}$/.exec((n as HTMLElement).dataset.event ?? '')?.[0]),
    );
    for (const date of dates) {
      expect(Date.parse(`${date}:00:00Z`)).toBeGreaterThanOrEqual(later - 4 * 3_600_000);
    }
  });

  test('переход к полному затмению приводит туда, где видна тень', async ({ page }) => {
    const errors = await openScene(page);
    await page.keyboard.press('KeyE');
    await expect(page.locator(panel).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });

    // Полное солнечное затмение: у него тень доходит до поверхности целиком, и
    // на кадре обязано быть чёрное пятно. У кольцеобразного его не бывает
    // вовсе, поэтому строка выбирается по названию, а не первая попавшаяся.
    const total = page
      .locator('[data-event^="solar-eclipse"]')
      .filter({ has: page.locator('.name', { hasText: 'Полное' }) })
      .first();

    await expect(total).toBeVisible();
    const caption = (await total.locator('.views-hint').textContent()) ?? '';
    await total.click();

    // Панель закрывается сама: событие выбрано, смотреть надо на небо.
    await expect(page.locator(aside)).toHaveClass(/closed/);
    await waitForArrival(page, 'earth');

    // Дата сцены встала на момент события - тот самый, что стоял в строке.
    const shown = await page.locator('#hud').innerText();
    const listed = caption.slice(0, caption.indexOf(' г.,'));
    expect(shown).toContain(listed);

    // Экспозиция подтягивается полторы секунды, и без этой паузы яркость
    // мерилась бы на полпути к своему значению. Ждём стабильность по кадрам, а
    // не настенную паузу: на подвешенном растере секундомер соврёт (#305).
    await waitForStableExposure(page);
    const light = await frameLight(page);

    // Земля в кадре освещена, а в середине - тень: камера подведена со стороны
    // Луны, и ось её тени указывает ровно туда, куда смотрит объектив.
    expect(light.median).toBeGreaterThan(20);
    expect(light.min).toBeLessThan(3);

    expectNoErrors(errors);
  });

  test('частная тень Деймоса открывает внешний вид Марса', async ({ page }) => {
    const errors = await openScene(page, { url: '/?d=2026-01-04T00:00:00Z&p=1&lang=ru' });
    await page.keyboard.press('KeyE');
    const row = page.locator('[data-event^="satellite-shadow-deimos-mars-2026-01-04"]');
    await expect(row).toContainText('Вид снаружи', { timeout: EVENT_ROWS_TIMEOUT_MS });
    await row.click();
    await waitForArrival(page, 'mars');
    expect(await distanceInRadii(page, 'mars')).toBeCloseTo(3, 2);
    expectNoErrors(errors);
  });

  test('центральная тень Ио открывает вид на Солнце у поверхности Юпитера', async ({ page }) => {
    const errors = await openScene(page, { url: '/?d=2026-08-13T00:00:00Z&p=1&lang=ru' });
    await page.keyboard.press('KeyE');
    const io = page.locator('[data-event^="satellite-shadow-io-jupiter-2026-08-13"]');
    await expect(io).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
    await expect(io.locator('.name')).toHaveText('Тень Ио на Юпитере');
    await expect(io).not.toContainText('Вид снаружи');
    await io.click();

    await expect(page.locator(aside)).toHaveClass(/closed/);
    await waitForFrames(page, 3);
    const distance = await distanceInRadii(page, 'jupiter');
    expect(distance).toBeGreaterThan(1);
    expect(distance).toBeLessThan(1.1);

    // Взгляд с дневной стороны. Пятно на облаках при взгляде снаружи
    // проверяет eclipse.spec.ts, а здесь диск Ио должен закрывать Солнце.
    const angles = await page.evaluate(() => {
      const { flight, sun, system, viewport } = window.sim;
      const p = flight.worldPosition;
      const forward = viewport.camera.getWorldDirection(p.clone());
      const toSun = sun.worldPosition.clone().sub(p);
      const toIo = system.find('io').worldPosition.clone().sub(p);
      return {
        aim: forward.angleTo(toSun),
        separation: toSun.angleTo(toIo),
        sunRadius: Math.asin(sun.visualRadius / toSun.length()),
        ioRadius: Math.asin(system.find('io').visualRadius / toIo.length()),
      };
    });
    expect(angles.aim).toBeLessThan(angles.sunRadius);
    expect(angles.separation + angles.sunRadius).toBeLessThan(angles.ioRadius);

    expectNoErrors(errors);
  });
});
