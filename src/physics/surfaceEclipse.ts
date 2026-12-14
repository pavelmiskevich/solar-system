import { RAD, SUN_RADIUS } from '../core/units';
import type { FreeView } from '../core/sceneState';
import { bodyById } from '../data/bodies';
import type { EclipticVector } from './kepler';
import { heliocentric } from './events';

/**
 * Затмение глазами наблюдателя, стоящего на планете.
 *
 * До сих пор тень спутника показывали снаружи: камера висела в нескольких
 * радиусах над планетой и видела чёрное пятно на её диске. Это вид со стороны
 * Солнца - тень видно, но не переживается. Наблюдатель стоит на самой планете,
 * под осью тени, и смотрит вверх, на Солнце, которое закрывает спутник.
 *
 * Ключевое: наблюдатель стоит ровно на оси тени - на прямой от Солнца через
 * спутник. Только тогда спутник становится точно по центру солнечного диска, и
 * затмение центральное. У близких спутников цена ошибки велика: Фобос висит над
 * Марсом в шести тысячах километров, и смещение наблюдателя на двести километров
 * сдвигает его по небу градуса на два - за край Солнца. Поэтому высоту наблюдения
 * отмеряют вдоль оси, а не вдоль местного зенита: у точки входа ось почти
 * совпадает с зенитом (Солнце в зените и есть максимум затмения), а отмеренная
 * вдоль оси высота соосности не сбивает ни на йоту.
 */

/**
 * Высота наблюдателя над облаками, км.
 *
 * Не ноль: камера на самой поверхности уткнулась бы в горизонт заподлицо, а
 * ближний план отсёк бы и небо, и диск спутника. Двести километров - доля
 * процента от радиуса планеты, на картинке глаз наблюдателя, и при этом запас
 * против того, чтобы планета со своим горизонтом съела край кадра.
 */
export const OBSERVER_ALTITUDE_KM = 200;

/** Геометрия затмения с точки наблюдателя на поверхности. */
export interface SurfaceEclipse {
  /** Тело, отбрасывающее тень. */
  satelliteId: string;
  /** Планета, на которой стоит наблюдатель. */
  hostId: string;
  /** Точка поверхности, куда упирается ось тени, эклиптические км. */
  ground: EclipticVector;
  /** Положение наблюдателя (на оси, на высоте наблюдения), эклиптические км. */
  observer: EclipticVector;
  /** Единичный вектор от наблюдателя на Солнце, эклиптические. */
  toSun: EclipticVector;
  /** Угловой радиус Солнца, градусы. */
  sunRadiusDeg: number;
  /** Угловой радиус спутника, градусы. */
  satelliteRadiusDeg: number;
  /** Угол между центрами Солнца и спутника с точки наблюдателя, градусы. */
  separationDeg: number;
  /** Высота Солнца над горизонтом наблюдателя, градусы. */
  sunElevationDeg: number;
}

/** Длина вектора. */
function length(v: EclipticVector): number {
  return Math.hypot(v.x, v.y, v.z);
}

/**
 * Точка поверхности планеты, куда упирается ось тени спутника.
 *
 * Ось - прямая от Солнца через центр спутника. Если она втыкается в шар планеты,
 * это и есть место наибольшей фазы: там наблюдатель увидит максимум затмения.
 * Берётся ближняя к Солнцу точка пересечения - та, куда тень приходит первой.
 * Когда ось проходит мимо планеты, точки нет: теневой точки наблюдателю негде
 * встать, и это честный ответ «затмения с поверхности не будет».
 */
export function shadowAxisGroundPoint(
  satelliteId: string,
  hostId: string,
  jd: number,
): EclipticVector | null {
  return axisSurfacePoint(satelliteId, hostId, jd, 0);
}

/**
 * Ближайшая к Солнцу точка пересечения оси тени со сферой заданного радиуса.
 *
 * Радиус задают высотой над поверхностью: 0 - сама точка входа оси в планету,
 * `OBSERVER_ALTITUDE_KM` - где встанет камера. Общая функция, чтобы наблюдатель
 * и точка на карте стояли на одной оси, а не разъезжались по разным расчётам.
 */
function axisSurfacePoint(
  satelliteId: string,
  hostId: string,
  jd: number,
  altitude: number,
): EclipticVector | null {
  const host = bodyById(hostId);
  if (!host) return null;

  const satellite = heliocentric(satelliteId, jd);
  const center = heliocentric(hostId, jd);

  // Ось тени: единичный вектор от Солнца (он в начале координат) к спутнику.
  const axisLength = length(satellite) || 1;
  const a = { x: satellite.x / axisLength, y: satellite.y / axisLength, z: satellite.z / axisLength };

  // Пересечение прямой a·t с центром в начале координат и сферой радиуса R+h
  // вокруг планеты: |a·t - center| = R+h. Квадратное по t; берём меньший корень
  // - ближнюю к Солнцу точку входа. Дискриминант меньше нуля значит «ось мимо».
  const radius = host.radius + altitude;
  const along = center.x * a.x + center.y * a.y + center.z * a.z;
  const centerSquare = center.x * center.x + center.y * center.y + center.z * center.z;
  const discriminant = along * along - (centerSquare - radius * radius);
  if (discriminant < 0) return null;

  const t = along - Math.sqrt(discriminant);
  return { x: a.x * t, y: a.y * t, z: a.z * t };
}

/** Угловой радиус тела, видимый с расстояния distance, градусы. */
function angularRadius(radiusKm: number, distanceKm: number): number {
  return Math.asin(Math.min(1, radiusKm / distanceKm)) * RAD;
}

/**
 * Затмение с точки наблюдателя, стоящего на оси тени у поверхности планеты.
 *
 * Возвращает null, когда ось тени не достает до планеты: с поверхности смотреть
 * некуда, пятно проходит по космосу. Иначе считает, какими наблюдатель видит
 * диски Солнца и спутника и как они разошлись, - из этого и видно, полное
 * затмение (спутник больше и накрывает Солнце) или кольцеобразное (мельче,
 * вокруг остаётся кольцо света).
 */
export function surfaceEclipse(
  satelliteId: string,
  hostId: string,
  jd: number,
): SurfaceEclipse | null {
  const ground = axisSurfacePoint(satelliteId, hostId, jd, 0);
  if (!ground) return null;
  const observer = axisSurfacePoint(satelliteId, hostId, jd, OBSERVER_ALTITUDE_KM);
  if (!observer) return null;

  const host = bodyById(hostId);
  const satellite = bodyById(satelliteId);
  if (!host || !satellite) return null;

  const satellitePosition = heliocentric(satelliteId, jd);

  // Расстояния от наблюдателя до светил и направления на них.
  const toSunLength = length(observer) || 1;
  const toSun = { x: -observer.x / toSunLength, y: -observer.y / toSunLength, z: -observer.z / toSunLength };
  const toSat = {
    x: satellitePosition.x - observer.x,
    y: satellitePosition.y - observer.y,
    z: satellitePosition.z - observer.z,
  };
  const toSatLength = length(toSat) || 1;

  const dot = (toSun.x * toSat.x + toSun.y * toSat.y + toSun.z * toSat.z) / toSatLength;
  const separationDeg = Math.acos(Math.min(1, Math.max(-1, dot))) * RAD;

  // Зенит наблюдателя - радиус планеты в точке входа оси; по нему считаем,
  // высоко ли Солнце, иначе затмение тонет в сумерках у горизонта.
  const up = { x: ground.x - observer.x, y: ground.y - observer.y, z: ground.z - observer.z };
  const upLength = length(up) || 1;
  const zenithCos = (up.x * toSun.x + up.y * toSun.y + up.z * toSun.z) / upLength;
  const sunElevationDeg = 90 - Math.acos(Math.min(1, Math.max(-1, zenithCos))) * RAD;

  return {
    satelliteId,
    hostId,
    ground,
    observer,
    toSun,
    sunRadiusDeg: angularRadius(SUN_RADIUS, toSunLength),
    satelliteRadiusDeg: angularRadius(satellite.radius, toSatLength),
    separationDeg,
    sunElevationDeg,
  };
}

/**
 * Свободный вид камеры, стоящей на оси тени у поверхности и смотрящей на Солнце.
 *
 * Положение - над точкой входа оси, на высоте наблюдения. Взгляд - точно на
 * Солнце: спутник, лежащий на той же оси, встанет по центру диска. Углы читаются
 * порядком YXZ вдоль −z - так же, как их обращает geocentricView и как их
 * разворачивает main.ts; расхождение перевода поймает тест.
 */
export function surfaceEclipseView(
  satelliteId: string,
  hostId: string,
  jd: number,
): FreeView | null {
  const geometry = surfaceEclipse(satelliteId, hostId, jd);
  if (!geometry) return null;

  // Эклиптику в оси сцены - тот же перевод, что у всей сцены: (x, z, -y).
  const forward = {
    x: geometry.toSun.x,
    y: geometry.toSun.z,
    z: -geometry.toSun.y,
  };
  // Точность адреса, в котором живёт вид: километры до десятой доли, углы до
  // сотых. Дальше адрес всё равно округлит, так что оставляем ровно то, что он
  // хранит, - вид и ссылка на него не расходятся ни на метр (ошибка положения
  // в полметра, наведения в девятнадцать угловых секунд - против десятых долей
  // градуса у самих дисков).
  const position: [number, number, number] = [
    coord(geometry.observer.x),
    coord(geometry.observer.z),
    coord(-geometry.observer.y),
  ];

  return {
    kind: 'free',
    position,
    yaw: angle(Math.atan2(-forward.x, -forward.z) * RAD),
    pitch: angle(Math.asin(Math.max(-1, Math.min(1, forward.y))) * RAD),
  };
}

/** Координата с точностью адреса: десятые доли километра. */
function coord(km: number): number {
  return Number(km.toFixed(1));
}

/** Угол с точностью адреса: сотые доли градуса. */
function angle(deg: number): number {
  return Number(deg.toFixed(2));
}
