import { expect, test, type Page } from '@playwright/test';

import {
  expectNoErrors,
  openScene,
  pauseAt,
  waitForFrames,
  waitForStableExposure,
} from './helpers';

/**
 * Яркость полос колец на экране (#289).
 *
 * Кольца смешиваются как rgb·alpha + bg·(1−alpha), и пока цвет был умножен
 * на density, вклад полосы падал как density²: пояс C Сатурна тонул
 * относительно B, а субпиксельные кольца Урана - относительно фона, тем
 * сильнее, чем крупнее пиксель. Юнит ядро и сторож считают арифметику; здесь
 * меряется кадр - то, что видит человек.
 *
 * Вид берётся с полюса: кольца видны плашмя (наклон луча к плоскости почти
 * единый, косое затемнение не путает сравнение полос), а выборка идёт только
 * по солнечной половине кольца - там нет тени планеты.
 */

/** Замер яркости: угол кольца и яркость пятна 5×5 пикселя в точке выборки. */
type PointValue = { ang: number; v: number };

interface Sampled {
  a: PointValue[];
  b: PointValue[];
  sky: PointValue[];
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((x, y) => x - y);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!;
};

/** Яркости сгруппировать по углу выборки. */
const byAngle = (ps: PointValue[]): number[][] => {
  const groups = new Map<number, number[]>();
  for (const p of ps) {
    const list = groups.get(p.ang);
    if (list) list.push(p.v);
    else groups.set(p.ang, [p.v]);
  }
  return [...groups.values()];
};

/**
 * Проецировать кольца в кадр и померить в этих точках яркость снимка.
 *
 * radiiA и radiiB - полосы яркости, которые сравнивают; radiiSky - заведомо
 * пустая полоса за кольцами, фон.
 */
async function sampleRings(
  page: Page,
  id: string,
  radiiA: number[],
  radiiB: number[],
  radiiSky: number[],
): Promise<Sampled> {
  const points = await page.evaluate(
    ([bodyId, rA, rB, rSky]) => {
      const sim = window.sim;
      const body = sim.system.find(bodyId);
      const mesh = body.rings.mesh;
      const camera = sim.viewport.camera;
      const element = sim.viewport.renderer.domElement;

      // Направление на Солнце в плоскости колец: солнечная половина - без тени.
      const sun = mesh.material.uniforms.uSunBodyDirection.value as { x: number; z: number };
      const sunLen = Math.hypot(sun.x, sun.z) || 1;
      const sx = sun.x / sunLen;
      const sz = sun.z / sunLen;

      const mul = (m: number[], v: number[]): number[] => [
        m[0]! * v[0]! + m[4]! * v[1]! + m[8]! * v[2]! + m[12]! * v[3]!,
        m[1]! * v[0]! + m[5]! * v[1]! + m[9]! * v[2]! + m[13]! * v[3]!,
        m[2]! * v[0]! + m[6]! * v[1]! + m[10]! * v[2]! + m[14]! * v[3]!,
        m[3]! * v[0]! + m[7]! * v[1]! + m[11]! * v[2]! + m[15]! * v[3]!,
      ];
      const project = (x: number, y: number, z: number) => {
        const view = mul(
          camera.matrixWorldInverse.elements,
          mul(mesh.matrixWorld.elements, [x, y, z, 1]),
        );
        if (view[2]! >= -1) return null; // сзади камеры или вплотную
        const clip = mul(camera.projectionMatrix.elements, view);
        if (clip[3]! <= 0) return null;
        const nx = clip[0]! / clip[3]!;
        const ny = clip[1]! / clip[3]!;
        if (Math.abs(nx) > 0.95 || Math.abs(ny) > 0.95) return null;
        return [(nx * 0.5 + 0.5) * element.clientWidth, (0.5 - ny * 0.5) * element.clientHeight];
      };

      const out: { a: number[]; b: number[]; sky: number[] } = { a: [], b: [], sky: [] };
      for (let i = 0; i < 24; i += 1) {
        const angle = (i * Math.PI) / 12;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        if (c * sx + s * sz < 0.3) continue; // теневая половина кольца
        const push = (list: number[], radii: number[]) => {
          for (const r of radii) {
            const p = project(c * r, 0, s * r);
            if (p) list.push(i, p[0]!, p[1]!);
          }
        };
        push(out.a, rA);
        push(out.b, rB);
        push(out.sky, rSky);
      }
      return out;
    },
    [id, radiiA, radiiB, radiiSky] as const,
  );

  const shot = (await page.screenshot()).toString('base64');
  const css = await page.evaluate(() => {
    const element = window.sim.viewport.renderer.domElement;
    return [element.clientWidth, element.clientHeight];
  });

  const values = await page.evaluate(
    async ([base64, pts, size]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64 as string}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const kx = image.width / size[0];
      const ky = image.height / size[1];

      /** Яркость пятна 5×5 вокруг точки кадра. */
      const patch = (list: number[]): number[] => {
        const out: number[] = [];
        for (let i = 0; i < list.length; i += 3) {
          const cx = Math.round(list[i + 1]! * kx);
          const cy = Math.round(list[i + 2]! * ky);
          let sum = 0;
          for (let dy = -2; dy <= 2; dy += 1) {
            for (let dx = -2; dx <= 2; dx += 1) {
              const j = ((cy + dy) * image.width + cx + dx) * 4;
              sum += (data[j]! + data[j + 1]! + data[j + 2]!) / 3;
            }
          }
          out.push(list[i]!, sum / 25);
        }
        return out;
      };
      return { a: patch(pts.a), b: patch(pts.b), sky: patch(pts.sky) };
    },
    [shot, points, css] as const,
  );

  const toPoints = (flat: number[]): PointValue[] => {
    const out: PointValue[] = [];
    for (let i = 0; i < flat.length; i += 2) out.push({ ang: flat[i]!, v: flat[i + 1]! });
    return out;
  };
  return { a: toPoints(values.a), b: toPoints(values.b), sky: toPoints(values.sky) };
}

/** Камера над полюсом тела, со стороны Солнца: кольца плашмя и освещены. */
async function polarView(page: Page, id: string, radii: number): Promise<void> {
  await page.evaluate(
    ([bodyId, r]) => {
      const sim = window.sim;
      // Автоподстройка разрешения не должна мешать замеру при смене масштаба.
      sim.quality.update = () => false;
      sim.viewport.setResolutionScale(1);

      const body = sim.system.find(bodyId);
      const mw = body.group.matrixWorld.elements;
      const up = [mw[4]!, mw[5]!, mw[6]!];
      const len = Math.hypot(up[0], up[1], up[2]);
      const pos = body.worldPosition;
      const sun = sim.sun.worldPosition;
      const side =
        up[0] * (sun.x - pos.x) + up[1] * (sun.y - pos.y) + up[2] * (sun.z - pos.z) >= 0 ? 1 : -1;
      const distance = body.visualRadius * r;
      sim.lookAt(
        [
          pos.x + (side * up[0] * distance) / len,
          pos.y + (side * up[1] * distance) / len,
          pos.z + (side * up[2] * distance) / len,
        ],
        [pos.x, pos.y, pos.z],
      );
    },
    [id, radii] as const,
  );
  await waitForFrames(page, 20);
  await waitForStableExposure(page);
  await waitForFrames(page, 5);
}

test('кольцо C Сатурна не темнеет относительно кольца B сверх плотностей', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openScene(page);
  // Максимальное раскрытие колец: 2032 год, северное лето Сатурна.
  await pauseAt(page, '2032-01-01T00:00:00Z');
  await polarView(page, 'saturn', 4);

  const s = await sampleRings(page, 'saturn', [83_350], [104_690], [160_000]);
  // Отношение яркостей на одном углу: тень и наведение не искажают его.
  const bByAngle = new Map(s.b.map((p) => [p.ang, p.v]));
  const cb = median(
    s.a.filter((p) => bByAngle.has(p.ang)).map((p) => p.v / Math.max(bByAngle.get(p.ang)!, 0.05)),
  );
  const medC = median(s.a.map((p) => p.v));
  const medSky = median(s.sky.map((p) => p.v));
  console.info(`SATURN C=${medC.toFixed(1)} небо=${medSky.toFixed(1)} C/B=${cb.toFixed(3)}`);

  // Пояс C обязан быть видимее фона...
  expect(medC).toBeGreaterThan(medSky + 3);
  // ...и держать яркость хотя бы четверть B: по отношениям плотностей (0,28
  // против 0,95) и с тонированием это ~0,4, а квадратичная запись давала ~0,13.
  expect(cb).toBeGreaterThan(0.25);

  expectNoErrors(errors);
});

test('субпиксельные кольца Урана видны при разном разрешении', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = await openScene(page);
  // Конфигурация из #289: четыре радиуса Урана (102 236 км), кольца плашмя
  // к камере и к Солнцу; пиксель на полном разрешении - около 90 км, и все
  // десять полос (2-58 км) остаются субпиксельными.
  await pauseAt(page, '2032-01-01T00:00:00Z');
  await polarView(page, 'uranus', 4);

  // Эпсилон - самое яркое кольцо (51 120-51 178 км); выборка плотной цепочкой
  // радиусов вокруг него, на каждом угле берётся самый светлый отклик, по
  // углам - медиана: одиночные звёзды, попавшие в выборку, её не сдвигают.
  const epsilonRadii: number[] = [];
  for (let r = 51_020; r <= 51_280; r += 10) epsilonRadii.push(r);
  const skyRadii: number[] = [];
  for (let r = 53_500; r <= 58_000; r += 900) skyRadii.push(r);

  const ringLight = async () => {
    const s = await sampleRings(page, 'uranus', epsilonRadii, epsilonRadii, skyRadii);
    const ring = median(byAngle(s.a).map((vs) => Math.max(...vs)));
    const sky = median(byAngle(s.sky).map((vs) => vs.reduce((x, y) => x + y, 0) / vs.length));
    return { ring, sky };
  };

  const full = await ringLight();
  console.info(`URANUS 1.0 эпсилон=${full.ring.toFixed(2)} небо=${full.sky.toFixed(2)}`);

  await page.evaluate(() => window.sim.viewport.setResolutionScale(0.5));
  await waitForFrames(page, 20);
  await waitForStableExposure(page);
  await waitForFrames(page, 5);
  const half = await ringLight();
  console.info(`URANUS 0.5 эпсилон=${half.ring.toFixed(2)} небо=${half.sky.toFixed(2)}`);

  // Пороги - по замерам: с правкой эпсилон даёт ~1,4/255 над чёрным фоном на
  // полном разрешении и ~0,3 при половинном; на базе (color, умноженный на
  // density) обе величины - ровно 0,00: квадрат плотности при density ≈ 0,36
  // ронял субпиксельное кольцо ниже кванта кадра. Пороги стоят между этими
  // двумя мирами, а не у границ.
  expect(full.ring).toBeGreaterThan(full.sky + 1);
  expect(half.ring).toBeGreaterThan(half.sky + 0.2);

  expectNoErrors(errors);
});
