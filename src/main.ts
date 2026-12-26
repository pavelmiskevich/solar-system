import { Vector3, type Object3D } from 'three';

import { FlightControls } from './camera/flight';
import { framingPosition } from './camera/framing';
import { AddressSync } from './core/addressSync';
import { DEFAULT_TIME_SCALE, SimClock, WallClockFollower } from './core/clock';
import { FloatingOrigin } from './core/floatingOrigin';
import { RenderLoop } from './core/loop';
import { AdaptiveQuality } from './core/quality';
import { DEFAULT_FOV, Viewport } from './core/renderer';
import { decodeSceneState } from './core/sceneState';
import { AU, dateFromJulianDay } from './core/units';
import { SCENARIOS } from './data/scenarios';
import { upcomingEventsInBackground } from './data/events';
import { EventCache } from './data/eventCache';
import { TargetIndex, kindOf, listOrder, type Target } from './data/targets';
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
import { SolarSystem } from './scene/system';
import { SizePresets } from './scene/sizePresets';
import { ReferenceFrame } from './camera/frame';
import { OrbitControls } from './camera/orbit';
import { TravelController } from './camera/travel';
import { ViewPresenter } from './camera/viewPresenter';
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
import { GreetingFlow } from './ui/greetingFlow';
import { TimeSlider } from './ui/timeSlider';
import { TourButton } from './ui/tourButton';
import { SnapshotButton, saveCanvasPng, snapshotFileName } from './ui/snapshotButton';
import { Hud, type HudData } from './ui/hud';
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
 * Таблица, её тип и поиск живут в `data/targets.ts` - здесь остаётся только
 * наполнение объектами сцены. Позиции берутся прямо из групп сцены: те уже
 * пересчитаны плавающим началом координат, то есть заданы относительно
 * камеры - ровно то, что нужно проекции.
 */
const targets = new TargetIndex([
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
]);

/** Порядок в списке выводится из определений тел, см. data/targets.ts. */
const LIST_ORDER = listOrder();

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
  const target = targets.find(id);
  if (!target) return;

  // Камеру забирает перелёт - значит, свободному полёту с прицелом делать
  // здесь нечего, и курсор надо вернуть сразу (#281): до тела лететь секунды,
  // а переживший перелёт захват ломает и протаскивание орбиты, и её колесо.
  // Тот же порядок, что у панелей, которые снимают захват при открытии.
  if (document.pointerLockElement) document.exitPointerLock();

  // Старую привязку надо отпустить сразу: пока летим к Урану, тащиться вместе
  // с Землёй незачем - это увело бы камеру с рассчитанной траектории.
  frame.release();
  orbit.release();
  // Выбрана другая цель - прежний захват и кадр группы кончились вместе с прежним выбором.
  aim.release();
  views.clearGroupFrame();
  travel.start(target, flight.worldPosition, sun.worldPosition);
  bodyList.setActive(id);
  scenarioList.setActive(null);
  // Перелёт к телу кончает и путь к событию: подсвеченная строка события
  // обещала бы вид, к которому камера уже не летит (#296).
  eventList.setActive(null);
  // Поздравление уходит вместе с выбором цели: это зритель взял управление, как
  // в случае экскурсии и готовых видов. Убираем до подсказки - закрытая плашка
  // возвращает её на экран, и гасить надо уже возвращённую (#296).
  greetingFlow.dismiss();
  hintElement?.classList.add('hidden');
}

/**
 * Погасить подсветку выбора во всех списках.
 *
 * Прерванный перелёт вёл не только к телу: тот же курс держат готовый вид или
 * событие, и какой из трёх списков подсвечен - знает только сцена. Гасить один
 * список, оставив другой, - значит показывать выбор, к которому камера уже не
 * летит (#296).
 */
function clearSelection(): void {
  bodyList.setActive(null);
  scenarioList.setActive(null);
  eventList.setActive(null);
}

function frameTargetName(): string | null {
  const id = frame.targetId;
  return id ? (targets.find(id)?.name ?? null) : null;
}

/** Имя захваченного тела - для HUD. */
function aimTargetName(): string | null {
  const id = aim.targetId;
  return id ? (targets.find(id)?.name ?? null) : null;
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
 * Показ видов: готового вида, события из списка, поздравления и ссылки.
 *
 * Сама логика живёт в `camera/viewPresenter` - там она проверяется юнит-тестами
 * без страницы, а здесь остаётся то, чего касается разметка: список тел,
 * подсветка окон, экскурсия, плашка поздравления и экспозиция. Всё это
 * передаётся внутрь как отклик на показанный вид.
 */
const views = new ViewPresenter({
  clock,
  flight,
  travel,
  frame,
  orbit,
  aim,
  sunPosition: sun.worldPosition,
  findTarget: (id) => targets.find(id),
  // Множитель размеров - часть кадра (#252): читается из сцены и ставится без
  // отвода камеры, синхронизируя шаг лестницы клавиши M.
  sizeExaggeration: () => system.getSizeExaggeration(),
  setSizeExaggeration: (value) => sizePresets.setValue(value),
  // Наблюдателю на планете нужна планета даты вида: положения пересчитываются
  // тем же способом, что и в кадре, - повторный вызов на тех же сутках ничего
  // не двигает, и следующий кадр получает нулевой переезд.
  placeBodies: (jd) => system.update(jd),
  stopTour: () => tour.cancel(),
  // Вид выбран человеком, поэтому поздравление уходит вместе с экскурсией.
  dismissGreeting: () => greetingFlow.dismiss(),
  // Спрашивается в момент показа, а не один раз здесь: плашка то открывается,
  // то закрывается, и модуль должен видеть, открыта ли она сейчас.
  activeGreeting: () => greetingFlow.active,
  selection: {
    setBody: (id) => bodyList.setActive(id),
    setScenario: (id) => scenarioList.setActive(id),
    setEvent: (id) => eventList.setActive(id),
    hideHint: () => hintElement?.classList.add('hidden'),
  },
  resetExposure: (distance) => exposure.reset(distance),
  aspect: () => viewport.camera.aspect,
  // Подобранное поле остаётся базовым: варп-перелёт раздвигает его от него же.
  // Уже обычного его не ставят - подбор и так отвечает на вопрос, каким быть
  // кадру, а меньше обычного сужать незачем: к обычному все привыкли.
  setBaseFov: (fov) => {
    viewport.baseFov = fov === null ? DEFAULT_FOV : Math.max(DEFAULT_FOV, fov);
  },
});

// Поворот экрана и resize: кадр показанной группы взят под прежние пропорции
// окна и обязан переставиться под новые без нового щелчка по строке.
window.addEventListener('resize', () => views.refit());

/**
 * Поздравление на экране: пока плашка открыта, его имя живёт в адресе.
 * Экскурсия и готовые виды его убирают - это зритель взял управление.
 * Сама логика живёт в `ui/greetingFlow` - там она проверяется юнит-тестами
 * без страницы, а здесь остаются связи: чем модуль распоряжается и кому
 * уступает подсказку.
 */
const greetingFlow = new GreetingFlow({
  clock,
  inscription,
  hint: hintElement ?? undefined,
  views,
  isTourActive: () => tour.isActive,
  openCard: (greeting, onClose) => new GreetingCard(document.body, greeting, onClose),
  baseFov: () => viewport.baseFov,
  aspect: () => viewport.camera.aspect,
  exposure: () => viewport.exposure,
  cameraPosition: viewport.camera.position,
});

/**
 * Адрес страницы: состояние сцены, переписанное на месте, а не добавленное
 * в историю, - с периодом и сравнением, см. `core/addressSync`.
 */
const addressSync = new AddressSync({
  read: () => views.read(),
  replace: (search) =>
    window.history.replaceState(null, '', `${window.location.pathname}?${search}`),
});


const labels = new LabelLayer(overlayElement, targets.all, travelTo);
const skyLabels = new SkyLabels(overlayElement);

const bodyList = new BodyList(
  panelElement,
  LIST_ORDER.map((id) => targets.find(id))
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
const bodyCard = new BodyCard(bodyList.column, (id) => views.showScenario(id));

/**
 * Источник данных карточки на каждое тело заводится один раз: он замкнут на
 * цель и читает из неё живые имена и позиции, а карточка переспрашивает его
 * каждый кадр. Заводить объект на кадр - плодить замыкания ни ради чего.
 */
const cardSources = new Map<string, CardSource>();

function cardSourceFor(id: string | null): CardSource | null {
  const target = id ? targets.find(id) : undefined;
  if (!target) return null;

  const known = cardSources.get(target.id);
  if (known) return known;

  const source: CardSource = {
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
  cardSources.set(target.id, source);
  return source;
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
 * Ближайшие события: кэш, окно поиска и предел перепоиска живут в
 * `data/eventCache` - там они проверяются юнит-тестами. Здесь только связи:
 * где брать дату сцены, кем искать и кого звать при устаревании.
 */
const events = new EventCache({
  jd: () => clock.jd,
  search: (fromJd) => upcomingEventsInBackground(fromJd),
  reload: () => eventList.reload(),
});

const eventList: EventList = new EventList(
  bodyList.column,
  () => events.load(),
  (row) => views.showEvent(row),
  () => clock.jd,
);

// Готовые виды стоят первыми в колонке: человеку, открывшему сцену впервые,
// нужен не список тел, а ответ на вопрос «куда тут смотреть».
//
// Открытие одного окна закрывает остальные. Все три раскрываются внутри
// колонки: раскрытые разом они отодвигают нижние кнопки за край экрана и
// сами теснят друг друга.
const scenarioList = new ScenarioList(
  bodyList.column,
  SCENARIOS,
  (id) => views.showScenario(id),
  () => {
    eventList.setOpen(false);
    bodyList.setOpen(false);
  },
);

// Обратный ход задаётся после постройки: список видов создаётся следующим, и
// в момент постройки событий его ещё нет.
eventList.onOpen(() => {
  scenarioList.setOpen(false);
  bodyList.setOpen(false);
});

bodyList.onOpen(() => {
  scenarioList.setOpen(false);
  eventList.setOpen(false);
});

/**
 * Размеры колонки кнопок - для окон интерфейса.
 *
 * Низкому экрану нужна высота строк кнопок: там кнопки стоят вдоль верхнего
 * края в одну или две строки, а сколько их - решают ширина окна и язык
 * подписей, и заранее этого не знает никто. Окна под кнопками берут ровно
 * оставшееся (правило `max-height: 480px` в index.html). На обычном экране
 * кнопки стоят колонкой, и величина там ни на что не влияет.
 *
 * Ширина колонки нужна модальным карточкам: они лежат под колонкой, и без
 * запаса её правый край залезает под кнопки - текст справа отрезан, крестик ✕
 * под кнопкой не нажимается. Правило `--card-shift` в index.html разводит их
 * по областям.
 *
 * Обе величины пишутся в корень документа: колонка и карточки стоят в разных
 * ветках разметки, и только корень - их общий предок.
 */
function measureColumn(): void {
  const column = bodyList.column;
  const box = column.getBoundingClientRect();
  const toggles = column.querySelectorAll(
    ':scope > .bodies-toggle, :scope > .views > .bodies-toggle, :scope > .column-row',
  );
  let bottom = box.top;
  for (const toggle of toggles) bottom = Math.max(bottom, toggle.getBoundingClientRect().bottom);
  const root = document.documentElement;
  root.style.setProperty('--toggles-height', `${Math.ceil(bottom - box.top)}px`);
  root.style.setProperty('--column-width', `${Math.ceil(box.width)}px`);
}

// Колонка меняет размер, когда открываются окна, переписываются подписи на
// другом языке и поворачивается экран, - этого достаточно, чтобы замер не
// отставал.
new ResizeObserver(measureColumn).observe(bodyList.column);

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

/**
 * Множитель размеров с отводом камеры: порядок пресетов и отвод живут в
 * `scene/sizePresets` - там они проверяются юнит-тестами. Здесь только связи.
 */
const sizePresets = new SizePresets({
  system,
  sun,
  flight,
  frame,
  orbit,
  findTarget: (id) => targets.find(id),
});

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

/**
 * Что не входит в измерение яркости: небо и точки тел её сами компенсируют, а
 * линии и надпись измеряться не должны вовсе. Состав постоянен, поэтому массив
 * живёт здесь, а не заводится заново каждый кадр, - кадры идут шестьдесят раз
 * в секунду.
 */
const luminanceExclusions: Object3D[] = [
  milkyWay.mesh,
  starfield.points,
  constellations.lines,
  inscription.group,
  system.pointLayer,
  orbits.group,
  satelliteOrbits.group,
  asteroids.group,
];
if (cometTails) luminanceExclusions.push(cometTails.group);

/**
 * Данные HUD: поля меняются каждый кадр, сам объект - нет. Литерал в цикле
 * плодил бы по объекту на кадр; здесь тот же результат без аллокаций.
 */
const hudData: HudData = {
  fps: 0,
  speedKmS: 0,
  distanceToSunKm: 0,
  date: clock.date,
  timeScale: '',
  nearestBody: '',
  nearestDistanceKm: 0,
  frame: null,
  aim: null,
  sizeExaggeration: 1,
};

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
      const arrived = arrivalId ? targets.find(arrivalId) : undefined;
      if (arrived) {
        // Орбитальный режим смотрит телом, а не мышью: захват, случайно
        // переживший перелёт, застрял бы прицелом посреди орбиты (#281).
        if (document.pointerLockElement) document.exitPointerLock();
        frame.lockTo(arrived);
        // И сразу встаёт на орбиту вокруг него: осмотр со всех сторон - то,
        // ради чего к телу и летели.
        flight.halt();
        orbit.engage(flight.worldPosition, arrived.worldPosition);
      }
    }
  } else if (orbit.isActive) {
    const held = frame.targetId ? targets.find(frame.targetId) : undefined;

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
    aim.hold(flight, aim.targetId ? targets.find(aim.targetId) ?? null : null);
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
  // Небо и точки в измерение не входят: их яркость экспозиции не подчиняется.
  //
  // Высота кадра для билбордов - в CSS-пикселях, как у звёзд: их размер на
  // экране не зависит ни от плотности пикселей, ни от ступени качества. С
  // высотой буфера корона и далёкие планеты мелели вдвое на Retina и росли
  // на треть при срезе качества (#292). Пиксель - минимум на случай свёрнутого
  // окна, где clientHeight обнулился бы вместе с радианом на пиксель.
  const billboardHeightPx = Math.max(1, viewport.renderer.domElement.clientHeight);
  // Освещение поверхностей обновляется до замера, а не после: measure()
  // перерисовывает сцену, и к этому моменту uSunPosition, uEclipseCasters и
  // солнце на небе обязаны описывать текущий кадр. Иначе на первом же кадре
  // после загрузки или телепорта планеты освещаются устаревшим положением
  // Солнца - а на ночной стороне это фара яркостью в 10⁸, из-за которой
  // экспозиция проваливается в нижний предел прямо на старте.
  sun.update(elapsed, viewport.camera, billboardHeightPx);
  system.updateLighting(sun.group.position, elapsed, viewport.camera);
  const frameLuminance = luminance.measure(
    dt,
    viewport.renderer,
    viewport.scene,
    viewport.camera,
    luminanceExclusions,
  );
  viewport.exposure = exposure.update(dt, distanceToSun, frameLuminance);

  system.updatePoints(
    viewport.camera,
    billboardHeightPx,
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
  if (tour.isActive && inscription.isShown) greetingFlow.dismiss();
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

  addressSync.update(dt);

  events.refreshIfOutOfWindow();
  eventList.update();
  datePanel?.update();
  timeSlider?.update();
  hudData.fps = loop.fps;
  hudData.speedKmS = flight.speed;
  hudData.distanceToSunKm = distanceToSun;
  hudData.date = clock.date;
  hudData.timeScale = clock.describeScale();
  hudData.nearestBody = bodyName(nearest.id);
  hudData.nearestDistanceKm = Math.max(nearest.distance, 0);
  hudData.frame = frameTargetName();
  hudData.aim = aimTargetName();
  hudData.sizeExaggeration = system.getSizeExaggeration();
  hud.update(hudData);
}, clock);

// Вид из ссылки ставится последним и до первого кадра: тела уже расставлены
// на её дату, панели созданы, список тел готов принять выбранное тело.
views.apply(initialState);
if (initialState.greeting) {
  help.setOpen(false);
  greetingFlow.open(initialState.greeting, {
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
  targets: targets.all,
  travelTo,
  orbit,
  toggleSky,
  toggleAimLock,
  cycleSizePreset: () => sizePresets.cycle(),
  takeSnapshot: requestSnapshot,
  scenarios: scenarioList,
  events: eventList,
  hint: hintElement,
  // Escape закрывает только плашку: надпись стирают экскурсия и готовые виды
  // (`dismiss`), а не всякий, кто отпустил справку или поддержку.
  closeGreeting: () => greetingFlow.closeCard(),
  greetingOpen: () => greetingFlow.card !== null,
  clearSelection,
  clearGroupFrame: () => views.clearGroupFrame(),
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
    luminance,
    tour,
    starfield,
    asteroids,
    cometTails,
    milkyWay,
    constellations,
    inscription,
    get greetingCard() {
      return greetingFlow.card;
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
