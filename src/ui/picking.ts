import { Vector3, type PerspectiveCamera } from 'three';

import { projectToScreen, silhouetteRadiusPixels, type ScreenPoint } from './projection';

/**
 * Выбор тела под курсором.
 *
 * Диск тела - это геометрия: курсор над ним, если луч камеры через точку
 * курсора пересекает шар. Проверяем именно лучом, а не кругом экранного
 * радиуса силуэта вокруг проекции центра: перспектива откладывает в кадр
 * тангенсы, из-за чего вблизи тела край диска дальше линейного радиуса, а
 * вне оси взгляда касательный конус ложится ещё и несимметричным эллипсом
 * (#256).
 *
 * Но почти всегда планета мельче пикселя, и лучом в её шар попасть физически
 * невозможно - именно поэтому она и рисуется точкой с нижней границей
 * размера. Для таких тел выбор идёт по экрану: берётся тело, чья проекция
 * уложилась в допуск наведения.
 */

/** Допуск наведения, пиксели. Примерно радиус, в который человек попадает. */
const TOLERANCE = 26;

export interface PickCandidate {
  readonly id: string;
  /** Позиция в координатах сцены - камера в начале координат, км. */
  readonly renderPosition: Vector3;
  /** Видимый радиус, км. */
  readonly radius: number;
  /** Тело, которого не видно, выбрать нельзя. */
  isDrawn(): boolean;
}

export interface PickResult<T extends PickCandidate> {
  candidate: T;
  /** Экранное расстояние от курсора до центра тела, пиксели. */
  distancePx: number;
}

const point: ScreenPoint = { x: 0, y: 0, depth: 0 };

const nearPoint = new Vector3();
const rayOrigin = new Vector3();
const rayDirection = new Vector3();
const toCenter = new Vector3();

/**
 * Строит луч камеры через точку экрана: начало - позиция камеры, направление
 * единичное, вглубь кадра. Матрицы камеры - те же, что у проекции подписей.
 */
function rayThrough(
  x: number,
  y: number,
  camera: PerspectiveCamera,
  widthPx: number,
  heightPx: number,
): void {
  nearPoint.set((x / widthPx) * 2 - 1, 1 - (y / heightPx) * 2, -1).unproject(camera);
  rayOrigin.setFromMatrixPosition(camera.matrixWorld);
  rayDirection.subVectors(nearPoint, rayOrigin).normalize();
}

/**
 * Расстояние вдоль построенного луча до точки входа в шар тела или `null`.
 *
 * Это и есть точное попадание по силуэту: луч накрывает диск тогда и только
 * тогда, когда перпендикуляр из центра шара на луч не больше радиуса. Шар,
 * накрывающий камеру (камера на поверхности или внутри), заполняет весь кадр,
 * и расстояние до входа равно нулю. Возврат глубины входа вместо флага
 * позволяет сравнивать перекрывающиеся диски и не терять тело, чей центр
 * оказался за плоскостью камеры, хотя поверхность ещё видна в кадре (#256).
 */
function rayHitsSphere(center: Vector3, radiusKm: number): number | null {
  toCenter.subVectors(center, rayOrigin);
  const squared = toCenter.lengthSq();
  const radiusSq = radiusKm * radiusKm;
  if (squared <= radiusSq) return 0;

  const along = toCenter.dot(rayDirection);
  // Центр позади направления луча: луч до шара не догонит.
  if (along <= 0) return null;

  // Квадрат перпендикуляра из центра шара на прямую луча.
  const perpSq = squared - along * along;
  if (perpSq > radiusSq) return null;

  return Math.max(0, along - Math.sqrt(radiusSq - perpSq));
}

/**
 * Тело под точкой экрана или null.
 *
 * @param x, y координаты в CSS-пикселях от левого верхнего угла
 * @param tolerancePx радиус наведения для тел мельче него
 */
export function pickBody<T extends PickCandidate>(
  x: number,
  y: number,
  candidates: readonly T[],
  camera: PerspectiveCamera,
  widthPx: number,
  heightPx: number,
  tolerancePx = TOLERANCE,
): PickResult<T> | null {
  // Свёрнутое окно, нулевой холст или пустой список тел: не строим луч впустую
  // и не получаем NaN от деления на нулевой размер.
  if (widthPx <= 0 || heightPx <= 0 || candidates.length === 0) return null;

  /*
   * Кандидаты делятся на два вида, и правила выбора у них разные.
   *
   * Диск - тело, чьё изображение накрывает точку клика, то есть луч через
   * неё проходит сквозь шар. Из таких выбирается ближайшее по точке входа: за
   * диском планеты может стоять другая, и попасть можно только в переднюю.
   *
   * Точка - тело мельче допуска наведения. Из таких выбирается самое крупное
   * по угловому размеру, а не ближайшее к курсору: с орбиты Земли Юпитер и его
   * спутники стоят в одном пикселе, и клик по этому пикселю означает Юпитер, а
   * не Ганимед, случайно оказавшийся на полпикселя ближе к курсору.
   */
  rayThrough(x, y, camera, widthPx, heightPx);

  let disc: PickResult<T> | null = null;
  let discDepth = Infinity;

  let dot: PickResult<T> | null = null;
  let dotDepth = Infinity;
  let dotRadius = -1;

  for (const candidate of candidates) {
    if (!candidate.isDrawn()) continue;

    // Попадание луча в шар проверяем ДО проекции центра: при облёте вблизи
    // планеты (или с её поверхности) центр может уйти за плоскость камеры, а
    // край диска по-прежнему лежит под курсором (#256).
    const hitDistance = rayHitsSphere(candidate.renderPosition, candidate.radius);
    if (hitDistance !== null) {
      if (hitDistance < discDepth) {
        discDepth = hitDistance;
        const distancePx = projectToScreen(candidate.renderPosition, camera, widthPx, heightPx, point)
          ? Math.hypot(point.x - x, point.y - y)
          : Infinity;
        disc = { candidate, distancePx };
      }
      continue;
    }

    if (!projectToScreen(candidate.renderPosition, camera, widthPx, heightPx, point)) continue;

    const distancePx = Math.hypot(point.x - x, point.y - y);
    if (distancePx > tolerancePx) continue;

    // Размер нужен, чтобы сравнивать точки между собой: точка по определению
    // не накрыла луч, и берём из них ту, что крупнее угловым радиусом.
    const radiusPx = silhouetteRadiusPixels(candidate.radius, point.depth, camera.fov, heightPx);

    if (radiusPx > dotRadius + 1e-6 || (Math.abs(radiusPx - dotRadius) <= 1e-6 && distancePx < (dot?.distancePx ?? Infinity))) {
      dotRadius = radiusPx;
      dotDepth = point.depth;
      dot = { candidate, distancePx };
    }
  }

  /*
   * Точка перед диском видна и потому выбираема: так выбирается Ио на фоне
   * Юпитера. Точка за диском закрыта им, и выбирается диск.
   *
   * Но не всякая точка перед диском. Фобос обходит Марс в неполных трёх его
   * радиусах и почти всегда проецируется на планету, а размером он - десятая
   * доля пикселя против трёх с половиной тысяч километров. Без второго условия
   * наведение на середину Марса отдавало одиннадцатикилометровый камень, и
   * выглядело это как промах интерфейса, а не как выбор.
   *
   * Условие простое и предсказуемое человеком: побеждает то, к чьей середине
   * курсор ближе. На середине планеты это планета, на самом спутнике - спутник,
   * и объяснять тут нечего.
   */
  if (dot && (!disc || (dotDepth < discDepth && dot.distancePx < disc.distancePx))) return dot;
  return disc ?? dot;
}
