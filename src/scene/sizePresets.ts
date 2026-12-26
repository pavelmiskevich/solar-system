import { Vector3 } from 'three';

import { SIZE_PRESETS } from './system';

/**
 * Множитель размеров с отводом камеры.
 *
 * Расстояния между планетами остаются настоящими, а тела растут вместе с
 * орбитами своих спутников - значит, наблюдатель, стоявший в трёх радиусах
 * от Земли, после ×10 оказался бы у неё внутри. Поэтому камера отодвигается
 * во столько же раз: угловой размер тела в кадре сохраняется, и меняется
 * ровно то, ради чего множитель включают, - соотношение размеров с
 * расстояниями.
 *
 * Тела, камера и режимы сцены приходят параметрами: модуль знает про порядок
 * пресетов и про отвод, но не про то, чем из этого заведует страница.
 */

/** Тело, относительно которого отводится камера: привязка или ближайшее. */
export interface SizeAnchor {
  readonly id: string;
  readonly worldPosition: Vector3;
  readonly radius: number;
}

export interface SizePresetsDeps {
  /** Планетная система: множитель и ближайшее тело под камерой. */
  readonly system: {
    getSizeExaggeration(): number;
    setSizeExaggeration(value: number): void;
    distanceToNearestSurface(
      position: Vector3,
      sunPosition: Vector3,
      sunRadius: number,
    ): { id: string; distance: number };
  };
  /** Солнце раздувается вместе с планетами - иначе глаз не отличит ×1 от ×1000. */
  readonly sun: {
    readonly worldPosition: Vector3;
    readonly visualRadius: number;
    setSizeExaggeration(value: number): void;
  };
  readonly flight: { worldPosition: Vector3 };
  readonly frame: {
    readonly targetId: string | null;
    lockTo(target: SizeAnchor): void;
  };
  readonly orbit: {
    readonly isActive: boolean;
    engage(position: Vector3, center: Vector3): void;
  };
  findTarget(id: string): SizeAnchor | undefined;
}

export class SizePresets {
  private index = 0;

  /** Отступ камеры от якоря, переживает смену множителя. */
  private readonly offset = new Vector3();

  constructor(private readonly deps: SizePresetsDeps) {}

  /** Поставить пресет по номеру; камеру не трогает - для показа видов. */
  apply(index: number): void {
    this.index = index;
    const value = SIZE_PRESETS[index]!;
    this.deps.system.setSizeExaggeration(value);
    this.deps.sun.setSizeExaggeration(value);
  }

  /**
   * Поставить множитель по значению (например, из ссылки) и синхронизировать
   * шаг лестницы, чтобы следующее нажатие `M` шло дальше, а не с начала (#252).
   */
  setValue(value: number): void {
    const index = (SIZE_PRESETS as readonly number[]).indexOf(value);
    if (index >= 0) this.index = index;
    this.deps.system.setSizeExaggeration(value);
    this.deps.sun.setSizeExaggeration(value);
  }

  /**
   * Следующий множитель по кругу с отводом камеры.
   *
   * Событие ставит камеру само, а при ручной смене размеров её нужно отвести.
   */
  cycle(): void {
    const previous = this.deps.system.getSizeExaggeration();

    const anchor =
      (this.deps.frame.targetId ? this.deps.findTarget(this.deps.frame.targetId) : undefined) ??
      this.deps.findTarget(
        this.deps.system.distanceToNearestSurface(
          this.deps.flight.worldPosition,
          this.deps.sun.worldPosition,
          this.deps.sun.visualRadius,
        ).id,
      );

    // Отступ снимается до смены множителя: вместе с орбитами спутников растёт
    // и качка Земли вокруг барицентра, так что тело-якорь само сдвинется.
    if (anchor) this.offset.subVectors(this.deps.flight.worldPosition, anchor.worldPosition);

    this.apply((this.index + 1) % SIZE_PRESETS.length);
    if (!anchor) return;

    const next = this.deps.system.getSizeExaggeration();
    this.deps.flight.worldPosition
      .copy(anchor.worldPosition)
      .addScaledVector(this.offset, next / previous);

    // Якорь уже переехал на новое место, и камера встала у него. Привязка
    // помнит старое и на следующем кадре добавила бы переезд ещё раз -
    // начинаем её отсюда.
    if (this.deps.frame.targetId === anchor.id) this.deps.frame.lockTo(anchor);

    // Орбитальный режим держит расстояние в километрах и вернул бы камеру на
    // прежнюю окружность - а тело только что выросло, и осмотр оказался бы
    // внутри него. Пересобираем режим от нового положения: углы и расстояние
    // берутся из того, где камера уже стоит, поэтому кадр не дёргается.
    if (this.deps.orbit.isActive) {
      this.deps.orbit.engage(this.deps.flight.worldPosition, anchor.worldPosition);
    }
  }
}
