import { Vector3 } from 'three';

import { AU, DEG, OBLIQUITY_J2000, RAD, SUN_RADIUS } from '../core/units';
import { MOON, MOONS, MOON_MASS_FRACTION, SUN, bodyById } from '../data/bodies';
import type { BodyDefinition, RotationElements } from '../data/bodies';
import type { EclipticVector } from './kepler';
import { positionAt } from './kepler';
import { moonPositionAt } from './moon';
import { satelliteOrbitBasis, type EquatorialBasis } from './rotation';
import { orbitNormalInHost, satellitePosition } from './satellite';

/**
 * Поиск астрономических событий по времени.
 *
 * Даты здесь не заданы таблицей и не подобраны руками: положения тел уже
 * считаются точно, а событие - это всего лишь момент, когда некоторая величина
 * достигает предела. Затмение - когда ось тени проходит ближе всего к центру
 * тела; противостояние - когда планета дальше всего от Солнца по небу;
 * пересечение плоскости колец - когда высота наблюдателя над ней меняет знак.
 *
 * Отсюда общий приём: свести событие к скалярной функции времени и найти у неё
 * либо минимум, либо ноль. Всё остальное в этом файле - шесть таких функций и
 * два способа их уточнить.
 *
 * Точность ограничена не поиском, а моделью: элементы JPL дают положения планет
 * с ошибкой в считанные угловые минуты, и в датах это оборачивается минутами.
 * Уточнять момент до минут - значит уточнять ровно до того предела, дальше
 * которого модель уже ничего не утверждает, - см. REFINE_DAYS. Грубее нельзя:
 * по моменту решается фаза затмения, и полчаса ошибки меняют ответ (#295).
 */

/**
 * Ширина интервала после уточнения момента, сут: минута.
 *
 * Модель положений знает даты не точнее минут, и минуты здесь хватает с
 * запасом, а час - нет. Фазу затмения решает сравнение расстояния до оси тени
 * с порогом, и полчаса ошибки уносят тень Луны на ~900-1800 км, а тень Деймоса
 * на ~1200-2400 км: реальное полное или кольцеобразное затмение становится
 * частным в зависимости от того, с какой минуты началось окно поиска (#295).
 * Золотое сечение и дихотомия сходятся логарифмически, поэтому минута вместо
 * часа стоит около десятка лишних вызовов функции на событие.
 */
const REFINE_DAYS = 1 / 1440;

/** Экваториальный радиус Земли, км: по нему решается, попала ли тень. */
const EARTH_RADIUS = 6378.137;

/** Что за событие. */
export type EventKind =
  | 'solar-eclipse'
  | 'lunar-eclipse'
  | 'opposition'
  | 'conjunction'
  | 'transit'
  | 'ring-plane-crossing'
  | 'ring-opening'
  | 'planet-parade'
  | 'satellite-shadow'
  | 'satellite-eclipse';

/**
 * Насколько глубоко зашло затмение.
 *
 * У солнечного «полное» и «кольцеобразное» - не степени одного и того же, а
 * разные исходы: Луна на эллиптической орбите то крупнее солнечного диска, то
 * мельче. У лунного полутеневое затмение глазом почти не отличить от полной
 * Луны, и назвать его просто «затмением» значило бы обмануть.
 */
export type EclipsePhase = 'total' | 'annular' | 'partial' | 'penumbral';

export interface AstronomicalEvent {
  kind: EventKind;
  /** Момент наибольшей фазы события, юлианская дата. */
  jd: number;
  /** Тела-участники: у затмения - заслоняющее и затмеваемое. */
  bodies: string[];
  /** Только у затмений. */
  phase?: EclipsePhase;
  /**
   * Мера события в единицах, своих для каждого рода: угловое расстояние в
   * градусах у сближений, доля радиуса Земли у затмений, градусы раскрытия у
   * колец. Она же отличает полное затмение от частного и великое
   * противостояние от рядового.
   */
  value: number;
}

/* ── Векторы ──────────────────────────────────────────────────────────────── */

type Vec = EclipticVector;

const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y + a.z * b.z;
const length = (a: Vec): number => Math.sqrt(dot(a, a));

/** Угол между направлениями, град. */
function angle(a: Vec, b: Vec): number {
  const denominator = length(a) * length(b);
  if (denominator === 0) return 0;
  return Math.acos(Math.min(1, Math.max(-1, dot(a, b) / denominator))) * RAD;
}

/**
 * Гелиоцентрическое положение тела в эклиптических координатах J2000, км.
 *
 * Земля и Луна считаются так же, как в сцене: кеплеровы элементы описывают
 * барицентр системы, а Земля смещена от него примерно на 4700 км. Пренебречь
 * этим нельзя - от той же «качки» зависит, куда именно ляжет лунная тень.
 */
export function heliocentric(id: string, jd: number): Vec {
  if (id === SUN.id) return { x: 0, y: 0, z: 0 };

  if (id === 'earth' || id === MOON.id) {
    const system = earthSystemAt(jd);
    // Копия: кеш общий, а вызывающий волен менять полученный вектор.
    return { ...(id === 'earth' ? system.earth : system.moon) };
  }

  const body = bodyById(id);
  if (body?.satellite && body.parent) return satelliteHeliocentric(body, jd);

  const orbit = body?.orbit;
  if (!orbit) return { x: 0, y: 0, z: 0 };
  return scaled(positionAt(orbit, jd), AU);
}

/**
 * Спутник планеты: её положение плюс его положение в экваториальной системе
 * планеты. Тот же расчёт, что в сцене (`SolarSystem.update`), и иначе нельзя:
 * событие, найденное по другой модели, в сцене могло бы не случиться.
 */
function satelliteHeliocentric(body: BodyDefinition, jd: number): Vec {
  const host = heliocentric(body.parent!, jd);
  const basis = hostBasis(body.parent!);
  const p = satellitePosition(body.satellite!, jd, scratchSatellite);

  // Базис планеты задан в осях сцены (x, z, −y эклиптики); обратно в
  // эклиптику: x = x, y = −z, z = y.
  const x = basis.node.x * p.x + basis.third.x * p.y + basis.pole.x * p.z;
  const y = basis.node.y * p.x + basis.third.y * p.y + basis.pole.y * p.z;
  const z = basis.node.z * p.x + basis.third.z * p.y + basis.pole.z * p.z;
  return { x: host.x + x, y: host.y - z, z: host.z + y };
}

const scratchSatellite = new Vector3();

/** Экваториальный базис планеты не зависит от времени: считается раз на планету. */
const hostBases = new Map<string, EquatorialBasis>();

function hostBasis(id: string): EquatorialBasis {
  let basis = hostBases.get(id);
  if (!basis) {
    basis = satelliteOrbitBasis(bodyById(id)!.rotation);
    hostBases.set(id, basis);
  }
  return basis;
}

interface EarthSystem {
  earth: Vec;
  moon: Vec;
}

/**
 * Земля и Луна по моментам, пока идёт один поиск событий (см. findEvents).
 *
 * Ряд Луны - самое дорогое во всём поиске, а нужен он почти каждой функции, и
 * не по разу: геоцентрическое положение берёт и тело, и Землю, тень - Солнце,
 * Луну и Землю, парад - пять планет относительно Земли. К тому же каждый род
 * событий проходит свою сетку моментов от одного начала, и сетки совпадают:
 * узлы суточной - каждый четвёртый узел сетки затмений. Без кеша ряд на один
 * и тот же момент считался десятки раз.
 *
 * Кеш живёт только внутри поиска: вне его моменты не повторяются, и копить
 * их было бы некуда девать.
 */
let earthSystems: Map<number, EarthSystem> | null = null;

function earthSystemAt(jd: number): EarthSystem {
  const known = earthSystems?.get(jd);
  if (known) return known;

  const earthOrbit = bodyById('earth')?.orbit;
  if (!earthOrbit) return { earth: { x: 0, y: 0, z: 0 }, moon: { x: 0, y: 0, z: 0 } };

  const barycentre = scaled(positionAt(earthOrbit, jd), AU);
  const toMoon = moonPositionAt(jd);
  const earth = {
    x: barycentre.x - toMoon.x * MOON_MASS_FRACTION,
    y: barycentre.y - toMoon.y * MOON_MASS_FRACTION,
    z: barycentre.z - toMoon.z * MOON_MASS_FRACTION,
  };
  const system = { earth, moon: { x: earth.x + toMoon.x, y: earth.y + toMoon.y, z: earth.z + toMoon.z } };
  earthSystems?.set(jd, system);
  return system;
}

function scaled(v: Vec, k: number): Vec {
  return { x: v.x * k, y: v.y * k, z: v.z * k };
}

/** Положение тела относительно Земли, км. */
function geocentric(id: string, jd: number): Vec {
  return sub(heliocentric(id, jd), heliocentric('earth', jd));
}

/* ── Поиск ────────────────────────────────────────────────────────────────── */

/**
 * Моменты минимумов функции на отрезке.
 *
 * Сначала грубый перебор с шагом step: минимум виден по тройке соседних узлов,
 * где средний ниже обоих краёв. Затем тройка ужимается золотым сечением до
 * tolerance - по умолчанию до REFINE_DAYS.
 *
 * Шаг обязан быть меньше половины времени, за которое величина успевает
 * опуститься и подняться: при большем шаге минимум проскочит между узлами и
 * событие потеряется целиком. Это единственное место, где ошибка в параметре
 * не даёт неверного ответа, а даёт молчание, - потому шаги подобраны с запасом.
 *
 * Перебор заходит на шаг за оба края отрезка. Иначе средним узлом первой тройки
 * был бы `from + step`, и минимум в первом полушаге после `from` тройкой не
 * ловился бы: значение в `from + step` уже выше, чем в `from`. У затмения с
 * шагом в шесть часов это три часа слепоты, у противостояния - полсуток, а
 * список событий ищет ровно от даты сцены: человек, открывший сайт за пару
 * часов до затмения, его в списке не находил. То же у правого края, и там шаг
 * от начала почти никогда не укладывается в отрезок целиком: средней узлом
 * последней тройки обязан быть первый узел за `to`, иначе минимум последнего
 * неполного шага терялся (#232). Найденное за краями отрезка не выдаётся - о нём
 * не спрашивали.
 */
export function findMinima(
  f: (jd: number) => number,
  from: number,
  to: number,
  step: number,
  tolerance = REFINE_DAYS,
): number[] {
  const found: number[] = [];
  let left = f(from - step);
  let middle = f(from);

  for (let jd = from; jd <= to + step; jd += step) {
    const right = f(jd + step);
    if (middle < left && middle <= right) {
      const minimum = refineMinimum(f, jd - step, jd + step, tolerance);
      if (minimum >= from && minimum <= to) found.push(minimum);
    }
    left = middle;
    middle = right;
  }

  return found;
}

/**
 * Золотое сечение: отрезок ужимается до tolerance вокруг минимума.
 *
 * Возвращается лучшая из замеренных в ходе сужения точек, а не середина
 * последнего отрезка. У непрерывной функции они отличаются не больше чем на
 * tolerance, но у функции с разрывом - качественно: отсечка видимости по
 * элонгации подбрасывает значение вверх за минуту, отрезок стекается к этому
 * краю и его середина с шансом около половины попадает на худшую сторону
 * обрыва, где значения нет вовсе. Такое уточнение то находило событие, то
 * теряло его - в зависимости от того, с какой минуты началось окно (#294).
 */
function refineMinimum(
  f: (jd: number) => number,
  from: number,
  to: number,
  tolerance: number,
): number {
  const ratio = (Math.sqrt(5) - 1) / 2;
  let a = from;
  let b = to;
  let c = b - (b - a) * ratio;
  let d = a + (b - a) * ratio;
  let fc = f(c);
  let fd = f(d);
  let best = fc <= fd ? c : d;
  let bestValue = Math.min(fc, fd);

  while (b - a > tolerance) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - (b - a) * ratio;
      fc = f(c);
      if (fc < bestValue) {
        best = c;
        bestValue = fc;
      }
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + (b - a) * ratio;
      fd = f(d);
      if (fd < bestValue) {
        best = d;
        bestValue = fd;
      }
    }
  }

  return best;
}

/**
 * Узлы грубого перебора: сетка `from + k*step` внутри отрезка и по одному замеру
 * за каждым из его краёв.
 *
 * Замер левее `from` нужен, чтобы отличить корень ровно в `from` от касания нуля
 * в этой точке: без знака слева эти два случая неотличимы. Правее `to` - чтобы
 * смена знака в последнем неполном шаге не потерялась: узел сетки почти никогда
 * не приходится на `to`, и раньше функция в самой правой границе не вычислялась
 * вовсе (#232). За краями ищется только знак; найденное за краем не выдаётся.
 */
function samplePoints(from: number, to: number, step: number): number[] {
  const points: number[] = [];

  for (let jd = from - step; jd <= to; jd += step) points.push(jd);
  if (points[points.length - 1]! < to) points.push(to);
  points.push(to + step);

  return points;
}

/**
 * Моменты, где функция меняет знак. Дихотомия: половина отрезка, в которой
 * знаки на концах разные, содержит ноль - и так до REFINE_DAYS.
 *
 * Ноль ровно в узле - не пропуск, а корень, и выдаётся он один раз своим же
 * моментом. Чтобы при этом касание нуля не стало ложным пересечением, узлу с
 * нулевым значением знак не приписывается: перебор ждёт первый ненулевой замер
 * справа и сравнивает его со знаком левее всего ряда нулей. Ряд нулей задаёт
 * целую область решения, и моментом считается его начало.
 */
export function findRoots(
  f: (jd: number) => number,
  from: number,
  to: number,
  step: number,
): number[] {
  const found: number[] = [];
  const points = samplePoints(from, to, step);

  let previousAt = points[0]!;
  let previous = f(previousAt);
  let previousSign = Math.sign(previous);
  let zeroAt = previous === 0 ? previousAt : null;

  for (const jd of points.slice(1)) {
    const current = f(jd);

    if (current === 0) {
      // Первый узел ряда нулей. Решение отложено: знак справа скажет, было ли
      // это пересечение или касание.
      zeroAt ??= jd;
      continue;
    }

    const sign = Math.sign(current);
    if (previousSign !== 0 && sign !== previousSign) {
      // В узле функция уже обратилась в ноль - дихотомии там делать нечего.
      const root = zeroAt ?? bisect(f, previousAt, jd, previous);
      if (root >= from && root <= to) found.push(root);
    }

    zeroAt = null;
    previousAt = jd;
    previous = current;
    previousSign = sign;
  }

  return found;
}

function bisect(f: (jd: number) => number, from: number, to: number, fromValue: number): number {
  let a = from;
  let b = to;
  let fa = fromValue;

  while (b - a > REFINE_DAYS) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else {
      b = m;
    }
  }

  return (a + b) / 2;
}

/* ── Затмения ─────────────────────────────────────────────────────────────── */

/**
 * Расстояние от центра тела до оси тени, км.
 *
 * Ось - прямая от Солнца через заслоняющее тело. Наименьшее её расстояние до
 * центра цели и есть мера затмения. Если оно меньше радиуса цели, на её
 * поверхности есть точка, где центры дисков совпадают.
 */
function shadowAxisDistance(caster: string, target: string, jd: number): number {
  return shadowAxisProjection(heliocentric(caster, jd), heliocentric(target, jd))?.distance ?? Infinity;
}

/** Проекция центра планеты на ось тени. Начало отсчёта вдоль оси — спутник. */
function shadowAxisProjection(caster: Vec, center: Vec) {
  const sunDistance = length(caster);
  if (sunDistance === 0) return null;

  const direction = scaled(caster, 1 / sunDistance);
  const offset = sub(center, caster);
  const along = dot(offset, direction);

  // Цель перед заслоняющим телом, а не за ним: тени на ней быть не может.
  if (along <= 0) return null;

  const perpendicular = sub(offset, scaled(direction, along));
  return { direction, along, sunDistance, distance: length(perpendicular) };
}

/**
 * Радиусы тени и полутени заслоняющего тела на расстоянии цели, км.
 *
 * Тень - конус, сходящийся за телом: его сечение сужается тем быстрее, чем
 * Солнце больше. Полутень - конус расходящийся: там Солнце закрыто лишь
 * частью. Оба радиуса нужны, чтобы отличить полное затмение от частного, не
 * подставляя порог наугад.
 *
 * @param along расстояние вдоль оси от заслоняющего тела до цели, км
 * @param sunDistance расстояние от Солнца до заслоняющего тела, км
 * @param casterRadius радиус заслоняющего тела, км
 */
function shadowRadii(
  along: number,
  sunDistance: number,
  casterRadius: number,
): { umbra: number; penumbra: number } {
  return {
    umbra: casterRadius - (along * (SUN_RADIUS - casterRadius)) / sunDistance,
    penumbra: casterRadius + (along * (SUN_RADIUS + casterRadius)) / sunDistance,
  };
}

/** Геометрия затмения в момент наибольшей фазы. */
function eclipseGeometry(caster: string, target: string, jd: number) {
  const casterPosition = heliocentric(caster, jd);
  const targetPosition = heliocentric(target, jd);
  const sunDistance = length(casterPosition);
  const offset = sub(targetPosition, casterPosition);
  const along = sunDistance === 0 ? 0 : dot(offset, scaled(casterPosition, 1 / sunDistance));

  const casterRadius = bodyById(caster)?.radius ?? 0;
  const targetRadius = bodyById(target)?.radius ?? 0;

  return {
    distance: shadowAxisDistance(caster, target, jd),
    targetRadius,
    ...shadowRadii(along, sunDistance, casterRadius),
  };
}

/**
 * Солнечные затмения: Луна закрывает Солнце Земле.
 *
 * Затмение есть, пока полутень задевает Землю: ось тени проходит ближе, чем
 * сумма радиуса Земли и радиуса полутени на её расстоянии - около 9 900 км,
 * или 1.55 земного радиуса. То самое число, что стоит в таблицах пределом
 * частного затмения, и здесь оно не задано, а получилось.
 *
 * Шаг перебора - четверть суток: тень Луны пробегает Землю за несколько часов,
 * и более крупный шаг перескочил бы через минимум.
 */
export function solarEclipses(from: number, to: number): AstronomicalEvent[] {
  const distance = (jd: number) => shadowAxisDistance(MOON.id, 'earth', jd);

  return findMinima(distance, from, to, 0.25)
    .map((jd) => ({ jd, g: eclipseGeometry(MOON.id, 'earth', jd) }))
    .filter(({ g }) => g.distance < g.targetRadius + g.penumbra)
    .map(({ jd, g }) => ({
      kind: 'solar-eclipse' as const,
      jd,
      bodies: [MOON.id, 'earth'],
      // Гамма: расстояние оси тени от центра Земли в её радиусах. Меньше
      // единицы - ось попала в диск, затмение центральное.
      value: g.distance / g.targetRadius,
      phase: solarPhase(jd, g.distance, g.targetRadius),
    }));
}

/**
 * Первое пересечение оси тени со сферой за спутником. Все координаты
 * гелиоцентрические, в километрах. Для фазы нужен радиус планеты, для
 * камеры на той же оси к нему прибавляется высота наблюдения.
 */
export function shadowAxisSurfacePoint(caster: Vec, center: Vec, radius: number): Vec | null {
  const projection = shadowAxisProjection(caster, center);
  if (!projection || projection.distance > radius) return null;
  const { direction, along, sunDistance, distance } = projection;

  // Отсчитываем от спутника, чтобы у края диска не вычитать друг из друга
  // квадраты почти равных расстояний до Солнца. Ближний конец хорды освещён.
  const halfChord = Math.sqrt(radius * radius - distance * distance);
  if (along < halfChord) return null;
  return scaled(direction, sunDistance + along - halfChord);
}

/**
 * Полное затмение или кольцеобразное, решается одним сравнением: видимый
 * радиус Луны больше солнечного или меньше. У Луны на эллиптической орбите
 * бывает и так и так, и в этом вся разница между двумя родами затмений.
 *
 * Наблюдатель на дневной стороне ближе к Луне, чем центр Земли. Для затмения
 * 14 ноября 2031 года этого хватает, чтобы Луна закрыла Солнце (#260).
 * Если фаза меняется вдоль полосы, берём её под осью в момент максимума.
 */
function solarPhase(jd: number, distance: number, earthRadius: number): EclipsePhase {
  if (distance >= earthRadius) return 'partial';

  const moon = heliocentric(MOON.id, jd);
  const observer = shadowAxisSurfacePoint(moon, heliocentric('earth', jd), earthRadius);
  if (!observer) return 'partial';

  const moonAngular = MOON.radius / length(sub(moon, observer));
  const sunAngular = SUN_RADIUS / length(observer);

  return moonAngular >= sunAngular ? 'total' : 'annular';
}

/**
 * Лунные затмения: Земля закрывает Солнце Луне.
 *
 * Полное - Луна целиком внутри земной тени; частное - задела её краем;
 * полутеневое - в тень не вошла вовсе, и потемнение едва заметно глазом.
 */
export function lunarEclipses(from: number, to: number): AstronomicalEvent[] {
  const distance = (jd: number) => shadowAxisDistance('earth', MOON.id, jd);

  return findMinima(distance, from, to, 0.25)
    .map((jd) => ({ jd, g: eclipseGeometry('earth', MOON.id, jd) }))
    .filter(({ g }) => g.distance < g.penumbra + g.targetRadius)
    .map(({ jd, g }) => ({
      kind: 'lunar-eclipse' as const,
      jd,
      bodies: ['earth', MOON.id],
      value: g.distance / EARTH_RADIUS,
      phase:
        g.distance < g.umbra - g.targetRadius
          ? ('total' as const)
          : g.distance < g.umbra + g.targetRadius
            ? ('partial' as const)
            : ('penumbral' as const),
    }));
}

/* ── Затмения у других планет ─────────────────────────────────────────────── */

/*
 * Те же два рода, что у Земли, только с другими участниками. Тень спутника на
 * планете - солнечное затмение для того, кто стоит под ней на облаках
 * Юпитера или на песке Марса. Спутник в тени планеты - его лунное затмение.
 *
 * Момент здесь геометрический: тот, когда тень в самом деле лежит на
 * облаках. Справочники дают время для земного наблюдателя, и оно позже на
 * время пути света от планеты до Земли - у Юпитера это 35-50 минут. Сцена
 * показывает события там, где они происходят, а не их запоздалое отражение,
 * поэтому и список считает их так же.
 */

/** Спутники, у которых есть свои элементы орбиты: Луна считается отдельно. */
export const SATELLITE_IDS: readonly string[] = MOONS.filter((m) => m.satellite && m.parent).map(
  (m) => m.id,
);

/**
 * Шаг перебора для спутника, сут: восьмая часть его периода.
 *
 * Расстояние до оси тени опускается и поднимается раз за оборот, и минимум
 * занимает примерно половину периода: на другой половине цель перед
 * заслоняющим телом, и тени нет вовсе. Восьмая часть оставляет на минимум
 * четыре узла - с запасом против проскока, о котором предупреждает findMinima.
 */
function satelliteStep(id: string): number {
  return (bodyById(id)?.satellite?.period ?? 1) / 8;
}

/**
 * Ширина интервала после уточнения спутникового события, сут.
 *
 * Не шире общей минуты и не шире 1/128 периода. У всех теперешних спутников
 * первое оказывается меньше: Фобос, самый быстрый, проходит 1/128 орбиты за
 * 3,6 минуты. Но именно Фобос показал, почему интервал вообще здесь ограничен:
 * за час он проходит около 13% орбиты, и ошибка в несколько минут выводит ось
 * тени за край диска Марса с учётом полутени, и фильтр отбрасывает затмение
 * (#259). Формула не даст уточнить грубым быстрый спутник, если он появится.
 */
function satelliteRefineDays(id: string): number {
  return Math.min(REFINE_DAYS, (bodyById(id)?.satellite?.period ?? 1) / 128);
}

/** Родитель спутника: на него падает тень и он её отбрасывает. */
function hostOf(id: string): string {
  return bodyById(id)?.parent ?? '';
}

/**
 * Тень спутника на планете: все случаи на отрезке.
 *
 * Полное - тень спутника дотягивается до облаков, как у Ио, Европы,
 * Ганимеда и Титана. Кольцеобразное - тень сходится раньше, и с планеты
 * спутник виден на фоне Солнца кружком мельче его диска: так у Фобоса и
 * Деймоса. Частное - мимо прошла и тень, и её продолжение, задела только
 * полутень.
 */
export function satelliteShadows(id: string, from: number, to: number): AstronomicalEvent[] {
  const host = hostOf(id);
  const distance = (jd: number) => shadowAxisDistance(id, host, jd);

  return findMinima(distance, from, to, satelliteStep(id), satelliteRefineDays(id))
    .map((jd) => ({ jd, g: eclipseGeometry(id, host, jd) }))
    .filter(({ g }) => g.distance < g.targetRadius + g.penumbra)
    .map(({ jd, g }) => ({
      kind: 'satellite-shadow' as const,
      jd,
      bodies: [id, host],
      value: g.distance / g.targetRadius,
      phase:
        g.distance >= g.targetRadius
          ? ('partial' as const)
          : g.umbra > 0
            ? ('total' as const)
            : ('annular' as const),
    }));
}

/**
 * Спутник в тени планеты: все случаи на отрезке. Фазы те же, что у лунного
 * затмения, и мера та же - расстояние до оси тени в радиусах планеты.
 */
export function satelliteEclipses(id: string, from: number, to: number): AstronomicalEvent[] {
  const host = hostOf(id);
  const distance = (jd: number) => shadowAxisDistance(host, id, jd);
  const hostRadius = bodyById(host)?.radius ?? 1;

  return findMinima(distance, from, to, satelliteStep(id), satelliteRefineDays(id))
    .map((jd) => ({ jd, g: eclipseGeometry(host, id, jd) }))
    .filter(({ g }) => g.distance < g.penumbra + g.targetRadius)
    .map(({ jd, g }) => ({
      kind: 'satellite-eclipse' as const,
      jd,
      bodies: [host, id],
      value: g.distance / hostRadius,
      phase:
        g.distance < g.umbra - g.targetRadius
          ? ('total' as const)
          : g.distance < g.umbra + g.targetRadius
            ? ('partial' as const)
            : ('penumbral' as const),
    }));
}

/**
 * Может ли на этом отрезке случиться хоть одно затмение у спутника.
 *
 * Тень спутника задевает планету, только когда Солнце стоит почти в
 * плоскости его орбиты: иначе тень проходит выше или ниже. Расстояние от
 * центра цели до оси тени не меньше `r · sin β`, где r - расстояние спутника
 * от планеты, а β - высота Солнца над плоскостью орбиты. У Титана и спутников
 * Урана β месяцами и годами держится выше предела, и перебирать эти годы
 * оборот за оборотом - самое дорогое во всём поиске при пустом ответе.
 *
 * Отсев должен быть только с запасом: лишний перебор стоит миллисекунды, а
 * потерянное затмение - неверный ответ. Поэтому β берётся в середине отрезка
 * за вычетом того, на сколько Солнце успевает сместиться за половину отрезка
 * (с двукратным запасом на эксцентриситет орбиты планеты), а досягаемость
 * тени - с полутенью и с поправкой на то, что ось тени идёт от Солнца не
 * параллельно направлению на планету.
 */
export function inSeason(id: string, from: number, to: number): boolean {
  const body = bodyById(id);
  const host = body?.parent ? bodyById(body.parent) : undefined;
  if (!body?.satellite || !host?.orbit) return true;

  const elements = body.satellite;
  const middle = (from + to) / 2;
  const toHost = heliocentric(host.id, middle);
  const sunDistance = length(toHost);

  const n = orbitNormalInHost(elements, scratchSatellite);
  const basis = hostBasis(host.id);
  // Нормаль из экваториальной системы планеты в оси сцены, оттуда в эклиптику.
  const sx = basis.node.x * n.x + basis.third.x * n.y + basis.pole.x * n.z;
  const sy = basis.node.y * n.x + basis.third.y * n.y + basis.pole.y * n.z;
  const sz = basis.node.z * n.x + basis.third.z * n.y + basis.pole.z * n.z;
  const normal = { x: sx, y: -sz, z: sy };
  const sinBeta = Math.abs(dot(normal, toHost)) / (length(normal) * sunDistance);

  const yearDays = 365.25 * host.orbit.a ** 1.5;
  // Средняя угловая скорость планеты - 2π за год; у перигелия Плутона она в
  // 1.7 раза выше, отсюда запас вдвое. Сдвиг за половину отрезка.
  const halfSpan = (to - from) / 2;
  const drift = Math.min(Math.PI / 2, (2 * 2 * Math.PI * halfSpan) / yearDays);
  const lowest = Math.max(0, sinBeta - Math.sin(drift));

  const r = elements.a * (1 + elements.e);
  const reach =
    host.radius +
    body.radius +
    (r * (SUN_RADIUS + host.radius)) / (sunDistance - r) +
    (r * r) / sunDistance;

  return elements.a * (1 - elements.e) * lowest < reach;
}

/**
 * Запас на стык кусков перебора, сут: удвоенная ширина интервала уточнения.
 *
 * Момент минимума после уточнения известен с ошибкой не больше половины
 * ширины интервала, то есть не тоньше REFINE_DAYS / 2.
 */
const CHUNK_SEAM_DAYS = 2 * REFINE_DAYS;

/**
 * Одно и то же событие или два соседних: тот же род, те же тела и момент в
 * пределах запаса на стык. События одного спутника и рода разделены часами,
 * поэтому такая мера склеивает только двойной счёт одного минимума.
 */
function isSameEvent(a: AstronomicalEvent, b: AstronomicalEvent): boolean {
  return (
    a.kind === b.kind &&
    a.bodies.join(' ') === b.bodies.join(' ') &&
    Math.abs(a.jd - b.jd) < CHUNK_SEAM_DAYS
  );
}

/**
 * Ближайшие события на COVER_DAYS вперёд: перебор кусками до первой находки,
 * и от неё ещё столько кусков, чтобы набралось COVER_DAYS.
 *
 * Ио проходит тенью по Юпитеру каждые 42 часа, и за пять лет таких событий
 * тысяча. Список из тысячи строк про Ио не сообщает ничего сверх первой,
 * поэтому список показывает от каждого спутника одно, ближайшее ещё не
 * прошедшее (см. visibleRows в data/events.ts). Отдаётся же запас: на сутках
 * в секунду ближайшая тень Ио становится прошлым через пару секунд, и без
 * запаса поиск пришлось бы повторять непрерывно. Запас - два месяца, а не
 * месяц: у Каллисто в месяце одно-два затмения, и месячного куска хватало
 * лишь на две недели.
 *
 * Куски вне сезона (см. inSeason) пропускаются, не перебираясь: у спутников
 * Урана сезон затмений бывает раз в 42 года, и пустой ответ для них -
 * правильный, но получить его можно и без пяти лет перебора.
 *
 * Каждый кусок ищется с запасом за оба края, а результат дедуплицируется.
 * Куски независимы, и 30 суток не делятся на шаг перебора спутника: у
 * соседних кусков разная фаза сетки, и у уточнённого момента ошибка до
 * REFINE_DAYS / 2. Тень ровно на границе первый кусок относит за правый край,
 * второй - за левый, и её нет ни там ни там; если же обе оценки попадают в
 * свои отрезки, одна тень стоит в списке дважды (#295). С запасом такое
 * событие находится в обоих кусках и остаётся один раз; за края отрезка
 * ничего не отдаётся - о нём не спрашивали.
 */
export function nearestChunk(
  search: (from: number, to: number) => AstronomicalEvent[],
  from: number,
  to: number,
  worth: (from: number, to: number) => boolean = () => true,
  chunk = SEASON_CHUNK_DAYS,
): AstronomicalEvent[] {
  const found: AstronomicalEvent[] = [];
  let until = to;
  for (let start = from; start < until; start += chunk) {
    const end = Math.min(until, start + chunk);
    if (!worth(start, end)) continue;
    const events = search(start - CHUNK_SEAM_DAYS, end + CHUNK_SEAM_DAYS).filter(
      (event) => event.jd >= from && event.jd <= to,
    );
    if (events.length > 0 && found.length === 0) until = Math.min(to, start + COVER_DAYS);
    for (const event of events) {
      if (!found.some((kept) => isSameEvent(kept, event))) found.push(event);
    }
  }
  // Кусок может найти то, что на минуту раньше находки предыдущего, поэтому
  // список сортируется: вызывающий код считает его упорядоченным по времени.
  return found.sort((a, b) => a.jd - b.jd);
}

/** На сколько вперёд от первой находки собираются события спутника, сут. */
export const COVER_DAYS = 60;

/** Кусок перебора спутниковых затмений, сут. */
export const SEASON_CHUNK_DAYS = 30;

/* ── Противостояния, соединения, транзиты ─────────────────────────────────── */

/**
 * Противостояния планеты: она в точности напротив Солнца, если смотреть с
 * Земли. Направление «от Солнца» с Земли - это и есть гелиоцентрическое
 * направление на саму Землю, поэтому мерить угол больше не с чем.
 *
 * Величина события - расстояние до планеты в а.е.: у Марса именно оно и делает
 * противостояние великим, потому что оно приходится на его перигелий.
 */
export function oppositions(id: string, from: number, to: number): AstronomicalEvent[] {
  const elongation = (jd: number) =>
    angle(geocentric(id, jd), heliocentric('earth', jd));

  return findMinima(elongation, from, to, 1).map((jd) => ({
    kind: 'opposition' as const,
    jd,
    bodies: [id],
    value: length(geocentric(id, jd)) / AU,
  }));
}

/**
 * Соединения двух тел: они сходятся на небе.
 *
 * Мера - угловое расстояние в градусах. Сближения шире пяти градусов в список
 * не идут: они перестают читаться как событие, а найти их можно почти всегда.
 */
export function conjunctions(
  a: string,
  b: string,
  from: number,
  to: number,
  limitDegrees = 5,
): AstronomicalEvent[] {
  const separation = (jd: number) => angle(geocentric(a, jd), geocentric(b, jd));

  return findMinima(separation, from, to, 0.5)
    .filter((jd) => separation(jd) < limitDegrees)
    .map((jd) => ({
      kind: 'conjunction' as const,
      jd,
      bodies: [a, b],
      value: separation(jd),
    }));
}

/**
 * Прохождения по диску Солнца: Меркурий и Венера проходят между Землёй и
 * Солнцем и видны на нём точкой.
 *
 * От нижнего соединения транзит отличается только тем, что планета попадает в
 * солнечный диск, а не проходит мимо: наклонение орбиты уводит её выше или
 * ниже. Поэтому мерится то же угловое расстояние, а порогом служит видимый
 * радиус Солнца.
 */
export function transits(id: string, from: number, to: number): AstronomicalEvent[] {
  const separation = (jd: number) => angle(geocentric(id, jd), geocentric(SUN.id, jd));

  return findMinima(separation, from, to, 0.25)
    .filter((jd) => {
      // Планета между Землёй и Солнцем, а не за ним.
      const nearer = length(geocentric(id, jd)) < length(geocentric(SUN.id, jd));
      const sunAngularRadius = Math.asin(SUN_RADIUS / length(geocentric(SUN.id, jd))) * RAD;
      return nearer && separation(jd) < sunAngularRadius;
    })
    .map((jd) => ({
      kind: 'transit' as const,
      jd,
      bodies: [id, SUN.id],
      value: separation(jd),
    }));
}

/* ── Кольца Сатурна ───────────────────────────────────────────────────────── */

/**
 * Синус высоты точки над плоскостью колец Сатурна.
 *
 * Плоскость колец совпадает с экватором планеты, значит её нормаль - ось
 * вращения. Знак говорит, с какой стороны наблюдатель: смена знака и есть
 * пересечение плоскости, а модуль - раскрытие колец.
 */
function ringElevationSine(observer: Vec, jd: number): number {
  const saturn = bodyById('saturn');
  if (!saturn) return 0;

  const pole = polarAxis(saturn.rotation);
  const toObserver = sub(observer, heliocentric('saturn', jd));
  const distance = length(toObserver);
  if (distance === 0) return 0;

  return dot(toObserver, pole) / distance;
}

/**
 * Ось вращения тела в эклиптических координатах J2000.
 *
 * `equatorialBasis` из rotation.ts даёт то же самое, но в координатах сцены:
 * там ось y смотрит вверх, и порядок осей другой. Складывать её с векторами
 * этого файла нельзя, а переставлять оси туда и обратно ради одного скалярного
 * произведения - лишний повод перепутать знак. Поворот здесь один, на наклон
 * эклиптики, и он тот же, что в первой половине `equatorialToWorld`.
 */
function polarAxis(rotation: RotationElements): Vec {
  const alpha = rotation.poleRa * DEG;
  const delta = rotation.poleDec * DEG;

  const x = Math.cos(delta) * Math.cos(alpha);
  const y = Math.cos(delta) * Math.sin(alpha);
  const z = Math.sin(delta);

  return {
    x,
    y: y * Math.cos(OBLIQUITY_J2000) + z * Math.sin(OBLIQUITY_J2000),
    z: -y * Math.sin(OBLIQUITY_J2000) + z * Math.cos(OBLIQUITY_J2000),
  };
}

/**
 * Раскрытие колец к точке, град: под каким углом их видно оттуда. Точка
 * гелиоцентрическая, эклиптическая - в тех же координатах, что `heliocentric`.
 */
export function ringOpeningFrom(observer: Vec, jd: number): number {
  return Math.asin(ringElevationSine(observer, jd)) * RAD;
}

/** Раскрытие колец к Солнцу, град. Знак - сторона, с которой они освещены. */
export function ringOpeningToSun(jd: number): number {
  return ringOpeningFrom({ x: 0, y: 0, z: 0 }, jd);
}

/** Раскрытие колец к Земле, град. Столько их видно с неё. */
export function ringOpeningToEarth(jd: number): number {
  return ringOpeningFrom(heliocentric('earth', jd), jd);
}

/**
 * Пересечения плоскости колец: Земля переходит с одной их стороны на другую, и
 * кольца пропадают из виду - с ребра они тоньше всего, что можно разглядеть.
 *
 * Шаг в десять суток: Земля обходит Солнце за год, и чаще одного раза в
 * несколько месяцев знак не меняется.
 */
export function ringPlaneCrossings(from: number, to: number): AstronomicalEvent[] {
  return findRoots(ringOpeningToEarth, from, to, 10).map((jd) => ({
    kind: 'ring-plane-crossing' as const,
    jd,
    bodies: ['saturn'],
    value: ringOpeningToEarth(jd),
  }));
}

/**
 * Наибольшее раскрытие колец к Солнцу: сатурнианское солнцестояние. Кольца в
 * этот момент получают больше всего света и видны ярче всего.
 */
export function ringMaximumOpening(from: number, to: number): AstronomicalEvent[] {
  // Максимум модуля - это минимум величины со знаком минус.
  const closed = (jd: number) => -Math.abs(ringOpeningToSun(jd));

  return findMinima(closed, from, to, 30).map((jd) => ({
    kind: 'ring-opening' as const,
    jd,
    bodies: ['saturn'],
    value: Math.abs(ringOpeningToSun(jd)),
  }));
}

/* ── Парады планет ────────────────────────────────────────────────────────── */

/**
 * Парад планет.
 *
 * Канонического определения у него нет: в газетах парадом называют и пять
 * планет в кулаке вытянутой руки, и четыре, размазанные по полнеба. Поэтому
 * определение назначено здесь, и назначено проверяемым: k ярких планет в одной
 * дуге эклиптической долготы, считая с Земли, и каждая дальше пятнадцати
 * градусов от Солнца.
 *
 * Обе половины важны. Дуга отвечает за то, что планеты видны разом, а не
 * порознь за полночи. Удаление от Солнца - за то, что они видны вообще:
 * собрание, тонущее в заре, парадом называть нечестно, а по долготе оно
 * выглядит теснее любого настоящего.
 *
 * Планет ровно пять: Уран и Нептун глазу недоступны, и их присутствие в дуге
 * ничего не прибавляет к тому, что человек увидит.
 */
const BRIGHT_PLANETS = ['mercury', 'venus', 'mars', 'jupiter', 'saturn'];

/** Ближе этого к Солнцу планета тонет в заре, град. */
const PARADE_MIN_ELONGATION = 15;

/**
 * Предел дуги по числу планет, град.
 *
 * Чем больше планет, тем шире позволено: пятеро в двадцати градусах сходятся
 * раз в несколько веков, и требовать от них тесноты тройки значило бы не найти
 * ничего. Верхний предел задан полем зрения: дуга шире шестидесяти градусов не
 * умещается в кадр, и парад пришлось бы разглядывать, вертя головой.
 */
export const PARADE_LIMITS: Readonly<Record<number, number>> = { 3: 20, 4: 45, 5: 60 };

/**
 * Насколько эпизоды считаются одним, сут.
 *
 * Четвёрка почти всегда содержит в себе тройку, и без схлопывания список
 * показывал бы одно и то же собрание дважды подряд, отличая их только числом
 * участников.
 */
const PARADE_MERGE_DAYS = 15;

/**
 * Сколько часов подряд парад обязан простоять внутри предела.
 *
 * Отсечка по элонгации - разрыв: планета видна или нет, третьего не дано. У
 * последней планеты, выползшей из лучей Солнца ровно на вечер, дуга входит в
 * предел на считаные часы: пятёрка октября 2042 года держалась 15 ч при Венере
 * на 15.0°, четвёрка ноября 2043-го - 19 ч при Сатурне на тех же 15.0°. Такое
 * собрание парадом называть нечестно, и раньше его наличие в списке зависело ещё
 * и от того, с какой минуты началось окно поиска (#294, #295).
 *
 * Требуется поэтому сутки простоя, но сутки суммарно, а не поровну в обе
 * стороны от пика: минимум дуги нередко стоит на самом краю времени, пока
 * парад виден (планета уходит в лучи), и проверка с запасом в обе стороны
 * теряла настоящие события - июльскую четвёрку 2038 года с дугой 36° из 45°,
 * стоявшую больше двух недель.
 */
const PARADE_MIN_HOLD_HOURS = 24;

/** Час, сут. */
const HOUR = 1 / 24;

/**
 * Простоит ли эпизод внутри предела не меньше `hours` часов кряду.
 *
 * От пика идут в обе стороны часовыми шагами и считают часы, где дуга ещё в
 * пределе; как только их набирается `hours`, ответ ясен - дальнейший обход
 * ничего не изменит. В пределе обязано держаться непрерывно: сторона, где дуга
 * вышла за предел, больше не участвует, но другая идёт дальше - пик на самом
 * краю распада от этого не теряет права на событие.
 *
 * Час - разрешение определения: падение планеты за отсечку короче часа здесь
 * останется незамеченным, как сетка поиска дуги не замечает его сама.
 */
function holdsForHours(
  span: (jd: number) => number,
  peak: number,
  limit: number,
  hours: number,
): boolean {
  let left = 0;
  let right = 0;
  let leftBroken = false;
  let rightBroken = false;

  while (left + right < hours) {
    if (!leftBroken) {
      if (span(peak - (left + 1) * HOUR) < limit) left += 1;
      else leftBroken = true;
    }
    if (!rightBroken) {
      if (span(peak + (right + 1) * HOUR) < limit) right += 1;
      else rightBroken = true;
    }
    if (leftBroken && rightBroken) return false;
  }

  return true;
}

/** Эклиптическая долгота тела, каким его видно с Земли, град. */
export function geocentricLongitude(id: string, jd: number): number {
  const v = geocentric(id, jd);
  return (((Math.atan2(v.y, v.x) * RAD) % 360) + 360) % 360;
}

/** Угловое расстояние тела от Солнца на земном небе, град. */
export function elongationFromSun(id: string, jd: number): number {
  return angle(geocentric(id, jd), geocentric(SUN.id, jd));
}

/**
 * Наименьшая дуга, вмещающая все долготы, град.
 *
 * Считается не перебором пар, а от противного: самая широкая щель между
 * соседними долготами - это то, что в дугу не вошло. Остальное и есть ответ.
 */
export function arcSpan(longitudes: readonly number[]): number {
  if (longitudes.length < 2) return 0;

  const sorted = [...longitudes].map((l) => ((l % 360) + 360) % 360).sort((a, b) => a - b);
  let widestGap = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + 360;
    widestGap = Math.max(widestGap, next - sorted[i]!);
  }

  return 360 - widestGap;
}

/** Самая тесная группа из заданного числа видимых планет на этот момент. */
function tightestGroup(jd: number, count: number): { span: number; ids: string[] } {
  const visible = BRIGHT_PLANETS.filter(
    (id) => elongationFromSun(id, jd) > PARADE_MIN_ELONGATION,
  )
    .map((id) => ({ id, longitude: geocentricLongitude(id, jd) }))
    .sort((a, b) => a.longitude - b.longitude);

  // Меньше планет, чем требуется, - дуги нет вовсе. Полный круг здесь не
  // «очень плохо», а «никак»: поиск минимумов не примет ровное плато за
  // событие, и такие отрезки времени просто пропадают из рассмотрения.
  if (visible.length < count) return { span: 360, ids: [] };

  // Круг разрезается дважды, чтобы окно могло переходить через нулевую
  // долготу: без этого группа, стоящая по обе стороны от нуля, разрывалась бы.
  const doubled = [...visible, ...visible.map((p) => ({ ...p, longitude: p.longitude + 360 }))];

  let best = 360;
  let ids: string[] = [];

  for (let i = 0; i < visible.length; i += 1) {
    const span = doubled[i + count - 1]!.longitude - doubled[i]!.longitude;
    if (span < best) {
      best = span;
      ids = doubled.slice(i, i + count).map((p) => p.id);
    }
  }

  return { span: best, ids };
}

/**
 * Парады на отрезке времени.
 *
 * Перебор идёт от пятёрки к тройке, и найденное занимает место: если тройка
 * легла на уже найденную четвёрку, остаётся четвёрка. Иначе одно и то же
 * собрание попадало бы в список трижды.
 *
 * Найденный минимум дуги должен быть парадом не в один миг, а сутки хотя бы -
 * см. PARADE_MIN_HOLD_HOURS.
 */
export function planetParades(from: number, to: number): AstronomicalEvent[] {
  const found: AstronomicalEvent[] = [];

  for (const count of [5, 4, 3]) {
    const span = (jd: number) => tightestGroup(jd, count).span;
    const limit = PARADE_LIMITS[count]!;

    for (const jd of findMinima(span, from, to, 1)) {
      const group = tightestGroup(jd, count);

      if (group.span >= limit) continue;
      // Те же дуга и отсечка по элонгации, отстоящие от пика на часы: планета,
      // зацепившая границу видимости только на вечер, сюда не пройдёт.
      if (!holdsForHours(span, jd, limit, PARADE_MIN_HOLD_HOURS)) continue;
      if (found.some((event) => Math.abs(event.jd - jd) <= PARADE_MERGE_DAYS)) continue;

      found.push({
        kind: 'planet-parade',
        jd,
        bodies: group.ids,
        value: group.span,
      });
    }
  }

  return found.sort((a, b) => a.jd - b.jd);
}

/* ── Всё вместе ───────────────────────────────────────────────────────────── */

/** Планеты, у которых противостояния имеют смысл: те, что дальше Земли. */
const OUTER = ['mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];

/** Планеты между Землёй и Солнцем: только они и проходят по его диску. */
const INNER = ['mercury', 'venus'];

/** Пары для соединений: яркие тела, сближения которых видно невооружённым глазом. */
const CONJUNCTION_PAIRS: [string, string][] = [
  ['venus', 'jupiter'],
  ['venus', 'saturn'],
  ['venus', 'mars'],
  ['jupiter', 'saturn'],
  ['jupiter', 'mars'],
  ['mars', 'saturn'],
];

/**
 * Все события на отрезке, по времени.
 *
 * Перебор идёт по каждому роду отдельно, потому что у каждого свой шаг: у
 * затмения он в четверть суток, у противостояния - в сутки, у колец - в десять.
 * Один общий шаг пришлось бы взять по самому быстрому событию, и поиск
 * противостояний Нептуна стал бы в сорок раз дороже без всякой пользы.
 */
export function findEvents(from: number, to: number): AstronomicalEvent[] {
  earthSystems = new Map();
  try {
    const events: AstronomicalEvent[] = [
      ...solarEclipses(from, to),
      ...lunarEclipses(from, to),
      ...ringPlaneCrossings(from, to),
      ...ringMaximumOpening(from, to),
      ...planetParades(from, to),
    ];

    for (const id of OUTER) events.push(...oppositions(id, from, to));
    for (const id of INNER) events.push(...transits(id, from, to));
    for (const [a, b] of CONJUNCTION_PAIRS) events.push(...conjunctions(a, b, from, to));

    for (const id of SATELLITE_IDS) {
      for (const search of [satelliteShadows, satelliteEclipses]) {
        events.push(
          ...nearestChunk((a, b) => search(id, a, b), from, to, (a, b) => inSeason(id, a, b)),
        );
      }
    }

    return events.sort((x, y) => x.jd - y.jd);
  } finally {
    earthSystems = null;
  }
}

/** Тела, у которых бывают противостояния и прохождения: для списка и проверок. */
export const OPPOSITION_BODIES: readonly string[] = OUTER;
export const TRANSIT_BODIES: readonly string[] = INNER;
