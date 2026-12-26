import { expect, test, type Page } from '@playwright/test';

import {
  expectNoErrors,
  frameLight,
  openScene,
  waitForFrames,
  waitForStableExposure,
} from './helpers';

/**
 * Атмосфера Земли.
 *
 * Слой рассеяния виден только с орбиты: с трёх радиусов сотня километров
 * воздуха занимает три пикселя. Поэтому камера здесь ставится туда, откуда
 * атмосферу и снимают, - на четыреста километров над поверхностью, взглядом
 * вдоль горизонта.
 *
 * Проверяется цвет, а не яркость. Голубое небо и красный закат - это одно и
 * то же рассеяние, разница только в длине пути сквозь воздух, и если в
 * коэффициентах перепутать каналы, кадр останется таким же светлым, но небо
 * станет жёлтым.
 */

/**
 * Встать на низкую орбиту и посмотреть вдоль горизонта.
 *
 * @param along угол от подсолнечной точки вдоль поверхности: 55° - день,
 *        100° - уже ночная сторона, откуда виден терминатор
 * @param ahead куда смотреть: на точку поверхности, отстоящую на столько же
 *        градусов вперёд (или назад, если отрицательно)
 * @param altitude высота над поверхностью, км: 400 - орбита, откуда атмосферу
 *        снимают в обыченном виде; 95 и 105 - тот же кадр у самой границы слоя
 */
async function lookAlongHorizon(
  page: Page,
  along: number,
  ahead: number,
  altitude = 400,
): Promise<void> {
  await page.evaluate(
    ({ along, ahead, altitude }) => {
      const sim = window.sim;
      sim.setDate('2026-08-14T12:00:00Z');
      sim.clock.paused = true;

      const earth = sim.system.find('earth');
      const e = earth.worldPosition;
      const s = sim.sun.worldPosition;

      // Орт на Солнце и орт поперёк него: ими и отмеряется угол вдоль
      // поверхности от подсолнечной точки.
      let sx = s.x - e.x;
      let sy = s.y - e.y;
      let sz = s.z - e.z;
      const sl = Math.hypot(sx, sy, sz);
      sx /= sl;
      sy /= sl;
      sz /= sl;

      let ux = 0;
      let uy = 1;
      let uz = 0;
      const dot = sx * ux + sy * uy + sz * uz;
      ux -= sx * dot;
      uy -= sy * dot;
      uz -= sz * dot;
      const ul = Math.hypot(ux, uy, uz);
      ux /= ul;
      uy /= ul;
      uz /= ul;

      const point = (degrees: number, radius: number): [number, number, number] => {
        const a = (degrees * Math.PI) / 180;
        return [
          e.x + (sx * Math.cos(a) + ux * Math.sin(a)) * radius,
          e.y + (sy * Math.cos(a) + uy * Math.sin(a)) * radius,
          e.z + (sz * Math.cos(a) + uz * Math.sin(a)) * radius,
        ];
      };

      sim.lookAt(
        point(along, earth.visualRadius + altitude),
        point(along + ahead, earth.visualRadius),
      );
    },
    { along, ahead, altitude },
  );

  // Экспозиция подтягивается полторы секунды, и меряем мы именно её результат.
  // Ждём стабильность по кадрам, а не настенную паузу: на подвешенном растере
  // секундомер соврёт, что экспозиция уже устоялась (#305).
  await waitForStableExposure(page);
  await waitForFrames(page, 3);
}

/**
 * Встать над полюсом, обращённым к Солнцу, и посмотреть на небо.
 *
 * В августе это северный полюс: там полярный день. Смотрим от антисолнечного
 * азимута - диск Солнца остаётся за спиной и не засвечивает кадр, а косой
 * свет сзади кладёт по горизонту длинный путь: небо над краем диска светится
 * заметно поверх звёзд.
 *
 * @param altitude км над поверхностью (меш над полюсом сжат до полярного
 *        радиуса - от него и считаем)
 * @param pitch уклон взгляда вверх от горизонта, градусы
 */
async function lookUpPolarSky(page: Page, altitude: number, pitch: number): Promise<void> {
  await page.evaluate(
    ({ altitude, pitch }) => {
      const sim = window.sim;
      sim.setDate('2026-08-14T12:00:00Z');
      sim.clock.paused = true;

      const earth = sim.system.find('earth');
      const e = earth.worldPosition;
      const s = sim.sun.worldPosition;

      let sx = s.x - e.x;
      let sy = s.y - e.y;
      let sz = s.z - e.z;
      const sl = Math.hypot(sx, sy, sz);
      sx /= sl;
      sy /= sl;
      sz /= sl;

      // Полярная ось в координатах сцены: q·y, второй столбец матрицы
      // поворота группы. Берём тот её конец, что обращён к Солнцу: там
      // полярный день, и небо обязано быть.
      const q = earth.group.quaternion;
      let nx = 2 * (q.x * q.y - q.w * q.z);
      let ny = 1 - 2 * (q.x * q.x + q.z * q.z);
      let nz = 2 * (q.y * q.z + q.w * q.x);
      const nl = Math.hypot(nx, ny, nz);
      nx /= nl;
      ny /= nl;
      nz /= nl;
      if (nx * sx + ny * sy + nz * sz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      // Азимут взгляда: проекция направления от Солнца, то есть спиной к нему.
      let ux = -sx;
      let uy = -sy;
      let uz = -sz;
      const dot = nx * ux + ny * uy + nz * uz;
      ux -= nx * dot;
      uy -= ny * dot;
      uz -= nz * dot;
      const ul = Math.hypot(ux, uy, uz);
      ux /= ul;
      uy /= ul;
      uz /= ul;

      // Высота отсчитана от настоящей поверхности: над полюсом меш - эллипсоид,
      // его полярный радиус, умноженный на текущий множитель размеров.
      const k = earth.visualRadius / earth.definition.radius;
      const r = earth.definition.polarRadius * k + altitude;

      // Вверх от нормали на pitch градусов: небо над горизонтом.
      const a = (pitch * Math.PI) / 180;
      const fx = nx * Math.cos(a) + ux * Math.sin(a);
      const fy = ny * Math.cos(a) + uy * Math.sin(a);
      const fz = nz * Math.cos(a) + uz * Math.sin(a);

      const cx = e.x + nx * r;
      const cy = e.y + ny * r;
      const cz = e.z + nz * r;
      sim.lookAt([cx, cy, cz], [cx + fx, cy + fy, cz + fz]);
    },
    { altitude, pitch },
  );

  // Экспозиция подтягивается полторы секунды, и меряем мы именно её результат.
  // Ждём стабильность по кадрам, а не настенную паузу: на подвешенном растере
  // секундомер соврёт, что экспозиция уже устоялась (#305).
  await waitForStableExposure(page);
  await waitForFrames(page, 3);
}

/** Узкая полоска в середине кадра: чистое небо, без земли и без углов. */
const SKY_BAND = 0.08;

test.describe('атмосфера', () => {
  test('над дневной стороной кайма голубая, у терминатора - красно-оранжевая', async ({
    page,
  }) => {
    const errors = await openScene(page);

    // Полоска поперёк горизонта: она приходится на середину кадра.
    const BAND = 0.06;

    await lookAlongHorizon(page, 55, 25);
    const day = await frameLight(page, BAND);

    // С ночной стороны, взглядом назад на терминатор: свет доходит сюда
    // сквозь всю толщу воздуха по касательной, синего в нём не остаётся.
    await lookAlongHorizon(page, 100, -28);
    const twilight = await frameLight(page, BAND);

    expect(day.median, 'дневная кайма должна светиться').toBeGreaterThan(20);
    expect(twilight.median, 'сумеречная кайма должна светиться').toBeGreaterThan(10);

    // Пороги невелики нарочно: в полоску попадает не одна кайма, но и
    // поверхность под ней, и засветка от Солнца у самого горизонта. Обе
    // подмешивают свой цвет и разницу разбавляют - а важна здесь не её
    // величина, а знак.
    const dayWarmth = day.red / day.blue;
    const twilightWarmth = twilight.red / twilight.blue;

    // Днём синего заметно больше красного.
    expect(dayWarmth).toBeLessThan(0.85);
    // У терминатора наоборот: красного больше синего. Перепутанные местами
    // каналы дали бы ровно обратную картину - жёлтое небо и синий закат, - и
    // яркость кадра при этом не изменилась бы вовсе.
    expect(twilightWarmth).toBeGreaterThan(1.0);
    expect(twilightWarmth / dayWarmth).toBeGreaterThan(1.25);

    expectNoErrors(errors);
  });

  test('слой кончается там, где кончается воздух, а не размазан по небу', async ({ page }) => {
    const errors = await openScene(page);

    await lookAlongHorizon(page, 55, 25);

    // Толщина слоя - сотня километров на радиусе в шесть с половиной тысяч,
    // и на кадре с орбиты это узкая кайма у горизонта, а не половина неба.
    // Проверяется по верхней части кадра: там, выше каймы, должно быть
    // космически черно.
    const sky = await page.evaluate(() => {
      const element = window.sim.viewport.renderer.domElement;
      return { width: element.clientWidth, height: element.clientHeight };
    });
    expect(sky.height).toBeGreaterThan(0);

    const shot = (await page.screenshot()).toString('base64');
    const rows = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();

      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);

      const column = Math.floor(image.width * 0.5);
      const brightness = (y: number) => {
        const i = (y * image.width + column) * 4;
        return (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
      };

      // Верхняя четверть кадра - заведомо небо; полоса у середины - кайма.
      let sky = 0;
      for (let y = 0; y < image.height * 0.25; y += 4) sky = Math.max(sky, brightness(y));

      let limb = 0;
      for (let y = image.height * 0.45; y < image.height * 0.55; y += 2) {
        limb = Math.max(limb, brightness(y));
      }

      return { sky, limb };
    }, shot);

    expect(rows.limb, 'кайма у горизонта светится').toBeGreaterThan(30);
    // Выше слоя воздуха нет: там только звёзды, и они в этот столбец не
    // попадают. Свечение, размазанное по всему небу, здесь бы и вылезло.
    expect(rows.sky).toBeLessThan(rows.limb * 0.15);

    expectNoErrors(errors);
  });
});

/**
 * Подлёт вплотную к поверхности.
 *
 * Сто километров воздуха - ровно та граница, на которой оболочка слоя
 * переключается на изнанку. Долгое время вместе с ней гас и весь слой:
 * изнанка по глубине лежит за спиной планеты, тест глубины отбрасывал её
 * фрагменты, и дымка выключалась в один кадр. Слой резал луч и по сфере
 * экваториального радиуса, хотя меш планеты - эллипсоид: над полюсом
 * поверхность на два десятка километров ниже, и там воздух кончался
 * задолго до земли.
 */
test.describe('подлёт вплотную', () => {
  // Тот же приём, что в тесте выше: полоска через середину кадра, а в ней
  // - вечернее небо у терминатора. Кадр подобран зондом: с 91 градуса от
  // подсолнечной точки полоска целиком в воздухе, без диска и засветки.
  const BAND = 0.06;

  // Здесь камера переставляется трижды, и после каждого шага ждём, пока
  // устоится экспозиция, а потом снимаем кадр. На программном растре в CI
  // это дольше двух минут, поэтому предел теста поднят.
  test.setTimeout(300_000);

  test('ниже 100 км дымка над терминатором не гаснет', async ({ page }) => {
    const errors = await openScene(page);

    // Снаружи слоя, 105 км: здесь дымка была видна и прежде - от этой
    // яркости и считаем провал.
    await lookAlongHorizon(page, 91, -2, 105);
    const outside = await frameLight(page, BAND);
    expect(outside.median, 'дымка над терминатором должна светиться').toBeGreaterThan(10);

    // 95 км - те же пять километров ниже, кадр тот же. Воздуха в луче здесь
    // не меньше, а больше: провал в темноту физически невозможен.
    await lookAlongHorizon(page, 91, -2, 95);
    const inside = await frameLight(page, BAND);
    expect(inside.median, 'дымка на 95 км').toBeGreaterThan(outside.median * 0.5);

    // Десять километров - сцена из ишью: провести на этой высоте сутки.
    await lookAlongHorizon(page, 91, -2, 10);
    const low = await frameLight(page, BAND);
    expect(low.median, 'дымка на 10 км').toBeGreaterThan(outside.median * 0.5);
    // И небо при этом голубое, а не чёрное: рассеивание коротких волн.
    expect(low.red / low.blue, 'вечернее небо голубое').toBeLessThan(1);

    expectNoErrors(errors);
  });

  test('над полюсом на 10 км небо есть', async ({ page }) => {
    const errors = await openScene(page);

    await lookAlongHorizon(page, 91, -2, 105);
    const limb = await frameLight(page, BAND);
    expect(limb.median, 'дымка над терминатором должна светиться').toBeGreaterThan(10);

    // Меш Земли - сжатый эллипсоид: у полюса поверхность на 21,4 км ниже
    // сферы, которой слой считал планету. Десять километров над полюсом -
    // это одиннадцать километров «внутри» сферы, и прежний срез выбрасывал
    // весь кадр: ни неба, ни горизонта. Полярный день - небо обязано быть,
    // и в августе оно здесь голубое: Солнце за спиной, путь поперёк луча
    // короткий, красная часть спектра до полюса доходит почти без потерь.
    await lookUpPolarSky(page, 10, 8);
    const pole = await frameLight(page, SKY_BAND);
    expect(pole.median, 'небо над полюсом').toBeGreaterThan(10);
    expect(pole.red / pole.blue, 'полярное небо голубое').toBeLessThan(1);

    expectNoErrors(errors);
  });
});
