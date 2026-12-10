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
function press(code: string): void {
  const handler = listeners.get('keydown');
  if (!handler) throw new Error('ввод не повесил обработчик keydown');
  handler({
    code,
    target: null,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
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

  bindSceneInput({
    canvas: { addEventListener: () => {}, style: {} },
    camera: {},
    clock: { paused: false, stepScale: () => {} },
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

  return { help, support, tour, travel, bodyList, orbit };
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
