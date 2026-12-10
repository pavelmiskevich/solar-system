import { Vector3, type PerspectiveCamera } from 'three';

import { DEG } from '../core/units';

/**
 * Проекция сцены на экран.
 *
 * Общий код подписей и попадания курсора: и то и другое отвечает на один
 * вопрос - где тело оказалось на экране и какого оно там размера. Разойтись
 * этим двум ответам нельзя, иначе клик будет промахиваться мимо подписи.
 */

export interface ScreenPoint {
  x: number;
  y: number;
  /** Расстояние до камеры вдоль оси взгляда, км. Отрицательное - тело за спиной. */
  depth: number;
}

const projected = new Vector3();

/**
 * Экранные координаты точки сцены в CSS-пикселях, начало - левый верхний угол.
 * Возвращает false, если точка за камерой: у таких точек проекция зеркалит
 * координаты, и подпись уехала бы в противоположный угол кадра.
 */
export function projectToScreen(
  renderPosition: Vector3,
  camera: PerspectiveCamera,
  widthPx: number,
  heightPx: number,
  out: ScreenPoint,
): boolean {
  // Глубина считается до проекции: знак w в однородных координатах теряется.
  const view = camera.matrixWorldInverse.elements;
  const depth = -(
    view[2]! * renderPosition.x +
    view[6]! * renderPosition.y +
    view[10]! * renderPosition.z +
    view[14]!
  );

  out.depth = depth;
  if (depth <= 0) return false;

  projected.copy(renderPosition).project(camera);
  out.x = (projected.x * 0.5 + 0.5) * widthPx;
  out.y = (0.5 - projected.y * 0.5) * heightPx;
  return true;
}

/** Пикселей на радиан по вертикали: во сколько пикселей укладывается угол в 1 рад. */
function pixelsPerRadian(fovDeg: number, heightPx: number): number {
  return heightPx / (fovDeg * DEG);
}

/**
 * Угловой радиус тела на экране в пикселях для малых углов: угол взят дугой
 * radiusKm / distanceKm. Для тела, которое занимает заметную часть кадра, этот
 * угол меньше угла касательной - см. silhouetteRadiusPixels.
 */
export function angularRadiusPixels(
  radiusKm: number,
  distanceKm: number,
  fovDeg: number,
  heightPx: number,
): number {
  if (distanceKm <= 0) return Infinity;
  return (radiusKm / distanceKm) * pixelsPerRadian(fovDeg, heightPx);
}

/**
 * Радиус видимого диска шара на экране в пикселях.
 *
 * Видимый край тела - это луч, касательный к шару, а не точка на экваторе.
 * Касательная с осью взгляда даёт прямоугольный треугольник с гипотенузой
 * distanceKm, поэтому половинный угол силуэта равен asin(radiusKm / distanceKm).
 * Дуга radiusKm / distanceKm меньше этого угла, и разрыв растёт вместе с
 * угловым размером тела: у тела в 1.15 радиуса от камеры он - пятая часть
 * радиуса, сотни пикселей.
 */
export function silhouetteRadiusPixels(
  radiusKm: number,
  distanceKm: number,
  fovDeg: number,
  heightPx: number,
): number {
  if (distanceKm <= 0) return Infinity;
  // Камера на поверхности и внутри шара даёт отношение >= 1: за пределами
  // области определения asin был бы NaN, а тест диска с NaN всегда промах.
  // Дальше прямого угла силуэт не растёт - тело уже закрыло весь кадр.
  const sine = Math.min(radiusKm / distanceKm, 1);
  return Math.asin(sine) * pixelsPerRadian(fovDeg, heightPx);
}
