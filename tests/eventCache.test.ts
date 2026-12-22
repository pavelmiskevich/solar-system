import { describe, expect, it } from 'vitest';

import { EVENT_WINDOW_YEARS, ONGOING_DAYS, type EventRow } from '../src/data/events';
import { EventCache } from '../src/data/eventCache';

/**
 * Кэш ближайших событий.
 *
 * Список считается в фоновом потоке при первом открытии и держится, пока дата
 * сцены не ушла за край окна поиска: пересчитывать его на каждый шаг времени
 * незачем, а тратить поиск при загрузке страницы - незачем тем более. Здесь
 * проверяется именно договорённость о сроках: когда кэш отдаёт старое, когда
 * начинает новый поиск и как часто он имеет право его начинать.
 */

const YEAR = 365.25;

/** Строка затмения спутника: важны только род, ключ и дата - по ним `coveredUntil`. */
function satelliteRow(jd: number): EventRow {
  return { group: 'planets', key: 'satellite-eclipse-io', jd } as unknown as EventRow;
}

interface Harness {
  cache: EventCache;
  searches: number[];
  reloads: number;
  /** Дата сцены, юлианские сутки: меняема тестом. */
  jd: number;
  /** Настенное время, мс: меняемо тестом. */
  now: number;
  /** Ответ следующего поиска; по умолчанию - пусто. */
  rows: readonly EventRow[];
  /** Поиск не завершается сам, пока тест не вызовет `resolve`. */
  settle: () => void;
}

function harness(startJd = 2_460_000): Harness {
  const box: Partial<Harness> = { searches: [], reloads: 0, jd: startJd, now: 1_000, rows: [] };
  let pending: (() => void) | null = null;

  box.cache = new EventCache({
    jd: () => box.jd!,
    search: (fromJd) => {
      box.searches!.push(fromJd);
      return new Promise<readonly EventRow[]>((resolve) => {
        pending = () => resolve(box.rows!);
      });
    },
    reload: () => {
      box.reloads = (box.reloads ?? 0) + 1;
    },
    now: () => box.now!,
  });
  box.settle = () => pending?.();

  return box as Harness;
}

describe('кэш событий', () => {
  it('ищет один раз и на весь список', async () => {
    const h = harness();

    const first = h.cache.load();
    const second = h.cache.load();
    expect(h.searches).toHaveLength(1);

    h.settle();
    await Promise.all([first, second]);
    await h.cache.load();
    expect(h.searches).toHaveLength(1);
  });

  it('помнит окно, на которое искал', async () => {
    const h = harness(2_460_000);
    await settle(h.cache.load(), h);
    expect(h.searches).toEqual([2_460_000]);
  });

  it('не ищет заново, пока дата внутри окна', async () => {
    const h = harness();
    await settle(h.cache.load(), h);

    h.jd += YEAR * 2;
    h.now += 10_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.searches).toHaveLength(1);
    expect(h.reloads).toBe(0);
  });

  it('устаревает, когда дата ушла назад за окно', async () => {
    const h = harness();
    await settle(h.cache.load(), h);

    h.jd -= 1;
    h.now += 10_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.reloads).toBe(1);
  });

  it('устаревает, когда дата ушла вперёд за пятилетнее окно', async () => {
    const h = harness();
    await settle(h.cache.load(), h);

    h.jd += YEAR * EVENT_WINDOW_YEARS + 1;
    h.now += 10_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.reloads).toBe(1);
  });

  it('устаревает, когда у спутника прошло последнее найденное затмение', async () => {
    const h = harness();
    h.rows = [satelliteRow(2_460_000)];
    await settle(h.cache.load(), h);

    // Внутри пятилетнего окна, но за последним затмением с запасом на длящееся.
    h.jd += ONGOING_DAYS + 1;
    h.now += 10_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.reloads).toBe(1);
  });

  it('не начинает второй поиск чаще, чем раз в три секунды', async () => {
    const h = harness();
    await settle(h.cache.load(), h);

    h.jd -= 1;
    h.now += 1_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.reloads).toBe(0);

    h.now += 3_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.reloads).toBe(1);
  });

  it('не устаревает без кэша и не зовёт список впустую', () => {
    const h = harness();

    h.jd -= 100;
    h.now += 10_000;
    h.cache.refreshIfOutOfWindow();
    expect(h.reloads).toBe(0);
    expect(h.searches).toHaveLength(0);
  });

  it('не держит мёртвый кэш после неудачного поиска', async () => {
    let searches = 0;
    let fail = true;
    const cache = new EventCache({
      jd: () => 2_460_000,
      search: () => {
        searches += 1;
        return fail
          ? Promise.reject(new Error('поиск лёг'))
          : Promise.resolve<readonly EventRow[]>([]);
      },
      reload: () => {},
      now: () => 1_000,
    });

    // Упавший промис не должен переживать самого себя: следующее открытие
    // обязано начать новый поиск, а не ждать вечно уже завершившийся.
    await expect(cache.load()).rejects.toThrow('поиск лёг');
    fail = false;
    await expect(cache.load()).resolves.toEqual([]);
    expect(searches).toBe(2);
  });
});

/** Дождаться завершения начатого поиска. */
async function settle(load: Promise<readonly EventRow[]>, h: Harness): Promise<void> {
  load.then(() => {});
  h.settle();
  await load;
}
