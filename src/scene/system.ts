import {
  Color,
  Group,
  Mesh,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  Vector4,
} from 'three';

import type { PerspectiveCamera } from 'three';

import {
  MOON,
  COMETS,
  MOONS,
  MOON_MASS_FRACTION,
  PLANETS,
  SUN,
  eclipseCasters,
  type BodyDefinition,
} from '../data/bodies';
import { APPEARANCE, type Appearance } from '../data/appearance';
import { AU, DEG, SUN_RADIUS } from '../core/units';
import {
  illuminatedFraction,
  reflectedIrradianceFraction,
} from '../lighting/reflectedLight';
import { Atmosphere } from './atmosphere';
import { BodyPoint } from './bodyPoint';
import { createPlanetMaterial, updatePlanetScale } from './planetMaterial';
import { PlanetRings } from './rings';
import type { EclipticVector } from '../physics/kepler';
import { positionAt } from '../physics/kepler';
import { moonPositionAt } from '../physics/moon';
import { equatorialBasis, orientationAt, satelliteOrbitBasis, tidalOrientation } from '../physics/rotation';
import { satellitePosition } from '../physics/satellite';

/**
 * Множитель размера тел.
 *
 * Расстояния между планетами всегда настоящие - это требование идеи. Размеры
 * можно раздуть, но раздувать их надо согласованно со всей внутренней
 * геометрией планетной системы: радиусом планеты, радиусами спутников,
 * радиусами их орбит и колец. Тогда все угловые соотношения внутри системы
 * сохраняются, и затмения с транзитами продолжают сходиться - меняется только
 * видимый размер «модели». Раздутая планета без раздутых орбит проглотила бы
 * свои спутники: при ×10 Юпитер больше орбиты Европы. И отражённый свет
 * держится только так: доля облучённости от соседа зависит от отношения его
 * радиуса к расстоянию, и раздутый радиус на настоящем расстоянии давал бы
 * при ×100 Луне от Земли почти столько же света, сколько от Солнца.
 *
 * По умолчанию единица, то есть настоящий масштаб. Причина в том, что уже при
 * ×100 система Земля-Луна растягивается на четверть расстояния до Солнца, а
 * орбита Каллисто - на 1.3 а.е.; при ×1000 система Юпитера накрывает всю
 * внутреннюю Солнечную систему. Видимость далёких планет
 * обеспечивается не раздуванием, а нижней границей углового размера - тем же
 * приёмом, что спасает Солнце с орбиты Нептуна.
 */
export const SIZE_PRESETS = [1, 10, 100, 1000] as const;

export interface Body {
  readonly definition: BodyDefinition;
  readonly appearance: Appearance;
  /** Мировая позиция в километрах, Float64. */
  readonly worldPosition: Vector3;
  readonly mesh: Mesh<SphereGeometry, ShaderMaterial>;
  readonly group: Group;
  /** Точка-билборд, спасающая тело от исчезновения на далёких дистанциях. */
  readonly point: BodyPoint;
  /** Кольца, если они есть. */
  readonly rings: PlanetRings | null;
  /** Слой рассеяния: есть у тел с достаточно плотной атмосферой. */
  readonly atmosphere: Atmosphere | null;
  /** Тела, способные закрыть этому Солнце: соседи по системе, а не вся сцена. */
  readonly eclipseCasters: readonly string[];
  /** Видимый радиус с учётом множителя размера, км. */
  visualRadius: number;
  /**
   * Угол между плоскостью колец и направлением на Солнце, °. У тела без колец
   * не имеет смысла и остаётся нулём.
   *
   * Величина живая и меняется вместе с датой: у Сатурна она пробегает от нуля
   * в равноденствие до двадцати семи градусов, и от неё прямо зависит, сколько
   * света достаётся кольцам.
   */
  ringSunElevation: number;
}

const scratchEcliptic = new Vector3();
const scratchDirection = new Vector3();
const scratchOrbit = new Vector3();
const scratchBasis = { node: new Vector3(), pole: new Vector3(), third: new Vector3() };
const scratchQuaternion = new Quaternion();

/** Солнце в начале гелиоцентрической системы: система гелиоцентрическая. */
const SUN_WORLD_POSITION = new Vector3(0, 0, 0);

/**
 * Сфера тел - одна на все тела и на все пересоздания системы.
 *
 * Размер и сплюснутость задаются масштабом группы, геометрии остаётся только
 * форма: копия 128×64 на каждое из двух десятков тел означала бы десятки
 * мегабайт буферов, в которых лежит ровно одно и то же.
 */
const BODY_GEOMETRY = new SphereGeometry(1, 128, 64);

/**
 * Эклиптические координаты → координаты сцены.
 *
 * Эклиптическая система правая, ось z смотрит на северный полюс эклиптики.
 * three.js тоже правая, но вверх у неё ось y, поэтому (x, y, z) переходит в
 * (x, z, −y): перестановка сохраняет правую тройку, зеркалить ничего не надо.
 */
export function eclipticToScene(v: EclipticVector, out: Vector3, scale = AU): Vector3 {
  return out.set(v.x * scale, v.z * scale, -v.y * scale);
}

export class SolarSystem {
  readonly root = new Group();
  /**
   * Слой точек-билбордов. Отдельная группа нужна потому, что её позиции уже
   * заданы относительно камеры и плавающее начало координат их не трогает.
   */
  readonly pointLayer = new Group();
  readonly bodies: Body[] = [];

  private sizeExaggeration = 1;

  /** Момент последней расстановки: смена множителя переставляет спутники сразу. */
  private lastJd: number | null = null;

  /** Указатель на тела по идентификатору, см. `find`. */
  private readonly byId = new Map<string, Body>();

  constructor() {
    for (const definition of [...PLANETS, MOON, ...MOONS, ...COMETS]) {
      const body = this.createBody(definition);
      this.bodies.push(body);
      this.byId.set(definition.id, body);
    }
  }

  private createBody(definition: BodyDefinition): Body {
    // Единичная сфера - одна на все тела: реальный радиус и сжатие задаются
    // масштабом группы, поэтому смена множителя размера не требует пересборки
    // геометрии, и копия на каждое тело была бы десятками мегабайт буферов
    // ни ради чего. Сегментов много: на подлёте вплотную силуэт не должен
    // выдавать многогранник.
    const geometry = BODY_GEOMETRY;
    const appearance = APPEARANCE[definition.id]!;
    const casters = eclipseCasters(definition.id);
    const material = createPlanetMaterial({
      appearance,
      radius: definition.radius,
      polarRadius: definition.polarRadius,
      eclipseCasters: casters.length,
    });

    const mesh = new Mesh(geometry, material);
    const group = new Group();
    group.add(mesh);
    this.root.add(group);

    // Кольца вкладываются в группу тела: наклон оси достаётся им бесплатно.
    let rings: PlanetRings | null = null;
    if (appearance.rings) {
      rings = new PlanetRings({
        ...appearance.rings,
        equatorial: definition.radius,
        polar: definition.polarRadius,
      });
      group.add(rings.mesh);
    }

    // Атмосфера - такая же оболочка в системе координат тела, как и кольца:
    // наклон оси ей безразличен, а вот вращение планеты под ней должно идти
    // само собой.
    let atmosphere: Atmosphere | null = null;
    if (appearance.scattering) {
      atmosphere = new Atmosphere({
        radius: definition.radius,
        polarRadius: definition.polarRadius,
        scattering: appearance.scattering,
        eclipseCasters: casters.length,
      });
      group.add(atmosphere.mesh);
    }

    // Точка живёт отдельно от группы тела: группа повёрнута по оси вращения
    // планеты, а билборд обязан смотреть в камеру.
    const point = new BodyPoint(definition.color, definition.albedo, definition.radius);
    this.pointLayer.add(point.mesh);

    const body: Body = {
      definition,
      appearance,
      worldPosition: new Vector3(),
      mesh,
      group,
      point,
      rings,
      atmosphere,
      eclipseCasters: casters,
      visualRadius: definition.radius,
      ringSunElevation: 0,
    };

    this.applySize(body);
    return body;
  }

  /**
   * Обновить точки-билборды. Вызывается после переноса сцены в координаты
   * относительно камеры, потому что работает с позициями на экране.
   *
   * @param viewportHeightPx высота кадра в CSS-пикселях, не буфера: шкала
   *        точек общая со звёздами, чей размер привязан к CSS (#292)
   */
  updatePoints(
    camera: PerspectiveCamera,
    viewportHeightPx: number,
    sunRenderPosition: Vector3,
    exposure: number,
  ): void {
    for (const body of this.bodies) {
      body.point.update(
        body.group.position,
        body.visualRadius,
        Math.max(body.worldPosition.length(), 1),
        sunRenderPosition,
        camera,
        viewportHeightPx,
        exposure,
      );
    }
  }

  /**
   * Обновить освещение поверхностей.
   *
   * @param sunRenderPosition положение Солнца в координатах сцены
   * @param elapsed время от запуска, с - им живут облака и вихри
   */
  updateLighting(sunRenderPosition: Vector3, elapsed: number, camera: PerspectiveCamera): void {
    for (const body of this.bodies) {
      const uniforms = body.mesh.material.uniforms;
      (uniforms.uSunPosition!.value as Vector3).copy(sunRenderPosition);
      uniforms.uTime!.value = elapsed;

      this.updateEclipseCasters(body);

      if (body.rings) {
        // Тень колец и сами кольца считаются в системе координат тела:
        // направление на Солнце переводится в неё поворотом, обратным
        // ориентации планеты.
        scratchDirection
          .subVectors(sunRenderPosition, body.group.position)
          .normalize()
          .applyQuaternion(scratchQuaternion.copy(body.group.quaternion).invert());
        (uniforms.uSunBodyDirection!.value as Vector3).copy(scratchDirection);

        // Раскрытие колец к Солнцу - то же самое число, только выраженное
        // углом: ось тела перпендикулярна плоскости колец, значит вдоль неё
        // лежит синус угла между плоскостью и направлением на Солнце. Отсюда
        // же берётся и яркость колец в шейдере, поэтому карточка объясняет
        // ровно то, что видно в кадре, а не считает это заново по-своему.
        body.ringSunElevation = Math.asin(Math.min(Math.abs(scratchDirection.y), 1)) / DEG;

        body.rings.update(sunRenderPosition, body.group.position, camera);
      }

      // Слою рассеяния достаются те же соседи, что и поверхности, - уже
      // разложенные по слотам строкой выше. Второй раз их искать незачем, а
      // главное, нельзя: разойдись эти два списка хоть на кадр, и тень на
      // воздухе поедет относительно тени на земле.
      body.atmosphere?.update(
        sunRenderPosition,
        body.group.position,
        camera,
        this.sizeExaggeration,
        (uniforms.uEclipseCasters?.value as Vector4[] | undefined) ?? [],
      );
    }

    // Единственная пара, где отражённый свет действительно виден. Земля
    // освещает ночную сторону Луны в тысячи раз сильнее, чем любая планета
    // освещает соседнюю: всё дело в том, что она рядом.
    const earth = this.find('earth');
    const moon = this.find('moon');
    if (earth && moon) {
      this.applyReflectedLight(moon, earth);
      this.applyReflectedLight(earth, moon);
    }
  }

  /**
   * Положить в шейдер тела его затмевающих соседей.
   *
   * Позиции берутся из сцены каждый кадр, а не из данных: тень обязана идти
   * ровно за тем телом, которое нарисовано, - иначе она поедет относительно
   * него на любом раздувании размеров или сдвиге начала координат.
   *
   * Радиус же Солнца уходит настоящий, а не видимый: угловой размер Солнца
   * на небе от ползунка размеров не зависит. Соседи раздуваются вместе со
   * своими орбитами и остаются согласованными с планетой, а Солнце стоит на
   * настоящем расстоянии - раздутый его радиус при ×10 раздувал и его диск,
   * и тень соседа таяла в k² раз.
   */
  private updateEclipseCasters(body: Body): void {
    if (body.eclipseCasters.length === 0) return;

    const uniforms = body.mesh.material.uniforms;
    uniforms.uSunRadius!.value = SUN_RADIUS;
    const slots = uniforms.uEclipseCasters!.value as Vector4[];
    const air = uniforms.uEclipseAir!.value as number[];

    body.eclipseCasters.forEach((id, index) => {
      const slot = slots[index];
      if (!slot) return;

      const caster = this.find(id);
      // Тела нет в сцене - пусть слот молчит: нулевой радиус в шейдере
      // означает «никого», и проверять его отдельно не нужно.
      if (!caster) {
        slot.set(0, 0, 0, 0);
        air[index] = 0;
        return;
      }

      slot.set(
        caster.group.position.x,
        caster.group.position.y,
        caster.group.position.z,
        caster.visualRadius,
      );
      // Атмосфера заслонившего тела - тем же числом, каким задана его
      // внешность: сквозь неё в тень попадает красный свет.
      air[index] = caster.appearance.atmosphere;
    });
  }

  private applyReflectedLight(target: Body, source: Body): void {
    const distance = target.worldPosition.distanceTo(source.worldPosition);
    const fraction = reflectedIrradianceFraction(
      source.definition.albedo,
      source.visualRadius,
      distance,
      illuminatedFraction(source.worldPosition, target.worldPosition, SUN_WORLD_POSITION),
    );

    const uniforms = target.mesh.material.uniforms;
    (uniforms.uSecondPosition!.value as Vector3).copy(source.group.position);
    (uniforms.uSecondColor!.value as Color).setHex(source.definition.color);
    uniforms.uSecondStrength!.value = fraction;
  }

  private applySize(body: Body): void {
    const { definition } = body;
    const k = this.sizeExaggeration;
    body.visualRadius = definition.radius * k;
    // Сжатие вдоль оси вращения: у Сатурна полярный радиус на 10% меньше
    // экваториального, и без этого он выглядит чужой планетой.
    body.mesh.scale.set(definition.radius * k, definition.polarRadius * k, definition.radius * k);
    updatePlanetScale(
      body.mesh.material,
      definition.radius * k,
      definition.polarRadius * k,
      body.appearance.relief,
    );
    // Кольца раздуваются вместе с планетой: их геометрия задана в настоящих
    // километрах, поэтому достаточно того же множителя на группе.
    body.rings?.mesh.scale.setScalar(k);
    // Атмосфера раздувается вместе с планетой: её геометрия, как и у колец,
    // задана в настоящих километрах.
    body.atmosphere?.mesh.scale.setScalar(k);
  }

  setSizeExaggeration(value: number): void {
    if (value === this.sizeExaggeration) return;
    this.sizeExaggeration = value;
    for (const body of this.bodies) this.applySize(body);
    // Орбиты спутников растут вместе с телами, и спутник должен оказаться на
    // новой орбите в тот же миг, что и вырасти: иначе на кадр он остался бы
    // внутри раздувшейся планеты, а камера отвелась бы от старого места.
    if (this.lastJd !== null) this.update(this.lastJd);
  }

  getSizeExaggeration(): number {
    return this.sizeExaggeration;
  }

  /**
   * Поиск тела по идентификатору.
   *
   * Через указатель, а не перебором: за кадр он вызывается по разу на Землю,
   * Луну и хозяина каждого спутника. При шестнадцати телах перебор ничего не
   * стоит, но и указатель обходится в одну строку в конструкторе, а
   * рассуждать о стоимости обращения потом не приходится.
   */
  find(id: string): Body | undefined {
    return this.byId.get(id);
  }

  /** Пересчитать положения и ориентации всех тел на заданный момент. */
  update(jd: number): void {
    this.lastJd = jd;
    const k = this.sizeExaggeration;
    const earth = this.find('earth');
    const moon = this.find('moon');

    for (const body of this.bodies) {
      const { orbit } = body.definition;
      if (!orbit) continue;
      eclipticToScene(positionAt(orbit, jd), body.worldPosition);
    }

    // Земля и Луна обращаются вокруг общего барицентра, положение которого и
    // дают кеплеровы элементы. Смещение Земли от него - около 4700 км: именно
    // эта «качка» определяет, где именно проходит лунная тень при затмении.
    // Вектор Земля-Луна растёт вместе с размерами, см. SIZE_PRESETS, а с ним
    // и качка: барицентр остаётся там же, где у настоящей пары.
    if (earth && moon) {
      eclipticToScene(moonPositionAt(jd), scratchEcliptic, k);
      earth.worldPosition.addScaledVector(scratchEcliptic, -MOON_MASS_FRACTION);
      moon.worldPosition.copy(earth.worldPosition).add(scratchEcliptic);
    }

    // Спутники гигантов: положение относительно планеты в её экваториальной
    // системе. Планеты к этому моменту уже расставлены, и родитель на месте.
    // Радиус орбиты растёт вместе с размерами тел, см. SIZE_PRESETS.
    for (const body of this.bodies) {
      const { satellite, parent } = body.definition;
      if (!satellite || !parent) continue;

      const host = this.find(parent);
      if (!host) continue;

      satellitePosition(satellite, jd, scratchOrbit).multiplyScalar(k);
      satelliteOrbitBasis(host.definition.rotation, scratchBasis);

      body.worldPosition
        .copy(host.worldPosition)
        .addScaledVector(scratchBasis.node, scratchOrbit.x)
        .addScaledVector(scratchBasis.third, scratchOrbit.y)
        .addScaledVector(scratchBasis.pole, scratchOrbit.z);
    }

    for (const body of this.bodies) {
      const { parent, tidallyLocked, rotation } = body.definition;
      const host = tidallyLocked && parent ? this.find(parent) : undefined;

      if (host) {
        // Синхронное вращение: нулевой меридиан смотрит на планету, полюс
        // остаётся полюсом. Ни одной подгоночной константы для этого не нужно.
        scratchDirection.subVectors(host.worldPosition, body.worldPosition);
        equatorialBasis(rotation, scratchBasis);
        tidalOrientation(scratchDirection, scratchBasis.pole, scratchQuaternion);
      } else {
        orientationAt(rotation, jd, scratchQuaternion);
      }

      body.group.quaternion.copy(scratchQuaternion);
    }
  }

  /**
   * Ближайшая поверхность: ею задаётся масштаб скорости полёта, её показывает
   * HUD, по ней камера выбирает опору при смене множителя размеров.
   *
   * Солнце в `bodies` не числится: его создаёт вызывающая сторона. Поэтому его
   * положение и видимый радиус приходят аргументами и участвуют в обходе наравне
   * с телами. Без них наблюдатель между Солнцем и Меркурием получал ближайшим
   * Меркурий: при раздувании тел опорой становилась планета, и камера улетала на
   * десятки миллионов километров от светила, у которого стояла.
   *
   * Отрицательное расстояние означает, что точка внутри поверхности.
   *
   * @param sunPosition положение Солнца, км (ноль гелиоцентрической системы)
   * @param sunRadius видимый радиус Солнца с учётом множителя размера, км
   */
  distanceToNearestSurface(
    worldPosition: Vector3,
    sunPosition: Vector3,
    sunRadius: number,
  ): { distance: number; id: string } {
    let best = worldPosition.distanceTo(sunPosition) - sunRadius;
    let nearest = SUN.id;

    for (const body of this.bodies) {
      const distance = worldPosition.distanceTo(body.worldPosition) - body.visualRadius;
      if (distance < best) {
        best = distance;
        nearest = body.definition.id;
      }
    }

    return { distance: best, id: nearest };
  }
}
