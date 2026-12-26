import { encodeSceneState, type SceneState } from './sceneState';

/**
 * Адрес страницы: текущее состояние сцены, записанное в адресную строку.
 *
 * Адрес переписывается на месте, а не добавляется в историю: `pushState`
 * превратил бы кнопку «назад» в отмену каждого поворота мыши. Раз в полсекунды
 * и только при изменении: чаще незачем, а браузеры считают слишком частую
 * правку адреса злоупотреблением и начинают её глушить.
 *
 * Модуль ничего не знает про историю браузера: запись адреса просит хозяин
 * страницы. Отсюда и проверка: состояние и строки записей собираются в тесте
 * за десять строк, без страницы.
 */

export interface AddressSyncDeps {
  /** Куда смотреть: состояние, которое сейчас должно быть в адресе. */
  read(): SceneState;
  /** Заменить адрес строкой запроса - тем, что вернул `encodeSceneState`. */
  replace(search: string): void;
  /** Минимальный промежуток между записями, секунды. */
  period?: number;
}

export class AddressSync {
  /** Время с последней записи, секунды: отсчёт с нулём пишет на первом же периоде. */
  private age = 0;
  private lastSearch = '';

  private readonly period: number;

  constructor(private readonly deps: AddressSyncDeps) {
    this.period = deps.period ?? 0.5;
  }

  update(dt: number): void {
    this.age += dt;
    if (this.age < this.period) return;
    this.age = 0;

    const search = encodeSceneState(this.deps.read());
    if (search === this.lastSearch) return;

    this.lastSearch = search;
    this.deps.replace(search);
  }
}
