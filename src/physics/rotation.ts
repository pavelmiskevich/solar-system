import { Matrix4, Quaternion, Vector3 } from 'three';

import type { RotationElements } from '../data/bodies';
import { orbitNormal, type OrbitalElements } from './kepler';
import { DEG, JD_J2000, OBLIQUITY_J2000 } from '../core/units';

/**
 * Ориентация тела по элементам вращения МАС.
 *
 * Полюс задан в экваториальных координатах ICRF (прямое восхождение и
 * склонение), а сцена живёт в эклиптических, поэтому направление полюса
 * приходится поворачивать на наклон эклиптики. Именно отсюда берутся
 * характерные наклоны: 23.4° у Земли, 26.7° у Сатурна и 98° у Урана,
 * лежащего на боку.
 */

const poleEquatorial = new Vector3();
const poleEcliptic = new Vector3();
const nodeEquatorial = new Vector3();
const poleWorld = new Vector3();
const primeMeridianWorld = new Vector3();
const thirdAxis = new Vector3();
const referenceAxis = new Vector3();
const basis = new Matrix4();

/**
 * Кватернион ориентации тела на заданный момент.
 *
 * Локальная ось +Y меша совмещается с северным полюсом, локальная +X - с
 * нулевым меридианом. Отсчёт нулевого меридиана ведётся от восходящего узла
 * экватора тела на экваторе ICRF, как это определено в отчёте МАС.
 *
 * Полюс берётся мгновенный: у тела с кассиниевой прецессией он за века бежит
 * конусом, и справочные прямое восхождение с склонением описывают его только в
 * свою эпоху, см. `spinAt`.
 *
 * @param out кватернион, куда записать результат
 */
export function orientationAt(
  elements: RotationElements,
  jd: number,
  out = new Quaternion(),
): Quaternion {
  const days = jd - JD_J2000;

  // Северный полюс в экваториальных координатах, от него - узел и меридиан.
  spinAt(elements, days);
  const alpha = Math.atan2(poleEquatorial.y, poleEquatorial.x);
  const W = meridianAt(elements, days);

  // Восходящий узел экватора тела: направление α₀ + 90° в экваториальной плоскости.
  nodeEquatorial.set(-Math.sin(alpha), Math.cos(alpha), 0);

  // Нулевой меридиан - узел, повёрнутый вокруг полюса на угол W.
  const spun = nodeEquatorial.clone().applyAxisAngle(poleEquatorial, W);

  equatorialToWorld(poleEquatorial, poleWorld).normalize();
  equatorialToWorld(spun, primeMeridianWorld).normalize();

  // Ортогонализация: после двух поворотов накапливается погрешность, а базис
  // обязан остаться ортонормированным, иначе тело будет заметно «дышать».
  primeMeridianWorld.addScaledVector(poleWorld, -primeMeridianWorld.dot(poleWorld)).normalize();
  thirdAxis.crossVectors(primeMeridianWorld, poleWorld);

  basis.makeBasis(primeMeridianWorld, poleWorld, thirdAxis);
  return out.setFromRotationMatrix(basis);
}

/**
 * Ориентация тела, запертого приливами.
 *
 * Синхронное вращение - это не «оборот за столько-то суток», а связь: тело
 * повёрнуто к своему хозяину одной и той же стороной. Поэтому ориентация
 * строится прямо из направления на хозяина, и рассинхронизироваться ей не с
 * чем. Так вращаются Луна и все крупные спутники гигантов.
 *
 * @param toHost направление на планету в координатах сцены
 * @param pole северный полюс тела в координатах сцены
 */
export function tidalOrientation(
  toHost: Vector3,
  pole: Vector3,
  out = new Quaternion(),
): Quaternion {
  // Нулевой меридиан смотрит на хозяина, но обязан лежать в плоскости
  // экватора: убираем из направления составляющую вдоль полюса.
  primeMeridianWorld.copy(toHost).normalize();
  primeMeridianWorld.addScaledVector(pole, -primeMeridianWorld.dot(pole));

  if (primeMeridianWorld.lengthSq() < 1e-12) {
    // Хозяин точно над полюсом - вырожденный случай, годится любая долгота.
    primeMeridianWorld.set(1, 0, 0).addScaledVector(pole, -pole.x);
  }

  primeMeridianWorld.normalize();
  thirdAxis.crossVectors(primeMeridianWorld, pole);

  basis.makeBasis(primeMeridianWorld, pole, thirdAxis);
  return out.setFromRotationMatrix(basis);
}

/**
 * Базис экваториальной системы тела в координатах сцены.
 *
 * Ось `pole` - северный полюс, `node` - восходящий узел экватора тела на
 * экваторе ICRF, `third` дополняет их до правой тройки. В этом базисе заданы
 * орбиты спутников: без него пришлось бы поворачивать их орбиты вручную на
 * наклон оси планеты и на положение её узла, то есть повторять ту же работу
 * второй раз и другим способом.
 */
export interface EquatorialBasis {
  node: Vector3;
  pole: Vector3;
  third: Vector3;
}

export function equatorialBasis(
  elements: RotationElements,
  out: EquatorialBasis = { node: new Vector3(), pole: new Vector3(), third: new Vector3() },
): EquatorialBasis {
  return basisFrom(elements.poleRa, elements.poleDec, out);
}

/**
 * Базис для движения спутников планеты, в координатах сцены.
 *
 * Таблица JPL «Planetary Satellite Mean Elements» (ssd.jpl.nasa.gov/sats/elem)
 * относит элементы орбит крупных спутников Урана к его экватору: строки ядра
 * URA182 помечены frame=equatorial. Опорная плоскость при этом отсчитана от
 * правостороннего полюса - RA 77.3°, Dec +15.2°, антипода полюса МАС
 * (257.3°, -15.2°): у внутренних спутников того же ядра в столбцах наклонной
 * опоры стоит ровно эта пара, а Tilt - 180°. У Плутона, наоборот, опорный
 * полюс тот же, что в таблице вращения: RA 133.0°, Dec -6.4°, он
 * правосторонний и по правилу буравчика, и в элементах спутников.
 *
 * Физическая ось вращения планеты, направленная по правилу буравчика, у
 * обратных вращателей - планет с отрицательной скоростью вращения МАС -
 * противоположна их полюсу МАС. Поэтому для таких планет базис орбит берётся
 * от антипода полюса: иначе спутники обращаются против собственного вращения
 * планеты (#176, шаг B). Знак обращения при этом становится отрицательным
 * относительно полюса МАС сам собой, без правки самих элементов.
 *
 * У планет с положительной скоростью базис совпадает с `equatorialBasis`.
 */
export function satelliteOrbitBasis(
  elements: RotationElements,
  out: EquatorialBasis = { node: new Vector3(), pole: new Vector3(), third: new Vector3() },
): EquatorialBasis {
  const retrograde = elements.rotationRate < 0;
  return basisFrom(
    elements.poleRa + (retrograde ? 180 : 0),
    retrograde ? -elements.poleDec : elements.poleDec,
    out,
  );
}

/** Базис экваториальной системы от полюса с экваториальными координатами (alpha, delta). */
function basisFrom(
  alphaDeg: number,
  deltaDeg: number,
  out: EquatorialBasis,
): EquatorialBasis {
  const alpha = alphaDeg * DEG;
  const delta = deltaDeg * DEG;

  poleEquatorial.set(
    Math.cos(delta) * Math.cos(alpha),
    Math.cos(delta) * Math.sin(alpha),
    Math.sin(delta),
  );
  nodeEquatorial.set(-Math.sin(alpha), Math.cos(alpha), 0);

  equatorialToWorld(poleEquatorial, out.pole).normalize();
  equatorialToWorld(nodeEquatorial, out.node).normalize();
  out.third.crossVectors(out.pole, out.node).normalize();

  return out;
}

/**
 * Экваториальные координаты ICRF → координаты сцены.
 *
 * Сначала поворот на наклон эклиптики, затем перестановка осей под
 * соглашение three.js (ось Y вверх): эклиптический (x, y, z) переходит в
 * (x, z, −y), что сохраняет правую тройку.
 */
function equatorialToWorld(equatorial: Vector3, out: Vector3): Vector3 {
  const cosE = Math.cos(OBLIQUITY_J2000);
  const sinE = Math.sin(OBLIQUITY_J2000);

  const xEcliptic = equatorial.x;
  const yEcliptic = equatorial.y * cosE + equatorial.z * sinE;
  const zEcliptic = -equatorial.y * sinE + equatorial.z * cosE;

  return out.set(xEcliptic, zEcliptic, -yEcliptic);
}

/**
 * Наклон оси вращения в градусах.
 *
 * Отсчитывается от нормали к плоскости орбиты тела, а не от эклиптики: именно
 * так определены справочные величины - 23.4° у Земли, 26.7° у Сатурна, 98° у
 * лежащего на боку Урана. Разница набегает на наклонение орбиты и у Сатурна
 * составляет полтора градуса, то есть больше, чем точность, с которой это
 * число вообще имеет смысл показывать.
 *
 * Без элементов орбиты (у Солнца их нет) остаётся отсчёт от эклиптики.
 */
export function axialTilt(elements: RotationElements, orbit?: OrbitalElements): number {
  if (!orbit) {
    // Ось Y сцены - северный полюс эклиптики.
    return tiltFrom(elements, referenceAxis.set(0, 1, 0));
  }

  const normal = orbitNormal(orbit);
  // Тот же переход в координаты сцены, что и для полюса: (x, y, z) → (x, z, −y).
  return tiltFrom(elements, referenceAxis.set(normal.x, normal.z, -normal.y).normalize());
}

/**
 * Наклон оси вращения к заданному направлению сцены, градусы.
 *
 * Отсчитывается от оси вращения по правилу буравчика, а не от северного
 * полюса МАС: у обратных вращателей это противоположные направления. Отсюда
 * и берутся справочные 177° у Венеры и 98° у Урана - они больше прямого угла
 * ровно потому, что тела вращаются «не в ту сторону».
 *
 * Ось берётся справочная, на эпоху J2000. У тела с кассиниевой прецессией от
 * этого наклон не меняется: он и есть тот постоянный угол, под которым ось
 * бежит конусом, - 1.54° у Луны.
 *
 * @param reference единичный вектор в координатах сцены, например нормаль к
 *   орбите спутника вокруг его планеты
 */
export function tiltFrom(elements: RotationElements, reference: Vector3): number {
  spinAt(elements, 0);
  equatorialToWorld(poleEquatorial, poleWorld).normalize();
  if (elements.rotationRate < 0) poleWorld.negate();

  return Math.acos(clampUnit(poleWorld.dot(reference))) / DEG;
}

/**
 * Направление оси в экваториальных координатах на заданный момент от J2000.
 *
 * Тело без прецессии держит ось там, где её поставили справочные прямое
 * восхождение и склонение. Тело с кассиниевой прецессией держит наклон к
 * эклиптике, а не точку на небесной сфере: ось описывает вокруг нормали
 * эклиптики конус, и её узел бежит вслед за узлом орбиты. У Луны оборот
 * занимает 18.6 года, и постоянный полюс - это всего одна точка того конуса,
 * где ось была в эпоху J2000; через четыре с половиной года она на диаметр
 * конуса, на 3.1°, по другую его сторону.
 */
function spinAt(elements: RotationElements, days: number): void {
  const { cassini } = elements;
  if (!cassini) {
    const alpha = elements.poleRa * DEG;
    const delta = elements.poleDec * DEG;
    poleEquatorial.set(
      Math.cos(delta) * Math.cos(alpha),
      Math.cos(delta) * Math.sin(alpha),
      Math.sin(delta),
    );
    return;
  }

  // Ось, отклонённая от нормали эклиптики на tiltDeg в сторону узла.
  const tilt = cassini.tiltDeg * DEG;
  const node = (cassini.nodeDeg + cassini.nodeRate * days) * DEG;
  poleEcliptic.set(
    -Math.sin(tilt) * Math.sin(node),
    Math.sin(tilt) * Math.cos(node),
    Math.cos(tilt),
  );
  equatorialFromEcliptic(poleEcliptic, poleEquatorial);
}

/**
 * Долгота нулевого меридиана, радианы.
 *
 * У тела с кассиниевой прецессией к равномерному вращению добавляется главный
 * член либрации: из-за вытянутости орбиты Луна то убегает вперёд, то отстаёт,
 * и ближняя к Земле точка смещается с меридиана на 3.6°. Аргумент у него тот
 * же, что у узла.
 */
function meridianAt(elements: RotationElements, days: number): number {
  const { cassini, primeMeridian, rotationRate } = elements;
  const w = primeMeridian + rotationRate * days;
  if (!cassini) return w * DEG;
  const node = (cassini.nodeDeg + cassini.nodeRate * days) * DEG;
  return (w + cassini.wLibrationDeg * Math.sin(node)) * DEG;
}

/** Эклиптические координаты J2000 → экваториальные ICRF (поворот на наклон эклиптики). */
function equatorialFromEcliptic(ecliptic: Vector3, out: Vector3): Vector3 {
  const cosE = Math.cos(OBLIQUITY_J2000);
  const sinE = Math.sin(OBLIQUITY_J2000);

  return out.set(
    ecliptic.x,
    ecliptic.y * cosE - ecliptic.z * sinE,
    ecliptic.y * sinE + ecliptic.z * cosE,
  );
}

function clampUnit(value: number): number {
  return value < -1 ? -1 : value > 1 ? 1 : value;
}
