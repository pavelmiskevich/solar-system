import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { SIZE_PRESETS } from '../src/scene/system';
import { SizePresets, type SizeAnchor } from '../src/scene/sizePresets';

/**
 * Множитель размеров с отводом камеры.
 *
 * Расстояния между планетами остаются настоящими, а тела растут вместе с
 * орбитами своих спутников - значит, наблюдатель, стоявший в трёх радиусах
 * от Земли, после ×10 оказался бы у неё внутри. Поэтому камера отодвигается
 * во столько же раз: угловой размер тела в кадре сохраняется.
 */

interface Harness {
  presets: SizePresets;
  sizes: number[];
  sunSizes: number[];
  camera: Vector3;
  locked: string[];
  engaged: number;
  /** Якорь по умолчанию: Земля в 1,5·10⁸ км, её видимый радиус. */
  anchors: Map<string, SizeAnchor>;
  nearest: string;
  frameTarget: string | null;
  orbitActive: boolean;
}

function harness(): Harness {
  const anchors = new Map<string, SizeAnchor>();
  const earth = new Vector3(1.5e8, 0, 0);
  anchors.set('earth', { id: 'earth', worldPosition: earth, radius: 6_400 });

  const box: Partial<Harness> = {
    sizes: [],
    sunSizes: [],
    camera: new Vector3().copy(earth).add(new Vector3(3 * 6_400, 0, 0)),
    locked: [],
    engaged: 0,
    anchors,
    nearest: 'earth',
    frameTarget: 'earth',
    orbitActive: false,
  };

  box.presets = new SizePresets({
    system: {
      getSizeExaggeration: () => box.sizes!.at(-1) ?? 1,
      setSizeExaggeration: (value) => box.sizes!.push(value),
      distanceToNearestSurface: () => ({ id: box.nearest!, distance: 1_000 }),
    },
    sun: {
      worldPosition: new Vector3(0, 0, 0),
      visualRadius: 696_000,
      setSizeExaggeration: (value) => box.sunSizes!.push(value),
    },
    flight: { worldPosition: box.camera! },
    frame: {
      get targetId() {
        return box.frameTarget!;
      },
      lockTo: (target) => box.locked!.push(target.id),
    },
    orbit: {
      get isActive() {
        return box.orbitActive!;
      },
      engage: () => {
        box.engaged = (box.engaged ?? 0) + 1;
      },
    },
    findTarget: (id) => box.anchors!.get(id),
  });

  return box as Harness;
}

describe('множитель размеров', () => {
  it('apply ставит телам и Солнцу выбранный пресет, камеру не трогает', () => {
    const h = harness();
    const cameraBefore = h.camera.clone();

    h.presets.apply(2);

    expect(h.sizes).toEqual([SIZE_PRESETS[2]]);
    expect(h.sunSizes).toEqual([SIZE_PRESETS[2]]);
    expect(h.camera.distanceTo(cameraBefore)).toBe(0);
  });

  it('цикл отводит камеру во столько же раз, насколько выросли тела', () => {
    const h = harness();
    const offsetBefore = h.camera.clone().sub(h.anchors.get('earth')!.worldPosition);

    h.presets.cycle();

    expect(h.sizes).toEqual([SIZE_PRESETS[1]]);
    const offsetAfter = h.camera.clone().sub(h.anchors.get('earth')!.worldPosition);
    expect(offsetAfter.length()).toBeCloseTo(offsetBefore.length() * 10, 0);
  });

  it('тело-якорь остаётся привязкой: отсчёт начинается от нового положения', () => {
    const h = harness();

    h.presets.cycle();

    expect(h.locked).toEqual(['earth']);
  });

  it('орбитальный режим пересобирается от нового положения, только пока включён', () => {
    const h = harness();
    h.presets.cycle();
    expect(h.engaged).toBe(0);

    h.orbitActive = true;
    h.presets.cycle();
    expect(h.engaged).toBe(1);
  });

  it('без привязки якорем становится ближайшее тело', () => {
    const h = harness();
    h.frameTarget = null;
    h.nearest = 'earth';

    h.presets.cycle();

    expect(h.locked).toEqual([]);
    expect(h.camera.x).toBeGreaterThan(1.5e8);
  });

  it('неизвестное тело-якорь не двигает камеру, но меняет размеры', () => {
    const h = harness();
    h.anchors.clear();
    const cameraBefore = h.camera.clone();

    h.presets.cycle();

    expect(h.sizes).toEqual([SIZE_PRESETS[1]]);
    expect(h.camera.distanceTo(cameraBefore)).toBe(0);
  });

  it('последний пресет циклом возвращается к настоящим размерам', () => {
    const h = harness();
    h.presets.apply(SIZE_PRESETS.length - 1);
    const offsetBefore = h.camera.clone().sub(h.anchors.get('earth')!.worldPosition);

    h.presets.cycle();

    expect(h.sizes.at(-1)).toBe(SIZE_PRESETS[0]);
    const offsetAfter = h.camera.clone().sub(h.anchors.get('earth')!.worldPosition);
    expect(offsetAfter.length()).toBeCloseTo(offsetBefore.length() / 1000, 6);
  });

  it('setValue синхронизирует шаг лестницы для следующего cycle (#252)', () => {
    const h = harness();
    const cameraBefore = h.camera.clone();

    h.presets.setValue(100);
    expect(h.sizes).toEqual([100]);
    expect(h.sunSizes).toEqual([100]);
    expect(h.camera.distanceTo(cameraBefore)).toBe(0);

    h.presets.cycle();
    expect(h.sizes.at(-1)).toBe(1000);
    expect(h.sunSizes.at(-1)).toBe(1000);
  });
});
