import { expect, test, type Page } from '@playwright/test';

import {
  expectNoErrors,
  frameLight,
  openScene,
  waitForFrames,
  waitForStableExposure,
} from './helpers';

/**
 * Затмение глазами наблюдателя на планете.
 *
 * Обычные затмения в этих тестах смотрят на тень снаружи: камера висит над
 * планетой и видит чёрное пятно на её диске. Здесь - обратная точка: камера
 * стоит на самой планете, под осью тени, и смотрит вверх, на Солнце, которое
 * закрывает спутник. И снова меряются пиксели: закрыто Солнце или нет, решают
 * в шейдере, наружу это не выходит.
 *
 * Сравнение всегда с контрольным кадром: та же точка наблюдения чуть в стороне
 * от оси тени, где спутник уже не накрывает Солнце. Тёмный центр сам по себе
 * ничего не значит - небосвод и без затмения черен; значение имеет разность.
 */

/**
 * Зафиксировать пост-обработку кадра, которым меряют свет.
 *
 * Ступень качества сцена выбирает сама, по скорости кадра: на видеокарте
 * остаются bloom и сглаживание, на программном растеризаторе они уходят. И
 * если сглаживание правит только край диска, то bloom - экранное свечение
 * Солнца - размазывает его свет на несколько солнечных радиусов и заполняет
 * им тень рядом. Кольцеобразное затмение от этого не исчезает и не появляется,
 * но замер перестаёт его видеть: на живой видеокарте с bloom центр кадра
 * 247,9, с выключенным bloom - 0,0 при ровно том же кадре.
 *
 * Поэтому меряем кадр, который не зависит от того, какая машина его рисовала.
 * Сглаживание оставляем включённым явно: иначе оно осталось бы таким, на
 * какой ступени застал вызов, то есть снова зависимым от машины.
 */
async function holdMeasuredFrame(page: Page): Promise<void> {
  await page.evaluate(() => {
    const sim = window.sim;
    sim.quality.update = () => false;
    sim.viewport.setMsaaEnabled(true);
    sim.viewport.setBloomEnabled(false);
    sim.viewport.setResolutionScale(1);
  });
  // Сглаживание меняет буфер, поэтому материалы пересобираются: кадр-другой
  // сцена рисует прошлой программой.
  await waitForFrames(page, 4);

  // Если адаптация всё-таки вернёт свечение, замер мерил бы не то, о чём
  // говорит тест, - проверка на месте, а не через полчаса падения.
  expect(
    await page.evaluate(() => window.sim.viewport.bloom.enabled),
    'свечение Солнца не снято',
  ).toBe(false);
}

/** Момент наибольшей фазы: тень Ио на Юпитере, Солнце почти в зените. */
const IO_MAXIMUM = '2026-08-13T13:35:57Z';
/** Кольцеобразное прохождение Фобоса по Солнцу. */
const PHOBOS_MAXIMUM = '2026-08-08T04:38:38Z';

/** Насколько отойти от оси тени в контрольной точке, км. */
const IO_ASIDE_KM = 3000;
const PHOBOS_ASIDE_KM = 60;

/** Высота наблюдателя над поверхностью, км: та же, что у `surfaceEclipse`. */
const OBSERVER_ALTITUDE_KM = 200;

/**
 * Допуск по высоте наблюдателя, км.
 *
 * За полчаса сцены Юпитер проезжает по орбите больше двадцати тысяч
 * километров: не вези он камеру под собой, наблюдатель остался бы снаружи, в
 * тысячах километров от края планеты. Порог взят по высоте стояния - унос
 * такого же порядка уже означает, что наблюдатель не на планете.
 */
const ALTITUDE_DRIFT_KM = 200;

interface Vec {
  x: number;
  y: number;
  z: number;
}

/**
 * Точка на высоте наблюдения, куда упирается ось тени, - или null, если ось
 * проходит мимо планеты. Расчёт здесь свой, прямой: тест проверяет картинку
 * независимой геометрией, а не тем же кодом, который проверяет.
 */
async function axisPoint(page: Page, date: string, caster: string, target: string): Promise<Vec | null> {
  return page.evaluate(
    ({ date, caster, target, altitudeKm }) => {
      const sim = window.sim;
      sim.setDate(date);
      sim.clock.paused = true;

      const s = sim.system.find(caster).worldPosition;
      const t = sim.system.find(target);
      const h = t.worldPosition;

      const L = Math.hypot(s.x, s.y, s.z) || 1;
      const a = { x: s.x / L, y: s.y / L, z: s.z / L };

      const radius = t.visualRadius + altitudeKm;
      const along = h.x * a.x + h.y * a.y + h.z * a.z;
      const c = h.x * h.x + h.y * h.y + h.z * h.z - radius * radius;
      const discriminant = along * along - c;
      if (discriminant < 0) return null;

      const t0 = along - Math.sqrt(discriminant);
      return { x: a.x * t0, y: a.y * t0, z: a.z * t0 };
    },
    { date, caster, target, altitudeKm: OBSERVER_ALTITUDE_KM },
  );
}

/** Встать в точку на высоте наблюдения и смотреть на Солнце; выждать exposure. */
async function lookAtSunFrom(page: Page, point: Vec, fovDeg = 6): Promise<void> {
  await page.evaluate(
    ({ point, fovDeg }) => {
      const sim = window.sim;
      sim.viewport.baseFov = fovDeg;
      sim.lookAt([point.x, point.y, point.z], [0, 0, 0]);
    },
    { point, fovDeg },
  );

  // Экспозиция подтягивается полторы секунды; без паузы мерили бы полпути.
  // Ждём стабильность по кадрам, а не настенную паузу: на подвешенном растере
  // секундомер соврёт (#305).
  await waitForStableExposure(page);
  await waitForFrames(page, 3);
}

/**
 * Свет в центральном диске фиксированного радиуса: средняя яркость и доля
 * светлых пикселей.
 *
 * Минимум по кадру для этого теста не годится: чёрные пиксели бывают и в
 * контрольном кадре - космос вне ореола, тёмный край спутника у границы
 * поля, - и минимум там ровно нуль. Любой порог от него превращается в
 * сравнение `0 < 0`. Средняя яркость по одному и тому же диску в обоих
 * кадрах различает их в разы: закрытое Солнце - не одна тёмная клетка,
 * а потемнение всей области, и доля светлых пикселей это же фиксирует
 * как долю площади.
 */
async function spotLight(page: Page, radiusPx: number): Promise<{ mean: number; brightShare: number }> {
  const shot = (await page.screenshot()).toString('base64');
  return page.evaluate(async ([base64, radius]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64 as string}`;
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);

    const cx = image.width / 2;
    const cy = image.height / 2;
    let sum = 0;
    let bright = 0;
    let count = 0;
    for (let y = cy - radius; y < cy + radius; y += 2) {
      for (let x = cx - radius; x < cx + radius; x += 2) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > radius * radius) continue;
        const i = ((y | 0) * image.width + (x | 0)) * 4;
        const light = (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
        sum += light;
        // 40 - ниже уровня ореола, выше шума и звёздного фона.
        if (light >= 40) bright += 1;
        count += 1;
      }
    }
    return { mean: sum / count, brightShare: bright / count };
  }, [shot, radiusPx] as const);
}

/** Точка на том же расстоянии от центра планеты, но в стороне от оси тени. */
async function asideOf(page: Page, point: Vec, km: number): Promise<Vec> {
  return page.evaluate(({ point, km }) => {
    const r = Math.hypot(point.x, point.y, point.z);
    const n = { x: point.x / r, y: point.y / r, z: point.z / r };
    // Любое направление, перпендикулярное оси: берём координатную ось,
    // наименее выровненную с n, - иначе векторное произведение вырождается.
    const base =
      Math.abs(n.x) < 0.5 ? { x: 1, y: 0, z: 0 } : Math.abs(n.y) < 0.5 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
    let p = {
      x: n.y * base.z - n.z * base.y,
      y: n.z * base.x - n.x * base.z,
      z: n.x * base.y - n.y * base.x,
    };
    const L = Math.hypot(p.x, p.y, p.z) || 1;
    p = { x: p.x / L, y: p.y / L, z: p.z / L };
    const shifted = { x: point.x + p.x * km, y: point.y + p.y * km, z: point.z + p.z * km };
    const k = r / Math.hypot(shifted.x, shifted.y, shifted.z);
    return { x: shifted.x * k, y: shifted.y * k, z: shifted.z * k };
  }, { point, km });
}

/**
 * Передвинуть время сцены на несколько секунд одним прыжком и дождаться кадров.
 *
 * Прыжком, а не разгоном часов: разгон меряет, сколько машина успела отрисовать
 * за секунду своего времени, а проверка обязана быть одинаковой и на видеокарте,
 * и без неё.
 */
async function jumpSceneSeconds(page: Page, seconds: number): Promise<void> {
  await page.evaluate((seconds) => {
    const sim = window.sim;
    sim.clock.paused = true;
    sim.clock.jd = sim.clock.jd + seconds / 86_400;
  }, seconds);
  await waitForFrames(page, 4);
}

/**
 * Что видит наблюдатель: свою высоту над планетой и насколько спутник сдвинулся
 * с Солнца. Углы считаются заново по мировым положениям тел, независимо от того,
 * куда смотрит камера, - иначе проверяемое лезло бы в проверку.
 */
async function observerSight(page: Page, host: string, caster: string): Promise<{
  altitudeKm: number;
  separationDeg: number;
  sunRadiusDeg: number;
  satelliteRadiusDeg: number;
}> {
  return page.evaluate(
    ({ host, caster }) => {
      const sim = window.sim;
      const from = sim.flight.worldPosition;
      const DEG = 180 / Math.PI;

      // Солнце в сцене живёт отдельным телом, а не в списке `system.find`.
      const look = (center: { x: number; y: number; z: number }, radius: number) => {
        const dx = center.x - from.x;
        const dy = center.y - from.y;
        const dz = center.z - from.z;
        const distance = Math.hypot(dx, dy, dz) || 1;
        return {
          x: dx / distance,
          y: dy / distance,
          z: dz / distance,
          radiusDeg: Math.asin(Math.min(1, radius / distance)) * DEG,
        };
      };

      const sun = look(sim.sun.worldPosition, sim.sun.visualRadius);
      const body = sim.system.find(caster);
      const satellite = look(body.worldPosition, body.visualRadius);
      const dot = sun.x * satellite.x + sun.y * satellite.y + sun.z * satellite.z;
      const planet = sim.system.find(host);

      return {
        altitudeKm: from.distanceTo(planet.worldPosition) - planet.visualRadius,
        separationDeg: Math.acos(Math.max(-1, Math.min(1, dot))) * DEG,
        sunRadiusDeg: sun.radiusDeg,
        satelliteRadiusDeg: satellite.radiusDeg,
      };
    },
    { host, caster },
  );
}

test.describe('затмение с поверхности планеты', () => {
  test('готовый вид ставит наблюдателя на Юпитер, и там Ио закрывает Солнце', async ({
    page,
  }) => {
    const errors = await openScene(page);

    // Положение наблюдателя рассчитано для настоящего радиуса Юпитера.
    await page.keyboard.press('KeyM');
    expect(await page.evaluate(() => window.sim.system.getSizeExaggeration())).toBe(10);
    await page.getByRole('button', { name: /Виды/ }).click();
    await page.locator('[data-scenario="io-eclipse-from-jupiter"]').click();
    expect(await page.evaluate(() => window.sim.system.getSizeExaggeration())).toBe(1);
    // Вид переставляет наблюдателя и осветляет кадр: ждём устоявшуюся
    // экспозицию по кадрам, а не настенную паузу (#305).
    await waitForStableExposure(page);
    await waitForFrames(page, 3);

    // Камеру ставит на саму планету: до центра Юпитера чуть больше его
    // радиуса, а не три радиуса, как у наружного облёта.
    const altitude = await page.evaluate(() => {
      const sim = window.sim;
      const jupiter = sim.system.find('jupiter');
      const d = sim.flight.worldPosition.distanceTo(jupiter.worldPosition);
      return d / jupiter.visualRadius;
    });
    expect(altitude).toBeGreaterThan(1);
    expect(altitude).toBeLessThan(1.2);

    // Вид на Солнце близок к зениту, поэтому в кадре только небо: тёмное
    // пятно в центре может значить только одно - спутник на Солнце. Но
    // чернота сама по себе не доказательство (небо черно и без затмения),
    // так что рядом ставим контроль: та же точка в 3 000 км от оси тени,
    // где Ио уходит за край солнечного диска и небо вспыхивает.
    const axis = await axisPoint(page, IO_MAXIMUM, 'io', 'jupiter');
    expect(axis, 'ось тени Ио должна упираться в Юпитер').not.toBeNull();
    // `axisPoint` зовёт `sim.setDate(IO_MAXIMUM)` без `frame.apply`: пока идёт
    // пауза на медленном программном растеризаторе, камера остаётся у уехавшего
    // Юпитера и возвращается на `IO_MAXIMUM` только в следующем кадре.
    await waitForFrames(page, 2);

    // Положение - сверка с точкой, посчитанной в обход сцены: вид с округлён
    // до точности адреса, поэтому расходиться им положено на доли метра.
    const deviation = await page.evaluate(
      (point) => {
        const p = window.sim.flight.worldPosition;
        return Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z);
      },
      axis!,
    );
    expect(deviation, 'вид поставил наблюдателя не на ось тени').toBeLessThan(1);

    // Приближение - только зумом, без перестановки: кадр меряют там же, куда
    // поставил щелчок по виду, а не там, куда поставил тест.
    await page.evaluate(() => {
      window.sim.viewport.baseFov = 6;
    });
    // Кадр меряется при устоявшейся экспозиции: ждём её по кадрам, а не
    // настенную паузу (#305).
    await waitForStableExposure(page);
    await waitForFrames(page, 3);
    // Диск 24 px: при fov 6° на вьюпорте 600 px радиус Ио ~30 px, поэтому
    // затмённый кадр - сплошное тело; в контрольном в диск входят Солнце
    // (радиус ~5 px) и корона (~17 px) - примерно половина площади света.
    // Свечение здесь не мешает: в затмённом кадре яркого не остаётся вовсе,
    // поэтому он выходит одинаковым и на видеокарте, и на растеризаторе.
    const eclipsed = await spotLight(page, 24);

    await lookAtSunFrom(page, await asideOf(page, axis!, IO_ASIDE_KM));
    const control = await spotLight(page, 24);

    // Замерено: на оси mean = 0, brightShare = 0; вне оси mean ~91,
    // brightShare ~0.5. Пороги отделены от замеров в разы.
    expect(control.mean, 'вне оси тени Солнце с Юпитера ярко видно').toBeGreaterThan(40);
    expect(eclipsed.mean, 'на оси тени тот же диск не затемнён').toBeLessThan(control.mean * 0.1);
    expect(control.brightShare, 'вне оси тени половина диска светится').toBeGreaterThan(0.35);
    expect(eclipsed.brightShare, 'на оси тени остались светлые пиксели').toBeLessThan(0.02);

    expectNoErrors(errors);
  });

  test('Юпитер уходит по орбите, а наблюдатель остаётся на нём', async ({ page }) => {
    const errors = await openScene(page);

    await page.getByRole('button', { name: /Виды/ }).click();
    await page.locator('[data-scenario="io-eclipse-from-jupiter"]').click();
    await page.waitForTimeout(1500);
    await waitForFrames(page, 3);

    // Камеру ставит в свободный вид - он смотрит в небо, а не на тело, - но
    // система отсчёта у этой точки своя: планета, под ней.
    const held = await page.evaluate(() => ({
      target: window.sim.frame.targetId as string | null,
      orbiting: window.sim.orbit.isActive as boolean,
    }));
    expect(held.target, 'наблюдателя не привязало к планете').toBe('jupiter');
    // Орбитального режима здесь быть не должно: он разворачивает взгляд на центр
    // планеты, а наблюдатель стоит под Солнцем и смотрит вверх.
    expect(held.orbiting, 'вид с поверхности включил орбитальный режим').toBe(false);

    const start = await observerSight(page, 'jupiter', 'io');
    expect(
      Math.abs(start.altitudeKm - OBSERVER_ALTITUDE_KM),
      'наблюдатель встал не на свою высоту',
    ).toBeLessThan(1);

    // Полминуты сцены. Тень Ио проходит за это время по диску больше тысячи
    // километров и всё ещё накрывает Солнце, а Юпитер успевает проехать по
    // своей орбите около четырёхсот километров.
    await jumpSceneSeconds(page, 30);
    const soon = await observerSight(page, 'jupiter', 'io');
    expect(
      soon.separationDeg + soon.sunRadiusDeg,
      'Ио перестала закрывать Солнце',
    ).toBeLessThan(soon.satelliteRadiusDeg);

    // И полчаса: двадцать три тысячи километров по орбите. Без привязки камера
    // осталась бы висеть там, где её поставили, и планета отошла бы от неё на
    // тысячи километров - наблюдатель оказался бы снаружи, в пустоте.
    await jumpSceneSeconds(page, 30 * 60);
    const later = await observerSight(page, 'jupiter', 'io');
    expect(
      Math.abs(later.altitudeKm - start.altitudeKm),
      'наблюдателя унесло с Юпитера',
    ).toBeLessThan(ALTITUDE_DRIFT_KM);

    expectNoErrors(errors);
  });

  test('ссылка на наблюдателя возвращает его на ту же планету', async ({ page }) => {
    const errors = await openScene(page);

    await page.getByRole('button', { name: /Виды/ }).click();
    await page.locator('[data-scenario="io-eclipse-from-jupiter"]').click();
    // Адрес переписывается раз в полсекунды: ждём, пока в нём появится планета.
    await expect.poll(() => page.url(), { timeout: 10_000 }).toContain('host=jupiter');

    const url = page.url();
    await openScene(page, { url: url.slice(url.indexOf('/?')) });

    // Перезагрузка по ссылке - это ровно тот же кадр: и точка наблюдения, и
    // планета, которая везёт камеру под собой.
    expect(await page.evaluate(() => window.sim.frame.targetId)).toBe('jupiter');
    const sight = await observerSight(page, 'jupiter', 'io');
    expect(
      Math.abs(sight.altitudeKm - OBSERVER_ALTITUDE_KM),
      'после перезагрузки наблюдатель не на своей высоте',
    ).toBeLessThan(1);

    expectNoErrors(errors);
  });

  test('с Марса Фобос оставляет тёмный диск внутри кольца света', async ({ page }) => {
    const errors = await openScene(page);

    // Солнце в кадре ярче, чем может показать кадр, и его свечение заполняет
    // собой тень, поэтому кадр фиксируется до первого замера.
    await holdMeasuredFrame(page);

    const axis = await axisPoint(page, PHOBOS_MAXIMUM, 'phobos', 'mars');
    expect(axis, 'ось тени Фобоса должна упираться в Марс').not.toBeNull();

    // Солнце с Марса почти вдвое больше Фобоса, поэтому тот не закрывает его:
    // посреди сияния остаётся чёрный диск, и это кольцеобразное затмение.
    // fov 6° на вьюпорте 600 px: радиус Фобоса ~10 px, солнечного диска
    // ~18 px, короны ~60 px. Меряем диск кругом 9 px: на оси в нём только
    // тело, в контроле - сплошная середина Солнца.
    await lookAtSunFrom(page, axis!);
    const centre = await spotLight(page, 9);
    const ring = await frameLight(page, 0.06, 6);

    await lookAtSunFrom(page, await asideOf(page, axis!, PHOBOS_ASIDE_KM));
    const control = await spotLight(page, 9);

    // Замерено: на оси mean ~0.07, вне оси mean ~250, brightShare 1.
    // Контроль - тот же вид в стороне от оси: там в центре кадра Солнце
    // целиком. На оси тело заметно его глушит - но не гасит вовсе.
    expect(control.mean, 'вне оси тени центр кадра - солнечный диск').toBeGreaterThan(100);
    expect(centre.mean, 'Фобос не затемняет центр кадра').toBeLessThan(control.mean * 0.5);
    // И при этом вокруг диска светло: затмение кольцеобразное, не полное.
    expect(ring.red, 'кольцо света вокруг Фобоса').toBeGreaterThan(40);

    expectNoErrors(errors);
  });

  test('при штатном поле зрения на силуэте Ио нет светящейся точки', async ({ page }) => {
    const errors = await openScene(page);

    // Прохождение под штатным fov 55°: диск Ио около трёх пикселей, сфера
    // почти не видна и работает точка-билборд. Прежде фотометрический пол
    // фазы зажигал её над ночной стороной на полную яркость - поверх тёмного
    // силуэта посреди Солнца. Тот же кадр, что и в тесте выше, но без зума:
    // там, где живёт баг.
    const axis = await axisPoint(page, IO_MAXIMUM, 'io', 'jupiter');
    expect(axis, 'ось тени Ио должна упираться в Юпитер').not.toBeNull();

    await lookAtSunFrom(page, axis!, 55);
    const centre = await spotLight(page, 2);

    await lookAtSunFrom(page, await asideOf(page, axis!, IO_ASIDE_KM), 55);
    const control = await spotLight(page, 2);

    expect(control.mean, 'вне оси тени Солнце с Юпитера видно').toBeGreaterThan(40);
    // Замерено: после правки на оси mean = 0, brightShare = 0 (в круге только
    // чёрное тело); на базе, без гашения, тот же круг - 236,8 и share = 1:
    // точка светит белее солнечного диска в контроле. Порог отделён в разы.
    expect(centre.mean, 'на силуэте Ио горит светящаяся точка').toBeLessThan(20);
    expect(centre.brightShare, 'на силуэте Ио остались светлые пиксели').toBeLessThan(0.05);
    expectNoErrors(errors);
  });

  test('когда ось тени проходит мимо планеты, встать некуда', async ({ page }) => {
    await openScene(page);

    // В день максимума ось на Юпитере, а спустя полсуток Ио уходит так,
    // что тень проходит мимо: наблюдателю на поверхности смотреть некуда.
    expect(await axisPoint(page, IO_MAXIMUM, 'io', 'jupiter')).not.toBeNull();
    expect(await axisPoint(page, '2026-08-14T06:00:00Z', 'io', 'jupiter')).toBeNull();
    expect(await axisPoint(page, '2026-08-13T01:00:00Z', 'io', 'jupiter')).toBeNull();
  });
});
