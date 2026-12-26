import { FIRST_YEAR, LAST_YEAR, TIME_SCALES } from './clock';
import { dateFromJulianDay, julianDayFromDate } from './units';
import { MAX_DISTANCE_IN_RADII, MIN_DISTANCE_IN_RADII } from '../camera/radii';
import { bodyById } from '../data/bodies';
import { GREETING_ID, greetingById } from '../data/greetings';
import { isLanguage, type Language } from '../i18n/language';

/**
 * Состояние сцены: тот кадр, которым делятся.
 *
 * Модуль не знает ни про адрес страницы, ни про интерфейс, ни про three.js -
 * только про то, из чего состоит вид: когда, откуда и на что смотрим. Так его
 * можно проверить целиком юнит-тестами, и так же он пригодится сценариям:
 * готовый вид - это те же поля, только записанные в коде, а не в ссылке.
 *
 * Разбор адреса намеренно снисходителен. Ссылку правят руками, к ней
 * приклеиваются чужие метки вроде `utm_source`, её обрезает мессенджер.
 * Испорченная часть выбрасывается поодиночке: лучше показать верную дату без
 * камеры, чем встретить человека пустой сценой и молчанием.
 */

/** Камера привязана к телу: расстояние в его радиусах и два угла вокруг него. */
export interface BodyView {
  kind: 'body';
  body: string;
  /** Расстояние до центра тела в его видимых радиусах. */
  radii: number;
  /** Азимут вокруг тела, градусы. */
  azimuth: number;
  /** Возвышение над плоскостью, градусы. */
  elevation: number;
}

/** Свободный полёт: привязки нет, поэтому положение мировое, а взгляд - углами. */
export interface FreeView {
  kind: 'free';
  /** Положение камеры в мировых координатах, км. */
  position: [number, number, number];
  /** Курс, градусы. */
  yaw: number;
  /** Тангаж, градусы. */
  pitch: number;
  /**
   * Планета, на которой стоит наблюдатель.
   *
   * Взгляд у такого вида свободный - он направлен на небо, а не на тело, - но
   * точка наблюдения принадлежит планете: стоящий под тенью спутника обязан
   * ехать вместе с планетой, а не оставаться в пустоте, откуда та уходит. Без
   * хозяина вид свободен по-настоящему - так смотрят на парад планет с места.
   */
  host?: string;
}

export interface SceneState {
  /** Юлианская дата сцены. */
  jd?: number;
  /** Сколько суток симуляции проходит за реальную секунду. */
  timeScale?: number;
  paused?: boolean;
  /**
   * Множитель размеров тел и орбит спутников, при котором снят кадр.
   *
   * От него зависят видимые радиусы тел, орбиты спутников и положение Земли
   * относительно барицентра - значит, координаты камеры в ссылке сняты при нём,
   * и без своей ступени та же ссылка показывает другой кадр (#252). Отсутствие
   * параметра значит настоящие размеры: так выглядят все ссылки, разосланные
   * до #252.
   */
  sizeExaggeration?: number;
  view?: BodyView | FreeView;
  /**
   * Язык интерфейса.
   *
   * Он тоже часть кадра, которым делятся: человек, приславший ссылку с
   * английскими подписями, показывал именно их. Отсутствие в ссылке значит
   * «на усмотрение того, кто открыл», и тогда язык выбирается как обычно.
   */
  language?: Language;
  /**
   * Поздравление, которое сейчас на экране.
   *
   * В ссылке оно живёт, пока открыта плашка: перезагрузка не должна отнимать
   * у человека открытку, которую ему прислали. Закрыл плашку - параметр уходит.
   */
  greeting?: string;
}

/**
 * Те же пределы, что у камеры (см. camera/radii.ts): разобранный вид уезжает
 * в камеру как есть, и ссылка с r=1500 теряла привязку на первом же кадре,
 * а с r=1.05 ещё и выталкивалась камерой на 1.15 (#297).
 */
const MIN_RADII = MIN_DISTANCE_IN_RADII;
const MAX_RADII = MAX_DISTANCE_IN_RADII;

/**
 * Ступени множителя размеров тел и орбит спутников - те, что отмеряет клавиша `M`.
 *
 * Множитель раздувает планетную систему согласованно: радиусы планет, спутников,
 * их орбит и колец растут вместе, расстояния между планетами остаются настоящими,
 * и все угловые соотношения внутри системы сохраняются, меняется только видимый
 * размер «модели». Раздутая планета без раздутых орбит проглотила бы свои
 * спутники: при ×10 Юпитер больше орбиты Европы.
 *
 * Лестница лежит в состоянии сцены, а не в геометрии, потому что её набор -
 * часть кадра, которым делятся: адрес принимает ровно эти ступени (#252).
 */
export const SIZE_PRESETS = [1, 10, 100, 1000] as const;

/** Дальше Солнечной системы состояние не восстанавливается, км. */
const MAX_DISTANCE = 1e11;

/**
 * Возвышение зажато у полюсов.
 *
 * На самом полюсе азимут теряет смысл - вокруг вертикали крутить нечего, - и
 * камера, пришедшая туда из ссылки, встала бы не так, как её ставили.
 */
const MAX_ELEVATION = 89;

// Диапазон годов - общий для всей сцены, см. FIRST_YEAR и LAST_YEAR в clock.ts.

const SLOWEST = TIME_SCALES[0]!;
const FASTEST = TIME_SCALES[TIME_SCALES.length - 1]!;

/**
 * Значащих цифр в записи скорости.
 *
 * Раньше скорость писалась шестью знаками после запятой. Для медленных
 * ступеней это грубо: реальное время, 1/86400 = 0.0000115741 суток в
 * секунду, уходило в адрес как 0.000012 и шло на 3,7 % быстрее настоящего.
 * Адрес переписывается каждые полсекунды, так что ошибка возникала и на
 * простой перезагрузке.
 */
const SCALE_DIGITS = 6;

/**
 * Насколько записанная скорость может отличаться от ступени лестницы и всё же
 * означать её, сут/с.
 *
 * Покрывает погрешность обеих записей: прежней, шесть знаков после запятой,
 * - до 5·10⁻⁷ по абсолютной величине, - и нынешней, шесть значащих цифр, -
 * до 5·10⁻⁶ от значения. Ступени отстоят друг от друга в разы, а промежуточные
 * скорости с ползунка этот допуск почти не задевает.
 */
function onStep(value: number, step: number): boolean {
  return Math.abs(value - step) <= 5e-7 + step * 1e-5;
}

/**
 * Скорость из адреса: ступень лестницы, если записана она, иначе как есть.
 * Привязка к ступени чинит и ссылки, уже разосланные с прежней записью.
 */
function scaleFromQuery(value: number): number {
  return TIME_SCALES.find((step) => onStep(value, step)) ?? value;
}

/** Состояние сцены строкой запроса - читаемой, а не упакованной. */
export function encodeSceneState(state: SceneState): string {
  const search = new URLSearchParams();

  if (state.jd !== undefined) search.set('d', isoFromJulianDay(state.jd));
  if (state.timeScale !== undefined) {
    search.set('t', String(Number(state.timeScale.toPrecision(SCALE_DIGITS))));
  }
  if (state.paused) search.set('p', '1');

  // Настоящие размеры в адрес не пишутся: именно их отсутствие и означает
  // ступень ×1, и так во всех ссылках, разосланные до #252.
  if (state.sizeExaggeration !== undefined && state.sizeExaggeration !== 1) {
    search.set('m', String(state.sizeExaggeration));
  }

  const { view } = state;

  if (view?.kind === 'body') {
    search.set('b', view.body);
    search.set('r', round(view.radii, 3));
    search.set('az', round(view.azimuth, 2));
    search.set('el', round(view.elevation, 2));
  } else if (view?.kind === 'free') {
    // Километры без дробной части: доли километра не переживают ни один
    // пересказ ссылки, а на межпланетных расстояниях ничего не значат.
    search.set('x', round(view.position[0], 1));
    search.set('y', round(view.position[1], 1));
    search.set('z', round(view.position[2], 1));
    search.set('yaw', round(view.yaw, 2));
    search.set('pitch', round(view.pitch, 2));
    // Планета наблюдателя: без неё ссылка поставила бы камеру в точку и
    // отпустила бы её, и человек, переславший затмение, прислал бы кадр, в
    // котором планета уходит из-под наблюдателя у него на глазах.
    if (view.host) search.set('host', view.host);
  }

  if (state.language) search.set('lang', state.language);
  if (state.greeting) search.set('greeting', state.greeting);

  // Двоеточия в дате возвращаются на место: `URLSearchParams` заменяет их
  // на `%3A`, и ссылка перестаёт читаться глазами, ради чего всё и затеяно.
  // В строке запроса двоеточие законно, и адрес остаётся правильным.
  return search.toString().replace(/%3A/g, ':');
}

/** Разобрать строку запроса, выбрасывая всё, чему нельзя верить. */
export function decodeSceneState(search: string): SceneState {
  const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const state: SceneState = {};

  const jd = julianDayFromIso(query.get('d'));
  if (jd !== null) state.jd = jd;

  const timeScale = number(query.get('t'));
  if (timeScale !== null && timeScale > 0) {
    state.timeScale = scaleFromQuery(clamp(timeScale, SLOWEST, FASTEST));
  }

  if (query.get('p') === '1') state.paused = true;
  else if (query.get('p') === '0') state.paused = false;

  // Ступень принимается только с лестницы: `m=7` не значит ничего внятного и
  // выбрасывается, как всё прочее, чему нельзя верить.
  const sizeExaggeration = number(query.get('m'));
  if (
    sizeExaggeration !== null &&
    (SIZE_PRESETS as readonly number[]).includes(sizeExaggeration)
  ) {
    state.sizeExaggeration = sizeExaggeration;
  }

  const view = decodeView(query);
  if (view) state.view = view;

  // Регистр прощается - «EN» в ссылке набирают руками, - а незнакомый язык
  // выбрасывается, как и всё прочее, чему нельзя верить.
  const language = query.get('lang')?.trim().toLowerCase();
  if (isLanguage(language)) state.language = language;

  // Регистр прощается, как у языка. Проверка по списку, а не только по виду:
  // незнакомое имя не должно даже намекать, что поздравления бывают.
  const greeting = query.get('greeting')?.trim().toLowerCase();
  if (greeting && GREETING_ID.test(greeting) && greetingById(greeting)) state.greeting = greeting;

  return state;
}

function decodeView(query: URLSearchParams): BodyView | FreeView | undefined {
  const body = query.get('b');

  // Привязка к телу важнее свободного полёта: тело в ссылке значит, что
  // человек показывал именно его, а не точку пространства.
  if (body !== null && (body === 'sun' || bodyById(body))) {
    return {
      kind: 'body',
      body,
      radii: clamp(number(query.get('r')) ?? 3.4, MIN_RADII, MAX_RADII),
      azimuth: wrapDegrees(number(query.get('az')) ?? 0),
      elevation: clamp(number(query.get('el')) ?? 0, -MAX_ELEVATION, MAX_ELEVATION),
    };
  }

  const x = number(query.get('x'));
  const y = number(query.get('y'));
  const z = number(query.get('z'));

  // Половина координат - не положение: такую камеру ставить некуда.
  if (x === null || y === null || z === null) return undefined;
  if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > MAX_DISTANCE) return undefined;

  const view: FreeView = {
    kind: 'free',
    position: [x, y, z],
    yaw: wrapDegrees(number(query.get('yaw')) ?? 0),
    pitch: clamp(number(query.get('pitch')) ?? 0, -MAX_ELEVATION, MAX_ELEVATION),
  };

  // Планета наблюдателя сверяется со списком тел, как привязка выше: держаться
  // за то, чего в сцене нет, нечем.
  const host = query.get('host');
  if (host && bodyById(host)) view.host = host;

  return view;
}

/** Дата сцены в виде, который читается в ссылке: `2032-06-01T12:00:00Z`. */
export function isoFromJulianDay(jd: number): string {
  return `${dateFromJulianDay(jd).toISOString().slice(0, 19)}Z`;
}

/** Обратный разбор: `null` вместо исключения - испорченная дата не должна ронять вид. */
export function julianDayFromIso(iso: string | null): number | null {
  if (!iso) return null;

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const year = date.getUTCFullYear();
  if (year < FIRST_YEAR || year > LAST_YEAR) return null;

  return julianDayFromDate(date);
}

function number(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null;

  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Углы приводятся к (−180, 180]: 400° и 40° - один и тот же поворот.
 *
 * Угол, уже лежащий в диапазоне, возвращается как есть. Иначе деление с
 * остатком добавляет ему хвост в последнем знаке: −119.7 превращается в
 * −119.69999999999999, и вид, прошедший через адрес страницы, перестаёт
 * совпадать с исходным по сравнению без допуска.
 */
function wrapDegrees(value: number): number {
  if (value > -180 && value <= 180) return value;

  const wrapped = (((value + 180) % 360) + 360) % 360 - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/** Число без хвоста нулей: `3.400` в ссылке только мешает читать. */
function round(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)));
}
