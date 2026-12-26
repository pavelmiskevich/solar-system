import { afterAll, describe, expect, it } from 'vitest';

import { DialogFocus } from '../src/ui/a11y';

/**
 * Возврат фокуса из карточки-диалога.
 *
 * Закрываясь, карточка отдаёт фокус туда, откуда её открыли. Но «откуда» - это
 * соседняя карточка, если диалоги переключили с клавиатуры: «Поддержать» → `H`
 * запоминает фокус внутри `#support`, а справка, открывшись, тут же закрывает
 * поддержку. Инертный элемент фокус не принимает, `target.focus()` проходит
 * молча, и фокус остаётся в закрытой панели: следующий `Tab` стартует из
 * ниоткуда, а не с начала страницы (#296).
 *
 * Настоящего DOM в юнит-тестах нет, поэтому подмена рисует ровно те правила,
 * которыми держится проверка: вложенность, `closest('[атрибут]')` и отказ
 * инертного элемента принимать фокус. Оба правила взяты из браузера, а не из
 * выдумки теста. Узлы подписаны, чтобы в сообщении о падении было видно, где
 * оказался фокус, а не два одинаковых объекта.
 */

/** Узел подстановки: атрибуты, вложенность и фокус по правилам браузера. */
class FakeNode {
  readonly attributes = new Map<string, string>();
  parent: FakeNode | null = null;
  isConnected = true;
  tabIndex = -1;
  id = '';

  /** Подпись узла: она попадает в сообщения тестов вместо объекта. */
  constructor(
    readonly tag: string,
    readonly label: string,
    role?: 'dialog',
  ) {
    if (role) this.attributes.set('role', role);
  }

  append(...kids: FakeNode[]): void {
    for (const kid of kids) kid.parent = this;
  }

  contains(node: FakeNode | null): boolean {
    for (let current = node; current !== null; current = current.parent) {
      if (current === this) return true;
    }
    return false;
  }

  /** Поддерживает формы, которыми пользуется a11y: `[атрибут]` и `[атрибут="значение"]`. */
  closest(selector: string): FakeNode | null {
    const found = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
    const name = found?.[1];
    if (!found || !name) return null;
    const value = found[2];
    for (let current: FakeNode | null = this; current !== null; current = current.parent) {
      if (value === undefined ? current.attributes.has(name) : current.attributes.get(name) === value) {
        return current;
      }
    }
    return null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(): void {}

  removeEventListener(): void {}

  querySelectorAll(): never[] {
    return [];
  }

  getClientRects(): never[] {
    return [];
  }

  /** Инертный узел, как в браузере, фокус не принимает: `focus()` проходит мимо. */
  focus(): void {
    if (this.closest('[inert]')) return;
    document.activeElement = this;
  }

  /** Снятие фокуса, как в браузере, оставляет его у документа. */
  blur(): void {
    if (document.activeElement === this) document.activeElement = document.body;
  }

  /** `inert` в разметке - отражаемый атрибут: property пишет именно его. */
  set inert(value: boolean) {
    if (value) this.attributes.set('inert', '');
    else this.attributes.delete('inert');
  }

  get inert(): boolean {
    return this.attributes.has('inert');
  }
}

const body = new FakeNode('body', 'начало страницы');
const document = { activeElement: body as FakeNode, body };

// a11y проверяет `active instanceof HTMLElement`, поэтому для проверяемого кода
// подмена и есть тот самый HTMLElement.
const originalHtmlElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
Object.assign(globalThis, { HTMLElement: FakeNode, document });

afterAll(() => {
  if (originalHtmlElement) Object.defineProperty(globalThis, 'HTMLElement', originalHtmlElement);
  else Reflect.deleteProperty(globalThis, 'HTMLElement');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});

/** Где сейчас фокус - подписью узла. */
function focused(): string {
  return document.activeElement.label;
}

/** Панель с карточкой внутри - так же, как `#help` и `#support` в разметке. */
function makeDialog(name: string) {
  const root = new FakeNode('div', `панель «${name}»`);
  const card = new FakeNode('div', `карточка «${name}»`, 'dialog');
  root.append(card);
  const dialog = new DialogFocus(
    root as unknown as HTMLElement,
    card as unknown as HTMLElement,
    new FakeNode('h2', `заголовок «${name}»`) as unknown as HTMLElement,
    `${name}-title`,
  );
  return { root, card, dialog };
}

describe('возврат фокуса из карточки-диалога', () => {
  it('обычное закрытие возвращает фокус на кнопку, которая открыла карточку', () => {
    const help = makeDialog('Справка');
    const button = new FakeNode('button', 'кнопка «Справка»');
    document.activeElement = button;

    help.dialog.opened();
    expect(focused()).toBe('карточка «Справка»');

    help.root.inert = true;
    help.dialog.closed();

    expect(focused()).toBe('кнопка «Справка»');
  });

  it('переключение диалога с клавиатуры не оставляет фокус в закрытой панели', () => {
    const support = makeDialog('Поддержка');
    const help = makeDialog('Справка');

    // «Поддержать» кнопкой: фокус в карточке поддержки, она открыта.
    const button = new FakeNode('button', 'кнопка «Поддержать»');
    document.activeElement = button;
    support.dialog.opened();
    expect(focused()).toBe('карточка «Поддержка»');

    // `H`: справка забирает фокус себе. Чужая карточка её триггером не бывает:
    // соседняя панель закроется следом и станет инертной.
    help.dialog.opened();
    expect(focused()).toBe('карточка «Справка»');
    support.root.inert = true;

    // `Esc` закрывает справку. Возвращать фокус некуда, и оставлять его в
    // закрытой панели нельзя - он уходит в начало страницы.
    help.dialog.closed();

    expect(focused()).toBe('начало страницы');
  });

  it('соседняя карточка не становится точкой возврата, даже когда она не inert', () => {
    // Отдельно от проверки `closed()` про `inert`: `opened()` обязан не считать
    // триггером чужой диалог. Если эта защита пропадёт, возврат найдётся в
    // закрытой карточке соседки - и она примет фокус обратно, не будь инертной.
    const support = makeDialog('Поддержка');
    const help = makeDialog('Справка');

    const button = new FakeNode('button', 'кнопка «Поддержать»');
    document.activeElement = button;
    support.dialog.opened();

    // Переключение на справку: её триггером карточка соседки не является.
    help.dialog.opened();
    // Соседку на этот раз не помечали инертной - `closed()` не прикрывается `inert`.
    help.dialog.closed();

    expect(focused()).toBe('начало страницы');
  });

  it('если триггер стал инертным, фокус уходит в начало страницы', () => {
    const help = makeDialog('Справка');
    const wrapper = new FakeNode('div', 'свёрнутая панель');
    const button = new FakeNode('button', 'кнопка «Справка»');
    wrapper.append(button);
    document.activeElement = button;

    help.dialog.opened();
    wrapper.inert = true;
    help.dialog.closed();

    expect(focused(), 'инертная кнопка фокус не приняла').toBe('начало страницы');
  });

  it('карточка, открытая без фокуса, после закрытия оставляет фокус в начале страницы', () => {
    const help = makeDialog('Справка');
    document.activeElement = body;

    help.dialog.opened();
    help.dialog.closed();

    expect(focused()).toBe('начало страницы');
  });

  it('закрытие не трогает фокус, который уже ушёл из карточки', () => {
    const help = makeDialog('Справка');
    const other = makeDialog('Поддержка');
    const button = new FakeNode('button', 'кнопка «Справка»');
    document.activeElement = button;

    help.dialog.opened();
    // Фокус увели в соседнюю карточку - возвращать его оттуда не надо.
    document.activeElement = other.card;
    help.dialog.closed();

    expect(focused()).toBe('карточка «Поддержка»');
  });
});
