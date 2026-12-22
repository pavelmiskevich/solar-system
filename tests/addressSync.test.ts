import { describe, expect, it } from 'vitest';

import { AddressSync } from '../src/core/addressSync';
import { decodeSceneState, type SceneState } from '../src/core/sceneState';

/**
 * Адрес страницы переписывается на месте, а не добавляется в историю:
 * `pushState` превратил бы кнопку «назад» в отмену каждого поворота мыши.
 * Период и сравнение со старой записью - защита от глушения браузером:
 * слишком частую правку адреса он начинает игнорировать.
 */

interface Harness {
  address: AddressSync;
  writes: string[];
  state: SceneState;
}

function harness(): Harness {
  const writes: string[] = [];
  const box: Harness = {
    address: null as unknown as AddressSync,
    writes,
    state: {
      jd: 2460450.0,
      timeScale: 60,
      paused: false,
      language: 'ru',
    },
  };
  box.address = new AddressSync({
    read: () => box.state,
    replace: (search) => writes.push(search),
  });
  return box;
}

describe('адрес страницы', () => {
  it('не пишет раньше периода и пишет на его границе', () => {
    const h = harness();

    h.address.update(0.4);
    expect(h.writes).toHaveLength(0);

    h.address.update(0.1);
    expect(h.writes).toHaveLength(1);
  });

  it('пишет состояние так, чтобы адрес читался обратно', () => {
    const h = harness();

    h.address.update(0.5);
    const read = decodeSceneState(h.writes[0]!);

    expect(read.jd).toBeCloseTo(2460450.0, 6);
    expect(read.timeScale).toBe(60);
  });

  it('не пишет повторное то же самое состояние', () => {
    const h = harness();

    h.address.update(0.5);
    h.address.update(0.5);
    h.address.update(0.5);
    expect(h.writes).toHaveLength(1);
  });

  it('пишет изменившееся состояние после периода', () => {
    const h = harness();
    h.address.update(0.5);

    h.state = { ...h.state, jd: 2460450.5 };
    h.address.update(0.4);
    expect(h.writes).toHaveLength(1);

    h.address.update(0.2);
    expect(h.writes).toHaveLength(2);
    expect(decodeSceneState(h.writes[1]!).jd).toBeCloseTo(2460450.5, 6);
  });
});
