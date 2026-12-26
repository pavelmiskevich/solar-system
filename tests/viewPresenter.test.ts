import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { AimLock } from '../src/camera/aimLock';
import { FlightControls } from '../src/camera/flight';
import { ReferenceFrame } from '../src/camera/frame';
import { fitFovDeg } from '../src/camera/framing';
import { OrbitControls } from '../src/camera/orbit';
import { TravelController, type TravelTarget } from '../src/camera/travel';
import {
  ViewPresenter,
  type ActiveGreeting,
  type ViewSelection,
} from '../src/camera/viewPresenter';
import { SimClock } from '../src/core/clock';
import { encodeSceneState, decodeSceneState } from '../src/core/sceneState';
import { DEG, julianDayFromDate } from '../src/core/units';
import { describeEvent, type EventRow } from '../src/data/events';
import { greetingAddressJd } from '../src/data/greetings';
import { SCENARIOS, scenarioById } from '../src/data/scenarios';
import { conjunctions, planetParades, satelliteShadows, transits } from '../src/physics/events';
import { OBSERVER_ALTITUDE_KM } from '../src/physics/surfaceEclipse';
import { SolarSystem } from '../src/scene/system';

/**
 * Показ видов: готового вида, события, поздравления и ссылки.
 *
 * Проверка собирается из настоящих часов, камеры, перелёта и привязки - они
 * никуда не пишут и страницы не просят. Не настоящие здесь только тела (иначе
 * пришлось бы заводить сцену) и отклик интерфейса: подсветка списков, отмена
 * экскурсии, закрытое поздравление записываются словами в `marks`, и порядок
 * слов в списке важнее самих слов - он и есть договорённость «кто кого отменяет».
 */

/**
 * Заглушка на события. Полёт при создании подписывается на мышь и клавиатуру,
 * а больше ничего от страницы не берёт: здесь проверяется его математика.
 */
const page = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { document: page, window: page });

/** Момент наибольшей фазы тени Ио на Юпитере - дата готового вида. */
const IO_MAXIMUM = '2026-08-13T13:35:57Z';

interface Harness {
  views: ViewPresenter;
  clock: SimClock;
  flight: FlightControls;
  travel: TravelController;
  frame: ReferenceFrame;
  orbit: OrbitControls;
  /** Солнце в центре: перелёт спрашивает его каждый кадр, чтобы встать с нужной стороны. */
  sunPosition: Vector3;
  marks: string[];
  /** Расстояние, на которое просили сбросить экспозицию, или -1 если не просили. */
  exposure: () => number;
  /** Поле зрения, которое просил поставить показ, или null - «верни обычное». */
  fov: () => number | null;
  /** Пропорции окна, которые показу отвечает страница. */
  setAspect(aspect: number): void;
  /** Тело поддельной сцены: позиция и радиус, остальное показу не нужно. */
  addBody(id: string, worldPosition: Vector3, radius: number): TravelTarget;
  setGreeting(greeting: ActiveGreeting | null): void;
}

function harness(greeting0: ActiveGreeting | null = null, system?: SolarSystem): Harness {
  const marks: string[] = [];
  const clock = new SimClock(new Date(Date.UTC(2026, 0, 1, 12)));
  const flight = new FlightControls(page as unknown as HTMLElement);
  const travel = new TravelController();
  const frame = new ReferenceFrame();
  const orbit = new OrbitControls();
  const aim = new AimLock();
  const sunPosition = new Vector3(0, 0, 0);
  const bodies = new Map<string, TravelTarget>();
  const baseRadii = new Map<string, number>();
  let greeting = greeting0;
  let exposureDistance = -1;
  let exaggeration = 1;
  let fovRequested: number | null = null;
  let aspect = 900 / 600;

  const selection: ViewSelection = {
    setBody: (id) => marks.push(`body:${id ?? '-'}`),
    setScenario: (id) => marks.push(`scenario:${id ?? '-'}`),
    setEvent: (id) => marks.push(`event:${id ?? '-'}`),
    hideHint: () => marks.push('hint'),
  };

  const views = new ViewPresenter({
    clock,
    flight,
    travel,
    frame,
    orbit,
    aim,
    sunPosition,
    findTarget: (id) => bodies.get(id),
    sizeExaggeration: () => exaggeration,
    setSizeExaggeration: (value) => {
      marks.push(`size:${value}`);
      exaggeration = value;
      system?.setSizeExaggeration(value);
      for (const [id, target] of bodies) {
        const base = baseRadii.get(id);
        if (base !== undefined) (target as { radius: number }).radius = base * value;
      }
    },
    // Позиции поддельных тел - те же векторы, что у тел сцены, поэтому
    // пересчёт сцены переставляет и их: проверка видит настоящий переезд.
    placeBodies: (jd) => system?.update(jd),
    // Так экскурсия ведёт себя в сцене: отменяясь, она снимает и свой перелёт.
    stopTour: () => {
      marks.push('tour');
      travel.cancel();
    },
    dismissGreeting: () => {
      marks.push('greeting');
      greeting = null;
    },
    activeGreeting: () => greeting,
    selection,
    resetExposure: (distance) => {
      exposureDistance = distance;
    },
    aspect: () => aspect,
    setBaseFov: (fov) => {
      fovRequested = fov;
    },
  });

  return {
    views,
    clock,
    flight,
    travel,
    frame,
    orbit,
    sunPosition,
    marks,
    exposure: () => exposureDistance,
    fov: () => fovRequested,
    setAspect(next) {
      aspect = next;
    },
    addBody(id, worldPosition, radius) {
      const target: TravelTarget = { id, name: id, worldPosition, radius };
      bodies.set(id, target);
      baseRadii.set(id, radius);
      return target;
    },
    setGreeting(next) {
      greeting = next;
    },
  };
}

/** Строка списка ближайших событий - как её собирает `data/events`. */
function eventRow(
  id: string,
  body: string,
  state: EventRow['state'],
  jd = 2460000.5,
  frame?: EventRow['frame'],
): EventRow {
  return {
    id,
    title: id,
    hint: id,
    jd,
    date: new Date(Date.UTC(2026, 0, 1)),
    body,
    group: 'sky',
    key: id,
    state,
    ...(frame ? { frame } : {}),
  };
}

describe('показ видов', () => {
  it('привязанный вид записывается телом, расстоянием в его радиусах и двумя углами', () => {
    const h = harness();
    const mars = h.addBody('mars', new Vector3(2.28e8, 0, 0), 3390);
    // Ровно над телом на трёх радиусах: азимут ноль, возвышение девяносто.
    const above = new Vector3(2.28e8, 3 * mars.radius, 0);
    h.flight.placeLookingAt(above, mars.worldPosition);
    h.frame.lockTo(mars);
    h.orbit.engage(h.flight.worldPosition, mars.worldPosition);

    const view = h.views.read().view;
    expect(view?.kind).toBe('body');
    if (view?.kind !== 'body') return;
    expect(view.body).toBe('mars');
    expect(view.radii).toBeCloseTo(3, 9);
    expect(view.azimuth).toBeCloseTo(0, 9);
    expect(view.elevation).toBeCloseTo(90, 9);
  });

  it('углы применяются и читаются по одной формуле: вид из ссылки читается как записан', () => {
    const h = harness();
    h.addBody('saturn', new Vector3(1.4e9, 0, 0), 60000);
    const wanted = { kind: 'body', body: 'saturn', radii: 4, azimuth: 90, elevation: 0 } as const;

    h.views.apply({ view: wanted });

    // Соглашение то же, что у орбитального режима: азимут отсчитывается от оси z.
    expect(h.flight.worldPosition.x).toBeCloseTo(1.4e9 + 4 * 60000, 3);
    expect(h.flight.worldPosition.y).toBeCloseTo(0, 3);
    expect(h.flight.worldPosition.z).toBeCloseTo(0, 3);
    // Камера смотрит на тело, а не просто стоит рядом.
    const back = new Vector3(0, 0, -1).applyQuaternion(h.flight.quaternion);
    expect(back.x).toBeCloseTo(-1, 9);
    expect(back.y).toBeCloseTo(0, 9);

    const view = h.views.read().view;
    expect(view).toEqual({ ...wanted });
  });

  it('без привязки вид записывается свободным: точка и направление взгляда', () => {
    const h = harness();
    h.flight.placeLookingAt(
      new Vector3(1e8, 2e7, -3e8),
      new Vector3(1e8 - 1e6, 2e7, -3e8),
    );

    const view = h.views.read().view;
    expect(view?.kind).toBe('free');
    if (view?.kind !== 'free') return;
    expect(view.position).toEqual([1e8, 2e7, -3e8]);
    expect(view.yaw).toBeCloseTo(90, 6);
    expect(view.pitch).toBeCloseTo(0, 6);
  });

  it('свободный вид из ссылки ставит камеру в точку и разворачивает без перелёта', () => {
    const h = harness();
    const position = new Vector3(1e8, 2e7, -3e8);

    h.views.apply({
      view: { kind: 'free', position: [position.x, position.y, position.z], yaw: 90, pitch: 30 },
    });

    expect(h.flight.worldPosition.distanceTo(position)).toBeLessThan(1e-6);
    const forward = new Vector3(0, 0, -1).applyQuaternion(h.flight.quaternion);
    expect(forward.x).toBeCloseTo(-Math.cos(30 * DEG), 6);
    expect(forward.y).toBeCloseTo(Math.sin(30 * DEG), 6);
    expect(forward.z).toBeCloseTo(0, 6);
    // Экспозиция считается от нового удаления: иначе первый кадр после ссылки белый.
    expect(h.exposure()).toBeCloseTo(position.length(), 0);
    expect(h.frame.targetId).toBeNull();
  });

  it('привязанный вид из ссылки привязывает систему отсчёта к телу', () => {
    const h = harness();
    const venus = h.addBody('venus', new Vector3(1.08e8, 0, 0), 6052);

    h.views.apply({ view: { kind: 'body', body: 'venus', radii: 5, azimuth: 0, elevation: 20 } });

    expect(h.frame.targetId).toBe('venus');
    expect(h.orbit.isActive).toBe(true);
    expect(h.orbit.radius / venus.radius).toBeCloseTo(5, 6);
    expect(h.marks).toEqual(['body:venus']);
  });

  it('готовый вид ставит дату и скорость рывком, а камеру отправляет в перелёт', () => {
    const h = harness();
    h.addBody('saturn', new Vector3(1.4e9, 2e7, -3e8), 60000);
    h.flight.placeLookingAt(new Vector3(0, 0, -1e11), new Vector3(0, 0, 0));
    const scenario = scenarioById('saturn-rings-edge');
    if (!scenario) throw new Error('вид «Кольца Сатурна с ребра» пропал из списка');

    h.views.showScenario('saturn-rings-edge');

    expect(h.clock.jd).toBe(scenario.state.jd);
    expect(h.clock.timeScale).toBe(scenario.state.timeScale);
    expect(h.clock.paused).toBe(scenario.state.paused);
    expect(h.travel.isActive).toBe(true);
    expect(h.travel.targetId).toBe('saturn');
  });

  it('готовый вид летит в свою точку прибытия, а не в обычное место перелёта', () => {
    const h = harness();
    const saturn = h.addBody('saturn', new Vector3(1.4e9, 2e7, -3e8), 60000);
    h.flight.placeLookingAt(new Vector3(0, 0, -1e11), new Vector3(0, 0, 0));
    const scenario = scenarioById('saturn-rings-edge');
    if (!scenario) throw new Error('вид «Кольца Сатурна с ребра» пропал из списка');
    const view = scenario.state.view;
    if (view.kind !== 'body') throw new Error('вид колец обязан быть привязан к телу');

    h.views.showScenario('saturn-rings-edge');
    for (let frame = 0; h.travel.isActive && frame < 60 * 12; frame++) {
      h.travel.update(1 / 60, h.flight, h.sunPosition);
    }

    // Обычный перелёт встал бы в 3.4 радиуса с освещённой стороны - кольцам с
    // ребра там не бывать. Направление считается здесь заново, по определению
    // углов, а не функцией модуля: иначе проверка только сама себя хвалила бы.
    const az = view.azimuth * DEG;
    const el = view.elevation * DEG;
    const direction = new Vector3(
      Math.sin(az) * Math.cos(el),
      Math.sin(el),
      Math.cos(az) * Math.cos(el),
    );
    const arrival = saturn.worldPosition
      .clone()
      .addScaledVector(direction, view.radii * saturn.radius);

    expect(h.flight.worldPosition.distanceTo(arrival)).toBeLessThan(1);
  });

  it('смена масштаба тел в середине перелёта к виду не сбивает дистанцию (#251)', () => {
    // Клавиша M меняет видимый радиус тела; вид же задал дистанцию в радиусах.
    // Перелёт обязан читать радиус заново - как это делает обычный перелёт к телу.
    const h = harness();
    const earth = h.addBody('earth', new Vector3(1.5e8, 0, 0), 6371);
    h.flight.placeLookingAt(new Vector3(0, 0, -1e8), new Vector3(0, 0, 0));
    const scenario = scenarioById('solar-eclipse');
    if (!scenario) throw new Error('вид «Солнечное затмение» пропал из списка');
    const view = scenario.state.view;
    if (view.kind !== 'body') throw new Error('вид затмения обязан быть привязан к телу');

    h.views.showView('earth', { view: { ...view } });
    for (let frame = 0; h.travel.isActive && frame < 30; frame++) {
      h.travel.update(1 / 60, h.flight, h.sunPosition);
    }
    // Так в сцене делает applySizeExaggeration: видимый радиус тела растёт
    // вместе с множителем. В интерфейсе перелёта он только для чтения.
    (earth as { radius: number }).radius = 63710; // ×10, как после нажатия M.
    for (let frame = 0; h.travel.isActive && frame < 60 * 12; frame++) {
      h.travel.update(1 / 60, h.flight, h.sunPosition);
    }

    const radii = earth.worldPosition.distanceTo(h.flight.worldPosition) / earth.radius;
    // До правки здесь 0.3 радиуса - внутри планеты.
    expect(radii).toBeCloseTo(view.radii, 6);
  });

  it('вид - выбор зрителя: экскурсия отменяется до перелёта, поздравление закрывается', () => {
    const h = harness({ id: 'newyear', layoutJd: 2460000.5 });
    h.addBody('saturn', new Vector3(1.4e9, 2e7, -3e8), 60000);

    h.views.showScenario('saturn-rings-edge');

    // Порядок важен: отменённая после старта экскурсия сняла бы сама перелёт.
    expect(h.marks.slice(0, 2)).toEqual(['greeting', 'tour']);
    expect(h.travel.isActive).toBe(true);
    expect(h.marks).toEqual([
      'greeting',
      'tour',
      'body:saturn',
      'hint',
      'scenario:saturn-rings-edge',
      'event:-',
    ]);
  });

  it('неизвестное тело - вид не показан, дата не тронута', () => {
    const h = harness();
    const before = h.clock.jd;

    const shown = h.views.showView('ceres', {
      jd: 2451545,
      view: { kind: 'body', body: 'ceres', radii: 3, azimuth: 0, elevation: 0 },
    });

    expect(shown).toBe(false);
    expect(h.clock.jd).toBe(before);
    expect(h.travel.isActive).toBe(false);
    expect(h.marks).toEqual([]);
  });

  it('неизвестного готового вида нет в списке - перелёта нет', () => {
    const h = harness();

    h.views.showScenario('saturn-from-proxima');

    // Поздравление всё равно закрыто: зритель уже выбрал что-то своё, а вот
    // дата, камера и подсветка не тронуты - показывать нечего.
    expect(h.marks).toEqual(['greeting']);
    expect(h.travel.isActive).toBe(false);
  });

  it('событие с телом летит к нему под углом из расчёта', () => {
    const h = harness();
    h.addBody('venus', new Vector3(1.08e8, 0, 4e7), 6052);
    const row = eventRow('venus-max-elongation', 'venus', {
      jd: 2460123.5,
      timeScale: 600,
      paused: true,
      view: { kind: 'body', body: 'venus', radii: 6.4, azimuth: 180, elevation: -12 },
    });

    h.views.showEvent(row);

    expect(h.travel.isActive).toBe(true);
    expect(h.travel.targetId).toBe('venus');
    expect(h.clock.jd).toBe(2460123.5);
    expect(h.clock.timeScale).toBe(600);
    expect(h.clock.paused).toBe(true);
    expect(h.marks).toEqual([
      'greeting',
      'tour',
      'body:venus',
      'hint',
      'scenario:-',
      'event:venus-max-elongation',
    ]);
  });

  describe('события с околоземной точки', () => {
    const jd = (date: string) => julianDayFromDate(new Date(date));
    const events = [
      planetParades(jd('2026-04-15'), jd('2026-04-25'))[0]!,
      conjunctions('venus', 'jupiter', jd('2032-02-01'), jd('2032-02-15'))[0]!,
      transits('mercury', jd('2032-11-01'), jd('2032-11-30'))[0]!,
    ];

    for (const event of events) {
      const row = describeEvent(event);
      it.each([1, 10, 100, 1000])(`${row.id} при ×%d ставит камеру вне Земли`, (scale) => {
        const system = new SolarSystem();
        const h = harness(null, system);
        system.setSizeExaggeration(scale);
        h.views.showEvent(row);
        system.update(h.clock.jd);

        // При увеличении тел у Земли меняется и радиус, и положение относительно
        // барицентра. Проверяем расстояние до центра именно отрисованной Земли.
        const earth = system.find('earth')!;
        const distance = h.flight.worldPosition.distanceTo(earth.worldPosition);
        expect(distance / earth.visualRadius).toBeCloseTo(20, 4);
        expect(system.getSizeExaggeration()).toBe(1);
      });
    }
  });

  it('парад планет - событие без тела: камера встаёт на месте, перелёта нет', () => {
    const h = harness();
    const position = new Vector3(1.5e8, 6e6, -2e7);
    const row = eventRow('great-conjunction', 'earth', {
      jd: 2460456.5,
      timeScale: 60,
      paused: false,
      view: { kind: 'free', position: [position.x, position.y, position.z], yaw: 0, pitch: 0 },
    });
    h.frame.lockTo(h.addBody('earth', new Vector3(1.5e8, 0, 0), 6371));
    h.orbit.engage(new Vector3(1.5e8, 3e4, 0), new Vector3(1.5e8, 0, 0));

    h.views.showEvent(row);

    expect(h.travel.isActive).toBe(false);
    expect(h.flight.worldPosition.distanceTo(position)).toBeLessThan(1e-6);
    // Привязка отпустится: смотреть на парад надо с места, а не лететь за Землёй.
    expect(h.frame.targetId).toBeNull();
    expect(h.orbit.isActive).toBe(false);
    expect(h.clock.jd).toBe(2460456.5);
    expect(h.marks).toEqual([
      'greeting',
      'tour',
      'size:1',
      'body:-',
      'hint',
      'scenario:-',
      'event:great-conjunction',
    ]);
  });

  it('широкий парад раздвигает поле зрения по пропорциям окна', () => {
    const h = harness();
    const frame = { halfWidthDeg: 22.5, halfHeightDeg: 0.6 };
    const row = eventRow(
      'planet-parade-2028',
      'mars',
      {
        jd: 2462067.1,
        timeScale: 1,
        paused: true,
        view: { kind: 'free', position: [0, 0, 0], yaw: 0, pitch: 0 },
      },
      2462067.1,
      frame,
    );
    h.setAspect(390 / 844);

    h.views.showEvent(row);

    expect(h.fov()).toBeCloseTo(fitFovDeg(frame, 390 / 844), 9);
  });

  it('поворот экрана переставляет кадр парада без нового показа', () => {
    const h = harness();
    const frame = { halfWidthDeg: 22.5, halfHeightDeg: 0.6 };
    const row = eventRow(
      'planet-parade-2028',
      'mars',
      {
        jd: 2462067.1,
        timeScale: 1,
        paused: true,
        view: { kind: 'free', position: [0, 0, 0], yaw: 0, pitch: 0 },
      },
      2462067.1,
      frame,
    );
    h.setAspect(390 / 844);
    h.views.showEvent(row);
    const portraitFov = h.fov();
    expect(portraitFov).not.toBeNull();

    h.setAspect(1280 / 600);
    h.views.refit();

    // В ландшафте та же группа просит куда меньше: кадр подобрали заново.
    expect(h.fov()).not.toBe(portraitFov);
    expect(h.fov()).toBeCloseTo(fitFovDeg(frame, 1280 / 600), 9);
  });

  it('вид без группы возвращает поле зрения по умолчанию', () => {
    const h = harness();
    const row = eventRow(
      'planet-parade-2028',
      'mars',
      {
        jd: 2462067.1,
        timeScale: 1,
        paused: true,
        view: { kind: 'free', position: [0, 0, 0], yaw: 0, pitch: 0 },
      },
      2462067.1,
      { halfWidthDeg: 22.5, halfHeightDeg: 0.6 },
    );
    h.views.showEvent(row);
    expect(h.fov()).not.toBeNull();

    h.views.showFreeView({ jd: 2460000.5, paused: false });

    // null - знак сцене вернуть обычное поле: без него парад остался бы
    // раздвинутым на всех видах, показанных после него.
    expect(h.fov()).toBeNull();
  });

  it('вид с поверхности сбрасывает границы группы и поле зрения', () => {
    const h = harness();
    h.addBody('mars', new Vector3(2.28e8, 0, 0), 3390);
    h.setAspect(390 / 844);
    h.views.showEvent(
      eventRow(
        'planet-parade-2028',
        'mars',
        {
          jd: 2462067.1,
          timeScale: 1,
          paused: true,
          view: { kind: 'free', position: [0, 0, 0], yaw: 0, pitch: 0 },
        },
        2462067.1,
        { halfWidthDeg: 22.5, halfHeightDeg: 0.6 },
      ),
    );
    expect(h.fov()).not.toBeNull();

    const surface = eventRow('satellite-shadow-phobos', 'mars', {
      jd: 2460000.5,
      timeScale: 1 / 86_400,
      paused: false,
      view: { kind: 'free', position: [2.28e8, 3390, 0], yaw: 0, pitch: 45, host: 'mars' },
    });
    h.views.showEvent(surface);

    expect(h.fov()).toBeNull();
    h.views.refit();
    expect(h.fov()).toBeNull();
  });

  it('снятие границ группы возвращает поле и отключает повторный подбор на resize', () => {
    const h = harness();
    h.setAspect(390 / 844);
    h.views.showEvent(
      eventRow(
        'planet-parade-2028',
        'mars',
        {
          jd: 2462067.1,
          timeScale: 1,
          paused: true,
          view: { kind: 'free', position: [0, 0, 0], yaw: 0, pitch: 0 },
        },
        2462067.1,
        { halfWidthDeg: 22.5, halfHeightDeg: 0.6 },
      ),
    );
    expect(h.fov()).not.toBeNull();

    h.views.clearGroupFrame();
    expect(h.fov()).toBeNull();

    // Имитируем resize после ухода с парада: поле обязано остаться обычным.
    h.setAspect(320 / 900);
    h.views.refit();
    expect(h.fov()).toBeNull();
  });

  it('свободный вид снимает начатый перелёт и отпускает привязку', () => {
    const h = harness();
    const mars = h.addBody('mars', new Vector3(2.28e8, 0, 0), 3390);
    h.frame.lockTo(mars);
    h.orbit.engage(new Vector3(2.28e8, 0, 3 * mars.radius), mars.worldPosition);
    h.travel.start(mars, new Vector3(0, 0, 0), new Vector3(0, 0, 0));
    expect(h.travel.isActive).toBe(true);

    h.views.showFreeView({ paused: true });

    expect(h.travel.isActive).toBe(false);
    expect(h.frame.targetId).toBeNull();
    expect(h.orbit.isActive).toBe(false);
    expect(h.clock.paused).toBe(true);
    expect(h.marks).toEqual(['body:-', 'hint']);
  });

  describe('наблюдатель на планете', () => {
    const jdOf = (date: string) => julianDayFromDate(new Date(date));

    /**
     * Сцена, где тела живут настоящими положениями, а показу отдаются
     * поддельными мишенями - иначе пришлось бы заводить страницу. Положение у
     * мишени - тот же вектор, что считает `system.update`, поэтому «Юпитер уехал
     * по орбите» здесь делается одним вызовом, а не подделкой чисел.
     */
    function eclipseScene(): { h: Harness; host(id: string): TravelTarget; place(jd: number): void } {
      const system = new SolarSystem();
      const h = harness(null, system);
      const targets = new Map<string, TravelTarget>();

      return {
        h,
        host(id) {
          const target = targets.get(id);
          if (!target) throw new Error(`тела ${id} нет в поддельной сцене`);
          return target;
        },
        place(jd: number) {
          system.update(jd);
          for (const id of ['jupiter', 'io']) {
            const body = system.find(id);
            if (!body) throw new Error(`в сцене нет тела ${id}`);
            targets.set(id, h.addBody(id, body.worldPosition, body.visualRadius));
          }
        },
      };
    }

    /** Высота наблюдателя над поверхностью Юпитера, км. */
    function altitude(h: Harness, jupiter: TravelTarget): number {
      return h.flight.worldPosition.distanceTo(jupiter.worldPosition) - jupiter.radius;
    }

    it('готовый вид с поверхности привязывает систему отсчёта к планете наблюдателя', () => {
      const { h, place } = eclipseScene();
      place(jdOf(IO_MAXIMUM));

      h.views.showScenario('io-eclipse-from-jupiter');

      expect(h.frame.targetId).toBe('jupiter');
      // Орбитальный режим остаётся выключенным: он разворачивает взгляд на
      // центр планеты, а наблюдатель стоит под Солнцем и смотрит вверх.
      expect(h.orbit.isActive).toBe(false);
    });

    it('планета уходит по орбите - наблюдатель остаётся на своей высоте', () => {
      const { h, host, place } = eclipseScene();
      place(jdOf(IO_MAXIMUM));

      h.views.showScenario('io-eclipse-from-jupiter');
      const jupiter = host('jupiter');
      const before = altitude(h, jupiter);
      expect(Math.abs(before - OBSERVER_ALTITUDE_KM)).toBeLessThan(1);

      // Сутки сцены: Юпитер проезжает больше пятидесяти тысяч километров.
      // Без привязки камера осталась бы на месте, и планета ушла бы из-под
      // наблюдателя - ровно тот дефект, который здесь и проверяется.
      place(jdOf('2026-08-14T13:35:57Z'));
      h.frame.apply(h.flight.worldPosition);

      expect(Math.abs(altitude(h, jupiter) - before)).toBeLessThan(1);
    });

    it('вид зовёт на свою дату: тела переезжают на неё прежде, чем камера встанет на планету', () => {
      const { h, host, place } = eclipseScene();
      // Сцена живёт в декабре, готовый вид зовёт в август.
      place(jdOf('2026-12-19T00:00:00Z'));

      h.views.showScenario('io-eclipse-from-jupiter');
      // Кадр так, как он устроен в сцене: тела пересчитываются на дату часов,
      // после чего привязка догоняет камеру их переездом. Начни она от
      // декабрьского Юпитера - и этот переезд, сто пятьдесят миллионов
      // километров, утащил бы наблюдателя с планеты.
      place(jdOf(IO_MAXIMUM));
      h.frame.apply(h.flight.worldPosition);

      expect(h.frame.targetId, 'привязка не выдержала переезда между датами').toBe('jupiter');
      expect(Math.abs(altitude(h, host('jupiter')) - OBSERVER_ALTITUDE_KM)).toBeLessThan(1);
    });

    it('строка тени спутника ведёт наблюдателя на хозяина тени', () => {
      const h = harness();
      h.addBody('mars', new Vector3(2.28e8, 0, 0), 3390);
      const event = satelliteShadows('phobos', jdOf('2026-08-01'), jdOf('2026-08-10')).find(
        (row) => row.phase === 'annular',
      );
      if (!event) throw new Error('кольцеобразное прохождение Фобоса не найдено');

      h.views.showEvent(describeEvent(event));

      expect(h.frame.targetId).toBe('mars');
      expect(h.orbit.isActive).toBe(false);
    });

    it('ссылка наблюдателя на планете привязывает камеру к той же планете', () => {
      const { h, place } = eclipseScene();
      place(jdOf(IO_MAXIMUM));

      h.views.apply({
        view: {
          kind: 'free',
          position: [7.78e8, 0, 0],
          yaw: 12.5,
          pitch: 86,
          host: 'jupiter',
        },
      });

      expect(h.frame.targetId).toBe('jupiter');
    });

    it('хозяина нет в сцене - вид остаётся свободным', () => {
      const h = harness();
      h.frame.lockTo(h.addBody('mars', new Vector3(2.28e8, 0, 0), 3390));

      // Венера - тело настоящее, но в этой поддельной сцене её нет: держаться
      // не за что, и вид должен остаться свободным, а не повиснуть на пустоте.
      h.views.apply({
        view: { kind: 'free', position: [1e8, 0, 0], yaw: 0, pitch: 0, host: 'venus' },
      });

      expect(h.frame.targetId).toBeNull();
    });

    it('свободный вид без хозяина отпускает прежнюю привязку', () => {
      const h = harness();
      h.frame.lockTo(h.addBody('earth', new Vector3(1.5e8, 0, 0), 6371));

      h.views.apply({ view: { kind: 'free', position: [1.5e8, 0, 0], yaw: 0, pitch: 0 } });

      expect(h.frame.targetId).toBeNull();
    });

    it('адрес наблюдателя сохраняет планету, на которой он стоит', () => {
      const { h, place } = eclipseScene();
      place(jdOf(IO_MAXIMUM));
      h.views.showScenario('io-eclipse-from-jupiter');

      const view = h.views.read().view;
      // Привязка есть, орбитального режима нет - значит вид в адресе всё ещё
      // свободный: записывать его телом значило бы вернуть взгляд к планете.
      if (view?.kind !== 'free') throw new Error('вид с поверхности записан не свободным');
      expect(view.host).toBe('jupiter');

      const back = decodeSceneState(encodeSceneState({ jd: jdOf(IO_MAXIMUM), view }));
      if (back.view?.kind !== 'free') throw new Error('ссылка потеряла вид наблюдателя');
      expect(back.view.host).toBe('jupiter');
      expect(back.view.position).toEqual(view.position);
      expect(back.view.yaw).toBeCloseTo(view.yaw, 2);
      expect(back.view.pitch).toBeCloseTo(view.pitch, 2);
    });
  });

  it('пока открыто поздравление, дата в состоянии берётся из суток его раскладки', () => {
    const h = harness();
    h.setGreeting({ id: 'newyear', layoutJd: 2460000.5 });
    // Часы ушли за полночь суток раскладки: открытое до неё и скопированное
    // после дало бы ссылку с датой нового дня и камерой вчерашнего места.
    // Взять `jd` внутри тех же суток значило бы проверить ничего: там зажатие
    // ничего не меняет, и тест прошёл бы даже без вызова `greetingAddressJd`.
    h.clock.jd = 2460001.6;

    const state = h.views.read();

    expect(state.greeting).toBe('newyear');
    expect(state.jd).toBe(greetingAddressJd(2460000.5, 2460001.6));
    expect(state.jd, 'дата вышла из суток раскладки').not.toBe(2460001.6);
  });

  it('состояние со сцены и из адреса - один и тот же вид: ссылка не теряет ничего', () => {
    const h = harness();
    // Множитель - часть кадра (#252): без него та же ссылка вернула бы другие
    // видимые радиусы, а с ними и другой кадр.
    h.views.apply({ sizeExaggeration: 100 });
    h.clock.jd = 2460000.25;
    h.clock.timeScale = 30.44;
    h.clock.paused = true;
    const mars = h.addBody('mars', new Vector3(2.28e8, 0, 0), 3390);
    h.flight.placeLookingAt(new Vector3(2.28e8, 0, 3 * mars.radius), mars.worldPosition);
    h.frame.lockTo(mars);
    h.orbit.engage(h.flight.worldPosition, mars.worldPosition);

    const state = h.views.read();
    expect(state.language).toBeTruthy();
    expect(state.sizeExaggeration).toBe(100);

    // Круг «сцена - адрес - сцена»: то, что человек пересылает другому, должно
    // показывать то же самое. Скорость взята со ступени лестницы: адрес её
    // сохраняет, а промежуточное значение ползунка привязался бы к ближайшей.
    const search = encodeSceneState(state);
    const back = decodeSceneState(search);

    // Дата в адресе живёт секундами, поэтому она сравнивается с точностью до них.
    expect(back.jd).toBeCloseTo(state.jd ?? 0, 4);
    expect(back.timeScale).toBe(state.timeScale);
    expect(back.paused).toBe(true);
    expect(back.language).toBe(state.language);
    expect(back.view).toEqual(state.view);
    expect(search).toContain('m=100');
    expect(back.sizeExaggeration).toBe(100);
  });

  /*
   * Множитель размеров в ссылке (#252): от него зависят видимые радиусы тел,
   * орбиты спутников и положение Земли относительно барицентра, поэтому координаты
   * камеры из ссылки сняты при нём. Ставить множитель после камеры - значило бы
   * получить другой кадр.
   */
  it('множитель из ссылки встаёт до расстановки камеры: свободный вид', () => {
    const h = harness();
    const place = h.flight.placeLookingAt.bind(h.flight);
    h.flight.placeLookingAt = (position, target) => {
      h.marks.push('place');
      place(position, target);
    };
    const position = new Vector3(1e8, 2e7, -3e8);

    h.views.apply({
      sizeExaggeration: 100,
      view: { kind: 'free', position: [position.x, position.y, position.z], yaw: 90, pitch: 0 },
    });

    expect(h.marks).toEqual(['size:100', 'place']);
    expect(h.flight.worldPosition.distanceTo(position)).toBeLessThan(1e-6);
  });

  it('множитель из ссылки встаёт до расстановки камеры: вид вокруг тела', () => {
    const h = harness();
    const earth = h.addBody('earth', new Vector3(1.5e8, 0, 0), 6371);
    const place = h.flight.placeLookingAt.bind(h.flight);
    h.flight.placeLookingAt = (position, target) => {
      h.marks.push('place');
      place(position, target);
    };

    h.views.apply({
      sizeExaggeration: 1000,
      view: { kind: 'body', body: 'earth', radii: 3, azimuth: 0, elevation: 0 },
    });

    // Мок масштабирует радиус цели в setSizeExaggeration: расстояние 3 * 6371 * 1000
    // доказывает, что множитель применён ДО расстановки камеры, а не после.
    expect(h.marks).toEqual(['size:1000', 'place', 'body:earth']);
    expect(h.flight.worldPosition.distanceTo(earth.worldPosition)).toBeCloseTo(3 * 6371 * 1000, 0);
  });

  it('ссылка без множителя оставляет его как есть', () => {
    const h = harness();
    const position = new Vector3(1e8, 2e7, -3e8);

    h.views.apply({ view: { kind: 'free', position: [position.x, position.y, position.z], yaw: 0, pitch: 0 } });

    expect(h.marks.filter((mark) => mark.startsWith('size:'))).toEqual([]);
  });

  it('множитель в состоянии без вида всё равно восстанавливается', () => {
    const h = harness();

    h.views.apply({ sizeExaggeration: 10 });

    expect(h.marks).toEqual(['size:10']);
    expect(h.views.read().sizeExaggeration).toBe(10);
  });

  it('каждый готовый вид показывает то тело, которое у него записано', () => {
    const h = harness();
    for (const scenario of SCENARIOS) {
      h.addBody(scenario.body, new Vector3(5e8, 0, 0), 5e4);
      h.views.showScenario(scenario.id);
      // Вид с поверхности никуда не летит: наблюдатель стоит на самой планете,
      // камера ставится в точку под осью тени напрямую, как по ссылке.
      if (scenario.state.view.kind === 'free') {
        expect(h.travel.targetId, scenario.id).toBeNull();
        expect(h.clock.jd, scenario.id).toBeCloseTo(scenario.state.jd!, 6);
      } else {
        expect(h.travel.targetId, scenario.id).toBe(scenario.body);
      }
      expect(h.marks).toContain(`scenario:${scenario.id}`);
    }
  });
});
