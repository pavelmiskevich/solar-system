import { describe, expect, it, vi } from 'vitest';

import { bindSceneInput, type SceneInputOptions } from '../src/ui/input';

/**
 * Esc в обработчике клавиш ввода.
 *
 * Esc входит в набор клавиш «взял рули», но он же закрывает справку и панель
 * поддержки. Закрытие должно оставлять камеру в том же режиме, что и кнопка
 * закрытия: она орбитальный режим не снимает (#231). И наоборот - при закрытых
 * диалогах Esc обязан по-прежнему отдавать управление камере. А автоповтор
 * удержанной клавиши не должен менять решение, принятое первым нажатием (#253).
 *
 * Проверка идёт на настоящем обработчике bindSceneInput: подмена одна -
 * окно и документ вместо браузера, как в тесте захвата цели.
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
  tourActive?: boolean;
  travelActive?: boolean;
}

/** Собрать ввод со заглушками подсистем; орбитальный режим включён всегда. */
function mount(state: MountState = {}) {
  const help = panel(state.helpOpen ?? false);
  const support = panel(state.supportOpen ?? false);
  const tour = { isActive: state.tourActive ?? false, cancel: vi.fn() };
  const travel = { isActive: state.travelActive ?? false, cancel: vi.fn() };
  const bodyList = { setActive: vi.fn() };
  const orbit = { isActive: true, release: vi.fn() };
  const clock = { paused: false, stepScale: vi.fn() };

  bindSceneInput({
    canvas: { addEventListener: () => {}, style: {} },
    camera: {},
    clock,
    flight: { isLocked: false },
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
    closeGreeting: () => {},
  } as unknown as SceneInputOptions);

  return { help, support, tour, travel, bodyList, orbit, clock };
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

  it('при закрытых диалогах Esc снимает орбитальный режим, отменяя перелёт', () => {
    const { travel, bodyList, orbit } = mount({ travelActive: true });

    press('Escape');

    expect(travel.cancel).toHaveBeenCalled();
    expect(bodyList.setActive).toHaveBeenCalledWith(null);
    expect(orbit.release).toHaveBeenCalled();
  });

  it('при закрытых диалогах Esc отменяет экскурсию и снимает орбитальный режим', () => {
    const { tour, orbit } = mount({ tourActive: true });

    press('Escape');

    expect(tour.cancel).toHaveBeenCalled();
    expect(orbit.release).toHaveBeenCalled();
  });

  it('руль отнимает орбитальный режим даже при открытой справке', () => {
    // Исключение касается одной Esc как закрывающей клавиши; клавиша полёта
    // при открытой справке - это всё так же взятые рули.
    const { orbit } = mount({ helpOpen: true });

    press('KeyW');

    expect(orbit.release).toHaveBeenCalled();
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

  it('клавиша скорости времени снимает орбитальный режим ровно однажды за удержание', () => {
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
