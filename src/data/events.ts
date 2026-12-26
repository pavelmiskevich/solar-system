import { EARLIEST_JD, LATEST_JD } from '../core/clock';
import { DEG, RAD, dateFromJulianDay } from '../core/units';
import type { BodyView, FreeView, SceneState } from '../core/sceneState';
import { strings } from '../i18n';
import type { ParadeSky } from '../i18n/ru';
import type { AstronomicalEvent } from '../physics/events';
import { findEvents, geocentricLongitude, heliocentric } from '../physics/events';
import { surfaceEclipseView } from '../physics/surfaceEclipse';
import { searchEvents } from './eventSearch';

/**
 * События списком: как их назвать и куда за ними лететь.
 *
 * Поиск живёт в physics/events.ts и знает только числа: момент, участников и
 * меру. Здесь к ним прибавляется всё остальное - имя, строка о том, на что
 * смотреть, и готовое состояние сцены. Слова для имени и строки берутся из
 * словаря интерфейса (src/i18n): порядок слов и падежи там свои у каждого
 * языка, а здесь решается только, какие слова нужны.
 *
 * Состояние - то же самое, чем описан готовый вид: дата, тело, расстояние в его
 * радиусах и два угла. Разница в том, что у вида они записаны в коде руками, а
 * здесь считаются из положений тел на момент события. Иначе и быть не может:
 * дата у события своя, а с ней своё и направление, с которого его видно.
 */

/** На сколько лет вперёд искать. */
export const EVENT_WINDOW_YEARS = 5;

/** Средняя длина юлианского года, сут. */
const DAYS_PER_YEAR = 365.25;

export type EventGroup = 'sky' | 'planets';

export interface EventRow {
  /** Устойчивый ключ: род события и дата. По нему строка находится в списке. */
  id: string;
  /** Название на текущем языке: «Полное солнечное затмение». */
  readonly title: string;
  /** Одна строка о том, на что смотреть, - на текущем языке. */
  readonly hint: string;
  jd: number;
  date: Date;
  /**
   * Тело, к которому летит камера. У родов, чей вид ставится от Земли (парад,
   * прохождение, сближение), лететь некуда: там оно названо как участник
   * строки, а наблюдатель стоит у Земли.
   */
  body: string;
  /**
   * Группа в списке. Затмения у других планет стоят отдельно, ниже: Ио и
   * Фобос дают их каждые сутки-двое, и в общем порядке по времени они
   * заслоняли бы ближайшее земное затмение дюжиной строк.
   */
  group: EventGroup;
  /**
   * Чья это строка: у затмений спутников - род и участники, у остальных
   * совпадает с id. Из строк с одним ключом список показывает одну,
   * ближайшую (см. visibleRows).
   */
  key: string;
  /**
   * Угловые границы группы участников в кадре вида: полуширина и полувысота
   * относительно центра взгляда, градусы. Бывают у родов, чей вид смотрит с
   * Земли на группу; по ним показ подбирает поле зрения под пропорции окна
   * (#255). Границы не зависят от окна: его повернут и после сборки списка.
   */
  frame?: EventFrame;
  state: SceneState & { view: BodyView | FreeView };
}

/** Угловые границы группы тел: см. `EventRow.frame`. */
export interface EventFrame {
  halfWidthDeg: number;
  halfHeightDeg: number;
}

/**
 * Направление на камеру в координатах сцены, углами.
 *
 * Эклиптический вектор переводится в оси сцены (x, z, −y), а из них - в азимут
 * и возвышение, которыми задан вид вокруг тела. Тот же перевод, что у всей
 * сцены; повторён здесь потому, что событие считается в эклиптических
 * координатах и до сцены не доходит вовсе.
 */
function anglesFromEcliptic(v: { x: number; y: number; z: number }): {
  azimuth: number;
  elevation: number;
} {
  const sceneX = v.x;
  const sceneY = v.z;
  const sceneZ = -v.y;
  const horizontal = Math.hypot(sceneX, sceneZ);

  return {
    azimuth: Math.atan2(sceneX, sceneZ) * RAD,
    elevation: Math.atan2(sceneY, horizontal) * RAD,
  };
}

/** Направление от одного тела к другому на заданный момент, эклиптическое. */
function towards(from: string, to: string, jd: number) {
  const a = heliocentric(from, jd);
  const b = heliocentric(to, jd);
  return { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
}

/**
 * Откуда смотреть на событие.
 *
 * У каждого рода своя сторона, и она не выбрана из красоты, а следует из сути.
 * На затмение смотрят со стороны Солнца - иначе тень окажется за горизонтом.
 * На противостояние - тоже со стороны Солнца: противостояние и есть полная
 * фаза, и половинка диска её не покажет. На кольца - со стороны Земли, потому
 * что это явление земного неба и больше ничьего.
 *
 * У парада, прохождения и сближения та же сторона, но одного направления мало:
 * в кадре должны остаться все участники сразу, а их ставит geocentricView.
 * Здесь эти роды называют только тело - то, которое названо в строке.
 */
function viewpointOf(event: AstronomicalEvent): { body: string; from: string; radii: number } {
  switch (event.kind) {
    case 'solar-eclipse':
      // Со стороны Луны: её тень лежит там, куда указывает эта же прямая.
      return { body: 'earth', from: 'moon', radii: 3 };
    case 'lunar-eclipse':
      return { body: 'moon', from: 'sun', radii: 3.5 };
    case 'opposition':
      return { body: event.bodies[0] ?? 'mars', from: 'sun', radii: 4 };
    case 'transit':
      // Со стороны Земли: планета идёт по диску Солнца, и видно её только так.
      // Само направление здесь не нужно - вид у прохождения геоцентрический, и
      // тело названо только как участник строки.
      return { body: event.bodies[0] ?? 'mercury', from: 'earth', radii: 4 };
    case 'conjunction':
      // Сближение - явление земного неба: с другой точки тела разойдутся. Имя
      // здесь тоже только участник: вид ставится от Земли, см. geocentricView.
      return { body: event.bodies[0] ?? 'jupiter', from: 'earth', radii: 6 };
    case 'planet-parade':
      // Земля названа здесь не как цель, а как место наблюдателя: вид у парада
      // свободный, и ни расстояние, ни сторона в нём не участвуют.
      return { body: 'earth', from: 'sun', radii: 3 };
    case 'satellite-shadow':
      // Как у солнечного затмения: со стороны спутника, тень лежит под ним.
      return { body: event.bodies[1] ?? 'jupiter', from: event.bodies[0] ?? 'io', radii: 3 };
    case 'satellite-eclipse':
      // Как у лунного: со стороны Солнца, на погасший спутник.
      return { body: event.bodies[1] ?? 'io', from: 'sun', radii: 3.5 };
    default:
      return { body: 'saturn', from: 'earth', radii: 4.2 };
  }
}

/* ── Вид с околоземной точки ──────────────────────────────────────────────── */

/**
 * Роды событий, чей вид ставится от Земли, а не на тело.
 *
 * Общее у них одно: явление - это взаимное положение нескольких тел на земном
 * небе, а не одно тело, к которому можно подлететь.
 */
const GEOCENTRIC_KINDS: ReadonlySet<AstronomicalEvent['kind']> = new Set([
  'planet-parade',
  'transit',
  'conjunction',
]);

/**
 * Скольким земным радиусам равен сдвиг камеры от Земли.
 *
 * Против ста миллионов километров до ближней планеты это ничто: направление на
 * участников меняется меньше чем на угловую секунду. Нужен сдвиг только затем,
 * чтобы Земля не закрывала половину кадра.
 */
const EARTH_STANDOFF_RADII = 20;
const EARTH_RADIUS_KM = 6378.137;

/**
 * Камера рядом с Землёй, взгляд - на участников события.
 *
 * Так ставят камеру там, где смотреть нужно с Земли наружу, а не на Землю: на
 * парад, на планету в солнечном диске, на две планеты, сошедшиеся в одну точку
 * неба. Направление на тела при этом остаётся земным - тем самым, каким их
 * считает поиск событий и о чем говорит строка подсказки.
 *
 * Вид на тело для этих родов не годится: он ставит наблюдателя в нескольких
 * радиусах от первого тела, а то разрастается до углового радиуса asin(1/radii) -
 * четырнадцати градусов для четырёх радиусов. Солнце с околоземной точки видно
 * диском в треть градуса, и под диском Меркурия в четырнадцать градусов оно
 * исчезает целиком; то же самое делает Венера девяти градусов с Юпитером,
 * отстоящим от неё на две десятых градуса. Второе тело - ровно то, ради чего
 * эти строки и открывают, - в кадре не остаётся.
 *
 * Направление взгляда - биссектриса самой широкой пары участников. Среднее
 * всех единичных направлений смещается к тесному скоплению на одном краю дуги
 * (например, парад 22 октября 2028 с Венерой, Юпитером и Меркурием против
 * одного Марса), из-за чего группа требует лишнего поля зрения (#255). Для пары
 * тел биссектриса и среднее совпадают.
 */
function geocentricView(event: AstronomicalEvent): FreeView {
  const earth = heliocentric('earth', event.jd);

  const units = event.bodies.map((id) => {
    const v = towards('earth', id, event.jd);
    const length = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / length, y: v.y / length, z: v.z / length };
  });

  const middle = { x: 0, y: 0, z: 0 };
  if (units.length >= 2) {
    let minDot = Infinity;
    let first = units[0]!;
    let second = units[1]!;
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        const a = units[i]!;
        const b = units[j]!;
        const dot = a.x * b.x + a.y * b.y + a.z * b.z;
        if (dot < minDot) {
          minDot = dot;
          first = a;
          second = b;
        }
      }
    }
    middle.x = first.x + second.x;
    middle.y = first.y + second.y;
    middle.z = first.z + second.z;
  }

  // Вырожденный случай (одна точка или пара строго напротив): сумма всех.
  if (Math.hypot(middle.x, middle.y, middle.z) < 1e-9) {
    middle.x = 0;
    middle.y = 0;
    middle.z = 0;
    for (const u of units) {
      middle.x += u.x;
      middle.y += u.y;
      middle.z += u.z;
    }
  }

  const length = Math.hypot(middle.x, middle.y, middle.z) || 1;
  const direction = { x: middle.x / length, y: middle.y / length, z: middle.z / length };
  const standoff = EARTH_STANDOFF_RADII * EARTH_RADIUS_KM;

  // Оси сцены из эклиптических - тот же перевод, что у всей сцены.
  const forward = { x: direction.x, y: direction.z, z: -direction.y };
  const position: [number, number, number] = [
    earth.x + forward.x * standoff,
    earth.z + forward.y * standoff,
    -earth.y + forward.z * standoff,
  ];

  /*
   * Углы взгляда из направления.
   *
   * Сцена читает их порядком YXZ и смотрит вдоль −z, то есть направление
   * получается как (−sin yaw · cos pitch, sin pitch, −cos yaw · cos pitch).
   * Здесь эти три равенства просто обращены. Проверка на совпадение с тем, как
   * их читает main.ts, живёт в тестах и разворачивает углы обратно.
   */
  return {
    kind: 'free',
    position,
    yaw: Math.atan2(-forward.x, -forward.z) * RAD,
    pitch: Math.asin(Math.max(-1, Math.min(1, forward.y))) * RAD,
  };
}

/**
 * Угловые границы участников события в кадре геоцентрического вида.
 *
 * Направление на каждого участника считается в базисе кадра взгляда: вперёд -
 * вдоль взгляда, вбок и вверх - оси, которые берёт камера без крена (верх мира
 * - мировой +y). Границы группы - наибольший абсолютный уклон участников от
 * центра, их и хранят в градусах, не завися от окна: поле зрения кадра подбирают
 * по ним и пропорциям окна при показе события, а не здесь (#255). Окно к тому
 * времени может оказаться и повёрнутым.
 */
function geocentricFrame(event: AstronomicalEvent, view: FreeView): EventFrame {
  // Направление взгляда из углов - те же равенства, что обращает geocentricView.
  const cosPitch = Math.cos(view.pitch * DEG);
  const forward = {
    x: -Math.sin(view.yaw * DEG) * cosPitch,
    y: Math.sin(view.pitch * DEG),
    z: -Math.cos(view.yaw * DEG) * cosPitch,
  };

  // Боковая ось камеры без крена: векторное произведение направления с верхом
  // мира. При взгляде отвесно вверх или вниз оно гаснет - тогда берутся любые
  // оси поперёк.
  let right = { x: -forward.z, y: 0, z: forward.x };
  const rightLength = Math.hypot(right.x, right.z);
  right =
    rightLength > 1e-9
      ? { x: right.x / rightLength, y: 0, z: right.z / rightLength }
      : { x: 1, y: 0, z: 0 };
  const up = {
    x: right.y * forward.z - right.z * forward.y,
    y: right.z * forward.x - right.x * forward.z,
    z: right.x * forward.y - right.y * forward.x,
  };

  let halfWidthDeg = 0;
  let halfHeightDeg = 0;
  for (const id of event.bodies) {
    const v = towards('earth', id, event.jd);
    const length = Math.hypot(v.x, v.y, v.z) || 1;
    // Эклиптическое направление - в оси сцены, тот же перевод, что у вида.
    const x = v.x / length;
    const y = v.z / length;
    const z = -v.y / length;
    const ahead = x * forward.x + y * forward.y + z * forward.z;
    const sideways = x * right.x + y * right.y + z * right.z;
    const vertical = x * up.x + y * up.y + z * up.z;
    halfWidthDeg = Math.max(halfWidthDeg, Math.abs(Math.atan2(sideways, ahead)) * RAD);
    halfHeightDeg = Math.max(halfHeightDeg, Math.abs(Math.atan2(vertical, ahead)) * RAD);
  }

  return { halfWidthDeg, halfHeightDeg };
}

/* ── Парад планет ─────────────────────────────────────────────────────────── */

/**
 * Вечернее небо или утреннее.
 *
 * Долгота растёт к востоку, а восточнее Солнца тело заходит позже него - и
 * значит, видно вечером. Если Солнце попало внутрь дуги, планеты стоят по обе
 * стороны от него, и ни одно из двух слов не будет правдой: тогда так и
 * сказано, потому что разом такой парад не увидеть.
 *
 * Величина проверяемая, поэтому и сказана: без неё строка сообщала бы, что
 * парад будет, но не когда на него смотреть.
 */
function skyOf(event: AstronomicalEvent): ParadeSky {
  const sun = geocentricLongitude('sun', event.jd);
  const sides = event.bodies.map(
    (id) => (((geocentricLongitude(id, event.jd) - sun + 540) % 360) - 180),
  );

  if (sides.every((side) => side > 0)) return 'evening';
  if (sides.every((side) => side < 0)) return 'morning';
  return 'both';
}

/** Скорость времени: у затмения реальная, у медленных явлений - сутки в секунду. */
function timeScaleOf(kind: AstronomicalEvent['kind']): number {
  return REAL_TIME_KINDS.has(kind) ? 1 / 86_400 : 1;
}

/** Затмения и прохождения длятся часы: на сутках в секунду они мелькнут. */
const REAL_TIME_KINDS: ReadonlySet<AstronomicalEvent['kind']> = new Set([
  'solar-eclipse',
  'lunar-eclipse',
  'transit',
  'satellite-shadow',
  'satellite-eclipse',
]);

/**
 * Остановить ли время на событии.
 *
 * Затмение - процесс, и смотреть на него надо идущим. Парад - положение: за
 * те же секунды, что тень пробегает Землю, он не меняется вовсе, зато при
 * сутках в секунду расходится на глазах, и человек видит уже не то, что было
 * обещано в строке.
 */
function pausedOn(kind: AstronomicalEvent['kind']): boolean {
  return kind === 'planet-parade';
}

/*
 * Название и строка о том, на что смотреть.
 *
 * Здесь выбирается, какие слова нужны и с какими числами, а сами слова, их
 * порядок и падежи - дело словаря: «противостояние Марса» по-английски
 * «Mars at opposition», и подстановкой имени в русский шаблон его не собрать.
 * Числа округляются здесь, чтобы на обоих языках стояло одно и то же.
 */

function titleOf(event: AstronomicalEvent): string {
  const words = strings().events;
  const first = event.bodies[0] ?? '';

  switch (event.kind) {
    case 'solar-eclipse':
      return words.solarEclipse(event.phase);
    case 'lunar-eclipse':
      return words.lunarEclipse(event.phase);
    case 'opposition':
      return words.opposition(first);
    case 'transit':
      return words.transit(first);
    case 'conjunction':
      return words.conjunction(first, event.bodies[1] ?? '');
    case 'planet-parade':
      return words.parade(event.bodies.length);
    case 'ring-plane-crossing':
      return words.ringPlaneCrossing;
    case 'satellite-shadow':
      return words.satelliteShadow(first, event.bodies[1] ?? '');
    case 'satellite-eclipse':
      return words.satelliteEclipse(first, event.bodies[1] ?? '');
    default:
      return words.ringOpening;
  }
}

/**
 * @param sky где стоит парад: считается один раз при описании события, а не
 *   при каждом чтении строки - строку перечитывает каждая смена языка
 */
function hintOf(event: AstronomicalEvent, sky: ParadeSky): string {
  const words = strings().events;

  switch (event.kind) {
    case 'solar-eclipse':
      return event.value < 1
        ? words.solarEclipseHint(event.value.toFixed(2))
        : words.solarEclipseGrazingHint;
    case 'lunar-eclipse':
      return event.phase === 'penumbral' ? words.penumbralLunarHint : words.lunarEclipseHint;
    case 'opposition':
      return words.oppositionHint(event.value.toFixed(2));
    case 'transit':
      return words.transitHint;
    case 'conjunction':
      return words.conjunctionHint(
        event.value < 1 ? `${(event.value * 60).toFixed(0)}′` : `${event.value.toFixed(1)}°`,
      );
    case 'planet-parade':
      return words.paradeHint(event.bodies, event.value.toFixed(0), sky);
    case 'ring-plane-crossing':
      return words.ringPlaneCrossingHint;
    case 'satellite-shadow':
      return words.satelliteShadowHint(event.phase, event.bodies[0] ?? '');
    case 'satellite-eclipse':
      return words.satelliteEclipseHint(event.phase);
    default:
      return words.ringOpeningHint(event.value.toFixed(1));
  }
}

/**
 * Ключ строки: род, участники и час.
 *
 * Участники обязательны у всех родов, а не у одних только спутников: тени Ио
 * и Европы ложатся на Юпитер в один и тот же час, а сближения разных пар планет
 * случаются в одном часе UTC. Без тел ключа двух строк совпадают, и вторая
 * строка исчезает в visibleRows (#295).
 */
function rowId(event: AstronomicalEvent): string {
  const hour = dateFromJulianDay(event.jd).toISOString().slice(0, 13);
  return `${event.kind}-${event.bodies.join('-')}-${hour}`;
}

function isSatelliteKind(kind: AstronomicalEvent['kind']): boolean {
  return kind === 'satellite-shadow' || kind === 'satellite-eclipse';
}

/**
 * Что из найденного показать на момент `nowJd`.
 *
 * Прошедшее уходит: событие, максимум которого был больше ONGOING_DAYS
 * назад, уже кончилось. Из строк с одним ключом остаётся первая из
 * оставшихся - у Ио это ближайшая тень, а следующая встанет на её место, как
 * только эта пройдёт, без нового поиска.
 *
 * @param rows строки по возрастанию времени, как их отдаёт поиск
 */
export function visibleRows(rows: readonly EventRow[], nowJd: number): EventRow[] {
  const seen = new Set<string>();
  const visible: EventRow[] = [];
  for (const row of rows) {
    if (row.jd < nowJd - ONGOING_DAYS || seen.has(row.key)) continue;
    seen.add(row.key);
    visible.push(row);
  }
  return visible;
}

/**
 * Когда показанное устареет: первая из показанных строк уйдёт в прошлое, и
 * на её место встанет другая или никакой.
 */
export function visibleUntil(visible: readonly EventRow[]): number {
  return Math.min(Infinity, ...visible.map((row) => row.jd + ONGOING_DAYS));
}

/**
 * До какого момента найденного хватает: у какого-то спутника пройдёт
 * последнее найденное затмение, и его строка опустеет. После этого нужен
 * новый поиск, хотя окно в пять лет ещё не пройдено.
 */
export function coveredUntil(rows: readonly EventRow[]): number {
  const last = new Map<string, number>();
  for (const row of rows) {
    if (row.group === 'planets') last.set(row.key, Math.max(last.get(row.key) ?? -Infinity, row.jd));
  }
  return Math.min(Infinity, ...[...last.values()].map((jd) => jd + ONGOING_DAYS));
}

/** Событие как строка списка и как готовое состояние сцены. */
export function describeEvent(event: AstronomicalEvent): EventRow {
  const { body, from, radii } = viewpointOf(event);
  // При частном затмении планету задевает только полутень. Ось может пересечь
  // сферу на высоте камеры, даже когда на поверхности точки под осью нет.
  // Поэтому для частной фазы оставляем внешний вид со стороны спутника.
  const surface =
    event.kind === 'satellite-shadow' && event.phase !== 'partial'
      ? surfaceEclipseView(event.bodies[0] ?? '', event.bodies[1] ?? '', event.jd)
      : null;
  // У парада, прохождения и сближения вид свободный: камера смотрит с Земли
  // наружу, а не на тело, - иначе ближайшее тело раздуется и закроет второе.
  const view: BodyView | FreeView = surface
    ? surface
    : GEOCENTRIC_KINDS.has(event.kind)
      ? geocentricView(event)
      : { kind: 'body', body, radii, ...anglesFromEcliptic(towards(body, from, event.jd)) };
  const sky: ParadeSky = event.kind === 'planet-parade' ? skyOf(event) : 'both';

  const row: EventRow = {
    id: rowId(event),
    // Слова читаются при каждом обращении: список событий держится в памяти,
    // пока дата не ушла за его край, а язык за это время могут сменить.
    get title() {
      return titleOf(event);
    },
    get hint() {
      return hintOf(event, sky);
    },
    jd: event.jd,
    date: dateFromJulianDay(event.jd),
    body,
    group: isSatelliteKind(event.kind) ? 'planets' : 'sky',
    key: isSatelliteKind(event.kind) ? `${event.kind}-${event.bodies.join('-')}` : rowId(event),
    state: {
      jd: event.jd,
      timeScale: timeScaleOf(event.kind),
      paused: pausedOn(event.kind),
      view,
    },
  };

  // У геоцентрического вида есть ещё и границы группы: по ним показ подберёт
  // поле зрения под пропорции окна. У тесной группы границы малы и поле не
  // раздвинется - вид останется таким, каким был до #255.
  if (GEOCENTRIC_KINDS.has(event.kind) && view.kind === 'free') {
    row.frame = geocentricFrame(event, view);
  }

  return row;
}

/**
 * Ближайшие события начиная с заданного момента.
 *
 * Поиск на пять лет вперёд идёт сотни миллисекунд на настольной машине и
 * секунды на телефоне, поэтому сцена зовёт не эту функцию, а
 * upcomingEventsInBackground, и держит список, пока дата сцены не ушла за его
 * край. Считать это каждый кадр было бы нечем оправдать: события не меняются
 * от того, что камера повернулась.
 *
 * Поиск начинается на ONGOING_DAYS раньше даты сцены: событие, максимум
 * которого был час назад, ещё идёт, и человек открыл сайт, может быть, ровно
 * ради него.
 */
export function upcomingEvents(fromJd: number, years = EVENT_WINDOW_YEARS): EventRow[] {
  const [from, to] = searchWindow(fromJd, years);
  return findEvents(from, to).map(describeEvent);
}

/** То же, но поиск в фоновом потоке: кадр в это время не стоит. */
export async function upcomingEventsInBackground(
  fromJd: number,
  years = EVENT_WINDOW_YEARS,
): Promise<EventRow[]> {
  const [from, to] = searchWindow(fromJd, years);
  return (await searchEvents(from, to)).map(describeEvent);
}

/**
 * Окно поиска вокруг даты: с запасом назад на идущие сейчас события и вперёд
 * на `years` лет.
 *
 * Край окна не выходит за границы диапазона дат: строка списка - это ещё и
 * предложение поставить сцену на её дату, а `clock.jd` за пределом зажимает
 * число. Строка за краем поэтому обещает невозможное - камера летит на событие,
 * часы остаются на прежней дате, и список начинает показывать не то, что видно.
 * У краев окно короче обычного, и это единственное место, где поиск отвечает
 * «ничего не найдено» до истечения пяти лет.
 */
function searchWindow(fromJd: number, years: number): [number, number] {
  return [
    Math.max(EARLIEST_JD, fromJd - ONGOING_DAYS),
    Math.min(LATEST_JD, fromJd + DAYS_PER_YEAR * years),
  ];
}

/**
 * Сколько событие ещё идёт после своего максимума, сут.
 *
 * Мерка - затмение: от первого касания до последнего солнечное затмение идёт по
 * Земле пять-шесть часов, лунное - столько же, и максимум приходится на
 * середину. Противостояние или сближение длятся сутками, и для них три часа
 * назад - это всё ещё сегодня.
 */
export const ONGOING_DAYS = 3 / 24;
