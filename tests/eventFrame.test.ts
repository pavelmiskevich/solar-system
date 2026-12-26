import { describe, expect, it } from 'vitest';

import { fitFovDeg } from '../src/camera/framing';
import { upcomingEvents } from '../src/data/events';
import { DEG } from '../src/core/units';

/**
 * Вписывание группы тел в кадр.
 *
 * Парад 22 октября 2028 года - случай из issue #255: четверо участников в дуге
 * 44°, а в окне 390 × 844 при вертикальном поле 55° горизонтальное выходит
 * около 27°, и без подбора поля в кадре остаётся одна Венера. Проверка держит
 * две вещи: строка события несёт угловые границы группы, а подбор поля по этим
 * границам и пропорциям окна вписывает группу с запасом в любом формате.
 */

/** Юлианский день максимума парада Марс - Венера - Юпитер - Меркурий 2028 года. */
const PARADE_JD = 2462067.1;

/** Портрет и ландшафт из issues: телефон 390 × 844 и окно 1280 × 600. */
const PORTRAIT = 390 / 844;
const LANDSCAPE = 1280 / 600;

describe('границы группы в строке события', () => {
  it('широкий парад 22 октября 2028 несёт угловые границы группы', () => {
    const rows = upcomingEvents(PARADE_JD - 30, 0.5).filter(
      (row) => row.key.startsWith('planet-parade') && Math.abs(row.jd - PARADE_JD) < 2,
    );
    expect(rows).toHaveLength(1);

    const frame = rows[0]!.frame;
    expect(frame).toBeDefined();
    if (!frame) return;

    // Разброс участников вокруг середины группы: крайний Марс стоит примерно
    // в 28° от центра взгляда, возвышение у всех участников почти нулевое.
    expect(frame.halfWidthDeg).toBeGreaterThan(27);
    expect(frame.halfWidthDeg).toBeLessThan(29.5);
    expect(frame.halfHeightDeg).toBeLessThan(1.5);
  });

  it('подобранное по этим границам поле вписывает группу в оба формата', () => {
    const row = upcomingEvents(PARADE_JD - 30, 0.5).find(
      (r) => r.key.startsWith('planet-parade') && Math.abs(r.jd - PARADE_JD) < 2,
    );
    const frame = row?.frame;
    expect(frame).toBeDefined();
    if (!frame) return;

    for (const aspect of [PORTRAIT, LANDSCAPE]) {
      const fov = fitFovDeg(frame, aspect);
      // Край по вертикали и, с учётом пропорций окна, край по горизонтали:
      // оба должны остаться в кадре.
      const halfVertical = fov / 2;
      const halfHorizontal = Math.atan(Math.tan(halfVertical * DEG) * aspect) / DEG;
      expect(halfVertical, `вертикаль при ${aspect}`).toBeGreaterThan(frame.halfHeightDeg);
      expect(halfHorizontal, `горизонталь при ${aspect}`).toBeGreaterThan(frame.halfWidthDeg);
    }
  });
});

describe('подбор поля зрения по границам группы', () => {
  it('портретное окно раздвигает вертикаль так, чтобы влезла горизонтальная дуга', () => {
    const fov = fitFovDeg({ halfWidthDeg: 28.1, halfHeightDeg: 0.6 }, PORTRAIT);
    const halfHorizontal = Math.atan(Math.tan((fov / 2) * DEG) * PORTRAIT) / DEG;
    expect(halfHorizontal).toBeGreaterThan(28.1);
  });

  it('широкое окно не раздвигает поле сверх нужды', () => {
    // Та же группа в ландшафте 1280 × 600 умещается и в обычное поле:
    // подбор даёт меньше него, а сцена поднимет до своего значения по умолчанию.
    expect(fitFovDeg({ halfWidthDeg: 28.1, halfHeightDeg: 0.6 }, LANDSCAPE)).toBeLessThan(55);
  });

  it('крайне узкое окно не раскрывает поле дальше 120 градусов', () => {
    expect(fitFovDeg({ halfWidthDeg: 28.1, halfHeightDeg: 0.6 }, 320 / 1200)).toBeLessThanOrEqual(
      120,
    );
  });

  it('тесная группа просит поля меньше обычного', () => {
    // Сближение двух планет в полградуса: кадр под неё остаётся узким.
    expect(fitFovDeg({ halfWidthDeg: 0.5, halfHeightDeg: 0.1 }, PORTRAIT)).toBeLessThan(20);
  });
});
