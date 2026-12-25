import { expect, test } from '@playwright/test';

import {
  EVENT_ROWS_TIMEOUT_MS,
  expectEqualPickers,
  expectNoErrors,
  openScene,
  pauseAt,
  waitForArrival,
  waitForFrames,
  waitForTransitions,
} from './helpers';
import packageJson from '../package.json' with { type: 'json' };

const { version } = packageJson;

/**
 * Интерфейс: справка, список тел, карточка, время, размеры, подписи.
 *
 * Всё это существует только в браузере, юнит-тестами не проверяется вовсе, и
 * ломается тише всего: невидимая кнопка или клавиша, которая перестала
 * доходить до обработчика, выглядят как «ничего не произошло».
 */
test.describe('интерфейс', () => {
  test('справка показана при загрузке, закрывается и открывается снова', async ({ page }) => {
    await openScene(page, { keepHelp: true });

    const help = page.locator('#help');
    // Первое, что видит пришедший: как летать, как перелетать, как менять время.
    await expect(help).not.toHaveClass(/closed/);
    await expect(page.getByRole('heading', { name: 'Управление' })).toBeVisible();

    // В справке перечислены все разделы управления.
    for (const section of ['ПОЛЁТ', 'ПЕРЕЛЁТ', 'ОСМОТР', 'ВРЕМЯ', 'ВИД']) {
      await expect(page.locator('#help h2', { hasText: section })).toBeVisible();
    }

    await page.keyboard.press('Escape');
    await expect(help).toHaveClass(/closed/);

    await page.keyboard.press('KeyH');
    await expect(help).not.toHaveClass(/closed/);
    await page.keyboard.press('KeyH');
    await expect(help).toHaveClass(/closed/);

    // Кнопка стоит над списком тел и подписана словом: без неё о клавише H
    // узнать неоткуда.
    const toggle = page.locator('.help-toggle');
    await expect(toggle).toHaveText('Справка ?');
    await toggle.click();
    await expect(help).not.toHaveClass(/closed/);
    await expect(toggle).toHaveText('Справка ✕');

    // Порядок в колонке: поддержка сверху, под ней справка, под ней список тел.
    const order = await page.locator('#bodies > button').allTextContents();
    expect(order).toEqual(['Экскурсия ▶', 'Снимок ⤓', 'Поддержать ♥', 'Справка ✕', 'Тела ☰']);
  });

  test('внизу справки видно, какая сборка перед глазами', async ({ page }) => {
    // Замечания приходят с боевого сайта, часто с телефона, и первый вопрос
    // к каждому - на какой это версии. Сквозные идут на сервере разработки,
    // поэтому вместо хеша коммита там dev.
    await openScene(page, { keepHelp: true });

    await expect(page.locator('#help .help-version')).toHaveText(`v${version} · dev`);
    await expect(page.locator('#help .help-version')).toBeVisible();
  });

  test('на телефоне версию в конце справки ничто не закрывает', async ({ page }) => {
    // Строка последняя в карточке, а внизу экрана лежит подсказка. Однажды
    // она закрывала конец справки, и версии с телефона было не прочесть.
    await page.setViewportSize({ width: 375, height: 700 });
    await openScene(page, { keepHelp: true });

    const version = page.locator('#help .help-version');
    await version.scrollIntoViewIfNeeded();
    // Подсказка прозрачна для мыши, и elementFromPoint её не видит: судить
    // приходится по её непрозрачности и по тому, где она лежит.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const line = document.querySelector('#help .help-version')!.getBoundingClientRect();
          const hint = document.getElementById('hint')!;
          const box = hint.getBoundingClientRect();
          const visible = Number(getComputedStyle(hint).opacity) > 0;
          const overlaps = box.top < line.bottom && box.bottom > line.top;
          return visible && overlaps;
        }),
      )
      .toBe(false);
  });

  test('карточка поддержки открывается, закрывается и ведёт на CloudTips', async ({ page }) => {
    await openScene(page);

    const support = page.locator('#support');
    const toggle = page.locator('.support-toggle');

    // На старте карточки нет: она открывается только по требованию.
    await expect(support).toHaveClass(/closed/);
    await expect(toggle).toHaveText('Поддержать ♥');

    await toggle.click();
    await expect(support).not.toHaveClass(/closed/);
    await expect(toggle).toHaveText('Поддержать ✕');
    await expect(page.getByRole('heading', { name: 'Поддержать автора' })).toBeVisible();

    // Ссылка ведёт куда заявлено и открывается без доступа к нашей вкладке:
    // без rel="noopener" открытая страница может подменить её содержимое.
    const pay = support.locator('.support-pay');
    await expect(pay).toHaveAttribute('href', 'https://pay.cloudtips.ru/p/86c3292c');
    await expect(pay).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(pay).toHaveAttribute('target', '_blank');

    // QR-код именно загрузился, а не просто присутствует в разметке: битая
    // картинка отрисовалась бы пустым местом и заметна была бы не сразу.
    const qrLoaded = await support
      .locator('.support-qr img')
      .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(qrLoaded).toBe(true);

    await page.keyboard.press('Escape');
    await expect(support).toHaveClass(/closed/);
  });

  test('справка и поддержка не открываются одновременно', async ({ page }) => {
    // Обе карточки занимают середину экрана: открытые разом легли бы одна
    // поверх другой.
    await openScene(page);

    const help = page.locator('#help');
    const support = page.locator('#support');

    await page.locator('.support-toggle').click();
    await expect(support).not.toHaveClass(/closed/);

    await page.locator('.help-toggle').click();
    await expect(help).not.toHaveClass(/closed/);
    await expect(support).toHaveClass(/closed/);

    await page.locator('.support-toggle').click();
    await expect(support).not.toHaveClass(/closed/);
    await expect(help).toHaveClass(/closed/);
  });

  /*
   * Три раскрываемых окна колонки - список тел, виды и события - стоят друг
   * под другом и раскрываются вниз. Раскрытые разом они отодвигают нижние
   * кнопки за край экрана, а на низком экране ещё и сжимают карточку тела до
   * одной строки. Открытие одного закрывает остальные.
   */
  test('раскрытые окна колонки закрывают друг друга', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const errors = await openScene(page);

    const bodies = page.locator('#bodies');
    const views = page.locator('.views[data-panel="views"]');
    const events = page.locator('.views[data-panel="events"]');

    await page.keyboard.press('KeyB');
    await expect(bodies).not.toHaveClass(/closed/);

    // Виды закрывают список тел.
    await page.keyboard.press('KeyV');
    await expect(views).not.toHaveClass(/closed/);
    await expect(bodies).toHaveClass(/closed/);

    // Список тел закрывает виды.
    await page.keyboard.press('KeyB');
    await expect(bodies).not.toHaveClass(/closed/);
    await expect(views).toHaveClass(/closed/);

    // События закрывают список тел.
    await page.keyboard.press('KeyE');
    const eventRow = events.locator('[data-event]').first();
    await expect(eventRow).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
    await expect(bodies).toHaveClass(/closed/);

    // И наоборот: тело закрывают события.
    await page.keyboard.press('KeyB');
    await expect(bodies).not.toHaveClass(/closed/);
    await expect(events).toHaveClass(/closed/);

    expectNoErrors(errors);
  });

  /**
   * Чем закрыт крестик ✕ открытой справки: описание точки, которую накрыли,
   * или `null`, если весь крестик наверху.
   *
   * Проверяются пять точек - углы и центр. Клик по центру проходит и когда
   * половину видимой кнопки накрывает чужой элемент, а это читается как
   * поломка: крестик виден, но нажимается не везде.
   */
  const closeCover = (page: import('@playwright/test').Page) =>
    page.evaluate(() => {
      const target = document.querySelector('#help .overlay-close');
      if (!target) return 'крестика нет';
      const box = target.getBoundingClientRect();
      const corners: [number, number][] = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [0.5, 0.5],
      ];
      for (const [fx, fy] of corners) {
        // По два пикселя от краёв: на самой границе рамки попадание ушло бы
        // на родителя, и проверка дёргалась бы без дела.
        const x = box.left + 2 + fx * (box.width - 5);
        const y = box.top + 2 + fy * (box.height - 5);
        const top = document.elementFromPoint(x, y);
        if (top !== target && !target.contains(top)) {
          const cover = top as HTMLElement | null;
          return `точка ${x.toFixed(0)}x${y.toFixed(0)}: ${cover?.tagName.toLowerCase() ?? 'ничего'}` +
            `.${cover?.className ?? ''} «${(cover?.textContent ?? '').trim().slice(0, 16)}»`;
        }
      }
      return null;
    });

  /*
   * Крестик ✕ модальной карточки лежит под колонкой кнопок: колонка выше
   * затемнения и остаётся нажиматься, пока карточка открыта. Чтобы крестик не
   * пропал под кнопками, карточка уходит из-под колонки: на обычном экране -
   * в полосу слева от неё, на низком - под строки кнопок.
   */
  for (const { width, height } of [
    { width: 800, height: 600 },
    { width: 844, height: 390 },
  ]) {
    test(`на экране ${width}x${height} крестик справки не перекрыт панелью кнопок`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const errors = await openScene(page, { keepHelp: true });

      // `poll`, а не однократная проверка: колонку меряют после раскладки, и
      // карточка отходит на несколько кадров позже, чем появляется кнопка.
      await expect.poll(() => closeCover(page)).toBeNull();

      await page.locator('#help .overlay-close').click();
      await expect(page.locator('#help')).toHaveClass(/closed/);

      expectNoErrors(errors);
    });
  }

  /*
   * Раскрытое окно расширяет колонку, и карточка обязана отойти и от него:
   * под окном крестик ✕ виден, но не нажимается.
   *
   * На низком экране окно лежит поверх карточки - так устроено само окно: оно
   * живёт и остаётся кликабельным, пока открыта справка (по нему летят к
   * событию, не закрывая справку), поэтому там эта проверка не работает.
   */
  test('раскрытое окно колонки не накрывает крестик справки', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    const errors = await openScene(page, { keepHelp: true });

    await page.keyboard.press('KeyB');
    await expect(page.locator('.bodies-row').first()).toBeVisible();
    await expect.poll(() => closeCover(page)).toBeNull();

    // Окно видов шире списка тел, и карточка уходит от него дальше.
    await page.keyboard.press('KeyV');
    await expect.poll(() => closeCover(page)).toBeNull();

    await page.locator('#help .overlay-close').click();
    await expect(page.locator('#help')).toHaveClass(/closed/);

    expectNoErrors(errors);
  });

  test('список тел сворачивается и разворачивается', async ({ page }) => {
    await openScene(page);

    const panel = page.locator('#bodies');
    await expect(panel).toHaveClass(/closed/);

    await page.keyboard.press('KeyB');
    await expect(panel).not.toHaveClass(/closed/);

    // Двадцать пять тел: Солнце, восемь планет, Плутон, четырнадцать
    // спутников - Луна и по одному-четыре у Марса, Юпитера, Сатурна, Урана,
    // Нептуна и Плутона - и комета Галлея последней строкой.
    await expect(page.locator('.bodies-row')).toHaveCount(25);
    await expect(page.locator('.bodies-row .distance').first()).not.toHaveText('-');

    await page.keyboard.press('KeyB');
    await expect(panel).toHaveClass(/closed/);
  });

  /*
   * Ноутбучный экран: 1366x768, а за вычетом вкладок и адресной строки около
   * 657. Колонка кнопок на таком экране не влезает целиком, и всё лишнее
   * флекс вычитает из единственного, что умеет сжиматься, - из списка тел.
   * Однажды список сжался так до одной строки: спрятанная карточка тела
   * держала под ним 269 пикселей пустоты, а видимая, не умея сжиматься,
   * оставляла ему меньше строки.
   *
   * Пороги - сколько строк влезает под восемь кнопок колонки: на 657 это
   * четыре с лишним, и больше не выйдет, пока кнопок столько же.
   *
   * На 900 места хватает обоим, и карточка обязана влезть целиком, без
   * прокрутки: список уступает первым. Однажды он уступал не первым, а
   * наравне, и карточка теряла последние строки вместе с приметой тела.
   */
  const expected = [
    { height: 900, alone: 9, withCard: 3, cardWhole: true },
    { height: 768, alone: 7, withCard: 3, cardWhole: false },
    { height: 657, alone: 4, withCard: 2, cardWhole: false },
  ];
  for (const { height, alone, withCard, cardWhole } of expected) {
    test(`список тел на экране 1366x${height} показывает несколько строк`, async ({ page }) => {
      await page.setViewportSize({ width: 1366, height });
      const errors = await openScene(page);

      await page.keyboard.press('KeyB');
      const list = page.locator('.bodies-list');
      await expect(list).toBeVisible();
      // Список раскрывается переходом по max-height от нуля, и пока переход
      // не начался или идёт, высоту держит нижний предел окна выбора,
      // min(150px, 22vh). Замер до первого кадра после нажатия получал ровно
      // его, 148 px без рамок, хотя места в колонке хватает на девять строк с
      // лихвой. Попадёт ли кадр между нажатием и замером, решает загрузка
      // машины, поэтому ждём не срок, а конца самих переходов.
      await waitForTransitions(page.locator('#bodies'));

      const visibleRows = () =>
        list.evaluate((element) => {
          const row = element.querySelector('.bodies-row')!.getBoundingClientRect().height;
          return { px: element.clientHeight, rows: Math.floor(element.clientHeight / row) };
        });

      const before = await visibleRows();
      expect(before.rows, `тело не выбрано, видно ${before.px} px`).toBeGreaterThanOrEqual(alone);

      // Выбранное тело выводит под списком карточку, и список обязан остаться
      // списком: следующее тело выбирают из него же.
      await list.locator('.bodies-row').nth(1).click();
      const card = page.locator('.body-card');
      await expect(card.locator('.body-card-header b')).toHaveText('Меркурий');
      // Карточка проявляется переходом, и список уступает ей место не сразу.
      await waitForTransitions(page.locator('#bodies'));

      const after = await visibleRows();
      expect(after.rows, `тело выбрано, видно ${after.px} px`).toBeGreaterThanOrEqual(withCard);
      const box = (await card.boundingBox())!;
      expect(box.y + box.height, 'карточка должна быть в кадре').toBeLessThanOrEqual(height);
      if (cardWhole) {
        const { scroll, client } = await card.evaluate((element) => ({
          scroll: element.scrollHeight,
          client: element.clientHeight,
        }));
        expect(scroll, `карточка прокручивается: ${scroll} px в окне ${client}`).toBeLessThanOrEqual(
          client,
        );
      }

      expectNoErrors(errors);
    });
  }

  for (const height of [1080, 768, 657]) {
    test(`окна выбора на экране 1366x${height} одного размера`, async ({ page }) => {
      await page.setViewportSize({ width: 1366, height });
      const errors = await openScene(page);
      await expectEqualPickers(page);
      expectNoErrors(errors);
    });
  }

  /*
   * Открытая карточка тела забирает у колонки высоту, и ноутбучному экрану
   * её не хватает на всё. Однажды виды и события уступали эту высоту не
   * своим списком, а обёрткой вокруг него: обёртка сжималась ниже списка,
   * список вылезал из неё, и кнопки колонки ложились поверх строк. Уступать
   * должна карточка - она прокручивается, - а список держит свои три строки.
   */
  for (const height of [768, 657]) {
    test(`на экране 1366x${height} с карточкой тела кнопки не ложатся на виды и события`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1366, height });
      const errors = await openScene(page);

      await page.keyboard.press('KeyB');
      await page.locator('.bodies-row', { hasText: 'Сатурн' }).first().click();
      await expect(page.locator('.body-card-header b')).toHaveText('Сатурн');
      await page.keyboard.press('KeyB');
      await expect(page.locator('#bodies')).toHaveClass(/closed/);

      for (const { name, key, rows } of [
        { name: 'виды', key: 'KeyV' },
        // События ищутся в фоновом потоке: мерить окно надо после строк, а
        // не на строке «Ищу события…».
        { name: 'события', key: 'KeyE', rows: '.views:not(.closed) [data-event]' },
      ]) {
        await page.keyboard.press(key);
        if (rows) await expect(page.locator(rows).first()).toBeVisible({ timeout: EVENT_ROWS_TIMEOUT_MS });
        const list = page.locator('.views:not(.closed) .views-list');
        await waitForTransitions(page.locator('#bodies'));

        const covered = await list.evaluate((element) => {
          const own = element.getBoundingClientRect();
          return [...document.querySelectorAll('#bodies .bodies-toggle, #bodies .column-row')]
            // Своя кнопка панели стоит над списком и в счёт не идёт.
            .filter((control) => !element.parentElement!.contains(control))
            .filter((control) => {
              const box = control.getBoundingClientRect();
              return box.height > 0 && box.bottom > own.top + 1 && box.top < own.bottom - 1;
            })
            .map((control) => (control.textContent ?? '').trim());
        });
        expect(covered, `открыты ${name}: кнопки поверх списка`).toEqual([]);

        const bottom = await page.evaluate(() =>
          Math.max(
            ...[...document.querySelectorAll('#bodies .bodies-toggle, #bodies .column-row')].map(
              (control) => control.getBoundingClientRect().bottom,
            ),
          ),
        );
        expect(bottom, `открыты ${name}: нижняя кнопка за краем экрана`).toBeLessThanOrEqual(height);

        await page.keyboard.press(key);
        await expect(list).toHaveCount(0);
      }

      expectNoErrors(errors);
    });
  }

  test('карточка тела показывает справочные величины', async ({ page }) => {
    await openScene(page);

    const card = page.locator('.body-card');
    await expect(card).toHaveClass(/hidden/);

    await page.evaluate(() => window.sim.travelTo('saturn'));
    await waitForArrival(page, 'saturn');

    await expect(card).not.toHaveClass(/hidden/);
    await expect(card.locator('.body-card-header b')).toHaveText('Сатурн');

    const rows = await card.locator('.body-card-row').allTextContents();
    // Разряды разделены неразрывным пробелом - для сравнения приводим к обычному.
    const text = rows.join(' | ').replace(/ /g, ' ');

    // Радиус и масса - справочные, сутки короче земных, год - двадцать девять с
    // половиной лет. Это и есть Сатурн, а не «какая-то планета».
    expect(text).toContain('60 268 км');
    expect(text).toMatch(/5\.68·10²⁶ кг/);
    expect(text).toMatch(/10 ч \d+ мин/);
    expect(text).toContain('29.5 года');

    // Справочное: то, что не выводится из механики и берётся из таблицы.
    expect(text).toContain('−139 °C');
    expect(text).toContain('водород 96 %');
    expect(text).toMatch(/спутников\s*\d+/);
    await expect(card.locator('.body-card-note')).toContainText('плотность');

    // Раскрытие колец к Солнцу - величина живая, она меняется с датой, поэтому
    // проверяется вид, а не число. Без неё тусклые кольца у равноденствия
    // читаются как поломка: узнать, что света им досталось на порядок меньше
    // обычного, было бы неоткуда.
    await expect(
      card.locator('.body-card-row:not(.hidden)', { hasText: 'кольца к Солнцу' }).locator('.value'),
    ).toHaveText(/^\d+\.\d°$/);
  });

  test('в карточке спутника нет строки о его собственных спутниках', async ({ page }) => {
    await openScene(page);

    // У Луны своих спутников не бывает, и прочерк на этом месте читался бы как
    // «ноль» - утверждение, которого никто не делал. Строка убирается целиком.
    await page.evaluate(() => window.sim.travelTo('moon'));
    await waitForArrival(page, 'moon');

    const card = page.locator('.body-card');
    await expect(card.locator('.body-card-header b')).toHaveText('Луна');

    const shown = await card.locator('.body-card-row:not(.hidden)').allTextContents();
    expect(shown.join(' | ')).not.toContain('спутников');
    // По той же причине убрана и строка о кольцах: их у Луны нет.
    expect(shown.join(' | ')).not.toContain('кольца');
    // И строка о хвосте: она только у комет.
    expect(shown.join(' | ')).not.toContain('хвост');
    await expect(card.locator('.body-card-views')).toBeHidden();
    await expect(card.locator('.body-card-note')).toContainText('одной стороной');
  });

  test('карточка кометы вдали от Солнца объясняет, почему нет хвоста', async ({ page }) => {
    await openScene(page);
    // Сентябрь 2026 года: Галлея за афелием, в 35 а.е. от Солнца. Хвоста в
    // сцене нет, и это верно - но без слова в карточке голое тёмное ядро
    // читается как непрорисованная планета.
    await pauseAt(page, '2026-09-19T00:00:00Z');
    // Долететь не нужно: карточка показывает тело, к которому летим, а строки
    // кометы зависят от её расстояния до Солнца, не до камеры. Перелёт на
    // 35 а.е. в программном растеризаторе съел бы почти весь срок теста.
    await page.evaluate(() => window.sim.travelTo('halley'));

    const card = page.locator('.body-card');
    await expect(card.locator('.body-card-header b')).toHaveText('Комета Галлея');

    const value = (label: string) =>
      card.locator('.body-card-row:not(.hidden)', { hasText: label }).locator('.value');
    await expect(value('хвост')).toHaveText(/^нет: дальше 3 а\.е\./);
    // Кома и перигелийная жара здесь были бы неправдой: испаряться нечему.
    await expect(value('атмосфера')).toHaveText(/^нет/);
    await expect(value('температура')).toHaveText(/^−22\d °C$/);

    // Карточка зовёт туда, где хвост есть, и зовёт делом, а не словом.
    const views = card.locator('.body-card-views');
    await expect(views).toBeVisible();
    await expect(views.locator('button')).toHaveText([
      'Комета Галлея в перигелии',
      'Комета Галлея: приход 1910 года',
    ]);

    await views.locator('[data-view="halley-1986"]').click();
    await expect(page.locator('[data-scenario="halley-1986"]')).toHaveClass(/active/);
    const year = await page.evaluate(() => window.sim.clock.date.getUTCFullYear());
    expect(year).toBe(1986);
  });

  test('карточка кометы в перигелии показывает хвост и кому', async ({ page }) => {
    await openScene(page);
    await pauseAt(page, '1986-02-08T00:00:00Z');
    await page.evaluate(() => window.sim.travelTo('halley'));

    const card = page.locator('.body-card');
    await expect(card.locator('.body-card-header b')).toHaveText('Комета Галлея');

    const value = (label: string) =>
      card.locator('.body-card-row:not(.hidden)', { hasText: label }).locator('.value');
    await expect(value('хвост')).toHaveText(/^есть/);
    await expect(value('атмосфера')).toContainText('кома');
    await expect(value('температура')).toHaveText(/^\+\d+ °C$/);
    // Хвост и так на экране - звать за ним некуда.
    await expect(card.locator('.body-card-views')).toBeHidden();
  });

  test('щелчок по расстоянию меняет единицы во всех местах сразу', async ({ page }) => {
    await openScene(page);
    await page.evaluate(() => window.sim.travelTo('saturn'));
    await waitForArrival(page, 'saturn');
    await page.keyboard.press('KeyB');

    const hudDistance = page.locator('#hud b.unit-toggle').first();
    const cardDistance = page.locator('.body-card-row', { hasText: 'от Солнца' }).locator('.value');
    const listDistance = page.locator('#bodies .bodies-row .distance').first();

    // Состояние по умолчанию - единица по величине: до Сатурна это а.е.
    await expect(hudDistance).toContainText('а.е.');

    // Километры. Проверяются все три места сразу: смысл переключателя в том,
    // что интерфейс перестаёт мерить одно и то же разными мерами.
    await hudDistance.click();
    await expect(hudDistance).toContainText('км');
    await expect(cardDistance).toContainText('км');
    await expect(listDistance).toContainText('км');

    await hudDistance.click();
    await expect(hudDistance).toContainText('а.е.');
    await expect(cardDistance).toContainText('а.е.');

    // Световые минуты - ради них задача и заведена: «восемь световых минут до
    // Солнца» говорит о масштабе больше, чем сто сорок девять миллионов км.
    await hudDistance.click();
    await expect(hudDistance).toContainText('св.');
    await expect(cardDistance).toContainText('св.');
    await expect(listDistance).toContainText('св.');

    // Круг замыкается на исходном состоянии.
    await hudDistance.click();
    await expect(hudDistance).toContainText('а.е.');
  });

  test('масштаб времени переключается клавишами и виден в HUD', async ({ page }) => {
    await openScene(page);

    const hud = page.locator('#hud');
    // Стартовая ступень - сутки в секунду: система сразу движется.
    await expect(hud).toContainText('1 сут/с');

    await page.keyboard.press('Comma');
    await expect(hud).toContainText('6 ч/с');

    await page.keyboard.press('Comma');
    await expect(hud).toContainText('1 ч/с');

    await page.keyboard.press('Period');
    await page.keyboard.press('Period');
    await page.keyboard.press('Period');
    await expect(hud).toContainText('7 сут/с');

    await page.keyboard.press('KeyP');
    await expect(hud).toContainText('пауза');
  });

  test('панель даты и ползунок скорости занимают всю колонку справки', async ({ page }) => {
    // Панель даты и ползунок стояли в сетке `.help-row` - сетке строк
    // «клавиши | пояснение» с первой колонкой в 130 px (104 на телефоне).
    // Единственный дочерний элемент попадал именно в неё: поле даты
    // выпирало за ряд, ряд кнопок сжимался, а подписи «час» и «сутки»
    // наезжали друг на друга. Виджету нужна вся ширина колонки.
    for (const { width, height } of [
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width, height });
      await openScene(page, { keepHelp: true });

      const layout = await page.evaluate(() => {
        const box = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, right: rect.right, width: rect.width };
        };
        const datePanel = document.querySelector('#date-panel-container .date-panel')!;
        const section = datePanel.closest('section')!;
        return {
          heading: box(section.querySelector('h2')!),
          datePanel: box(datePanel),
          slider: box(document.querySelector('#time-slider-container .time-slider-wrapper')!),
          steps: [...document.querySelectorAll('#date-panel-container .date-step')].map(box),
          marks: [...document.querySelectorAll('#time-slider-container .time-slider-mark')]
            .map(box)
            .sort((a, b) => a.x - b.x),
        };
      });

      // Оба виджета - во всю колонку, как заголовок раздела, а не в 130 px.
      expect(layout.datePanel.width).toBeGreaterThanOrEqual(layout.heading.width - 1);
      expect(layout.slider.width).toBeGreaterThanOrEqual(layout.heading.width - 1);

      // Кнопки шага не вылезают за контейнер.
      for (const step of layout.steps) {
        expect(step.x).toBeGreaterThanOrEqual(layout.datePanel.x - 0.5);
        expect(step.right).toBeLessThanOrEqual(layout.datePanel.right + 0.5);
      }

      // Подписи ползунка целиком внутри дорожки и не перекрываются.
      for (const mark of layout.marks) {
        expect(mark.x).toBeGreaterThanOrEqual(layout.slider.x - 0.5);
        expect(mark.right).toBeLessThanOrEqual(layout.slider.right + 0.5);
      }
      for (let i = 1; i < layout.marks.length; i += 1) {
        expect(layout.marks[i - 1]!.right).toBeLessThanOrEqual(layout.marks[i]!.x + 0.5);
      }
    }
  });

  test('ползунок скорости времени меняет масштаб и показывает его в HUD', async ({ page }) => {
    await openScene(page);

    // Открываем справку, чтобы ползунок стал доступен для взаимодействия.
    await page.keyboard.press('KeyH');

    const slider = page.locator('#time-slider-container input[type="range"]');
    await expect(slider).toBeVisible();

    // Сдвигаем ползунок в крайнее правое положение. TIME_SCALES имеет 14 значений (0..13)
    await slider.fill('13');

    const hud = page.locator('#hud');
    await expect(hud).toContainText('20 лет/с');
  });

  test('подписи тел выключаются клавишей', async ({ page }) => {
    await openScene(page);
    await pauseAt(page, '2026-08-14T12:00:00Z');

    const label = page.locator('.label', { hasText: 'Солнце' });
    await expect(label).toBeVisible();

    await page.keyboard.press('KeyL');
    await expect(label).toBeHidden();

    await page.keyboard.press('KeyL');
    await expect(label).toBeVisible();
  });

  test('множитель размеров растит тела и Солнце, сохраняя вид', async ({ page }) => {
    await openScene(page);
    await page.evaluate(() => window.sim.travelTo('earth'));
    await waitForArrival(page, 'earth');

    const before = await page.evaluate(() => ({
      size: window.sim.system.getSizeExaggeration(),
      earth: window.sim.system.find('earth').visualRadius,
      sun: window.sim.sun.visualRadius,
      radii:
        window.sim.flight.worldPosition.distanceTo(window.sim.system.find('earth').worldPosition) /
        window.sim.system.find('earth').visualRadius,
    }));

    await page.keyboard.press('KeyM');
    await waitForFrames(page, 3);

    const after = await page.evaluate(() => ({
      size: window.sim.system.getSizeExaggeration(),
      earth: window.sim.system.find('earth').visualRadius,
      sun: window.sim.sun.visualRadius,
      radii:
        window.sim.flight.worldPosition.distanceTo(window.sim.system.find('earth').worldPosition) /
        window.sim.system.find('earth').visualRadius,
    }));

    expect(before.size).toBe(1);
    expect(after.size).toBe(10);
    expect(after.earth / before.earth).toBeCloseTo(10, 5);
    // Солнце растёт вместе с планетами, иначе Юпитер станет крупнее звезды.
    expect(after.sun / before.sun).toBeCloseTo(10, 5);
    // Камера отодвинута во столько же раз: вид в кадре не изменился.
    expect(after.radii).toBeCloseTo(before.radii, 1);

    await expect(page.locator('#hud')).toContainText('×10');
  });

  test('у Солнца при смене множителя камера остаётся у Солнца', async ({ page }) => {
    // Свободная камера в 3.397 солнечных радиуса от центра - вид из задачи.
    // Ближайшей поверхностью там считался Меркурий: при ×10 камера улетала на
    // 86 солнечных радиусов - к раздутой планете, которую выбрала себе в опоры.
    const errors = await openScene(page, {
      url: '/?lang=en&d=2026-01-01T00:00:00Z&p=1&x=0&y=0&z=2365380&yaw=0&pitch=0',
    });

    // Строка ближайшего тела: в задаче там было Mercury, 0.449 AU.
    await expect(page.locator('#hud')).toContainText(/nearest\s+Sun,/);

    const view = () =>
      page.evaluate(() => ({
        size: window.sim.system.getSizeExaggeration(),
        sunRadii:
          window.sim.flight.worldPosition.distanceTo(window.sim.sun.worldPosition) /
          window.sim.sun.visualRadius,
      }));

    const before = await view();
    expect(before.size).toBe(1);
    expect(before.sunRadii).toBeCloseTo(3.397, 2);

    await page.keyboard.press('KeyM');
    await waitForFrames(page, 3);

    const after = await view();
    expect(after.size).toBe(10);
    // Тело-опора выросло в десять раз - во столько же раз отодвинулась камера.
    expect(after.sunRadii).toBeCloseTo(before.sunRadii, 2);

    expectNoErrors(errors);
  });

  test('на каждой ступени множителя спутники снаружи планет, линии орбит с ними', async ({ page }) => {
    const errors = await openScene(page);

    const inside = () =>
      page.evaluate(() => {
        const { system, satelliteOrbits } = window.sim;
        const size = system.getSizeExaggeration();
        const wrong: string[] = [];
        for (const body of system.bodies) {
          const host = body.definition.parent ? system.find(body.definition.parent) : undefined;
          if (!host) continue;
          if (body.worldPosition.distanceTo(host.worldPosition) <= host.visualRadius) wrong.push(body.definition.id);
        }
        for (const { group } of satelliteOrbits.groups) {
          if (Math.abs(group.scale.x - size) > 1e-9) wrong.push(`линии ×${group.scale.x}`);
        }
        return { size, wrong };
      });

    for (const size of [1, 10, 100, 1000]) {
      await expect.poll(inside).toEqual({ size, wrong: [] });
      await page.keyboard.press('KeyM');
      await waitForFrames(page, 2);
    }
    await expect.poll(inside).toEqual({ size: 1, wrong: [] });

    expectNoErrors(errors);
  });

  test('у спутника смена множителя сохраняет вид', async ({ page }) => {
    // Спутник переезжает на раздутую орбиту в миг смены множителя. Камера,
    // привязанная к нему, должна переехать вместе с ним один раз, а не два.
    const errors = await openScene(page);
    await page.evaluate(() => window.sim.travelTo('io'));
    await waitForArrival(page, 'io');
    // Без орбитального режима: он сам ставит камеру вокруг тела каждый кадр
    // и спрятал бы ошибку. Привязка к спутнику при этом остаётся.
    await page.evaluate(() => window.sim.orbit.release());

    const radii = () =>
      page.evaluate(() => {
        const io = window.sim.system.find('io');
        return window.sim.flight.worldPosition.distanceTo(io.worldPosition) / io.visualRadius;
      });

    const before = await radii();
    await page.keyboard.press('KeyM');
    await waitForFrames(page, 5);
    expect(await page.evaluate(() => window.sim.frame.targetId)).toBe('io');
    expect(await radii()).toBeCloseTo(before, 0);

    expectNoErrors(errors);
  });

  test('HUD показывает систему отсчёта и ближайшее тело', async ({ page }) => {
    await openScene(page);

    const hud = page.locator('#hud');
    await expect(hud).toContainText('отсчёт');
    await expect(hud).toContainText('Солнце');

    await page.evaluate(() => window.sim.travelTo('mars'));
    await waitForArrival(page, 'mars');

    await expect(hud).toContainText('Марс');
  });

  test('кнопка снимка отдаёт файл с картинкой по размеру экрана', async ({ page }) => {
    await openScene(page);

    const viewportSize = await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      return { width: canvas.width, height: canvas.height };
    });

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Снимок ⤓' }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/^solar-system-.*\.png$/);

    const path = await download.path();
    expect(path).toBeTruthy();

    const fs = await import('node:fs');
    const buffer = fs.readFileSync(path!);
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

    // Проверка сигнатуры PNG
    expect(view.getUint32(0, false)).toBe(0x89504e47);

    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);

    expect(width).toBe(viewportSize.width);
    expect(height).toBe(viewportSize.height);

    // Размер картинки о её содержимом не говорит ничего. Буфер WebGL живёт
    // до вывода кадра и очищается сразу после: снимок, снятый мимо кадрового
    // цикла, выходит правильных 900×600 и при этом прозрачным. Измерено - 13 КБ
    // пустоты против 307 КБ настоящего кадра, и обе картинки одного размера.
    const lit = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();

      const sheet = document.createElement('canvas');
      sheet.width = image.width;
      sheet.height = image.height;
      const context = sheet.getContext('2d')!;
      context.drawImage(image, 0, 0);

      const { data } = context.getImageData(0, 0, sheet.width, sheet.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! > 0 && data[i]! + data[i + 1]! + data[i + 2]! > 0) count += 1;
      }
      return count;
    }, buffer.toString('base64'));

    expect(lit, 'снимок пуст: на нём нет ни одной светящейся точки').toBeGreaterThan(100);
  });

  test('клавиша K делает снимок так же, как кнопка', async ({ page }) => {
    await openScene(page);

    const download = page.waitForEvent('download');
    await page.keyboard.press('KeyK');

    expect((await download).suggestedFilename()).toMatch(/^solar-system-.+[.]png$/);
  });
});

/*
 * Низкий экран: телефон лёжа. Окно около 930x350, и колонка из восьми кнопок
 * под палец в высоту не помещается - она выше самого окна. Однажды так и было:
 * «Тела», язык и GitHub уходили за нижний край, а открытый список выталкивал
 * туда же «Справку» и «Поддержать». Здесь кнопки встают рядом сверху, а окна
 * выбора и карточка - под ними.
 */
test.describe('низкий экран', () => {
  test.use({ hasTouch: true, isMobile: true });

  const cases = [
    { width: 932, height: 350, lang: 'ru' },
    { width: 844, height: 340, lang: 'ru' },
    { width: 844, height: 340, lang: 'en' },
  ];

  for (const { width, height, lang } of cases) {
    test(`на экране ${width}x${height} (${lang}) кнопки и окна помещаются и не ложатся друг на друга`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      const errors = await openScene(page, { url: `/?lang=${lang}` });

      /** Прямоугольники кнопок колонки и открытых окон; всё должно быть в кадре. */
      const layout = () =>
        page.evaluate(() => {
          const box = (element: Element) => {
            const r = element.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
          };
          const toggles = [
            ...document.querySelectorAll(
              '#bodies > .bodies-toggle, #bodies > .views > .bodies-toggle, #bodies > .column-row',
            ),
          ].map((element) => ({ name: (element.textContent ?? '').trim(), ...box(element) }));
          const panels = [...document.querySelectorAll('#bodies .panel-list, #bodies .body-card')]
            .filter((element) => {
              const r = element.getBoundingClientRect();
              return r.height > 1 && getComputedStyle(element).display !== 'none';
            })
            .map((element) => ({ name: element.className, ...box(element) }));
          // Подсказка внизу тоже препятствие, пока она видна.
          const hint = document.getElementById('hint');
          const obstacles =
            hint && !hint.classList.contains('hidden') ? [{ name: 'подсказка', ...box(hint) }] : [];
          return { toggles, panels, obstacles, width: innerWidth, height: innerHeight };
        });

      const check = async (state: string) => {
        // Раскрытие идёт переходом: раскладку берём после него. Подсказка
        // внизу тоже гаснет и проявляется переходом.
        await waitForTransitions(page.locator('#bodies'));
        await waitForTransitions(page.locator('#hint'));
        const { toggles, panels, obstacles, width: w, height: h } = await layout();

        for (const item of [...toggles, ...panels]) {
          expect(item.top, `${state}: «${item.name}» выше кадра`).toBeGreaterThanOrEqual(-1);
          expect(item.bottom, `${state}: «${item.name}» ниже кадра`).toBeLessThanOrEqual(h + 1);
          expect(item.left, `${state}: «${item.name}» левее кадра`).toBeGreaterThanOrEqual(-1);
          expect(item.right, `${state}: «${item.name}» правее кадра`).toBeLessThanOrEqual(w + 1);
        }
        for (const panel of panels) {
          for (const toggle of [...toggles, ...obstacles]) {
            const overlaps =
              toggle.bottom > panel.top + 1 &&
              toggle.top < panel.bottom - 1 &&
              toggle.right > panel.left + 1 &&
              toggle.left < panel.right - 1;
            expect(overlaps, `${state}: «${toggle.name}» поверх окна ${panel.name}`).toBe(false);
          }
        }
      };

      await check('всё свёрнуто');

      await page.keyboard.press('KeyV');
      await check('открыты виды');
      await page.keyboard.press('KeyV');

      await page.keyboard.press('KeyE');
      // Строки событий приходят из фонового потока: до них окно стоит на
      // одной строке «Ищу события…», и раскладка ещё не та.
      await expect(page.locator('.views:not(.closed) [data-event]').first()).toBeVisible({
        timeout: EVENT_ROWS_TIMEOUT_MS,
      });
      await check('открыты события');
      await page.keyboard.press('KeyE');

      await page.keyboard.press('KeyB');
      await check('открыт список тел');
      await page.locator('.bodies-row').nth(1).click();
      await expect(page.locator('.body-card')).toBeVisible();
      await check('открыт список тел и карточка');

      expectNoErrors(errors);
    });
  }
});
