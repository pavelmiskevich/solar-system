import { afterAll, describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';

import {
  isHiddenBehindDisc,
  keepWithoutOverlap,
  LabelLayer,
  type LabelBox,
  type LabelDisc,
  type LabelSource,
} from '../src/ui/labels';
import {
  angularRadiusPixels,
  projectToScreen,
  silhouetteRadiusPixels,
  type ScreenPoint,
} from '../src/ui/projection';

const WIDTH = 1600;
const HEIGHT = 900;

function makeCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(55, WIDTH / HEIGHT, 1e-3, 1e13);
  // Камера в начале координат и смотрит вдоль −z: ровно так её ставит
  // плавающее начало координат в главном цикле.
  camera.position.set(0, 0, 0);
  camera.updateMatrixWorld(true);
  return camera;
}

function point(): ScreenPoint {
  return { x: 0, y: 0, depth: 0 };
}

describe('projectToScreen', () => {
  it('тело прямо по курсу проецируется в центр кадра', () => {
    const out = point();
    const ok = projectToScreen(new Vector3(0, 0, -1e8), makeCamera(), WIDTH, HEIGHT, out);

    expect(ok).toBe(true);
    expect(out.x).toBeCloseTo(WIDTH / 2, 6);
    expect(out.y).toBeCloseTo(HEIGHT / 2, 6);
    expect(out.depth).toBeCloseTo(1e8, 0);
  });

  it('тело за спиной отбраковывается, а не зеркалится в кадр', () => {
    const out = point();
    const ok = projectToScreen(new Vector3(0, 0, 1e8), makeCamera(), WIDTH, HEIGHT, out);

    expect(ok).toBe(false);
    expect(out.depth).toBeLessThan(0);
  });

  it('смещение вправо и вверх даёт правую верхнюю половину кадра', () => {
    const out = point();
    projectToScreen(new Vector3(1e7, 1e7, -1e8), makeCamera(), WIDTH, HEIGHT, out);

    expect(out.x).toBeGreaterThan(WIDTH / 2);
    // Экранная ось y направлена вниз: «выше» значит меньше.
    expect(out.y).toBeLessThan(HEIGHT / 2);
  });

  it('точка на краю поля зрения попадает на границу кадра', () => {
    const camera = makeCamera();
    const out = point();
    const halfFov = ((camera.fov / 2) * Math.PI) / 180;
    const depth = 1e8;

    projectToScreen(new Vector3(0, Math.tan(halfFov) * depth, -depth), camera, WIDTH, HEIGHT, out);

    expect(out.y).toBeCloseTo(0, 6);
  });
});

describe('angularRadiusPixels', () => {
  it('радиус, равный одному пикселю поля зрения, даёт единицу', () => {
    const fov = 55;
    const radiansPerPixel = ((fov * Math.PI) / 180) / HEIGHT;
    const distance = 1e6;

    const pixels = angularRadiusPixels(radiansPerPixel * distance, distance, fov, HEIGHT);

    expect(pixels).toBeCloseTo(1, 9);
  });

  it('вдвое дальше - вдвое мельче', () => {
    const near = angularRadiusPixels(6378, 1e6, 55, HEIGHT);
    const far = angularRadiusPixels(6378, 2e6, 55, HEIGHT);

    expect(near / far).toBeCloseTo(2, 9);
  });

  it('Земля с расстояния в тысячу радиусов занимает меньше пикселя по радиусу', () => {
    // Проверка порядка величин: именно из-за неё далёкие тела рисуются точкой.
    expect(angularRadiusPixels(6378, 6378 * 1000, 55, HEIGHT)).toBeLessThan(1);
  });
});

/*
 * Рядом с тестом малого угла, потому что эти два радиуса обязаны сходиться
 * там, где малый угол верен, и расходиться ровно на величину угла касания
 * там, где он уже не верен.
 */
describe('silhouetteRadiusPixels', () => {
  const radiansPerPixel = ((55 * Math.PI) / 180) / HEIGHT;

  it('далёкое тело: радиус совпадает с малым углом с точностью до пиксельной доли', () => {
    // asin(x) и x при малых x различаются на x²/6 относительных единиц: у тела
    // в тысячу радиусов это ~2e-7. Выбор далёких точечных тел не меняется.
    const radius = 6378;
    const distance = radius * 1000;

    const arc = angularRadiusPixels(radius, distance, 55, HEIGHT);
    const limb = silhouetteRadiusPixels(radius, distance, 55, HEIGHT);

    expect(limb / arc).toBeCloseTo(1, 6);
    // Касательная всегда длиннее дуги - иначе радиус диска стал бы меньше
    // видимого тела, и промах у лимба только вырос бы.
    expect(limb).toBeGreaterThanOrEqual(arc);
  });

  it('близкое тело: край диска задаёт касательная к шару, а не дуга', () => {
    // Независимая запись того же треугольника: катет radius, второй катет -
    // длина касательной sqrt(d² - radius²), тангенс угла относит их друг к другу.
    const radius = 6378;
    const distance = radius * 1.15;
    const tangent = Math.atan2(radius, Math.sqrt(distance * distance - radius * radius));

    const limb = silhouetteRadiusPixels(radius, distance, 55, HEIGHT);
    const arc = angularRadiusPixels(radius, distance, 55, HEIGHT);

    expect(limb).toBeCloseTo(tangent / radiansPerPixel, 6);
    // Тот самый разрыв, из-за которого щелчок у края промахивался: сотни
    // пикселей в кадре, где планета заняла почти весь экран.
    expect(limb - arc).toBeGreaterThan(100);
  });

  it('камера на поверхности и внутри шара: аргумент asin ограничен, радиус конечен', () => {
    for (const distance of [6378, 6378 * 0.5]) {
      const limb = silhouetteRadiusPixels(6378, distance, 55, HEIGHT);

      // NaN здесь означал бы, что тело перестало выбираться вовсе. Прямым
      // углом силуэт и останавливается: сколько камера ни ушла внутрь, шире
      // кадра тело уже не станет.
      expect(Number.isFinite(limb)).toBe(true);
      expect(limb).toBeCloseTo(Math.PI / 2 / radiansPerPixel, 6);
    }
  });
});

describe('keepWithoutOverlap', () => {
  const box = (x: number, y: number, priority: number): LabelBox => ({
    x,
    y,
    halfWidth: 40,
    halfHeight: 12,
    priority,
  });

  it('разнесённые подписи остаются все', () => {
    expect(keepWithoutOverlap([box(0, 0, 1), box(200, 0, 2), box(0, 100, 3)])).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('при наложении выживает подпись с большим приоритетом', () => {
    expect(keepWithoutOverlap([box(0, 0, 1), box(20, 5, 5)])).toEqual([false, true]);
  });

  it('исход не зависит от порядка тел в таблице', () => {
    const forward = keepWithoutOverlap([box(0, 0, 1), box(20, 5, 5)]);
    const backward = keepWithoutOverlap([box(20, 5, 5), box(0, 0, 1)]);

    expect(forward).toEqual([false, true]);
    expect(backward).toEqual([true, false]);
  });

  it('вытесненная подпись не освобождает место следующей за ней', () => {
    // Три подписи в одной точке: остаётся ровно одна, а не две.
    const kept = keepWithoutOverlap([box(0, 0, 3), box(5, 0, 2), box(10, 0, 1)]);

    expect(kept.filter(Boolean)).toHaveLength(1);
    expect(kept[0]).toBe(true);
  });

  it('касание ровно по границе прямоугольников наложением не считается', () => {
    expect(keepWithoutOverlap([box(0, 0, 1), box(80, 0, 2)])).toEqual([true, true]);
  });

  it('пустой список не ломает разбор', () => {
    expect(keepWithoutOverlap([])).toEqual([]);
  });
});

describe('подпись закрытого тела', () => {
  const disc = (x: number, y: number, radiusPx: number, depth: number): LabelDisc => ({
    x,
    y,
    radiusPx,
    depth,
  });

  it('спутник за диском планеты закрыт ею', () => {
    // Ганимед в 1.37 млн км за Юпитером в 0.33 млн, и проецируется на его диск.
    const jupiter = disc(800, 450, 185, 328_863);
    const ganymede = disc(845, 300, 1.2, 1_371_366);

    expect(isHiddenBehindDisc([jupiter, ganymede], 1)).toBe(true);
  });

  it('спутник перед диском планеты не закрыт', () => {
    const jupiter = disc(800, 450, 185, 328_863);
    const io = disc(845, 300, 1.4, 200_000);

    expect(isHiddenBehindDisc([jupiter, io], 1)).toBe(false);
  });

  it('спутник рядом с диском, но вне его, не закрыт', () => {
    const jupiter = disc(800, 450, 185, 328_863);
    const outside = disc(800, 450 - 200, 1.2, 1_371_366);

    expect(isHiddenBehindDisc([jupiter, outside], 1)).toBe(false);
  });

  it('далёкая точка не закрывает собой ничего', () => {
    // Совпадение на экране двух точек - не перекрытие: у точки нет диска.
    const near = disc(500, 500, 0.8, 1_000);
    const far = disc(500, 500, 0.5, 9_000_000);

    expect(isHiddenBehindDisc([near, far], 1)).toBe(false);
  });

  it('тело не закрывает само себя', () => {
    expect(isHiddenBehindDisc([disc(0, 0, 300, 1_000)], 0)).toBe(false);
  });

  it('тело вне кадра в расчёте не участвует', () => {
    const jupiter = disc(800, 450, 185, 328_863);

    expect(isHiddenBehindDisc([jupiter, null], 1)).toBe(false);
    expect(isHiddenBehindDisc([null, jupiter], 1)).toBe(false);
  });

  it('край диска подпись не гасит', () => {
    // Ровно на границе тело видно краем: мигать подписью там нельзя.
    const jupiter = disc(800, 450, 185, 328_863);
    const atLimb = disc(800 + 185, 450, 1.2, 1_371_366);

    expect(isHiddenBehindDisc([jupiter, atLimb], 1)).toBe(false);
  });
});

/*
 * Видимость узлов подписей.
 *
 * Прозрачность для курсора не работает: `opacity: 0` скрывает картинку, но
 * узел остаётся мишенью. Подписи, которым в кадре не нашлось места, лежат
 * стопкой в левом верхнем углу (`left: 0; top: 0`, transform не выставлен), и
 * без `visibility: hidden` этот угол превращается в кнопку ближайшего из них:
 * так щелчок по пустому небу улетал к комете Галлея (#280).
 */
describe('видимость подписей', () => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

  afterAll(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  /**
   * Узел страницы в минимальном виде: слой трогает у него только `style`,
   * класс, детей и слушатели. Проверяется, какие свойства выставляет слой, а не
   * как браузер их рисует.
   */
  class FakeElement {
    readonly style: Record<string, string> = {};
    readonly children: FakeElement[] = [];
    className = '';
    textContent = '';
    readonly classList = { toggle: () => undefined };

    addEventListener(): void {}

    append(...nodes: FakeElement[]): void {
      this.children.push(...nodes);
    }

    appendChild(node: FakeElement): FakeElement {
      this.children.push(node);
      return node;
    }
  }

  function source(id: string, position: Vector3, drawn: () => boolean): LabelSource {
    return { id, name: id, renderPosition: position, radius: 1000, isDrawn: drawn };
  }

  /** Слой над страницей-заглушкой: сам слой и созданные им узлы подписей. */
  function makeLayer(...sources: LabelSource[]): { layer: LabelLayer; labels: FakeElement[] } {
    const created: FakeElement[] = [];
    const page = {
      createElement: (): FakeElement => {
        const element = new FakeElement();
        created.push(element);
        return element;
      },
    };
    Object.assign(globalThis, { document: page, window: page });

    const container = new FakeElement();
    const layer = new LabelLayer(container as unknown as HTMLElement, sources, () => undefined);
    // Внутри каждой подписи есть узлы имени и расстояния - они создаются тем же
    // способом, поэтому берутся только сами подписи.
    return { layer, labels: created.filter((element) => element.className === 'label') };
  }

  it('только что созданная подпись скрыта', () => {
    // Тело, которого на старте не видно: подпись создаётся сразу для всех тел,
    // а рисоваться она может не начать никогда.
    const { labels } = makeLayer(
      source('halley', new Vector3(5e8, 3e8, -9e8), () => false),
      source('pluto', new Vector3(-4e8, -2e8, -6e8), () => false),
    );

    expect(labels).toHaveLength(2);
    for (const element of labels) {
      expect(element.style.opacity).toBe('0');
      expect(element.style.visibility).toBe('hidden');
    }
  });

  it('вышедшая в кадр подпись снова видима', () => {
    const { layer, labels } = makeLayer(source('earth', new Vector3(0, 0, -1e8), () => true));

    layer.update(makeCamera(), WIDTH, HEIGHT, 1);

    expect(labels[0]!.style.opacity).toBe('1');
    expect(labels[0]!.style.visibility).toBe('visible');
  });

  it('снова убранная из кадра подпись уходит в hidden, а не остаётся невидимой мишенью', () => {
    let drawn = true;
    const { layer, labels } = makeLayer(source('earth', new Vector3(0, 0, -1e8), () => drawn));
    layer.update(makeCamera(), WIDTH, HEIGHT, 1);
    expect(labels[0]!.style.visibility).toBe('visible');

    drawn = false;
    layer.update(makeCamera(), WIDTH, HEIGHT, 1);

    expect(labels[0]!.style.opacity).toBe('0');
    expect(labels[0]!.style.visibility).toBe('hidden');
  });
});
