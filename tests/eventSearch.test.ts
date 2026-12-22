import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Поиск событий обязан завершаться всегда: и когда поток ответил, и когда
 * расчёт упал. Промис, который не завершился никогда, вешает список на
 * «Ищу события…» навсегда — проверка этого и есть смысл файла.
 */

// Расчёт подменяется целиком: тестам нужны и успех, и исключение в findEvents.
const { findEvents } = vi.hoisted(() => ({ findEvents: vi.fn() }));
vi.mock('../src/physics/events', () => ({ findEvents }));

/** Воркер-подделка: помнит подписки и отосланное, умеет падать по требованию. */
class FakeWorker {
  static readonly created: FakeWorker[] = [];

  readonly handlers = new Map<string, (event: { preventDefault: () => void }) => void>();
  readonly posted: unknown[] = [];
  throwOnPost = false;

  constructor() {
    FakeWorker.created.push(this);
  }

  addEventListener(type: string, handler: (event: { preventDefault: () => void }) => void): void {
    this.handlers.set(type, handler);
  }

  postMessage(message: unknown): void {
    if (this.throwOnPost) throw new Error('сообщение не сериализуется');
    this.posted.push(message);
  }

  terminate(): void {}

  fail(): void {
    this.handlers.get('error')!({ preventDefault: () => {} });
  }
}

const found = [{ kind: 'opposition', jd: 100, bodies: ['mars'], value: 1 }];

/**
 * Заново импортированный eventSearch: модуль держит воркер и очередь между
 * вызовами, каждый тест получает чистое состояние.
 */
async function freshSearchEvents(): Promise<(from: number, to: number) => Promise<unknown>> {
  vi.resetModules();
  const mod = await import('../src/data/eventSearch');
  return mod.searchEvents;
}

afterEach(() => {
  vi.unstubAllGlobals();
  findEvents.mockReset();
  FakeWorker.created.length = 0;
});

describe('поиск событий в главном потоке', () => {
  it('исключение в расчёте отклоняет промис, а не вешает его навсегда', async () => {
    findEvents.mockImplementation(() => {
      throw new Error('окно поиска за границами данных');
    });
    const searchEvents = await freshSearchEvents();

    await expect(searchEvents(2_400_000, 2_401_000)).rejects.toThrow('за границами данных');
  });

  it('успешный расчёт приходит как есть', async () => {
    findEvents.mockReturnValue(found);
    const searchEvents = await freshSearchEvents();

    await expect(searchEvents(1, 2)).resolves.toEqual(found);
  });
});

describe('поиск событий в потоке', () => {
  it('ошибка потока добирает запрос здесь и отвечает на него', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    findEvents.mockReturnValue(found);
    const searchEvents = await freshSearchEvents();

    const result = searchEvents(10, 20);
    const worker = FakeWorker.created[0]!;
    expect(worker.posted).toEqual([{ id: 0, from: 10, to: 20 }]);

    worker.fail();
    await expect(result).resolves.toEqual(found);
    expect(findEvents).toHaveBeenCalledWith(10, 20);
  });

  it('ошибка добора после отказа от потока отклоняет исходный промис', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    findEvents.mockImplementation(() => {
      throw new Error('упал и в главном потоке');
    });
    const searchEvents = await freshSearchEvents();

    const result = searchEvents(10, 20);
    FakeWorker.created[0]!.fail();

    await expect(result).rejects.toThrow('упал и в главном потоке');
  });

  it('воркер, не принявший сообщение, не оставляет запрос ждать ответа', async () => {
    class DeafWorker extends FakeWorker {
      constructor() {
        super();
        this.throwOnPost = true;
      }
    }
    vi.stubGlobal('Worker', DeafWorker);
    findEvents.mockReturnValue(found);
    const searchEvents = await freshSearchEvents();

    await expect(searchEvents(30, 40)).resolves.toEqual(found);
    expect(findEvents).toHaveBeenCalledWith(30, 40);
  });
});
