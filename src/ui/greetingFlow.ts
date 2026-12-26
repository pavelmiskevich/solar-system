import type { Vector3 } from 'three';

import { fittingWidth } from '../core/inscription';
import type { InscriptionLayout } from '../core/inscription';
import type { SimClock } from '../core/clock';
import {
  GREETING_TIME_SCALE,
  greetingById,
  greetingLayout,
  greetingView,
  type Greeting,
} from '../data/greetings';
import { DEG } from '../core/units';
import type { SceneState } from '../core/sceneState';

/**
 * Поздравление на экране: надпись на небе плюс плашка с текстом.
 *
 * Пока плашка открыта, имя поздравления живёт в адресе, время замедлено до
 * суток в секунду, а подсказка правого угла уступает плашке своё место.
 * Экскурсия и готовые виды убирают поздравление - это зритель взял управление.
 *
 * Надпись, плашку и подсказку модуль получает параметрами и не знает ни про
 * WebGL, ни про DOM: состояние открытого поздравления - единственный ответ,
 * который из него нельзя было получить без страницы.
 */

/** Плашка, открытая модулем: ближе к ней у модуля нет прав. */
export interface GreetingCardHandle {
  close(): void;
}

/** Открытое поздравление: его имя и сутки UT, на которых разложена надпись. */
export interface ActiveGreeting {
  id: string;
  layoutJd: number;
}

export interface GreetingFlowDeps {
  readonly clock: SimClock;
  readonly inscription: {
    show(layout: InscriptionLayout): void;
    update(dt: number, cameraPosition: Vector3, exposure: number): void;
    clear(): void;
  };
  /** Плашка подсказки правого угла: поздравление встаёт на её место. */
  readonly hint?:
    | { classList: { add(token: string): void; remove(token: string): void } }
    | undefined;
  readonly views: { showFreeView(state: SceneState): void };
  /** Идёт ли экскурсия: ей подсказка нужнее закрытого поздравления. */
  isTourActive(): boolean;
  /** Открыть плашку текста; закрытие своей кнопкой обязано позвать `onClose`. */
  openCard(greeting: Greeting, onClose: () => void): GreetingCardHandle;
  /** Базовое поле зрения в градусах: варп-перелёт раздвигает его лишь на время. */
  baseFov(): number;
  /** Соотношение сторон кадра: ширина надписи считается по нему. */
  aspect(): number;
  /** Текущая экспозиция: надписью управляет она, а не время кадра. */
  exposure(): number;
  readonly cameraPosition: Vector3;
}

export class GreetingFlow {
  private activeState: ActiveGreeting | null = null;
  private currentCard: GreetingCardHandle | null = null;

  constructor(private readonly deps: GreetingFlowDeps) {}

  /** Открытое поздравление или null: по нему адрес держит имя и дату раскладки. */
  get active(): ActiveGreeting | null {
    return this.activeState;
  }

  /** Открытая плашка или null: ею правит зритель своей кнопкой. */
  get card(): GreetingCardHandle | null {
    return this.currentCard;
  }

  /**
   * @param fromLink что из ссылки старше поздравления: камера и скорость времени.
   *   Человек облетел надпись, сменил скорость и перезагрузил страницу - ему
   *   возвращается его вид, а не вид поздравления.
   */
  open(id: string, fromLink: { view: boolean; timeScale: boolean }): void {
    const greeting = greetingById(id);
    if (!greeting) return;

    // Ширина надписи - по кадру, иначе на портретном телефоне от слова остаётся
    // середина. Кадр меняет только размер букв, место одно на все экраны: камера
    // из ссылки, снятой на ноутбуке, и на телефоне смотрит на надпись.
    const width = fittingWidth(this.deps.baseFov() * DEG, this.deps.aspect());
    const layout = greetingLayout(greeting, this.deps.clock.jd, width);
    this.deps.inscription.show(layout);
    // Сразу, до первого кадра: иначе линии успели бы мелькнуть во всю яркость,
    // не уравненные экспозицией и не спрятанные в начало проявления.
    this.deps.inscription.update(0, this.deps.cameraPosition, this.deps.exposure());
    this.activeState = { id, layoutJd: this.deps.clock.jd };
    this.deps.hint?.classList.add('hidden');
    this.currentCard = this.deps.openCard(greeting, () => {
      this.activeState = null;
      this.currentCard = null;
      // Плашка занимала место подсказки только на время поздравления. Во время
      // экскурсии подсказкой распоряжается она сама, и мешать ей незачем.
      if (!this.deps.isTourActive()) this.deps.hint?.classList.remove('hidden');
    });

    if (!fromLink.timeScale) this.deps.clock.timeScale = GREETING_TIME_SCALE;
    if (!fromLink.view) {
      this.deps.views.showFreeView({
        view: greetingView(layout.placement.centre, this.deps.clock.jd),
        paused: this.deps.clock.paused,
      });
    }
  }

  /**
   * Убрать поздравление: закрыть плашку и стереть надпись с неба.
   *
   * Надпись стирается и без плашки: её мог пережить один-единственный кадр,
   * а `clear()` повторный вызов переносит молча.
   */
  dismiss(): void {
    this.currentCard?.close();
    this.deps.inscription.clear();
  }

  /**
   * Закрыть только плашку, надпись оставить на небе.
   *
   * Так же ведёт себя кнопка `×` самой плашки (контракт `ui/greetingCard`), и
   * по тому же контракту Escape закрывает плашку: зритель, уводящий справку
   * или поддержку, не просил стирать надпись. Экскурсия и готовые виды зовут
   * `dismiss()` - там надпись убирается вместе с поздравлением.
   */
  closeCard(): void {
    this.currentCard?.close();
  }
}
