import { describe, expect, it, vi } from 'vitest';

import { bindSceneInput, type SceneInputOptions } from '../src/ui/input';

/**
 * Esc в обработчике клавиш ввода.
 *
 * Esc входит в набор клавиш «взял рули», но он же закрывает справку и панель
 * поддержки. Закрытие должно оставлять камеру в том же режиме, что и кнопка
 * закрытия: она орбитальный режим не снимает (#231). И наоборот - при закрытых
 * диалогах Esc обязан по-прежнему отдавать управление камере.
 *
 * Удержание клавиши - один жест, а не черёда нажатий: автоповтор Esc, уже
 * закрывшего диалог, не обязан дозакрывать его заново и тем более снимать
 * орбитальный режим (#253). При этом новое отдельное нажатие после отпускания
 * работает как раньше, а клавиши шага скорости повторяются осмысленно.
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
  const stepScale = vi.fn();

  bindSceneInput({
    canvas: { addEventListener: () => {}, style: {} },
    camera: {},
    clock: { paused: false, stepScale },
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

  return { help, support, tour, travel, bodyList, orbit, stepScale };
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

  it('удержание Esc при открытой справке сохраняет орбиту на автоповторе', () => {
    const { help, orbit } = mount({ helpOpen: true });

    press('Escape');
    press('Escape', true);

    expect(help.isOpen).toBe(false);
    expect(orbit.release, 'автоповтор удержанной клавиши не взял рули').not.toHaveBeenCalled();
  });

  it('удержание Esc при открытой поддержке сохраняет орбиту на автоповторе', () => {
    const { support, orbit } = mount({ supportOpen: true });

    press('Escape');
    press('Escape', true);

    expect(support.isOpen).toBe(false);
    expect(orbit.release, 'автоповтор удержанной клавиши не взял рули').not.toHaveBeenCalled();
  });

  it('новое Esc после удержания снимает орбитальный режим', () => {
    const { orbit } = mount({ helpOpen: true });

    press('Escape');
    press('Escape', true); // удержание закрыло справку, орбита осталась
    press('Escape'); // новое отдельное нажатие - диалогов уже нет

    expect(orbit.release, 'новое нажатие после отпускания отработало как раньше').toHaveBeenCalled();
  });

  it('клавиши шага скорости сохраняют автоповтор', () => {
    const { stepScale } = mount();

    press('Comma', true);
    press('Period', true);

    expect(stepScale).toHaveBeenCalledWith(-1);
    expect(stepScale).toHaveBeenCalledWith(1);
  });
});
