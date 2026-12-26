import { describe, expect, it } from 'vitest';
import type { Object3D, PerspectiveCamera, Scene, WebGLRenderer } from 'three';

import { SceneLuminance } from '../src/lighting/sceneLuminance';

/**
 * Различение «не мерили» и «мерили, но пусто».
 *
 * measure() возвращает null между замерами - и возвращал null, когда замер
 * прошёл, но тело заняло меньше двух процентов кадра. Для экспозиции это
 * одна судьба: поправка оставалась накопленной на прежнем крупном плане
 * сколь угодно долго, и ушедший от Луны наблюдатель жил с 900-кратной
 * экспозицией. Пустой замер - не «нет данных», а «данных нет: кадру нечего
 * подстраивать», и различать эти случаи обязан измеритель.
 */

const scene = null as unknown as Scene;
const camera = null as unknown as PerspectiveCamera;

/** Замерщик яркости - не объект сцены, исключать нечего. */
const nothing: readonly Object3D[] = [];

/**
 * Renderer-заглушка: ничего не рисует, обратно отдаёт пиксели по указанию.
 * measure() трогает из renderer'а ровно пять методов.
 */
function rendererReturning(fill: (pixels: Float32Array) => void): WebGLRenderer {
  return {
    getRenderTarget: () => null,
    setRenderTarget: () => undefined,
    clear: () => undefined,
    render: () => undefined,
    readRenderTargetPixels: (
      _target: unknown,
      _x: number,
      _y: number,
      _w: number,
      _h: number,
      pixels: Float32Array,
    ) => fill(pixels),
  } as unknown as WebGLRenderer;
}

const zero = rendererReturning((p) => p.fill(0));
const filled = rendererReturning((p) => p.fill(0.5));
// Занято десять пикселей из тысячи - процент, а двух для замера мало.
const sparse = rendererReturning((p) => {
  p.fill(0);
  for (let i = 0; i < 10 * 4; i += 1) p[i] = 0.5;
});

describe('SceneLuminance: пустой кадр и пропуск замера', () => {
  it('пустой кадр - это ноль, а не null: замер состоялся, кадру нечего мерить', () => {
    const result = new SceneLuminance().measure(1, zero, scene, camera, nothing);

    expect(result, 'пустой кадр возвращает null вместо нуля').toBe(0);
  });

  it('малое покрытие кадра - тоже ноль: подстраивать экспозицию не под что', () => {
    const result = new SceneLuminance().measure(1, sparse, scene, camera, nothing);

    expect(result, 'кадр с одним процентом покрытия возвращает null вместо нуля').toBe(0);
  });

  it('занятый кадр возвращает свою яркость', () => {
    const result = new SceneLuminance().measure(1, filled, scene, camera, nothing);

    expect(result).toBeCloseTo(0.5, 6);
  });

  it('между замерами - null, прошлое значение сохранено', () => {
    const meter = new SceneLuminance();
    expect(meter.measure(1, filled, scene, camera, nothing)).toBeCloseTo(0.5, 6);

    // Следующий замер не раньше чем через 0,1 с: это - единственная
    // ситуация, где у measure() право на null.
    expect(meter.measure(0.05, zero, scene, camera, nothing)).toBeNull();
    expect(meter.luminance).toBeCloseTo(0.5, 6);
  });
});
