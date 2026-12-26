import { EVENT_WINDOW_YEARS, coveredUntil, type EventRow } from './events';

/**
 * Кэш ближайших событий.
 *
 * Список считается в фоновом потоке при первом открытии и держится, пока дата
 * сцены не ушла за край окна поиска: пересчитывать его на каждый шаг времени
 * незачем, а тратить поиск при загрузке страницы - незачем тем более.
 *
 * Поиск здесь только один на все окна интерфейса, и он не знает ни про список,
 * ни про часы: дату сцены, сам поиск и сигнал устаревания ему даёт хозяин
 * страницы - поэтому договорённость о сроках проверяется без страницы.
 */

/**
 * Чаще этого список не пересчитывается, мс. На скорости 20 лет в секунду
 * пятилетнее окно проходится за четверть секунды, и без предела поиск шёл бы
 * непрерывно, а строки менялись бы быстрее, чем их можно прочесть.
 */
const EVENT_RESEARCH_MS = 3_000;

/** Длина окна поиска, сутки: вперёд список знает ровно на столько. */
const WINDOW_DAYS = 365.25 * EVENT_WINDOW_YEARS;

export interface EventCacheDeps {
  /** Дата сцены, юлианские сутки: по ней решается, устарел ли список. */
  jd(): number;
  /** Найти события, начиная с этого момента. */
  search(fromJd: number): Promise<readonly EventRow[]>;
  /** Сказать списку, что кэш сброшен и нужен новый `load`. */
  reload(): void;
  /** Настенное время, мс: подменяемо в тесте ради предела перепоиска. */
  now?(): number;
}

export class EventCache {
  private rows: readonly EventRow[] | null = null;
  /** Момент, на котором начинался последний поиск. */
  private windowStart = 0;
  /** До какого момента найденного хватает (см. coveredUntil). */
  private coveredJd = Infinity;
  /** Поиск, который идёт сейчас: второй такой же, пока он не кончился, не нужен. */
  private running: Promise<readonly EventRow[]> | null = null;
  /** Когда начат последний поиск, мс настенного времени. */
  private startedAt = -Infinity;

  constructor(private readonly deps: EventCacheDeps) {}

  /** Найти список или отдать готовый. */
  load(): Promise<readonly EventRow[]> {
    if (this.rows) return Promise.resolve(this.rows);
    if (!this.running) {
      const start = this.deps.jd();
      this.startedAt = this.now();
      this.running = this.deps.search(start).then(
        (rows) => {
          this.windowStart = start;
          this.rows = rows;
          this.coveredJd = coveredUntil(rows);
          this.running = null;
          return rows;
        },
        (error: unknown) => {
          // Мёртвый промис в кэше вешал бы список так же надолго, как поиск без
          // ответа: забываем про него, следующее открытие попробует снова.
          this.running = null;
          throw error;
        },
      );
    }
    return this.running;
  }

  /**
   * Список устарел, если дата сцены вышла за окно, по которому он считался:
   * назад он не смотрит вовсе, а вперёд знает лишь на пять лет. Ввод даты
   * рукой или готовый вид на 2038 год уводят время как раз так далеко.
   *
   * Или если у какого-то спутника прошло последнее найденное затмение. Поиск
   * отдаёт по спутнику месяц событий, и список сменяет их сам (см.
   * EventList.update); когда месяц кончился, строка спутника опустела бы до
   * выхода за пятилетнее окно.
   */
  refreshIfOutOfWindow(): void {
    if (!this.rows) return;
    const jd = this.deps.jd();
    const behind = jd < this.windowStart;
    const ahead = jd > this.windowStart + WINDOW_DAYS;
    const passed = jd > this.coveredJd;
    if (!behind && !ahead && !passed) return;
    if (this.now() - this.startedAt < EVENT_RESEARCH_MS) return;

    this.rows = null;
    this.deps.reload();
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : performance.now();
  }
}
