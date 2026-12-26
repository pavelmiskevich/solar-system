import { describe, expect, it, vi } from 'vitest';

import { bindSceneInput, type SceneInputOptions } from '../src/ui/input';

/**
 * Esc и щелчок по кадру в обработчике ввода.
 *
 * Esc входит в набор клавиш «взял рули», но он же закрывает справку, панель
 * поддержки и плашку поздравления. Закрытие обязано оставлять сцену в том же
 * состоянии, что и кнопка закрытия этого диалога: кнопка не снимает орбитальный
 * режим, не прерывает перелёт и не обрывает экскурсию. Иначе одна и та же
 * справка, закрытая клавишей и кнопкой, давала бы два разных состояния (#231),
 * а открытая во время перелёта плашка поздравления - ещё и третий (#296).
 * При закрытых диалогах Esc обязан по-прежнему отдавать управление камере.
 *
 * Рядом - то, чем ввод распоряжается по щелчку по кадру: прерывание перелёта
 * гасит подсветку во всех трёх списках, а подсказка управления уходит каждым
 * щелчком, а не только первым (#296).
 *
 * Проверка идёт на настоящем обработчике bindSceneInput: подмена одна -
 * окно, документ и холст вместо браузера, как в тесте захвата цели.
 */

/** Обработчики, которые ввод повесил на окно и документ, по типу события. */
const listeners = new Map<string, (event: KeyboardEvent) => void>();
const domStub = {
  addEventListener(type: string, handler: (event: never) => void) {
    listeners.set(type, handler as (event: KeyboardEvent) => void);
  },
  removeEventListener() {},
  activeElement: null,
};
Object.assign(globalThis, { document: domStub, window: domStub });

/** Слать клавишу окну так, как это делает браузер без поля в фокусе. */
function press(code: string, repeat = false): void {
  const handler = listeners.get('keydown');
  if (!handler) throw new Error('ввод не повесил обработчик keydown');
  handler({
    code,
    target: null,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat,
  } as unknown as KeyboardEvent);
}

/**
 * Холст, который слушает клики по правилам браузера.
 *
 * Главное правило - `once`: такой обработчик снимается после первого вызова.
 * На нём и держится проверка подсказки: слушатель с `once` сгорал от первого
 * же щелчка, и подсказка, возвращённая закрытием плашки поздравления, оставалась
 * на экране навсегда - гасить её было уже некому.
 */
function makeCanvas() {
  interface CanvasClick {
    handler: (event: unknown) => void;
    once: boolean;
    fired: boolean;
  }
  const clicks: CanvasClick[] = [];

  return {
    clientWidth: 900,
    clientHeight: 600,
    style: {},
    addEventListener(
      type: string,
      handler: (event: unknown) => void,
      options?: { once?: boolean },
    ) {
      if (type !== 'click') return;
      clicks.push({ handler, once: options?.once ?? false, fired: false });
    },
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0 };
    },
    /** Щелчок по пустому небу там, где нет ни одного тела. */
    click() {
      for (const entry of clicks) {
        if (entry.once && entry.fired) continue;
        entry.fired = true;
        entry.handler({ clientX: 10, clientY: 10 });
      }
    },
  };
}

/** Карточка с открыванием/закрыванием: setOpen меняет состояние, как живая. */
function panel(open: boolean) {
  const self = {
    isOpen: open,
    setOpen: vi.fn((next: boolean) => {
      self.isOpen = next;
    }),
  };
  return self;
}

interface MountState {
  helpOpen?: boolean;
  supportOpen?: boolean;
  greetingOpen?: boolean;
  tourActive?: boolean;
  travelActive?: boolean;
}

/** Собрать ввод со заглушками подсистем; орбитальный режим включён всегда. */
function mount(state: MountState = {}) {
  const help = panel(state.helpOpen ?? false);
  const support = panel(state.supportOpen ?? false);
  const tour = { isActive: state.tourActive ?? false, cancel: vi.fn() };
  const travel = { isActive: state.travelActive ?? false, cancel: vi.fn() };
  const bodyList = { setActive: vi.fn(), toggle: vi.fn() };
  const orbit = { isActive: true, release: vi.fn() };
  // Подсветка списков снимается одним вызовом наружу: прерванный перелёт вёл ни
  // к телу, ни к виду, ни к событию, и какой из трёх был подсвечен - знает сцена.
  const clearSelection = vi.fn();
  const clearGroupFrame = vi.fn();
  const closeGreeting = vi.fn();
  const hint = { classList: { add: vi.fn(), remove: vi.fn() } };
  const canvas = makeCanvas();
  const clock = { paused: false, stepScale: vi.fn() };

  bindSceneInput({
    canvas,
    camera: {},
    clock,
    flight: { isLocked: false, requestLook: vi.fn() },
    travel,
    tour,
    orbit,
    labels: { isEnabled: () => false, setEnabled: () => {}, highlightedId: null },
    bodyList,
    help,
    support,
    targets: [],
    travelTo: () => {},
    cycleSizePreset: () => {},
    toggleSky: () => {},
    toggleAimLock: () => {},
    takeSnapshot: () => {},
    scenarios: { toggle: () => {} },
    events: { toggle: () => {} },
    hint,
    closeGreeting,
    greetingOpen: () => state.greetingOpen ?? false,
    clearSelection,
    clearGroupFrame,
  } as unknown as SceneInputOptions);

  return { help, support, tour, travel, bodyList, orbit, clearSelection, clearGroupFrame, closeGreeting, hint, canvas, clock };
}

describe('Esc в обработчике клавиш', () => {
  it('закрытие справки оставляет орбитальный режим включённым', () => {
    const { help, orbit } = mount({ helpOpen: true });

    press('Escape');

    expect(help.isOpen).toBe(false);
    expect(orbit.release, 'закрытие диалога не взяло рули').not.toHaveBeenCalled();
  });

  it('закрытие панели поддержки оставляет орбитальный режим включённым', () => {
    const { support, orbit } = mount({ supportOpen: true });

    press('Escape');

    expect(support.isOpen).toBe(false);
    expect(orbit.release, 'закрытие диалога не взяло рули').not.toHaveBeenCalled();
  });

  it('закрытие плашки поздравления оставляет орбитальный режим включённым', () => {
    // Крестик открытки орбитальный режим не снимает, и клавиша обязана давать
    // ровно то же самое (#296).
    const { closeGreeting, orbit } = mount({ greetingOpen: true });

    press('Escape');

    expect(closeGreeting, 'плашка закрылась').toHaveBeenCalled();
    expect(orbit.release, 'закрытие открытки не взяло рули').not.toHaveBeenCalled();
  });

  it('при закрытых диалогах Esc снимает орбитальный режим, отменяя перелёт', () => {
    const { travel, clearSelection, orbit } = mount({ travelActive: true });

    press('Escape');

    expect(travel.cancel).toHaveBeenCalled();
    expect(clearSelection, 'перелёта нет - в списках подсвечивать нечего').toHaveBeenCalled();
    expect(orbit.release).toHaveBeenCalled();
  });

  it('при закрытых диалогах Esc отменяет экскурсию и снимает орбитальный режим', () => {
    const { tour, orbit } = mount({ tourActive: true });

    press('Escape');

    expect(tour.cancel).toHaveBeenCalled();
    expect(orbit.release).toHaveBeenCalled();
  });

  it('Esc при открытой справке не прерывает перелёт', () => {
    // Кнопка ✕ справки перелёт оставляет - значит, и клавиша обязана (#296).
    const { travel, clearSelection, orbit } = mount({ helpOpen: true, travelActive: true });

    press('Escape');

    expect(travel.cancel, 'перелёт жив').not.toHaveBeenCalled();
    expect(clearSelection).not.toHaveBeenCalled();
    expect(orbit.release).not.toHaveBeenCalled();
  });

  it('Esc при открытой справке не обрывает экскурсию', () => {
    const { tour } = mount({ helpOpen: true, tourActive: true });

    press('Escape');

    expect(tour.cancel, 'экскурсия жива').not.toHaveBeenCalled();
  });

  it('Esc при открытой поддержке не прерывает перелёт', () => {
    const { travel, tour } = mount({ supportOpen: true, travelActive: true, tourActive: true });

    press('Escape');

    expect(travel.cancel).not.toHaveBeenCalled();
    expect(tour.cancel).not.toHaveBeenCalled();
  });

  it('Esc при открытой плашке поздравления не прерывает перелёт и экскурсию', () => {
    const { travel, tour, orbit } = mount({ greetingOpen: true, travelActive: true, tourActive: true });

    press('Escape');

    expect(travel.cancel, 'перелёт жив').not.toHaveBeenCalled();
    expect(tour.cancel, 'экскурсия жива').not.toHaveBeenCalled();
    expect(orbit.release).not.toHaveBeenCalled();
  });

  it('руль отнимает орбитальный режим даже при открытой справке', () => {
    // Исключение касается одной Esc как закрывающей клавиши; клавиша полёта
    // при открытой справке - это всё так же взятые рули.
    const { orbit, clearGroupFrame } = mount({ helpOpen: true });

    press('KeyW');

    expect(orbit.release).toHaveBeenCalled();
    expect(clearGroupFrame).toHaveBeenCalled();
  });

  it('Esc при закрытых диалогах снимает подбор кадра группы, при открытых - нет', () => {
    const closed = mount();
    press('Escape');
    expect(closed.clearGroupFrame).toHaveBeenCalled();

    const withHelp = mount({ helpOpen: true });
    press('Escape');
    expect(withHelp.clearGroupFrame).not.toHaveBeenCalled();

    const withGreeting = mount({ greetingOpen: true });
    press('Escape');
    expect(withGreeting.clearGroupFrame).not.toHaveBeenCalled();
  });
});

describe('щелчок по пустому небу', () => {
  it('прерывает перелёт и гасит подсветку во всех списках', () => {
    // Тело, готовый вид и событие подсвечиваются по очереди: прерванный перелёт
    // вёл одно из трёх, и гасить только тело - значит оставить подсвеченным вид,
    // к которому камера уже не летит (#296).
    const { travel, clearSelection, clearGroupFrame, canvas } = mount({ travelActive: true });

    canvas.click();

    expect(travel.cancel).toHaveBeenCalled();
    expect(clearSelection).toHaveBeenCalled();
    expect(clearGroupFrame).toHaveBeenCalled();
  });

  it('без перелёта тоже снимает подбор кадра группы', () => {
    const { clearGroupFrame, canvas } = mount();

    canvas.click();

    expect(clearGroupFrame).toHaveBeenCalled();
  });

  it('гасит подсказку каждым щелчком, а не только первым', () => {
    // Подсказка возвращается, когда закрывается плашка поздравления: она стояла
    // на её месте только на время поздравления. Щелчок, который сжёг
    // одноразовый слушатель ещё при открытой плашке, оставлял бы подсказку
    // висеть - убрать её было бы уже некому (#296).
    const { hint, canvas } = mount();

    canvas.click();
    canvas.click();

    expect(hint.classList.add).toHaveBeenCalledTimes(2);
    expect(hint.classList.add).toHaveBeenCalledWith('hidden');
  });
});

/**
 * Автоповтор удерживаемой клавиши (#253).
 *
 * Браузер не считает удержанную клавишу новым нажатием: он шлёт события с
 * флагом повтора. Проверка флага стояла после блока «взял рули», и Esc
 * получалось двумя руками: первое нажатие закрывало справку и оставляло
 * орбитальный режим (защита из #241), а к автоповтору диалог уже закрыт - и
 * тот же физический жест снимал орбиту, колесо переставало приближать тело.
 */
describe('Автоповтор удерживаемой Esc', () => {
  it('удержание Esc при закрытии справки оставляет орбитальный режим', () => {
    const { help, orbit } = mount({ helpOpen: true });

    press('Escape');
    // То же нажатие на частоте автоповтора.
    press('Escape', true);

    expect(help.isOpen).toBe(false);
    expect(orbit.release, 'автоповтор взял рули').not.toHaveBeenCalled();
  });

  it('удержание Esc при закрытии поддержки оставляет орбитальный режим', () => {
    const { support, orbit } = mount({ supportOpen: true });

    press('Escape');
    press('Escape', true);

    expect(support.isOpen).toBe(false);
    expect(orbit.release, 'автоповтор взял рули').not.toHaveBeenCalled();
  });

  it('удержание Esc при закрытии плашки поздравления оставляет орбитальный режим', () => {
    let greetingOpen = true;
    const { orbit } = mount({ greetingOpen: true });
    // Симулируем закрытие плашки первым нажатием: к автоповтору она уже закрыта.
    const closeGreeting = vi.fn(() => {
      greetingOpen = false;
    });
    const help = panel(false);
    const support = panel(false);
    bindSceneInput({
      canvas: makeCanvas(),
      camera: {},
      clock: { paused: false, stepScale: () => {} },
      flight: { isLocked: false, requestLook: vi.fn() },
      travel: { isActive: false, cancel: vi.fn() },
      tour: { isActive: false, cancel: vi.fn() },
      orbit,
      labels: { isEnabled: () => false, setEnabled: () => {}, highlightedId: null },
      bodyList: { setActive: vi.fn(), toggle: vi.fn() },
      help,
      support,
      targets: [],
      travelTo: () => {},
      cycleSizePreset: () => {},
      toggleSky: () => {},
      toggleAimLock: () => {},
      takeSnapshot: () => {},
      scenarios: { toggle: () => {} },
      events: { toggle: () => {} },
      closeGreeting,
      greetingOpen: () => greetingOpen,
      clearSelection: vi.fn(),
      clearGroupFrame: vi.fn(),
    } as unknown as SceneInputOptions);

    press('Escape');
    press('Escape', true);

    expect(closeGreeting).toHaveBeenCalledTimes(1);
    expect(orbit.release, 'автоповтор взял рули').not.toHaveBeenCalled();
  });

  it('у закрытых диалогов автоповтор Esc не берёт рули заново', () => {
    const { orbit } = mount();

    press('Escape'); // Первое нажатие - рули взяты.
    press('Escape', true); // Повторы того же нажатия - не новые.

    expect(orbit.release).toHaveBeenCalledTimes(1);
  });

  it('после отпускания новое нажатие Esc по-прежнему снимает орбитальный режим', () => {
    const { help, orbit } = mount({ helpOpen: true });

    press('Escape'); // Закрыла справку, орбиту оставила.
    press('Escape', true); // Удержание - ничего не меняет.
    expect(orbit.release).not.toHaveBeenCalled();

    press('Escape'); // Человек отпустил и нажал снова - это новое нажатие.

    expect(help.isOpen).toBe(false);
    expect(orbit.release).toHaveBeenCalledTimes(1);
  });

  it('клавиша полёта снимает орбитальный режим ровно однажды за удержание', () => {
    // Клавиша полёта не закрывает диалог, поэтому её первое нажатие рули
    // берёт; но и автоповтор удержанной клавиши не должен брать их заново.
    const { orbit } = mount();

    press('KeyW');
    press('KeyW', true);

    expect(orbit.release).toHaveBeenCalledTimes(1);
  });

  it('автоповтор клавиш скорости времени сохранён', () => {
    // Шаг скорости - единственное, что удерживают осмысленно: повтор обязан
    // проходить и после того, как проверка флага переехала перед блоком «взял рули».
    const { clock } = mount();

    press('Comma', true);
    press('Period', true);

    expect(clock.stepScale).toHaveBeenCalledWith(-1);
    expect(clock.stepScale).toHaveBeenCalledWith(1);
  });
});
