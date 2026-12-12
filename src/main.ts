import { Euler, Quaternion, Vector3 } from 'three';

import { FlightControls } from './camera/flight';
import { framingPosition } from './camera/framing';
import { DEFAULT_TIME_SCALE, SimClock, WallClockFollower } from './core/clock';
import { FloatingOrigin } from './core/floatingOrigin';
import { RenderLoop } from './core/loop';
import { AdaptiveQuality } from './core/quality';
import { Viewport } from './core/renderer';
import { fittingWidth } from './core/inscription';
import { decodeSceneState, encodeSceneState } from './core/sceneState';
import type { BodyView, SceneState } from './core/sceneState';
import { AU, DEG, dateFromJulianDay } from './core/units';
import { SCENARIOS, scenarioById } from './data/scenarios';
import { EVENT_WINDOW_YEARS, coveredUntil, upcomingEventsInBackground } from './data/events';
import {
  GREETING_TIME_SCALE,
  greetingAddressJd,
  greetingById,
  greetingLayout,
  greetingView,
} from './data/greetings';
import type { EventRow } from './data/events';
import { kindOf, listOrder } from './data/targets';
import { AdaptiveExposure } from './lighting/exposure';
import { SceneLuminance } from './lighting/sceneLuminance';
import { OrbitLines } from './scene/orbits';
import { AsteroidBelt } from './scene/asteroids';
import { CometTails } from './scene/comet';
import { SatelliteOrbits } from './scene/satelliteOrbits';
import { ConstellationLines } from './scene/constellations';
import { InscriptionView } from './scene/inscription';
import { MilkyWay } from './scene/milkyWay';
import { Starfield } from './scene/starfield';
import { Sun } from './scene/sun';
import { SIZE_PRESETS, SolarSystem } from './scene/system';
import { ReferenceFrame } from './camera/frame';
import { OrbitControls } from './camera/orbit';
import { TravelController } from './camera/travel';
import { AimLock } from './camera/aimLock';
import { TourController } from './camera/tour';
import { BodyCard, type CardSource } from './ui/bodyCard';
import { BodyList } from './ui/bodyList';
import { HelpPanel, hintText } from './ui/help';
import { bodyName, language, onLanguageChange, setLanguage, strings, type Language } from './i18n';
import { pickLanguage, readStoredLanguage, storeLanguage } from './i18n/language';
import { LanguageSwitch } from './ui/languageSwitch';
import { isTouchPrimary } from './ui/pointerKind';
import { SupportPanel } from './ui/support';
import { DatePanel } from './ui/datePanel';
import { ScenarioList } from './ui/scenarioList';
import { EventList } from './ui/eventList';
import { GreetingCard } from './ui/greetingCard';
import { TimeSlider } from './ui/timeSlider';
import { TourButton } from './ui/tourButton';
import { SnapshotButton, saveCanvasPng, snapshotFileName } from './ui/snapshotButton';
import { Hud } from './ui/hud';
import { LabelLayer } from './ui/labels';
import { SkyLabels } from './ui/skyLabels';
import { bindSceneInput } from './ui/input';
import { createSourceLink } from './ui/sourceLink';
import { StartupGuard, watchContextLoss } from './ui/startup';

const container = document.getElementById('viewport');
const hudElement = document.getElementById('hud');
const overlayElement = document.getElementById('overlay');
const panelElement = document.getElementById('panel');
const loaderElement = document.getElementById('loader');
const hintElement = document.getElementById('hint');

/**
 * Сторож запуска - первым делом: исключение где угодно ниже, до первого
 * кадра, иначе оставило бы заставку на экране навсегда.
 */
const startup = new StartupGuard(loaderElement);

if (!container || !hudElement || !overlayElement || !panelElement) {
  throw new Error('Разметка страницы не найдена');
}

/**
 * Состояние из адреса страницы читается до всего остального.
 *
 * Иначе сцена успела бы завестись на сегодняшнем числе и прыгнуть на дату
 * из ссылки уже на глазах у зрителя - а он открывал ссылку затем, чтобы
 * увидеть сразу тот кадр, которым с ним поделились.
 */
const initialState = decodeSceneState(window.location.search);

/**
 * Язык выбирается следом, и тоже до всего остального: каждая панель пишет
 * свои подписи при создании, и созданная раньше выбора успела бы показаться
 * на чужом языке. Старшинство - ссылка, прошлый выбор, браузер: см.
 * `pickLanguage`.
 */
setLanguage(
  pickLanguage({
    fromAddress: initialState.language,
    stored: readStoredLanguage(),
    browser: navigator.languages?.length ? navigator.languages : [navigator.language],
  }),
);

/**
 * То, что написано в самой разметке страницы, а не собрано сценой: язык
 * документа, заголовок вкладки, описание для поисковиков и надпись заставки.
 * Язык документа нужен не для красоты: по нему экранный диктор выбирает
 * произношение, а браузер - переносы и предложение перевести страницу.
 */
function applyDocumentLanguage(): void {
  const words = strings().page;
  document.documentElement.lang = language();
  document.title = words.title;
  document.querySelector('meta[name="description"]')?.setAttribute('content', words.description);
  const loaderTitle = loaderElement?.querySelector('.title');
  if (loaderTitle) loaderTitle.textContent = words.title;
}

applyDocumentLanguage();
onLanguageChange(applyDocumentLanguage);

/**
 * Рендерер - после выбора языка: без WebGL он бросает исключение, и сторож
 * запуска должен объяснить это на языке посетителя.
 */
const viewport = new Viewport({ container });
watchContextLoss(viewport.renderer.domElement, document.body);

/**
 * Язык, выбранный переключателем. Запоминается только он: язык из ссылки -
 * выбор того, кто её прислал, а не того, кто открыл, и навязывать его
 * следующему визиту незачем.
 */
function pickUserLanguage(next: Language): void {
  storeLanguage(next);
  setLanguage(next);
}

const clock = new SimClock(
  initialState.jd === undefined ? new Date() : dateFromJulianDay(initialState.jd),
  initialState.timeScale ?? DEFAULT_TIME_SCALE,
);
clock.paused = initialState.paused ?? false;

// Сцена «сейчас» в реальном времени не отстаёт от часов после фоновой
// вкладки: пока вкладка скрыта, кадров нет и время сцены стоит (#201).
const wallClock = new WallClockFollower(clock);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) wallClock.hidden(Date.now());
  else wallClock.shown(Date.now());
});

const origin = new FloatingOrigin();
const exposure = new AdaptiveExposure();
/** Замер яркости кадра - им экспозиция узнаёт, на что направлена камера. */
const luminance = new SceneLuminance();
const hud = new Hud(hudElement);

const sun = new Sun();
viewport.scene.add(sun.group);
origin.track(sun.group, sun.worldPosition);

const system = new SolarSystem();
viewport.scene.add(system.root);
viewport.scene.add(system.pointLayer);
for (const body of system.bodies) origin.track(body.group, body.worldPosition);

const orbits = new OrbitLines(clock.jd);
viewport.scene.add(orbits.group);
origin.track(orbits.group, orbits.worldPosition);

// Орбиты спутников привязаны не к Солнцу, а каждая к своей планете:
// плавающее начало ведёт их группы по тем же векторам, по которым сцена
// расставляет сами планеты.
const satelliteOrbits = new SatelliteOrbits(system, clock.jd);
viewport.scene.add(satelliteOrbits.group);
for (const { group, worldPosition } of satelliteOrbits.groups) {
  origin.track(group, worldPosition);
}

// Малые тела: пояс, троянцы Юпитера и околоземные. Группа привязана к
// Солнцу, как и линии гелиоцентрических орбит.
const asteroids = new AsteroidBelt();
viewport.scene.add(asteroids.group);
origin.track(asteroids.group, asteroids.worldPosition);

// Хвосты кометы. Геометрия у них относительно ядра, поэтому плавающее начало
// ведёт группу по мировому положению самой кометы, а не Солнца.
const halley = system.find('halley');
/** Положение камеры относительно ядра - ленты поворачиваются по нему. */
const cometCamera = new Vector3();
const cometTails = halley?.definition.orbit ? new CometTails(halley.definition.orbit) : null;
if (cometTails && halley) {
  viewport.scene.add(cometTails.group);
  origin.track(cometTails.group, halley.worldPosition);
}

// Млечный Путь добавляется раньше звёзд: он позади них и всего остального.
const milkyWay = new MilkyWay();
viewport.scene.add(milkyWay.mesh);

const starfield = new Starfield();
viewport.scene.add(starfield.points);

// Звёзды и астероиды - точки, размер которых задан в пикселях буфера. Без
// этого после переезда окна на экран с другой плотностью или после среза
// разрешения качеством они оставались в прежнем масштабе.
viewport.onPixelRatio((ratio) => {
  starfield.setPixelRatio(ratio);
  asteroids.setPixelRatio(ratio);
});

// Разметка неба: линии созвездий и имена звёзд. По умолчанию выключена -
// небо сначала показывают как небо, а разбирают по фигурам уже потом.
const constellations = new ConstellationLines();
viewport.scene.add(constellations.lines);

const inscription = new InscriptionView(starfield.points.material);
viewport.scene.add(inscription.group);

system.update(clock.jd);

// Стартовый кадр: над плоскостью эклиптики, откуда видны орбиты внутренних
// планет и Солнце занимает несколько градусов.
const flight = new FlightControls(viewport.renderer.domElement);
flight.placeLookingAt(new Vector3(0.28 * AU, 0.09 * AU, 0.2 * AU), sun.worldPosition);
exposure.reset(flight.worldPosition.length());

/**
 * Единый список целей.
 *
 * Одна и та же таблица обслуживает подписи, выбор курсором, список тел и
 * перелёт. Развести их по отдельным спискам означало бы четыре места, где
 * тело может отсутствовать по недосмотру, и рассинхронизацию между тем, что
 * подписано, и тем, по чему можно кликнуть.
 *
 * Позиции берутся прямо из групп сцены: те уже пересчитаны плавающим началом
 * координат, то есть заданы относительно камеры - ровно то, что нужно проекции.
 */
interface Target {
  readonly id: string;
  /** Имя на текущем языке - читается заново при каждом обращении. */
  readonly name: string;
  /** Пометка в списке: звезда, планета, спутник - тоже на текущем языке. */
  readonly kind: string;
  readonly color: number;
  /** Мировая позиция, км. */
  readonly worldPosition: Vector3;
  /** Позиция в координатах сцены - камера в начале координат, км. */
  readonly renderPosition: Vector3;
  /** Видимый радиус, км. */
  readonly radius: number;
  isDrawn(): boolean;
}

const targets: Target[] = [
  {
    id: 'sun',
    get name() {
      return bodyName('sun');
    },
    get kind() {
      return kindOf('sun');
    },
    color: 0xffd9a0,
    worldPosition: sun.worldPosition,
    renderPosition: sun.group.position,
    get radius() {
      return sun.visualRadius;
    },
    isDrawn: () => true,
  },
  ...system.bodies.map((body) => ({
    id: body.definition.id,
    get name() {
      return bodyName(body.definition.id);
    },
    get kind() {
      return kindOf(body.definition.id);
    },
    color: body.definition.color,
    worldPosition: body.worldPosition,
    renderPosition: body.group.position,
    get radius() {
      return body.visualRadius;
    },
    isDrawn: () => body.point.drawn,
  })),
];

/** Порядок в списке выводится из определений тел, см. data/targets.ts. */
const LIST_ORDER = listOrder();

function findTarget(id: string): Target | undefined {
  return targets.find((target) => target.id === id);
}

const travel = new TravelController();
const frame = new ReferenceFrame();
const aim = new AimLock();
const orbit = new OrbitControls();
const tour = new TourController(travel, orbit, flyTo, (text) => {
  if (hintElement) {
    if (text) {
      hintElement.textContent = text;
      hintElement.classList.remove('hidden');
    } else {
      hintElement.classList.add('hidden');
    }
  }
});

/**
 * Перелёт к телу, выбранному зрителем.
 *
 * Выбор - это зритель взял управление на себя, и экскурсия на этом кончается:
 * иначе она досмотрела бы свою остановку и увела камеру от того, что он
 * выбрал. Кончается она раньше, чем начнётся перелёт: так её отмена гасит
 * только её собственный перелёт, а не тот, что заказан сейчас.
 *
 * Сама экскурсия летает через `flyTo`, а не сюда, - иначе она обрывала бы
 * себя на первой же остановке. Всем остальным, кто ведёт камеру к телу по
 * щелчку человека, нужна именно эта функция, и поэтому у неё короткое имя.
 */
function travelTo(id: string): void {
  tour.cancel();
  flyTo(id);
}

/** Перелёт к телу, ничего не знающий о том, кто его заказал. */
function flyTo(id: string): void {
  const target = findTarget(id);
  if (!target) return;

  // Старую привязку надо отпустить сразу: пока летим к Урану, тащиться вместе
  // с Землёй незачем - это увело бы камеру с рассчитанной траектории.
  frame.release();
  orbit.release();
  // Выбрана другая цель - прежний захват кончился вместе с прежним выбором.
  aim.release();
  travel.start(target, flight.worldPosition, sun.worldPosition);
  bodyList.setActive(id);
  scenarioList.setActive(null);
  hintElement?.classList.add('hidden');
}

function frameTargetName(): string | null {
  const id = frame.targetId;
  return id ? (findTarget(id)?.name ?? null) : null;
}

/** Имя захваченного тела - для HUD. */
function aimTargetName(): string | null {
  const id = aim.targetId;
  return id ? (findTarget(id)?.name ?? null) : null;
}

/**
 * Захватить тело - или отпустить захваченное.
 *
 * Что захватывать, решает не эта функция целиком: ввод передаёт сюда тело под
 * прицелом или под курсором, и оно главное. Не показали ни на что - берём то,
 * вокруг которого стоим: после осмотра планеты человек чаще всего трогает
 * рули, чтобы отлететь и посмотреть на неё со стороны, а не чтобы потерять её
 * из виду. Не нашлось и его - остаётся снять захват, если он был; иначе
 * захват было бы нечем выключить, стоя в пустоте.
 */
function toggleAimLock(id: string | null): void {
  const wanted = id ?? frame.targetId ?? aim.targetId;
  if (wanted) aim.toggle(wanted);
}

/**
 * Куда смотрит сцена прямо сейчас - в том виде, в каком это пишется в адрес.
 *
 * Пока камера привязана к телу, вид описывается телом, расстоянием в его
 * радиусах и двумя углами: такая запись переживает смену даты, потому что
 * тело к тому времени уедет по орбите, а вид останется прежним. В свободном
 * полёте привязки нет, и остаётся записать мировые координаты и направление
 * взгляда. Посреди перелёта вид тоже свободный: орбитальный режим ещё не
 * включён, и врать про привязку было бы хуже, чем записать честную точку.
 */
function readSceneState(): SceneState {
  const state: SceneState = {
    // Пока открыто поздравление, дата не уходит из суток его раскладки: по
    // ссылке, снятой после полуночи UT, надпись встаёт туда же, куда смотрит
    // камера из ссылки.
    jd: activeGreeting ? greetingAddressJd(activeGreeting.layoutJd, clock.jd) : clock.jd,
    timeScale: clock.timeScale,
    paused: clock.paused,
    language: language(),
  };
  if (activeGreeting) state.greeting = activeGreeting.id;

  const held = frame.targetId ? findTarget(frame.targetId) : undefined;

  if (held && orbit.isActive && !travel.isActive) {
    state.view = {
      kind: 'body',
      body: held.id,
      // Радиусы видимые, а не настоящие: множитель размеров меняет и то, и
      // другое, но сохранить надо картинку - насколько крупным тело в кадре.
      radii: orbit.radius / Math.max(held.radius, 1e-6),
      azimuth: orbit.azimuthAngle / DEG,
      elevation: orbit.elevationAngle / DEG,
    };

    return state;
  }

  cameraEuler.setFromQuaternion(flight.quaternion, 'YXZ');
  state.view = {
    kind: 'free',
    position: [flight.worldPosition.x, flight.worldPosition.y, flight.worldPosition.z],
    yaw: cameraEuler.y / DEG,
    pitch: cameraEuler.x / DEG,
  };

  return state;
}

/**
 * Поставить сцену в состояние из ссылки - сразу, без перелёта.
 *
 * Перелёт здесь был бы кино вместо обещанного кадра: человек открыл ссылку
 * «смотри, вот затмение», а ему семь секунд показывают дорогу к нему.
 */
function applySceneState(state: SceneState): void {
  const { view } = state;
  if (!view) return;

  if (view.kind === 'body') {
    const target = findTarget(view.body);
    if (!target) return;

    const distance = view.radii * Math.max(target.radius, 1e-6);

    directionFromAngles(view.azimuth, view.elevation, scratchOffset)
      .multiplyScalar(distance)
      .add(target.worldPosition);

    flight.placeLookingAt(scratchOffset, target.worldPosition);
    frame.lockTo(target);
    aim.release();
    orbit.engage(flight.worldPosition, target.worldPosition);
    bodyList.setActive(target.id);
    exposure.reset(flight.worldPosition.length());

    return;
  }

  scratchPosition.set(view.position[0], view.position[1], view.position[2]);
  cameraEuler.set(view.pitch * DEG, view.yaw * DEG, 0, 'YXZ');
  cameraOrientation.setFromEuler(cameraEuler);

  // Точка взгляда вместо углов: камера умеет вставать «отсюда - туда», и
  // заводить ради ссылки второй способ её ставить незачем. Миллион километров
  // вперёд - достаточно далеко, чтобы направление не зависело от этой длины.
  scratchOffset
    .set(0, 0, -1)
    .applyQuaternion(cameraOrientation)
    .multiplyScalar(1e6)
    .add(scratchPosition);

  flight.placeLookingAt(scratchPosition, scratchOffset);
  exposure.reset(flight.worldPosition.length());
}

/**
 * Направление от тела по азимуту и возвышению.
 *
 * Соглашение то же, по которому орбитальный режим раскладывает смещение
 * камеры на углы: азимут отсчитывается от оси z, возвышение - от плоскости.
 * Общая функция затем, чтобы ссылка и готовые виды не разошлись в трактовке
 * одних и тех же двух чисел.
 */
function directionFromAngles(azimuth: number, elevation: number, out: Vector3): Vector3 {
  const az = azimuth * DEG;
  const el = elevation * DEG;

  return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
}

/**
 * Поздравление на экране: пока плашка открыта, его имя живёт в адресе.
 * Экскурсия и готовые виды его убирают - это зритель взял управление.
 * Рядом - момент, на который разложена надпись: место считается по его
 * суткам UT, и дату в адресе держат в этих сутках.
 */
let activeGreeting: { id: string; layoutJd: number } | null = null;
let greetingCard: GreetingCard | null = null;

function dismissGreeting(): void {
  greetingCard?.close();
  inscription.clear();
}

/**
 * @param fromLink что из ссылки старше поздравления: камера и скорость времени.
 *   Человек облетел надпись, сменил скорость и перезагрузил страницу - ему
 *   возвращается его вид, а не вид поздравления.
 */
function openGreeting(id: string, fromLink: { view: boolean; timeScale: boolean }): void {
  const greeting = greetingById(id);
  if (!greeting) return;

  // Ширина надписи - по кадру, иначе на портретном телефоне от слова остаётся
  // середина. Угол берётся базовый: варп-перелёт раздвигает его лишь на время.
  // Кадр меняет только размер букв, место одно на все экраны: камера из
  // ссылки, снятой на ноутбуке, и на телефоне смотрит на надпись.
  const width = fittingWidth(viewport.baseFov * DEG, viewport.camera.aspect);
  const layout = greetingLayout(greeting, clock.jd, width);
  inscription.show(layout);
  // Сразу, до первого кадра: иначе линии успели бы мелькнуть во всю яркость,
  // не уравненные экспозицией и не спрятанные в начало проявления.
  inscription.update(0, viewport.camera.position, viewport.exposure);
  activeGreeting = { id, layoutJd: clock.jd };
  hintElement?.classList.add('hidden');
  greetingCard = new GreetingCard(document.body, greeting, () => {
    activeGreeting = null;
    greetingCard = null;
    // Плашка занимала место подсказки только на время поздравления. Во время
    // экскурсии подсказкой распоряжается она сама, и мешать ей незачем.
    if (!tour.isActive) hintElement?.classList.remove('hidden');
  });

  if (!fromLink.timeScale) clock.timeScale = GREETING_TIME_SCALE;
  if (!fromLink.view) showFreeView({ view: greetingView(layout.placement.centre, clock.jd), paused: clock.paused });
}

/**
 * Показать готовый вид.
 *
 * Дата и скорость времени ставятся рывком, а камера летит: анимировать
 * календарь нечем, да и незачем - «Кольца Сатурна с ребра» без нужной даты
 * просто не кольца с ребра. Точка прибытия у вида своя: обычный перелёт
 * встаёт в 3.4 радиуса с освещённой стороны, и этим углом ребра колец не
 * покажешь.
 */
function showScenario(id: string): void {
  dismissGreeting();
  const scenario = scenarioById(id);
  if (!scenario) return;

  // Вид выбирает зритель - как и тело, см. travelTo.
  tour.cancel();
  if (!showView(scenario.body, scenario.state)) return;
  scenarioList.setActive(id);
  eventList.setActive(null);
}

/**
 * Показать событие из списка ближайших.
 *
 * Отличий от готового вида нет вовсе - и это не совпадение: событие тоже
 * описано датой, телом и двумя углами. Разница только в том, откуда взялись
 * числа: у вида они записаны в коде, у события посчитаны по эфемеридам.
 */
function showEvent(row: EventRow): void {
  dismissGreeting();
  // Событие выбирает зритель - как и тело, см. travelTo.
  tour.cancel();
  if (row.state.view.kind === 'free') {
    showFreeView(row.state);
  } else if (!showView(row.body, { ...row.state, view: row.state.view })) {
    return;
  }

  scenarioList.setActive(null);
  eventList.setActive(row.id);
}

/**
 * Показать событие, у которого нет тела-цели.
 *
 * Такой один - парад планет: смотреть на него надо с Земли наружу, и лететь
 * при этом некуда. Камера просто встаёт в точку и разворачивается, тем же
 * способом, каким сцена восстанавливается по ссылке.
 */
function showFreeView(state: SceneState): void {
  if (state.jd !== undefined) clock.jd = state.jd;
  if (state.timeScale !== undefined) clock.timeScale = state.timeScale;
  clock.paused = state.paused ?? false;

  travel.cancel();
  frame.release();
  orbit.release();
  aim.release();
  applySceneState(state);

  bodyList.setActive(null);
  hintElement?.classList.add('hidden');
}

/**
 * Поставить дату и увести камеру к телу под нужным углом.
 *
 * @returns удалось ли: тела с таким именем в сцене может и не быть
 */
function showView(bodyId: string, state: SceneState & { view: BodyView }): boolean {
  const target = findTarget(bodyId);
  if (!target) return false;

  if (state.jd !== undefined) clock.jd = state.jd;
  if (state.timeScale !== undefined) clock.timeScale = state.timeScale;
  clock.paused = state.paused ?? false;

  // Тела переедут на новую дату только со следующим кадром. Ни точке прибытия,
  // ни началу перелёта это не вредит: и то и другое перелёт отсчитывает от
  // положения цели в своём кадре, а не от замера, снятого здесь (#226).
  frame.release();
  orbit.release();
  aim.release();
  travel.start(target, flight.worldPosition, sun.worldPosition, {
    direction: directionFromAngles(state.view.azimuth, state.view.elevation, scratchOffset),
    distance: state.view.radii * Math.max(target.radius, 1e-6),
  });

  bodyList.setActive(target.id);
  hintElement?.classList.add('hidden');
  return true;
}

/** Рабочие объекты для чтения и применения вида - чтобы не сорить в кадровом цикле. */
const cameraEuler = new Euler();
const cameraOrientation = new Quaternion();
const scratchOffset = new Vector3();
const scratchPosition = new Vector3();

/**
 * Адрес переписывается на месте, а не добавляется в историю.
 *
 * `pushState` превратил бы кнопку «назад» в отмену каждого поворота мыши.
 * Раз в полсекунды и только при изменении: чаще незачем, а браузеры считают
 * слишком частую правку адреса злоупотреблением и начинают её глушить.
 */
const URL_UPDATE_PERIOD = 0.5;
let urlAge = 0;
let urlSearch = '';

function updateAddress(dt: number): void {
  urlAge += dt;
  if (urlAge < URL_UPDATE_PERIOD) return;
  urlAge = 0;

  const search = encodeSceneState(readSceneState());
  if (search === urlSearch) return;

  urlSearch = search;
  window.history.replaceState(null, '', `${window.location.pathname}?${search}`);
}


const labels = new LabelLayer(overlayElement, targets, travelTo);
const skyLabels = new SkyLabels(overlayElement);

const bodyList = new BodyList(
  panelElement,
  LIST_ORDER.map((id) => findTarget(id))
    .filter((target): target is Target => target !== undefined)
    .map((target) => ({
      id: target.id,
      // Через цель, а не копией: имя и род меняются вместе с языком.
      get name() {
        return target.name;
      },
      get kind() {
        return target.kind;
      },
      color: target.color,
      // Расстояние до поверхности, а не до центра: именно оно осмысленно,
      // когда стоишь в трёх радиусах от Юпитера.
      distance: () => target.worldPosition.distanceTo(flight.worldPosition) - target.radius,
    })),
  travelTo,
);

/**
 * Карточка тела живёт в той же колонке, что и список, и показывает то тело,
 * к которому летим или рядом с которым стоим.
 */
const bodyCard = new BodyCard(bodyList.column, showScenario);

function cardSourceFor(id: string | null): CardSource | null {
  const target = id ? findTarget(id) : undefined;
  if (!target) return null;

  return {
    id: target.id,
    get name() {
      return target.name;
    },
    get kind() {
      return target.kind;
    },
    distanceToCamera: () => target.worldPosition.distanceTo(flight.worldPosition) - target.radius,
    distanceToSun: () => target.worldPosition.length(),
    // Число берётся из сцены, а не считается здесь заново: там оно уже
    // посчитано для шейдера колец, и карточка обязана объяснять ровно тот
    // кадр, который человек видит.
    ringSunElevationDeg: () => {
      const body = system.find(target.id);
      return body?.rings ? body.ringSunElevation : null;
    },
  };
}

/*
 * Кнопки справки и поддержки встают над списком тел, в той же колонке и в том
 * же виде. Обе панели занимают середину экрана, поэтому открытие одной
 * закрывает другую - иначе карточки легли бы одна поверх другой.
 *
 * Порядок создания задаёт порядок кнопок: обе кладут свою через `prepend`, и
 * каждая следующая встаёт выше предыдущей. Сверху вниз получается
 * «Поддержать», «Справка», «Тела».
 */
const help = new HelpPanel(panelElement, bodyList.column, () => support.setOpen(false));
const support = new SupportPanel(panelElement, bodyList.column, () => help.setOpen(false));
let needsSnapshot = false;
/**
 * Просьба о снимке - от кнопки или от клавиши `K`.
 *
 * Поднимает флаг и только: сам снимок делается ниже, в кадровом цикле,
 * сразу после отрисовки, пока буфер WebGL ещё не очищен.
 */
function requestSnapshot(): void {
  needsSnapshot = true;
}
const snapshotButton = new SnapshotButton(bodyList.column, requestSnapshot);
const tourButton = new TourButton(bodyList.column, () => {
  if (tour.isActive) {
    tour.cancel();
  } else {
    help.setOpen(false);
    support.setOpen(false);
    tour.start();
  }
});

// Ссылка на исходники - последней кнопкой, но до списка тел: тот раскрывается
// вниз, и кнопка под ним оказалась бы то у края экрана, то посреди списка.
//
// Переключатель языка стоит с ней в одном ряду, а не отдельной кнопкой под
// ней. Колонка кнопок на ноутбучном экране и так съедает почти всю высоту, и
// девятая кнопка отняла бы у списка тел ещё одну строку, а обе эти кнопки
// узкие и в ряд помещаются свободно.
const bottomRow = document.createElement('div');
bottomRow.className = 'column-row';
bottomRow.append(new LanguageSwitch(pickUserLanguage).element, createSourceLink());
bodyList.column.insertBefore(bottomRow, bodyList.column.querySelector('.bodies-list'));

/*
 * Справка открыта на старте. Сцена не объясняет себя сама: мышь здесь надо
 * сначала захватить кликом, перелёт делается кликом по телу, а время течёт со
 * скоростью, которую нужно уметь менять. Один Esc закрывает справку - цена
 * ошибки для того, кто и так всё знает, невелика.
 */
help.setOpen(true);

const timeSliderContainer = document.getElementById('time-slider-container');
const timeSlider = timeSliderContainer ? new TimeSlider(timeSliderContainer, clock) : null;

const datePanelContainer = document.getElementById('date-panel-container');
const datePanel = datePanelContainer ? new DatePanel(datePanelContainer, clock) : null;

/**
 * Ближайшие события. Список считается в фоновом потоке при первом открытии и
 * держится, пока дата сцены не ушла за край окна поиска: пересчитывать его на
 * каждый шаг времени незачем, а тратить поиск при загрузке страницы - незачем
 * тем более.
 */
let eventWindowStart = clock.jd;
let eventCache: readonly EventRow[] | null = null;
/** До какого момента найденного хватает (см. coveredUntil). */
let eventCoveredJd = Infinity;
/** Поиск, который идёт сейчас: второй такой же, пока он не кончился, не нужен. */
let eventSearch: Promise<readonly EventRow[]> | null = null;
/** Когда начат последний поиск, мс настенного времени. */
let eventSearchStarted = -Infinity;

/**
 * Чаще этого список не пересчитывается, мс. На скорости 20 лет в секунду
 * пятилетнее окно проходится за четверть секунды, и без предела поиск шёл бы
 * непрерывно, а строки менялись бы быстрее, чем их можно прочесть.
 */
const EVENT_RESEARCH_MS = 3000;

function loadEvents(): Promise<readonly EventRow[]> {
  if (eventCache) return Promise.resolve(eventCache);
  if (!eventSearch) {
    const start = clock.jd;
    eventSearchStarted = performance.now();
    eventSearch = upcomingEventsInBackground(start).then((rows) => {
      eventWindowStart = start;
      eventCache = rows;
      eventCoveredJd = coveredUntil(rows);
      eventSearch = null;
      return rows;
    });
  }
  return eventSearch;
}

const eventList: EventList = new EventList(bodyList.column, loadEvents, showEvent, () => clock.jd);

/**
 * Список событий устарел, если дата сцены вышла за окно, по которому он
 * считался: назад он не смотрит вовсе, а вперёд знает лишь на пять лет. Ввод
 * даты рукой или готовый вид на 2038 год уводят время как раз так далеко.
 *
 * Или если у какого-то спутника прошло последнее найденное затмение. Поиск
 * отдаёт по спутнику месяц событий, и список сменяет их сам (см.
 * EventList.update); когда месяц кончился, строка спутника опустела бы до
 * выхода за пятилетнее окно.
 */
function refreshEventsIfOutOfWindow(): void {
  if (!eventCache) return;
  const behind = clock.jd < eventWindowStart;
  const ahead = clock.jd > eventWindowStart + 365.25 * EVENT_WINDOW_YEARS;
  const passed = clock.jd > eventCoveredJd;
  if (!behind && !ahead && !passed) return;
  if (performance.now() - eventSearchStarted < EVENT_RESEARCH_MS) return;

  eventCache = null;
  eventList.reload();
}

// Готовые виды стоят первыми в колонке: человеку, открывшему сцену впервые,
// нужен не список тел, а ответ на вопрос «куда тут смотреть».
const scenarioList = new ScenarioList(bodyList.column, SCENARIOS, showScenario, () =>
  eventList.setOpen(false),
);

// Открытие одной панели закрывает другую: обе стоят над кнопками колонки и
// раздвигают её, а раскрытые разом отодвинули бы нижние кнопки за край экрана.
eventList.onOpen(() => scenarioList.setOpen(false));

/**
 * Высота, которую занимают кнопки колонки, - для низкого экрана.
 *
 * Там кнопки стоят рядом вдоль верхнего края, в одну строку или в две: это
 * решает ширина окна и язык подписей, и заранее этого не знает никто. Окна под
 * ними берут ровно оставшееся (правило `max-height: 480px` в index.html). На
 * обычном экране кнопки стоят колонкой, и величина там ни на что не влияет.
 */
function measureToggleRows(): void {
  const column = bodyList.column;
  const toggles = column.querySelectorAll(
    ':scope > .bodies-toggle, :scope > .views > .bodies-toggle, :scope > .column-row',
  );
  const top = column.getBoundingClientRect().top;
  let bottom = top;
  for (const toggle of toggles) bottom = Math.max(bottom, toggle.getBoundingClientRect().bottom);
  column.style.setProperty('--toggles-height', `${Math.ceil(bottom - top)}px`);
}

// Колонка меняет размер, когда открываются окна, переписываются подписи на
// другом языке и поворачивается экран, - этого достаточно, чтобы замер не
// отставал.
new ResizeObserver(measureToggleRows).observe(bodyList.column);

if (hintElement) {
  hintElement.textContent = hintText(isTouchPrimary());
  // Во время экскурсии в той же плашке идёт рассказ, и его язык меняет сама
  // экскурсия; подсказка переписывается только тогда, когда плашка её.
  onLanguageChange(() => {
    if (!tour.isActive) hintElement.textContent = hintText(isTouchPrimary());
  });
}

/** Линии орбит перестраиваются раз в модельный год: вековой дрейф медленный. */
const ORBIT_REBUILD_INTERVAL_DAYS = 365;
let lastOrbitRebuildJd = clock.jd;

let sizeIndex = 0;

const sizeOffset = new Vector3();

/**
 * Смена множителя размеров с отводом камеры.
 *
 * Расстояния между планетами остаются настоящими, а тела растут вместе с
 * орбитами своих спутников - значит, наблюдатель, стоявший в трёх радиусах
 * от Земли, после ×10 оказался бы у неё внутри.
 * Поэтому камера отодвигается во столько же раз: угловой размер тела
 * в кадре сохраняется, и меняется ровно то, ради чего множитель включают -
 * соотношение размеров с расстояниями.
 */
function applySizeExaggeration(next: number): void {
  const previous = system.getSizeExaggeration();
  if (next === previous) return;

  const anchor =
    (frame.targetId ? findTarget(frame.targetId) : undefined) ??
    findTarget(
      system.distanceToNearestSurface(flight.worldPosition, sun.worldPosition, sun.visualRadius).id,
    );

  // Отступ снимается до смены множителя: вместе с орбитами спутников растёт
  // и качка Земли вокруг барицентра, так что тело-якорь само сдвинется.
  if (anchor) sizeOffset.subVectors(flight.worldPosition, anchor.worldPosition);

  system.setSizeExaggeration(next);
  sun.setSizeExaggeration(next);
  if (!anchor) return;

  flight.worldPosition.copy(anchor.worldPosition).addScaledVector(sizeOffset, next / previous);

  // Якорь уже переехал на новое место, и камера встала у него. Привязка
  // помнит старое и на следующем кадре добавила бы переезд ещё раз -
  // начинаем её отсюда.
  if (frame.targetId === anchor.id) frame.lockTo(anchor);

  // Орбитальный режим держит расстояние в километрах и вернул бы камеру на
  // прежнюю окружность - а тело только что выросло, и осмотр оказался бы
  // внутри него. Пересобираем режим от нового положения: углы и расстояние
  // берутся из того, где камера уже стоит, поэтому кадр не дёргается.
  if (orbit.isActive) orbit.engage(flight.worldPosition, anchor.worldPosition);
}

/**
 * Показать или убрать разметку неба.
 *
 * Линии и подписи включаются вместе: по отдельности они бессмысленны -
 * фигура без имён не говорит, что это за фигура, а имена без линий не
 * складываются в рисунок.
 */
function toggleSky(): void {
  const enabled = !constellations.isEnabled();
  constellations.setEnabled(enabled);
  skyLabels.setEnabled(enabled);
}

/** Следующий множитель размеров по кругу. */
function cycleSizePreset(): void {
  // Раздутые тела - честная модель, а не обман: вместе с планетой растёт вся
  // её внутренняя геометрия, а расстояния остаются настоящими.
  sizeIndex = (sizeIndex + 1) % SIZE_PRESETS.length;
  applySizeExaggeration(SIZE_PRESETS[sizeIndex]!);
}

/**
 * Адаптивное качество: на слабой видеокарте первым уходит сглаживание, за ним
 * bloom, следом - внутреннее разрешение. Масштабы и физика не трогаются никогда.
 *
 * Без видеокарты сцена работает без сглаживания совсем: там оно роняет кадр до
 * единиц в секунду, и ждать, пока качество это заметит, незачем, а пробовать
 * вернуть его - тем более.
 */
const quality = new AdaptiveQuality(viewport.softwareRendered ? 1 : 0);
applyQuality();

function applyQuality(): void {
  viewport.setMsaaEnabled(quality.level.msaa);
  viewport.setBloomEnabled(quality.level.bloom);
  viewport.setResolutionScale(quality.level.resolutionScale);
}

const loop = new RenderLoop((dt, elapsed, frameSeconds) => {
  // Время сцены передвигает сам цикл: он стоит аргументом после колбэка. Здесь
  // лежат оба времени кадра, и шаг анимации вместо засчитанного времени стоил
  // бы часам трети минут на слабой машине (#229).
  system.update(clock.jd);

  // Камера идёт вместе с телом, к которому привязана. Это делается сразу после
  // пересчёта орбит и до всего остального: расстояния, скорость полёта и
  // плавающее начало координат должны считаться уже в новой системе отсчёта.
  if (!frame.apply(flight.worldPosition)) bodyList.setActive(travel.targetId);

  if (Math.abs(clock.jd - lastOrbitRebuildJd) > ORBIT_REBUILD_INTERVAL_DAYS) {
    orbits.rebuild(clock.jd);
    lastOrbitRebuildJd = clock.jd;
  }

  const distanceToSun = flight.worldPosition.length();
  const nearest = system.distanceToNearestSurface(
    flight.worldPosition,
    sun.worldPosition,
    sun.visualRadius,
  );
  // Нижняя граница нужна скорости полёта: у самой поверхности и внутри тела
  // шаг не должен обнуляться или становиться отрицательным.
  const distanceToSurface = Math.max(nearest.distance, 1);

  // Перелёт, орбитальный режим и свободный полёт не могут двигать камеру
  // одновременно, и порядок здесь - порядок старшинства.
  if (travel.isActive) {
    const arrivalId = travel.targetId;
    if (!travel.update(dt, flight, sun.worldPosition)) {
      // Долетели: дальше камера живёт в системе отсчёта тела, иначе оно уйдёт
      // из кадра быстрее, чем успеешь его рассмотреть.
      const arrived = arrivalId ? findTarget(arrivalId) : undefined;
      if (arrived) {
        frame.lockTo(arrived);
        // И сразу встаёт на орбиту вокруг него: осмотр со всех сторон - то,
        // ради чего к телу и летели.
        flight.halt();
        orbit.engage(flight.worldPosition, arrived.worldPosition);
      }
    }
  } else if (orbit.isActive) {
    const held = frame.targetId ? findTarget(frame.targetId) : undefined;

    if (!held || !orbit.update(dt, held.worldPosition, held.radius, flight.worldPosition)) {
      orbit.release();
    } else {
      // Смотрим точно в центр тела, без сглаживания. Плавность здесь и так
      // есть: положение камеры ведёт сама орбита и сама же его сглаживает.
      // Сглаживать поверх этого ещё и взгляд - значит добавить отставание,
      // которое пересчитывается из длительности кадра и потому дрожит вместе
      // с ней. Тело в этом режиме обязано стоять в центре кадра, а не около.
      flight.holdAimAt(held.worldPosition);
      // Полёт всё равно обновляется - ради сглаживания взгляда и затухания
      // остаточной скорости. Клавиш при этом не нажато: любая из них режим
      // выключает, и до сюда управление уже не доходит.
      flight.update(dt, distanceToSurface);
    }
  } else {
    // Захват держит цель в центре кадра, пока рулями ведут камеру. Тело
    // ищется каждый кадр по имени, а не хранится ссылкой: захват переживает
    // и смену системы отсчёта, и уход на другой конец системы.
    aim.hold(flight, aim.targetId ? findTarget(aim.targetId) ?? null : null);
    flight.update(dt, distanceToSurface);
  }

  // Поле зрения раздвигается на разгоне: в пустоте скорость не читается ничем
  // другим - смотреть, мимо чего проносишься, здесь просто не на что.
  const fov = viewport.baseFov * (1 + 0.22 * travel.intensity);
  if (Math.abs(viewport.camera.fov - fov) > 0.01) {
    viewport.camera.fov = fov;
    viewport.camera.updateProjectionMatrix();
  }

  // Камера всегда в начале координат сцены, мир сдвигается под неё.
  origin.setOrigin(flight.worldPosition);
  origin.apply();
  viewport.camera.position.set(0, 0, 0);
  viewport.camera.quaternion.copy(flight.quaternion);

  // Экспозиция считается до всего, что от неё зависит: точки тел, звёзды и
  // линии орбит компенсируют её, чтобы небо не разгоралось при удалении.
  // Небо и точки в измерение не входят: их яркость экспозицию компенсирует.
  const frameLuminance = luminance.measure(dt, viewport.renderer, viewport.scene, viewport.camera, [
    milkyWay.mesh,
    starfield.points,
    constellations.lines,
    inscription.group,
    system.pointLayer,
    orbits.group,
    satelliteOrbits.group,
    asteroids.group,
    ...(cometTails ? [cometTails.group] : []),
  ]);
  viewport.exposure = exposure.update(dt, distanceToSun, frameLuminance);

  sun.update(elapsed, viewport.camera, viewport.renderer.domElement.height);
  system.updateLighting(sun.group.position, sun.visualRadius, elapsed, viewport.camera);
  system.updatePoints(
    viewport.camera,
    viewport.renderer.domElement.height,
    sun.group.position,
    viewport.exposure,
  );
  milkyWay.followCamera(viewport.camera.position);
  milkyWay.compensateExposure(viewport.exposure);
  starfield.followCamera(viewport.camera.position);
  starfield.compensateExposure(viewport.exposure);
  asteroids.update(clock.jd, flight.worldPosition);
  asteroids.compensateExposure(viewport.exposure);

  if (cometTails && halley) {
    cometTails.update(clock.jd, cometCamera.subVectors(flight.worldPosition, halley.worldPosition));
    cometTails.compensateExposure(viewport.exposure);
  }
  constellations.followCamera(viewport.camera.position);
  constellations.compensateExposure(viewport.exposure);
  // Шаг кадра настоящий, а не модельный: надпись проявляется за свои две
  // секунды и на паузе, и при ускоренном времени.
  inscription.update(dt, viewport.camera.position, viewport.exposure);
  // Экскурсию начинают кнопкой, клавишей и пальцем; ловить каждый путь
  // незачем - достаточно заметить, что она пошла.
  if (tour.isActive && inscription.isShown) dismissGreeting();
  orbits.update(distanceToSun, distanceToSurface, viewport.exposure);
  satelliteOrbits.update(
    flight.worldPosition,
    distanceToSurface,
    viewport.exposure,
    clock.jd,
  );

  // Качество копит секунды настоящего времени, а не шагов модели: шаг
  // ограничен сверху, и при кадре в секунду прогрев в три секунды длился бы
  // сорок пять секунд - чем тяжелее просадка, тем позже на неё ответ.
  if (quality.update(frameSeconds, loop.fps)) applyQuality();

  tour.update(dt);
  tourButton.setActive(tour.isActive);

  viewport.render();

  if (needsSnapshot) {
    saveCanvasPng(viewport.renderer.domElement, snapshotFileName(clock.date));
    snapshotButton.confirm();
    needsSnapshot = false;
  }

  // Подписи обновляются после кадра: проекция опирается на матрицы камеры,
  // а те приводятся в порядок отрисовкой.
  labels.update(
    viewport.camera,
    viewport.renderer.domElement.clientWidth,
    viewport.renderer.domElement.clientHeight,
    dt,
  );
  skyLabels.update(
    viewport.camera,
    viewport.renderer.domElement.clientWidth,
    viewport.renderer.domElement.clientHeight,
    dt,
  );
  bodyList.update(dt);
  bodyCard.show(cardSourceFor(travel.targetId ?? frame.targetId));
  bodyCard.update(dt);

  updateAddress(dt);

  refreshEventsIfOutOfWindow();
  eventList.update();
  datePanel?.update();
  timeSlider?.update();
  hud.update({
    fps: loop.fps,
    speedKmS: flight.speed,
    distanceToSunKm: distanceToSun,
    date: clock.date,
    timeScale: clock.describeScale(),
    nearestBody: bodyName(nearest.id),
    nearestDistanceKm: Math.max(nearest.distance, 0),
    frame: frameTargetName(),
    aim: aimTargetName(),
    sizeExaggeration: system.getSizeExaggeration(),
  });
}, clock);

// Вид из ссылки ставится последним и до первого кадра: тела уже расставлены
// на её дату, панели созданы, список тел готов принять выбранное тело.
applySceneState(initialState);
if (initialState.greeting) {
  help.setOpen(false);
  openGreeting(initialState.greeting, {
    view: initialState.view !== undefined,
    timeScale: initialState.timeScale !== undefined,
  });
}

loop.start();

// Прячем загрузчик только после первого отрисованного кадра, иначе на слабой
// машине видно чёрное окно между исчезновением заставки и появлением картинки.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    // Сцена упала на первых кадрах: заставка с причиной остаётся.
    if (startup.failed) return;
    startup.finish();
    loaderElement?.classList.add('done');
    setTimeout(() => loaderElement?.remove(), 900);
  });
});

bindSceneInput({
  canvas: viewport.renderer.domElement,
  camera: viewport.camera,
  clock,
  flight,
  travel,
  tour,
  labels,
  bodyList,
  help,
  support,
  targets,
  travelTo,
  orbit,
  toggleSky,
  toggleAimLock,
  cycleSizePreset,
  takeSnapshot: requestSnapshot,
  scenarios: scenarioList,
  events: eventList,
  hint: hintElement,
  closeGreeting: () => greetingCard?.close(),
});

// Отладочный доступ из консоли: позволяет ставить камеру и время программно,
// без чего невозможна проверка сцены скриншотами.
//
// Функцией, а не литералом прямо в условии: так у объекта есть тип, который
// можно вынести наружу. В сборке функция не вызывается и выпадает целиком.
function debugAccess() {
  return {
    flight,
    clock,
    viewport,
    sun,
    system,
    orbits,
    satelliteOrbits,
    exposure,
    labels,
    bodyList,
    travel,
    frame,
    orbit,
    quality,
    tour,
    starfield,
    asteroids,
    cometTails,
    milkyWay,
    constellations,
    inscription,
    get greetingCard() {
      return greetingCard;
    },
    skyLabels,
    aim,
    travelTo,
    lookAt(from: [number, number, number], at: [number, number, number] = [0, 0, 0]) {
      flight.placeLookingAt(new Vector3(...from), new Vector3(...at));
      exposure.reset(flight.worldPosition.length());
    },
    /** Встать рядом с телом так, чтобы оно было освещено, и посмотреть на него. */
    goTo(id: string, radii = 3.4, phaseAngleDeg = 60) {
      const body = system.find(id);
      if (!body) return `no body ${id}`;
      const position = framingPosition(body.worldPosition, sun.worldPosition, body.visualRadius, {
        distanceInRadii: radii,
        phaseAngle: (phaseAngleDeg * Math.PI) / 180,
      });
      flight.placeLookingAt(position, body.worldPosition);
      exposure.reset(flight.worldPosition.length());
      return bodyName(id);
    },
    setDate(iso: string) {
      clock.date = new Date(iso);
      system.update(clock.jd);
      orbits.rebuild(clock.jd);
    },
  };
}

/**
 * Состав `window.sim`. По нему сквозные тесты сверяют имена полей: поле,
 * переименованное или убранное здесь, ловит `npm run typecheck`, а не
 * получасовой прогон Playwright.
 */
export type DebugAccess = ReturnType<typeof debugAccess>;

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).sim = debugAccess();
}
