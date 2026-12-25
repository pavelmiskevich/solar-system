import { describe, expect, it } from 'vitest';

import eclipseGlsl from '../src/shaders/lib/eclipse.glsl?raw';
import planetFrag from '../src/shaders/planet.frag.glsl?raw';

/**
 * Численная устойчивость двух мест в шейдерах (#291).
 *
 * Шейдерный код тесты видят только текстом: скомпилировать GLSL в vitest
 * негде. Поэтому проверка в две стороны. Первая сторожит формулы в файлах:
 * безопасная запись обязана остаться на месте, а дефектная не должна
 * вернуться при «улучшении» шейдеров. Вторая доказывает саму претензию на
 * арифметике: прогоняет обе записи угла через float32 (каждое действие
 * округляем Math.fround, как округляет GPU) и сравнивает с истиной в
 * float64. Так тест знает, чего стоит держаться формулы, а не только то,
 * что в файле стоит нужная строка.
 */

describe('eclipseCoverage: угловое расстояние центров', () => {
  it('не считает угол через acos от скалярного произведения', () => {
    // acos(dot) в float32 схлопывает углы меньше 3,4·10⁻⁴ рад и даёт ошибку
    // до 5·10⁻⁴ - ширину всей полутени у внешних планет.
    expect(eclipseGlsl).not.toMatch(/acos\(/);
  });

  it('держит формулу половинного угла через asin', () => {
    expect(eclipseGlsl).toMatch(/2\.0 \* asin\(clamp\(length\(u - v\) \* 0\.5, 0\.0, 1\.0\)\)/);
  });
});

describe('planet.frag: зеркальный блик', () => {
  it('не нормализует сумму L + V без защиты', () => {
    // На ночной стороне ровно против Солнца L + V - нулевой вектор,
    // normalize от него NaN, а умножение на step(0.0, ndl) NaN не лечит.
    expect(planetFrag).not.toMatch(/normalize\(L \+ V\)/);
    // Защита: перед делением — квадрат длины суммы и знак ndl.
    expect(planetFrag).toMatch(/dot\(lv, lv\)/);
    expect(planetFrag).toMatch(/ndl > 0\.0/);
  });
});

/*
 * Арифметическая часть: ровно те две формулы, спор о которых в issue,
 * на float32-арифметике. Углы берём те, что диктует природа, - угловой
 * радиус Солнца с орбит внешних планет, там и живёт разделение.
 */

const f = Math.fround;

type Vec3 = readonly [number, number, number];

/** Скалярное произведение float32: каждое действие округляется, как в GLSL. */
function dot3(a: Vec3, b: Vec3): number {
  return f(f(f(a[0] * b[0]) + f(a[1] * b[1])) + f(a[2] * b[2]));
}

/** Разность и длина в float32 - ровно как их считает шейдер. */
function distance3(a: Vec3, b: Vec3): number {
  const dx = f(a[0] - b[0]);
  const dy = f(a[1] - b[1]);
  const dz = f(a[2] - b[2]);
  return f(Math.sqrt(f(f(dx * dx) + f(f(dy * dy) + f(dz * dz)))));
}

/** Нормализация в float32: шейдер получает направления тел именно такой. */
function normalize3(v: Vec3): Vec3 {
  const length = f(Math.sqrt(f(f(v[0] * v[0]) + f(f(v[1] * v[1]) + f(v[2] * v[2])))));
  return [f(v[0] / length), f(v[1] / length), f(v[2] / length)];
}

function separationAcos(u: Vec3, v: Vec3): number {
  return f(Math.acos(Math.min(1, Math.max(-1, dot3(u, v)))));
}

function separationAsin(u: Vec3, v: Vec3): number {
  return f(2 * f(Math.asin(Math.min(1, Math.max(0, f(f(distance3(u, v)) * 0.5))))));
}

/** Направление по азимуту и высоте, как его собрал бы шейдер из векторов. */
function direction(azDeg: number, elDeg: number): Vec3 {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  return normalize3([Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)]);
}

/** Вектор u, отклонённый на угол theta к вектору w (точность - float64). */
function rotateToward(u: Vec3, w: Vec3, theta: number): Vec3 {
  const dot = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  const t: Vec3 = [f(w[0] - dot * u[0]), f(w[1] - dot * u[1]), f(w[2] - dot * u[2])];
  const tl = Math.hypot(t[0], t[1], t[2]);
  const s = Math.sin(theta) / tl;
  const c = Math.cos(theta);
  return normalize3([
    c * u[0] + s * t[0],
    c * u[1] + s * t[1],
    c * u[2] + s * t[2],
  ]);
}

/** Истинный угол между уже округлёнными векторами - в float64. */
function trueAngle(u: Vec3, v: Vec3): number {
  return Math.acos(
    Math.min(1, Math.max(-1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) /
      (Math.hypot(...u) * Math.hypot(...v)))),
  );
}

// Угловой радиус Солнца глазами внешних планет: у Урана и дальше он меньше
// половины ulp от единицы, там acos(dot) и перестаёт что-либо видеть.
const OUTER_ANGLES = [
  { name: 'Сатурн', theta: 4.88e-4 },
  { name: 'Уран', theta: 2.43e-4 },
  { name: 'Нептун', theta: 1.55e-4 },
  { name: 'Плутон', theta: 1.18e-4 },
];

const ORIENTATIONS = [
  [21, 40, 300],
  [137, -15, 120],
  [260, 66, 20],
  [311, 3, 170],
] as const;

describe('формулы угла на float32-арифметике', () => {
  it('обе записи считают одну и ту же величину', () => {
    // 2·asin(|u−v|/2) тождественно равна acos(u·v) для единичных векторов:
    // меняются только точность и область устойчивости, но не смысл.
    for (const theta of [1e-5, 1e-3, 0.1, 0.9, 1.9]) {
      const u = direction(33, 21);
      const v = rotateToward(u, direction(120, -50), theta);
      expect(separationAsin(u, v)).toBeCloseTo(separationAcos(u, v), 4);
    }
  });

  it('asin держит float32-точность до 1e-7 рад на углах внешних планет', () => {
    for (const { theta } of OUTER_ANGLES) {
      for (const [az, el, rot] of ORIENTATIONS) {
        const u = direction(az, el);
        const v = rotateToward(u, direction(rot, -el), theta);
        expect(Math.abs(separationAsin(u, v) - trueAngle(u, v))).toBeLessThanOrEqual(1.5e-7);
      }
    }
  });

  it('acos от dot на этих углах теряет всю полутень', () => {
    // От Урана и дальше ошибка acos(dot) не меньше самого угла: диск Солнца
    // для шейдера либо «не разойдён вовсе», либо разойдён вдвое сильнее.
    for (const { theta } of OUTER_ANGLES.filter((o) => o.theta <= 2.43e-4)) {
      for (const [az, el, rot] of ORIENTATIONS) {
        const u = direction(az, el);
        const v = rotateToward(u, direction(rot, -el), theta);
        expect(Math.abs(separationAcos(u, v) - trueAngle(u, v))).toBeGreaterThanOrEqual(
          0.4 * theta,
        );
      }
    }
  });
});
