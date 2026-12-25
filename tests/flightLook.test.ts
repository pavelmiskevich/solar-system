import { describe, expect, it } from 'vitest';

import { FlightControls } from '../src/camera/flight';

/**
 * Запрос захвата мыши.
 *
 * Chromium отказывает в захвате на короткое время после его снятия и отвечает
 * на отказ отклонённым промисом (#281). Отказ - не чья-то ошибка, а обычное
 * дело при быстром повторном щелчке, поэтому промис обязан быть перехвачен:
 * иначе в консоли копится необработанное отклонение, которое тесты ловят как
 * ошибку страницы.
 */

/** Полёту от страницы нужны только подписки - на них и заглушки. */
const listeners = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { document: listeners, window: listeners });

describe('запрос захвата мыши', () => {
  it('не оставляет необработанного отклонения при отказе захвата', async () => {
    const failures: unknown[] = [];
    const track = (reason: unknown) => failures.push(reason);
    process.on('unhandledRejection', track);
    try {
      const element = {
        ...listeners,
        requestPointerLock: () => Promise.reject(new Error('SecurityError')),
      } as unknown as HTMLElement;

      new FlightControls(element).requestLook();

      // Необработанное отклонение раздаётся только после прогона микрозадач,
      // на макрозадаче; ждём две, с запасом.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(failures).toEqual([]);
    } finally {
      process.off('unhandledRejection', track);
    }
  });
});
