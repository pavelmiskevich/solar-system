import type { PerspectiveCamera } from 'three';

import type { FlightControls } from '../camera/flight';
import type { OrbitControls } from '../camera/orbit';
import type { TravelController } from '../camera/travel';
import type { TourController } from '../camera/tour';
import type { SimClock } from '../core/clock';
import { belongsToScene, focusedField, repeats, type KeyPress } from '../core/keyRouting';
import type { BodyList } from './bodyList';
import type { HelpPanel } from './help';
import type { LabelLayer } from './labels';
import { pickBody, type PickCandidate } from './picking';
import { TouchGestures } from './touchGestures';
import type { SupportPanel } from './support';

/**
 * Ввод: клавиатура и клики по кадру.
 *
 * Вынесено из места сборки сцены отдельным модулем не ради размера файла. У
 * ввода своя связность: почти каждое действие здесь трогает сразу несколько
 * подсистем - клавиша прерывает перелёт и снимает выделение в списке, клик
 * либо ведёт к телу, либо забирает мышь. Разбираться в этих связях удобнее,
 * когда они собраны вместе, а не перемежаются с кадровым циклом.
 *
 * Модуль ничем не владеет и состояния не держит: он переводит события в вызовы
 * тех, кто владеет. Всё, что он меняет, живёт в переданных объектах.
 */

/**
 * Клавиши, которыми пользователь берёт управление на себя. Любая из них
 * прерывает перелёт: если человек тронул рули, он больше не пассажир.
 */
const TAKEOVER_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyC',
  'Space',
  'Escape',
]);

/** Модификаторы нажатия - то, по чему видно сочетание браузера. */
function pressOf(event: KeyboardEvent): Omit<KeyPress, 'field'> {
  return {
    code: event.code,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  };
}

export interface SceneInputOptions {
  /** Холст сцены: по нему приходят клики и от него берутся размеры кадра. */
  canvas: HTMLCanvasElement;
  camera: PerspectiveCamera;
  clock: SimClock;
  flight: FlightControls;
  travel: TravelController;
  tour: TourController;
  /** Орбитальный режим: протаскивание вращает, колесо приближает. */
  orbit: OrbitControls;
  labels: LabelLayer;
  bodyList: BodyList;
  help: HelpPanel;
  support: SupportPanel;
  /**
   * Тела, по которым можно попасть кликом. Достаточно минимального контракта
   * выбора: имя и цвет вводу не нужны, и требовать их значило бы привязывать
   * модуль к чужому типу без причины.
   */
  targets: readonly PickCandidate[];
  /** Начать перелёт к телу, выбранному зрителем: экскурсия на этом кончается. */
  travelTo(id: string): void;
  /**
   * Переключить множитель размеров на следующий.
   *
   * Именно вызов наружу, а не смена числа здесь: вместе с размером тела
   * отодвигается камера, чтобы угловой размер в кадре сохранился, - а это уже
   * работа со сценой, не с вводом.
   */
  cycleSizePreset(): void;
  /** Показать или убрать разметку неба: линии созвездий и имена звёзд. */
  toggleSky(): void;
  /**
   * Захватить тело, на которое показывают, - или отпустить захваченное.
   *
   * Ввод передаёт только имя тела под прицелом или под курсором и `null`,
   * если там пусто. Чем заменить пустоту, знает сцена: ввод не ведает ни
   * системы отсчёта, ни того, что захвачено сейчас.
   */
  toggleAimLock(id: string | null): void;
  /**
   * Попросить снимок кадра.
   *
   * Снять его прямо здесь нельзя: буфер WebGL живёт до вывода кадра, и к
   * обработчику клавиши в нём уже пусто. Ввод только просит - снимает
   * кадровый цикл, сразу после отрисовки.
   */
  takeSnapshot(): void;
  /** Список готовых видов. */
  scenarios: { toggle(): void };
  /** Список ближайших астрономических событий. */
  events: { toggle(): void };
  /** Подсказка внизу экрана; прячется, как только пользователь взял мышь. */
  hint?: HTMLElement | null;
  /** Закрыть плашку поздравления - надпись на небе при этом остаётся. */
  closeGreeting: () => void;
  /** Открыта ли плашка поздравления: Esc закрывает её, как и закрытый крестик. */
  greetingOpen(): boolean;
  /**
   * Снять подсветку выбора во всех списках - теле, готовых видах и событиях.
   *
   * Вызов наружу, а не `bodyList.setActive(null)` здесь: прерванный перелёт вёл
   * не только к телу, тот же курс держат и подсвеченный вид, и событие, а какой
   * из трёх списков подсвечен - знает только сцена (#296).
   */
  clearSelection(): void;
  /**
   * Снять подбор поля зрения под группу тел при взятии управления (#255).
   *
   * Клавиши полёта и щелчок по пустому небу уводят от показанного парада:
   * расширенный угол зрения обязан вернуться к обычному, а не оставаться на
   * всей последующей прогулке по системе.
   */
  clearGroupFrame(): void;
}

export function bindSceneInput(options: SceneInputOptions): void {
  bindKeyboard(options);
  bindPointer(options);
}

function bindKeyboard(options: SceneInputOptions): void {
  const { clock, travel, tour, labels, bodyList, help, support, orbit, flight } = options;

  window.addEventListener('keydown', (event) => {
    const field = focusedField(event.target);
    if (!belongsToScene({ ...pressOf(event), field })) return;

    // Удержание переключателя - одно нажатие, а не дребезг с частотой
    // автоповтора: удержанная P ставила и снимала паузу десятки раз. И проверка
    // стоит до блока «взял рули»: автоповтор не должен перерешать то, что
    // решило первое нажатие. Esc, закрывший справку, к автоповтору находил
    // диалог уже закрытым и снимал орбитальный режим - один физический жест
    // давал два результата (#253).
    if (event.repeat && !repeats(event.code)) return;

    // Esc выводит из поля: иначе фокус остался бы в нём, почти невидимый, и
    // следующая клавиша снова досталась бы полю. Кнопку он не трогает: она
    // забирает себе только пробел и Enter, а фокус на ней - то место, куда
    // человек с клавиатуры вернётся. Выводит после того, как закрылись
    // карточки: поля даты и скорости стоят в справке, и закрываясь, она сама
    // вернёт фокус туда, откуда её открыли.
    const leaveField =
      (field === 'text' || field === 'range') &&
      event.code === 'Escape' &&
      event.target instanceof HTMLElement
        ? event.target
        : null;

    // Esc, закрывающий открытый диалог, обязан оставить сцену в том же
    // состоянии, что и кнопка закрытия этого диалога: кнопка не снимает
    // орбитальный режим, не прерывает перелёт и не обрывает экскурсию. Иначе
    // одна и та же справка, закрытая клавишей и кнопкой, давала бы два разных
    // состояния (#231), а открытая во время перелёта плашка поздравления - ещё
    // и третий (#296).
    const closesDialog =
      event.code === 'Escape' &&
      (help.isOpen || support.isOpen || options.greetingOpen());

    if (TAKEOVER_KEYS.has(event.code) && !closesDialog) {
      if (tour.isActive) tour.cancel();
      if (travel.isActive) {
        travel.cancel();
        options.clearSelection();
      }
      // Тронул рули - вышел из орбитального режима. Иначе камера сопротивлялась
      // бы движению: каждый кадр она возвращалась бы на свою окружность.
      orbit.release();
      options.clearGroupFrame();
    }

    switch (event.code) {
      // Стрелки принадлежат экскурсии, пока она идёт: они переводят её на
      // соседнюю остановку, а не рулят камерой. Вне экскурсии заняты не они.
      case 'ArrowRight':
        if (tour.isActive) {
          event.preventDefault();
          tour.next();
        }
        break;
      case 'ArrowLeft':
        if (tour.isActive) {
          event.preventDefault();
          tour.previous();
        }
        break;
      case 'KeyT':
        if (tour.isActive) {
          tour.cancel();
        } else {
          help.setOpen(false);
          support.setOpen(false);
          tour.start();
        }
        break;
      case 'KeyB':
        bodyList.toggle();
        break;
      case 'KeyV':
        options.scenarios.toggle();
        break;
      case 'KeyE':
        options.events.toggle();
        break;
      case 'KeyH':
      case 'Slash':
        help.toggle();
        break;
      case 'Escape':
        options.closeGreeting();
        help.setOpen(false);
        support.setOpen(false);
        // Экскурсию клавиша обрывает только сама: закрытая справка или плашка
        // поздравления поверх неё - не повод её бросать (#296).
        if (!closesDialog && tour.isActive) tour.cancel();
        if (leaveField && document.activeElement === leaveField) leaveField.blur();
        break;
      case 'KeyP':
        clock.paused = !clock.paused;
        break;
      case 'Comma':
        clock.stepScale(-1);
        break;
      case 'Period':
        clock.stepScale(1);
        break;
      case 'KeyL':
        labels.setEnabled(!labels.isEnabled());
        break;
      case 'KeyM':
        options.cycleSizePreset();
        break;
      case 'KeyK':
        options.takeSnapshot();
        break;
      case 'KeyN':
        options.toggleSky();
        break;
      case 'KeyF':
        // Захватывается то, на что человек показывает: с захваченной мышью -
        // прицел в центре кадра, без неё - курсор, то есть подсвеченная
        // подпись. Ровно тот же выбор, каким отработал бы щелчок.
        options.toggleAimLock(flight.isLocked ? pickAtCrosshair(options) : labels.highlightedId);
        break;
      default:
        break;
    }
  });
}

/**
 * Тело под прицелом в центре кадра - или null, если там пусто.
 *
 * Нужно только захвату цели: у щелчка есть свои координаты, а у клавиши их
 * нет, и целиться ей больше нечем.
 */
function pickAtCrosshair(options: SceneInputOptions): string | null {
  const { canvas } = options;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const hit = pickBody(width / 2, height / 2, options.targets, options.camera, width, height);
  return hit?.candidate.id ?? null;
}

/** Сдвиг курсора, начиная с которого нажатие считается протаскиванием, пиксели. */
const DRAG_THRESHOLD_PX = 4;

/**
 * Сдвиг, начиная с которого протаскивание во время экскурсии считается
 * свайпом, пиксели.
 *
 * Порог большой нарочно: внутри него жест ещё не решён - экскурсия не
 * оборвана, но и остановка не сменена. Мелкое движение пальца при нажатии не
 * должно ни того, ни другого.
 */
const SWIPE_THRESHOLD_PX = 48;

function bindPointer(options: SceneInputOptions): void {
  const { canvas, camera, flight, travel, tour, labels, targets, travelTo, hint, orbit } = options;

  // Подсказка по управлению уходит, как только пользователь взял мышь.
  //
  // Не `once`: подсказка возвращается, когда закрывается плашка поздравления -
  // она стояла на её месте только на время поздравления. Одноразовый слушатель
  // сгорал от первого же щелчка, и подсказка, данная снова, оставалась на
  // экране навсегда - гасить её было уже некому (#296).
  canvas.addEventListener('click', () => hint?.classList.add('hidden'));

  /*
   * Протаскивание вращает тело перед камерой.
   *
   * Порог в несколько пикселей отделяет протаскивание от клика: без него
   * дрожание руки при нажатии превращало бы каждый клик по телу в поворот на
   * долю градуса и отменяло бы перелёт. Клик после протаскивания подавляется -
   * иначе отпускание кнопки где-нибудь над Юпитером внезапно уводило бы к нему.
   */
  let dragging = false;
  let moved = 0;
  let lastX = 0;
  let lastY = 0;

  /*
   * Протаскивание пальцем, начатое во время экскурсии, не решает свою судьбу
   * сразу.
   *
   * Горизонтальное движение переводит экскурсию на соседнюю остановку, а всё
   * остальное обрывает. Отличить одно от другого можно только по движению,
   * поэтому касание лишь запоминает точку, а решение принимается на первом же
   * сдвиге сверх порога (или на отпускании - тогда это был щелчок).
   *
   * Мыши свайп не нужен: у неё под рукой клавиатура, и остановки листают
   * стрелки. Протаскивание мышью - это осмотр, и оно обрывает экскурсию сразу.
   */
  let swipeFrom: { x: number; y: number } | null = null;

  /*
   * Пальцем управляют иначе, чем мышью, и различает их не устройство, а само
   * событие: `pointerType` у каждого свой, и ноутбук с сенсорным экраном
   * слушается обоих.
   *
   * Разница в двух вещах. Осмотр: мышь для него захватывается, а палец
   * захватить нельзя - значит, протаскивание делает то, что в свободном полёте
   * делает захваченная мышь. И приближение: колеса на телефоне нет, вместо
   * него щипок.
   */
  const gestures = new TouchGestures({
    onDrag(dx, dy) {
      moved += Math.abs(dx) + Math.abs(dy);
      // У тела протаскивание поворачивает его перед камерой, в пустоте -
      // поворачивает взгляд. Жест один и тот же, и выбор между ними тот же,
      // что у колеса: есть тело, вокруг которого ходит камера, или нет.
      if (orbit.isActive) orbit.drag(dx, dy, canvas.clientHeight);
      else flight.lookBy(dx, dy);
    },
    onPinch(factor) {
      // Развели пальцы - приблизились: расстояние до тела уменьшается во
      // столько же раз, во сколько разошлись пальцы.
      moved += Math.abs(1 - factor) * canvas.clientHeight;
      orbit.zoomBy(1 / factor);
    },
  });

  /** Чем начат текущий жест: у касания и у мыши разные последствия щелчка. */
  let touchGesture = false;

  /**
   * Подсветка тела под курсором.
   *
   * Считается тем же выбором, что и щелчок, - иначе подсветилось бы одно, а
   * улетели бы к другому. Пока мышь захвачена, курсора нет и целятся прицелом
   * в центре кадра: подсвечивать там нечего, это делает сам прицел.
   */
  canvas.addEventListener('pointermove', (event) => {
    // Наведение пальцем не существует: палец или касается, или его нет. Будь
    // иначе, подсветка оставалась бы висеть на теле после касания по нему.
    if (flight.isLocked || event.pointerType === 'touch') {
      labels.setHighlighted(null);
      canvas.style.cursor = '';
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const hit = pickBody(
      event.clientX - rect.left,
      event.clientY - rect.top,
      targets,
      camera,
      canvas.clientWidth,
      canvas.clientHeight,
    );

    labels.setHighlighted(hit?.candidate.id ?? null);
    // Указатель - обещание, что здесь есть куда нажать. Обещание держится
    // ровно тем же выбором, каким отработает щелчок.
    canvas.style.cursor = hit ? 'pointer' : '';
  });

  // Курсор ушёл с холста - подсветке неоткуда взяться.
  canvas.addEventListener('pointerleave', () => {
    labels.setHighlighted(null);
    canvas.style.cursor = '';
  });

  canvas.addEventListener('pointerdown', (event) => {
    touchGesture = event.pointerType === 'touch';

    if (tour.isActive) {
      // Пока экскурсия идёт, судьба касания решается по движению. Свайп нужен
      // и на перелёте между остановками, где орбитального режима ещё нет, -
      // поэтому проверка орбиты сюда не входит.
      //
      // Мышь сюда не допущена. С ней протаскивание, принятое за свайп,
      // уводило к следующей планете того, кто взялся повернуть текущую, а
      // короткое не делало ничего, пока экскурсия поворачивала тело сама.
      // Нажатие мышью обрывает экскурсию, и дальше это обычный осмотр.
      if (event.pointerType !== 'mouse' && event.button === 0 && !flight.isLocked) {
        swipeFrom = { x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      tour.cancel();
    }

    // Касания разбираются отдельно, ниже: у пальца своя цель - не только
    // холст, но и подписи над ним.
    if (event.pointerType === 'touch') return;

    // Захваченная мышь - это свободный полёт: там осмотр идёт движением мыши,
    // а не протаскиванием, и перехватывать его нечего.
    if (event.button !== 0 || flight.isLocked || !orbit.isActive) return;

    // Путь нового жеста обнулён перехватом нажатия ниже: он один видит и
    // подписи, и экскурсию, и свободный полёт.
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  });

  /**
   * Решает судьбу касания, начатого во время экскурсии, по его движению.
   *
   * Если жест решился осмотром, экскурсия оборвана, и возвращается путь,
   * который палец уже прошёл: начатое движение надо подхватить вращением,
   * чтобы жест не пропал. Иначе - null.
   */
  const resolveSwipe = (event: PointerEvent): number | null => {
    if (!swipeFrom) return null;
    const dx = event.clientX - swipeFrom.x;
    const dy = event.clientY - swipeFrom.y;

    // Горизонталь - перемотка: движение влево уводит к следующей
    // остановке, вправо - к предыдущей, как листают страницы. Жест на этом
    // истрачен: следующий шаг - следующим жестом.
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
      swipeFrom = null;
      moved = Math.abs(dx) + Math.abs(dy);
      if (dx < 0) tour.next();
      else tour.previous();
      return null;
    }

    // Вертикаль - человек взялся осматривать сам: экскурсия обрывается.
    if (Math.abs(dy) >= SWIPE_THRESHOLD_PX) {
      swipeFrom = null;
      tour.cancel();
      return Math.abs(dx) + Math.abs(dy);
    }

    return null;
  };

  canvas.addEventListener('pointermove', (event) => {
    if (swipeFrom) {
      const path = resolveSwipe(event);
      if (path !== null && orbit.isActive) {
        dragging = true;
        moved = path;
        lastX = event.clientX;
        lastY = event.clientY;
      }
      return;
    }

    if (!dragging) return;

    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;

    moved += Math.abs(dx) + Math.abs(dy);
    if (moved < DRAG_THRESHOLD_PX) return;

    orbit.drag(dx, dy, canvas.clientHeight);
  });

  const endDrag = (event: PointerEvent): void => {
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);


    // Жест кончился, так и не став свайпом, - значит это был щелчок по
    // холсту, а он экскурсию обрывает, как обрывал всегда.
    if (swipeFrom) {
      swipeFrom = null;
      tour.cancel();
    }

    dragging = false;
  };

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // Колесо в орбитальном режиме приближает и отдаляет; в свободном полёте оно
  // по-прежнему подстраивает скорость - там приближать нечего. Подписка на
  // колесо одна, здесь: раньше полёт слушал его сам и менял скорость и в
  // орбитальном режиме, заодно с приближением.
  canvas.addEventListener(
    'wheel',
    (event) => {
      if (tour.isActive) tour.cancel();
      if (orbit.isActive && !flight.isLocked) orbit.zoom(event.deltaY);
      else flight.adjustSpeed(event.deltaY);
    },
    { passive: true },
  );

  /*
   * Клик по кадру.
   *
   * Смысл клика зависит от того, захвачена ли мышь. Захвачена - курсора нет, и
   * выбор идёт по прицелу в центре кадра. Не захвачена - по самому курсору.
   * Попали в тело - летим к нему; попали в пустоту - берём мышь и смотрим сами.
   */
  canvas.addEventListener('click', (event) => {
    if (tour.isActive) tour.cancel();

    const width = canvas.clientWidth;
    const height = canvas.clientHeight;

    let x = width / 2;
    let y = height / 2;
    if (!flight.isLocked) {
      const rect = canvas.getBoundingClientRect();
      x = event.clientX - rect.left;
      y = event.clientY - rect.top;
    }

    const hit = pickBody(x, y, targets, camera, width, height);
    if (hit) {
      travelTo(hit.candidate.id);
      return;
    }

    if (travel.isActive) {
      travel.cancel();
      options.clearSelection();
      options.clearGroupFrame();
      return;
    }

    // Щелчок по пустому небу уводит от парада к свободному осмотру (#255).
    options.clearGroupFrame();

    // Захват мыши на сенсорном экране и невозможен, и вреден: захватывать
    // нечего, а захваченным полёт считал бы себя всерьёз - и перестал бы
    // слушаться пальца. Касание по пустому небу там не делает ничего: осмотр
    // и без него идёт протаскиванием.
    if (!touchGesture) flight.requestLook();
  });

  /*
   * Жесты пальцем слушает окно, а не холст.
   *
   * Палец попадает не только в холст: подписи тел лежат поверх него и ловят
   * касания сами - подпись это кнопка перелёта. На телефоне их в кадре
   * десяток, и жест, начавшийся на подписи, пропадал бы целиком; щипку хватило
   * бы и одного пальца на подписи, чтобы приближение не случилось вовсе.
   *
   * Поэтому сценой считается холст вместе с подписями над ним, а всё
   * остальное - кнопки, списки, карточки - сценой не считается: там палец
   * листает список, а не поворачивает камеру.
   */
  const isScene = (target: EventTarget | null): boolean =>
    target === canvas || (target instanceof Element && target.closest('.label') !== null);

  /*
   * Свайп по экскурсии, начатый на подписи тела.
   *
   * Холст такого касания не видит: оно досталось подписи, и все его движения
   * идут ей же. А подписей на телефоне в кадре десяток, и какие из них окажутся
   * под пальцем, решает положение планет на сегодня: свайп пропадал молча, в
   * один день через раз, в другой ни разу. Поэтому касание подписи во время
   * экскурсии разбирается здесь тем же порядком, что и касание холста.
   *
   * Короткое касание подписи остаётся щелчком по ней - то есть выбором тела,
   * как и было. Поэтому указатель не перехватывается холстом: щелчок тогда
   * достался бы не подписи.
   */
  let swipeOnLabel = false;

  window.addEventListener(
    'pointerdown',
    (event) => {
      /*
       * Путь протаскивания живёт ровно один жест.
       *
       * Он гасит щелчок, которым кончилось протаскивание, а тот щелчок всегда
       * приходит раньше следующего нажатия. Значит, пережив свой жест, путь
       * способен погасить только чужой щелчок - и гасил: протаскивание пальцем
       * щелчка не даёт вовсе, а мышиный не доходит до сцены, когда кнопку
       * отпустили над панелью или за краем окна. Первый щелчок нового жеста -
       * по подписи, планете или пустому небу - пропадал бесследно.
       *
       * Сбрасывается путь нажатием, а не отпусканием: к тому времени, как
       * приходит щелчок своего жеста, нового нажатия ещё не было. Второй палец
       * щипка - не новое нажатие в этом смысле: путь у жеста уже есть, и щипок
       * кончается щелчком, который надо погасить.
       *
       * Здесь, а не в ветках ниже, потому что нажатие на сцену бывает и у
       * подписи, которой холст не виден, и во время экскурсии, и в свободном
       * полёте, где протаскивание мыши не начинается вовсе.
       */
      const firstFinger = event.pointerType !== 'touch' || gestures.fingers === 0;
      if (event.button === 0 && isScene(event.target) && firstFinger) moved = 0;

      if (
        tour.isActive &&
        event.pointerType !== 'mouse' &&
        event.button === 0 &&
        !flight.isLocked &&
        event.target !== canvas &&
        isScene(event.target)
      ) {
        swipeFrom = { x: event.clientX, y: event.clientY };
        swipeOnLabel = true;
        return;
      }

      // Экскурсия разбирает касание сама: по его движению она решает,
      // перемотать себя или оборваться, и осмотру это касание не отдаётся.
      if (event.pointerType !== 'touch' || tour.isActive || !isScene(event.target)) return;

      touchGesture = true;
      gestures.down(event.pointerId, event.clientX, event.clientY);
    },
    true,
  );

  window.addEventListener(
    'pointermove',
    (event) => {
      if (swipeOnLabel) {
        const path = resolveSwipe(event);
        // Решился осмотром - дальше это обычный жест пальцем: экскурсии уже
        // нет, и вращение подхватывает движение с этой точки.
        if (path !== null && event.pointerType === 'touch') {
          swipeOnLabel = false;
          moved = path;
          gestures.down(event.pointerId, event.clientX, event.clientY);
        }
        return;
      }
      if (event.pointerType === 'touch')
        gestures.move(event.pointerId, event.clientX, event.clientY);
    },
    true,
  );

  const endTouch = (event: PointerEvent): void => {
    // Касание подписи, так и не ставшее свайпом, - щелчок по ней, и его
    // разберёт сама подпись.
    if (swipeOnLabel) {
      swipeOnLabel = false;
      swipeFrom = null;
    }
    if (event.pointerType === 'touch') gestures.up(event.pointerId);
  };

  window.addEventListener('pointerup', endTouch, true);
  window.addEventListener('pointercancel', endTouch, true);

  /*
   * Щелчок, оказавшийся концом жеста, щелчком не считается.
   *
   * Гасится он на перехвате, раньше всех остальных обработчиков, и тому две
   * причины. Протаскивание кончается над чем попало - над подписью в том числе,
   * а у подписи свой обработчик, и проверка внутри чужого до него не доходит:
   * палец, повернувший сцену, уводил бы к случайному телу. И экскурсия: свайп
   * по остановкам кончается щелчком по холсту, и обрывать её этим щелчком
   * значило бы отменять только что сделанный переход.
   */
  window.addEventListener(
    'click',
    (event) => {
      if (!isScene(event.target) || moved < DRAG_THRESHOLD_PX) return;
      moved = 0;
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );

  // Прицел показывается только когда мышь захвачена: без захвата целятся курсором.
  document.addEventListener('pointerlockchange', () => {
    document.body.classList.toggle('locked', document.pointerLockElement !== null);
  });
}
