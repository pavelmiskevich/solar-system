import { expect, test, type Locator, type Page } from '@playwright/test';

import type { DebugAccess } from '../src/main';

/**
 * Общая часть сквозных тестов.
 *
 * Сцена живёт в requestAnimationFrame, и почти всё в ней - процесс, а не
 * состояние: перелёт длится секунды, экспозиция подтягивается полторы секунды,
 * подписи проявляются. Поэтому тесты почти нигде не проверяют мгновенный
 * снимок, а ждут выполнения условия - как ждал бы человек, глядя на экран.
 */

/**
 * Отладочный доступ к сцене - он есть только в режиме разработки.
 *
 * Строгие здесь только имена полей, и берутся они из самого объекта в
 * main.ts: поле, переименованное там, ловит typecheck. Значения нарочно
 * нестрогие: тесты лезут во внутренности модулей (закрытые поля, значения в
 * колбэках page.evaluate), и точные типы потребовали бы приведений на
 * каждом шагу, не поймав ничего сверх имён.
 */
declare global {
  interface Window {
    sim: { [K in keyof DebugAccess]: any };
  }
}

export interface OpenOptions {
  /**
   * Адрес вместо корня страницы.
   *
   * Нужен там, где проверяется восстановление вида по ссылке: открыть
   * адрес со состоянием - это и есть проверяемое действие.
   */
  url?: string;
  /**
   * Оставить справку открытой. Она показывается при загрузке и накрывает
   * экран, поэтому всем тестам, кроме проверки самой справки, она мешает.
   */
  keepHelp?: boolean;
}

/** Открыть сцену и дождаться первого кадра. */
export async function openScene(page: Page, options: OpenOptions = {}): Promise<string[]> {
  markTestStart();
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));

  await page.goto(options.url ?? '/');

  // Отладочный доступ появляется последним в main.ts - значит, модуль
  // выполнился целиком и первый кадр отрисован.
  await page.waitForFunction(() => typeof window.sim === 'object' && window.sim !== null, null, {
    timeout: 60_000,
  });
  await waitForFrames(page, 3);

  if (!options.keepHelp) {
    await page.keyboard.press('Escape');
    await page.locator('#help.closed').waitFor();
  }

  return errors;
}

/**
 * Сколько ждём одного кадра, прежде чем считать, что они встали, миллисекунды.
 *
 * Срок отмеряется на кадр, а не на всё ожидание: `waitForFrames(page, 30)` на
 * runner без видеокарты занимает секунды совершенно законно, и общий предел
 * пришлось бы ставить такой, что заминку он бы и не поймал. Заминка выглядит
 * иначе - кадры перестают идти совсем.
 */
const FRAME_STALL_MS = 10_000;

/**
 * Сколько сверх самого долгого законного ожидания кадров даём странице на
 * ответ, миллисекунды.
 */
const PAGE_REPLY_MARGIN_MS = 5_000;

/**
 * За сколько до предела теста срабатывает внешний сторож, миллисекунды:
 * столько нужно, чтобы его ошибка успела дойти до отчёта раньше таймаута.
 */
const TEST_LIMIT_MARGIN_MS = 5_000;

/**
 * Когда начался тест - по первому `openScene` в нём.
 *
 * Playwright не отдаёт ни время начала теста, ни остаток его предела: у
 * TestInfo есть только сам предел. А сцену открывает первым делом почти каждый
 * тест, и то, что ушло до неё (контекст браузера, хуки), - секунды. Остаток
 * от этого выходит чуть больше настоящего, и запас выше его покрывает.
 */
const testStartedAt = new Map<string, number>();

function testKey(): string | undefined {
  try {
    const info = test.info();
    return `${info.testId}#${info.retry}#${info.repeatEachIndex}`;
  } catch {
    // Вне теста, например в beforeAll: предела теста там нет.
    return undefined;
  }
}

function markTestStart(): void {
  const key = testKey();
  if (key !== undefined && !testStartedAt.has(key)) testStartedAt.set(key, Date.now());
}

/** Сколько осталось до предела теста, или `undefined`, если неизвестно. */
function testTimeLeftMs(): number | undefined {
  const key = testKey();
  const started = key === undefined ? undefined : testStartedAt.get(key);
  // Предел 0 значит «без предела»: тогда и подрезать сторожа не к чему.
  const limit = key === undefined ? 0 : test.info().timeout;
  if (started === undefined || limit === 0) return undefined;
  return limit - (Date.now() - started);
}

/**
 * Дождаться, пока сцена отрисует несколько кадров подряд.
 *
 * Со сторожем: если кадры встали, ожидание падает само и говорит, на каком
 * кадре это случилось. Раньше срока у него не было, и любая заминка выедала
 * весь двухминутный предел теста, после чего Playwright показывал таймаут на
 * той строке, где его застал секундомер, - то есть прятал причину вместо того,
 * чтобы её назвать.
 *
 * Сторожей два. Первый живёт в странице и ловит кадры, которые перестали
 * идти. Но в задаче #100 его таймер не сработал ни разу: встали не одни кадры,
 * а весь главный поток страницы, и `setTimeout` там ждал так же, как
 * `requestAnimationFrame`. Поэтому второй сторож стоит на стороне теста, и
 * падая, он говорит, на сколько опоздал его собственный таймер. Опоздание в
 * секунды значит, что задыхается уже вся машина, а не одна страница.
 *
 * Сама причина #100 нашлась потом: страницу заваливал синтетическими
 * движениями мыши захват мыши в headless-shell под Linux, подробно - в
 * hover-locked.spec.ts. Сторожа остались: следующая заминка, откуда бы она ни
 * взялась, должна называть себя сама, а не выедать предел теста.
 */
export async function waitForFrames(
  page: Page,
  count = 2,
  stallMs = FRAME_STALL_MS,
): Promise<void> {
  const reply = page.evaluate(
    ([frames, limit]) =>
      new Promise<number>((resolve) => {
        let done = 0;
        let watchdog = 0;

        const arm = () => {
          watchdog = window.setTimeout(() => resolve(done), limit);
        };

        const step = () => {
          window.clearTimeout(watchdog);
          done += 1;
          if (done >= frames) {
            resolve(done);
            return;
          }
          arm();
          requestAnimationFrame(step);
        };

        arm();
        requestAnimationFrame(step);
      }),
    [count, stallMs] as const,
  );
  // Брошенный ответ всё равно придёт - отказом, когда страницу закроют после
  // упавшей проверки. Необработанным он быть не должен.
  reply.catch(() => undefined);

  // Полный срок - на случай, когда каждый кадр шёл бы почти до срока
  // внутреннего сторожа. Для 30 кадров это пять минут при пределе теста в
  // две, и раньше сторож при таком сроке не успевал никогда: первым рвался
  // тест, и в отчёте оставался голый таймаут (#181). Поэтому срок подрезается
  // по остатку предела теста.
  const fullDeadlineMs = count * stallMs + PAGE_REPLY_MARGIN_MS;
  const timeLeftMs = testTimeLeftMs();
  const cappedMs = timeLeftMs === undefined ? Infinity : Math.max(timeLeftMs - TEST_LIMIT_MARGIN_MS, 1_000);
  const deadlineMs = Math.min(fullDeadlineMs, cappedMs);
  const cutByTestLimit = deadlineMs < fullDeadlineMs;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<'silence'>((resolve) => {
    timer = setTimeout(() => resolve('silence'), deadlineMs);
  });

  let seen: number | 'silence';
  try {
    seen = await Promise.race([reply, silence]);
  } finally {
    clearTimeout(timer);
  }

  // Ошибки бросаются здесь, после await, а не из обратного вызова таймера: у
  // ошибки, созданной в таймере, в стеке только он сам, и отчёт показывал
  // строку этого файла вместо вызова в проверке. Отсюда стек доходит до
  // строки проверки, и видно, какое из ожиданий встало.
  if (seen === 'silence') {
    const lateMs = Date.now() - started - deadlineMs;
    // Подрезанный срок короче законного ожидания, и сообщение говорит, какой
    // из сроков вышел: в подрезанный не уложились бы и медленные кадры.
    const limit = cutByTestLimit
      ? `${(deadlineMs / 1000).toFixed(1)} с (столько оставалось до предела теста)`
      : `${deadlineMs / 1000} с`;
    throw new Error(
      `страница не отвечает: ожидание ${count} кадров не вернулось за ${limit}, ` +
        `и сторож внутри неё тоже молчит; таймер теста опоздал на ${(lateMs / 1000).toFixed(1)} с`,
    );
  }

  if (seen < count) {
    throw new Error(
      `кадры не идут: получено ${seen} из ${count}, следующего нет уже ${stallMs / 1000} с`,
    );
  }
}

/** Остановить время: без паузы тела уезжают между проверками. */
export async function pauseAt(page: Page, iso: string): Promise<void> {
  await page.evaluate((date) => {
    window.sim.clock.paused = true;
    window.sim.setDate(date);
  }, iso);
  await waitForFrames(page, 2);
}

/** Расстояние от камеры до центра тела в его видимых радиусах. */
export async function distanceInRadii(page: Page, id: string): Promise<number> {
  return page.evaluate((bodyId) => {
    const sim = window.sim;
    const body =
      bodyId === 'sun'
        ? { worldPosition: sim.sun.worldPosition, visualRadius: sim.sun.visualRadius }
        : sim.system.find(bodyId);
    if (!body) return Number.NaN;
    return sim.flight.worldPosition.distanceTo(body.worldPosition) / body.visualRadius;
  }, id);
}

/**
 * Дождаться, пока экспозиция перестанет меняться.
 *
 * Ждать её фиксированной паузой нельзя. Адаптация идёт по `dt` кадрового цикла,
 * а тот ограничен сверху (иначе после переключения вкладки сцена скакнула бы
 * на полчаса вперёд). Пока кадры идут часто, шаг по времени совпадает с
 * настенным; но когда воркеры Playwright делят одну видеокарту и частота
 * падает, ограничение срабатывает, и адаптация отстаёт от секундомера в разы.
 * Отсюда и брались падения «на ровном месте» в полном прогоне при зелёном
 * одиночном запуске.
 *
 * Поэтому ждём не время, а результат: значение считается установившимся, когда
 * несколько замеров подряд отличаются меньше чем на процент.
 */
export async function waitForStableExposure(page: Page, timeout = 40_000): Promise<number> {
  /**
   * Замеры разносят не таймер, а кадры. Сравнивать соседние кадры
   * бессмысленно: при постоянной времени 1.5 с и шестидесяти кадрах в секунду
   * шаг за кадр составляет около процента, то есть попадает в любой разумный
   * порог «не меняется». Через пятнадцать кадров шаг - полтора десятка
   * процентов, разница видна безошибочно.
   *
   * Настенный таймер на четверть секунды тут означал бы, что зависший растер
   * обманывает ожидание: все замеры видят одно и то же застывшее значение,
   * и стабильность объявляется посреди адаптации (#305). Кадры так не
   * обманешь: если их нет, waitForFrames честно ждёт или падает.
   */
  const SAMPLE_FRAMES = 15;
  const STABLE_SAMPLES = 6;
  const TOLERANCE = 0.005;

  const samples: number[] = [];
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    await waitForFrames(page, SAMPLE_FRAMES);
    samples.push(await page.evaluate(() => window.sim.exposure.value as number));
    if (samples.length > STABLE_SAMPLES) samples.shift();

    if (samples.length === STABLE_SAMPLES) {
      const lo = Math.min(...samples);
      const hi = Math.max(...samples);
      if (hi - lo <= lo * TOLERANCE) return hi;
    }
  }

  // Не устоялось за отведённое время - отдаём последнее значение, чтобы
  // тест упал на осмысленной проверке, а не на таймауте помощника.
  return page.evaluate(() => window.sim.exposure.value as number);
}

/** Дождаться конца перелёта. */
export async function waitForArrival(page: Page, id: string): Promise<void> {
  await page.waitForFunction(
    (bodyId) => window.sim.travel.isActive === false && window.sim.frame.targetId === bodyId,
    id,
    { timeout: 60_000 },
  );
}

/** Экранные координаты центра тела - по той же проекции, что и подписи. */
export async function screenPositionOf(
  page: Page,
  id: string,
): Promise<{ x: number; y: number } | null> {
  return page.evaluate((bodyId) => {
    const sim = window.sim;
    const body = sim.system.find(bodyId);
    if (!body) return null;

    const element = sim.viewport.renderer.domElement;
    const projected = body.group.position.clone().project(sim.viewport.camera);
    if (projected.z > 1) return null;

    return {
      x: (projected.x * 0.5 + 0.5) * element.clientWidth,
      y: (0.5 - projected.y * 0.5) * element.clientHeight,
    };
  }, id);
}

/**
 * Точка кадра, где заведомо нет ни одного тела.
 *
 * Нужна проверкам наведения: «пустой угол» пустой не всегда - какая-нибудь
 * далёкая планета стоит там точкой в два пикселя, и допуск наведения её
 * захватывает. Точка выбирается по сетке как самая дальняя от всех тел сразу,
 * поэтому не зависит ни от даты, ни от того, куда смотрит камера.
 *
 * Интерфейс - такая же помеха, как далёкая планета. Кнопки стоят по углам,
 * и у них свой указатель: точка под кнопкой не пустая, даже если тел рядом
 * нет. Поэтому кандидаты, под которыми оказалась разметка, отбрасываются
 * сразу - иначе добавление кнопки роняет проверки наведения, к которым она
 * не имеет отношения.
 */
export async function emptyScreenPoint(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const sim = window.sim;
    const element = sim.viewport.renderer.domElement;
    const width = element.clientWidth;
    const height = element.clientHeight;

    const bodies: { x: number; y: number }[] = [];
    for (const entry of sim.labels.entries) {
      const projected = entry.source.renderPosition.clone().project(sim.viewport.camera);
      if (projected.z > 1) continue;
      bodies.push({
        x: (projected.x * 0.5 + 0.5) * width,
        y: (0.5 - projected.y * 0.5) * height,
      });
    }

    /** Есть ли под точкой что-то из интерфейса. */
    const covered = (x: number, y: number): boolean => {
      const top = document.elementFromPoint(x, y);
      if (top === null) return false;

      // Пустыми считаются только холст сцены и слой подписей: у подписи
      // свой указатель, у кнопок свой, и то и другое ломает замер.
      return !(top === element || top.id === 'overlay' || top.id === 'panel');
    };

    let best = { x: width * 0.5, y: height * 0.5 };
    let bestDistance = -1;
    for (let gx = 1; gx < 12; gx += 1) {
      for (let gy = 1; gy < 12; gy += 1) {
        const x = (width * gx) / 12;
        const y = (height * gy) / 12;
        if (covered(x, y)) continue;

        let nearest = Infinity;
        for (const body of bodies) {
          nearest = Math.min(nearest, Math.hypot(body.x - x, body.y - y));
        }
        if (nearest > bestDistance) {
          bestDistance = nearest;
          best = { x, y };
        }
      }
    }
    return best;
  });
}

/** Проверка, что консоль чистая: в сцене ошибка шейдера равносильна пустому кадру. */
export function expectNoErrors(errors: string[]): void {
  expect(errors, `в консоли ошибки:\n${errors.join('\n')}`).toEqual([]);
}

/**
 * Чем перекрыта подпись тела - или `null`, если по ней можно щёлкнуть.
 *
 * Подписи живут в том же слое, что колонка кнопок у правого края, и колонка
 * лежит выше. Стоит добавить в неё кнопку, как всё, что ниже, съезжает на
 * подпись, оказавшуюся в том углу, - щелчок по ней достаётся кнопке. Тест,
 * который просто щёлкает по подписи, узнаёт об этом девяностасекундным
 * таймаутом и жалобой на перехват; эта проверка говорит то же самое сразу и
 * словами.
 */
export async function coverOfLabel(page: Page, name: string): Promise<string | null> {
  return page.evaluate((bodyName) => {
    const label = Array.from(document.querySelectorAll('.label')).find(
      (el) => (el.querySelector('b')?.textContent ?? '').trim() === bodyName,
    );
    if (!label) return `подписи «${bodyName}» нет в кадре`;

    const box = label.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (top !== null && (top === label || label.contains(top))) return null;

    const covering = top?.closest('.bodies-toggle, .bodies-list, .body-card, .label') ?? top;
    return `${covering?.tagName.toLowerCase() ?? 'ничто'}.${covering?.className ?? ''} «${(
      covering?.textContent ?? ''
    ).trim()}»`;
  }, name);
}

/** Яркость кадра по клеткам и средний цвет - чем меряется тень в сцене. */
export interface FrameLight {
  /** Самая тёмная клетка. */
  min: number;
  /** Медиана по клеткам: устойчива к одиночному пятну и к звёздам в углах. */
  median: number;
  /** Средний цвет области, 0…255 по каналам. */
  red: number;
  green: number;
  blue: number;
}

/**
 * Померить свет в середине кадра.
 *
 * Тень - единственное, что видно в затмении, и проверять её по внутренним
 * величинам нельзя: затенение живёт в шейдере, наружу не выходит и в
 * `window.sim` его нет. Остаются пиксели - то же, что видит человек.
 *
 * Меряется клетками, а не пикселями: облака, материки и океан дают разброс в
 * разы на соседних пикселях, а тень - это плавное потемнение области в
 * тысячи километров. Клетка усредняет первое и сохраняет второе.
 *
 * @param radiusFraction полуразмер области в долях высоты кадра
 */
export async function frameLight(
  page: Page,
  radiusFraction = 0.2,
  block = 24,
): Promise<FrameLight> {
  const shot = (await page.screenshot()).toString('base64');

  return page.evaluate(
    async ([base64, radiusFraction, block]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64 as string}`;
      await image.decode();

      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);

      const cx = image.width / 2;
      const cy = image.height / 2;
      const radius = image.height * (radiusFraction as number);
      const step = block as number;

      const blocks: number[] = [];
      let red = 0;
      let green = 0;
      let blue = 0;
      let samples = 0;

      for (let by = cy - radius; by < cy + radius - step; by += step) {
        for (let bx = cx - radius; bx < cx + radius - step; bx += step) {
          let sum = 0;
          let count = 0;
          for (let y = by; y < by + step; y += 2) {
            for (let x = bx; x < bx + step; x += 2) {
              const i = ((y | 0) * image.width + (x | 0)) * 4;
              red += data[i]!;
              green += data[i + 1]!;
              blue += data[i + 2]!;
              sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
              count += 1;
              samples += 1;
            }
          }
          blocks.push(sum / count);
        }
      }

      blocks.sort((a, b) => a - b);
      return {
        min: blocks[0]!,
        median: blocks[Math.floor(blocks.length / 2)]!,
        red: red / samples,
        green: green / samples,
        blue: blue / samples,
      };
    },
    [shot, radiusFraction, block] as const,
  );
}

/**
 * Записывать подписи остановок экскурсии, пока идёт тест.
 *
 * Пропуск остановки нельзя поймать секундомером. Экскурсия идёт по модельному
 * времени, а его шаг ограничен сверху (`MAX_DT` в `src/core/loop.ts`): на
 * машине без видеокарты кадры редки, и те же восемь секунд выдержки занимают
 * втрое больше настенных. Проверка, отмерявшая двадцать секунд, проходила
 * локально и падала в CI.
 *
 * Зато у брошенной остановки не бывает подписи: она появляется только по
 * прибытии. Поэтому смотрим не на часы, а на список показанного - остановка,
 * которую перемотали, в нём отсутствует.
 *
 * Возвращает чтение списка: наблюдатель живёт в странице и копится с момента
 * вызова.
 */
export async function recordCaptions(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const hint = document.getElementById('hint')!;
    const seen: string[] = [];
    (window as unknown as { captions: string[] }).captions = seen;

    const record = () => {
      const text = (hint.textContent ?? '').trim();
      if (text && seen.at(-1) !== text) seen.push(text);
    };

    record();
    new MutationObserver(record).observe(hint, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });

  return () =>
    page.evaluate(() => (window as unknown as { captions: string[] }).captions);
}

/**
 * Сколько ждать строк списка событий, мс.
 *
 * Поиск идёт в фоновом потоке, а программный рендерер занимает своими
 * потоками все ядра. На этой машине без сцены поиск в потоке идёт 160-240
 * мс, со сценой 3 секунды, у Сатурна с кольцами 6 и ещё 2 на загрузку
 * модулей потока. Под нагрузкой полного прогона не хватало и 20 секунд.
 */
export const EVENT_ROWS_TIMEOUT_MS = 60_000;

/**
 * Дождаться конца CSS-переходов у элемента и всех его потомков.
 *
 * Окна выбора раскрываются переходом по max-height от нуля, а min-height
 * встаёт сразу. Пока переход не перерос нижний предел, высота окна стоит на
 * месте, и «два замера подряд совпали» срабатывало посреди раскрытия. На
 * редких кадрах программного рендерера совпадали и замеры уже растущего окна:
 * оба попадали в один кадр анимации. Поэтому ждём не неподвижности, а конца
 * самих переходов. `getAnimations` пересчитывает стили, так что переход,
 * который ещё не начался после нажатия, здесь начинается и тоже ждётся.
 *
 * Ждутся только переходы: бесконечная анимация где-нибудь в поддереве
 * повесила бы ожидание навсегда.
 */
export async function waitForTransitions(locator: Locator): Promise<void> {
  await locator.evaluate(async (element) => {
    // Конец одного перехода может начать следующий: раскрытое окно сдвигает
    // соседей. Кругов с запасом, но не бесконечно.
    for (let round = 0; round < 20; round += 1) {
      const running = element
        .getAnimations({ subtree: true })
        .filter((animation) => animation instanceof CSSTransition);
      if (running.length === 0) return;
      await Promise.allSettled(running.map((animation) => animation.finished));
    }
    throw new Error('переходы не кончаются');
  });
}

/**
 * Три окна выбора в колонке - виды, события и тела - одного размера, и ни
 * одно, открывшись, не выталкивает кнопки колонки за край экрана.
 *
 * Одного размера - те, что упёрлись в предел и прокручиваются. Список,
 * который помещается целиком, пустотой до общего размера не растягивается:
 * на Linux строки ниже, и все готовые виды на высоком экране влезают без
 * прокрутки. Такой список обязан быть не выше остальных.
 *
 * Однажды виды и события держались за предел, посчитанный руками под семь
 * кнопок: кнопок стало восемь, нижняя уходила за край, а список тел,
 * сжимавшийся по месту, выходил на том же экране меньше двух других.
 */
export async function expectEqualPickers(page: Page): Promise<void> {
  const panels = [
    { name: 'виды', key: 'KeyV', list: '.views:not(.closed) .views-list' },
    // События ищутся в фоновом потоке, и окно сначала открывается с одной
    // строкой «Ищу события…» на нижнем пределе высоты. Два равных замера
    // там - не конец раскрытия, а ожидание поиска: мерить надо после строк.
    {
      name: 'события',
      key: 'KeyE',
      list: '.views:not(.closed) .views-list',
      rows: '.views:not(.closed) [data-event]',
    },
    { name: 'тела', key: 'KeyB', list: '#bodies:not(.closed) .bodies-list' },
  ];
  const heights: Record<string, number> = {};
  const whole: Record<string, number> = {};

  for (const { name, key, list, rows } of panels) {
    await page.keyboard.press(key);
    if (rows) await expect(page.locator(rows).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
    const locator = page.locator(list);
    // Раскрытие идёт переходом по max-height: высоту берём после него.
    await waitForTransitions(page.locator('#bodies'));
    const { height, scrolls } = await locator.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      scrolls: element.scrollHeight > element.clientHeight + 1,
    }));
    (scrolls ? heights : whole)[name] = height;

    const overflow = await page.evaluate(() => {
      const bottom = Math.max(
        ...[...document.querySelectorAll('#bodies .bodies-toggle')].map(
          (button) => button.getBoundingClientRect().bottom,
        ),
      );
      return bottom - window.innerHeight;
    });
    expect(overflow, `открыты ${name}: нижняя кнопка за краем экрана`).toBeLessThanOrEqual(0);

    await page.keyboard.press(key);
    await expect(locator).toHaveCount(0);
  }

  const report = `с прокруткой ${JSON.stringify(heights)}, целиком ${JSON.stringify(whole)}`;
  // Список тел в двадцать пять строк прокручивается на любом экране, так что
  // хотя бы одно окно, упёршееся в предел, есть всегда.
  expect(Object.keys(heights).length, report).toBeGreaterThan(0);
  const tallest = Math.max(...Object.values(heights));
  const spread = tallest - Math.min(...Object.values(heights));
  expect(spread, `высоты окон выбора: ${report}`).toBeLessThanOrEqual(2);
  for (const height of Object.values(whole)) {
    expect(height, `высоты окон выбора: ${report}`).toBeLessThanOrEqual(tallest + 2);
  }
}

/** Точка экрана в пикселях окна. */
export interface Point {
  x: number;
  y: number;
}

/**
 * Подать жест настоящими касаниями: каждый палец идёт по прямой из своей
 * точки `from` в свою точку `to` за `steps` шагов, затем все отпускаются.
 *
 * Через CDP, а не через `page.touchscreen`: тот умеет только одиночное
 * касание без движения, а щипок - это два пальца сразу, свайп - движение
 * пальца, и по движению код и отличает перемотку от осмотра.
 */
export async function touchGesture(page: Page, from: Point[], to: Point[], steps = 10): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });

  await send('touchStart', from);
  for (let i = 1; i <= steps; i += 1) {
    await send(
      'touchMove',
      from.map((point, index) => ({
        x: point.x + ((to[index]!.x - point.x) * i) / steps,
        y: point.y + ((to[index]!.y - point.y) * i) / steps,
      })),
    );
  }
  await send('touchEnd', []);
  await cdp.detach();
}
