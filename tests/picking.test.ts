import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';

import { pickBody, type PickCandidate } from '../src/ui/picking';

/**
 * Выбор тела под курсором.
 *
 * Всё здесь строится на настоящей камере three.js, а не на подставных
 * координатах: проверяется именно связка «проекция плюс правило выбора», и
 * подменять проекцию значило бы проверять половину.
 */

const WIDTH = 1280;
const HEIGHT = 720;

function camera(): PerspectiveCamera {
  const result = new PerspectiveCamera(50, WIDTH / HEIGHT, 1, 1e12);
  // Камера в начале координат смотрит вдоль -z: те же координаты сцены, в
  // которых живёт плавающее начало.
  result.updateMatrixWorld(true);
  result.updateMatrix();
  result.matrixWorldInverse.copy(result.matrixWorld).invert();
  return result;
}

function body(id: string, position: [number, number, number], radius: number): PickCandidate {
  return {
    id,
    renderPosition: new Vector3(...position),
    radius,
    isDrawn: () => true,
  };
}

const centre = { x: WIDTH / 2, y: HEIGHT / 2 };

describe('выбор тела под курсором', () => {
  it('в середину диска планеты не вклинивается спутник-крошка перед ней', () => {
    // Вид с тридцати радиусов Марса. Фобос обходит планету в 2.8 радиуса,
    // то есть почти всегда проецируется на её диск, а угловой размер у него
    // при этом - десятая доля пикселя: одиннадцать километров против трёх с
    // половиной тысяч.
    const distance = 3396.2 * 30;
    const mars = body('mars', [0, 0, -distance], 3396.2);
    const phobos = body('phobos', [120, 0, -distance * 0.92], 11.267);

    const hit = pickBody(centre.x, centre.y, [mars, phobos], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('mars');
  });

  it('спутник на диске планеты выбирается, если курсор ближе к нему', () => {
    // Ио на фоне Юпитера: вот ради чего точка вообще может побеждать диск.
    // Курсор наведён на спутник, а не на середину планеты. Орбита Ио - 5.9 R_J
    // перед Юпитером (при камере в 20 R_J это ~0.705 дистанции; прежнее 0.97
    // ставило спутник на 0.82 R_J от центра, то есть внутрь самой планеты).
    const distance = 71492 * 20;
    const jupiter = body('jupiter', [0, 0, -distance], 71492);
    const io = body('io', [40000, 0, -distance * 0.705], 1821.6);

    const camera_ = camera();
    const point = new Vector3(40000, 0, -distance * 0.705).project(camera_);
    const x = (point.x * 0.5 + 0.5) * WIDTH;
    const y = (0.5 - point.y * 0.5) * HEIGHT;

    const hit = pickBody(x, y, [jupiter, io], camera_, WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('io');
  });

  it('из двух точек в одном пикселе выбирается крупная', () => {
    // Правило, которое было и раньше: с орбиты Земли Юпитер и его спутники
    // стоят в одном пикселе, и щелчок по нему означает Юпитер.
    const distance = 6e8;
    const jupiter = body('jupiter', [0, 0, -distance], 71492);
    const ganymede = body('ganymede', [1e6, 0, -distance], 2631.2);

    const hit = pickBody(centre.x, centre.y, [jupiter, ganymede], camera(), WIDTH, HEIGHT);

    expect(hit?.candidate.id).toBe('jupiter');
  });

  it('вдали от всех тел не выбирается ничего', () => {
    const mars = body('mars', [0, 0, -1e6], 3396.2);

    const hit = pickBody(20, 20, [mars], camera(), WIDTH, HEIGHT);

    expect(hit).toBeNull();
  });
});

/*
 * Край видимого диска.
 *
 * Планету рисует геометрия, и её видимый край - это луч, касательный к шару.
 * Угол касания больше дуги radiusKm / distanceKm, и тем сильнее, чем тело
 * ближе: раньше выбор мерился дугой, поэтому точка между дугой и касательной
 * оказывалась пустотой - при крупном теле разрыв в сотни пикселей.
 */
describe('попадание по видимому краю тела', () => {
  // Кадр из задачи: 1280 × 600 при вертикальном угле 55° - та рамка, где
  // промах ловили. Угол здесь именно 55°, как у viewport, а не 50°.
  const CLOSE_FOV = 55;
  const CLOSE_WIDTH = 1280;
  const CLOSE_HEIGHT = 600;
  const EARTH = 6371;

  function closeCamera(): PerspectiveCamera {
    const result = new PerspectiveCamera(CLOSE_FOV, CLOSE_WIDTH / CLOSE_HEIGHT, 1, 1e12);
    result.updateMatrixWorld(true);
    result.updateMatrix();
    result.matrixWorldInverse.copy(result.matrixWorld).invert();
    return result;
  }

  it('точка у самого видимого края крупной планеты попадает по ней', () => {
    // Земля в 1.15 её радиуса от камеры закрывает весь кадр. Точка из задачи -
    // 570 пикселей от середины: касательная даёт радиус 658 пикселя, дуга -
    // 544, и по дуге этот щелчок считался промахом.
    const earth = body('earth', [0, 0, -EARTH * 1.15], EARTH);

    const hit = pickBody(70, 300, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('точка за видимым краем диска не выбирается', () => {
    // Земля в 2.2 радиуса: касательная - 300 пикселей от середины кадра, дуга
    // рисовала 289. Исправление не должно раздвигать диск дальше касательной,
    // иначе промах начнёт попадать в небо вокруг планеты.
    const earth = body('earth', [0, 0, -EARTH * 2.2], EARTH);

    const hit = pickBody(
      CLOSE_WIDTH / 2 + 330,
      CLOSE_HEIGHT / 2,
      [earth],
      closeCamera(),
      CLOSE_WIDTH,
      CLOSE_HEIGHT,
    );

    expect(hit).toBeNull();
  });

  it('камера на поверхности тела всё равно выбирает его', () => {
    // На поверхности отношение радиуса к расстоянию равно единице - граница
    // области определения asin. Тело заполняет весь кадр, и промах здесь
    // означал бы, что радиус стал NaN: тест диска с NaN всегда ложен.
    const earth = body('earth', [0, 0, -EARTH], EARTH);

    const hit = pickBody(20, 20, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('камера внутри тела выбирает его, а не теряет из-за NaN', () => {
    // Внутри шара отношение больше единицы. Силуэт от этого шире прямого угла
    // не становится, но и числом быть не перестаёт.
    const earth = body('earth', [0, 0, -EARTH * 0.9], EARTH);

    const hit = pickBody(20, 20, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('щелчок в 500 пикселях от центра Земли в 1.5 радиуса попадает по ней', () => {
    // Точка (140, 300) из задачи #256: луч через неё проходит через Землю на
    // 0.983 её радиуса, то есть сквозь планету. Перевод касательной в пиксели
    // дугой давал радиус выбора 456 пикселей против честных 515, и точка
    // попадала в разрыв: подсветки нет, щелчок захватывает мышь.
    const earth = body('earth', [0, 0, -EARTH * 1.5], EARTH);

    const hit = pickBody(140, 300, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('щелчок в 440 пикселях от центра Земли в 1.5 радиуса попадает по ней', () => {
    // Контрольная точка (200, 300) из той же задачи - она попадала и раньше.
    const earth = body('earth', [0, 0, -EARTH * 1.5], EARTH);

    const hit = pickBody(200, 300, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('точка в 530 пикселях от центра Земли в 1.5 радиуса лежит за диском', () => {
    // Контрольная точка (110, 300): луч проходит в 1.015 радиуса от центра,
    // за касательной. Исправление не должно захватывать и небо вокруг шара.
    const earth = body('earth', [0, 0, -EARTH * 1.5], EARTH);

    const hit = pickBody(110, 300, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit).toBeNull();
  });

  it('вне оптической оси луч попадает и в дальний край наклонного диска', () => {
    // Земля в 3 радиуса под 25° к оси взгляда. Её центр проецируется в 909
    // пикселей, а видимый диск - уже не круг, а эллипс: ближний к середине
    // кадра край в 213 пикселях от центра, дальний - в 297. Круг радиуса
    // касательной (212 пикселей) дальний край не накрывал, и точка
    // (1160, 300) промахивалась, хотя луч идёт сквозь Землю на 0.88 радиуса.
    const distance = EARTH * 3;
    const tilt = (25 * Math.PI) / 180;
    const earth = body('earth', [distance * Math.sin(tilt), 0, -distance * Math.cos(tilt)], EARTH);

    const hit = pickBody(1160, 300, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit?.candidate.id).toBe('earth');
  });

  it('точка за дальним краем наклонного диска не выбирается', () => {
    // Та же наклонная Земля, но (1225, 300) - за касательной: луч проходит в
    // 1.047 радиуса от центра. За краем эллипса должно оставаться небо.
    const distance = EARTH * 3;
    const tilt = (25 * Math.PI) / 180;
    const earth = body('earth', [distance * Math.sin(tilt), 0, -distance * Math.cos(tilt)], EARTH);

    const hit = pickBody(1225, 300, [earth], closeCamera(), CLOSE_WIDTH, CLOSE_HEIGHT);

    expect(hit).toBeNull();
  });

  it('нулевые размеры холста возвращают null без NaN', () => {
    const earth = body('earth', [0, 0, -EARTH * 1.5], EARTH);

    expect(pickBody(100, 100, [earth], closeCamera(), 0, CLOSE_HEIGHT)).toBeNull();
    expect(pickBody(100, 100, [earth], closeCamera(), CLOSE_WIDTH, 0)).toBeNull();
  });

  it('пустой список кандидатов возвращает null без обращения к камере', () => {
    expect(pickBody(100, 100, [], {} as PerspectiveCamera, CLOSE_WIDTH, CLOSE_HEIGHT)).toBeNull();
  });

  it('тело с центром за плоскостью камеры выбирается, если луч бьёт в его поверхность', () => {
    // Центр Земли позади камеры (z = +0.05 R > 0), но камера снаружи шара
    // (1.051 R от центра) и луч через нижний край кадра (0.966 R) бьёт в
    // поверхность. Прежний отсев по projectToScreen(центр) терял планету целиком.
    const earth = body('earth', [0, -EARTH * 1.05, EARTH * 0.05], EARTH);

    const hit = pickBody(
      CLOSE_WIDTH / 2,
      CLOSE_HEIGHT - 20,
      [earth],
      closeCamera(),
      CLOSE_WIDTH,
      CLOSE_HEIGHT,
    );

    expect(hit?.candidate.id).toBe('earth');
  });

  it('из двух перекрывающихся дисков выбирается ближайший по точке входа луча', () => {
    const far = body('far', [0, 0, -EARTH * 4], EARTH * 1.5);
    const near = body('near', [0, 0, -EARTH * 2], EARTH * 0.5);

    const hit = pickBody(
      CLOSE_WIDTH / 2,
      CLOSE_HEIGHT / 2,
      [far, near],
      closeCamera(),
      CLOSE_WIDTH,
      CLOSE_HEIGHT,
    );

    expect(hit?.candidate.id).toBe('near');
  });
});
