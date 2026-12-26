import { describe, expect, it } from 'vitest';

import { EARLIEST_JD, LATEST_JD, TIME_SCALES } from '../src/core/clock';
import { decodeSceneState, encodeSceneState, SIZE_PRESETS } from '../src/core/sceneState';
import { julianDayFromDate } from '../src/core/units';

const JD_2032 = julianDayFromDate(new Date('2032-06-01T12:00:00Z'));

describe('состояние сцены в адресе', () => {
  it('вид вокруг тела переживает дорогу туда и обратно', () => {
    const state = {
      jd: JD_2032,
      timeScale: 1,
      paused: false,
      view: { kind: 'body', body: 'saturn', radii: 3.4, azimuth: 41.5, elevation: 12.25 },
    } as const;

    const decoded = decodeSceneState(encodeSceneState(state));

    expect(decoded.jd).toBeCloseTo(JD_2032, 6);
    expect(decoded.timeScale).toBeCloseTo(1, 9);
    // Пауза в адрес не пишется, когда её нет: отсутствие метки и означает
    // «время идёт», а лишний параметр только удлинял бы ссылку.
    expect(decoded.paused ?? false).toBe(false);
    expect(decoded.view).toEqual({
      kind: 'body',
      body: 'saturn',
      radii: 3.4,
      azimuth: 41.5,
      elevation: 12.25,
    });
  });

  it('свободный полёт переживает дорогу туда и обратно', () => {
    const state = {
      jd: JD_2032,
      timeScale: TIME_SCALES[9]!,
      paused: true,
      view: {
        kind: 'free',
        position: [149597870.7, -12000.5, 34567.25] as [number, number, number],
        yaw: -117.5,
        pitch: 8.5,
      },
    } as const;

    const decoded = decodeSceneState(encodeSceneState(state));

    expect(decoded.paused).toBe(true);
    expect(decoded.timeScale).toBeCloseTo(TIME_SCALES[9]!, 9);
    expect(decoded.view?.kind).toBe('free');

    // Километры от Солнца до Земли - восемь значащих цифр; на них и проверяем,
    // что округление в адресе не увело камеру на тысячи километров.
    if (decoded.view?.kind === 'free') {
      expect(decoded.view.position[0]).toBeCloseTo(149597870.7, 0);
      expect(decoded.view.position[1]).toBeCloseTo(-12000.5, 1);
      expect(decoded.view.yaw).toBeCloseTo(-117.5, 2);
      expect(decoded.view.pitch).toBeCloseTo(8.5, 2);
    }
  });

  it('наблюдатель на планете доезжает до адреса вместе со своим хозяином', () => {
    const state = {
      jd: JD_2032,
      timeScale: TIME_SCALES[9]!,
      paused: true,
      view: {
        kind: 'free',
        position: [778500000.4, 12000.5, -34567.25] as [number, number, number],
        yaw: 12.5,
        pitch: 86.34,
        host: 'jupiter',
      },
    } as const;

    const decoded = decodeSceneState(encodeSceneState(state));

    // Без хозяина ссылка вернула бы ровно тот дефект, из-за которого
    // наблюдателя уносит с планеты: камера встала бы на место и осталась.
    if (decoded.view?.kind !== 'free') throw new Error('вид наблюдателя не разобран');
    expect(decoded.view.host).toBe('jupiter');
    expect(decoded.view.position[0]).toBeCloseTo(778500000.4, 0);
  });

  it('хозяин из ссылки сверяется со списком тел: незнакомый - вид без него', () => {
    const decoded = decodeSceneState(
      'd=2032-06-01T12:00:00Z&x=0&y=0&z=0&yaw=0&pitch=0&host=proxima-b',
    );

    if (decoded.view?.kind !== 'free') throw new Error('свободный вид не разобран');
    expect(decoded.view.host).toBeUndefined();
  });

  it('адрес читается глазами: в нём дата, тело и углы, а не набор знаков', () => {
    const search = encodeSceneState({
      jd: JD_2032,
      timeScale: 1,
      paused: false,
      view: { kind: 'body', body: 'saturn', radii: 3.4, azimuth: 41, elevation: 12 },
    });

    expect(search).toContain('d=2032-06-01T12:00:00Z');
    expect(search).toContain('b=saturn');
    expect(search).toContain('r=3.4');
  });

  it('пустой адрес не даёт состояния', () => {
    expect(decodeSceneState('')).toEqual({});
    expect(decodeSceneState('?')).toEqual({});
  });

  it('чужие параметры в адресе не мешают', () => {
    const decoded = decodeSceneState('?utm_source=telegram&fbclid=xyz&b=mars&r=5');

    expect(decoded.view).toEqual({ kind: 'body', body: 'mars', radii: 5, azimuth: 0, elevation: 0 });
  });

  it('мусор отбрасывается по частям, а не роняет разбор целиком', () => {
    // Тело есть, радиусы - бессмыслица: вид берётся, расстояние по умолчанию.
    const broken = decodeSceneState('?d=не-дата&t=-5&b=jupiter&r=-3&az=нет&el=999');

    expect(broken.jd).toBeUndefined();
    expect(broken.timeScale).toBeUndefined();
    expect(broken.view?.kind).toBe('body');
    if (broken.view?.kind === 'body') {
      expect(broken.view.body).toBe('jupiter');
      expect(broken.view.radii).toBeGreaterThan(1);
      expect(broken.view.azimuth).toBe(0);
      // Возвышение зажато полюсом: смотреть строго сверху камера не умеет.
      expect(Math.abs(broken.view.elevation)).toBeLessThan(90);
    }
  });

  it('несуществующее тело - не тело', () => {
    expect(decodeSceneState('?b=планета-х&r=3').view).toBeUndefined();
  });

  it('дата вне разумного отбрасывается', () => {
    expect(decodeSceneState('?d=0900-01-01T00:00:00Z').jd).toBeUndefined();
    expect(decodeSceneState('?d=9000-01-01T00:00:00Z').jd).toBeUndefined();
    expect(decodeSceneState('?d=2032-06-01T12:00:00Z').jd).toBeCloseTo(JD_2032, 6);
  });

  it('масштаб времени зажат лестницей скоростей', () => {
    const fastest = TIME_SCALES[TIME_SCALES.length - 1]!;

    expect(decodeSceneState('?t=1e9').timeScale).toBeCloseTo(fastest, 6);
    expect(decodeSceneState('?t=0').timeScale).toBeUndefined();
  });

  it('язык интерфейса переживает дорогу через адрес', () => {
    const search = encodeSceneState({ jd: JD_2032, language: 'en' });

    expect(search).toContain('lang=en');
    expect(decodeSceneState(search).language).toBe('en');
    expect(decodeSceneState('?lang=ru').language).toBe('ru');
    // Регистр набирают руками как придётся - это всё ещё английский.
    expect(decodeSceneState('?lang=EN').language).toBe('en');
  });

  it('незнакомый язык выбрасывается, а остальная ссылка остаётся', () => {
    for (const junk of ['de', 'english', '', 'ru-RU', '<script>']) {
      const decoded = decodeSceneState(`?lang=${encodeURIComponent(junk)}&b=mars&r=5`);

      expect(decoded.language, junk).toBeUndefined();
      expect(decoded.view?.kind, junk).toBe('body');
    }
    // Языка нет в ссылке - его нет и в состоянии: выбирать будет браузер.
    expect(decodeSceneState('?b=mars').language).toBeUndefined();
    expect(encodeSceneState({ jd: JD_2032 })).not.toContain('lang=');
  });

  it('несёт поздравление в ссылке и возвращает его обратно', () => {
    const search = encodeSceneState({ greeting: 'primer' });
    expect(search).toContain('greeting=primer');
    expect(decodeSceneState(search).greeting).toBe('primer');
  });

  it('выбрасывает неизвестное и испорченное поздравление, не трогая остального', () => {
    expect(decodeSceneState('?greeting=no-such').greeting).toBeUndefined();
    expect(decodeSceneState('?greeting=<script>').greeting).toBeUndefined();
    expect(decodeSceneState('?greeting=PRIMER').greeting).toBe('primer');
    expect(decodeSceneState('?greeting=no-such&p=1').paused).toBe(true);
  });

  it('пределы расстояния в ссылке совпадают с пределами камеры', () => {
    // Камера отпускает привязку к телу дальше тысячи его радиусов и выталкивает
    // ближе 1,15 на это число. Распакованная камера уезжает в сцену как есть,
    // поэтому ссылка «/?b=sun&r=1500» теряла привязку и орбиту на первом же
    // кадре: границы разбора обязаны лежать внутри тех же чисел.
    expect(decodeSceneState('?b=sun&r=1500').view).toMatchObject({ kind: 'body', radii: 1000 });
    expect(decodeSceneState('?b=mars&r=1e9').view).toMatchObject({ radii: 1000 });
    expect(decodeSceneState('?b=mars&r=1.05').view).toMatchObject({ radii: 1.15 });
    expect(decodeSceneState('?b=mars&r=1e-9').view).toMatchObject({ radii: 1.15 });
    // Внутри пределов число не трогается.
    expect(decodeSceneState('?b=mars&r=999.5').view).toMatchObject({ radii: 999.5 });
  });
});

describe('множитель размеров в адресе (#252)', () => {
  it('каждая раздутая ступень возвращается бит в бит', () => {
    // Первую ступень - настоящие размеры - адрес не пишет, она ниже.
    for (const k of SIZE_PRESETS.filter((step) => step !== 1)) {
      const search = encodeSceneState({ sizeExaggeration: k });
      expect(decodeSceneState(search).sizeExaggeration, `×${k}`).toBe(k);
    }
  });

  it('множитель читается глазами в свободной ссылке', () => {
    const search = encodeSceneState({
      view: { kind: 'free', position: [-26089093.8, -12401, -144542961.4], yaw: 0, pitch: 0 },
      sizeExaggeration: 10,
    });

    expect(search).toContain('m=10');
  });

  it('настоящие размеры в адрес не пишутся, а старая ссылка открывает именно их', () => {
    // Отсутствие параметра и есть ×1: ссылки, разосланные до #252, значат
    // именно настоящие размеры, и переписывать их никто не будет.
    expect(decodeSceneState('?b=earth&r=3&az=0&el=0&p=1').sizeExaggeration).toBeUndefined();
    expect(encodeSceneState({ sizeExaggeration: 1 })).not.toContain('m=');
  });

  it('значение вне лестницы и мусор отбрасываются, остальная ссылка жива', () => {
    for (const junk of ['', 'abc', '0', '-10', '7', '10000', 'Infinity']) {
      const decoded = decodeSceneState(`?m=${junk}&b=mars&r=5`);
      expect(decoded.sizeExaggeration, `m=${junk}`).toBeUndefined();
      expect(decoded.view?.kind, `m=${junk}`).toBe('body');
    }
  });
});

describe('скорость времени в адресе (#166)', () => {
  it('каждая ступень лестницы возвращается бит в бит', () => {
    for (const step of TIME_SCALES) {
      const decoded = decodeSceneState(encodeSceneState({ timeScale: step }));
      expect(decoded.timeScale, `ступень ${step}`).toBe(step);
    }
  });

  it('реальное время пишется так, что и без привязки ошибка меньше миллионной', () => {
    const written = Number(new URLSearchParams(encodeSceneState({ timeScale: 1 / 86400 })).get('t'));
    expect(Math.abs(written * 86400 - 1)).toBeLessThan(1e-5);
  });

  it('ссылки с прежней записью открываются на своих ступенях', () => {
    // Прежняя запись - шесть знаков после запятой.
    expect(decodeSceneState('?t=0.000012').timeScale).toBe(1 / 86400);
    expect(decodeSceneState('?t=0.000116').timeScale).toBe(10 / 86400);
    expect(decodeSceneState('?t=0.000694').timeScale).toBe(60 / 86400);
  });

  it('скорость между ступенями к ступени не привязывается', () => {
    // С ползунка приходят и промежуточные скорости: их искажать нельзя.
    for (const scale of [0.5, 2, 0.00002, 100]) {
      const decoded = decodeSceneState(encodeSceneState({ timeScale: scale }));
      expect(decoded.timeScale, `скорость ${scale}`).toBeCloseTo(scale, 9);
      expect(TIME_SCALES as readonly number[]).not.toContain(decoded.timeScale);
    }
  });
});

describe('край диапазона дат в адресе (#167)', () => {
  it('любая дата, до которой доходят часы, переживает запись в адрес', () => {
    for (const jd of [EARLIEST_JD, LATEST_JD]) {
      const decoded = decodeSceneState(encodeSceneState({ jd }));
      expect(decoded.jd, `юлианская дата ${jd}`).toBeCloseTo(jd, 4);
    }
  });
});
