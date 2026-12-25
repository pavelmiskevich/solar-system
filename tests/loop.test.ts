import { afterEach, describe, expect, it, vi } from 'vitest';

import { SimClock } from '../src/core/clock';
import { RenderLoop, measuredFrameSeconds, smoothFrameTime } from '../src/core/loop';
import { AdaptiveQuality } from '../src/core/quality';
import { SECONDS_PER_DAY } from '../src/core/units';

/**
 * Цикл кадров вместе с адаптивным качеством: так их связывает main.ts. Кадры
 * задаются настоящей длительностью, возвращается настенное время до первой
 * смены ступени или null, если её не было.
 */
function simulate(frames: number[]): { quality: AdaptiveQuality; changedAt: number | null } {
  const quality = new AdaptiveQuality();
  let average = 16.7;
  let wall = 0;
  let changedAt: number | null = null;
  for (const raw of frames) {
    wall += raw;
    const measured = measuredFrameSeconds(raw);
    average = smoothFrameTime(average, measured);
    if (quality.update(measured, 1000 / average) && changedAt === null) changedAt = wall;
  }
  return { quality, changedAt };
}

const repeat = (seconds: number, count: number) => Array<number>(count).fill(seconds);

describe('замер скорости кадров', () => {
  it('кадр после долгой паузы считается не длиннее потолка', () => {
    // Вкладка была скрыта минуту: первый кадр после неё длится минуту.
    expect(measuredFrameSeconds(60)).toBe(0.5);
    expect(measuredFrameSeconds(0.2)).toBe(0.2);
    expect(measuredFrameSeconds(-1)).toBe(0);
  });

  it('видит кадры медленнее пятнадцати в секунду', () => {
    let average = 16.7;
    for (let i = 0; i < 200; i++) average = smoothFrameTime(average, measuredFrameSeconds(0.2));
    expect(1000 / average).toBeLessThan(6);
  });

  it('при кадре в секунду качество снимает ступень за секунды, а не за минуту', () => {
    // Секунда ровных кадров, потом по кадру в секунду. Прогрев (3 с) и
    // просадка (2 с) копятся по полсекунды за кадр - потолок замера.
    const { changedAt } = simulate([...repeat(1 / 60, 60), ...repeat(1, 60)]);

    expect(changedAt).not.toBeNull();
    expect(changedAt!).toBeLessThan(15);
  });

  it('возврат на вкладку не понижает качество', () => {
    const { changedAt, quality } = simulate([
      ...repeat(1 / 60, 600),
      60,
      ...repeat(1 / 60, 600),
    ]);

    expect(changedAt).toBeNull();
    expect(quality.levelIndex).toBe(0);
  });

  it('одиночная заминка в секунду не понижает качество', () => {
    // Компиляция шейдера на подлёте к телу: один кадр на секунду.
    const { changedAt } = simulate([...repeat(1 / 60, 600), 1, ...repeat(1 / 60, 600)]);

    expect(changedAt).toBeNull();
  });
});

/**
 * Модельное время цикла кадров - так их связывает main.ts.
 *
 * Часы идут по настоящему времени кадра, а не по укороченному шагу анимации:
 * ограничивая шаг, цикл ограничивал и приращение времени, и при 10 кадрах/с
 * минута активной вкладки давала сорок секунд (#229). Прогон - связка настоящих
 * `RenderLoop` и `SimClock` с управляемыми метками `requestAnimationFrame`.
 */

/** Часы «сейчас» в реальном времени: секунда за секунду. */
const realTimeClock = (atMs: number) => new SimClock(new Date(atMs), 1 / SECONDS_PER_DAY);

/** Момент, с которого начинаются условные часы тестовой страницы, мс. */
const FIRST_FRAME_MS = 1_000;

/**
 * Прогнать через цикл кадры заданной длительности и вернуть, на сколько
 * сдвинулось модельное время, с. Метки подаёт тест, поэтому прогон детерминирован.
 */
function runLoop(gaps: number[], clock: SimClock): number {
  let nowMs = FIRST_FRAME_MS;
  const scheduled: Array<(now: number) => void> = [];

  vi.stubGlobal('performance', { now: () => nowMs });
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
    scheduled.push(callback);
    return scheduled.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    scheduled.length = 0;
  });

  const start = clock.jd;
  const loop = new RenderLoop(() => {}, clock);
  loop.start();
  for (const gap of gaps) {
    nowMs += gap * 1000;
    scheduled.shift()!(nowMs);
  }
  loop.stop();

  return (clock.jd - start) * SECONDS_PER_DAY;
}

/** Ровная частота на протяжении `seconds` реального времени. */
const atFps = (fps: number, seconds: number) => Array<number>(fps * seconds).fill(1 / fps);

/**
 * Требование, что приращение равно ожидаемому с точностью до процента.
 *
 * Процента, а не промилле: момент хранится юлианской датой - сутками порядка
 * 2.4 млн, - и каждое сложение квантуется ценой ~5e-10 суток; за минуту набегают
 * десятки миллисекунд. Речь о них, а не о трети минут: ровно треть терялась
 * каждый кадр, пока часы шли по обрезанному шагу анимации.
 */
const advancesBy = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected) / expected).toBeLessThan(0.01);

/** Приращение модельного времени за минуту активной вкладки при `fps` кадров/с, с. */
const minuteAt = (fps: number) => runLoop(atFps(fps, 60), realTimeClock(FIRST_FRAME_MS));

afterEach(() => vi.unstubAllGlobals());

describe('модельное время цикла кадров', () => {
  it('минута активной вкладки при 10 кадрах/с - минута модельного времени', () => {
    // Воспроизведение задачи: 600 кадров по 100 мс в реальной шкале. До правки
    // здесь было 40 секунд.
    advancesBy(minuteAt(10), 60);
  });

  it('при 10, 30 и 60 кадрах/с приращение модельного времени одинаковое', () => {
    // Сравнивается с настоящими минутами, а не между собой: тогда и расхождение
    // между частотами не больше того же допуска.
    for (const fps of [10, 30, 60]) advancesBy(minuteAt(fps), 60);
  });

  it('на ускоренной шкале те же кадры дают то же время', () => {
    // Относительная ошибка была одинаковой на любой шкале: сутки в секунду при
    // 10 кадрах/с давали 40 суток за минуту.
    const clock = new SimClock(new Date(FIRST_FRAME_MS), 1);
    advancesBy(runLoop(atFps(10, 60), clock) / SECONDS_PER_DAY, 60);
  });

  it('выбранная дата идёт по своим часам и не съезжает', () => {
    // Сцену на дату Аполлона-11 цикл двигает на то же реальное время и не
    // подтягивает к «сейчас» - за это отвечает WallClockFollower.
    const apollo = Date.UTC(1969, 6, 20, 20, 17);
    const clock = new SimClock(new Date(apollo), 1 / SECONDS_PER_DAY);

    advancesBy(runLoop(atFps(10, 60), clock), 60);
    expect(clock.date.getUTCFullYear()).toBe(1969);
  });

  it('на паузе кадры время не двигают', () => {
    const clock = realTimeClock(FIRST_FRAME_MS);
    clock.paused = true;

    expect(runLoop(atFps(10, 60), clock)).toBe(0);
  });

  it('час в фоновой вкладке не сжигает модельное время', () => {
    // Пока вкладка скрыта, кадров нет, и возврат даёт один кадр длительностью в
    // час. Засчитывается он не дольше потолка: час отсутствия - не час симуляции.
    const advance = runLoop(
      [...atFps(60, 10), 3600, ...atFps(60, 10)],
      realTimeClock(FIRST_FRAME_MS),
    );

    expect(advance).toBeGreaterThan(20);
    expect(advance).toBeLessThan(21);
  });

  it('шаг анимации не бывает отрицательным', () => {
    // Первый callback requestAnimationFrame приходит с меткой текущего кадра
    // vsync, которая нередко опережает performance.now(), запомненный start():
    // raw выходит отрицательным. Засчитанное время кадра зажато нулём и так, а
    // шаг анимации уходил в камеру, экспозицию и подписи со знаком минус.
    let nowMs = FIRST_FRAME_MS;
    const scheduled: Array<(now: number) => void> = [];

    vi.stubGlobal('performance', { now: () => nowMs });
    vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
      scheduled.push(callback);
      return scheduled.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      scheduled.length = 0;
    });

    const steps: number[] = [];
    const loop = new RenderLoop((dt) => void steps.push(dt), realTimeClock(FIRST_FRAME_MS));
    loop.start();

    nowMs -= 5; // метка прибыла на 5 мс раньше момента start()
    scheduled.shift()!(nowMs);
    nowMs += 16;
    scheduled.shift()!(nowMs);
    loop.stop();

    expect(steps[0]).toBe(0);
    expect(steps[1]).toBeCloseTo(0.016, 9);
  });
});
