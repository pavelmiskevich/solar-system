import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { SimClock } from '../src/core/clock';
import type { InscriptionLayout } from '../src/core/inscription';
import { GREETING_TIME_SCALE, greetingById } from '../src/data/greetings';
import type { SceneState } from '../src/core/sceneState';
import { GreetingFlow, type GreetingCardHandle } from '../src/ui/greetingFlow';

/**
 * Поздравление на экране: надпись на небе плюс плашка с текстом.
 *
 * Страница здесь подделана целиком: надписью, плашкой и подсказкой правого
 * угла управляем словами, а не пикселями. Проверяется договорённость, из-за
 * которой поздравление раньше проверялось только сквозными тестами: что кому
 * уступает подсказку, чей вид стоит после открытия и что остаётся в адресе,
 * пока плашка открыта.
 */

interface Card extends GreetingCardHandle {
  greetingId: string;
  closed: boolean;
  onClose: () => void;
}

interface Harness {
  flow: GreetingFlow;
  clock: SimClock;
  shown: InscriptionLayout[];
  inscriptionUpdates: number[];
  inscriptionClears: number;
  freeViews: SceneState[];
  cards: Card[];
  hintTokens: string[];
  tourActive: boolean;
}

function harness(): Harness {
  const clock = new SimClock(new Date(Date.UTC(2026, 11, 31, 21)));
  const box: Partial<Harness> = {
    clock,
    shown: [],
    inscriptionUpdates: [],
    inscriptionClears: 0,
    freeViews: [],
    cards: [],
    hintTokens: [],
    tourActive: false,
  };

  box.flow = new GreetingFlow({
    clock,
    inscription: {
      show: (layout) => box.shown!.push(layout),
      update: (dt) => box.inscriptionUpdates!.push(dt),
      clear: () => {
        box.inscriptionClears = (box.inscriptionClears ?? 0) + 1;
      },
    },
    hint: {
      classList: {
        add: (token) => box.hintTokens!.push(`+${token}`),
        remove: (token) => box.hintTokens!.push(`-${token}`),
      },
    },
    views: { showFreeView: (state) => box.freeViews!.push(state) },
    isTourActive: () => box.tourActive!,
    openCard: (greeting, onClose) => {
      const card: Card = {
        greetingId: greeting.id,
        closed: false,
        onClose,
        close: () => {
          if (card.closed) return;
          card.closed = true;
          onClose();
        },
      };
      box.cards!.push(card);
      return card;
    },
    baseFov: () => 50,
    aspect: () => 1.6,
    exposure: () => 0.8,
    cameraPosition: new Vector3(1, 2, 3),
  });

  return box as Harness;
}

describe('поздравление', () => {
  it('неизвестное поздравление не показывает ничего', () => {
    const h = harness();

    h.flow.open('no-such', { view: false, timeScale: false });

    expect(h.shown).toHaveLength(0);
    expect(h.cards).toHaveLength(0);
    expect(h.flow.active).toBeNull();
  });

  it('открывает надпись и плашку, запоминает момент раскладки', () => {
    const h = harness();

    h.flow.open('primer', { view: true, timeScale: true });

    expect(h.shown).toHaveLength(1);
    expect(h.cards[0]!.greetingId).toBe(greetingById('primer')!.id);
    // Сразу, до первого кадра: иначе линии мелькнули бы во всю яркость.
    expect(h.inscriptionUpdates[0]).toBe(0);
    expect(h.flow.active).toEqual({ id: 'primer', layoutJd: h.clock.jd });
  });

  it('закрывает подсказку на время плашки и возвращает её при закрытии', () => {
    const h = harness();
    h.flow.open('primer', { view: true, timeScale: true });
    expect(h.hintTokens).toEqual(['+hidden']);

    h.flow.dismiss();

    expect(h.hintTokens).toEqual(['+hidden', '-hidden']);
    expect(h.flow.active).toBeNull();
    expect(h.cards[0]!.closed).toBe(true);
    // Надпись стирается вместе с плашкой: на небе не остаётся след.
    expect(h.inscriptionClears).toBe(1);
  });

  it('закрытое экскурсией поздравление подсказку не возвращает', () => {
    const h = harness();
    h.flow.open('primer', { view: true, timeScale: true });

    h.tourActive = true;
    h.cards[0]!.onClose();

    expect(h.hintTokens).toEqual(['+hidden']);
    expect(h.flow.active).toBeNull();
  });

  it('вид и скорость из ссылки старше поздравления', () => {
    const h = harness();
    h.clock.timeScale = 3_600;

    h.flow.open('primer', { view: true, timeScale: true });

    expect(h.clock.timeScale).toBe(3_600);
    expect(h.freeViews).toHaveLength(0);
  });

  it('без ссылки замедляет время и ставит свой вид', () => {
    const h = harness();

    h.flow.open('primer', { view: false, timeScale: false });

    expect(h.clock.timeScale).toBe(GREETING_TIME_SCALE);
    expect(h.freeViews).toHaveLength(1);
    expect(h.freeViews[0]!.view?.kind).toBe('free');
    expect(h.freeViews[0]!.paused).toBe(h.clock.paused);
  });

  it('закрытие плашки её кнопкой снимает поздравление с тем же эффектом', () => {
    const h = harness();
    h.flow.open('primer', { view: true, timeScale: true });

    h.cards[0]!.close();

    expect(h.flow.active).toBeNull();
    expect(h.flow.card).toBeNull();
  });

  it('dismiss без открытой плашки ничего не делает', () => {
    const h = harness();

    h.flow.dismiss();

    expect(h.cards).toHaveLength(0);
    expect(h.hintTokens).toHaveLength(0);
  });

  it('closeCard закрывает плашку, но оставляет надпись на небе', () => {
    const h = harness();
    h.flow.open('primer', { view: true, timeScale: true });

    h.flow.closeCard();

    // Так же ведёт себя кнопка `×`: плашка уходит, подсказка возвращается,
    // а надпись остаётся - Escape из справки или поддержки не должен стирать
    // слово, которое зритель ещё не просил убрать.
    expect(h.cards[0]!.closed).toBe(true);
    expect(h.flow.active).toBeNull();
    expect(h.hintTokens).toEqual(['+hidden', '-hidden']);
    expect(h.inscriptionClears).toBe(0);
  });

  it('closeCard без открытой плашки ничего не делает', () => {
    const h = harness();

    h.flow.closeCard();

    expect(h.cards).toHaveLength(0);
    expect(h.hintTokens).toHaveLength(0);
    expect(h.inscriptionClears).toBe(0);
  });
});
