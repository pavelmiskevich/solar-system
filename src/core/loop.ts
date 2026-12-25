import type { SimClock } from './clock';

/**
 * Потолок шага анимации, с.
 *
 * Камера, перелёт, экспозиция и всплывающие подписи не делают шагов длиннее
 * этого: кадр в полсекунды одним шагом швырнул бы камеру через всю систему на
 * межпланетной скорости. Модельное время этим потолком не ограничивается -
 * часы цикл продвигает по `measuredFrameSeconds`, иначе при десяти кадрах/с
 * треть времени терялась бы каждый кадр (#229).
 */
const MAX_ANIMATION_DT = 1 / 15;

/**
 * Потолок засчитываемого времени кадра, с: дальше него кадр - отсутствие
 * страницы, а не её медленная работа.
 *
 * Свой, а не MAX_ANIMATION_DT: тот ограничивает шаг анимации, и замер по нему не
 * видел кадров медленнее пятнадцати в секунду, а адаптивное качество, копившее
 * секунды тем же шагом, при кадре в секунду ждало прогрева сорок пять секунд.
 * Совсем без потолка тоже нельзя: после возврата на вкладку первый кадр длится
 * столько, сколько вкладка была скрыта, - и просадкой, и симуляцией это было бы
 * неверно.
 */
const MAX_FRAME_SECONDS = 0.5;

/** Сколько реального времени засчитывается за кадр: настоящее, но не дольше потолка. */
export function measuredFrameSeconds(rawSeconds: number): number {
  return Math.min(Math.max(rawSeconds, 0), MAX_FRAME_SECONDS);
}

/**
 * Сглаженное время кадра после ещё одного кадра, мс.
 *
 * Постоянная подобрана так, чтобы среднее реагировало за ~0.5 с при обычной
 * частоте: достаточно быстро для реакции на просадку, достаточно медленно,
 * чтобы одиночный тяжёлый кадр не дёргал качество.
 */
export function smoothFrameTime(averageMs: number, frameSeconds: number): number {
  return averageMs + (frameSeconds * 1000 - averageMs) * 0.03;
}

/**
 * Главный цикл. Кроме вызова колбэка он продвигает часы сцены и ведёт
 * скользящее среднее времени кадра - на нём в M7 строится адаптивное качество.
 */
export class RenderLoop {
  /** Сглаженное время кадра в миллисекундах. */
  frameTimeMs = 16.7;

  /** Сглаженные кадры в секунду. */
  get fps(): number {
    return 1000 / this.frameTimeMs;
  }

  private handle = 0;
  private last = 0;
  private running = false;

  /**
   * @param onFrame получает шаг анимации (не длиннее MAX_ANIMATION_DT), время с
   * начала и засчитанное время кадра (не длиннее MAX_FRAME_SECONDS) - по нему
   * меряется скорость.
   * @param clock часы сцены: цикл продвигает их до колбэка и по засчитанному
   * времени кадра, а не по шагу анимации. Оба времени кадра лежат в колбэке
   * рядом, и взять не то - ничего не стоит, поэтому часы у цикла, а не у
   * вызывающей стороны (#229).
   */
  constructor(
    private readonly onFrame: (dt: number, elapsed: number, frameSeconds: number) => void,
    private readonly clock: SimClock,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const tick = (now: number) => {
      this.handle = requestAnimationFrame(tick);
      const raw = (now - this.last) / 1000;
      this.last = now;

      const frameSeconds = measuredFrameSeconds(raw);
      this.frameTimeMs = smoothFrameTime(this.frameTimeMs, frameSeconds);

      this.clock.advance(frameSeconds);
      // Первый callback requestAnimationFrame часто приходит с меткой кадра
      // vsync, которая опережает performance.now(), запомненный start(): raw
      // выходит отрицательным. Засчитанное время кадра зажато нулём внутри
      // measuredFrameSeconds, а шаг анимации без верхнего Math.max уходил в
      // сглаживание камеры, экспозиции и подписей со знаком минус.
      this.onFrame(Math.max(0, Math.min(raw, MAX_ANIMATION_DT)), now / 1000, frameSeconds);
    };
    this.handle = requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.handle);
  }
}
