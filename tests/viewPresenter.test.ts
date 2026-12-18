import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { AimLock } from '../src/camera/aimLock';
import { FlightControls } from '../src/camera/flight';
import { ReferenceFrame } from '../src/camera/frame';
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
import { conjunctions, planetParades, transits } from '../src/physics/events';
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
  let greeting = greeting0;
  let exposureDistance = -1;
  let exaggeration = 1;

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
    resetBodySizes: () => {
      marks.push('sizes:reset');
      system?.setSizeExaggeration(1);
    },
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
    sizeExaggeration: () => exaggeration,
    setSizeExaggeration: (value) => {
      // Слово в порядке важнее значения: порядок и есть договорённость
      // «множитель до камеры».
      marks.push(`size:${value}`);
      exaggeration = value;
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
    addBody(id, worldPosition, radius) {
      const target: TravelTarget = { id, name: id, worldPosition, radius };
      bodies.set(id, target);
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

  /*
   * Множитель размеров в ссылке (#252): от него зависят видимые радиусы тел,
   * орбиты спутников и положение Земли относительно барицентра, поэтому координаты
   * камеры из ссылки сняты при нём. Ставить множитель после камеры - значило бы
   * получить другой кадр: тот же свободный полёт оказался бы внутри планеты или
   * в десятках радиусов от неё.
   */

  /** Записывать в порядок и саму постановку камеры, затемняя метод на экземпляре. */
  function watchPlacement(h: Harness): void {
    const place = h.flight.placeLookingAt.bind(h.flight);
    h.flight.placeLookingAt = (position, target) => {
      h.marks.push('place');
      place(position, target);
    };
  }

  it('множитель из ссылки встаёт до расстановки камеры: свободный вид', () => {
    const h = harness();
    watchPlacement(h);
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
    watchPlacement(h);

    h.views.apply({
      sizeExaggeration: 1000,
      view: { kind: 'body', body: 'earth', radii: 3, azimuth: 0, elevation: 0 },
    });

    // Камера в 3 видимых радиусах: множитель уже учтён там, где он учтён был.
    expect(h.marks).toEqual(['size:1000', 'place', 'body:earth']);
    expect(h.flight.worldPosition.distanceTo(earth.worldPosition)).toBeCloseTo(3 * 6371, 0);
  });

  it('ссылка без множителя оставляет его как есть', () => {
    const h = harness();
    const position = new Vector3(1e8, 2e7, -3e8);

    h.views.apply({ view: { kind: 'free', position: [position.x, position.y, position.z], yaw: 0, pitch: 0 } });

    expect(h.marks.filter((mark) => mark.startsWith('size:'))).toEqual([]);
  });

  it('множитель в состоянии без вида всё равно восстанавливается', () => {
    const h = harness();
    watchPlacement(h);

    h.views.apply({ sizeExaggeration: 10 });

    expect(h.marks).toEqual(['size:10']);
    expect(h.views.read().sizeExaggeration).toBe(10);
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
      'sizes:reset',
      'body:-',
      'hint',
      'scenario:-',
      'event:great-conjunction',
    ]);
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

  it('пока открыто поздравление, дата в состоянии берётся из суток его раскладки', () => {
    const h = harness();
    h.setGreeting({ id: 'newyear', layoutJd: 2460000.5 });
    h.clock.jd = 2460000.9;

    const state = h.views.read();

    expect(state.greeting).toBe('newyear');
    expect(state.jd).toBe(greetingAddressJd(2460000.5, 2460000.9));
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
