import { Euler, Quaternion, Vector3 } from 'three';

import { language } from '../i18n';
import type { EventFrame, EventRow } from '../data/events';
import { greetingAddressJd } from '../data/greetings';
import { scenarioById } from '../data/scenarios';
import type { BodyView, FreeView, SceneState } from '../core/sceneState';
import type { SimClock } from '../core/clock';
import { DEG } from '../core/units';
import type { AimLock } from './aimLock';
import type { FlightControls } from './flight';
import { fitFovDeg } from './framing';
import type { ReferenceFrame } from './frame';
import type { OrbitControls } from './orbit';
import type { TravelController, TravelTarget } from './travel';

/**
 * Показ видов: готового вида, события из списка, поздравления и ссылки.
 *
 * Всё это один вопрос - «покажи вот этот кадр» - и он раньше жил рядом с
 * разметкой, из-за чего проверить его можно было только открыв страницу. Здесь
 * собран сам ответ, без страницы: модуль получает часы, камеру и цели
 * параметрами и ничего не знает ни про список тел, ни про DOM - подсветку
 * выбранного и отмену экскурсии он просит сделать хозяина страницы. Отсюда и
 * проверка: настоящие часы с перелётом собираются в тесте за десять строк.
 *
 * Дата и скорость времени ставятся рывком, а камера летит: анимировать
 * календарь нечем, да и незачем - «Кольца Сатурна с ребра» без нужной даты
 * просто не кольца с ребра. Ссылка - исключение: там обещан кадр, а не дорога
 * к нему, поэтому `apply` ставит камеру на место сразу.
 */

/** Открытое поздравление: его имя и сутки UT, на которых разложена надпись. */
export interface ActiveGreeting {
  id: string;
  layoutJd: number;
}

/**
 * Отклик интерфейса на показанный вид.
 *
 * Выбранным может быть одновременно или тело, или готовый вид, или событие:
 * окна стоят друг над другом и спорили бы за внимание зрителя. Подсказка
 * правого угла гасится вместе с ними - пока летим, она врёт о скорости полёта.
 */
export interface ViewSelection {
  setBody(id: string | null): void;
  setScenario(id: string | null): void;
  setEvent(id: string | null): void;
  hideHint(): void;
}

export interface ViewDependencies {
  clock: SimClock;
  flight: FlightControls;
  travel: TravelController;
  frame: ReferenceFrame;
  orbit: OrbitControls;
  aim: AimLock;
  /** Положение Солнца: перелёт встаёт с освещённой стороны цели. */
  sunPosition: Vector3;
  /** Тела сцены; неизвестного тела может и не быть - вид тогда не показан. */
  findTarget(id: string): TravelTarget | undefined;
  /** Множитель размеров сейчас: он тоже часть кадра, которым делятся (#252). */
  sizeExaggeration(): number;
  /**
   * Поставить множитель размеров (например, из ссылки до расстановки камеры
   * или `1` перед постановкой камеры по эфемеридам). Объединяет прежний
   * `resetBodySizes` и восстановление `m=` из адреса (#252).
   */
  setSizeExaggeration(value: number): void;
  /**
   * Переставить тела на данные сутки, не дожидаясь кадра.
   *
   * Нужен наблюдателю на планете: его точка считается по эфемеридам даты вида,
   * а привязка отсчитывает переезд от того места, где тело стоит сейчас. Начать
   * её от прежней даты значило бы добавить камере весь переезд между ними -
   * сотни миллионов километров за кадр.
   */
  placeBodies(jd: number): void;
  /**
   * Отменить экскурсию: вид выбрал зритель, и она на этом кончается. Вызывается
   * до перелёта, иначе её отмена сняла бы тот перелёт, что заказан сейчас.
   */
  stopTour(): void;
  /** Закрыть плашку поздравления и убрать надпись с неба. */
  dismissGreeting(): void;
  /** Открытая плашка поздравления, если она сейчас на экране. */
  activeGreeting(): ActiveGreeting | null;
  selection: ViewSelection;
  /** Сброс экспозиции после мгновенной перестановки камеры: иначе первый кадр белый. */
  resetExposure(distance: number): void;
  /** Пропорции окна (ширина к высоте): по ним кадру группы берут поле зрения. */
  aspect(): number;
  /**
   * Базовое поле зрения сцены, градусы; null - вернуть обычное. Показать
   * группу тел просят поле, подобранное по её угловым границам и пропорциям
   * окна, - любой другой вид просит обычное (#255).
   */
  setBaseFov(fov: number | null): void;
}

export class ViewPresenter {
  /** Рабочие объекты - чтобы не создавать их каждый кадр. */
  private readonly euler = new Euler();
  private readonly orientation = new Quaternion();
  private readonly offset = new Vector3();
  private readonly position = new Vector3();

  /**
   * Угловые границы показанной сейчас группы тел или null.
   *
   * Пока они показаны, поле зрения сцены подобрано под них и пропорции окна;
   * поворот экрана перебирает подбор по `refit`. Любой другой вид или взятие
   * управления пользователем сбрасывает и границы, и поле (#255).
   */
  private groupFrame: EventFrame | null = null;

  constructor(private readonly deps: ViewDependencies) {}

  /**
   * Куда смотрит сцена прямо сейчас - в том виде, в каком это пишется в адрес.
   *
   * Пока камера привязана к телу, вид описывается телом, расстоянием в его
   * радиусах и двумя углами: такая запись переживает смену даты, потому что
   * тело к тому времени уедет по орбите, а вид останется прежним. В свободном
   * полёте привязки нет, и остаётся записать мировые координаты и направление
   * взгляда. Посреди перелёта вид тоже свободный: орбитальный режим ещё не
   * включён, и врать про привязку было бы хуже, чем записать честную точку.
   */
  read(): SceneState {
    const { clock, flight, frame, orbit, travel } = this.deps;
    const greeting = this.deps.activeGreeting();

    const state: SceneState = {
      // Пока открыто поздравление, дата не уходит из суток его раскладки: по
      // ссылке, снятой после полуночи UT, надпись встаёт туда же, куда смотрит
      // камера из ссылки.
      jd: greeting ? greetingAddressJd(greeting.layoutJd, clock.jd) : clock.jd,
      timeScale: clock.timeScale,
      paused: clock.paused,
      language: language(),
      // Видят тела или нет - на кадр влияет ступень размеров: от неё зависят
      // видимые радиусы, орбиты спутников и положение Земли относительно
      // барицентра, с которыми снимались и координаты камеры (#252).
      sizeExaggeration: this.deps.sizeExaggeration(),
    };
    if (greeting) state.greeting = greeting.id;

    const held = frame.targetId ? this.deps.findTarget(frame.targetId) : undefined;

    if (held && orbit.isActive && !travel.isActive) {
      state.view = {
        kind: 'body',
        body: held.id,
        // Радиусы видимые, а не настоящие: множитель размеров меняет и то, и
        // другое, но сохранить надо картинку - насколько крупным тело в кадре.
        radii: orbit.radius / Math.max(held.radius, 1e-6),
        azimuth: orbit.azimuthAngle / DEG,
        elevation: orbit.elevationAngle / DEG,
      };

      return state;
    }

    this.euler.setFromQuaternion(flight.quaternion, 'YXZ');
    const free: FreeView = {
      kind: 'free',
      position: [flight.worldPosition.x, flight.worldPosition.y, flight.worldPosition.z],
      yaw: this.euler.y / DEG,
      pitch: this.euler.x / DEG,
    };
    // Привязка без орбитального режима - это наблюдатель на планете: тело
    // возит камеру под ним, а смотрит она в небо. Записать такой вид телом
    // значило бы вернуть взгляд к планете, поэтому в адрес идёт свободный вид -
    // но с хозяином, иначе ссылка отпустит камеру ровно там, где её ставили.
    if (held && !travel.isActive) free.host = held.id;
    state.view = free;

    return state;
  }

  /**
   * Поставить сцену в состояние из ссылки - сразу, без перелёта.
   *
   * Перелёт здесь был бы кино вместо обещанного кадра: человек открыл ссылку
   * «смотри, вот затмение», а ему семь секунд показывают дорогу к нему.
   *
   * Множитель размеров - исключение из «часы здесь ни при чём»: он ставится
   * первым, потому что координаты в ссылке сняты при нём. Дата и скорость
   * времени по-прежнему не местное дело: к моменту ссылки часы уже заведены -
   * их ставит запуск страницы или `showFreeView`.
   */
  apply(state: SceneState): void {
    // Множитель ставится первым и до всякой камеры (#252): координаты в ссылке
    // сняты при нём, а без него тела остались бы настоящими - и тот же кадр
    // стал бы другим. Ссылка без множителя оставляет ступень как есть: так
    // открываются все ссылки, разосланные до #252.
    if (state.sizeExaggeration !== undefined) {
      this.deps.setSizeExaggeration(state.sizeExaggeration);
    }

    const { view } = state;
    if (!view) return;

    const { flight, frame, orbit, aim } = this.deps;

    if (view.kind === 'body') {
      const target = this.deps.findTarget(view.body);
      if (!target) return;

      const distance = view.radii * Math.max(target.radius, 1e-6);

      directionFromAngles(view.azimuth, view.elevation, this.offset)
        .multiplyScalar(distance)
        .add(target.worldPosition);

      flight.placeLookingAt(this.offset, target.worldPosition);
      frame.lockTo(target);
      aim.release();
      orbit.engage(flight.worldPosition, target.worldPosition);
      this.deps.selection.setBody(target.id);
      this.deps.resetExposure(flight.worldPosition.length());

      return;
    }

    this.position.set(view.position[0], view.position[1], view.position[2]);
    this.euler.set(view.pitch * DEG, view.yaw * DEG, 0, 'YXZ');
    this.orientation.setFromEuler(this.euler);

    // Точка взгляда вместо углов: камера умеет вставать «отсюда - туда», и
    // заводить ради ссылки второй способ её ставить незачем. Миллион километров
    // впереди - просто достаточно далеко, чтобы направление снялось точно.
    this.offset
      .set(0, 0, -1)
      .applyQuaternion(this.orientation)
      .multiplyScalar(1e6)
      .add(this.position);

    flight.placeLookingAt(this.position, this.offset);

    // Наблюдатель на планете стоит на ней, даже когда она уходит по орбите, -
    // система отсчёта остаётся у её хозяина. Орбитальный режим при этом гаснет:
    // он разворачивает взгляд на центр планеты, а наблюдатель смотрит вверх,
    // на Солнце. Хозяина нет - вид свободен целиком, как парад планет.
    const host = view.host ? this.deps.findTarget(view.host) : undefined;
    if (host) {
      // Тела переедут на новую дату только со следующим кадром, а точка этого
      // вида посчитана по эфемеридам именно этой даты: привязка, начатая от
      // прежнего положения планеты, добавила бы камере весь переезд между датами.
      if (state.jd !== undefined) this.deps.placeBodies(state.jd);
      frame.lockTo(host);
    } else frame.release();
    orbit.release();

    this.deps.resetExposure(flight.worldPosition.length());
  }

  /**
   * Показать готовый вид.
   *
   * Точка прибытия у вида своя: обычный перелёт встаёт в 3.4 радиуса с
   * освещённой стороны, и этим углом ребра колец не покажешь.
   */
  showScenario(id: string): void {
    this.deps.dismissGreeting();
    const scenario = scenarioById(id);
    if (!scenario) return;

    // Готовый вид выбирает зритель - как тело и событие: экскурсия на этом кончается.
    this.deps.stopTour();
    // Вид с поверхности не имеет тела-цели: перелёта нет, камера встаёт прямо в
    // точку под осью тени тем же способом, каким сцена восстанавливается по
    // ссылке, - иначе перелёт нацелил бы её на центр планеты, а не на Солнце.
    if (scenario.state.view.kind === 'free') {
      // Координаты на оси тени рассчитаны для настоящих размеров планеты и спутника.
      this.deps.setSizeExaggeration(1);
      this.showFreeView(scenario.state);
    } else if (!this.showView(scenario.body, { ...scenario.state, view: scenario.state.view })) {
      return;
    }
    this.deps.selection.setScenario(id);
    this.deps.selection.setEvent(null);
  }

  /**
   * Показать событие из списка ближайших.
   *
   * К телу летим как к готовому виду. У парада, сближения и прохождения
   * точка наблюдения уже рассчитана в километрах от настоящей Земли.
   */
  showEvent(row: EventRow): void {
    this.deps.dismissGreeting();
    // Событие выбирает зритель - как тело и готовый вид: экскурсия кончается.
    this.deps.stopTour();
    if (row.state.view.kind === 'free') {
      // При увеличении тел точка наблюдения у Земли или под тенью спутника
      // может оказаться внутри планеты.
      this.deps.setSizeExaggeration(1);
      this.showFreeView(row.state);
      // Кадр группы берётся по её угловым границам и пропорциям окна: у
      // вертикального экрана те же участники просят куда более широкое поле,
      // чем у горизонтального (#255). Границ нет у тесных геоцентрических
      // видов и видов с поверхности под тенью спутника.
      this.groupFrame = row.frame ?? null;
      this.refit();
    } else if (!this.showView(row.body, { ...row.state, view: row.state.view })) {
      return;
    }

    this.deps.selection.setScenario(null);
    this.deps.selection.setEvent(row.id);
  }

  /**
   * Переставить поле зрения показанной группы под нынешние пропорции окна.
   *
   * Зовётся при показе события и при повороте экрана или resize: кадр был взят
   * под прежние пропорции, а с новыми крайние участники снова могут не влезть.
   * Без показанной группы делать нечего: обычное поле от размеров окна не
   * зависит.
   */
  refit(): void {
    if (!this.groupFrame) return;
    const aspect = this.deps.aspect();
    if (!(aspect > 0)) return;
    this.deps.setBaseFov(fitFovDeg(this.groupFrame, aspect));
  }

  /**
   * Снять подбор поля зрения под группу тел.
   *
   * Зовётся при любом уходе от парада - перелёте к телу, запуске экскурсии и
   * взятии рулей: иначе расширенный угол и `groupFrame` пережили бы событие,
   * а любой resize снова раздвигал бы поле посреди облёта планеты (#255).
   */
  clearGroupFrame(): void {
    if (!this.groupFrame) return;
    this.groupFrame = null;
    this.deps.setBaseFov(null);
  }

  /**
   * Показать вид, у которого нет тела-цели.
   *
   * Для события с околоземной точки и для поздравления камера сразу встаёт
   * на место и разворачивается, как при восстановлении сцены по ссылке.
   */
  showFreeView(state: SceneState): void {
    const { clock, travel, frame, orbit, aim } = this.deps;
    if (state.jd !== undefined) clock.jd = state.jd;
    if (state.timeScale !== undefined) clock.timeScale = state.timeScale;
    clock.paused = state.paused ?? false;

    travel.cancel();
    // Привязка снимается, но `apply` вернёт её, если у вида есть планета-хозяин:
    // наблюдатель под тенью спутника обязан остаться под этой тенью.
    frame.release();
    orbit.release();
    aim.release();
    // Кадр здесь обычный: ни поздравление, ни ссылка на свободный вид группы
    // не несут - поле по умолчанию. У события с группой showEvent подберёт
    // его сразу после этого.
    this.groupFrame = null;
    this.deps.setBaseFov(null);
    this.apply(state);

    this.deps.selection.setBody(null);
    this.deps.selection.hideHint();
  }

  /**
   * Поставить дату и увести камеру к телу под нужным углом.
   *
   * @returns удалось ли: тела с таким именем в сцене может и не быть
   */
  showView(bodyId: string, state: SceneState & { view: BodyView }): boolean {
    const target = this.deps.findTarget(bodyId);
    if (!target) return false;

    const { clock, flight, travel, frame, orbit, aim } = this.deps;
    if (state.jd !== undefined) clock.jd = state.jd;
    if (state.timeScale !== undefined) clock.timeScale = state.timeScale;
    clock.paused = state.paused ?? false;

    // Тела переедут на новую дату только со следующим кадром. Ни точке прибытия,
    // ни началу перелёта это не вредит: и то и другое перелёт отсчитывает от
    // положения цели в своём кадре, а не от замера, снятого здесь (#226).
    frame.release();
    orbit.release();
    aim.release();
    // Вид на тело или готовый вид не показывают группу: поле зрения - обычное.
    this.groupFrame = null;
    this.deps.setBaseFov(null);
    travel.start(target, flight.worldPosition, this.deps.sunPosition, {
      direction: directionFromAngles(state.view.azimuth, state.view.elevation, this.offset),
      // В радиусах, а не в километрах: перелёт пересчитает дистанцию против
      // текущего радиуса каждый кадр, и смена масштаба в середине полёта
      // не уведёт камеру под поверхность (#251).
      distanceInRadii: state.view.radii,
    });

    this.deps.selection.setBody(target.id);
    this.deps.selection.hideHint();
    return true;
  }
}

/**
 * Направление от тела по азимуту и возвышению.
 *
 * Соглашение то же, по которому орбитальный режим раскладывает смещение
 * камеры на углы: азимут отсчитывается от оси z, возвышение - от плоскости.
 * Общая функция затем, чтобы ссылка и готовые виды не разошлись в трактовке
 * одних и тех же двух чисел.
 */
export function directionFromAngles(azimuth: number, elevation: number, out: Vector3): Vector3 {
  const az = azimuth * DEG;
  const el = elevation * DEG;

  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
}
